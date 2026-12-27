// Đọc/ghi phần "phiên" của pi: file JSONL dưới
// ~/.free-pi/agent/sessions/<slug-của-folder>/<timestamp>_<sessionId>.jsonl
//
// Toàn bộ nội dung hội thoại nằm ở đây (pi ghi mỗi message một dòng), nên GUI
// đọc file này để vẽ chat cuộn vô hạn, và cũng đọc để biết model hiện tại
// (dòng model_change) thay vì đoán từ màn hình TUI.
const fs = require('node:fs');
const path = require('node:path');
const { agentHome, readHomes } = require('./agent/home');

// "E:\\AI" -> "--E--AI--" · "C:\\Users\\Admin\\Documents" -> "--C--Users-Admin-Documents--"
//
// pi thay TỪNG dấu phân cách (: \ /) bằng đúng MỘT '-', rồi bọc hai đầu bằng '--'.
// Bản cũ gộp cả cụm dấu phân cách thành '--' nên mỗi '\' thành '--': đường dẫn một
// cấp tình cờ đúng, đường dẫn lồng nhau (mặc định Documents của máy mới) thì ra
// "--C--Users--Admin--Documents--" trong khi pi ghi "--C--Users-Admin-Documents--"
// → không tìm thấy file session, khung chat đứng ở "Đang khởi động" mãi.
function slugFor(folder) {
  const p = String(folder || '').replace(/[\\/]+$/, '');
  return '--' + p.replace(/[:\\/]/g, '-') + '--';
}

// Slug của bản GUI cũ — chỉ dùng để ĐỌC lại phiên đã tạo trên máy từng chạy bản đó.
function legacySlugFor(folder) {
  return '--' + String(folder || '').replace(/[:\\/]+/g, '--').replace(/-+$/, '') + '--';
}

// Mọi thư mục có thể chứa phiên của folder này (slug đúng trước, slug cũ sau).
function slugDirsFor(folder) {
  const out = [slugFor(folder)];
  const old = legacySlugFor(folder);
  if (old !== out[0]) out.push(old);
  return out;
}

// Thư mục sessions GHI (home mới của app — xem agent/home.js).
function sessionsRoot() {
  return path.join(agentHome(), 'sessions');
}

// Các thư mục sessions để ĐỌC: home mới trước, rồi home cũ `~/.free-pi/agent/sessions`
// (nơi pi/CLI đã ghi). Nhờ vậy "Phiên gần đây" vẫn thấy phiên cũ sau khi đổi home.
function sessionsRoots() {
  const out = [sessionsRoot()];
  for (const home of readHomes()) {
    const dir = path.join(home, 'sessions');
    if (!out.some(d => path.resolve(d).toLowerCase() === path.resolve(dir).toLowerCase())) out.push(dir);
  }
  return out;
}

function findSessionFiles(dir, depth = 0) {
  if (depth > 3) return [];
  let out = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(findSessionFiles(p, depth + 1));
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// Các file đang có trước khi spawn PTY: file mới xuất hiện sau đó là của tab này.
function snapshotSessions() {
  return new Set(findSessionFiles(sessionsRoot()));
}

// sessionId nằm ở cuối tên file: <timestamp>_<id>.jsonl
function sessionIdOf(file) {
  const m = /_([0-9a-fA-F-]{8,})\.jsonl$/.exec(file);
  return m ? m[1] : path.basename(file, '.jsonl');
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b && b.type === 'text').map(b => b.text).join('');
}

// Một dòng JSONL -> một mục hiển thị được trong khung chat (hoặc null).
// `system` bị bỏ vì đó là prompt hệ thống khổng lồ của pi.
function parseEntry(line) {
  let e;
  try { e = JSON.parse(line); } catch { return null; }
  if (!e || e.type === undefined) return null;

  if (e.type === 'model_change') {
    return { role: 'model', provider: e.provider, modelId: e.modelId };
  }
  // Mức suy nghĩ mỗi lần đổi: dùng để hiện lại đúng mức khi resume tab, không vẽ
  // thành tin nhắn (readSession giữ ở meta).
  if (e.type === 'thinking_level_change') {
    return { role: 'thinkingLevel', level: e.thinkingLevel };
  }
  if (e.type !== 'message') return null;

  const m = e.message;
  if (!m || typeof m !== 'object') return null;
  if (m.role === 'system') return null;
  if (m.role === 'user') {
    const text = textOf(m.content);
    return text.trim() ? { role: 'user', text } : null;
  }
  if (m.role === 'assistant') {
    const parts = [];
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b.type === 'text' && b.text) parts.push({ kind: 'text', text: b.text });
      else if (b.type === 'thinking' && b.text) parts.push({ kind: 'thinking', text: b.text });
      else if (b.type === 'toolCall') parts.push({ kind: 'tool', name: b.name, args: b.arguments, id: b.id || '' });
    }
    // `stopReason` là dấu hiệu DUY NHẤT do pi ghi để biết lượt đã xong hay chưa
    // (kiểm trên session thật: 231× toolUse, 3× stop, 10× error). Message lỗi của
    // nhà cung cấp có content RỖNG nhưng mang stopReason=error + errorMessage — bản
    // cũ trả null nên GUI không bao giờ thấy lỗi. Vì vậy phải giữ cả hai field.
    const stopReason = typeof m.stopReason === 'string' ? m.stopReason : '';
    const errorMessage = typeof m.errorMessage === 'string' ? m.errorMessage : '';
    if (!parts.length && !stopReason && !errorMessage) return null;
    // `responseModel` = engine THỰC đã trả lời (pi ghi khi khác model khai báo).
    // Giữ lại để model-guard phát hiện gateway tự đổi model (xem model-guard.js).
    const responseModel = typeof m.responseModel === 'string' ? m.responseModel : '';
    return { role: 'assistant', parts, stopReason, errorMessage, responseModel, model: typeof m.model === 'string' ? m.model : '' };
  }
  if (m.role === 'toolResult') {
    // `id` = tool_call_id mà session-store ghi (xem linesForMessage) — cần để phiên
    // resume nối đúng assistant.tool_calls ↔ kết quả.
    return { role: 'toolResult', name: m.toolName, id: m.tool_call_id || '', text: textOf(m.content) };
  }
  return null;
}

// Đọc toàn bộ một file session (dùng khi resume/khôi phục tab).
function readSession(file, limitBytes = 12 * 1024 * 1024) {
  let raw;
  try {
    const st = fs.statSync(file);
    const start = st.size > limitBytes ? st.size - limitBytes : 0;
    const fd = fs.openSync(file, 'r');
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    fs.closeSync(fd);
    raw = buf.toString('utf8');
    if (start > 0) raw = raw.slice(raw.indexOf('\n') + 1); // bỏ dòng bị cắt
  } catch { return { messages: [], meta: {} }; }

  const messages = [];
  let meta = {};
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    if (!meta.id) {
      try {
        const head = JSON.parse(line);
        if (head && head.type === 'session') meta = { id: head.id, cwd: head.cwd, createdAt: head.timestamp };
      } catch {}
    }
    const msg = parseEntry(line);
    if (!msg) continue;
    if (msg.role === 'model') { meta.provider = msg.provider; meta.modelId = msg.modelId; continue; }
    if (msg.role === 'thinkingLevel') { meta.thinkingLevel = msg.level; continue; }
    messages.push(msg);
  }
  if (!meta.id) meta.id = sessionIdOf(file);
  return { messages, meta };
}

// Tên hiển thị cho tab: tin nhắn đầu tiên của người dùng, gọn 1 dòng.
function titleFromMessages(messages) {
  for (const m of messages) {
    if (m.role !== 'user') continue;
    const one = String(m.text || '').replace(/\s+/g, ' ').trim();
    if (!one) continue;
    return one.length > 42 ? one.slice(0, 41) + '…' : one;
  }
  return '';
}

// Đọc nhanh dòng đầu {"type":"session","cwd":"..."} để biết chính xác thư mục gốc của mọi phiên chat đã lưu.
function readSessionHead(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, 4096, 0);
    if (!n) return {};
    const firstLine = buf.toString('utf8', 0, n).split('\n')[0];
    const parsed = JSON.parse(firstLine);
    if (parsed && parsed.type === 'session') {
      return { id: parsed.id || '', mode: parsed.mode === 'ask' ? 'ask' : 'workspace', cwd: parsed.cwd || '', createdAt: parsed.timestamp || '' };
    }
    return {};
  } catch {
    return {};
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

// Danh sách lịch sử trò chuyện đã lưu (hỗ trợ cả "Tất cả dự án" lẫn lọc riêng "Thư mục này", tự lọc bỏ phiên rỗng chưa nhắn).
function recentSessions(folder, limit = 60, opts = {}) {
  const allFolders = !!(opts && opts.allFolders);
  const files = [];
  for (const root of sessionsRoots()) {
    if (allFolders || !folder) {
      files.push(...findSessionFiles(root));
    } else {
      for (const slug of slugDirsFor(folder)) files.push(...findSessionFiles(path.join(root, slug)));
    }
  }
  const seenIds = new Set();
  const candidates = [];
  for (const f of files) {
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    const id = sessionIdOf(f);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    candidates.push({ file: f, id, mtime: st.mtimeMs, size: st.size });
  }
  candidates.sort((a, b) => b.mtime - a.mtime);

  const picked = [];
  for (const item of candidates) {
    if (picked.length >= limit) break;
    const userTitle = firstUserTitle(item.file);
    // Bỏ qua các file phiên rỗng tự sinh khi mở tab mới mà người dùng chưa gửi bất kỳ tin nhắn nào
    if (!userTitle) continue;
    const head = readSessionHead(item.file);
    item.title = userTitle;
    item.mode = head.mode;
    item.folder = head.cwd || folder || '';
    picked.push(item);
  }
  return picked;
}

// Xoá vĩnh viễn một đoạn chat đã lưu theo sessionId.
function deleteSession(id, folder) {
  if (!id) return false;
  let removed = false;
  for (const root of sessionsRoots()) {
    const dirs = folder
      ? [...slugDirsFor(folder).map(s => path.join(root, s)), root]
      : [root];
    for (const d of dirs) {
      for (const f of findSessionFiles(d)) {
        if (sessionIdOf(f) === id) {
          try { fs.unlinkSync(f); removed = true; } catch {}
        }
      }
    }
  }
  return removed;
}

// Tiêu đề từ tin đầu tiên của NGƯỜI DÙNG, đọc dần từng khúc (dòng JSONL có thể dài
// vài chục KB vì prompt hệ thống). Trả '' nếu chưa có tin nào của người dùng.
function firstUserTitle(file, { maxBytes = 512 * 1024, chunk = 64 * 1024, maxLen = 58 } = {}) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return ''; }
  // Phiên do app tự tạo (tab API / Multi-agent) có thể CHƯA có tin người dùng (lượt
  // lỗi, hoặc phiên của agent). Nhớ câu chữ ĐẦU TIÊN gặp được để không phải hiện
  // "Phiên <session id>" — tìm theo tiêu đề mã phiên rất khó.
  let fallback = '';
  const keepFallback = m => {
    if (fallback || !m || m.role === 'model' || m.role === 'thinkingLevel') return;
    const one = String(m.text || '').replace(/\s+/g, ' ').trim();
    if (one) fallback = one.length > maxLen ? one.slice(0, maxLen - 1) + '…' : one;
  };
  try {
    let rest = '';
    let read = 0;
    let pos = 0;
    while (read < maxBytes) {
      const buf = Buffer.alloc(chunk);
      let n = 0;
      try { n = fs.readSync(fd, buf, 0, chunk, pos); } catch { break; }
      if (!n) break;
      pos += n;
      read += n;
      rest += buf.toString('utf8', 0, n);
      let nl;
      while ((nl = rest.indexOf('\n')) >= 0) {
        const line = rest.slice(0, nl);
        rest = rest.slice(nl + 1);
        if (!line.trim() || line.includes('"system"')) continue;   // bỏ dòng system/khổng lồ
        const m = parseEntry(line);
        if (!m) continue;
        keepFallback(m);
        if (m.role !== 'user') continue;
        const cleaned = String(m.text || '')
          .replace(/<THINKING_RULE>[\s\S]*?<\/THINKING_RULE>/gi, '')
          .replace(/<REMINDER>[\s\S]*?<\/REMINDER>/gi, '')
          .replace(/^<(?:THINKING_RULE|REMINDER)>[^\n]*\n?/i, '');
        const one = cleaned.replace(/\s+/g, ' ').trim();
        if (!one || /^REMEMBER ALL THATS BELOW/i.test(one)) continue;
        return one.length > maxLen ? one.slice(0, maxLen - 1) + '…' : one;
      }
    }
    return fallback;
  } catch {
    return fallback;
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
}

// Tìm file của một session id cụ thể trong folder (dùng khi resume).
function fileForSession(folder, id) {
  if (!id) return null;
  for (const root of sessionsRoots()) {
    for (const slug of slugDirsFor(folder)) {
      for (const f of findSessionFiles(path.join(root, slug))) {
        if (sessionIdOf(f) === id) return f;
      }
    }
  }
  return null;
}

module.exports = {
  slugFor, legacySlugFor, slugDirsFor, sessionsRoot, findSessionFiles, snapshotSessions, sessionIdOf,
  parseEntry, readSession, readSessionHead, titleFromMessages, recentSessions, deleteSession, firstUserTitle, fileForSession, textOf, sessionsRoots
};
