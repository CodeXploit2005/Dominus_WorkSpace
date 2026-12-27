// Bộ điều phối Multi-agent: một run = Leader lập kế hoạch → giao Worker chạy song
// song (có phụ thuộc) → Tester nghiệm thu → Leader quyết định vòng tiếp.
//
// Module này KHÔNG biết gì về PTY/electron: nó chỉ dùng interface runner
// ({ boot, ask, stop, agent, sessionId }) do ma-runner.js cung cấp, nên test được
// offline bằng FakeRunner (test-ma-orchestrator.js) mà không tốn token.
//
// Bất biến an toàn:
//   * Mọi text của agent khác chỉ vào prompt của Leader qua P.wrapUntrusted, sau khi
//     đã validate schema và cắt theo maxOutputChars.
//   * Không nhận role/assignee/task id từ model: id task do MA sinh (T1, T2…), người
//     nhận do cấu hình vai trò quyết định.
//   * Mọi giới hạn đều có trần cứng và khi chạm trần thì DỪNG, ghi rõ lý do.

const P = require('./ma-protocol');
const { createRunner } = require('./ma-runner');
const { isTransientTurnError } = require('./agent/agent-tab');

const STATUS = {
  IDLE: 'idle',
  PLANNING: 'planning',
  RUNNING: 'running',
  FINISHED: 'finished',
  STOPPED: 'stopped',
  FAILED: 'failed'
};

const now = () => Date.now();
const short = s => String(s || '').slice(0, 8);
// Gộp mọi khoảng trắng/xuống dòng thành MỘT dòng: nội dung thật của lượt giao tiếp
// (prompt gửi đi / đầu phản hồi) đi vào event `text` để MindMap chạy chữ dọc dây.
const oneLine = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
// Nhịp tim tối thiểu vào event log: 1 bản ghi / task / 60s (chống phình JSONL).
const HEARTBEAT_MS = 60000;

// Kịch bản fake: { script: [...] | prompt=>step, delayMs } | mảng | hàm.
// Chuẩn hoá một chỗ vì có ba nơi cần (tạo runner, nạp lại đầu run).
function fakeScriptOf(spec) {
  if (typeof spec === 'function') return spec;
  if (Array.isArray(spec)) return spec.slice();
  if (spec && spec.script !== undefined) return Array.isArray(spec.script) ? spec.script.slice() : spec.script;
  return undefined;
}

function fakeDelayOf(spec) {
  if (!spec || typeof spec === 'function' || Array.isArray(spec)) return 0;
  return Number.isFinite(spec.delayMs) ? spec.delayMs : 0;
}

class MultiAgentRun {
  // opts: { runId, tabId, folder, config, goal, mode:'api'|'tab'|'fake', scripts, log, onEvent, apiClient }
  constructor(opts = {}) {
    this.runId = String(opts.runId || 'run');
    this.tabId = String(opts.tabId || '');
    this.responseStyle = opts.responseStyle || '';
    this.responseStyles = opts.responseStyles || {};
    this.projectFiles = new Set();
    this.onProjectChange = () => { this.filesChanged = true; };
    this.folder = String(opts.folder || '');
    // Đồ thị tri thức của TAB này (mọi agent trong tab dùng chung).
    this.graphDir = String(opts.graphDir || '');
    this.rawConfig = opts.config || {};
    this.config = null;
    this.goal = '';
    this.mode = opts.mode === 'fake' ? 'fake' : 'api';     // 2.7.7: không còn đường TUI
    // Chỉ test: client gọi model giả (không mạng, không token). Null ⇒ ApiRunner tự tạo.
    this.apiClient = opts.apiClient || null;
    this.scripts = opts.scripts || {};        // chỉ dùng cho mode fake: agentId -> kịch bản
    this.log = typeof opts.log === 'function' ? opts.log : () => {};
    this.onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
    // Chỉ để test: nhịp "vẫn đang làm" (mặc định 15s như runner).
    this.progressEveryMs = Number(opts.progressEveryMs) > 0 ? Number(opts.progressEveryMs) : undefined;
    // Danh sách model THẬT của pi (nếu biết) để kiểm trước khi boot.
    this.catalog = Array.isArray(opts.catalog) && opts.catalog.length ? opts.catalog : null;

    this.status = STATUS.IDLE;
    this.cancelled = false;
    this.stopSignal = new AbortController();
    this.workerOffset = 0;
    this.cancelReason = '';
    this.endReason = '';
    this.finalSummary = '';
    this.errorText = '';
    this.round = 0;
    this.seq = 0;
    this.events = [];                          // giữ 400 event gần nhất cho UI/IPC
    this.tasks = new Map();
    this.idSeq = 0;
    this.runners = new Map();                  // agentId -> runner
    // T3: run mới của CÙNG tab nhận lại Map runner của run trước ⇒ dùng lại đúng PTY +
    // session id + history (không đọc lại ngữ cảnh từ đầu). Manager truyền vào khi start().
    if (opts.runners instanceof Map) this.runners = opts.runners;
    // T2: phiên cần nối lại sau khi app khởi động lại ({ agentId: sessionId }). Runner
    // tạo mới sẽ boot bằng `--session <id>` thay vì mở phiên trắng.
    this.resumeSessions = opts.resumeSessions && typeof opts.resumeSessions === 'object' && !Array.isArray(opts.resumeSessions)
      ? { ...opts.resumeSessions } : {};
    // Chỉ dùng cho test: lớp Tab giả (không spawn PTY) để đo đối số `--session`.
    this.TabClass = opts.TabClass || null;
    this.testerChain = Promise.resolve();      // Tester chạy tuần tự (1 agent)
    this.startedAt = 0;
    this.endedAt = 0;
    this.maxTotalTasks = P.LIMITS_DEFAULT.maxTasks * 3;   // chặn phình task
    // Phần B: chuyển Leader khi 503/hàng đợi + chống race theo stepId.
    this.stepSeq = 0;                          // id của bước điều phối đang chạy
    this.appliedSteps = new Set();             // stepId đã có quyết định (chỉ nhận 1 lần)
    this.stayOnBackup = false;                 // giữ Leader phụ tới hết run
    this.leaderTryBackup = false;              // trong CÙNG bước: đã chuyển sang phụ
    this.primaryFailStreak = 0;                // số lần Leader chính hỏng liên tiếp
    this.leaderPartial = '';                   // text dở của Leader chính (để bàn giao)
    this.leaderReason = '';                    // lý do chuyển gần nhất (chỉ để ghi event)
    // Nhịp tiến triển: state cho UI, không ghi event mỗi nhịp (chống spam timeline/log).
    this.progress = new Map();                 // "agentId|taskId" -> {elapsedSec, idleSec, ticks, extendedCount…}
    this.lastBeat = new Map();                 // "agentId|taskId" -> ts lần ghi heartbeat cuối
    // Mục 3: hàng đợi FIFO theo agent — agent_busy không bao giờ là lỗi.
    this.agentChain = new Map();               // agentId -> Promise đuôi
  }

  // ------------------------------------------------------------ sự kiện

  emit(type, data = {}) {
    if (!P.EVENT_TYPES.includes(type)) return;
    const ev = { seq: ++this.seq, ts: now(), runId: this.runId, type, ...data };
    this.events.push(ev);
    if (this.events.length > 400) this.events.splice(0, this.events.length - 400);
    if (this.onEvent) { try { this.onEvent(ev); } catch (e) { this.log('MA onEvent lỗi:', String(e && e.message || e)); } }
  }

  // ------------------------------------------------------------ runner

  // Chỉ xem runner đã tồn tại (không tạo mới) — dùng cho xem màn hình agent.
  peekRunner(agentId) {
    return this.runners.get(agentId) || null;
  }

  agentOf(id) {
    return this.config ? this.config.agents.find(a => a.id === id) || null : null;
  }

  runnerFor(agent) {
    const onEvent = ev => {
      if (!this.ended && ev?.type) this.emit(ev.type, { ...ev, agentId: ev.agentId || agent.id, taskId: ev.taskId || '' });
    };
    let r = this.runners.get(agent.id);
    if (r && !r.aborted) {
      r.onEvent = onEvent;
      // Dùng lại session của run trước (T3). Kịch bản fake của run MỚI được nạp lại
      // MỘT LẦN ở đầu run (resetFakeScripts) — không nạp lại ở từng bước, nếu không
      // Leader sẽ nhận lại bước "lập kế hoạch" khi cần "quyết định".
      r.projectFiles = this.projectFiles;
      r.responseStyle = this.responseStyles[agent.id]?.instructions || this.responseStyle;
      r.onProjectChange = this.onProjectChange;
      return r;
    }
    // Kịch bản test: mảng {text} | hàm (prompt)=>step | { script, delayMs } (fake).
    const spec = this.scripts[agent.id];
    r = createRunner({
      mode: this.mode,
      agent,
      folder: this.folder,
      limits: this.config.limits,
      script: fakeScriptOf(spec),
      delayMs: fakeDelayOf(spec),
      label: agent.name,
      // T2: nối lại đúng phiên cũ của agent này (nếu có) — runner thật dựng argv
      // `--session <id>`, fake chỉ nhận lại đúng id cũ.
      resumeSessionId: this.resumeSessions[agent.id] || null,
      TabClass: this.TabClass,
      client: this.apiClient,
      tabId: this.tabId,
      graphDir: this.graphDir || '',
      // Event phụ từ runner (agent_boot/model_verify/ui_blocked/prompt_retry) vào
      // cùng một dòng thời gian + JSONL của run.
      onEvent
    });
    r.projectFiles = this.projectFiles;
    r.responseStyle = this.responseStyles[agent.id]?.instructions || this.responseStyle;
    r.onProjectChange = this.onProjectChange;
    this.runners.set(agent.id, r);
    return r;
  }

  leaderAgent() { return this.primaryLeader() || this.config.agents.find(a => a.role === 'leader'); }
  primaryLeader() {
    return this.config.agents.find(a => a.role === 'leader' && a.primary && !a.backup)
      || this.config.agents.find(a => a.role === 'leader');
  }
  backupLeader() {
    return this.config.agents.find(a => a.role === 'leader' && a.backup && !a.primary) || null;
  }
  workerAgents() { return this.config.agents.filter(a => a.role === 'worker'); }
  testerAgent() { return this.config.agents.find(a => a.role === 'tester'); }

  // Tiền tố đặt lên tin đầu tiên của mỗi agent: file session trong "Phiên gần đây"
  // sẽ mang tiền tố này (yêu cầu đánh dấu phiên của agent).
  prefixFor(agent) {
    return `[MA ${short(this.runId)} · ${agent.role} · ${agent.name}]`;
  }

  // ------------------------------------------------------------ task

  addTasks(list) {
    const added = [];
    for (const t of list) {
      if (this.tasks.size >= this.maxTotalTasks) break;
      const task = {
        id: t.id,
        title: t.title,
        goal: t.goal,
        inputs: t.inputs || [],
        acceptance: t.acceptance || [],
        deps: t.deps || [],
        status: 'queued',
        attempts: 0,
        retryInstruction: '',
        report: null,
        verdict: null,
        warnings: [],
        error: '',
        agentId: '',
        startedAt: 0,
        endedAt: 0
      };
      this.tasks.set(task.id, task);
      added.push(task);
      this.emit('task_queued', { taskId: task.id, title: task.title, deps: task.deps });
    }
    this.idSeq = Math.max(this.idSeq, this.tasks.size);
    return added;
  }

  byStatus(s) {
    return [...this.tasks.values()].filter(t => t.status === s);
  }

  readyTasks() {
    return [...this.tasks.values()].filter(t =>
      t.status === 'queued' && t.deps.every(d => {
        const dep = this.tasks.get(d);
        return dep && dep.status === 'completed';
      })
    );
  }

  // Chỉ đánh lỗi khi thiếu hẳn phụ thuộc. Việc đang lỗi có thể được
  // Leader cho làm lại, các việc phía sau sẽ tự mở khoá sau khi PASS.
  failBlockedDeps() {
    for (const t of [...this.tasks.values()]) {
      if (t.status !== 'queued' || !t.deps.length) continue;
      const bad = t.deps.filter(d => !this.tasks.has(d));
      if (!bad.length) continue;
      t.status = 'failed';
      t.error = `phụ thuộc hỏng: ${bad.join(', ')}`;
      t.endedAt = now();
      this.emit('task_report', { taskId: t.id, status: 'failed', warnings: [t.error] });
    }
  }

  // ------------------------------------------------------------ vòng đời

  // Nạp lại kịch bản fake cho các runner đã có (session dùng lại từ run trước).
  resetFakeScripts() {
    if (this.mode !== 'fake') return;
    for (const r of this.runners.values()) {
      const id = (r.agent && r.agent.id) || '';
      const spec = this.scripts[id];
      const s = fakeScriptOf(spec);
      if (s !== undefined && r.script !== undefined) r.script = s;
    }
  }

  async start(goal) {
    if (this.status !== STATUS.IDLE) return { ok: false, code: 'already_started', state: this.getState() };

    const v = P.normalizeConfig(this.rawConfig);
    if (!v.ok) {
      this.status = STATUS.FAILED;
      this.endReason = 'config_invalid';
      this.errorText = 'cấu hình không hợp lệ: ' + v.errors.map(e => e.message).join('; ');
      this.emit('run_end', { reason: 'config_invalid', ok: false });
      return { ok: false, code: 'config_invalid', errors: v.errors, state: this.getState() };
    }
    this.config = v.config;
    this.goal = P.str(goal, 6000);
    if (!this.goal) {
      this.status = STATUS.FAILED;
      this.endReason = 'no_goal';
      this.errorText = 'nhiệm vụ rỗng';
      this.emit('run_end', { reason: 'no_goal', ok: false });
      return { ok: false, code: 'no_goal', state: this.getState() };
    }

    this.startedAt = now();
    this.ended = false;
    this.status = STATUS.PLANNING;
    // Chế độ GIẢ: mỗi run phải chạy kịch bản từ ĐẦU (session của run trước được dùng
    // lại nên runner còn script cũ đã cạn). Trước đây việc nạp lại nằm trong runnerFor()
    // nên nó chạy ở MỌI bước: Leader hỏi "quyết định" lại nhận bước "lập kế hoạch" →
    // agent_error sai schema, run chết với decision_invalid/plan_invalid (10 lỗi test-ma-ui).
    this.resetFakeScripts();
    this.emit('run_start', {
      goal: this.goal,
      folder: this.folder,
      agents: this.config.agents.map(a => ({ id: a.id, role: a.role, name: a.name, model: a.model, thinking: a.thinking })),
      limits: this.config.limits,
      mode: this.mode
    });
    this.log(`MA ${short(this.runId)}: bắt đầu (${this.config.agents.length} agent, folder ${this.folder})`);

    const deadline = setTimeout(() => {
      if (this.ended || this.cancelled) return;
      this.emit('limit_hit', { reason: 'run_timeout', detail: 'Hết thời gian cho cả phiên' });
      void this.abort('run_timeout');
    }, this.config.limits.runTimeoutSec * 1000);
    try {
      await this.plan();
      if (!this.cancelled) await this.loop();
    } catch (err) {
      // Người dùng bấm Dừng giữa một bước (plan/decision/task) → kết thúc là "đã dừng",
      // không phải "lỗi": lỗi ở đây chỉ là hệ quả của việc huỷ lượt đang chạy.
      if (this.cancelled) {
        this.finishRun('cancelled');
      } else {
        const code = (err && err.code) || 'error';
        this.status = STATUS.FAILED;
        this.endReason = code;
        this.errorText = String((err && err.message) || err);
        this.emit('run_end', { reason: code, ok: false, error: this.errorText });
        this.log(`MA ${short(this.runId)}: lỗi — ${code}: ${this.errorText}`);
      }
    } finally {
      clearTimeout(deadline);
      this.endedAt = now();
      // Run kết thúc (kể cả khi lỗi hoặc người dùng dừng) ⇒ không còn dòng "đang làm"
      // nào. Trước đây nhánh catch không dọn nên UI vẫn hiện "Leader đang chờ phản hồi".
      this.progress.clear();
      this.lastBeat.clear();
      // T3: run kết thúc BÌNH THƯỜNG thì GIỮ session (PTY + session id + history) để
      // người dùng nhập nhiệm vụ tiếp mà không mất ngữ cảnh. Chỉ dọn khi bị huỷ (nút
      // Dừng / đóng tab) — trước đây chỗ này luôn stopRunners() nên session chết ngay.
      if (this.cancelled) await this.stopping;
    }
    return { ok: this.status === STATUS.FINISHED, state: this.getState() };
  }

  // Đóng HẴN mọi session của run này: đóng tab, đổi cấu hình, hoặc hết hạn giữ phiên.
  async stopSessions() {
    await this.stopRunners();
    this.runners.clear();
  }

  // Thông tin session đang giữ (để UI/test thấy cùng session id + history tăng).
  sessionsInfo() {
    const out = [];
    for (const [agentId, r] of this.runners) {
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

  async stopRunners() {
    const all = [...this.runners.values()];
    await Promise.allSettled(all.map(r => r.stop()));
  }

  finishRun(reason, summary = '') {
    // Chỉ kết thúc MỘT lần: abort() có thể đã kết thúc trước khi vòng lặp kịp thấy cờ.
    if (this.ended) return { ok: this.status === STATUS.FINISHED, state: this.getState() };
    this.ended = true;
    this.endedAt = now();
    // Không còn gì "đang làm" khi run kết thúc.
    this.progress.clear();
    this.lastBeat.clear();
    if (reason === 'finish') {
      this.status = STATUS.FINISHED;
      this.finalSummary = summary;
    } else if (reason === 'limit_time_done') {
      // Đã đạt mục tiêu, chỉ hết thời gian chờ task còn lại ⇒ không phải thất bại.
      this.status = STATUS.FINISHED;
      this.finalSummary = summary;
    } else if (reason === 'cancelled') {
      this.status = STATUS.STOPPED;
    } else {
      this.status = STATUS.STOPPED;
    }
    this.endReason = reason;
    this.emit('run_end', { reason, ok: reason === 'finish' || reason === 'limit_time_done', summary: summary || '' });
    this.log(`MA ${short(this.runId)}: kết thúc — ${reason}${summary ? ` · ${summary.slice(0, 120)}` : ''}`);
    return { ok: reason === 'finish' || reason === 'limit_time_done', state: this.getState() };
  }

  // Dừng an toàn: dừng mọi runner, ghi event cancelled, kết thúc run ngay (vòng lặp
  // có thể đang kẹt trong một lượt agent vừa bị dừng). Gọi được nhiều lần.
  waitRetry(ms) {
    const signal = this.stopSignal?.signal;
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  async abort(reason = 'user') {
    if (this.cancelled || this.ended) return this.getState();
    this.cancelled = true;
    this.stopSignal.abort();
    this.stopping = this.stopRunners();
    this.cancelReason = reason;
    const live = [...this.tasks.values()].filter(t => t.status === 'running' || t.status === 'waiting');
    for (const t of live) {
      t.status = 'cancelled';
      t.endedAt = now();
    }
    if (reason === 'run_timeout') this.finishRun('limit_time');
    else {
      this.emit('cancelled', { reason });
      this.finishRun('cancelled');
    }
    await this.stopping;
    return this.getState();
  }

  // ------------------------------------------------------------ gọi agent

  // Cảnh báo 503/hàng đợi (chỉ dùng để QUYẾT ĐỊNH chuyển Leader; KHÔNG đưa nguyên văn
  // vào prompt agent khác). Nguồn: `errorMessage` của assistant message có
  // stopReason=error trong session JSONL (đo thật: "The stream was interrupted by a
  // temporary…"), hoặc errorText khi boot lỗi.
  reportProgress(agent, info, opts = {}) {
    const kind = (info && info.kind) || 'tick';
    const key = `${agent.id}|${opts.taskId || ''}`;
    const nowMs = Date.now();
    const rec = {
      agentId: agent.id, taskId: opts.taskId || '', stepId: opts.stepId || 0, kind,
      elapsedSec: (info && info.elapsedSec) || 0, idleSec: (info && info.idleSec) || 0,
      ticks: (info && info.ticks) || 0, extendedCount: (info && info.extendedCount) || 0, ts: nowMs
    };
    // State cho UI (đồng hồ cập nhật tại chỗ). KHÔNG sinh event cho mỗi nhịp.
    this.progress.set(key, rec);
    if (kind === 'tick' || kind === 'start') return;

    const meaningful = ['idle_warning', 'extend', 'rescue', 'max_task_hit', 'idle_timeout_hit'];
    if (meaningful.includes(kind)) {
      this.lastBeat.set(key, nowMs);
      this.emit(kind === 'rescue' ? 'rescue' : kind, {
        agentId: agent.id, taskId: rec.taskId, stepId: rec.stepId,
        elapsedSec: rec.elapsedSec, idleSec: rec.idleSec,
        ticks: rec.ticks, extendedCount: rec.extendedCount
      });
      return;
    }
    // Nhịp tim để còn debug: tối đa 1 bản ghi / 60s / task.
    const last = this.lastBeat.get(key) || 0;
    if (nowMs - last >= HEARTBEAT_MS) {
      this.lastBeat.set(key, nowMs);
      this.emit('task_progress', {
        agentId: agent.id, taskId: rec.taskId, stepId: rec.stepId, kind: 'heartbeat',
        elapsedSec: rec.elapsedSec, idleSec: rec.idleSec, ticks: rec.ticks, extendedCount: rec.extendedCount
      });
    }
  }

  // Xoá dòng "đang làm" của một task (khi task kết thúc).
  clearProgress(taskId) {
    for (const k of [...this.progress.keys()]) {
      if (this.progress.get(k).taskId === taskId) this.progress.delete(k);
    }
  }

  // Mọi lượt gọi một agent đi qua hàng đợi FIFO theo agentId: KHÔNG bao giờ gửi chồng
  // và agent_busy KHÔNG bao giờ bị coi là lỗi (chỉ là "đang bận, chờ tới lượt").
  async withAgentQueue(agent, opts, fn) {
    const prev = this.agentChain.get(agent.id) || Promise.resolve();
    const queuedAt = Date.now();
    const run = prev.then(async () => {
      const waitMs = Date.now() - queuedAt;
      if (waitMs >= 250) {
        this.emit('agent_busy_queued', { agentId: agent.id, taskId: opts.taskId || '', stepId: opts.stepId || 0, waitMs, count: 1 });
      }
      return fn(waitMs);
    });
    // Đuôi chain luôn "thành công" để một lỗi không khoá agent vĩnh viễn.
    this.agentChain.set(agent.id, run.then(() => {}, () => {}));
    return run;
  }

  // Boot agent với retry model + kiểm catalog trước khi boot. Trả {ok:false,...} để
  // hủy lượt gọi; trả null khi agent đã sẵn sàng.  // Agent khác đang sống mà dùng CHUNG sessionId → trả agent đó (nếu có).
  // Một phiên chỉ thuộc một agent; dùng chung nghĩa là mọi báo cáo sẽ lẫn nhau.
  duplicateSessionOf(agent, runner) {
    const sid = runner && runner.sessionId;
    if (!sid) return null;
    for (const [id, r] of this.runners) {
      if (id === agent.id || !r || r === runner || r.dead) continue;
      if (r.sessionId && r.sessionId === sid) return this.agentOf(id) || { id, name: id };
    }
    return null;
  }

  async ensureReady(agent, getRunner, setRunner) {
    const limits = this.config.limits;
    const want = String(agent.model || '').trim();
    if (this.catalog && this.catalog.length) {
      const hit = P.findCatalogRef(want, this.catalog);
      if (!hit) {
        const hints = P.suggestModelRefs(want, this.catalog, 5);
        const error = `model "${want}" không có trong danh sách của Dominus` + (hints.length ? ` — có phải: ${hints.join(' · ')}` : '');
        this.emit('agent_error', { agentId: agent.id, code: 'model_not_in_catalog', error, hints });
        return { ok: false, code: 'model_not_in_catalog', error, hints };
      }
      if (hit !== want) agent.model = hit;      // chuan hoá về ref đúng của pi
    }
    let runner = getRunner();
    // Session đang sống ⇒ lượt này nối vào đúng phiên cũ (không boot lại, không mất context).
    const wasAlive = !!(runner && !runner.dead && runner.sessionId);
    let err = null;
    // Số lần đã sửa vì LẪN PHIÊN với agent khác (tối đa 1 — tránh vòng lặp vô hạn).
    let collisions = 0;
    // -1 = vô hạn: dùng P.eff() để vòng lặp KHÔNG BAO GIỜ chạy 0 lần (attempt 0 <= -1
    // là false ⇒ agent không bao giờ boot — đúng lỗi cũ với modelBootRetries = -1).
    const maxBootTries = P.eff(limits.modelBootRetries);
    // Van an toàn cho -1: cùng một lỗi boot lặp lại SAME_FAIL_LIMIT lần liền là agent
    // hỏng thật — boot lại chỉ tốn thời gian/RAM, không phải "vô hạn" có ích.
    let bootSame = 0;
    let bootLastCode = '';
    for (let attempt = 0; attempt <= maxBootTries; attempt++) {
      if (this.cancelled) return { ok: false, code: 'cancelled', error: 'run bị huỷ' };
      try {
        await runner.ensureBooted();
        err = null;
      } catch (e) {
        err = e;
        const code = (e && e.code) || 'boot_failed';
        const retriable = ['model_not_applied', 'model_mismatch', 'agent_not_ready', 'boot_failed'].includes(code);
        bootSame = code === bootLastCode ? bootSame + 1 : 1;
        bootLastCode = code;
        this.emit('agent_error', {
          agentId: agent.id, code,
          error: `${code}: ${String((e && e.message) || e).slice(0, 300)}`,
          attempt: attempt + 1, retriable
        });
        if (!retriable || attempt >= maxBootTries) break;
        if (bootSame >= SAME_FAIL_LIMIT) {
          this.log(`MA ${short(this.runId)}: ${agent.name} boot lỗi "${code}" ${bootSame} lần liền — dừng thử lại`);
          break;
        }
        // Kill tab cũ rồi boot lại bằng tab mới.
        try { await runner.close(); } catch {}
        this.runners.delete(agent.id);
        runner = this.runnerFor(agent);
        setRunner(runner);
        continue;
      }

      // Hai agent KHÔNG được dùng chung một phiên: nếu trùng thì tin nhắn/báo cáo lẫn
      // nhau (đúng lỗi run thật: Worker 1 đọc phiên của Worker 2 nên báo task_id "T4"
      // trong khi đang làm "T3"). Phát hiện ⇒ đóng phiên trùng và boot lại một lần;
      // vẫn trùng thì báo lỗi thật thay vì đánh giá sai kết quả của agent.
      const dup = this.duplicateSessionOf(agent, runner);
      if (!dup) break;
      const error = `agent "${agent.name}" dùng chung phiên ${runner.sessionId || '?'} với "${dup.name}" — báo cáo của hai agent sẽ lẫn nhau`;
      this.emit('agent_error', {
        agentId: agent.id, code: 'session_collision', error,
        otherAgentId: dup.id, sessionId: runner.sessionId || '', retriable: collisions < 1
      });
      if (collisions >= 1) return { ok: false, code: 'session_collision', error };
      collisions++;
      // Phiên này đã trùng agent khác ⇒ bỏ yêu cầu resume, boot phiên mới (nếu giữ
      // lại thì lần boot sau lại rơi đúng vào phiên trùng đó).
      this.resumeSessions[agent.id] = null;
      try { await runner.close(); } catch {}
      this.runners.delete(agent.id);
      runner = this.runnerFor(agent);
      setRunner(runner);
      attempt--;                      // lần boot lại này không tính vào hạn mức model
    }
    if (err) {
      const code = (err && err.code) || 'boot_failed';
      return { ok: false, code, error: String((err && err.message) || err) };
    }
    this.emit('agent_boot', {
      agentId: agent.id, model: runner.model || want, attempt: 1,
      // T3/T2: bằng chứng nối phiên — cùng sessionId, reused=true, history đã có sẵn.
      // reused = phiên sống sẵn trong run này (T3) HOẶC vừa resume từ `--session` (T2).
      sessionId: runner.sessionId || '', reused: wasAlive || !!runner.resumed,
      resumed: !!runner.resumed,
      resumeId: (runner.spawnedWith && runner.spawnedWith.resumeId) || '',
      // Đối số THẬT đã spawn (rỗng khi boot từ phiên mới/chế độ fake).
      args: (runner.spawnedWith && runner.spawnedWith.args) || null,
      turns: Number(runner.turns) || 0, history: Number(runner.historyLength) || 0
    });
    return null;
  }

  // Gọi một agent với retry schema hữu hạn. KHÔNG retry khi lượt chưa kết thúc:
  // res.ok=false (timeout/lỗi/huỷ) là trả về luôn — chen prompt lúc agent đang chạy
  // chính là lỗi đã phá run thật.
  async askAgent(agent, prompt, parser, opts = {}) {
    if (this.cancelled) return { ok: false, code: 'cancelled' };
    let runner = this.runnerFor(agent);
    const limits = this.config.limits;
    const what = opts.what || 'báo cáo';

    // Mục 2.3+2.4: kiểm model có trong catalog TRƯỚC khi boot; boot lỗi model thì
    // kill + boot lại tới modelBootRetries lần — KHÔNG bao giờ de agent chạy bằng
    // model mặc định (free-pi rơi về DeepSeek khi không đặt được model đích).
    const pre = await this.ensureReady(agent, () => runner, r => { runner = r; });
    if (pre && pre.ok === false) return pre;

    let last = null;
    // Lỗi KHÔNG GỬI ĐƯỢC TIN (TUI của pi nuốt Enter / ui-blocked): agent chưa nhận
    // được gì và chưa tốn token, nên gửi lại ĐÚNG prompt đó là việc đúng — không
    // phải đánh task hỏng (lỗi thật: "[not_delivered] không gửi được tin cho agent
    // Worker 1" làm mất cả task dù worker không có lỗi gì).
    let deliverTries = 0;
    // -1 = vô hạn (P.eff → Infinity): trước đây vòng lặp `attempt <= -1` chạy **0 lần**
    // nên askAgent trả report_invalid ngay, rồi Leader bị đổi phụ vô cớ — đúng log
    // "[report_invalid] … chạm giới hạn leader_failover_limit".
    const maxReportTries = P.eff(limits.reportRetries);
    let reportSame = 0;      // số lần liền nhau trả cùng một mã lỗi
    let reportLastCode = '';
    for (let attempt = 0; attempt <= maxReportTries; attempt++) {
      if (this.cancelled) return { ok: false, code: 'cancelled', error: 'run bị huỷ' };
      let text = prompt;
      if (attempt > 0) {
        // Lẫn task_id giữa các lượt: nhắc đúng ID Ở ĐẦU prompt (vị trí model hay đọc nhất)
        // thay vì đập thẳng thành lỗi schema/thất bại.
        if (last && last.code === 'task_id_mismatch') {
          const want = opts.taskId || '';
          text = `APP: THIS TURN IS TASK ${want}. Your previous reply said task_id "${(last && (last.got || (last.meta && last.meta.got))) || '?'}". ` +
            `Start from scratch and reply with a fresh report for task_id "${want}" only.\n\n${prompt}`;
        } else {
          text = `${prompt}\n\nYOUR PREVIOUS REPLY WAS REJECTED by the app's validator: ${last && last.code ? last.code : 'invalid'}` +
            `${last && last.error ? ` (${last.error})` : ''}. Reply again with ONLY one fenced json block that matches the required schema exactly.`;
        }
      }
      const res = await this.withAgentQueue(agent, opts, () => runner.ask(text, {
        prefix: attempt === 0 ? (opts.prefix || '') : '',
        idleTimeoutMs: opts.idleTimeoutMs,
        maxTaskMs: opts.maxTaskMs,
        quietMs: opts.quietMs || limits.turnQuietMs,
        progressEveryMs: this.progressEveryMs,
        onProgress: info => this.reportProgress(agent, info, opts)
      }));
      if (!res.ok) {
        // Gửi lại được khi lỗi chỉ là "chưa đưa được tin vào pi" (không sửa prompt,
        // không tính vào số lần sai schema). Tối đa 2 lần để không kéo dài run.
        if (DELIVER_RETRY_CODES.has(res.code) && deliverTries < 2) {
          deliverTries++;
          this.emit('agent_error', {
            agentId: agent.id, taskId: opts.taskId || '', stepId: opts.stepId || 0, code: res.code,
            error: `chưa gửi được tin cho agent (lần ${deliverTries}) — gửi lại`
          });
          this.log(`MA ${short(this.runId)}: ${agent.name} chưa nhận được tin (${res.code}) — gửi lại lần ${deliverTries}`);
          await this.waitRetry(1500);
          attempt--;          // lần gửi lại không phải lượt trả lời sai schema
          continue;
        }
        // Lượt CHƯA xong hoặc agent chết: không gửi gì thêm.
        return res;
      }
      const parsed = parser(res.text);
      if (parsed && parsed.ok) {
        return { ok: true, parsed, text: res.text, tools: res.tools || { names: [], edited: [] }, ms: res.ms, partial: res.text };
      }
      last = parsed || { ok: false, code: 'invalid' };
      if (last.code === 'task_id_mismatch') {
        this.emit('report_id_mismatch', {
          agentId: agent.id, taskId: opts.taskId || '', expect: opts.taskId || '',
          got: (last && last.got) || (last && last.meta && last.meta.got) || '', attempt: attempt + 1
        });
      }
      this.emit('agent_error', {
        agentId: agent.id, taskId: opts.taskId || '', stepId: opts.stepId || 0, code: last.code || 'invalid',
        error: `sai định dạng ${what} (lần ${attempt + 1}/${P.isUnlimited(limits.reportRetries) ? '∞' : limits.reportRetries + 1}): ${last.error || last.code}`
      });
      this.log(`MA ${short(this.runId)}: ${agent.name} trả ${what} sai schema (${last.code}) — thử lại`);
      reportSame = last.code === reportLastCode ? reportSame + 1 : 1;
      reportLastCode = last.code;
      // Van an toàn khi reportRetries = -1: đừng quay vô hạn với một model không sửa được.
      if (reportSame >= SAME_FAIL_LIMIT) {
        this.emit('agent_error', {
          agentId: agent.id, taskId: opts.taskId || '', stepId: opts.stepId || 0, code: last.code || 'invalid',
          error: `${what} sai định dạng "${last.code}" ${reportSame} lần liền — dừng thử lại dù giới hạn là vô hạn`
        });
        this.log(`MA ${short(this.runId)}: ${agent.name} lặp lỗi "${last.code}" ${reportSame} lần liền — dừng thử lại`);
        break;
      }
    }
    return { ok: false, code: (last && last.code) || 'report_invalid', error: last && last.error };
  }

  // Một bước điều phối của Leader, tự chuyển sang Leader phụ khi chính hỏng/timeout.
  // Mỗi bước có stepId; chỉ MỘT câu trả lời được chốt cho mỗi stepId (chống race).
  async leaderStep({ basePrompt, parse, what = 'quyết định', taskId = '' }) {
    const limits = this.config.limits;
    const backup = this.backupLeader();
    const stepId = ++this.stepSeq;
    this.leaderTryBackup = false;
    let failovers = 0;
    const failures = new Map();

    while (true) {
      const useBackup = !!backup && (this.stayOnBackup || this.leaderTryBackup);
      const agent = useBackup ? backup : this.primaryLeader();
      if (!agent) return { ok: false, code: 'no_leader', error: 'không có Leader trong cấu hình' };

      // Leader phụ tiếp quản: gửi kèm trạng thái + phần trả lời dở của chính.
      const prompt = useBackup && this.leaderPartial
        ? P.buildLeaderHandoffPrompt({ basePrompt, partial: this.leaderPartial, reason: this.leaderReason, stepId, agentName: agent.name })
        : basePrompt;

      const idleMs = (useBackup ? limits.leaderFailoverSec : limits.leaderSoftTimeoutSec) * 1000;
      const maxMs = limits.leaderFailoverSec * 1000;
      const res = await this.askAgent(agent, prompt, parse, {
        prefix: this.prefixFor(agent), stepId, what, taskId,
        idleTimeoutMs: idleMs, maxTaskMs: maxMs
      });

      if (res.ok) {
        if (this.appliedSteps.has(stepId)) {
          this.emit('agent_error', { agentId: agent.id, stepId, code: 'stale_step', error: 'bỏ câu trả lời muộn của bước đã chốt' });
          return { ok: false, code: 'stale_step', error: 'câu trả lời muộn bị bỏ' };
        }
        this.appliedSteps.add(stepId);
        if (!useBackup) { this.primaryFailStreak = 0; this.leaderPartial = ''; }
        else if (!limits.leaderSwitchBack) this.stayOnBackup = true;
        return { ...res, agent, stepId, usedBackup: useBackup };
      }
      if (res.code === 'cancelled') return res;

      this.leaderPartial = res.partial || this.leaderPartial || '';
      this.leaderReason = res.code || 'failed';
      const queue = isQueueError(res.error);
      this.emit('agent_error', {
        agentId: agent.id, stepId, code: res.code || 'leader_failed',
        error: String(res.error || '').slice(0, 300), queue: queue || undefined
      });

      // Không cấu hình Leader phụ ⇒ giữ nguyên hành vi cũ.
      if (!backup) return res;
      // Gateway tự đổi model: mọi agent đều bị đổi y như nhau, đổi Leader không giải
      // quyết gì ⇒ dừng run để người dùng xác nhận, không quay vòng Leader↔Leader phụ.
      if (res.code === 'model_swap') return res;

      // -1 = vô hạn: `failovers >= -1` đúng ngay lần đầu ⇒ run chết với
      // "đã chuyển Leader 0/-1 lần" (lỗi thật 10/12). Chỉ chặn khi CÓ trần thật.
      const maxFailovers = P.eff(limits.leaderMaxFailovers);
      const key = agent.id + ':' + this.leaderReason;
      failures.set(key, (failures.get(key) || 0) + 1);
      if (failures.get(key) >= SAME_FAIL_LIMIT && !Number.isFinite(maxFailovers)) {
        const error = `${agent.name} lặp lỗi ${this.leaderReason} ${SAME_FAIL_LIMIT} lần khi đổi Leader`;
        this.emit('limit_hit', { reason: 'leader_failover_limit', detail: error });
        return { ok: false, code: 'leader_failover_limit', error };
      }
      if (failovers >= maxFailovers) {
        this.emit('limit_hit', { reason: 'leader_failover_limit', detail: `đã chuyển Leader ${failovers}/${P.isUnlimited(limits.leaderMaxFailovers) ? '∞' : limits.leaderMaxFailovers} lần` });
        return { ok: false, code: 'leader_failover_limit', error: `chuyển Leader quá ${limits.leaderMaxFailovers} lần trong run` };
      }

      // F1 = KILL: dừng hẳn PTY của agent vừa hỏng (nhẹ process, không có trả lời muộn).
      // close() chứ không stop(): lần sau agent có thể boot lại bình thường.
      try { await this.runnerFor(agent).close(); } catch {}
      this.runners.delete(agent.id);
      failovers++;

      if (!useBackup) {
        this.primaryFailStreak++;
        this.leaderTryBackup = true;
        if (this.primaryFailStreak >= 2 || !limits.leaderSwitchBack) this.stayOnBackup = true;
        this.emit('leader_switch', {
          stepId, from: agent.id, to: backup.id, reason: this.leaderReason, queue: queue || undefined,
          primaryFailStreak: this.primaryFailStreak, stayOnBackup: this.stayOnBackup
        });
      } else {
        this.leaderTryBackup = false;
        this.stayOnBackup = false;
        this.primaryFailStreak = 0;
        const prim = this.primaryLeader();
        this.emit('leader_switch_back', { stepId, from: agent.id, to: prim ? prim.id : '', reason: this.leaderReason });
      }
    }
  }

  // ------------------------------------------------------------ bước 1: kế hoạch

  async plan() {
    const prompt = P.buildLeaderPlanPrompt({ goal: this.goal, config: this.config });
    const res = await this.leaderStep({
      basePrompt: prompt, what: 'kế hoạch',
      parse: text => P.parsePlan(text, { maxTasks: this.config.limits.maxTasks })
    });
    if (!res.ok) {
      if (['stream_broken', 'idle_timeout', 'network'].includes(res.code)) {
        throw this.fail(res.code, res.error || 'Kết nối tới model bị gián đoạn khi lập kế hoạch');
      }
      throw this.fail(res.code === 'model_swap' ? 'model_swap'
        : (res.code === 'leader_failover_limit' ? 'leader_failover_limit' : 'plan_invalid'),
        `Leader không tạo được kế hoạch hợp lệ: ${res.error || res.code}`);
    }
    const tasks = this.addTasks(res.parsed.tasks);
    this.emit('plan', {
      tasks: tasks.map(t => ({ id: t.id, title: t.title, deps: t.deps })),
      notes: res.parsed.notes || '', agentId: res.agent ? res.agent.id : '', usedBackup: !!res.usedBackup
    });
    this.log(`MA ${short(this.runId)}: kế hoạch ${tasks.length} task`);
  }

  fail(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }

  // ------------------------------------------------------------ bước 2: chạy task

  async runBatch(ready) {
    const workers = this.workerAgents();
    const slots = Math.min(this.config.limits.maxWorkers, workers.length);
    // Ưu tiên việc chưa chạy để lỗi mạng của một việc không chiếm mọi lượt.
    const batch = [...ready].sort((a,b) => a.attempts - b.attempts).slice(0, slots);

    // Chia runner: mỗi task một worker, xoay vòng để chia đều việc.
    const picked = [];
    for (let i = 0; i < batch.length; i++) {
      const w = workers[(this.workerOffset + i) % workers.length];
      picked.push({ task: batch[i], worker: w });
    }

    this.workerOffset = (this.workerOffset + batch.length) % workers.length;
    await Promise.all(picked.map(({ task, worker }) => this.runTask(task, worker).catch(err => {
      if (this.cancelled) return;
      this.clearProgress(task.id);
      task.status = 'failed';
      task.error = String((err && err.message) || err);
      task.endedAt = now();
      this.emit('agent_error', { agentId: worker.id, taskId: task.id, code: (err && err.code) || 'error', error: task.error });
    })));
  }

  async runTask(task, worker) {
    if (this.cancelled || task.status !== 'queued') return;
    const limits = this.config.limits;
    task.status = 'running';
    task.error = '';
    task.attempts++;
    task.startedAt = now();
    task.agentId = worker.id;

    const prompt = P.buildWorkerPrompt({
      task,
      agentName: worker.name,
      templates: this.config.templates,
      limits,
      extraInstruction: task.retryInstruction || '',
      priorNotes: (task.priorReport || task.report) ? P.reportDigest(task.title, task.priorReport || task.report, 1200) : ''
    });

    // `text` = nội dung THẬT của lượt giao việc (đầu prompt vừa gửi worker) — MindMap
    // chạy chữ dọc dây bằng chữ thật, không dùng nhãn hằng kiểu 'giao việc'.
    this.emit('task_start', {
      taskId: task.id, title: task.title, agentId: worker.id, agentName: worker.name,
      attempt: task.attempts, text: P.truncate(oneLine(prompt), 240)
    });

    const res = await this.askAgent(worker, prompt, text => P.parseReport(text, {
      taskId: task.id,
      maxOutputChars: limits.maxOutputChars
    }), {
      prefix: task.attempts === 1 ? this.prefixFor(worker) : '', taskId: task.id, what: 'báo cáo',
      idleTimeoutMs: limits.idleTimeoutSec * 1000, maxTaskMs: limits.maxTaskSec * 1000
    });

    if (this.cancelled) return;
    if (!res.ok) {
      // Lỗi TẠM THỜI (429/503/stream đứt/mất mạng) không được giết task: xếp lại hàng
      // đợi rồi chạy lại, giống Ultimate Retry của tab chat thường. Đếm riêng và trần
      // cứng 5 lần để không quay vô hạn dù người dùng đặt maxRetries = -1.
      const transientTries = Number(task.transientTries) || 0;
      // Một lần thử lại sau khi im lặng đã tốn cả khoảng chờ. Nếu vẫn
      // không có dữ liệu thì chuyển cho Leader xử lý thay vì đợi 5 lượt.
      const retryLimit = res.code === 'idle_timeout' ? 1 : 5;
      if (!this.cancelled && isTransientMaError(res) && transientTries < retryLimit) {
        task.transientTries = transientTries + 1;
        task.status = 'queued';
        task.error = `${res.error || res.code}`;
        task.endedAt = 0;
        this.clearProgress(task.id);
        this.emit('retry', { taskId: task.id, instruction: `lỗi tạm thời: ${task.error}`, attempt: task.attempts + 1 });
        this.emit('task_queued', { taskId: task.id, title: task.title, attempt: task.attempts + 1 });
        await this.waitRetry(Math.min(8000, 1000 * Math.pow(2, task.transientTries - 1)));
        return;
      }
      task.status = res.code === 'cancelled' ? 'cancelled' : 'failed';
      // Ghi cả `partial` để người dùng đọc được agent đã làm tới đâu (vào event → JSONL run).
      task.error = `${res.error || res.code}`;
      task.partial = res.partial ? P.truncate(res.partial, limits.maxOutputChars) : '';
      task.endedAt = now();
      this.clearProgress(task.id);
      if (res.code !== 'cancelled') {
        this.emit('task_report', {
          taskId: task.id, status: task.status, error: task.error, code: res.code || '',
          idleSec: res.idleMs ? Math.round(res.idleMs / 1000) : 0,
          partial: task.partial ? P.truncate(task.partial, 4000) : '', warnings: [],
          // Chữ chạy trên dây: phần đầu phản hồi THẬT (lỗi/đoạn đã làm) — không phải nhãn hằng.
          text: P.truncate(oneLine(task.error || task.partial || res.code || ''), 240)
        });
      }
      return;
    }

    task.report = res.parsed.report;
    task.warnings = crossCheck(task.report, res.tools);
    this.clearProgress(task.id);
    this.emit('task_report', {
      taskId: task.id, status: task.report.status, summary: task.report.summary,
      warnings: task.warnings, ms: res.ms,
      // Chữ chạy trên dây = phần đầu phản hồi THẬT của worker (summary báo cáo).
      text: P.truncate(oneLine(task.report.summary || ''), 240)
    });

    if (task.report.status !== 'completed') {
      // Worker tự nói thất bại/bị chặn → để Leader quyết (có thể retry).
      task.status = 'waiting';
      task.endedAt = now();
      return;
    }

    task.status = 'waiting';
    await this.testTask(task);
  }

  // Tester chạy tuần tự qua một chuỗi promise (chỉ có 1 Tester).
  testTask(task) {
    const run = () => this._testTask(task);
    this.testerChain = this.testerChain.then(run, run);
    return this.testerChain;
  }

  async _testTask(task) {
    if (this.cancelled || !task.report) return;
    const tester = this.testerAgent();
    const limits = this.config.limits;
    const prompt = P.buildTesterPrompt({
      task,
      agentName: tester.name,
      templates: this.config.templates,
      limits,
      report: task.report
    });
    // Thử lại riêng Tester trong cùng hàng đợi, giữ báo cáo và số lượt Worker.
    const deadline = Math.min(this.startedAt + limits.runTimeoutSec * 1000, now() + limits.maxTaskSec * 1000);
    let res;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (this.cancelled) return;
      const remaining = deadline - now();
      if (remaining <= 0) {
        res ??= { ok: false, code: 'max_task', error: 'hết thời gian kiểm tra' };
        break;
      }
      this.emit('test_start', {
        taskId: task.id, agentId: tester.id, agentName: tester.name, attempt,
        text: P.truncate(oneLine(prompt), 240)
      });
      res = await this.askAgent(tester, prompt, text => P.parseTesterReport(text, {
        taskId: task.id, maxOutputChars: limits.maxOutputChars
      }), {
        prefix: this.prefixFor(tester), taskId: task.id, what: 'báo cáo nghiệm thu',
        idleTimeoutMs: limits.idleTimeoutSec * 1000, maxTaskMs: remaining
      });
      if (this.cancelled) return;
      const delay = attempt * 2000;
      if (res.ok || attempt === 3 || !isTransientMaError(res) || now() + delay >= deadline) break;
      this.emit('agent_error', {
        agentId: tester.id, taskId: task.id, code: res.code,
        error: `Tester sẽ thử lại sau ${delay / 1000}s (lượt ${attempt + 1}/3) — ${res.error || res.code}`
      });
      await this.waitRetry(delay);
    }

    if (!res.ok) {
      task.testerError = res.error || res.code || 'lỗi kiểm tra';
      task.status = 'failed';
      task.error = 'Tester chưa xác minh được — ' + task.testerError;
      task.endedAt = now();
      this.clearProgress(task.id);
      if (res.code !== 'cancelled') {
        this.emit('verdict', {
          taskId: task.id, verdict: 'INCONCLUSIVE',
          summary: `Tester không trả được báo cáo hợp lệ: ${task.testerError}`,
          text: P.truncate(oneLine(`Tester không trả được báo cáo hợp lệ: ${task.testerError}`), 240)
        });
      }
      return;
    }

    task.testerError = '';
    task.verdict = res.parsed.report;
    task.endedAt = now();
    this.clearProgress(task.id);
    this.emit('verdict', {
      taskId: task.id,
      verdict: task.verdict.verdict,
      summary: task.verdict.summary,
      issues: task.verdict.issues,
      // Chữ chạy trên dây = phần đầu kết luận THẬT của Tester.
      text: P.truncate(oneLine(task.verdict.summary || ''), 240)
    });
    // Chỉ PASS mới đóng task. FAIL/INCONCLUSIVE để Leader quyết (retry/finish/new_tasks).
    task.status = task.verdict.verdict === 'PASS' ? 'completed' : 'waiting';
  }

  // ------------------------------------------------------------ bước 3: Leader quyết định

  async decide() {
    const leader = this.leaderAgent();
    const limits = this.config.limits;
    const planSnapshot = [...this.tasks.values()].map(t => ({ id: t.id, title: t.title, status: t.status, deps: t.deps }));
    const reports = [...this.tasks.values()]
      .filter(t => t.report)
      .map(t => ({ taskId: t.id, title: t.title, report: t.report }));
    // Tester: gộp verdict của các task vừa chạy (mới nhất trước) thành một khối.
    const verdicts = [...this.tasks.values()].filter(t => t.verdict);
    const verdict = verdicts.length
      ? {
          verdict: aggregateVerdict(verdicts.map(t => t.verdict.verdict)),
          summary: verdicts.map(t => `${t.id}: ${t.verdict.verdict} — ${t.verdict.summary || ''}`).join('\n'),
          criteria: verdicts.flatMap(t => t.verdict.criteria || []),
          evidence: verdicts.flatMap(t => t.verdict.evidence || []),
          issues: verdicts.flatMap(t => t.verdict.issues || []),
          suggestions: verdicts.flatMap(t => t.verdict.suggestions || [])
        }
      : null;

    const prompt = P.buildLeaderDecisionPrompt({
      goal: this.goal,
      plan: planSnapshot,
      reports,
      verdict,
      round: this.round,
      limits,
      templates: this.config.templates,
      // -1 = vô hạn: gửi -1 để prompt nói rõ "không giới hạn" thay vì số âm vô nghĩa.
      roundsLeft: P.isUnlimited(limits.maxRounds) ? -1 : Math.max(0, limits.maxRounds - this.round),
      retriesLeft: limits.maxRetries
    });
    // Mục 3.2: nhiều báo cáo về trong lúc Leader bận → gửi MỘT lượt gồm tất cả
    // (prompt đã đánh số từng task + bọc untrusted), không gửi lần lượt từng cái.
    if (reports.length >= 2) {
      this.emit('report_batched', { count: reports.length, taskIds: reports.map(r => r.taskId), stepId: this.stepSeq + 1 });
    }

    const knownTaskIds = [...this.tasks.keys()];
    const parser = text => P.parseDecision(text, { knownTaskIds, limits, idOffset: this.tasks.size });
    let promptUsed = prompt;
    let transientFailures = 0;

    // Leader không được "kết luận" khi còn task chưa chạy: hỏi lại một lần, nếu vẫn
    // vậy thì kết thúc run với lý do finish_pending (KHÔNG coi là thành công).
    // Vòng này không phải "thử lại schema" (việc đó ở askAgent) mà là "hỏi lại MỘT lần
    // khi Leader kết luận sớm" ⇒ -1 (vô hạn) vẫn chỉ hỏi lại 1 lần, tránh lặp vô tận.
    const maxDecisionTries = P.isUnlimited(limits.reportRetries) ? 1 : limits.reportRetries;
    for (let attempt = 0; attempt <= maxDecisionTries; attempt++) {
      const res = await this.leaderStep({ basePrompt: promptUsed, parse: parser, what: 'quyết định' });
      if (!res.ok) {
        // Lỗi TẠM THỜI (429/503/mất mạng): hỏi lại Leader thay vì giết cả run.
        const transientTries = P.isUnlimited(limits.reportRetries) ? 3 : Math.max(1, limits.reportRetries);
        if (!this.cancelled && transientFailures < transientTries && isTransientMaError(res)) {
          const wait = Math.min(8000, 1000 * Math.pow(2, transientFailures++));
          this.emit('agent_error', {
            agentId: res.agent ? res.agent.id : '', code: res.code || 'agent_error', stepId: res.stepId,
            error: `lỗi tạm thời khi hỏi Leader — thử lại sau ${Math.round(wait / 1000)}s (${transientFailures}/${transientTries})`
          });
          this.log(`↻ Leader lỗi tạm thời (${res.code || 'agent_error'}) — thử lại ${transientFailures}/${transientTries}`);
          await this.waitRetry(wait);
          attempt--;
          continue;
        }
        const raw = res.code || 'error';
        const code = raw === 'model_swap' ? 'model_swap'
          : (raw === 'leader_failover_limit' ? 'leader_failover_limit' : 'decision_invalid');
        // Giữ MÃ LỖI THẬT trong thông điệp (mục 6): trước đây 429 bị đổi thành
        // "không ra được quyết định hợp lệ" nên rất khó chẩn đoán.
        throw this.fail(code, `Leader không ra được quyết định hợp lệ [${raw}]: ${res.error || ''}`);
      }
      const d = res.parsed;
      const pending = [...this.tasks.values()].filter(t => t.status !== 'completed').length;
      if (d.decision === 'continue' && !this.readyTasks().length && attempt < maxDecisionTries) {
        promptUsed = prompt + '\nNo queued task is ready. Retry a failed prerequisite, add a necessary task, or finish if all tasks passed.';
        continue;
      }
      if (d.decision !== 'finish' || !pending) { d.stepId = res.stepId; d.usedBackup = !!res.usedBackup; return d; }

      this.emit('agent_error', {
        agentId: res.agent ? res.agent.id : '', code: 'finish_with_pending', stepId: res.stepId,
        error: `Leader muốn kết luận nhưng còn ${pending} task chưa xong`
      });
      if (attempt >= maxDecisionTries) {
        d.finishWithPending = pending;
        d.stepId = res.stepId;
        return d;
      }
      promptUsed = `${prompt}\n\nNOTE FROM THE APP: you returned decision=finish but ${pending} task(s) have not passed verification. ` +
        'That is not allowed. Retry failed or blocked prerequisites first. Continue only when a queued task is ready. Finish only when all tasks have passed.';
    }
    throw this.fail('decision_invalid', 'không lấy được quyết định');
  }

  applyDecision(d) {
    // `text` = lý do THẬT của Leader trong lượt quyết định (Leader→cả nhóm).
    this.emit('decision', { decision: d.decision, reason: d.reason || '', text: P.truncate(oneLine(d.reason || ''), 240) });

    if (d.decision === 'finish' && this.byStatus('failed').some(t => t.testerError)) {
      return this.finishRun('tester_error');
    }
    if (d.decision === 'finish') {
      if (d.finishWithPending || [...this.tasks.values()].some(t => t.status !== 'completed')) {
        this.emit('limit_hit', { reason: 'finish_with_pending', detail: `còn ${[...this.tasks.values()].filter(t => t.status !== 'completed').length} task chưa xong` });
        return this.finishRun('finish_pending');
      }
      return this.finishRun('finish', d.final_summary);
    }

    if (d.decision === 'retry') {
      for (const r of d.retry || []) {
        const task = this.tasks.get(r.taskId);
        if (!task) continue;
        if (task.status === 'queued') continue;
        const signature = JSON.stringify([task.error, task.report?.summary, task.verdict?.summary, r.instruction]);
        task.repeats = signature === task.retrySignature ? task.repeats + 1 : 1;
        task.retrySignature = signature;
        if (task.repeats >= SAME_FAIL_LIMIT) {
          this.errorText = `${task.id} lặp cùng kết quả và yêu cầu làm lại ${task.repeats} lần`;
          this.emit('limit_hit', { reason: 'no_progress', detail: this.errorText });
          return this.finishRun('no_progress');
        }
        // -1 = vô hạn: `attempts > -1` đúng ngay lần đầu ⇒ mọi lần xin làm lại đều bị
        // chặn (lỗi cũ với maxRetries = -1). Chỉ chặn khi có trần thật.
        if (!P.isUnlimited(this.config.limits.maxRetries) && task.attempts - (task.transientTries || 0) > this.config.limits.maxRetries) {
          task.status = 'failed';
          task.error = `hết lượt làm lại (${task.attempts}/${this.config.limits.maxRetries})`;
          task.endedAt = now();
          this.emit('task_report', { taskId: task.id, status: 'failed', error: task.error, warnings: [] });
          continue;
        }
        task.status = 'queued';
        task.retryInstruction = r.instruction || '';
        task.verdict = null;
        task.endedAt = 0;
        // D3: xoá dấu vết lần trước để badge/lỗi cũ không còn hiện sai.
        task.error = '';
        task.partial = '';
        task.testerError = '';
        task.warnings = [];
        task.priorReport = task.report || task.priorReport || null;
        task.report = null;
        this.emit('retry', { taskId: task.id, instruction: r.instruction || '', attempt: task.attempts + 1 });
        this.emit('task_queued', { taskId: task.id, title: task.title, attempt: task.attempts + 1 });
      }
      return null;
    }

    if (d.decision === 'new_tasks') {
      const room = this.maxTotalTasks - this.tasks.size;
      const list = (d.tasks || []).slice(0, Math.max(0, room));
      if (list.length) this.addTasks(list);
      if (list.length < (d.tasks || []).length) {
        this.emit('limit_hit', { reason: 'max_total_tasks', detail: `chỉ nhận thêm ${list.length} task (trần ${this.maxTotalTasks})` });
      }
      return null;
    }

    return null;    // continue
  }

  // ------------------------------------------------------------ vòng chính

  async loop() {
    this.status = STATUS.RUNNING;
    const limits = this.config.limits;

    while (true) {
      if (this.cancelled) return this.finishRun('cancelled');
      if (now() - this.startedAt > limits.runTimeoutSec * 1000) {
        this.emit('limit_hit', { reason: 'run_timeout', detail: `quá ${limits.runTimeoutSec}s` });
        return this.finishRun('limit_time');
      }

      this.failBlockedDeps();
      const ready = this.readyTasks();
      if (ready.length) {
        this.log(`MA ${short(this.runId)}: vòng ${this.round + 1} — chạy ${Math.min(ready.length, limits.maxWorkers)} task song song`);
        await this.runBatch(ready);
        if (this.cancelled) return this.finishRun('cancelled');
        // Tiếp tục kế hoạch đã duyệt khi các phụ thuộc đã PASS.
        // Chỉ hỏi Leader khi cần xử lý kết quả hoặc chốt cả kế hoạch.
        if (this.readyTasks().length && !this.byStatus('waiting').length &&
            !this.byStatus('failed').length) continue;
      }

      if (this.byStatus('failed').some(t => t.testerError) && !this.readyTasks().length) {
        return this.finishRun('tester_error');
      }

      // -1 = vô hạn: `round >= -1` đúng ở vòng đầu ⇒ run dừng ngay với limit_rounds.
      // Bỏ trần chỉ khi CÓ trần thật; chống treo vẫn nhờ runTimeoutSec + no_progress.
      if (!P.isUnlimited(limits.maxRounds) && this.round >= limits.maxRounds) {
        this.emit('limit_hit', { reason: 'max_rounds', detail: `đã ${this.round}/${limits.maxRounds} vòng` });
        return this.finishRun('limit_rounds');
      }
      this.round++;

      const decision = await this.decide();
      if (this.cancelled) return this.finishRun('cancelled');
      const stop = this.applyDecision(decision);
      if (stop) return stop;

      // Không còn việc nào chạy được và Leader cũng không tạo việc mới ⇒ dừng,
      // tránh vòng lặp vô ích (chưa chạm trần vòng nhưng không tiến được).
      if (!this.readyTasks().length && !this.byStatus('running').length) {
        if (this.byStatus('failed').some(t => t.testerError)) return this.finishRun('tester_error');
        this.emit('limit_hit', { reason: 'no_progress', detail: 'không còn task nào chạy được' });
        return this.finishRun('no_progress');
      }
    }
  }

  // ------------------------------------------------------------ trạng thái cho UI

  getState() {
    return {
      runId: this.runId,
      tabId: this.tabId,
      status: this.status,
      goal: this.goal,
      folder: this.folder,
      mode: this.mode,
      round: this.round,
      limits: this.config ? this.config.limits : P.LIMITS_DEFAULT,
      // Mục 6.1: đồng hồ còn lại của cả run (giây) để panel hiện.
      remainingSec: this.config && this.startedAt && (this.status === STATUS.RUNNING || this.status === STATUS.PLANNING)
        ? Math.max(0, Math.round(this.config.limits.runTimeoutSec - (now() - this.startedAt) / 1000))
        : null,
      // Đồng hồ "đang làm" cho UI (không phải event → timeline không phình).
      progress: [...this.progress.values()],
      agents: this.config ? this.config.agents.map(a => ({ ...a })) : [],
      // Phần B: Leader nào đang dùng, đã phải chuyển bao nhiêu lần, có đang giữ phụ không.
      leader: this.config ? {
        primary: (this.primaryLeader() || {}).id || '',
        backup: (this.backupLeader() || {}).id || '',
        onBackup: !!(this.backupLeader() && (this.stayOnBackup || this.leaderTryBackup)),
        stayOnBackup: !!this.stayOnBackup,
        primaryFailStreak: this.primaryFailStreak,
        step: this.stepSeq
      } : null,
      tasks: [...this.tasks.values()].map(t => ({
        id: t.id, title: t.title, goal: t.goal, deps: t.deps, acceptance: t.acceptance,
        status: t.status, attempts: t.attempts, agentId: t.agentId,
        report: t.report, verdict: t.verdict, warnings: t.warnings, error: t.error, testerError: t.testerError,
        partial: t.partial || '', startedAt: t.startedAt, endedAt: t.endedAt
      })),
      filesChanged: !!this.filesChanged,
      files: [...this.projectFiles],
      events: this.events.slice(-200),
      finalSummary: this.finalSummary,
      endReason: this.endReason,
      error: this.errorText,
      startedAt: this.startedAt,
      endedAt: this.endedAt
    };
  }
}

// Gộp nhiều verdict thành một: có FAIL thì FAIL, còn lại INCONCLUSIVE nếu có,
// ngược lại PASS. (Chỉ để Leader thấy bức tranh chung, không thay verdict từng task.)
function aggregateVerdict(list) {
  if (list.includes('FAIL')) return 'FAIL';
  if (list.includes('INCONCLUSIVE')) return 'INCONCLUSIVE';
  return 'PASS';
}

// Dấu hiệu hàng đợi/quá tải của nhà cung cấp. NGUỒN: `errorMessage` của assistant
// message có stopReason=error trong session JSONL (đã đo trên session thật:
// "The stream was interrupted by a temporary…"), hoặc errorText khi boot lỗi.
// CHỈ dùng để quyết định chuyển Leader — không bao giờ đưa nguyên văn vào prompt agent khác.
const QUEUE_RE = /(^|\D)(503|429|502|504)(\D|$)|rate.?limit|queue|temporar|overload|capacity|too many|timed?\s?out|timeout|disconnect|EAI_AGAIN|ECONNRESET/i;
function isQueueError(text) {
  return QUEUE_RE.test(String(text || ''));
}

// Mã lỗi nghĩa là "tin CHƯA vào được pi" (agent chưa làm gì, chưa tốn token) —
// gửi lại được, khác với lỗi thật của lượt (agent_busy/agent_exited/idle_timeout…).
const DELIVER_RETRY_CODES = new Set(['not_delivered', 'ui_blocked']);

// Số lần CÙNG MỘT lỗi lặp lại liên tiếp thì thôi, kể cả khi giới hạn là -1 (vô hạn).
// -1 nghĩa là "không đặt trần cho run dài", KHÔNG phải "đốt credit vào một model
// hỏng mãi": 5 lần liền cùng một mã lỗi là model/hạ tầng không sửa được bằng cách thử lại.
const SAME_FAIL_LIMIT = 5;

// Đối chiếu "khai đã sửa file" với tool edit/write thật trong phiên của agent.
function crossCheck(report, tools) {
  const warns = [];
  const edited = new Set(((tools && tools.edited) || []).map(p => String(p).toLowerCase()));
  const claimed = report.changes_made || [];
  if (claimed.length && !edited.size) {
    warns.push('báo cáo khai đã sửa file nhưng phiên không có tool edit/write nào');
  } else {
    for (const f of claimed) {
      const key = String(f).toLowerCase();
      if (![...edited].some(e => e === key || e.endsWith(key) || key.endsWith(e))) {
        warns.push(`khai sửa "${f}" nhưng không thấy trong log tool`);
      }
    }
  }
  if (edited.size && !claimed.length) {
    warns.push(`phiên có sửa file (${[...edited].slice(0, 3).join(', ')}) nhưng báo cáo không khai`);
  }
  return warns;
}

module.exports = { MultiAgentRun, STATUS, aggregateVerdict, crossCheck, isQueueError, QUEUE_RE, isTransientMaError };

// Lỗi TẠM THỜI của nhà cung cấp: đáng thử lại ở tầng MA. Dùng lại đúng bộ mã của tab
// chat thường (agent/agent-tab.js) để hai nơi không lệch nhau, nhưng đổi shape trước
// khi gọi vì runner MA trả { ok, code, error } chứ không phải { stopped, error:{…} }.
const TRANSIENT_MA_ALWAYS = /^(rate_limit|queue_full|session_limit|http_50[234]|stream_broken|idle_timeout|network)$/;
const NOT_TRANSIENT_MA = /^(cancelled|model_swap|max_steps|max_task|agent_busy|no_auth|no_model|no_token)$/;
function isTransientMaError(res) {
  if (!res || res.ok) return false;
  const code = String(res.code || '');
  if (NOT_TRANSIENT_MA.test(code)) return false;
  if (TRANSIENT_MA_ALWAYS.test(code)) return true;
  if (isTransientTurnError({ ok: false, stopped: 'error', error: { code, message: String(res.error || '') } })) return true;
  return isQueueError(res.error);
}
