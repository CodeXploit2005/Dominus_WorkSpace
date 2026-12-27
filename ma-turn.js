// Quyết định "lượt của agent đã xong chưa" và "đã đến lúc kill chưa" — logic THUẦN
// (không I/O, không electron) để test offline được.
//
// VÌ SAO KHÔNG DÙNG quietMs LÀM CƠ CHẾ CHÍNH (lỗi thật đã gặp ở run thật):
//   Agent thật trả một lượt gồm nhiều message: text ngắn ("Tôi sẽ tạo file pptx…")
//   → tool call → toolResult → … → text cuối. Bản cũ cắt lượt khi chỉ cần "có text
//   mới + im 2,5s", nên đoạn text GIỮA lượt bị coi là câu trả lời cuối; orchestrator
//   gửi prompt "báo cáo bị từ chối" vào đúng lúc agent đang chạy tool ⇒ phá lượt,
//   agent không bao giờ trả báo cáo, hết 300s thì bị kill.
//
// DẤU HIỆU THẬT (đọc từ session JSONL của pi, packages/ai/src/types.ts + đo thực tế
// trên ~/.free-pi/agent/sessions: 231× toolUse, 3× stop, 10× error):
//   message.role = "assistant" có `stopReason`:
//     "toolUse" → model vừa yêu cầu gọi tool, LƯỢT CHƯA XONG (phải chờ toolResult).
//     "stop"    → câu trả lời cuối của lượt.
//     "error"   → lượt hỏng (content rỗng) + `errorMessage` (ví dụ "The stream was
//                 interrupted by a temporary…" — đây cũng là nguồn để nhận biết 503).
//     (không có field) → provider cũ/không rõ: dùng fallback text-cuối + không-tool.
//   message.role = "toolResult" → tool vừa xong, model sẽ trả lời tiếp ⇒ chưa xong.
//
// session-log.js đã giữ `stopReason`/`errorMessage` (trước đây bị bỏ, nên message lỗi
// rỗng content còn bị trả về null → GUI không thấy lỗi).

const PROGRESS_EVERY_MS = 15000;      // nhịp báo "vẫn đang chạy" (gia hạn) cho UI
const RESCUE_WAIT_MS = 30000;         // sau khi gọi cứu, chờ thêm chừng này rồi mới kill

// ---------------------------------------------------------------- đọc màn hình TUI
//
// KHÔNG BAO GIỜ kết luận "hỏng" chỉ vì một dòng chữ trên màn hình. Pi in
// "Error: connection to the model provider was interrupted" rồi TỰ THỬ LẠI ngay sau đó;
// khung trạng thái vẫn còn "── ⠼ Working · 12s ──". Bản cũ quét từ dưới lên và lấy dòng
// khớp ĐẦU TIÊN, nên dòng Error thắng → tab/agent đỏ, task bị đánh failed oan.
// Luật nay: Working/Thinking/spinner THẮNG Error. Error chỉ được tính khi đã hết working.
const SPINNER_CH = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒]/;
const WORK_WORD = /\b(Working|Thinking|Retrying|Compacting|Summarizing)\b/i;
const ERR_WORD = /\b(Error|Failed|Aborted)\b/;
// Lỗi tạm thời (mạng/nhà cung cấp): pi tự thử lại — chưa phải "hỏng lượt".
const NET_ERROR = /(connection|connect|ECONN|ENOTFOUND|ETIMEDOUT|EPIPE|socket hang up|fetch failed|network|socket|timeout|timed out|overloaded|temporarily|rate limit|too many requests|\b(429|500|502|503|504)\b)/i;
const SIGNIN_HINT = /\b(sign in|login|allow|continue|trust)\b/i;

// Nhận snapshot (mảng dòng, hoặc {lines:[...]}, hoặc mảng chuỗi) → mảng text.
function screenTexts(snapshot) {
  if (!snapshot) return [];
  const list = Array.isArray(snapshot) ? snapshot : (Array.isArray(snapshot.lines) ? snapshot.lines : []);
  return list.map(l => (typeof l === 'string' ? l : String((l && l.text) || '')));
}

// Trạng thái theo MÀN HÌNH (32 dòng cuối):
//   { state:'working'|'retrying'|'error'|'ready', retrying, label, workLine, errorLine }
// 'retrying' = pi đang chạy VÀ có dòng lỗi tạm thời trên màn hình → vẫn tính là đang chạy
// (UI hiện "đang thử lại", KHÔNG tô đỏ, không đánh task failed).
function screenState(snapshot) {
  const lines = screenTexts(snapshot);
  const from = Math.max(0, lines.length - 32);
  let workLine = '', errorLine = '', spinner = false, dialog = '';
  for (let i = from; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    if (FULL_RULE_OR_BANNER(t)) continue;
    if (SPINNER_CH.test(t)) spinner = true;
    if (WORK_WORD.test(t)) { workLine = t; continue; }
    if (ERR_WORD.test(t)) { errorLine = t; continue; }
    if (/[?]$/.test(t) && SIGNIN_HINT.test(t)) dialog = t;
  }
  const working = !!workLine || spinner;
  if (working) {
    const retrying = !!errorLine && NET_ERROR.test(errorLine);
    return { state: retrying ? 'retrying' : 'working', retrying, label: retrying ? 'Đang thử lại' : 'Working', workLine, errorLine };
  }
  if (errorLine) return { state: 'error', retrying: false, label: 'Lỗi', workLine: '', errorLine };
  if (dialog) return { state: 'working', retrying: false, label: 'Cần trả lời', workLine: '', errorLine: '' };
  return { state: 'ready', retrying: false, label: 'Sẵn sàng', workLine: '', errorLine: '' };
}

// Dòng trang trí (khung, banner tài khoản, credits…) không mang trạng thái.
function FULL_RULE_OR_BANNER(t) {
  return /[┌╭]\s*AD\b/.test(t) || /^[─━═]{6,}/.test(t) || /credits left|resets/i.test(t)
    || /Try "|^Tip:|\/help for commands/i.test(t) || /^\/\s/.test(t);
}

// Tổng hợp "đã có gì mới" kể từ mốc `fromIndex` — dùng cho phát hiện tiến triển.
function progressSince(messages, fromIndex) {
  const out = { count: 0, texts: 0, tools: 0, results: 0, last: null, lastIndex: -1 };
  const list = Array.isArray(messages) ? messages : [];
  for (let i = Math.max(0, fromIndex); i < list.length; i++) {
    const m = list[i];
    if (!m) continue;
    out.count++;
    out.last = m;
    out.lastIndex = i;
    if (m.role === 'toolResult') { out.results++; continue; }
    if (m.role !== 'assistant' || !Array.isArray(m.parts)) continue;
    for (const p of m.parts) {
      if (p.kind === 'text' && p.text && p.text.trim()) out.texts++;
      if (p.kind === 'tool') out.tools++;
    }
  }
  return out;
}

// Text "đáng giá" gần nhất: ưu tiên câu trả lời cuối (stop), rồi tới text của message
// đang gọi tool (dùng làm `partial` khi phải kill hoặc khi bàn giao cho Leader phụ).
function latestText(messages, fromIndex) {
  const list = Array.isArray(messages) ? messages : [];
  let stopText = '';
  let anyText = '';
  for (let i = Math.max(0, fromIndex); i < list.length; i++) {
    const m = list[i];
    if (!m || m.role !== 'assistant' || !Array.isArray(m.parts)) continue;
    const t = m.parts.filter(p => p.kind === 'text' && p.text).map(p => p.text).join('\n').trim();
    if (!t) continue;
    anyText = t;
    if (m.stopReason === 'stop') stopText = t;
  }
  return { final: stopText, latest: anyText };
}

// Message cuối của lượt có đang chờ tool không (toolCall mà chưa có toolResult)?
function lastAssistantHasToolCall(message) {
  if (!message || message.role !== 'assistant' || !Array.isArray(message.parts)) return false;
  return message.parts.some(p => p.kind === 'tool');
}

function hasText(message) {
  return !!(message && message.role === 'assistant' && Array.isArray(message.parts)
    && message.parts.some(p => p.kind === 'text' && p.text && p.text.trim()));
}

// Quyết định trạng thái lượt. Trả:
//   { state:'working'|'done'|'error'|'idle_timeout'|'max_task', retrying, text, partial,
//     errorMessage, idleMs, elapsedMs }
// `snapshot` (tuỳ chọn): màn hình TUI hiện tại. Khi session ghi stopReason=error nhưng
// màn hình VẪN còn "Working" thì đó là lần thử lại của pi ⇒ trả state 'working' +
// retrying=true, KHÔNG trả 'error' (nhờ vậy task không bị đánh failed chỉ vì 1 lần lỗi mạng).
function turnState({
  messages, fromIndex = 0, now = Date.now(), startedAt,
  lastChangeAt, quietMs = 4000, idleTimeoutMs = 120000, maxTaskMs = 1800000,
  rescueWaitMs = RESCUE_WAIT_MS, rescued = false, snapshot = null
}) {
  const prog = progressSince(messages, fromIndex);
  const { final, latest } = latestText(messages, fromIndex);
  const last = prog.last;
  const elapsedMs = startedAt ? Math.max(0, now - startedAt) : 0;
  const idleMs = lastChangeAt ? Math.max(0, now - lastChangeAt) : 0;
  const base = { text: '', partial: latest, errorMessage: '', idleMs, elapsedMs, progress: prog, retrying: false };

  if (last && last.role === 'assistant') {
    // 1) Lượt hỏng: pi ghi stopReason=error + errorMessage — NHƯNG chỉ khi màn hình đã
    //    hết "Working". Còn Working ⇒ pi đang tự thử lại (mạng/503): giữ trạng thái chạy.
    if (last.stopReason === 'error') {
      const scr = screenState(snapshot);
      if (scr.state === 'working' || scr.state === 'retrying') {
        return { ...base, state: 'working', retrying: true, text: '', stateLabel: scr.label };
      }
      return { ...base, state: 'error', errorMessage: last.errorMessage || 'model báo lỗi (stopReason=error)' };
    }
    // 2) Lượt xong thật: stopReason=stop + đã im đủ lâu (chốt an toàn).
    if (last.stopReason === 'stop' && idleMs >= quietMs) {
      return { ...base, state: 'done', text: final || latest };
    }
    // 3) Fallback cho provider/phiên bản không có stopReason.
    if (!last.stopReason && hasText(last) && !lastAssistantHasToolCall(last) && idleMs >= quietMs) {
      return { ...base, state: 'done', text: final || latest };
    }
    // 4) Còn lại: đang làm (toolUse, hoặc stop nhưng chưa đủ quiet).
  }

  // 5) Trần cứng cho một task.
  if (maxTaskMs > 0 && elapsedMs >= maxTaskMs) return { ...base, state: 'max_task' };
  // 6) Không tiến triển quá lâu (cộng thêm thời gian ân hạn nếu đã gọi cứu).
  const idleLimit = idleTimeoutMs + (rescued ? rescueWaitMs : 0);
  if (idleLimit > 0 && idleMs >= idleLimit) return { ...base, state: 'idle_timeout' };
  return { ...base, state: 'working' };
}

// Có nên gọi "cứu" chưa (gửi tin nhắc trả báo cáo ngay, một lần)?
function shouldRescue({ idleMs, idleTimeoutMs, rescued }) {
  if (rescued) return false;
  if (!(idleTimeoutMs > 0)) return false;
  return idleMs >= Math.floor(idleTimeoutMs * 0.6);
}

module.exports = {
  PROGRESS_EVERY_MS, RESCUE_WAIT_MS,
  progressSince, latestText, lastAssistantHasToolCall, hasText, turnState, shouldRescue,
  screenTexts, screenState
};
