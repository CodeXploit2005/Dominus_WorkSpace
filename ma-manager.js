// Quản lý các tab "Multi-agent": cấu hình, run đang chạy, lịch sử, lưu/khôi phục.
//
// Tách khỏi main.js để main chỉ còn phần nối IPC. Manager KHÔNG tự gửi IPC: nó
// nhận `send(channel, payload)` và `onPersist(snapshot)` từ main (cùng khuôn với
// TabManager của tabs.js).
//
// Một tab Multi-agent KHÔNG có PTY riêng: PTY thuộc về từng agent (class Tab do
// ma-runner.js tạo). Nhờ vậy tab thường giữ nguyên hành vi.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const P = require('./ma-protocol');
const sessionsLog = require('./session-log');
const { MultiAgentRun, STATUS } = require('./ma-orchestrator');

// sessionId đã lưu của một agent có thể là chuỗi hoặc { id, at }. Một chỗ đọc duy nhất.
function savedId(rec) {
  if (typeof rec === 'string') return rec;
  return (rec && typeof rec.id === 'string') ? rec.id : '';
}

const RUN_LOG_MAX_BYTES = 5 * 1024 * 1024;
// Giữ session (PTY + context) sau khi run xong trong bao lâu trước khi dọn.
const SESSION_IDLE_MS = 30 * 60 * 1000;

// Cấu hình nháp khi mới tạo tab: đúng 1 Leader + 1 Worker + 1 Tester nhưng CHƯA
// chọn model — UI sẽ bắt người dùng chọn (validate sẽ báo bad_model_ref).
function scaffoldConfig() {
  return {
    agents: [
      { id: 'leader', role: 'leader', name: 'Leader', model: '', thinking: 'high' },
      { id: 'worker1', role: 'worker', name: 'Worker 1', model: '', thinking: 'minimal' },
      { id: 'tester', role: 'tester', name: 'Tester', model: '', thinking: 'medium' }
    ]
  };
}

// Quét danh sách tệp hiện có trong thư mục workspace (bỏ thư mục ẩn / node_modules)
function scanProjectFiles(dir, maxFiles = 200) {
  const out = new Set();
  if (!dir) return out;
  const skip = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '__pycache__', '.venv', 'venv', '.next', '.cache']);
  const walk = (cur, depth) => {
    if (out.size >= maxFiles || depth > 3) return;
    let ents = [];
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (out.size >= maxFiles) break;
      if (ent.name.startsWith('.') || skip.has(ent.name)) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile()) {
        const rel = path.relative(dir, full).split(path.sep).join('/');
        if (rel) out.add(rel);
      }
    }
  };
  walk(dir, 0);
  return out;
}

class MultiAgentManager {
  // opts: { userDataDir, log, send, persist, mode }
  constructor(opts = {}) {
    this.tabs = new Map();
    this.order = [];
    this.activeId = null;
    this.userDataDir = opts.userDataDir || null;
    // Thư mục đồ thị tri thức; mỗi TAB MA một thư mục con (mọi agent trong tab
    // dùng CHUNG một đồ thị — đúng thiết kế, xem AGENTS.md).
    this.graphBase = opts.graphBase || '';
    this.log = typeof opts.log === 'function' ? opts.log : () => {};
    this.send = typeof opts.send === 'function' ? opts.send : () => {};
    this.persist = typeof opts.persist === 'function' ? opts.persist : null;
    // 'fake' chỉ khi MA_MOCK=1 (test IPC/UI, không tốn token).
    // 2.7.7: agent MA luôn gọi thẳng API (MA_MODE chỉ còn để ép 'fake' khi test).
    // tới khi Pha 3 xong — đổi mặc định là một thay đổi có chủ đích, không tự động.
    this.mode = (process.env.MA_MOCK === '1' ? 'fake' : null) || opts.mode || process.env.MA_MODE || 'api';
    // Chỉ test: client giả cho ApiRunner (không mạng, không token).
    this.apiClient = opts.apiClient || null;
    // Danh sách "provider/id" thật của pi (main cập nhật khi có catalog). Dùng để
    // kiểm model trước khi boot và để validate ref trong hộp cấu hình.
    this.catalog = Array.isArray(opts.catalog) ? opts.catalog : null;
    // T3: session của từng tab được GIỮ giữa các lần chạy (tabId -> Map agentId -> runner).
    // Nhờ vậy prompt thứ 2, 3… nối vào đúng PTY/session id cũ thay vì boot phiên mới.
    this.sessions = new Map();
    this.sessionTimers = new Map();     // tabId -> timer dọn session rảnh
  }

  // Map runner sống của một tab — cùng một Map cho mọi run của tab đó.
  runnersFor(tabId) {
    let m = this.sessions.get(tabId);
    if (!m) { m = new Map(); this.sessions.set(tabId, m); }
    return m;
  }

  // Đóng hẳn session của tab (đóng tab / đổi cấu hình / quá hạn giữ phiên).
  // Trước khi kill PTY: ghi lại session id để lần chạy sau resume được `--session`.
  async dropSessions(tabId, remember = true) {
    const timer = this.sessionTimers.get(tabId);
    if (timer) { clearTimeout(timer); this.sessionTimers.delete(tabId); }
    const m = this.sessions.get(tabId);
    this.sessions.delete(tabId);
    if (!m) return 0;
    let n = 0;
    for (const [agentId, r] of m) {
      if (remember && r && r.sessionId) this.noteSession(tabId, agentId, r.sessionId);
      try { await r.stop(); n++; } catch {}
    }
    m.clear();
    return n;
  }

  // T2: ghi nhớ session id của từng agent trong tab (lưu xuống settings để khởi động
  // lại app vẫn resume đúng phiên). Trả true nếu có thay đổi (để khỏi ghi file vô ích).
  noteSession(tabId, agentId, sessionId) {
    const t = this.get(tabId);
    if (!t || !agentId || !sessionId) return false;
    if (!t.sessions || typeof t.sessions !== 'object' || Array.isArray(t.sessions)) t.sessions = {};
    const before = savedId(t.sessions[agentId]);
    if (before === sessionId) return false;
    t.sessions[agentId] = { id: String(sessionId), at: Date.now() };
    this.save();
    return true;
  }

  // Phiên đã lưu của tab dưới dạng { agentId: sessionId } để truyền vào run.
  resumeMap(tabId) {
    const t = this.get(tabId);
    const out = {};
    if (!t || !t.sessions || typeof t.sessions !== 'object') return out;
    for (const [agentId, rec] of Object.entries(t.sessions)) {
      const id = savedId(rec);
      if (id) out[agentId] = id;
    }
    return out;
  }

  // T2: panel "Phiên gần đây" — phiên của folder tab MA, gắn nhãn agent đã sinh ra
  // phiên đó (tiền tố "[MA <runId> · <role> · <name>]" do orchestrator đặt ở tin đầu).
  recent(tabId, limit = 40) {
    const t = this.get(tabId);
    if (!t) return { ok: false, code: 'no_tab', error: 'không thấy tab', sessions: [] };
    const owned = new Map();
    for (const [agentId, rec] of Object.entries(t.sessions || {})) {
      const id = savedId(rec);
      if (id) owned.set(id, agentId);
    }
    let list = [];
    try { list = sessionsLog.recentSessions(t.folder, limit); } catch { list = []; }
    return {
      ok: true,
      folder: t.folder,
      sessions: list.map(s => {
        const m = /^\[MA\s+[^\]]*?·\s*([a-zA-Z]+)/.exec(String(s.title || ''));
        const agentId = owned.get(s.id) || '';
        return {
          id: s.id, title: s.title, mtime: s.mtime, size: s.size,
          role: m ? m[1].toLowerCase() : '', agentId,
          current: !!agentId
        };
      })
    };
  }

  // T2: chọn tay một phiên trong panel "Phiên gần đây" cho MỘT agent ⇒ lần boot sau
  // agent đó resume đúng phiên này. Chỉ nhận phiên có file thật trong folder của tab.
  async resumeSession(tabId, agentId, sessionId) {
    const t = this.get(tabId);
    if (!t) return { ok: false, code: 'no_tab', error: 'không thấy tab' };
    if (t.run && (t.run.status === STATUS.RUNNING || t.run.status === STATUS.PLANNING)) {
      return { ok: false, code: 'busy', error: 'đang chạy — dừng run rồi mới đổi phiên được' };
    }
    const id = typeof sessionId === 'string' ? sessionId.slice(0, 200) : '';
    if (!id) return { ok: false, code: 'bad_session', error: 'thiếu session id' };
    let file = null;
    try { file = sessionsLog.fileForSession(t.folder, id); } catch {}
    if (!file) {
      const error = `không thấy file session ${id} trong folder ${t.folder} — không resume được`;
      this.log(`MA: resume thất bại (tab ${String(t.id).slice(0, 8)}): ${error}`);
      return { ok: false, code: 'no_session_file', error };
    }
    const v = P.normalizeConfig(t.rawConfig, { catalog: this.catalog });
    const agents = v.ok ? v.config.agents : (Array.isArray(t.rawConfig.agents) ? t.rawConfig.agents : []);
    if (!agents.some(a => a && a.id === agentId)) {
      return { ok: false, code: 'no_agent', error: `agent "${agentId}" không có trong cấu hình tab` };
    }
    // Một phiên chỉ thuộc một agent (cùng lý do với session_collision của orchestrator).
    for (const [aid, rec] of Object.entries(t.sessions || {})) {
      if (aid !== agentId && savedId(rec) === id) {
        return { ok: false, code: 'session_taken', error: `phiên này đang gán cho "${aid}"` };
      }
    }
    // PTY đang sống của agent còn giữ phiên cũ ⇒ đóng để boot lại đúng phiên vừa chọn.
    const m = this.sessions.get(t.id);
    const r = m && m.get(agentId);
    if (r) {
      try { await r.stop(); } catch {}
      m.delete(agentId);
      this.sessions.delete(t.id);
    }
    this.noteSession(t.id, agentId, id);
    t.error = '';
    this.save();
    this.emit();
    return { ok: true, agentId, sessionId: id, file, sessions: this.sessionInfo(t.id), savedSessions: this.savedSessionInfo(t.id) };
  }

  // Giữ session sau khi run xong để prompt tiếp nối ngữ cảnh, nhưng không giữ mãi:
  // quá SESSION_IDLE_MS không dùng thì dọn PTY (tránh treo process rảnh).
  armSessionIdle(tabId) {
    const old = this.sessionTimers.get(tabId);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      this.sessionTimers.delete(tabId);
      const t = this.get(tabId);
      if (t && t.run && (t.run.status === STATUS.RUNNING || t.run.status === STATUS.PLANNING)) return;
      this.dropSessions(tabId).then(n => {
        if (n) this.log(`MA: dọn ${n} session rảnh của tab ${String(tabId).slice(0, 8)}`);
      });
    }, SESSION_IDLE_MS);
    if (timer.unref) timer.unref();
    this.sessionTimers.set(tabId, timer);
  }

  setCatalog(list) {
    this.catalog = Array.isArray(list) && list.length ? list : null;
    return { ok: true, count: this.catalog ? this.catalog.length : 0 };
  }

  // Mục 5.1/5.2: lưu bố cục + vị trí node MindMap theo TAB (đi theo tab, khôi phục
  // sau restart cùng multiagentTabs).
  setLayout(id, layout) {
    const t = this.get(id);
    if (!t) return { ok: false, code: 'no_tab' };
    const src = layout && typeof layout === 'object' ? layout : {};
    const clamp = (v, lo, hi) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : null;
    };
    const out = { ...(t.layout || {}) };
    const split = clamp(src.split, 0.15, 0.85);
    if (split !== null) out.split = Math.round(split * 1000) / 1000;
    const mindHeight = clamp(src.mindHeight, 120, 4000);
    if (mindHeight !== null) out.mindHeight = Math.round(mindHeight);
    if (typeof src.mindOpen === 'boolean') out.mindOpen = src.mindOpen;
    if (typeof src.mindFlow === 'boolean') out.mindFlow = src.mindFlow;
    // Khung đồ thị tri thức (dưới MindMap) — cũng nhớ theo tab.
    if (typeof src.graphOpen === 'boolean') out.graphOpen = src.graphOpen;
    const graphH = clamp(src.graphH, 120, 4000);
    if (graphH !== null) out.graphH = Math.round(graphH);
    // Cách xếp MindMap đang dùng (0..2) — phải lưu thì bấm "Xếp lại" mới xoay vòng
    // 0→1→2→0 qua các lần render/khởi động lại app.
    const layoutIdx = clamp(src.layoutIdx, 0, 2);
    if (layoutIdx !== null) out.layoutIdx = Math.round(layoutIdx);
    if (src.nodes && typeof src.nodes === 'object' && !Array.isArray(src.nodes)) {
      const nodes = {};
      for (const [k, v] of Object.entries(src.nodes).slice(0, 32)) {
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(k)) continue;
        const x = clamp(v && v.x, 0, 1);
        const y = clamp(v && v.y, 0, 1);
        if (x === null || y === null) continue;
        nodes[k] = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
      }
      out.nodes = nodes;
    }
    t.layout = out;
    this.save();
    return { ok: true, layout: out };
  }

  // ------------------------------------------------------------ dữ liệu cho tab strip

  // Trả về đúng hình dạng Tab.summary() để renderer dùng chung một đường vẽ.
  summary(t) {
    const run = t.run;
    const status = !run ? 'ready'
      : (run.status === STATUS.FAILED ? 'error' : 'ready');
    return {
      id: t.id,
      kind: 'multiagent',
      folder: t.folder,
      title: t.title || 'Multi-agent',
      model: '',
      thinkingLevel: '',
      status,
      tuiReady: true,
      exitCode: null,
      error: t.error || ''
    };
  }

  list() {
    return this.order.map(id => this.tabs.get(id)).filter(Boolean).map(t => this.summary(t));
  }

  get(id) {
    return this.tabs.get(String(id || '')) || null;
  }

  ids() {
    return this.order.slice();
  }

  emit() {
    // main tự gộp danh sách tab (tab thường + tab MA); ở đây chỉ báo "có thay đổi".
    try { this.send('ma:changed', { tabs: this.order.slice() }); } catch {}
  }

  save() {
    if (!this.persist) return;
    try {
      this.persist(this.order.map(id => {
        const t = this.tabs.get(id);
        return {
          id: t.id, folder: t.folder, projectBase: t.projectBase, title: t.title, config: t.rawConfig,
          projectFiles: [...(t.projectFiles || [])],
          responseStyle: t.responseStyle,
          autoResponseStyle: t.autoResponseStyle,
          lastRun: t.run ? {
            runId: t.run.runId, status: t.run.status, endReason: t.run.endReason,
            goal: t.run.goal, startedAt: t.run.startedAt, endedAt: t.run.endedAt,
            finalSummary: t.run.finalSummary, error: t.run.errorText
          } : (t.lastRun || null),
          layout: t.layout || null,
          // T2: session id của Leader/Worker/Tester — khởi động lại app thì resume
          // bằng `--session` thay vì mở ba phiên trắng.
          sessions: t.sessions || {}
        };
      }));
    } catch (e) { this.log('MA: lỗi lưu cấu hình:', String(e && e.message || e)); }
  }

  // ------------------------------------------------------------ vòng đời tab

  create({ folder, config, title, id } = {}) {
    const tabId = id || crypto.randomUUID();
    const f = String(folder || '');
    const t = {
      id: tabId,
      kind: 'multiagent',
      folder: f,
      projectBase: f,
      projectFiles: scanProjectFiles(f),
      title: String(title || 'Multi-agent').slice(0, 80),
      rawConfig: config || scaffoldConfig(),
      run: null,
      lastRun: null,
      sessions: {},               // T2: agentId -> { id, at } (session để resume)
      error: '',
      createdAt: Date.now()
    };
    this.tabs.set(tabId, t);
    this.order.push(tabId);
    this.activeId = tabId;
    this.log(`MA: tạo tab ${tabId.slice(0, 8)} (folder ${t.folder})`);
    this.save();
    this.emit();
    return this.summary(t);
  }

  async close(id) {
    const t = this.get(id);
    if (!t) return false;
    if (t.run && t.run.status === STATUS.RUNNING || (t.run && t.run.status === STATUS.PLANNING)) {
      try { await t.run.abort('đóng tab'); } catch {}
    }
    await this.dropSessions(t.id);          // T3: đóng tab thì dọn luôn session đang giữ
    this.tabs.delete(t.id);
    this.order = this.order.filter(x => x !== t.id);
    if (this.activeId === t.id) this.activeId = this.order[0] || null;
    this.save();
    this.emit();
    return true;
  }

  reorder(ids) {
    if (!Array.isArray(ids)) return false;
    const keep = ids.filter(id => this.tabs.has(id));
    if (!keep.length) return false;
    for (const id of this.order) if (!keep.includes(id)) keep.push(id);
    this.order = keep;
    this.save();
    return true;
  }

  focus(id) {
    const t = this.get(id);
    if (!t) return false;
    this.activeId = t.id;
    return true;
  }

  rename(id, title) {
    const t = this.get(id);
    if (!t) return false;
    t.title = String(title || '').slice(0, 80);
    this.save();
    this.emit();
    return true;
  }

  // ------------------------------------------------------------ cấu hình

  configure(id, config) {
    const t = this.get(id);
    if (!t) return { ok: false, code: 'no_tab', error: 'không thấy tab' };
    if (t.run && (t.run.status === STATUS.RUNNING || t.run.status === STATUS.PLANNING)) {
      return { ok: false, code: 'busy', error: 'đang chạy — dừng run rồi mới sửa cấu hình' };
    }
    const v = P.normalizeConfig(config, { catalog: this.catalog });
    t.rawConfig = config;                 // giữ nguyên bản người dùng nhập (kể cả khi sai)
    // T3: đổi cấu hình ⇒ session cũ không còn đúng agent/model nên bỏ, lần chạy sau boot mới.
    this.dropSessions(t.id).catch(() => {});
    t.error = v.ok ? '' : 'cấu hình chưa hợp lệ';
    this.save();
    this.emit();
    return { ok: v.ok, errors: v.errors, config: v.config, state: this.state(id) };
  }

  // ------------------------------------------------------------ run

  state(id) {
    const t = this.get(id);
    if (!t) return null;
    const v = P.normalizeConfig(t.rawConfig, { catalog: this.catalog });
    return {
      tab: {
        id: t.id, kind: 'multiagent', folder: t.folder, title: t.title,
        createdAt: t.createdAt
      },
      config: t.rawConfig || scaffoldConfig(),
      valid: v.ok,
      errors: v.errors,
      limits: v.ok ? v.config.limits : P.LIMITS_DEFAULT,
      modes: { worker: P.HARD_MAX_WORKERS, agents: P.HARD_MAX_AGENTS },
      // Mẫu/giới hạn mặc định để UI có nút "khôi phục mặc định" và biết khoảng hợp lệ.
      defaults: { templates: P.DEFAULT_TEMPLATES, limits: P.LIMITS_DEFAULT, ranges: P.LIMIT_RANGES },
      run: t.run ? { ...t.run.getState(), logFile: this.runLogPath(t.run.runId) } : null,
      // T3: session đang giữ cho tab này (cùng session id giữa các lần chạy, history tăng dần).
      // Session đang sống của tab + session đã lưu để resume (hai trường riêng).
      sessions: this.sessionInfo(t.id),
      savedSessions: this.savedSessionInfo(t.id),
      projectFiles: [...(t.projectFiles || [])],
      responseStyle: t.responseStyle || null,
      autoResponseStyle: t.autoResponseStyle !== false,
      responseStyles: Object.fromEntries(Object.entries(
        t.run && [STATUS.RUNNING, STATUS.PLANNING].includes(t.run.status)
          ? t.run.responseStyles : this.resolveResponseStyles(t, v.config?.agents || t.rawConfig?.agents || [])
      ).map(([id, preset]) => [id, preset.name])),
      lastRun: t.lastRun || null,
      layout: t.layout || null,
      mode: this.mode
    };
  }

  events(id, since = 0) {
    const t = this.get(id);
    if (!t || !t.run) return [];
    return t.run.events.filter(e => e.seq > Number(since || 0));
  }

  // Session ĐANG SỐNG của một tab (dùng cho state() và test): session id + số lượt +
  // history. Chỉ gồm runner của process này — đóng tab/bấm Dừng xong phải còn 0 mục
  // (đó là bằng chứng "không còn PTY treo" của test-ma-continue B11). Session id đã
  // lưu cho việc resume nằm ở savedSessionInfo() để hai ý nghĩa không lẫn nhau.
  sessionInfo(tabId) {
    const m = this.sessions.get(tabId);
    if (!m || !m.size) return [];
    const out = [];
    for (const [agentId, r] of m) {
      if (!r) continue;
      out.push({
        agentId,
        sessionId: r.sessionId || '',
        turns: Number(r.turns) || 0,
        history: Number(r.historyLength) || 0,
        alive: !r.dead
      });
    }
    return out;
  }

  // Session ĐÃ LƯU của tab ({ agentId -> id }) — dùng để resume `--session` sau khi
  // khởi động lại app, và để panel "Phiên gần đây" biết phiên nào đang gán cho agent.
  savedSessionInfo(tabId) {
    const t = this.get(tabId);
    const out = [];
    for (const [agentId, rec] of Object.entries((t && t.sessions) || {})) {
      const id = savedId(rec);
      if (!id) continue;
      out.push({ agentId, sessionId: id, alive: false, saved: true, at: Number(rec && rec.at) || 0 });
    }
    return out;
  }

  runLogPath(runId) {
    if (!this.userDataDir) return null;
    return path.join(this.userDataDir, 'multiagent', `${String(runId).replace(/[^A-Za-z0-9_-]/g, '')}.jsonl`);
  }

  appendEvent(ev) {
    const file = this.runLogPath(ev.runId);
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (fs.statSync(file).size > RUN_LOG_MAX_BYTES) fs.renameSync(file, file + '.1');
      } catch {}
      fs.appendFileSync(file, JSON.stringify(ev) + '\n', 'utf8');
    } catch {}
  }

  // confirm: với agent THẬT, main bắt buộc true (người dùng xác nhận trước khi tốn
  // credits). Test (fake) không cần.
  setResponseStyle(id, styleId) {
    const tab = this.get(id);
    if (!tab) return { ok: false, error: 'Không tìm thấy tab Multi-agent.' };
    if (tab.run && [STATUS.RUNNING, STATUS.PLANNING].includes(tab.run.status)) {
      return { ok: false, error: 'Đợi phiên đang chạy kết thúc để đổi phong cách.' };
    }
    const preset = styleId ? require('./jailbreak-style').readTeamStyle(styleId) : null;
    if (preset && !preset.ok) return preset;
    tab.responseStyle = preset ? { id: preset.id, name: preset.name } : null;
    this.save();
    this.emit();
    return { ok: true, state: this.state(id) };
  }

  // Đổi thư mục làm việc (workspace) trực tiếp cho tab Multi-agent hiện tại.
  setFolder(id, newFolder) {
    const tab = this.get(id);
    if (!tab) return { ok: false, error: 'Không tìm thấy tab Multi-agent.' };
    if (tab.run && [STATUS.RUNNING, STATUS.PLANNING].includes(tab.run.status)) {
      return { ok: false, error: 'Đợi phiên đang chạy kết thúc rồi đổi thư mục làm việc.' };
    }
    const dir = String(newFolder || '').trim();
    if (!dir) return { ok: false, error: 'Đường dẫn thư mục trống.' };
    const old = this.dropSessions(tab.id, false);
    tab.folder = dir;
    tab.projectBase = dir;
    tab.projectFiles = scanProjectFiles(dir);
    tab.sessions = {};
    old.catch(err => this.log(String(err)));
    this.save();
    this.emit();
    return { ok: true, folder: tab.folder, state: this.state(id) };
  }

  setAutoResponseStyle(id, enabled) {
    const tab = this.get(id);
    if (!tab || (tab.run && [STATUS.RUNNING, STATUS.PLANNING].includes(tab.run.status))) {
      return { ok: false, error: 'Chỉ đổi được cách chọn phong cách khi tab đang rảnh.' };
    }
    tab.autoResponseStyle = enabled;
    this.save();
    this.emit();
    return { ok: true, state: this.state(id) };
  }

  resolveResponseStyles(tab, agents) {
    const { matchTeamImports } = require('./jailbreak-style');
    const selected = tab.responseStyle;
    if (selected) {
      // Đã chọn 1 phong cách cho Multi-Agent ⇒ ép dùng đồng bộ cho TẤT CẢ thành viên
      // (Leader, Worker, Tester, phụ) bất kể đang chạy model nào.
      return Object.fromEntries(agents.flatMap(agent => (
        agent.model ? [[agent.id, selected]] : []
      )));
    }
    const imported = tab.autoResponseStyle === false ? {} : matchTeamImports(agents);
    return Object.fromEntries(agents.flatMap(agent => {
      if (!agent.model) return [];
      const preset = imported[agent.id] || null;
      return preset ? [[agent.id, preset]] : [];
    }));
  }

  async start(id, goal, { newProject = false, confirm = false } = {}) {
    const t = this.get(id);
    if (!t) return { ok: false, code: 'no_tab', error: 'không thấy tab' };
    if (t.run && (t.run.status === STATUS.RUNNING || t.run.status === STATUS.PLANNING)) {
      return { ok: false, code: 'busy', error: 'tab này đang có run chạy' };
    }
    const v = P.normalizeConfig(t.rawConfig, { catalog: this.catalog });
    if (!v.ok) {
      return { ok: false, code: 'config_invalid', errors: v.errors, error: 'cấu hình chưa hợp lệ: ' + v.errors.map(e => e.message).join('; ') };
    }
    // Kiểm tra cả ở đây (không chỉ ở IPC): nhiệm vụ rỗng không được tạo run.
    const goalText = P.str(goal, 6000);
    if (!goalText.trim()) return { ok: false, code: 'no_goal', error: 'chưa nhập nhiệm vụ' };
    // Cả 'tab' lẫn 'api' đều gọi model thật ⇒ đều phải xác nhận (tốn credits).
    if (this.mode !== 'fake' && confirm !== true) {
      return { ok: false, code: 'need_confirm', error: 'cần xác nhận trước khi chạy (tốn credits)' };
    }

    const responseStyles = {};
    const presets = new Map();
    const { readTeamStyle } = require('./jailbreak-style');
    if (t.responseStyle && !readTeamStyle(t.responseStyle.id).ok) {
      return { ok: false, error: 'Mẫu phong cách đã lưu không còn. Chọn lại hoặc bỏ mẫu trước khi chạy.' };
    }
    for (const [agentId, selection] of Object.entries(this.resolveResponseStyles(t, v.config.agents))) {
      if (!presets.has(selection.id)) presets.set(selection.id, readTeamStyle(selection.id));
      const preset = presets.get(selection.id);
      if (!preset.ok) return { ok: false, error: preset.error };
      responseStyles[agentId] = preset;
    }
    const uniformStyle = t.responseStyle ? (presets.get(t.responseStyle.id)?.instructions || '') : '';

    if (newProject) {
      const base = t.projectBase || t.folder;
      const label = /web|html|landing page/i.test(goalText) ? 'Website' : 'Dự án';
      const folder = fs.mkdtempSync(path.join(base, label + ' - '));
      const old = this.dropSessions(t.id, false);
      t.sessions = {};
      t.projectBase = base;
      t.folder = folder;
      t.projectFiles = new Set();
      old.catch(err => this.log(String(err)));
      this.save();
    }
    const run = new MultiAgentRun({
      runId: `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      tabId: t.id,
      responseStyle: uniformStyle,
      responseStyles,
      folder: t.folder,
      // Đồ thị của tab MA này: <graphBase>/<tabId> (KHÔNG theo agent id).
      graphDir: this.graphBase ? require('node:path').join(this.graphBase, String(t.id)) : '',
      config: t.rawConfig,
      mode: this.mode,
      apiClient: this.apiClient,
      catalog: this.catalog,
      // T3: run mới DÙNG LẠI session đang giữ của tab này (cùng session id + history).
      runners: this.runnersFor(t.id),
      // T2: agent chưa có runner sống (vừa khởi động lại app) thì boot bằng
      // `--session <id>` của phiên đã lưu.
      resumeSessions: this.resumeMap(t.id),
      scripts: this.mode === 'fake' ? fakeScripts() : {},
      log: this.log,
      onEvent: ev => {
        this.appendEvent(ev);
        this.send('ma:event', ev);
        // T2: mọi lần boot xong đều ghi lại session id (để lần sau resume đúng phiên).
        if (ev.type === 'agent_boot' && ev.sessionId) this.noteSession(t.id, ev.agentId, ev.sessionId);
        // T2: resume hỏng thì phải ồn ào — log rõ + ghi lỗi lên tab, không nuốt.
        if (ev.type === 'resume_failed') {
          const msg = `resume thất bại cho agent "${ev.agentId}": ${ev.error || 'không rõ'}`;
          this.log(`MA: ${msg}`);
          t.error = msg;
          this.emit();
        }
        if (ev.type === 'run_end') {
          t.lastRun = {
            runId: ev.runId, status: run.status, endReason: ev.reason,
            goal: run.goal, startedAt: run.startedAt, endedAt: run.endedAt,
            finalSummary: run.finalSummary, error: run.errorText
          };
          t.error = ev.ok ? '' : (ev.error || ev.reason || 'run lỗi');
          this.save();
          this.emit();
          // T3: run xong vẫn giữ session cho prompt tiếp; hết SESSION_IDLE_MS thì dọn.
          this.armSessionIdle(t.id);
        }
      }
    });
    run.projectFiles = t.projectFiles ||= new Set();
    t.run = run;
    t.error = '';
    this.emit();

    // start() chạy dài; KHÔNG await ở IPC để UI không treo — trả state ngay.
    run.start(goalText).then(res => {
      if (t.run !== run) return;
      this.send('ma:done', { id: t.id, ok: !!res.ok, state: run.getState() });
      this.emit();
    }).catch(err => {
      if (t.run !== run) return;
      t.error = String((err && err.message) || err);
      this.log('MA: run lỗi không bắt được:', t.error);
      this.send('ma:done', { id: t.id, ok: false, error: t.error, state: run.getState() });
    });

    return { ok: true, state: run.getState() };
  }

  async abort(id, reason = 'người dùng') {
    const t = this.get(id);
    if (!t || !t.run) return { ok: false, code: 'no_run', error: 'tab này chưa có run' };
    const st = t.run.status;
    if (st !== STATUS.RUNNING && st !== STATUS.PLANNING) {
      return { ok: false, code: 'no_run', error: 'run đã kết thúc, không có gì để dừng', state: t.run.getState() };
    }
    await t.run.abort(reason);
    // Dừng thủ công = kết thúc phiên làm việc: dọn session để không còn PTY treo.
    await this.dropSessions(id);
    return { ok: true, state: t.run.getState() };
  }

  // ------------------------------------------------------------ xem màn hình agent

  // Màn hình TUI thật của MỘT agent trong run đang chạy (chỉ đọc).
  termSnapshot(id, agentId) {
    const t = this.get(id);
    if (!t) return { ok: false, code: 'no_tab', error: 'không có tab này' };
    const cfg = P.normalizeConfig(t.rawConfig);
    const agents = (cfg.ok ? cfg.config.agents : (t.rawConfig.agents || []));
    const agent = agents.find(a => a.id === agentId);
    if (!agent) return { ok: false, code: 'no_agent', error: 'không có agent này trong cấu hình' };
    // Chưa chạy run nào ⇒ agent chưa được boot: trả trạng thái, không phải lỗi.
    if (!t.run) {
      return { ok: true, agentId, name: agent.name || agentId, role: agent.role, status: 'not_booted', lines: [], error: '' };
    }
    const runSt = t.run.status;
    const active = runSt === STATUS.RUNNING || runSt === STATUS.PLANNING;
    const job = t.run.peekRunner(agentId);
    // liveSnapshot() của ApiRunner trả CHUỖI log (hoặc null), không phải {lines}.
    // Đọc snap.lines như bản cũ thì panel luôn rỗng: chỉ thấy trạng thái, không có
    // nhật ký. FakeRunner trả null nên vẫn đúng; renderTermPanel chỉ cần .text.
    const raw = job && job.liveSnapshot ? job.liveSnapshot() : null;
    const lines = typeof raw === 'string'
      ? raw.split('\n').map(text => ({ text }))
      : ((raw && raw.lines) || []);
    let status = job && job.liveStatus ? job.liveStatus() : (active ? 'not_booted' : 'stopped');
    if (!job && !active) status = 'stopped';
    const busy = (t.run.getState().tasks || []).some(x => x.status === 'running' && x.agentId === agentId);
    if (job && status === 'idle' && busy) status = 'running';
    return {
      ok: true, agentId, name: agent.name || agentId, role: agent.role,
      status, lines,
      error: status === 'error' ? 'agent đã thoát/lỗi' : ''
    };
  }

  // ------------------------------------------------------------ khôi phục / dọn dẹp

  restore(saved) {
    if (!Array.isArray(saved)) return 0;
    let made = 0;
    for (const s of saved.slice(0, 4)) {
      if (!s || typeof s !== 'object') continue;
      const id = typeof s.id === 'string' && s.id ? s.id : crypto.randomUUID();
      if (this.tabs.has(id)) continue;
      const t = {
        id,
        kind: 'multiagent',
        projectFiles: new Set((Array.isArray(s.projectFiles) ? s.projectFiles : [])
          .filter(f => typeof f === 'string' && fs.existsSync(path.join(s.folder || '', f)))),
        projectBase: s.projectBase,
        autoResponseStyle: s.autoResponseStyle !== false,
        responseStyle: typeof s.responseStyle?.id === 'string' && typeof s.responseStyle?.name === 'string'
          ? { id: s.responseStyle.id, name: s.responseStyle.name } : null,
        folder: String(s.folder || ''),
        title: String(s.title || 'Multi-agent').slice(0, 80),
        rawConfig: s.config || scaffoldConfig(),
        run: null,
        lastRun: s.lastRun || null,
        // T2: khôi phục session id đã lưu (chỉ nhận chuỗi/shape hợp lệ, id dài ≤ 200).
        sessions: (() => {
          const src = s.sessions && typeof s.sessions === 'object' && !Array.isArray(s.sessions) ? s.sessions : {};
          const out = {};
          for (const [agentId, rec] of Object.entries(src)) {
            const id = savedId(rec).slice(0, 200);
            if (/^[A-Za-z0-9_-]{1,200}$/.test(agentId) && id) out[agentId] = { id, at: Number(rec && rec.at) || Date.now() };
          }
          return out;
        })(),
        layout: s.layout && typeof s.layout === 'object' ? s.layout : null,
        error: s.lastRun && (s.lastRun.status === 'running' || s.lastRun.status === 'planning')
          ? 'run bị gián đoạn (app đã đóng khi đang chạy)'
          : '',
        createdAt: Date.now()
      };
      this.tabs.set(id, t);
      this.order.push(id);
      made++;
    }
    if (made) this.emit();
    return made;
  }

  // Dừng mọi run (dùng khi app thoát). Không chờ vô hạn: runner.stop() đồng bộ phần
  // kill, phần còn lại đã có killTree của main lo.
  async stopAll() {
    const runs = this.order.map(id => this.tabs.get(id)).filter(t => t && t.run).map(t => t.run);
    await Promise.allSettled(runs.map(r => r.abort('app thoát')));
  }
}

// ---------------------------------------------------------------- kịch bản giả (test)
//
// CHỈ dùng khi MA_MOCK=1 (test-ma-ipc.js / test-ma-ui.js / test-ma-cleanup.js).
// Có delayMs để một run mất ~1,5s — nhờ vậy test được cả "huỷ giữa run".
// Kịch bản cố định để không gọi model thật, không tốn token. Không bao giờ bật khi
// người dùng chạy app (chỉ khi biến môi trường MA_MOCK=1 được đặt từ test).
function fakeScripts() {
  const json = o => ({ text: '```json\n' + JSON.stringify(o) + '\n```' });
  // MA_MOCK_DELAY (chỉ test): nhân độ trễ để test kịp quan sát trạng thái GIỮA run.
  // Không đặt (hoặc không phải số > 0) → hệ số 1. Chú ý: Number(undefined) là NaN,
  // từng làm delayMs thành NaN → Number.isFinite() false → delay 0, test "huỷ giữa run"
  // chạy vào lúc run đã xong. Vì vậy phải kiểm isFinite TRƯỚC khi dùng.
  const rawScale = Number(process.env.MA_MOCK_DELAY);
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  const ms = n => Math.round(n * scale);
  const taskIdOf = prompt => {
    const m = /^id: (T\d+)$/m.exec(String(prompt || ''));
    return m ? m[1] : 'T1';
  };
  return {
    // Leader: kế hoạch 2 task độc lập → kết luận.
    leader: {
      delayMs: ms(150),
      script: [
        json({ tasks: [
          { id: 'a', title: 'Khảo sát code', goal: 'nêu luồng tab', acceptance: ['nêu 3 file'], deps: [] },
          { id: 'b', title: 'Kiểm tra test', goal: 'chạy test hiện có', acceptance: ['test xanh'], deps: [] }
        ], notes: 'mock' }),
        json({ decision: 'finish', reason: 'mock: cả hai task đạt', final_summary: 'MOCK: run giả lập hoàn tất (MA_MOCK=1).' })
      ]
    },
    worker1: {
      delayMs: ms(250),
      script: p => json({ task_id: taskIdOf(p), status: 'completed', summary: 'mock: đã làm', findings: ['mock'], evidence: ['mock'], changes_made: [] })
    },
    tester: {
      delayMs: ms(250),
      script: p => json({ task_id: taskIdOf(p), verdict: 'PASS', summary: 'mock: đạt', criteria: [], evidence: ['mock'], issues: [], suggestions: [] })
    }
  };
}

module.exports = { MultiAgentManager, scaffoldConfig, fakeScripts };
