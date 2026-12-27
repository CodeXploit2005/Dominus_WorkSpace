// agent/compact.js — nén ngữ cảnh y HỆT pi (`/compact` của free-pi-cli).
//
// Vì sao phải bám pi: pi KHÔNG cắt bừa — nó gọi model để viết lại phần cũ thành một bản
// tóm tắt 7 mục cố định, giữ nguyên phần đuôi hội thoại, và lần nén sau thì CẬP NHẬT bản
// tóm tắt cũ thay vì tóm lại từ đầu. Mọi chuỗi prompt dưới đây chép nguyên văn từ
// `@earendil-works/pi-coding-agent` (bundle CLI đang cài) để hành vi không lệch.
//
// Tham số pi (SETTINGS_DEFAULTS.compaction): reserveTokens 16384, keepRecentTokens 20000.
// Ngưỡng nén của app: 90% cửa sổ ngữ cảnh (người dùng chốt), đổi được qua `compactAt`.
const DEFAULTS = {
  compactAt: 0.9,          // nén khi ước lượng token ≥ 90% cửa sổ
  contextWindow: 128000,   // cửa sổ mặc định khi không biết loại model
  reserveTokens: 16384,    // pi: chừa chỗ cho câu trả lời + phần tóm tắt
  keepRecentTokens: 20000  // pi: giữ nguyên ~20k token gần nhất
};

const TOOL_RESULT_MAX_CHARS = 2000;

// ---- chuỗi nguyên văn của pi -------------------------------------------------
const SUMMARIZATION_SYSTEM_PROMPT = 'You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified. Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.';

const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_INSTRUCTIONS = `Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

${UPDATE_SUMMARIZATION_INSTRUCTIONS}`;

const COMPACTION_SUMMARY_PREFIX = 'The conversation history before this point was compacted into the following summary: <summary> ';
const COMPACTION_SUMMARY_SUFFIX = ' </summary>';

// ---- ước lượng token ---------------------------------------------------------
// pi dùng bộ đếm riêng; ở đây 4 ký tự ≈ 1 token là đủ cho quyết định nén (ngưỡng 90%).
function tokensOf(text) {
  const s = typeof text === 'string' ? text : '';
  return s ? Math.ceil(s.length / 4) : 0;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => (typeof p === 'string' ? p : (p && p.text) || '')).join('\n');
  return '';
}

function messageTokens(msg) {
  if (!msg) return 0;
  let n = tokensOf(contentText(msg.content));
  if (Array.isArray(msg.tool_calls)) n += tokensOf(JSON.stringify(msg.tool_calls));
  return n;
}

function tokensOfMessages(messages) {
  let n = 0;
  for (const m of Array.isArray(messages) ? messages : []) n += messageTokens(m);
  return n;
}

function truncateForSummary(text, maxChars = TOOL_RESULT_MAX_CHARS) {
  const s = String(text == null ? '' : text);
  if (s.length <= maxChars) return s;
  const truncatedChars = s.length - maxChars;
  return `${s.slice(0, maxChars)} [... ${truncatedChars} more characters truncated]`;
}

// ---- serialize giống pi: [User]: / [Assistant]: / [Assistant tool calls]: / [Tool result]:
function serializeConversation(messages) {
  const parts = [];
  for (const msg of messages) {
    if (!msg) continue;
    if (msg.role === 'user') {
      const text = contentText(msg.content);
      if (text) parts.push(`[User]: ${text}`);
    } else if (msg.role === 'assistant') {
      const calls = [];
      for (const tc of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
        const fn = tc.function || {};
        let args = {};
        try { args = JSON.parse(fn.arguments || '{}'); } catch { args = {}; }
        const argsStr = Object.entries(args).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
        calls.push(`${fn.name || tc.name || 'tool'}(${argsStr})`);
      }
      const text = contentText(msg.content);
      if (text) parts.push(`[Assistant]: ${text}`);
      if (calls.length) parts.push(`[Assistant tool calls]: ${calls.join('; ')}`);
    } else if (msg.role === 'tool') {
      const text = contentText(msg.content);
      if (text) parts.push(`[Tool result]: ${truncateForSummary(text)}`);
    }
  }
  return parts.join(' ');
}

// File đã đọc/đã sửa — pi mang theo sang bản tóm tắt để model biết mở lại file nào.
function extractFileOps(messages) {
  const read = new Set();
  const modified = new Set();
  for (const msg of messages) {
    if (!msg || msg.role !== 'assistant') continue;
    for (const tc of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
      const fn = tc.function || {};
      let args = {};
      try { args = JSON.parse(fn.arguments || '{}'); } catch { continue; }
      const p = typeof args.path === 'string' ? args.path : '';
      if (!p) continue;
      if (fn.name === 'read') read.add(p);
      if (fn.name === 'write' || fn.name === 'edit') modified.add(p);
    }
  }
  for (const p of modified) read.delete(p);
  return { read: [...read], modified: [...modified] };
}

// Bản tóm tắt trước đó (nếu message đầu là kết quả nén) — để nén TĂNG DẦN như pi.
function readPreviousSummary(messages) {
  const first = messages && messages[0];
  if (!first || first.role !== 'user') return '';
  const text = contentText(first.content);
  if (!text.startsWith(COMPACTION_SUMMARY_PREFIX)) return '';
  const end = text.lastIndexOf(COMPACTION_SUMMARY_SUFFIX);
  return end > 0 ? text.slice(COMPACTION_SUMMARY_PREFIX.length, end).trim() : '';
}

function isCompactionMessage(msg) {
  return !!msg && msg.role === 'user' && contentText(msg.content).startsWith(COMPACTION_SUMMARY_PREFIX);
}

// ---- chọn chỗ cắt ------------------------------------------------------------
// Chỉ cắt ở ranh giới LƯỢT (message user) để không bao giờ tách rời một cặp
// assistant.tool_calls ↔ tool result (tách ra là history không hợp lệ với API).
function selectCut(messages, { keepRecentTokens = DEFAULTS.keepRecentTokens, start = 0 } = {}) {
  const turnStarts = [];
  for (let i = start; i < messages.length; i++) {
    if (messages[i].role === 'user' && !isCompactionMessage(messages[i])) turnStarts.push(i);
  }
  // Đi từ cuối lên, gom đủ keepRecentTokens thì cắt ngay mốc lượt gần nhất.
  let acc = 0;
  for (let i = messages.length - 1; i >= start; i--) {
    acc += messageTokens(messages[i]);
    if (acc >= keepRecentTokens) {
      const cut = turnStarts.find(t => t >= i);
      const idx = cut == null ? (turnStarts.length ? turnStarts[turnStarts.length - 1] : messages.length) : cut;
      // Chỗ cắt rơi vào đầu dãy (lịch sử ngắn hơn keepRecentTokens) thì vẫn giữ lại
      // LƯỢT CUỐI để bản tóm tắt không thay thế toàn bộ hội thoại.
      if (idx > start) return { cutIndex: idx };
      return { cutIndex: turnStarts.length >= 2 ? turnStarts[turnStarts.length - 1] : 0 };
    }
  }
  // Ngắn hơn ngân sách: chỉ tóm tắt phần đầu, giữ lượt cuối cùng.
  if (turnStarts.length >= 2) return { cutIndex: turnStarts[turnStarts.length - 1] };
  return { cutIndex: 0 };       // không có chỗ cắt an toàn ⇒ không nén
}

// ---- prompt tóm tắt (y hệt pi) ----------------------------------------------
function buildSummaryPrompt({ messages, previousSummary = '', customInstructions = '', fileOps = null }) {
  let promptText = `<conversation> ${serializeConversation(messages)} </conversation> `;
  if (previousSummary) promptText += `<previous-summary> ${previousSummary} </previous-summary> `;
  if (fileOps) {
    const sections = [];
    if (fileOps.read.length) sections.push(`<read-files> ${fileOps.read.join(' ')} </read-files>`);
    if (fileOps.modified.length) sections.push(`<modified-files> ${fileOps.modified.join(' ')} </modified-files>`);
    if (sections.length) promptText += ` ${sections.join(' ')}`;
  }
  let base = previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT;
  if (customInstructions) base = `${base} Additional focus: ${customInstructions}`;
  return promptText + base;
}

// ---- gọi model viết bản tóm tắt ---------------------------------------------
async function summarize({ client, model, messages, previousSummary = '', customInstructions = '', reserveTokens = DEFAULTS.reserveTokens, reasoningEffort, maxTokens, signal }) {
  const promptText = buildSummaryPrompt({ messages, previousSummary, customInstructions, fileOps: extractFileOps(messages) });
  const cap = Number.isFinite(maxTokens) && maxTokens > 0
    ? maxTokens
    : Math.max(512, Math.floor(0.8 * reserveTokens));
  const res = await client.chat({
    model,
    messages: [
      { role: 'system', content: SUMMARIZATION_SYSTEM_PROMPT },
      { role: 'user', content: promptText }
    ],
    maxTokens: cap,
    reasoningEffort,
    signal,
    toolChoice: 'none'      // pi: ném lỗi nếu model định gọi tool khi tóm tắt
  });
  if (res.toolCalls && res.toolCalls.length) {
    throw new Error('bản tóm tắt lại gọi tool (không hợp lệ)');
  }
  const text = String(res.text || '').trim();
  if (!text) throw new Error('model trả về bản tóm tắt rỗng');
  return { text, usage: res.usage };
}

// ---- nhánh dự phòng: cắt bớt (không gọi model) ------------------------------
// Chỉ dùng khi gọi model tóm tắt thất bại — thà mất chi tiết còn hơn tràn cửa sổ.
function trimOldest(messages, { keepMessages = 8 } = {}) {
  const head = [];
  const rest = [];
  for (const m of messages) {
    if (m.role === 'system') head.push(m);
    else rest.push(m);
  }
  let tail = rest.slice(-keepMessages);
  // Không mở đầu bằng "tool" (nó cần assistant.tool_calls ngay trước).
  while (tail.length > 1 && tail[0].role === 'tool') tail = rest.slice(rest.length - tail.length - 1);
  const dropped = rest.length - tail.length;
  if (!dropped) return { messages: messages.slice(), dropped: 0 };
  const note = {
    role: 'user',
    content: `[ngữ cảnh đã nén: ${dropped} message cũ đã bỏ (không tóm tắt được vì model lỗi). ` +
      `Nếu cần chi tiết cũ, đọc lại file trong thư mục làm việc.]`
  };
  return { messages: [...head, note, ...tail], dropped };
}

function shouldCompact(messages, opts = {}) {
  const window = Number(opts.contextWindow) || DEFAULTS.contextWindow;
  const at = Number(opts.compactAt) || DEFAULTS.compactAt;
  const tokens = tokensOfMessages(messages);
  return { needed: tokens >= at * window, tokens, limit: Math.round(at * window) };
}

// ---- nén một lần -------------------------------------------------------------
//
// trả: { changed, messages, summary, usage, tokensBefore, tokensAfter, dropped,
//        previousSummary, fallback }
async function compact(messages, opts = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const check = shouldCompact(list, opts);
  if (!check.needed) {
    return { changed: false, messages: list.slice(), summary: '', usage: null, tokensBefore: check.tokens, tokensAfter: check.tokens, dropped: 0 };
  }

  const system = list.filter(m => m.role === 'system');
  const convo = list.filter(m => m.role !== 'system');
  const previousSummary = readPreviousSummary(convo);
  const body = previousSummary ? convo.slice(1) : convo;      // bỏ message tóm tắt cũ khỏi phần đưa vào model
  const { cutIndex } = selectCut(body, { keepRecentTokens: opts.keepRecentTokens || DEFAULTS.keepRecentTokens });

  if (!cutIndex || cutIndex <= 0) {
    // Không có chỗ cắt an toàn (vd toàn một lượt khổng lồ): cắt bớt kết quả tool cũ.
    const trimmed = trimOldest(list, { keepMessages: opts.keepMessages || 8 });
    return {
      changed: trimmed.dropped > 0, messages: trimmed.messages, summary: '', usage: null,
      tokensBefore: check.tokens, tokensAfter: tokensOfMessages(trimmed.messages),
      dropped: trimmed.dropped, previousSummary: '', fallback: true
    };
  }

  const toSummarize = body.slice(0, cutIndex);
  const kept = body.slice(cutIndex);
  let summary = '', usage = null, fallback = false;

  try {
    const out = await summarize({
      client: opts.client,
      model: opts.model,
      messages: toSummarize,
      previousSummary,
      customInstructions: opts.customInstructions || '',
      reserveTokens: opts.reserveTokens || DEFAULTS.reserveTokens,
      reasoningEffort: opts.reasoningEffort,
      maxTokens: opts.summaryMaxTokens,
      signal: opts.signal
    });
    summary = out.text;
    usage = out.usage;
  } catch (err) {
    // Nhánh dự phòng của pi (createCompactFallback): vẫn phải đi tiếp được.
    fallback = true;
    opts.onWarn && opts.onWarn(`nén bằng model thất bại: ${String((err && err.message) || err)}`);
    // Cắt từ ĐUÔI của toàn bộ history (không dùng `kept`) để hàm trimOldest tự tính số
    // message bị bỏ và chèn ghi chú "không tóm tắt được” cho model biết đã mất ngữ cảnh.
    const trimmed = trimOldest(list, { keepMessages: opts.keepMessages || 8 });
    return {
      changed: true, messages: trimmed.messages, summary: '', usage: null,
      tokensBefore: check.tokens, tokensAfter: tokensOfMessages(trimmed.messages),
      dropped: trimmed.dropped, previousSummary, fallback: true,
      error: String((err && err.message) || err)
    };
  }

  const summaryMsg = {
    role: 'user',
    content: COMPACTION_SUMMARY_PREFIX + summary + COMPACTION_SUMMARY_SUFFIX
  };
  const next = [...system, summaryMsg, ...kept];
  return {
    changed: true, messages: next, summary, usage,
    tokensBefore: check.tokens, tokensAfter: tokensOfMessages(next),
    dropped: toSummarize.length, previousSummary, fallback
  };
}

module.exports = {
  DEFAULTS, TOOL_RESULT_MAX_CHARS,
  SUMMARIZATION_SYSTEM_PROMPT, SUMMARIZATION_PROMPT, UPDATE_SUMMARIZATION_PROMPT, UPDATE_SUMMARIZATION_INSTRUCTIONS,
  COMPACTION_SUMMARY_PREFIX, COMPACTION_SUMMARY_SUFFIX,
  tokensOf, tokensOfMessages, messageTokens, truncateForSummary, serializeConversation,
  extractFileOps, readPreviousSummary, isCompactionMessage, selectCut, buildSummaryPrompt,
  summarize, trimOldest, shouldCompact, compact
};
