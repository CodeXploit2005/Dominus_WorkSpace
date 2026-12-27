// Chạy MỘT agent con và trả về text cuối cùng của nó.
//
// Hai cài đặt cùng một interface:
//   * ApiRunner  — agent thật: gọi thẳng API (TabRunner chạy TUI đã bị xoá ở 2.7.7).
//   * FakeRunner — test/CI: trả lời theo kịch bản, không spawn process, không tốn token.
//
// LƯU Ý SỬA LỖI (run thật 13:46): trước đây `ask()` cắt lượt khi "có text + im 2,5s",
// nên đoạn text GIỮA lượt (trước khi gọi tool) bị coi là câu trả lời; orchestrator gửi
// prompt "báo cáo sai" vào đúng lúc agent đang chạy ⇒ phá lượt ⇒ hết 300s bị kill.
// Nay việc quyết định nằm ở ma-turn.js, dựa trên `stopReason` thật của pi
// ("stop" = xong, "toolUse" = còn chạy, "error" = hỏng) và timeout theo TIẾN TRIỂN.

const path = require('node:path');
const fs = require('node:fs');

const P = require('./ma-protocol');
const T = require('./ma-turn');

const POLL_MS = 400;

// (2.7.7) Đã bỏ agentDir riêng + default-model.json: MA gọi thẳng API nên không còn
// cần ghim model qua harness config như thời TUI. provider/model lấy từ agent.model.

function safeSeg(s, max = 48) {
  return String(s || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max) || 'agent';
}

// "provider/id" → { provider, id }; id có thể chứa '/'. null nếu không hợp lệ.
function splitModelRef(ref) {
  const want = String(ref || '').trim();
  const slash = want.indexOf('/');
  if (slash <= 0 || slash === want.length - 1) return null;
  return { provider: want.slice(0, slash), id: want.slice(slash + 1) };
}

class MaError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// Text của các lượt assistant mới (parts kiểu text), kèm tool call đã thấy — dùng
// để đối chiếu "báo cáo khai sửa file" với "tool edit/write thật".
function collectSince(messages, fromIndex) {
  const texts = [];
  const toolNames = [];
  const edited = [];
  for (let i = fromIndex; i < messages.length; i++) {
    const m = messages[i];
    if (!m || m.role !== 'assistant' || !Array.isArray(m.parts)) continue;
    const t = m.parts.filter(p => p.kind === 'text' && p.text).map(p => p.text).join('\n').trim();
    if (t) texts.push(t);
    for (const p of m.parts) {
      if (p.kind !== 'tool' || !p.name) continue;
      toolNames.push(p.name);
      if (p.name === 'edit' || p.name === 'write' || p.name === 'multiedit') {
        const a = p.args || {};
        const path = a.path || a.file_path || a.filePath || '';
        if (typeof path === 'string' && path) edited.push(path);
      }
    }
  }
  return { texts, toolNames, edited };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

// File session của một id trong folder: resume CHỈ có nghĩa khi file này tồn tại
// (pi sẽ không tìm được phiên cũ và lặng lẽ mở phiên mới).
function sessionFileFor(folder, id) {
  if (!id) return null;
  try { return require('./session-log').fileForSession(folder, id); } catch { return null; }
}

const RESCUE_TEXT = 'APP: you have been running long. Reply NOW with your final answer/report in the required JSON schema, using what you have. Do not start new work.';

// ---------------------------------------------------------------- FakeRunner

// Kịch bản: mỗi lần ask lấy một phần tử (hết thì lặp phần tử cuối):
//   { text } | { text, tools } | { error, code } | { hang:true, code:'idle_timeout' }
class FakeRunner {
  constructor({ agent, script = [], limits = P.LIMITS_DEFAULT, delayMs = 0, resumeSessionId = null, onEvent = null }) {
    this.agent = agent;
    this.script = Array.isArray(script) ? script.slice() : script;
    this.limits = limits || P.LIMITS_DEFAULT;
    this.delayMs = delayMs;
    this.calls = [];
    this.history = [];          // mọi prompt đã gửi — thay cho messages của phiên thật
    this.turns = 0;
    this.dead = true;           // chưa boot; boot() đặt false, stop()/close() đặt true
    this.aborted = false;
    this.busy = false;
    this.booted = 0;
    this.prefixed = false;
    // Giống TabRunner: nhận phiên cần resume để test được đường nối phiên khi
    // app khởi động lại (không spawn process, không tốn token).
    this.resumeSessionId = typeof resumeSessionId === 'string' && resumeSessionId ? resumeSessionId : null;
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    this.resumed = false;
    this.spawnedWith = null;
  }

  get sessionId() { return this.sessionIdValue || null; }
  get historyLength() { return this.history.length; }
  get tabRef() { return this.tabValue || null; }

  event(type, detail) {
    try { if (this.onEvent) this.onEvent({ type, ...(detail || {}) }); } catch {}
  }

  setResumeSession(id) {
    this.resumeSessionId = typeof id === 'string' && id ? id : null;
    this.resumed = false;
    return this.resumeSessionId;
  }

  async boot() {
    this.booted++;
    this.dead = false;
    this.resumed = !!this.resumeSessionId;
    this.spawnedWith = { resumeId: this.resumeSessionId, fake: true };
    this.sessionIdValue = this.resumeSessionId || `fake-${this.agent.id}-${this.booted}`;
    return { ok: true, sessionId: this.sessionIdValue, model: this.agent.model };
  }

  async ensureBooted() { if (!this.sessionIdValue) await this.boot(); }
  get model() { return this.agent.model; }

  async ask(text, opts = {}) {
    if (this.aborted) return { ok: false, code: 'cancelled', error: 'agent đã bị huỷ' };
    if (this.busy) return { ok: false, code: 'agent_busy', error: `agent "${this.agent.name}" còn đang chạy lượt trước` };
    const idleTimeoutMs = num(opts.idleTimeoutMs, this.limits.idleTimeoutSec * 1000);
    const maxTaskMs = num(opts.maxTaskMs, this.limits.maxTaskSec * 1000);
    const progressEveryMs = num(opts.progressEveryMs, T.PROGRESS_EVERY_MS);
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

    if (!this.prefixed && opts.prefix) text = `${opts.prefix}\n\n${text}`;
    this.prefixed = true;
    this.calls.push(text);
    this.history.push(text);
    this.turns++;

    // start: FakeRunner cũng phải phát để UI có dòng "đang làm" ngay.
    if (onProgress) onProgress({ kind: 'start', elapsedSec: 0, idleSec: 0, ticks: 0, extendedCount: 0 });

    const pick = () => {
      if (typeof this.script === 'function') return this.script(text) || { text: '{}' };
      return this.script.length > 1 ? this.script.shift() : (this.script[0] || { text: '{}' });
    };
    const step = pick();
    const waitMs = num(step && step.delayMs, this.delayMs);

    this.busy = true;
    try {
      // hang: giả lập "không tiến triển" → trả đúng mã mà runner thật sẽ trả.
      if (step && step.hang) {
        const cap = Math.min(Math.max(idleTimeoutMs, maxTaskMs, 200), 1500);
        let waited = 0;
        while (waited < cap) {
          await sleep(100);
          waited += 100;
          if (this.aborted) return { ok: false, code: 'cancelled', error: 'agent bị huỷ' };
        }
        const code = step.code || (maxTaskMs <= idleTimeoutMs ? 'max_task' : 'idle_timeout');
        if (onProgress) onProgress({ kind: code === 'max_task' ? 'max_task_hit' : 'idle_timeout_hit', elapsedSec: Math.round(waited / 1000), idleSec: Math.round(waited / 1000), ticks: 0, extendedCount: 0 });
        return { ok: false, code, error: `fake: ${code}`, partial: step.partial || 'partial công việc đang làm dở', idleMs: waited };
      }

      let waited = 0;
      let extended = 0;
      let ticks = 0;
      let warned = false;
      let nextProg = progressEveryMs;
      // step.rescue: giả lập "gần idle thì cứu được" → báo cảnh báo + rescue rồi trả lời.
      if (step && (step.rescue || step.idleWarning) && onProgress) {
        warned = true;
        onProgress({ kind: 'idle_warning', elapsedSec: 1, idleSec: 1, ticks: 0, extendedCount: 0 });
        if (step.rescue) onProgress({ kind: 'rescue', elapsedSec: 1, idleSec: 1, ticks: 0, extendedCount: 0 });
      }
      while (waited < waitMs) {
        const chunk = Math.min(100, waitMs - waited);
        await sleep(chunk);
        waited += chunk;
        if (this.aborted) return { ok: false, code: 'cancelled', error: 'agent bị huỷ giữa lượt' };
        if (onProgress && waited >= nextProg) {
          nextProg += progressEveryMs;
          ticks++;
          onProgress({ kind: 'tick', elapsedSec: Math.round(waited / 1000), idleSec: 0, ticks, extendedCount: extended });
        }
      }
      // Tiến triển lại sau cảnh báo ⇒ đây là một lần gia hạn THẬT.
      if (warned) {
        extended++;
        if (onProgress) onProgress({ kind: 'extend', elapsedSec: Math.round(waited / 1000), idleSec: 0, ticks, extendedCount: extended });
      }
      if (step && step.error) return { ok: false, code: step.code || 'fake_error', error: step.error, partial: step.partial || '', ms: waited };
      return { ok: true, code: 'ok', text: step.text || '{}', tools: step.tools || { names: [], edited: [] }, ms: waited, sessionId: this.sessionIdValue };
    } finally {
      this.busy = false;
    }
  }

  async stop() { this.aborted = true; this.dead = true; this.busy = false; }

  // Giống TabRunner: kill để boot lại được, không phải huỷ hẳn.
  async close() { this.dead = true; this.busy = false; }

  // Panel terminal (Phần C): agent giả không có màn hình TUI, chỉ báo trạng thái.
  liveStatus() { return this.busy ? 'running' : 'idle'; }
  liveSnapshot() { return null; }
}

// ---------------------------------------------------------------- ApiRunner
//
// Agent thật nhưng KHÔNG qua TUI: gọi thẳng `POST /v1/chat/completions` bằng lõi
// `agent/llm.js` + `agent/loop.js` + `agent/tools/*` (Pha 1). Nhờ vậy bỏ được toàn bộ
// lớp lỗi gõ phím: ui_blocked, not_delivered, /model trượt, ghim session, boot 11s.
//
// Giữ NGUYÊN hợp đồng của TabRunner (boot/ensureBooted/ask/stop/close/sessionId/turns)
// nên orchestrator không phải sửa gì ngoài `mode`.
class ApiRunner {
  constructor({ agent, folder, limits, label = '', onEvent = null, resumeSessionId = null, client = null, tools = null, tabId = '', graphDir = '' } = {}) {
    this.agent = agent || { id: 'agent', role: 'worker', name: 'agent', model: '' };
    // Đồ thị tri thức của TAB Multi-agent (dùng chung cho mọi agent trong tab).
    this.graphDir = graphDir || '';
    this.folder = folder || process.cwd();
    this.limits = limits || P.LIMITS_DEFAULT;
    this.label = label || this.agent.name || 'agent';
    this.onEvent = onEvent;
    this.mode = 'api';
    this.tabId = tabId;

    this.client = client;             // test tiêm client giả; thật thì tạo ở boot()
    this.toolNames = Array.isArray(tools) ? tools : null;
    this.model = String(this.agent.model || '');
    this.messages = [];               // history dạng OpenAI (không gồm system)
    this.sessionIdValue = resumeSessionId || '';
    this.resumeSessionId = resumeSessionId || null;
    this.resumed = !!resumeSessionId;
    this.turns = 0;
    this.busy = false;
    this.dead = false;
    this.aborted = false;
    this.ctl = null;
    this.log = [];                    // log lượt (thay "ảnh màn hình TUI" của tab MA)
    this.toolLog = [];                // { name, path }
    this.textBuf = '';                // text model vừa nói, gom lại mới đẩy vào log
    this.lastUsage = null;
    this.compacted = 0;
  }

  get sessionId() { return this.sessionIdValue; }
  get historyLength() { return this.messages.length; }

  setResumeSession(id) { this.resumeSessionId = id || null; if (id) this.sessionIdValue = id; }

  event(type, detail = {}) {
    if (typeof this.onEvent !== 'function') return;
    try { this.onEvent({ type, agentId: this.agent.id, model: this.model, ...detail }); } catch {}
  }

  liveStatus() { return this.busy ? 'running' : (this.dead ? 'exited' : 'idle'); }

  // Panel "terminal" của tab MA: nội dung = log lượt (tool call + kết quả + token).
  liveSnapshot() { return this.log.length ? this.log.slice(-200).join('\n') : null; }

  // Gom text model vừa nói (nhiều event 'text' liên tiếp) thành MỘT dòng log:
  // đẩy từng chunk vào log thì panel chỉ toàn mảnh chữ vụn, không đọc được.
  flushText() {
    const t = String(this.textBuf || '').trim();
    this.textBuf = '';
    if (!t) return;
    const first = t.split('\n').map(x => x.trim()).filter(Boolean)[0] || t;
    this.log.push(`[nói] ${first.slice(0, 240)}${t.length > first.length ? ' …' : ''}`);
  }

  async boot() {
    if (!this.sessionIdValue) {
      this.sessionIdValue = `api-${safeSeg(this.agent.id, 16)}-${Date.now().toString(36)}`;
    }
    if (!this.client) {
      // require muộn: test không có electron vẫn require được module này.
      const { createClient } = require('./agent/llm');
      const { resolveEndpoint } = require('./agent/endpoints');
      // Cùng quy tắc với tab chat thường (agent/agent-tab.js → client()): model thuộc
      // provider khai trong models.json thì gọi THẲNG baseUrl + key của provider đó;
      // còn lại mới rơi về gateway FreePi + JWT. Trước đây MA luôn gọi FreePi nên agent
      // dùng model của provider khác vẫn bị tính vào hạn mức FreePi (429 "mua credit").
      const ep = resolveEndpoint(this.model);
      this.endpointSource = ep.source;
      this.baseUrl = ep.baseUrl;
      this.client = createClient({
        sessionId: this.sessionIdValue,
        baseUrl: ep.baseUrl,
        apiKey: ep.apiKey,
        retryPartialLeader: this.agent.role === 'leader',
        token: ep.token,
        // Guard "gateway tự đổi model" chỉ đúng với gateway FreePi.
        guardModel: ep.source !== 'providers'
      });
    }
    const auth = this.client.authInfo ? this.client.authInfo() : { hasToken: true };
    if (!auth.hasToken && this.endpointSource !== 'providers') {
      throw new MaError('no_token', 'chưa có khoá kết nối API — mở mục Kết nối API của Dominus để thiết lập rồi chạy lại');
    }
    if (!this.model) throw new MaError('no_model', `agent "${this.label}" chưa chọn model`);
    this.dead = false;
    // KHÔNG phát agent_boot ở đây: ma-orchestrator.ensureReady() đã phát (kèm reused,
    // turns, history). Phát cả hai chỗ làm run log hiện 2 dòng "khởi động agent".
    return this;
  }

  async ensureBooted() {
    // Thiếu model/token cũng coi như chưa boot — nếu không, lỗi sẽ nổ ở giữa lượt
    // (runTurn ném "thiếu model") thay vì trả {ok:false} cho orchestrator.
    if (this.client && !this.dead && this.model) return this;
    return this.boot();
  }

  // text: prompt đầy đủ của orchestrator (kèm schema JSON cần trả về).
  async ask(text, opts = {}) {
    if (this.aborted) return { ok: false, code: 'cancelled', error: 'agent đã bị huỷ' };
    if (this.busy) return { ok: false, code: 'agent_busy', error: `agent "${this.label}" còn đang chạy lượt trước` };
    try { await this.ensureBooted(); }
    catch (e) { return { ok: false, code: (e && e.code) || 'boot_failed', error: String((e && e.message) || e) }; }

    const limits = this.limits || P.LIMITS_DEFAULT;
    const maxTaskMs = num(opts.maxTaskMs, limits.maxTaskSec * 1000);
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const { runTurn } = require('./agent/loop');
    const { buildSystemPrompt, applyResponseStyle } = require('./agent/prompt');
    const { ROLE_TOOLS, GRAPH_TOOLS } = require('./agent/tools');
    const { contextWindowFor, MAX_OUTPUT_TOKENS } = require('./agent/model-info');

    const toolNames = (this.toolNames || ROLE_TOOLS[this.agent.role] || ROLE_TOOLS.worker)
      // Chưa có đồ thị cho tab MA ⇒ không đưa tool graph_* (model sẽ chỉ nhận
      // câu "chưa bật đồ thị" và mất lượt vô ích).
      .filter(n => this.graphDir || !GRAPH_TOOLS.includes(n));
    const systemPrompt = applyResponseStyle(
      buildSystemPrompt({ root: this.folder, toolNames }), this.responseStyle, { multiAgent: true }
    );
    const effort = thinkingToEffort(this.agent.thinking);

    this.turns++;
    this.textBuf = '';
    // Mốc lượt: không có nó thì log nhiều lượt nối liền nhau, không biết dòng nào
    // thuộc lượt nào khi theo dõi agent đang làm gì.
    this.log.push(`── lượt ${this.turns}: ${insideOneLine(text).slice(0, 140)}`);
    this.busy = true;
    const t0 = Date.now();
    const ctl = new AbortController();
    this.ctl = ctl;
    let killed = '';
    const idleMs = num(opts.idleTimeoutMs, limits.idleTimeoutSec * 1000);
    let lastActivity = t0, idleTimer, warned = false;
    const progress = kind => onProgress?.({ kind, elapsedSec: seconds(t0),
      idleSec: seconds(lastActivity), ticks, extendedCount: 0 });
    const expire = code => {
      if (ctl.signal.aborted) return;
      killed = code;
      ctl.abort();
      progress(code + '_hit');
    };
    const timer = setTimeout(() => expire('max_task'), maxTaskMs);
    // Không tính tín hiệu xếp hàng hoặc thử lại HTTP là tiến triển.
    const armIdle = () => {
      clearTimeout(idleTimer);
      lastActivity = Date.now();
      warned = false;
      idleTimer = setTimeout(() => expire('idle_timeout'), idleMs);
    };
    armIdle();
    const heartbeat = setInterval(() => {
      if (ctl.signal.aborted) return;
      if (!warned && Date.now() - lastActivity >= idleMs * 0.75) {
        warned = true;
        progress('idle_warning');
      } else progress('heartbeat');
    }, num(opts.progressEveryMs, 2000));
    let ticks = 0;
    if (onProgress) onProgress({ kind: 'start', elapsedSec: 0, idleSec: 0, ticks: 0, extendedCount: 0 });

    let watcher;
    const onFile = name => {
      if (!this.projectFiles || !name) return;
      const rel = path.relative(this.folder, path.resolve(this.folder, name));
      if (!rel || path.isAbsolute(rel) || rel.split(path.sep).some(p =>
        p.startsWith('.') || ['node_modules','__pycache__','vendor'].includes(p))) return;
      try {
        if (fs.statSync(path.join(this.folder, rel)).isFile()) {
          this.projectFiles.add(rel);
          this.onProjectChange?.();
        }
      } catch { this.projectFiles.delete(rel); }
    };
    try {
      // Giải phóng hàng đợi kể cả khi kết nối không trả về sau khi huỷ.
      const interrupted = new Promise(resolve =>
        ctl.signal.addEventListener('abort', () => resolve(null), { once: true }));
      const res = await Promise.race([interrupted, runTurn({
        onFile,
        client: this.client,
        model: this.model,
        root: this.folder,
        systemPrompt,
        messages: [...this.messages, { role: 'user', content: String(text || '') }],
        tools: toolNames,
        reasoningEffort: effort,
        maxTokens: MAX_OUTPUT_TOKENS,
        contextWindow: contextWindowFor(this.model),
        compactAt: 0.9,
        maxSteps: Math.min(48, Math.max(6, Number(opts.maxSteps) || 24)),
        signal: ctl.signal,
        graph: this.graphDir ? { dir: this.graphDir, folder: this.folder } : null,
        // Retry của tầng HTTP cũng phải hiện trong nhật ký: trước đây llm.js thử lại
        // 429/503 âm thầm nên người dùng thấy "đứng im" rồi lỗi mà không hiểu vì sao.
        onRetry: info => {
          const secs = Math.round(((info && info.waitMs) || 0) / 100) / 10;
          this.log.push(`↻ thử lại HTTP ${(info && info.code) || ''} (lần ${(info && info.attempt) || '?'}) sau ${secs}s`);
        },
        onEvent: ev => {
          if (ctl.signal.aborted) return;
          if (ev.type === 'tool_start') {
            // Lệnh dài có giới hạn riêng, vẫn chịu trần thời gian của lượt.
            clearTimeout(idleTimer);
            warned = true;
          } else if (ev.type === 'tool_end' || ev.type === 'compacted' ||
                     ((ev.type === 'text' || ev.type === 'reasoning') && ev.text)) {
            armIdle();
            ticks++;
          }
          if (ev.type === 'text') {
            this.textBuf += ev.text || '';
          } else if (ev.type === 'tool_start') {
            this.flushText();
            this.toolLog.push({ name: ev.name, input: ev.input });
            // Theo dõi thêm tệp do lệnh tạo ra trong lúc chạy.
            if (ev.name === 'bash' && this.projectFiles) {
              try {
                watcher = fs.watch(this.folder, { recursive: true }, (_, name) => onFile(name));
                watcher.on('error', () => watcher?.close());
              } catch { /* Ổ đĩa không hỗ trợ theo dõi đệ quy. */ }
            }
            this.log.push(`→ ${ev.name} ${insideOneLine(ev.input)}`);
            if (onProgress) onProgress({ kind: 'tick', elapsedSec: seconds(t0), idleSec: 0, ticks: ++ticks, extendedCount: 0 });
          } else if (ev.type === 'tool_end') {
            watcher?.close();
            watcher = null;
            this.log.push(`← ${ev.name}: ${insideOneLine(ev.output).slice(0, 200)}`);
          } else if (ev.type === 'compacted') {
            this.compacted += ev.dropped || 0;
            this.log.push(`[nén ngữ cảnh: bỏ ${ev.dropped} message · ${ev.tokensBefore} → ${ev.tokensAfter} token]`);
            this.event('ma_compacted', { agentId: this.agent.id, dropped: ev.dropped, tokensBefore: ev.tokensBefore, tokensAfter: ev.tokensAfter, fallback: !!ev.fallback });
          } else if (ev.type === 'compact_warn') {
            this.log.push(`[cảnh báo nén] ${ev.message}`);
          } else if (ev.type === 'retry' && ev.partial) {
            this.textBuf = '';
            this.event('agent_error', { agentId: this.agent.id, code: ev.code,
              error: 'Phản hồi bị ngắt giữa chừng. Đang thử lại bước hiện tại.' });
          } else if (ev.type === 'queue') {
            this.log.push('[gateway bận — đang chờ hàng đợi]');
          } else if (ev.type === 'done') {
            this.lastUsage = ev.usage || null;
          }
        }
      })]);
      if (ctl.signal.aborted) {
        const partial = this.textBuf;
        this.flushText();
        this.toolLog = [];
        const error = killed === 'idle_timeout' ? `Không có phản hồi trong ${idleMs / 1000}s`
          : killed === 'max_task' ? `Hết thời gian lượt (${maxTaskMs / 1000}s)` : 'Đã dừng lượt';
        this.log.push(error);
        return { ok: false, code: killed || 'cancelled', error, partial, ms: Date.now() - t0 };
      }
      this.messages = Array.isArray(res.messages) ? res.messages : this.messages;
      this.flushText();
      if (res.text) this.log.push(`[trả lời] ${String(res.text).split('\n')[0].slice(0, 200)}`);
      const names = [...new Set(this.toolLog
        .filter(t => t && t.input)
        .map(t => t.input.path || t.input.file_path || t.input.notebook_path || '')
        .filter(Boolean))];
      const usedNames = [...new Set(this.toolLog.map(t => t.name).filter(Boolean))];
      const toolsInfo = { names: usedNames, edited: names };

      // Số đo cho UI/log: mỗi lượt agent tốn bao nhiêu ms + token (bản TUI không có).
      this.event('agent_turn', {
        agentId: this.agent.id, step: this.turns, mode: 'api',
        ms: Date.now() - t0, steps: res.steps || 0,
        promptTokens: res.usage ? res.usage.promptTokens : 0,
        completionTokens: res.usage ? res.usage.completionTokens : 0,
        compacted: this.compacted, toolCalls: this.toolLog.length
      });
      this.toolLog = [];
      // Chốt lượt: thời gian + token để soát agent nào chậm/tốn.
      const use = res.usage || {};
      this.log.push(`[${res.ok ? 'xong' : ((res.error && res.error.code) || 'lỗi')}] ${((Date.now() - t0) / 1000).toFixed(1)}s · ${use.promptTokens || 0}→${use.completionTokens || 0} token`);

      if (res.ok) {
        return { ok: true, code: 'ok', text: res.text, tools: toolsInfo, ms: Date.now() - t0, usage: res.usage };
      }
      if (res.stopped === 'cancelled') {
        return {
          ok: false,
          code: killed === 'max_task' ? 'max_task' : 'cancelled',
          error: killed === 'max_task'
            ? `agent "${this.label}" vượt trần ${Math.round(maxTaskMs / 1000)}s cho một task`
            : `agent "${this.label}" bị huỷ giữa lượt`,
          partial: res.text, tools: toolsInfo, ms: Date.now() - t0
        };
      }
      if (res.stopped === 'max_steps') {
        return {
          ok: false, code: 'max_steps',
          error: `agent "${this.label}" dùng hết số bước cho phép mà chưa kết luận`,
          partial: res.text, tools: toolsInfo, ms: Date.now() - t0
        };
      }
      return {
        ok: false, code: (res.error && res.error.code) || 'agent_error',
        error: (res.error && res.error.message) || 'agent lỗi khi gọi model',
        partial: res.text, tools: toolsInfo, ms: Date.now() - t0
      };
    } catch (err) {
      // Lỗi giữa lượt cũng phải hiện trong nhật ký, nếu không panel chỉ thấy log
      // cụt ở dòng cuối cùng trước khi hỏng.
      this.flushText();
      this.log.push(`[lỗi] ${String((err && err.message) || err).slice(0, 200)}`);
      // Lỗi bất ngờ trong lượt: KHÔNG để nó ném ra ngoài (orchestrator chỉ hiểu
      // giá trị trả về), và không đánh dấu agent chết.
      return {
        ok: false, code: (err && err.code) || 'agent_error',
        error: String((err && err.message) || err), ms: Date.now() - t0
      };
    } finally {
      watcher?.close();
      clearInterval(heartbeat);
      clearTimeout(idleTimer);
      if (timer) clearTimeout(timer);
      this.ctl = null;
      this.busy = false;
    }
  }

  // close() = dừng phiên hiện tại nhưng boot lại được (idle/max_task, đổi Leader).
  async close() {
    this.dead = true;
    this.busy = false;
    try { if (this.ctl) this.ctl.abort(); } catch {}
  }

  // stop() = huỷ hẳn: mọi ask sau trả 'cancelled'.
  async stop() {
    this.aborted = true;
    this.dead = true;
    this.busy = false;
    try { if (this.ctl) this.ctl.abort(); } catch {}
  }
}

// 'high' → 'high'; 'off' → undefined (không gửi reasoning_effort).
function thinkingToEffort(level) {
  const lv = String(level || '').toLowerCase();
  if (!lv || lv === 'off') return undefined;
  return ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(lv) ? lv : undefined;
}

const seconds = t0 => Math.round((Date.now() - t0) / 1000);

function insideOneLine(v, max = 160) {
  if (v == null) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  const one = String(s).replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max) + '…' : one;
}

// mode: 'api' (mới, không TUI) | 'tab' (TUI cũ) | 'fake' (test).
// resumeSessionId: id phiên cần nối (`--session`), null = phiên mới.
function createRunner({ mode = 'api', agent, folder, limits, script, delayMs, label, onEvent, resumeSessionId = null, client = null, tools = null, tabId = '', graphDir = '' }) {
  if (mode === 'fake') return new FakeRunner({ agent, script, limits, delayMs, resumeSessionId, onEvent });
  return new ApiRunner({ agent, folder, limits, label, onEvent, resumeSessionId, client, tools, tabId, graphDir });
}

module.exports = {
  MaError, FakeRunner, ApiRunner, createRunner, collectSince, RESCUE_TEXT,
  splitModelRef, thinkingToEffort
};
