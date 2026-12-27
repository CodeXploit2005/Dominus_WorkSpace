// agent/agent-tab.js — TAB THƯỜNG chạy bằng API (Pha 3), KHÔNG PTY/TUI.
//
// Mục tiêu: thay `class Tab` của tabs.js nhưng GIỮ NGUYÊN hợp đồng mà main.js và
// renderer đang dùng:
//   summary(), messages[], status, prompt(text), setModel(ref), setThinkingLevel(lv),
//   getThinkingLevels(), cycleThinking(), snapshot(), stop(), start(), pollSession(),
//   sessionId, title, headerModel(), …
//
// Cách làm: KHÔNG sửa Tab cũ (vẫn là đường lui 'cli'). AgentTab là một lớp độc lập
// bắt chước đúng những mặt mà mã phía trên phụ thuộc — kẻ hở duy nhất là `this.helper`
// (main.js kiểm `!tab.helper` để báo "tab dead"); AgentTab có meta-helper giả.
//
// Luồng: user gõ → prompt(text) → runTurn() (agent/loop.js) với model/thinking của
// tab → kết quả đẩy vào this.messages → onDirty() → pumpTab phát chat:update.
// Messages giữ ĐÚNG hình thái pi (user/assistant/toolResult) để renderer VẼ nguyên.
const { createClient } = require('./llm');
const { resolveEndpoint } = require('./endpoints');
const { runTurn } = require('./loop');
const { buildSystemPrompt, applyResponseStyle } = require('./prompt');
const { ROLE_TOOLS } = require('./tools');
const { contextWindowFor, MAX_OUTPUT_TOKENS } = require('./model-info');

const crypto = require('node:crypto');
const path = require('node:path');
const store = require('./session-store');
const log = require('../session-log');   // titleFromMessages, slugFor

const STATUS_BOOTING = 'booting', STATUS_READY = 'ready', STATUS_EXITED = 'exited', STATUS_ERROR = 'error';
// Mọi mức suy nghĩ hợp lệ (cùng bộ với model-caps.ALL_LEVELS).
const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

class AgentTab {
  constructor(opts = {}) {
    this.id = opts.id || crypto.randomUUID();
    this.folder = opts.folder || process.cwd();
    this.mode = opts.mode === 'ask' ? 'ask' : 'workspace';
    this.title = opts.title || '';
    this.resumeId = opts.resumeId || null;
    this.sessionId = opts.resumeId || this.genSessionId();
    this.model = opts.model || 'free-pi/particle';      // ref dạng provider/id (như tab cũ)
    this.thinkingLevel = opts.thinkingLevel || '';
    this.reasoningEffort = opts.reasoningEffort || '';

    this.messages = [];
    this.status = STATUS_BOOTING;
    this.exitCode = null;
    this.errorText = '';

    // Mặt "helper" giả — main.js chỉ kiểm sự tồn tại để biết có gửi tin được không.
    this.terminal = null;
    this.helper = { pid: 0, kind: 'api' };
    this.helperPid = 0;
    this.tuiReady = false;
    this.lastSnapshot = null;
    this.chain = Promise.resolve();
    this.modelChain = Promise.resolve();
    this.lastUsedAt = Date.now();
    this.lastInputAt = 0;
    this.bytesOut = 0;

    // Client gọi model (tạo lười khi cần; test tiêm vào).
    this._client = opts.client || null;
    this._apiKey = opts.apiKey || '';
    this._baseUrl = opts.baseUrl || '';
    this._injectedClient = !!opts.client;
    // Họ model được coi là miễn phí (thêm được qua settings.freeFamilies).
    this.freeFamilies = Array.isArray(opts.freeFamilies) ? opts.freeFamilies : [];
    this._sessionIdHeader = opts.sessionIdHeader || this.sessionId;
    this.busy = false;
    this.stopping = false;
    this._pending = [];            // tin người dùng gửi khi đang chạy lượt
    this.logLines = [];            // nhật ký lượt (khung terminal hiện cái này)
    // Gateway tự đổi model ⇒ TẠM DỪNG (xem agent/model-guard.js). Cùng cơ chế với
    // class Tab của chế độ CLI để renderer/UI dùng lại nguyên vẹn.
    this.usage = null;             // { promptTokens, completionTokens, totalTokens, turns }
    this.swap = null;              // { declared, served, billable, at }
    this.paused = false;           // đang tạm dừng chờ người dùng xác nhận
    this.allowPaid = false;        // người dùng đã đồng ý dùng model tốn credit
    this._pausedMessages = null;   // history tại điểm dừng ⇒ chạy tiếp, không chạy lại tool
    this.onSwap = null;            // callback(tab) khi phát hiện đổi model
    // Hỏi người dùng trước khi chạy tool nguy hiểm (main truyền vào; xem agent/loop.js).
    this.approve = typeof opts.approve === 'function' ? opts.approve : null;
    // Tool người dùng đã chọn "luôn cho phép" trong phiên này.
    this.autoAllow = new Set();
    this.systemPrompt = '';              // hệ thống prompt (đựng khi boot)
    this.responseStyle = null;           // { name, text } phong cách trả lời đang gắn vào phiên
    this._started = false;
    this.onDirty = null;
    this.onExit = null;
    // Ultimate Retry: tự gửi lại khi lỗi TẠM THỜI (stream đứt/timeout, 503 hàng đợi,
    // mất mạng) để nhiệm vụ không bị dừng giữa đường. Bật/tắt từ menu app.
    this.ultimateRetry = opts.ultimateRetry === true;
    // -1 = gửi lại VÔ HẠN (chỉ dừng khi xong hoặc người dùng bấm Dừng).
    this.retryMax = normalizeRetryMax(opts.retryMax);
    this._turnToken = null;
    // Đồ thị tri thức của riêng TAB này (xem agent/graph.js). main gán sau khi tạo tab;
    // rỗng ⇒ các tool graph_* trả câu hướng dẫn thay vì lỗi.
    this.graphDir = opts.graphDir || '';
    this.onUi = null;                 // main gắn: sự kiện phụ lên UI (vd graph-highlight)
    // Ghi JSONL để "Phiên gần đây" + resume thấy phiên API như phiên của pi.
    this._sessionFile = null;
    this._msgVersion = 0;         // tăng mỗi lần messages đổi
    this._pumped = 0;             // version đã phát chat:update
  }

  // pumpTab gọi mỗi vòng: trả true một lần sau mỗi lần messages đổi để main phát
  // chat:update (đúng vai pollSession của Tab — chỗ này không có session file ngoài).
  pollSession() {
    if (this._msgVersion > this._pumped) {
      this._pumped = this._msgVersion;
      return true;
    }
    return false;
  }

  _noteMsgChange() {
    this._msgVersion++;
    if (this.onDirty) this.onDirty(this);
  }

  // ------------------------------------------------------------ session file (JSONL)
  sessionFile() {
    if (this._sessionFile) return this._sessionFile;
    if (!this.sessionId) return null;
    // store.open luôn đảm bảo dòng header "session" tồn tại (file mới) — dùng mọi
    // lúc, không cần đợi _started.
    this._sessionFile = store.open(this.folder, this.sessionId, this.folder, this.mode);
    return this._sessionFile;
  }

  // Nạp lịch sử khi mở phiên cũ ("Phiên gần đây", khôi phục tab, ↻ không fresh):
  // sau khi khởi động lại app, file JSONL là nguồn duy nhất còn giữ hội thoại.
  _loadHistory() {
    if (this.messages.length || !this.resumeId || !this.sessionId) return;
    let file = null;
    try { file = log.fileForSession(this.folder, this.sessionId); } catch {}
    if (!file) return;
    const head = log.readSessionHead(file);
    if (head.mode) this.mode = head.mode;
    const { messages } = log.readSession(file);
    this.messages = messages.filter(m => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'toolResult'));
    if (!this.title) this.title = log.titleFromMessages(this.messages);
    this._noteMsgChange();
  }

  _appendMessages(msgs) {    const file = this.sessionFile();
    if (!file) return;
    const lines = [];
    for (const m of msgs) {
      if (!m) continue;
      if (m.role === 'model') { lines.push(store.modelChangeLine(m.provider, m.modelId)); continue; }
      lines.push(...store.linesForMessage(m));
    }
    store.push(file, lines);
  }

  genSessionId() {
    // sessionId là HEX (uuid): session-log.js `sessionIdOf` chỉ nhận chuỗi
    // [0-9a-fA-F-] — tiền tố 'api-…' làm fileForSession không tìm lại được file.
    return crypto.randomUUID();
  }

  // Địa chỉ + khoá suy ra từ REF MODEL (xem agent/endpoints.js): provider khai trong
  // "Providers & API keys" thì dùng baseUrl/apiKey của nó; ngược lại gateway FreePi.
  // Client được tạo lại khi đổi model (vì có thể đổi cả provider).
  // Tool có thể phá dữ liệu/ chạy lệnh trên máy ⇒ phải hỏi. Các tool chỉ đọc
  // (read/glob/grep/ls/fetch/todo) chạy thẳng.
  static get ASK_TOOLS() { return new Set(['bash', 'write', 'edit']); }

  // Quyết định có chạy tool này không. `autoAllow` do người dùng bật ở hộp xác nhận.
  async _approve(req) {
    if (!AgentTab.ASK_TOOLS.has(req && req.name)) return true;
    if (this.autoAllow.has(req.name)) return true;
    const ok = await this.approve(req, this);
    if (ok && req.always) this.autoAllow.add(req.name);
    return !!ok;
  }

  // Tên provider của ref model (`fosta/gpt-6.2` → `fosta`).
  _providerOf() {
    const s = String(this.model || '');
    const i = s.indexOf('/');
    return i > 0 ? s.slice(0, i) : '';
  }

  // Nguồn gọi hiện tại của tab (provider BYO hay gateway FreePi).
  endpoint() {
    return resolveEndpoint(this.model, {
      baseUrl: this._baseUrl || process.env.FP_LLM_BASE_URL || '',
      apiKey: this._apiKey
    });
  }

  client() {
    // Client được TIÊM (test, nhúng) thì luôn dùng nó, không dựng client thật.
    if (this._injectedClient) return this._client;
    const ep = this.endpoint();
    const key = `${ep.baseUrl}|${ep.provider}`;
    if (!this._client || this._clientKey !== key) {
      this._client = createClient({
        sessionId: this._sessionIdHeader,
        baseUrl: ep.baseUrl,
        apiKey: ep.apiKey,
        token: ep.token,
        // Guard "tự đổi model" chỉ đúng với gateway FreePi (đo được). Provider tự thêm
        // thì không có cơ chế đó ⇒ tắt để không chặn oan.
        guardModel: ep.source !== 'providers',
        // Người dùng đổi được danh sách họ miễn phí qua settings.freeFamilies.
        freeFamilies: this.freeFamilies,
        // Ultimate Retry ⇒ nới ngân sách thử lại của tầng HTTP (503/429/stream đứt).
        ultimate: this.ultimateRetry
      });
      this._clientKey = key;
      this.endpointSource = ep.source;
    }
    return this._client;
  }

  // ------------------------------------------------------------ vòng đời
  start({ resumeId = this.resumeId } = {}) {
    this.stopping = false;
    this.status = STATUS_BOOTING;
    this.errorText = '';
    if (resumeId) { this.resumeId = resumeId; this.sessionId = resumeId; }
    if (!this.sessionId) this.sessionId = this.genSessionId();
    this._loadHistory();
    this._started = true;
    // Đánh dấu model trong file (để recentSessions hiện đúng model, giống pi ghi).
    if (this.model) this._appendMessages([{ role: 'model', provider: this.model.split('/')[0] || 'free-pi', modelId: this.model.split('/')[1] || this.model }]);
    // Boot là "sẵn sàng ngay": không cần chờ pi vẽ TUI.
    this.tuiReady = true;
    this.status = STATUS_READY;
    this.lastUsedAt = Date.now();
    if (this.onDirty) this.onDirty(this);
    // KHÔNG gọi onExit ở đây: TabManager dùng onExit cho sự kiện "process đã chết" và
    // sẽ lật status ready → exited ngay khi tab vừa mở.
    if (this.onTabReady) this.onTabReady(this);
    return this;
  }

  stop({ keepMessages = false } = {}) {
    if (this._ctl) { try { this._ctl.abort(); } catch {} }
    this.stopping = true;
    this.status = STATUS_EXITED;
    this.exitCode = 0;
    if (!keepMessages) this.messages = [];
    if (this.onExit) this.onExit(this, 0);
  }

  // Y1 — Dừng LƯỢT đang chạy nhưng GIỮ tab sống (không xoá messages, không đổi
  // status sang exited). Khác stop(): người dùng bấm "Dừng lượt" khi agent chạy vòng
  // tool quá lâu thì vẫn muốn chat tiếp ngay sau đó.
  // Trả true nếu thực sự có lượt đang chạy để huỷ.
  abortTurn({ reason = 'người dùng bấm Dừng lượt' } = {}) {
    const live = this.busy || !!this._ctl;
    // Đánh dấu vào token của lượt: vòng Ultimate Retry đang CHỜ phải dừng ngay, chứ
    // không tự tạo AbortController mới rồi chạy tiếp.
    if (this._turnToken) {
      this._turnToken.cancelled = true;
      if (this._turnToken.wake) { try { this._turnToken.wake(); } catch {} }
    }
    if (this._ctl) { try { this._ctl.abort(new Error(reason)); } catch {} }
    // Xor hàng đợi: người dùng dừng nghĩa là không muốn chạy tiếp các tin đã xếp.
    this._pending = [];
    if (live) this.logLine(`⏹ ${reason}`);
    return live;
  }

  // Tab có đang chạy lượt nào không (renderer dùng để hiện/ẩn nút Dừng).
  isBusy() { return !!this.busy; }

  // Bật/tắt Ultimate Retry cho tab đang mở (main gọi khi người dùng đổi menu).
  setUltimateRetry(on, max) {
    this.ultimateRetry = !!on;
    if (max !== undefined && max !== null && String(max).trim() !== '') this.retryMax = normalizeRetryMax(max);
    // Client được dựng lại ở lượt sau để nhận ngân sách retry mới.
    this._clientKey = '';
    const label = this.retryMax < 0 ? 'vô hạn tới khi xong' : `thử tối đa ${this.retryMax} lần`;
    this.logLine(on
      ? `↻ Ultimate Retry: BẬT (tự gửi lại ${label} khi quá tải)`
      : '↻ Ultimate Retry: TẮT');
    return { ok: true, on: this.ultimateRetry, max: this.retryMax };
  }

  summary() {
    if (!this.model) this.model = this.headerModel();
    return {
      id: this.id,
      folder: this.folder,
      mode: this.mode,
      sessionId: this.sessionId,
      title: this.title || 'Phiên mới',
      model: this.model,
      thinkingLevel: this.thinkingLevel || '',
      status: this.status,
      tuiReady: this.tuiReady,
      exitCode: this.exitCode,
      error: this.errorText,
      // Renderer dùng cờ này để đổi nhãn khung terminal thành "nhật ký lượt".
      api: true,
      // Nguồn gọi của tab: 'providers' (BYO) hay 'freepi'/'settings' — footer hiện đúng.
      provider: this._providerOf(),
      endpointSource: this.endpointSource || '',
      // Banner "tạm dừng vì đổi model" dùng cùng shape với class Tab (chế độ CLI).
      swap: this.swap ? { declared: this.swap.declared, served: this.swap.served, billable: this.swap.billable, at: this.swap.at } : null,
      // Token đã dùng trong phiên này (cộng dồn mọi lượt).
      usage: this.usage || null,
      paused: !!this.paused,
      // Y1 — đang chạy lượt: renderer dùng để hiện/ẩn nút "Dừng lượt".
      busy: !!this.busy,
      // Phong cách trả lời đang gắn cho phiên Chat này (áp dụng cho mọi model).
      styleScope: this.styleScope, styleMissing: this.styleMissing,
      workspaceAdapter: this._adapterModel===this.model,
      responseStyle: this.responseStyle ? { name: this.responseStyle.name } : null
    };
  }

  // Gắn hoặc gỡ phong cách trả lời cho phiên Chat — áp dụng trực tiếp vào systemPrompt của mọi model.
  setResponseStyle(styleObj) {
    if (!styleObj || !String(styleObj.text || '').trim()) {
      this.responseStyle = null;
      this.logLine('✦ đã gỡ phong cách trả lời (trở về mặc định)');
      return null;
    }
    this.responseStyle = {
      name: String(styleObj.name || 'Phong cách tuỳ chỉnh'),
      text: String(styleObj.text || '')
    };
    this.logLine(`✦ áp dụng phong cách: ${this.responseStyle.name} (${this.responseStyle.text.length.toLocaleString('en-US')} ký tự)`);
    return { name: this.responseStyle.name };
  }

  // Đổi thư mục làm việc (workspace) trực tiếp cho tab Chat hiện tại.
  setFolder(newFolder) {
    const dir = String(newFolder || '').trim();
    if (!dir) return { ok: false, error: 'Đường dẫn thư mục trống.' };
    if (this.busy) return { ok: false, error: 'Đang xử lý lượt trả lời — chờ xong rồi đổi thư mục.' };
    this.folder = dir;
    this.systemPrompt = '';
    if (!this.messages.length) this._sessionFile = null;
    this.logLine(`📁 đổi thư mục làm việc: ${dir}`);
    return { ok: true, folder: this.folder };
  }

  // ------------------------------------------------------------ mô phỏng bề mặt Tab
  // (những hàm main/renderer gọi trên tab; trả giá trị "thoả hiệp" — không có TUI)
  headerModel() { return this.model; }
  modelLabel() { return this.model; }
  // Khung terminal không còn màn hình TUI để vẽ ⇒ trả NHẬT KÝ LƯỢT (bước, tool, lỗi,
  // token). Renderer vẽ y như màn hình TUI cũ nên không phải sửa gì bên UI.
  snapshot() {
    const lines = (this.logLines || []).slice(-500).map(t => ({ text: t }));
    if (!lines.length) lines.push({ text: '(chưa có lượt nào — khung này hiện nhật ký tool/lỗi khi bạn chat)' });
    return { lines, status: this.status };
  }
  snapshotText() { return (this.logLines || []).map(t => t); }

  // Ghi một dòng nhật ký (chỉ để xem, không gửi cho model).
  logLine(text) {
    if (!this.logLines) this.logLines = [];
    const t = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    this.logLines.push(`[${t}] ${text}`);
    if (this.logLines.length > 2000) this.logLines.splice(0, this.logLines.length - 2000);
  }
  userCount() { return this.messages.filter(m => m.role === 'user').length; }
  assistantCount() { return this.messages.filter(m => m.role === 'assistant').length; }
  // jailbreak:run chờ pi "trả lời" — với tab API, chờ hết lượt đang gửi.
  async waitAssistantGrew(before, maxMs = 60000) {
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      if (this.assistantCount() > before) return true;
      if (!this.busy && this.assistantCount() <= before) return false;   // lượt đã xong mà không tăng
      await new Promise(r => setTimeout(r, 120));
    }
    return this.assistantCount() > before;
  }
  caps() { return {}; }
  // Khung terminal kiểu cũ gõ phím thẳng vào TUI — tab API không có gì để nhận.
  // No-op để IPC `term:write` không ném lỗi.
  write() { return false; }
  resize() { return false; }
  lastThinkingLevel() { return this.thinkingLevel; }
  isApi() { return true; }
  pollSessionWillChange() { return true; }

  // ------------------------------------------------------------ gửi tin (lõi)
  // text: câu hỏi của người dùng. Trả { ok, text, error, reason, usage } đúng kiểu
  // main.js hiện gửi qua chat:submit-result.
  //
  // Hai đường:
  //   * rảnh  → chạy lượt ngay;
  //   * đang bận → tin vào HÀNG ĐỢI, hiện ngay trong khung chat, model thấy ở lượt
  //     kế tiếp (giống free-pi-cli: gõ giữa lúc agent đang làm thì nó xử lý sau khi
  //     xong lượt/tool hiện tại, không bị chặn tới hết cả phiên).
  async prompt(text, attachments = []) {
    const rawBody = String(text == null ? '' : text);
    const atts = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
    if (!rawBody.trim() && !atts.length) return { ok: false, reason: 'empty', error: 'Tin nhắn trống.' };
    if (this.status === STATUS_ERROR) return { ok: false, reason: 'tab-dead', error: 'Tab API đang lỗi.' };

    // Đang tạm dừng vì đổi model: không nhận tin mới (tránh tiêu credit ngoài ý muốn).
    if (this.paused) {
      return { ok: false, reason: 'paused', error: 'Tab đang tạm dừng vì gateway tự đổi model — bấm "Tiếp tục" trước khi gửi tin.' };
    }

    // Dựng phần ngữ cảnh tệp đính kèm cho LLM + tách riêng ảnh Vision và metadata hiển thị UI
    const images = [];
    const uiAtts = [];
    const fileBlocks = [];

    for (const a of atts) {
      if (a.kind === 'image' && a.dataUrl) {
        images.push({ name: a.name || 'image.png', dataUrl: a.dataUrl });
        uiAtts.push({ kind: 'image', name: a.name || 'image.png', size: a.size || 0, dataUrl: a.dataUrl });
      } else if (a.kind === 'file') {
        uiAtts.push({ kind: 'file', name: a.name || 'file', rel: a.rel || a.name || '', size: a.size || 0, path: a.path || '' });
        if (a.binary) {
          fileBlocks.push(`[Tệp nhị phân đính kèm: ${a.name} — đường dẫn: ${a.path || a.rel || a.name}]`);
        } else if (typeof a.content === 'string') {
          const note = a.truncated ? ' (đã trích 48KB đầu — dùng tool read nếu cần đọc tiếp)' : '';
          fileBlocks.push(`<attached_file name="${a.name}" path="${a.path || a.rel || a.name}"${note}>\n${a.content}\n</attached_file>`);
        } else if (a.path) {
          fileBlocks.push(`[Tệp ngữ cảnh: ${a.rel || a.name} — đường dẫn: ${a.path} (hãy dùng tool read để đọc nội dung)]`);
        }
      }
    }

    const baseText = rawBody.trim() || (images.length ? 'Hãy xem và phân tích hình ảnh đính kèm.' : 'Hãy xem và phân tích tệp đính kèm.');
    const body = fileBlocks.length ? `${baseText}\n\n${fileBlocks.join('\n\n')}` : baseText;
    const msgExtra = {
      ...(rawBody.trim() !== body ? { displayText: rawBody.trim() } : {}),
      ...(uiAtts.length ? { attachments: uiAtts } : {}),
      ...(images.length ? { images } : {})
    };

    if (this.busy) {
      // Câu hỏi tiến độ không được thay thế nhiệm vụ đang chạy trong takePending.
      if(this.mode==='workspace' && !atts.length && require('./next-project').status(this.folder,body)){
        const note=this._live?.parts?.findLast(p=>p.kind==='note')?.text;
        const text='Chưa xong. Workspace vẫn đang xử lý.'+(note?' '+note:'');
        const rows=[{role:'user',text:body},{role:'assistant',text,parts:[{kind:'text',text}]}];
        this.messages.push(...rows);
        this._appendMessages(rows);
        this._noteMsgChange();
        return {ok:true,text};
      }
      this.messages.push({ role: 'user', text: body, queued: true, ...msgExtra });
      this._appendMessages([{ role: 'user', text: body }]);
      this._pending.push({ body, msgExtra });
      this._noteMsgChange();
      this.logLine(`⏳ xếp tin vào hàng đợi (chờ ${this._pending.length} tin)`);
      return { ok: true, queued: true, pending: this._pending.length };
    }

    const p = this.chain.then(() => this._turn(body, { queued: false, msgExtra }), () => this._turn(body, { queued: false, msgExtra }));
    this.chain = p.then(() => {}, () => {}).then(() => this._drainQueue());
    return p;
  }

  // Chạy nốt các tin đã xếp hàng khi lượt trước xong.
  async _drainQueue() {
    while (this._pending.length && !this.stopping) {
      const next = this._pending.shift();
      const nextBody = typeof next === 'string' ? next : next.body;
      const nextExtra = (next && typeof next === 'object' && next.msgExtra) || {};
      try { await this._turn(nextBody, { queued: true, msgExtra: nextExtra }); } catch { /* lỗi đã nằm trong messages/log */ }
    }
  }

  // Một lượt thật. queued=true nghĩa là tin người dùng ĐÃ có sẵn trong messages.
  // resume=true: chạy TIẾP từ _pausedMessages (không thêm tin người dùng, không chạy lại
  // tool đã chạy) — dùng sau khi người dùng bấm "Tiếp tục" ở banner đổi model.
  async _turn(body, { queued = false, resume = false, resumeMessages = null, msgExtra = {} } = {}) {
    this.refreshStyle?.();
    if (this.stopping) return { ok: false, reason: 'stopped', error: 'Tab đã bị dừng.' };

    // Câu hỏi về tiến độ chỉ cần đối chiếu kết quả tại máy, không gọi API.
    if(this.mode==='workspace' && !resume && !msgExtra.attachments?.length){
      const recent=[...(this.changes?.values()||[])].reverse().find(c=>c.folder===this.folder&&!c.summary.undone);
      const text=require('./next-project').status(this.folder,body,recent);
      if(text){
        const rows=queued?[]:[{role:'user',text:body}];
        rows.push({role:'assistant',text,parts:[{kind:'text',text}]});
        this.messages.push(...rows);
        this._appendMessages(rows);
        this._noteMsgChange();
        return {ok:true,text};
      }
    }
    // Chưa có khoá nào (máy mới: chưa thêm provider, chưa đăng nhập FreePi): báo rõ
    // đường sửa thay vì để gateway trả 401 khó hiểu.
    if (!this._injectedClient) {
      const ep = this.endpoint();
      if (!ep.apiKey && !ep.token) {
        const msg = 'Chưa cấu hình API cho model này — mở Menu ☰ → "Kết nối API" để thêm '
          + 'nhà cung cấp (Base URL + API Key).';
        this.logLine('✗ ' + msg);
        return { ok: false, reason: 'no_auth', error: msg };
      }
    }

    if (!queued && !resume) {
      // Thêm tin người dùng vào messages ngay (pumpTab/phản hồi kịp thời).
      this.messages.push({ role: 'user', text: body, ...msgExtra });
      // 1.3s sau khi có tin mới mà TIN CUỐI VẪN KHÔNG AI SỬA (chưa có stream/tool/delta
      // nào về) thì chủ động ghi dấu đổi để pumpTab phát chat:update — vì renderer chỉ
      // vẽ lại khi nó nhận được sự kiện chat:update, mà `pollSession` chỉ trả true khi
      // `_msgVersion` tăng; một số phiên stream quá im lặng (nghĩ lâu, server chậm trả
      // delta đầu tiên) không có sự kiện nào để đẩy tin người dùng vừa gõ lên.
      const v0 = this._msgVersion;
      const t0 = setTimeout(() => {
        if (this._msgVersion === v0 && !this.stopping) {
          this._msgVersion++;
          if (this.onDirty) this.onDirty(this);
        }
      }, 1300);
      if (t0.unref) t0.unref();
      this._appendMessages([{ role: 'user', text: body }]);
    }
    this.busy = true;
    this.lastInputAt = Date.now();
    // Y1 — báo renderer biết tab đang chạy (hiện nút "Dừng lượt") NGAY, không đợi
    // stream ra delta đầu tiên (model nghĩ lâu thì nút vẫn phải hiện).
    this._noteMsgChange();

    // Lịch sử API = toàn bộ messages ĐÃ chốt (bỏ tin assistant "mọc dần"). Nhờ vậy
    // tin người dùng vừa gửi chắc chắn nằm trong lịch sử và không bị lặp.
    // Khi resume: dùng lại ĐÚNG mảng đã lưu lúc dừng (đã gồm tool results đã chạy).
    const history = resume && Array.isArray(resumeMessages)
      ? resumeMessages.slice()
      : this.messages.filter(m => !m.live).map(m => toApiMessage(m)).filter(Boolean);
    const startIdx = history.length;

    // Tin assistant "mọc dần": renderer vẽ chữ/tool ngay khi stream về, không phải
    // đợi hết lượt. Cuối lượt tin này bị gỡ và thay bằng messages thật của runTurn.
    const live = { role: 'assistant', parts: [], text: '', live: true };
    if (this.mode === 'workspace') live.activity = {start:Date.now(),rev:0,phase:'start'};
    this.messages.push(live);
    this._live = live;
    this._noteMsgChange();
    this.logLine(resume
      ? '▶ chạy tiếp lượt đã tạm dừng (người dùng đã đồng ý model tốn credit)'
      : `▶ lượt mới: ${body.replace(/\s+/g, ' ').slice(0, 80)}`);

    const client = this.client();
    const localFiles=this.mode==='workspace' && require('./workspace-compat').localCoder(client.config?.baseUrl,this.model)
      && !!require('./workspace-delivery').intent(msgExtra.displayText ?? body);
    let ctl = new AbortController();
    this._ctl = ctl;

    let res;
    // Ultimate Retry — lỗi TẠM THỜI (stream đứt/timeout, 503 hàng đợi, mất mạng)
    // không được làm DỪNG nhiệm vụ. Thử lại ở mức LƯỢT: dùng chính history đã chạy
    // (res.messages) làm điểm resume nên tool đã xong KHÔNG bị chạy lại.
    // retryMax < 0 ⇒ vô hạn. Vòng lặp chỉ thoát khi xong, khi hết số lần, khi gặp lỗi
    // KHÔNG tạm thời (no_auth, model_swap, 4xx…) hoặc khi người dùng bấm Dừng.
    // Đọc lại mỗi lần thử: người dùng có thể bật/tắt Ultimate Retry hoặc đổi số lần
    // NGAY GIỮA lượt đang chạy (menu áp tức thì) mà không phải gửi lại tin.
    const retryPlan = () => {
      const infinite = this.retryMax < 0;
      const max = this.ultimateRetry ? (infinite ? Infinity : Math.max(1, Number(this.retryMax) || 5)) : 1;
      return { infinite, max, label: infinite ? '∞' : String(max) };
    };
    // Token huỷ của lượt: abortTurn() đánh dấu vào đây để vòng retry biết dừng NGAY
    // cả khi đang trong thời gian chờ (lúc đó _ctl chưa có controller mới).
    const turnToken = { cancelled: false, wake: null };
    this._turnToken = turnToken;
    const changes = this.mode === 'workspace'
      ? new (require('./workspace-changes').WorkspaceChanges)(this.folder) : null;
    const recent = changes && [...(this.changes?.values() || [])].reverse()
      .find(c=>c.folder===changes.folder && !c.summary.undone);
    let turnHistory = history;

    for (let attemptNo = 1; ; attemptNo++) {
      // Mỗi lần thử phải có controller RIÊNG: controller cũ đã bị abort.
      if (attemptNo > 1) { ctl = new AbortController(); this._ctl = ctl; }
      const liveMark = live.parts.length;
      try {
        res = await runTurn({
          client,
          model: this.model,
          root: this.folder,
          systemPrompt: applyResponseStyle(
            this.mode === 'ask'
              ? 'You are Dominus in Q&A mode. Answer directly in the user’s language. You can discuss code and analyze provided attachments. You have no access to the local project or commands. For local file changes, explain how to switch to Workspace.'
              : this.systemPrompt || buildSystemPrompt({ root: this.folder, toolNames: this.toolNames(),localFiles }),
            this.responseStyle?.text
          ) + (changes && !localFiles ? '\n\n' + require('./workspace-delivery').rules : ''),
          localFiles,
          autoBuild: true,
          inspectWeb: process.versions.electron ? require('./workspace-browser').open : null,
          workspaceRequest: changes && !resume ? (msgExtra.displayText ?? body) : '',
          recentFiles: recent ? [...recent.entries.keys()] : [],
          tools: this.toolNames(),
          changes,
          messages: turnHistory,
          reasoningEffort: this.reasoningEffort || this.thinkingLevel || undefined,
          contextWindow: contextWindowFor(this.model),
          maxTokens: MAX_OUTPUT_TOKENS,
          maxSteps: 32,
          signal: ctl.signal,
          // Người dùng đã bấm "Tiếp tục" ⇒ cho phép model tốn credit ở lượt này.
          allowPaid: this.allowPaid === true,
          // Hộp xác nhận trước khi chạy tool nguy hiểm (bash/write/edit…).
          approve: this.approve ? (req) => this._approve(req) : null,
          // Cho phép lấy tin đang xếp hàng giữa các bước: model thấy tin mới ở bước sau
          // thay vì phải đợi hết lượt.
          takePending: () => this._pending.splice(0, this._pending.length)
            .map(t => typeof t === 'string'
              ? { role: 'user', content: t }
              : toApiMessage({ role: 'user', text: t.body, ...(t.msgExtra || {}) })),
          onEvent: ev => this.onEvent(ev),
          // Tool graph_* báo node vừa đọc để panel sáng lên (không đưa vào parts[]).
          onUiEvent: ev => { try { if (this.onUi) this.onUi(ev); } catch {} },
          graph: this.graphDir ? { dir: this.graphDir, folder: this.folder } : null
        });
      } catch (err) {
        res = {
          ok: false, stopped: 'error',
          error: { code: (err && err.code) || 'llm_error', message: String((err && err.message) || err) },
          text: '', messages: []
        };
      }

      const plan = retryPlan();
      if (!this.ultimateRetry || attemptNo >= plan.max) break;
      if (turnToken.cancelled || this.stopping) break;
      if (!isTransientTurnError(res)) break;

      // Giữ phần đã chạy được: resume đúng chỗ dừng, không lặp tool.
      if (Array.isArray(res.messages) && res.messages.length) turnHistory = res.messages;
      // Bỏ phần chữ/tool của lần vừa hỏng khỏi tin "mọc dần" (lần sau sẽ sinh lại),
      // nếu không người dùng thấy chữ bị lặp đôi.
      if (live.parts.length > liveMark) {
        live.parts.length = liveMark;
        live.text = live.parts.filter(p => p.kind === 'text').map(p => p.text).join('');
      }
      // Backoff 1→2→4→8… Trần 8s khi retry HỮU HẠN, nhưng 60s khi VÔ HẠN: provider
      // chặn hẳn (429/503 kéo dài) thì gửi dồn dập cũng vô ích và dễ bị đánh dấu.
      const capMs = plan.infinite ? 60000 : 8000;
      const wait = Math.min(1000 * Math.pow(2, attemptNo - 1), capMs);
      const why = (res.error && (res.error.message || res.error.code)) || 'lỗi tạm thời';
      this.logLine(`↻ Ultimate Retry ${attemptNo}/${plan.label} sau ${wait}ms — ${why}`);
      this.onEvent({ type: 'note', text: `↻ tự gửi lại lần ${attemptNo + 1}/${plan.label} sau ${Math.round(wait / 1000)}s — ${why}` });
      this._noteMsgChange();
      // Chờ "thức dậy được": bấm Dừng thì thoát ngay, không phải đợi hết backoff.
      await new Promise(r => {
        turnToken.wake = r;
        setTimeout(r, wait);
      });
      turnToken.wake = null;
      if (turnToken.cancelled || this.stopping) break;
    }

    this.busy = false;
    this._ctl = null;
    this._turnToken = null;
    // Bấm Dừng trong lúc CHỜ retry: coi như huỷ lượt, không báo lỗi (người dùng chủ động).
    if (turnToken.cancelled && !res.ok && res.stopped !== 'model_swap') res = { ...res, stopped: 'cancelled' };
    // Y1 — lượt xong/huỷ: báo để renderer gỡ nút "Dừng lượt".
    this._noteMsgChange();

    // Tin đã được model nhận giữa lượt thì không chạy lại ở _drainQueue.
    // (takePending đã rút khỏi _pending; các tin đến sau vẫn còn trong hàng.)

    // Gỡ tin "mọc dần" rồi ghép messages thật — CHỈ phần mới sinh ra trong lượt này
    // (res.messages chứa cả lịch sử đã gửi; lấy thêm là lặp tin và làm mất tin user).
    const liveIdx = this.messages.indexOf(live);
    if (liveIdx >= 0) this.messages.splice(liveIdx, 1);
    this._live = null;

    // Gateway tự đổi model: TẠM DỪNG. Giữ history tại điểm dừng để resume đúng chỗ
    // (không chạy lại tool đã chạy), báo renderer hiện banner, và không ghi tin dở.
    const changeCard = changes?.finish(this);
    if (changeCard) this.messages.splice(liveIdx >= 0 ? liveIdx : this.messages.length, 0, changeCard);
    if (res.stopped === 'model_swap') {
      const swap = (res.error && res.error.swap) || null;
      this.swap = swap ? { ...swap, at: Date.now() } : null;
      this.paused = true;
      this._pausedMessages = Array.isArray(res.messages) ? res.messages.slice() : history.slice();
      this._noteMsgChange();
      if (swap) {
        this.logLine(`⚠ gateway tự đổi model: ${swap.declared || '?'} → ${swap.served}`
          + `${swap.billable ? ' (tốn credit)' : ''} — tab tạm dừng, chờ xác nhận`);
      }
      if (this.onSwap) { try { this.onSwap(this); } catch {} }
      return {
        ok: false, reason: 'model_swap',
        error: (res.error && res.error.message) || 'Gateway tự đổi model — tab tạm dừng.',
        swap: this.swap
      };
    }

    let added = [];
    if (res.ok || res.stopped === 'max_steps' || res.stopped === 'error') {
      // Chỉ lấy message LƯỢT NÀY sinh ra; tin `user` đã có sẵn trong this.messages
      // (cả tin vừa gửi lẫn tin lấy từ hàng đợi giữa lượt) nên phải bỏ để không lặp.
      const fresh = Array.isArray(res.newMessages) ? res.newMessages : (res.messages || []).slice(startIdx);
      added = fresh.filter(m => m.role !== 'user').map(apiToView).filter(Boolean);
      if (!added.length && live.parts.length) {
        added = [{ role: 'assistant', parts: live.parts, text: live.text }];
      }
      // Chèn vào ĐÚNG chỗ tin "mọc dần" đứng: tin người dùng đến trong lúc chạy
      // (đang xếp hàng) phải nằm SAU câu trả lời này, không phải trước.
      const at = liveIdx >= 0 ? liveIdx : this.messages.length;
      this.messages.splice(at, 0, ...added);
      this._appendMessages(added);
    } else if (live.parts.length) {
      added = [{ role: 'assistant', parts: live.parts, text: live.text, partial: true }];
      const at = liveIdx >= 0 ? liveIdx : this.messages.length;
      this.messages.splice(at, 0, ...added);
    }
    this._noteMsgChange();

    if (res.stopped === 'cancelled') {
      this.logLine('⏹ đã dừng giữa lượt');
      return { ok: false, reason: 'cancelled', error: 'Đã dừng giữa lượt.' };
    }
    if (!res.ok) {
      const msg = (res.error && res.error.message) || 'Lỗi khi gọi model.';
      this.logLine(`✗ lỗi: ${msg}`);
      return { ok: false, reason: (res.error && res.error.code) || 'error', error: msg, partial: res.text || '' };
    }
    // Tổng token của phiên (footer hiện được cả khi dùng provider ngoài, không cần
    // /me/stats của FreePi).
    this.usage = addUsage(this.usage, res.usage);
    this.logLine(`✓ xong · ${res.steps || 1} bước · ${(res.usage && res.usage.totalTokens) || 0} token`);
    return { ok: true, text: res.text || '', usage: res.usage };
  }

  // Người dùng xác nhận tiếp tục sau khi gateway tự đổi model.
  //   * allowPaid = true cho tới khi đổi model / khởi động lại tab (giống chế độ CLI)
  //   * chạy TIẾP lượt đã dừng nếu còn history dở (không chạy lại tool đã chạy)
  resumeAfterSwap() {
    if (!this.swap && !this.paused) return false;
    this.swap = null;
    this.paused = false;
    this.allowPaid = true;
    const paused = this._pausedMessages;
    this._pausedMessages = null;
    this._noteMsgChange();
    if (Array.isArray(paused) && paused.length) {
      const run = () => this._turn('', { resume: true, resumeMessages: paused });
      const p = this.chain.then(run, run);
      this.chain = p.then(() => {}, () => {}).then(() => this._drainQueue());
      p.catch(() => {});
    }
    return true;
  }

  toolNames() {
    if (this.mode === 'ask') return [];
    return [...ROLE_TOOLS.full];     // tab thường: đủ 8 tool
  }

  // ------------------------------------------------------------ model / thinking
  async setModel(ref) {
    const want = String(ref || '').trim();
    if (!want) return { ok: false, reason: 'no-ref' };
    // GIỮ ref đầy đủ (free-pi/glm-5.4) cho chip/UI; llm.js tự bỏ tiền tố khi gọi API.
    // Mỗi lần người dùng CHỌN model là một lần xác nhận mới: huỷ "đồng ý dùng model tốn
    // credit" và tạm dừng cũ (kể cả khi ref trùng — tránh trạng thái cho phép bị dính).
    this.allowPaid = false;
    this.swap = null;
    this.paused = false;
    this._pausedMessages = null;
    if (want !== this.model) {
      this.model = want;
      if (this.onDirty) this.onDirty(this);
    }
    return { ok: true, model: this.model, reason: 'api' };
  }

  async getThinkingLevels() {
    return { ok: true, levels: ['off', 'minimal', 'low', 'medium', 'high'], current: this.thinkingLevel || '', supports: true, caps: {}, reason: 'api' };
  }

  async setThinkingLevel(level, { persist = false } = {}) {
    const lv = String(level || '').toLowerCase();
    if (!lv) return { ok: false, reason: 'no-level' };
    // Chỉ nhận mức pi biết (model-caps.ALL_LEVELS). Trước đây pi tự từ chối mức lạ; giờ
    // app gọi API trực tiếp nên phải tự kiểm, nếu không "zzz" lọt vào reasoning_effort.
    if (!LEVELS.includes(lv)) return { ok: false, reason: 'bad-level', level: lv };
    this.thinkingLevel = lv;
    this.reasoningEffort = lv;
    if (this.onDirty) this.onDirty(this);
    return { ok: true, level: lv, reason: 'api' };
  }

  async cycleThinking() {
    const levels = ['off', 'minimal', 'low', 'medium', 'high'];
    const cur = this.thinkingLevel || 'off';
    const i = levels.indexOf(cur);
    const next = levels[(i + 1) % levels.length];
    return this.setThinkingLevel(next, {});
  }

  // ------------------------------------------------------------ sự kiện stream
  // Quan trọng: renderer được drive bằng messages (chat:update). Để tin CUỐI (assistant)
  // "mọc" dần, ta gộp các delta lại và cập nhật messages ở từng mốc (text/tool) —
  // vẫn phát onDirty để pumpTab đẩy lên.
  onEvent(ev) {
    if (!ev) return;
    if (ev.type==='workspace_adapter') this._adapterModel=ev.active ? this.model : null;
    const live = this._live;
    if (live) {
      const a = live.activity;
      if (a && ['workspace_note','step','receiving','tool_prepare','tool_start','tool_end','retry','queue','note'].includes(ev.type)) {
        a.rev++;
        a.phase=ev.type;
        a.since=Date.now();
        a.name=ev.name || '';
        a.chars=ev.chars || 0;
        a.file=String(ev.file || ev.input?.path || '').slice(0,400);
        a.waitMs=Number(ev.waitMs) || 0;
        a.retryCode=ev.code || '';
        if (ev.type==='retry') {
          const label=ev.code==='queue_full' ? 'Máy chủ đang bận' : 'Kết nối gián đoạn';
          live.parts.push({kind:'note',text:label+(ev.status?' · HTTP '+ev.status:'')+' · thử lại lần '+ev.attempt+' sau '+Math.ceil(a.waitMs/1000)+' giây'});
        }
        a.step=ev.n || a.step || 1;
        if (ev.type==='note') live.parts.push({kind:'note',text:'Đang thử kết nối lại…'});
        this._msgVersion++;
      }
      if (ev.type === 'text' && ev.text) {
        const last = live.parts[live.parts.length - 1];
        if (last && last.kind === 'text') last.text += ev.text;
        else live.parts.push({ kind: 'text', text: ev.text });
        live.text = live.parts.filter(p => p.kind === 'text').map(p => p.text).join('');
        this._msgVersion++;
      } else if (ev.type === 'reasoning' && ev.text) {
        // Suy nghĩ của model phải nằm TRONG luồng part, nếu không renderer không có
        // gì để gộp cùng tool call và người dùng chỉ thấy các khối bị tách rời.
        const last = live.parts[live.parts.length - 1];
        if (last && last.kind === 'thinking') last.text += ev.text;
        else live.parts.push({ kind: 'thinking', text: ev.text });
        this._msgVersion++;
      } else if (ev.type === 'tool_start') {
        live.parts.push({ kind: 'tool', name: ev.name || 'tool', id: ev.id || '', args: ev.input || {}, running: true, startedAt:Date.now() });
        this._msgVersion++;
        const arg = ev.input && typeof ev.input === 'object' ? shortArgs(ev.input) : '';
        this.logLine(`⚙ ${ev.name || 'tool'} ${arg}`.trim());
      } else if (ev.type === 'tool_end') {
        for (let i = live.parts.length - 1; i >= 0; i--) {
          const p = live.parts[i];
          if (p.kind === 'tool' && p.running && (!ev.name || p.name === ev.name)) {
            p.running = false;
            p.done = true;
            p.duration = Date.now()-p.startedAt;
            p.outcome = String(ev.output || '').slice(0,180);
            if (p.name === 'bash') p.outcome = String(ev.output || '').slice(-90);
            break;
          }
        }
        this._msgVersion++;
        this.logLine(`  ↳ ${ev.name || 'tool'} trả ${String(ev.output || '').length} ký tự`);
      } else if (ev.type === 'workspace_note') {
        live.parts.push({kind:'note',text:ev.text});
        this.logLine(ev.text);
        this._msgVersion++;
      } else if (ev.type === 'queued_input') {
        this._msgVersion++;
        this.logLine(`✉ đã chèn ${ev.count} tin mới vào lượt đang chạy`);
      } else if (ev.type === 'compacted' && ev.dropped) {
        live.parts.push({ kind: 'note', text: `Đã nén ngữ cảnh: bỏ ${ev.dropped} tin cũ (tóm tắt ${ev.summaryChars || 0} ký tự).` });
        this._msgVersion++;
      } else if (ev.type === 'compact_warn') {
        live.parts.push({ kind: 'note', text: `Nén ngữ cảnh: ${ev.message || 'cảnh báo'}` });
        this._msgVersion++;
      }
    }
    if (this.onDirty) this.onDirty(this);
  }
}

// Cộng dồn usage qua các lượt của một tab.
function addUsage(acc, u) {
  const base = acc || { promptTokens: 0, completionTokens: 0, totalTokens: 0, turns: 0 };
  if (!u) return base;
  return {
    promptTokens: base.promptTokens + (u.promptTokens || 0),
    completionTokens: base.completionTokens + (u.completionTokens || 0),
    totalTokens: base.totalTokens + (u.totalTokens || 0),
    turns: (base.turns || 0) + 1
  };
}

// Tham số tool gọn 1 dòng cho nhật ký (đường dẫn, lệnh, …).
function shortArgs(input) {
  const keys = ['path', 'file', 'pattern', 'command', 'cmd', 'query', 'url'];
  for (const k of keys) {
    if (input && typeof input[k] === 'string' && input[k]) {
      const v = input[k].replace(/\s+/g, ' ').trim();
      return v.length > 70 ? v.slice(0, 69) + '…' : v;
    }
  }
  const s = JSON.stringify(input || {});
  return s.length > 70 ? s.slice(0, 69) + '…' : s;
}

// Chuyển view-message (pi shape) → message API (OpenAI shape).
function toApiMessage(m) {
  if (!m) return null;
  if (m.role === 'user') {
    if (Array.isArray(m.images) && m.images.length) {
      const blocks = [{ type: 'text', text: m.text || 'Hãy phân tích hình ảnh này.' }];
      for (const img of m.images) {
        if (img && img.dataUrl) blocks.push({ type: 'image_url', image_url: { url: img.dataUrl } });
      }
      return { role: 'user', content: blocks };
    }
    return { role: 'user', content: m.text || '' };
  }
  if (m.role === 'assistant') {
    const parts = Array.isArray(m.parts) ? m.parts : [];
    const text = parts.filter(p => p.kind === 'text').map(p => p.text).join('');
    // Gửi lại lịch sử PHẢI theo đúng shape OpenAI: tool_calls nằm ở field riêng với
    // id, không phải block trong content — sai shape thì gateway trả 400 ở lượt sau.
    const calls = parts.filter(p => p.kind === 'tool' && p.name).map((p, i) => ({
      id: p.id || `call_hist_${i}`,
      type: 'function',
      function: { name: p.name, arguments: JSON.stringify(p.args || {}) }
    }));
    const out = { role: 'assistant', content: text || '' };
    if (calls.length) out.tool_calls = calls;
    return out;
  }
  if (m.role === 'toolResult') {
    return { role: 'tool', tool_call_id: m.id || '', name: m.name || '', content: m.text || '' };
  }
  return null;
}

// Ngược: API message → view-message.
function apiToView(m) {
  if (!m) return null;
  if (m.role === 'user') {
    if (Array.isArray(m.content)) {
      const texts = [];
      const atts = [];
      let imgIdx = 0;
      for (const b of m.content) {
        if (!b) continue;
        if (b.type === 'text' && b.text) texts.push(b.text);
        else if (b.type === 'image_url' && b.image_url && b.image_url.url) {
          imgIdx++;
          atts.push({ kind: 'image', name: `image-${imgIdx}.png`, dataUrl: b.image_url.url });
        }
      }
      return { role: 'user', text: texts.join('\n'), ...(atts.length ? { attachments: atts } : {}) };
    }
    return { role: 'user', text: typeof m.content === 'string' ? m.content : '' };
  }
  if (m.role === 'assistant') {
    const parts = [];
    // Suy nghĩ của model: gateway chuẩn OpenAI đặt ở `reasoning_content`, một số
    // provider đặt trong content dạng block. Phải chuyển vào parts để renderer gộp
    // chung khối với tool call thay vì mất hẳn.
    if (typeof m.reasoning_content === 'string' && m.reasoning_content.trim()) {
      parts.push({ kind: 'thinking', text: m.reasoning_content });
    }
    if (typeof m.reasoning === 'string' && m.reasoning.trim()) {
      parts.push({ kind: 'thinking', text: m.reasoning });
    }
    // Nhiều provider trả content dạng CHUỖI (không phải mảng block) — gom thành 1 text.
    if (typeof m.content === 'string' && m.content) {
      parts.push({ kind: 'text', text: m.content });
    } else if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type === 'text' && b.text) parts.push({ kind: 'text', text: b.text });
        else if (b.type === 'thinking' || b.type === 'reasoning') {
          if (b.text || b.thinking) parts.push({ kind: 'thinking', text: b.text || b.thinking });
        }
        else if (b.type === 'recipe') { /* bỏ */ }
        else if (b.type === 'tool_call' || b.type === 'toolCall') {
          parts.push({ kind: 'tool', name: (b.function && b.function.name) || 'tool', id: b.id || '' });
        }
      }
    }
    // tool_calls của OpenAI nằm Ở NGOÀI content — thiếu phần này thì bước gọi tool
    // không hiện và không được gộp thành khối "Tiến trình" như bản CLI.
    const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
    for (const c of calls) {
      const name = (c.function && c.function.name) || c.name || 'tool';
      let args = {};
      try { args = JSON.parse((c.function && c.function.arguments) || '{}'); } catch { args = {}; }
      parts.push({ kind: 'tool', name, id: c.id || '', args });
    }
    return { role: 'assistant', parts, text: parts.filter(p => p.kind === 'text').map(p => p.text).join('') };
  }
  if (m.role === 'tool') {
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
    return { role: 'toolResult', name: m.name || 'tool', id: m.tool_call_id || '', text };
  }
  return null;
}

// Lỗi TẠM THỜI — đáng tự gửi lại (Ultimate Retry). Loại trừ rõ: model_swap (phải
// dừng để hỏi người dùng), no_auth, bad_json, 4xx không retryable.
const TRANSIENT_CODES = /^(stream_broken|idle_timeout|network|queue_full|rate_limit|session_limit|http_50[234])$/;
const TRANSIENT_MSG = /stream đứt|aborted due to timeout|timed? ?out|HTTP 503|temporarily unavailable|hàng đợi đầy|hết slot phiên|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|socket hang up|fetch failed|network/i;

// retryMax = TỔNG số lần thử của một lượt (gồm cả lần đầu).
//   -1 (hoặc số âm) = vô hạn · 0 hoặc không hợp lệ = 5 (mặc định)
function normalizeRetryMax(v) {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n === 0) return 5;
  return n < 0 ? -1 : Math.max(1, n);
}

function isTransientTurnError(res) {
  if (!res || res.ok) return false;
  if (res.stopped !== 'error') return false;
  const e = res.error || {};
  const code = String(e.code || '');
  if (code === 'model_swap' || code === 'cancelled' || code === 'project_check') return false;
  if (TRANSIENT_CODES.test(code)) return true;
  return TRANSIENT_MSG.test(String(e.message || ''));
}

module.exports = { AgentTab, toApiMessage, apiToView, isTransientTurnError };
