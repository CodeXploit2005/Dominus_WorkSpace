// agent/llm.js — client HTTP gọi model qua gateway FreePi (OpenAI-compatible).
//
// Thay cho free-pi-cli + PTY + TUI: app gửi thẳng `POST /v1/chat/completions` (SSE)
// bằng JWT sẵn có trên máy (đọc từ `~/.free-pi/agent/credentials.json`, xem
// `freepi-catalog.js`) hoặc bằng API key người dùng nhập.
//
// Nguyên tắc:
//   * Không tin nội dung model trả về: `tool_calls` chỉ được coi là *yêu cầu* gọi tool,
//     loop.js quyết định có chạy hay không, và mọi tham số phải validate lại.
//   * Retry chỉ với lỗi TẠM THỜI (503 hàng đợi / 429 hạn mức / 5xx). 400/401/403/404
//     thì báo ngay, không thử lại (thử lại chỉ đốt thêm credit).
//   * Huỷ giữa lượt phải cắt được stream thật (AbortController), không để socket treo.
//
// Module thuần Node (không require electron) để test offline bằng HTTP server giả:
//   node test-agent-llm.js
const { readToken, clientVersion } = require('../freepi-catalog');
const { modelId } = require('./model-info');
const guard = require('./model-guard');

const DEFAULT_BASE_URL = 'https://api.freepi.ai/v1';
const FIRST_BYTE_TIMEOUT_MS = 60000;    // chờ byte đầu tiên của câu trả lời
const IDLE_TIMEOUT_MS = 120000;         // im lặng quá lâu giữa 2 chunk ⇒ coi như đứt
const RETRY_DEFAULT = {
  attempts: 6,          // số lần thử LẠI (không tính lần đầu)
  baseMs: 800,          // backoff: baseMs * 2^n (có jitter)
  maxMs: 15000,
  holdMs: 5 * 60 * 1000 // trần tổng thời gian chờ hàng đợi cho MỘT lượt
};
// Ultimate Retry: ngân sách thử lại rộng hơn hẳn cho lỗi tạm thời (xem
// AgentTab.ultimateRetry). Không đổi hành vi khi cờ TẮT.
const RETRY_ULTIMATE = {
  attempts: 12,
  baseMs: 1200,
  maxMs: 30000,
  holdMs: 15 * 60 * 1000
};

class LlmError extends Error {
  constructor(message, { status = 0, code = 'llm_error', retryable = false, swap = null } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    // Thông tin "gateway tự đổi model" (xem agent/model-guard.js). Có `swap` ⇒ tab phải
    // TẠM DỪNG chứ không được thử lại (thử lại chỉ đốt thêm credit trên engine đã đổi).
    this.swap = swap || null;
  }
}

// Nút Dừng phải ngắt được cả thời gian chờ Retry-After của nhà cung cấp.
const sleep = (ms,signal) => new Promise(resolve => {
  if (signal?.aborted) return resolve();
  const timer=setTimeout(finish,Math.max(0,ms));
  function finish() {
    clearTimeout(timer);
    signal?.removeEventListener('abort',finish);
    resolve();
  }
  signal?.addEventListener('abort',finish,{once:true});
});

// Ước lượng token thô khi gateway không trả `usage` (4 ký tự ≈ 1 token).
function estimateTokens(text) {
  const s = typeof text === 'string' ? text : '';
  return s ? Math.ceil(s.length / 4) : 0;
}

// 503 của bansos/LX-503 là "hàng đợi đầy", KHÔNG phải model hỏng ⇒ chờ rồi thử lại.
function isQueueBody(text) {
  return /LX-503|queue is full|admission|busy/i.test(String(text || ''));
}

function parseRetryAfter(value) {
  const v = String(value || '').trim();
  if (!v) return 0;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0;
}

// Chọn token để gắn Authorization: ưu tiên API key người dùng nhập, rồi JWT của CLI.
function resolveAuth(opts = {}) {
  const apiKey = String(opts.apiKey || '').trim();
  if (apiKey) return { token: apiKey, source: 'api_key' };
  const jwt = String(opts.token || '').trim() || readToken(opts.agentDir);
  if (jwt) return { token: jwt, source: 'credentials' };
  return { token: '', source: 'none' };
}

// Gửi model dạng RAW id (`particle`), không phải ref (`free-pi/particle`): đo thật trên
// gateway FreePi — id thô mới được route đúng, còn kèm tiền tố provider thì bị trả về
// model mặc định của tài khoản.
//
// Chú ý: KHÔNG dùng `modelId()` (lấy phần SAU `/` cuối). Nhiều provider tự thêm khai
// model id CÓ CHỨA `/` (vd SuperToken `st/deepseek-v4.1-flash-free`) và gateway của họ
// route theo ĐÚNG id đã khai — strip prefix là gửi sai id ⇒ 402 "quota exhausted" (đo
// thật 11/12 trên std.ai.id). Chỉ bỏ tiền tố provider ĐẦU TIÊN (`free-pi/` hay ref
// `provider/id`), giữ nguyên phần còn lại.
function normalizeModel(ref) {
  const s = String(ref == null ? '' : ref).trim();
  if (!s) return '';
  const i = s.indexOf('/');
  return i > 0 ? s.slice(i + 1) : s;
}

// Gateway FreePi = nơi đã đo được việc tự đổi model. Provider tự thêm (baseUrl khác)
// không có cơ chế này nên không bật guard (tránh chặn oan).
function isFreePiGateway(baseUrl) {
  const b = String(baseUrl || DEFAULT_BASE_URL).toLowerCase();
  return b.includes('freepi');
}

function createClient(opts = {}) {
  const cfg = {
    baseUrl: String(opts.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    clientVersion: String(opts.clientVersion || '') || clientVersion(opts.agentDir),
    fetchImpl: opts.fetchImpl || globalThis.fetch,
    retryPartialLeader: opts.retryPartialLeader === true,
    sleepImpl: opts.sleepImpl || sleep,
    ultimate: opts.ultimate === true,
    retry: { ...RETRY_DEFAULT, ...(opts.ultimate ? RETRY_ULTIMATE : {}), ...(opts.retry || {}) },
    onRetry: typeof opts.onRetry === 'function' ? opts.onRetry : null,
    onQueue: typeof opts.onQueue === 'function' ? opts.onQueue : null,
    agentDir: opts.agentDir || '',
    apiKey: opts.apiKey || '',
    token: opts.token || '',
    sessionId: opts.sessionId || '',
    adContext: opts.adContext || '',
    // Guard "gateway tự đổi model": mặc định BẬT với gateway FreePi (đo được là có đổi),
    // TẮT với provider tự thêm (baseUrl riêng không có cơ chế này).
    guardModel: opts.guardModel !== undefined ? !!opts.guardModel : isFreePiGateway(opts.baseUrl),
    freeFamilies: Array.isArray(opts.freeFamilies) ? opts.freeFamilies : []
  };

  function headers(extra = {}) {
    const auth = resolveAuth({ apiKey: cfg.apiKey, token: cfg.token, agentDir: cfg.agentDir });
    const h = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'x-client-version': cfg.clientVersion,
      // pi gửi 2 header này; gateway dùng x-session-id để gom/nhận diện phiên.
      'x-session-id': cfg.sessionId || 'gui',
      // Từ chối ngữ cảnh quảng cáo (pi làm y vậy khi không có ad context).
      'x-ad-context': cfg.adContext || 'none',
      ...extra
    };
    if (auth.token) h.authorization = `Bearer ${auth.token}`;
    return h;
  }

  function authInfo() {
    const a = resolveAuth({ apiKey: cfg.apiKey, token: cfg.token, agentDir: cfg.agentDir });
    return { source: a.source, hasToken: !!a.token, clientVersion: cfg.clientVersion, baseUrl: cfg.baseUrl };
  }

  return { chat: req => chat(cfg, headers, req), config: cfg, authInfo };
}

// Gộp AbortSignal của người gọi với timeout im lặng của từng chunk.
function anySignal(signals) {
  const list = signals.filter(Boolean);
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(list);
  const ctl = new AbortController();
  for (const s of list) {
    if (s.aborted) { ctl.abort(s.reason); break; }
    s.addEventListener('abort', () => ctl.abort(s.reason), { once: true });
  }
  return ctl.signal;
}

// ---------------------------------------------------------------- gọi một lượt
//
// req: { model, messages, tools?, toolChoice?, reasoningEffort?, temperature?, maxTokens?,
//        signal?, onDelta?, onReasoning?, onToolCallDelta? }
// trả: { text, reasoning, toolCalls:[{ id, name, arguments, input }], usage, finishReason,
//        model, attempts }
async function chat(cfg, headers, req = {}) {
  const body = {
    model: normalizeModel(req.model),
    messages: Array.isArray(req.messages) ? req.messages : [],
    stream: true
  };
  if (!body.model) throw new LlmError('chưa chọn model', { code: 'no_model' });
  if (!body.messages.length) throw new LlmError('chưa có message nào để gửi', { code: 'no_messages' });
  if (Array.isArray(req.tools) && req.tools.length) {
    body.tools = req.tools;
    body.tool_choice = req.toolChoice || 'auto';
  }
  if (req.reasoningEffort) body.reasoning_effort = String(req.reasoningEffort);
  if (Number.isFinite(req.temperature)) body.temperature = Number(req.temperature);
  if (Number.isFinite(req.maxTokens)) body.max_tokens = Number(req.maxTokens);
  if (req.responseFormat) body.response_format=req.responseFormat;
  // Xin usage trong chunk cuối (OpenAI chuẩn); gateway bỏ qua cũng không sao.
  body.stream_options = { include_usage: true };

  const url = `${cfg.baseUrl}/chat/completions`;
  const started = Date.now();
  let attempt = 0;
  let lastErr = null;

  for (;;) {
    if (req.signal && req.signal.aborted) throw new LlmError('đã huỷ', { code: 'cancelled' });
    attempt++;
    let res;
    // Chỉ giới hạn thời gian chờ header. AbortSignal.timeout không thể tắt
    // sau fetch và sẽ cắt cả stream đang nhận đều đặn.
    const ctl = new AbortController();
    const headerTimer = setTimeout(() => ctl.abort(new Error('timeout khi chờ phản hồi')), FIRST_BYTE_TIMEOUT_MS);
    try {
      res = await cfg.fetchImpl(url, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(body),
        signal: anySignal([req.signal, ctl.signal])
      });
    } catch (err) {
      clearTimeout(headerTimer);
      if (req.signal && req.signal.aborted) throw new LlmError('đã huỷ', { code: 'cancelled' });
      const msg = String((err && err.message) || err);
      if (err.cause?.code==='ECONNREFUSED' && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname))
        throw new LlmError('Không kết nối được '+new URL(url).host+'. Kiểm tra máy chủ local và cổng đã cấu hình.',{code:'local_offline'});
      const error = ctl.signal.aborted
        ? new LlmError(`Máy chủ chưa phản hồi sau ${FIRST_BYTE_TIMEOUT_MS / 1000} giây.`, { code: 'idle_timeout', retryable: true })
        : new LlmError(`lỗi mạng: ${msg}`, { code: 'network', retryable: true });
      // Lỗi mạng/mất kết nối: đáng thử lại nếu còn lượt.
      if (attempt <= cfg.retry.attempts && !(req.workspace && error.code==='idle_timeout' && attempt>=2)) {
        lastErr = error;
        const waitMs=backoffMs(cfg,attempt);
        (req.onRetry || cfg.onRetry)?.({attempt, status:0, waitMs, code:error.code});
        await cfg.sleepImpl(waitMs,req.signal);
        continue;
      }
      throw error;
    }

    clearTimeout(headerTimer);
    if (!res.ok) {
      const raw = await boundedBody(res, ctl, 'text').catch(() => '');
      if (req.signal?.aborted) throw new LlmError('đã huỷ', { code: 'cancelled' });
      const queue = res.status === 503 && isQueueBody(raw);
      // 409 "You've already got 4 Freepi sessions running" = giới hạn SESSION của tài
      // khoản (đo thật ngày 10/12): chờ vài giây cho slot trống rồi thử lại, như lời
      // gateway gợi ý. Không phải xung đột vĩnh viễn nên KHÔNG chết lượt.
      const sessionLimit = res.status === 409 && /sessions/i.test(raw) && /running|4/i.test(raw);
      const retryable = res.status === 429 || res.status >= 500 || sessionLimit;
      const err = new LlmError(readableHttpError(res.status, raw), {
        status: res.status,
        code: sessionLimit ? 'session_limit' : (queue ? 'queue_full' : (res.status === 429 ? 'rate_limit' : `http_${res.status}`)),
        retryable
      });
      // 503 hàng đợi: báo UI biết đang chờ (không tốn token).
      const onQueue = req.onQueue || cfg.onQueue;
      if (retryable && onQueue && queue) onQueue({ waiting: true, attempt, status: res.status });
      // Hết slot phiên là lỗi DÀI HẠN hơn 503 hàng đợi: chỉ thử lại vài lần trong
      // ~30s rồi báo lỗi rõ (đừng chờ vô hạn — các phiên kia có thể chạy rất lâu).
      const maxSessTries = 4;
      if (retryable && attempt <= cfg.retry.attempts && (!sessionLimit || attempt < maxSessTries)) {
        lastErr = err;
        const wait = parseRetryAfter(res.headers.get('retry-after')) ||
          (sessionLimit ? Math.max(4000, backoffMs(cfg, attempt)) : backoffMs(cfg, attempt));
        if (Date.now() - started + wait > cfg.retry.holdMs) throw err;   // quá trần chờ
        const onRetry = req.onRetry || cfg.onRetry;
        if (onRetry) onRetry({ attempt, status: res.status, waitMs: wait, code: err.code });
        await cfg.sleepImpl(wait,req.signal);
        continue;
      }
      throw err;
    }

    // Non-stream (một số provider trả JSON dù xin stream): đọc nguyên khối.
    const ctype = String(res.headers.get('content-type') || '');
    if (ctype.includes('application/json')) {
      const json = await boundedBody(res, ctl, 'json').catch(() => null);
      if (req.signal?.aborted) throw new LlmError('đã huỷ', { code: 'cancelled' });
      if (ctl.signal.aborted) throw new LlmError('hết thời gian chờ JSON', { code: 'idle_timeout', retryable: true });
      if (!json) throw new LlmError('câu trả lời không phải JSON hợp lệ', { code: 'bad_json' });
      const out = fromCompletion(json);
      const swap = checkSwap(cfg, req, body.model, out.model);
      if (swap) throw new LlmError(guard.swapMessage(swap), { code: 'model_swap', swap });
      out.attempts = attempt;
      return out;
    }

    let out;
    try {
      out = await readStream(res, cfg, req, body.model, ctl);
    } catch (err) {
      // Stream đứt/timeout TRƯỚC khi nhận được chữ nào: thử lại vô hại (chưa tốn gì
      // để hiển thị). Đã nhận được một phần thì KHÔNG thử lại — sẽ lặp chữ của người
      // dùng thay vì nối tiếp; ca đó để tầng lượt (AgentTab) quyết định.
      const transient = err instanceof LlmError && (err.code === 'stream_broken' || err.code === 'idle_timeout');
      // Leader gom văn bản nội bộ. Chỉ gửi lại bước HTTP vừa đứt một lần,
      // giữ nguyên kết quả tool ở các bước trước và không chạy lại cả lượt.
      const retryPartial = cfg.retryPartialLeader && attempt === 1;
      const canRetry = transient && (!err.partialReceived || retryPartial) && attempt <= cfg.retry.attempts &&
        !(req.workspace && err.code==='idle_timeout');
      if (canRetry) {
        lastErr = err;
        const onRetry = req.onRetry || cfg.onRetry;
        const waitMs = backoffMs(cfg, attempt);
        if (onRetry) onRetry({ attempt, status: 0, waitMs, code: err.code, partial: !!err.partialReceived });
        await cfg.sleepImpl(waitMs,req.signal);
        continue;
      }
      throw err;
    }
    out.attempts = attempt;
    return out;
  }
}

// Kiểm "model thực phục vụ" so với model đã khai báo. Trả swap | null.
// Chỉ tính khi guard bật, người dùng chưa cho phép, và đã biết model phục vụ.
function checkSwap(cfg, req, declared, served) {
  if (!served) return null;
  const on = req.guardModel !== undefined ? !!req.guardModel : cfg.guardModel;
  const paid = req.allowPaid === true;
  if (!on || paid) return null;
  return guard.detectSwap({ declared, served, freeFamilies: cfg.freeFamilies });
}

function backoffMs(cfg, attempt) {
  const base = Math.min(cfg.retry.maxMs, cfg.retry.baseMs * Math.pow(2, attempt - 1));
  return Math.round(base * (0.75 + Math.random() * 0.5));   // jitter ±25%
}

async function backoff(cfg, attempt, extra) {
  await cfg.sleepImpl(backoffMs(cfg, attempt) + extra);
}

// Thông điệp lỗi đọc được cho người dùng (giữ nguyên JSON gốc trong .rawCode).
function readableHttpError(status, raw) {
  let detail = '';
  try {
    const j = JSON.parse(raw);
    detail = (j && j.error && (j.error.message || j.error.code)) || (j && j.message) || '';
  } catch { detail = String(raw || '').slice(0, 300); }
  if (status === 401 || status === 403) return `không có quyền gọi model (HTTP ${status})${detail ? `: ${detail}` : ''}`;
  if (status === 404) return `không thấy endpoint/model (HTTP 404)${detail ? `: ${detail}` : ''}`;
  if (status === 429) return `bị giới hạn tần suất (HTTP 429)${detail ? `: ${detail}` : ''}`;
  if (status === 503) return `máy chủ đang bận/hàng đợi đầy (HTTP 503)${detail ? `: ${detail}` : ''}`;
  if (status === 409 && /sessions/i.test(detail)) return `hết slot phiên song song (tối đa 4 phiên) — đang chờ slot trống${detail ? `: ${detail}` : ''}`;
  return `HTTP ${status}${detail ? `: ${detail}` : ''}`;
}

// ---------------------------------------------------------------- đọc SSE
async function boundedBody(res, ctl, method) {
  const timer = setTimeout(() => ctl.abort(), IDLE_TIMEOUT_MS);
  try { return await res[method](); } finally { clearTimeout(timer); }
}

async function readStream(res, cfg, req, declared, ctl) {
  const out = {
    text: '', reasoning: '', toolCalls: [], usage: null, finishReason: '',
    model: '', chunks: 0
  };
  const calls = new Map();          // index → { id, name, args }
  let buf = '';
  let idleTimer = null;
  let ended = false;

  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => ctl.abort(new Error('idle timeout')), IDLE_TIMEOUT_MS);
    if (idleTimer.unref) idleTimer.unref();
  };

  const handleData = payload => {
    const line = payload.trim();
    if (!line || ended) return;
    if (line === '[DONE]') { ended=true; return; }
    let j;
    try { j = JSON.parse(line); } catch { return; }   // dòng rác: bỏ qua, không chết cả lượt
    if (j.error) throw new LlmError(readableHttpError(503, JSON.stringify(j)), { code: 'stream_error', retryable: false });
    if (j.model) {
      const served = String(j.model);
      // Guard chỉ chạy ở CHUNK ĐẦU TIÊN có tên model: cắt sớm thì phần completion gần
      // như chưa sinh (prompt thì đã bị tính — không tránh được) và không tốn thêm.
      // Lỗi này KHÔNG retryable: thử lại chỉ đốt credit trên engine đã bị đổi.
      if (!out.model) {
        const swap = checkSwap(cfg, req, declared, served);
        if (swap) {
          out.model = served;
          out.swap = swap;
          throw new LlmError(guard.swapMessage(swap), { code: 'model_swap', swap });
        }
      }
      out.model = served;
    }
    if (j.usage) out.usage = normalizeUsage(j.usage);
    const choice = (j.choices && j.choices[0]) || null;
    if (!choice) return;
    const d = choice.delta || choice.message || {};
    if (typeof d.content === 'string' && d.content) {
      out.text += d.content;
      if (req.onDelta) req.onDelta(d.content);
    }
    // Reasoning có nhiều tên trường tuỳ provider (đo: gateway dùng reasoning_content).
    const rsn = d.reasoning_content || d.reasoning || d.reasoning_text;
    // Gói giữ kết nối không chứng minh model còn tạo dữ liệu.
    if (d.content || rsn || d.tool_calls?.some?.(c=>c.function?.name || c.function?.arguments)) armIdle();
    if (typeof rsn === 'string' && rsn) {
      out.reasoning += rsn;
      if (req.onReasoning) req.onReasoning(rsn);
    }
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        const idx = Number.isFinite(tc.index) ? tc.index : (calls.size ? calls.size - 1 : 0);
        let e = calls.get(idx);
        if (!e) { e = { id: '', name: '', args: '' }; calls.set(idx, e); }
        if (tc.id) e.id = String(tc.id);
        const fn = tc.function || {};
        if (typeof fn.name === 'string' && fn.name) e.name = fn.name;   // gateway gửi cả tên một lần
        if (typeof fn.arguments === 'string' && fn.arguments) e.args += fn.arguments;
        if (req.onToolCallDelta) req.onToolCallDelta({ index: idx, id: e.id, name: e.name, args: e.args });
      }
    }
    if (choice.finish_reason) out.finishReason = String(choice.finish_reason);
  };

  armIdle();
  let reader = null;      // khai báo ngoài try để catch còn cắt được stream khi đổi model
  try {
    reader = res.body && res.body.getReader ? res.body.getReader() : null;
    if (!reader) throw new LlmError('câu trả lời không có body', { code: 'no_body' });
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (ctl.signal.aborted || req.signal?.aborted) throw new Error('stream bị ngắt');
      if (done) break;
      out.chunks++;
      buf += dec.decode(value, { stream: true });
      // SSE: các sự kiện cách nhau bởi dòng trống; mỗi dòng có thể có nhiều "data:".
      let sep;
      while ((sep = /\r?\n\r?\n/.exec(buf))) {
        const block = buf.slice(0, sep.index);
        buf = buf.slice(sep.index + sep[0].length);
        for (const raw of block.split('\n')) {
          const t = raw.trim();
          if (!t.startsWith('data:')) continue;      // bỏ ": keep-alive", "event:", "id:"
          handleData(t.slice(5));
        }
        if (ended) break;
      }
      // Máy chủ có thể giữ kết nối HTTP mở sau sự kiện kết thúc SSE.
      if (ended) {
        buf='';
        reader.cancel().catch(()=>{});
        break;
      }
    }
    if (buf.trim()) {
      for (const raw of buf.split('\n')) {
        const t = raw.trim();
        if (t.startsWith('data:')) handleData(t.slice(5));
      }
    }
  } catch (err) {
    // Đổi model: cắt hẳn kết nối để gateway dừng sinh chữ (không đợi hết stream).
    if (err instanceof LlmError && err.code === 'model_swap') {
      try { await reader.cancel(); } catch {}
      try { ctl.abort(new Error('model swap')); } catch {}
      throw err;
    }
    if (req.signal && req.signal.aborted) throw new LlmError('đã huỷ', { code: 'cancelled' });
    if (err instanceof LlmError) throw err;
    const broke = ctl.signal.aborted
      ? new LlmError(`API không gửi thêm nội dung trong ${IDLE_TIMEOUT_MS / 1000} giây. `+
          (out.text || out.reasoning || calls.size ? 'Phản hồi bị gián đoạn.' :
           out.chunks ? 'Đã kết nối nhưng chưa có nội dung từ model.' : 'Máy chủ chưa gửi nội dung phản hồi.'),
          { code: 'idle_timeout', retryable: true })
      : new LlmError(`stream đứt: ${String((err && err.message) || err)}`, { code: 'stream_broken', retryable: true });
    // Đã có chữ/suy nghĩ/tool nào chưa? Tầng trên dùng cờ này để biết có được
    // gửi lại request hay không (gửi lại sau khi đã nhận chữ sẽ làm lặp nội dung).
    broke.partialReceived = !!(out.text || out.reasoning || calls.size);
    throw broke;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
  }

  out.toolCalls = [...calls.values()].map(c => {
    let input = null, parseError = '';
    if (c.args.trim()) {
      try { input = JSON.parse(c.args); } catch (e) { parseError = String((e && e.message) || e); }
    } else {
      input = {};
    }
    return { id: c.id || '', name: c.name || '', arguments: c.args, input, parseError };
  }).filter(c => c.name);
  if (!out.usage) {
    // Gateway không trả usage: ước lượng để UI vẫn hiện số (đánh dấu estimated).
    out.usage = {
      promptTokens: 0, completionTokens: estimateTokens(out.text + out.reasoning),
      totalTokens: estimateTokens(out.text + out.reasoning), estimated: true
    };
  }
  return out;
}

function normalizeUsage(u) {
  const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    promptTokens: n(u.prompt_tokens ?? u.promptTokens),
    completionTokens: n(u.completion_tokens ?? u.completionTokens),
    totalTokens: n(u.total_tokens ?? u.totalTokens),
    estimated: false
  };
}

// Trả lời KHÔNG stream (JSON đầy đủ) → cùng cấu trúc với readStream().
function fromCompletion(json) {
  const choice = (json.choices && json.choices[0]) || {};
  const msg = choice.message || {};
  const toolCalls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).map(tc => {
    const fn = tc.function || {};
    const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {});
    let input = null, parseError = '';
    try { input = JSON.parse(args || '{}'); } catch (e) { parseError = String((e && e.message) || e); }
    return { id: String(tc.id || ''), name: String(fn.name || ''), arguments: args, input, parseError };
  }).filter(c => c.name);
  return {
    text: typeof msg.content === 'string' ? msg.content : '',
    reasoning: String(msg.reasoning_content || msg.reasoning || ''),
    toolCalls,
    usage: normalizeUsage(json.usage || {}),
    finishReason: String(choice.finish_reason || ''),
    model: String(json.model || ''),
    chunks: 0
  };
}

module.exports = {
  DEFAULT_BASE_URL, RETRY_DEFAULT, LlmError,
  createClient, resolveAuth, estimateTokens, isQueueBody, parseRetryAfter,
  readableHttpError, normalizeUsage, fromCompletion, normalizeModel
};
