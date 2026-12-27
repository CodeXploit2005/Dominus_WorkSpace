// agent/tools/web.js — tool `fetch`: lấy nội dung một URL (chỉ đọc).
//
// Vì sao cần: 8 tool cũ chỉ chạm được đĩa và shell. Khi dùng provider ngoài (không có
// công cụ tìm kiếm của gateway), agent vẫn cần đọc tài liệu/JSON/HTML trên mạng.
//
// Nguyên tắc:
//   * Chỉ http/https; chặn file:, javascript:, … (không để model đọc file qua URL).
//   * Có trần thời gian và trần ký tự (mặc định 60k) để một trang quá lớn không làm
//     tràn ngữ cảnh.
//   * Trả chuỗi, kể cả lỗi — model đọc được và tự sửa (đúng quy ước của registry).
const MAX_BYTES = 2 * 1024 * 1024;      // trần tải về, trước khi cắt theo maxChars
const DEFAULT_CHARS = 60000;
const TIMEOUT_MS = 20000;

function clampUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { error: 'thiếu url' };
  let u;
  try { u = new URL(s); } catch { return { error: `url không hợp lệ: ${s}` }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { error: `chỉ hỗ trợ http/https (nhận ${u.protocol})` };
  }
  return { url: u };
}

// HTML → text thô: bỏ script/style, đổi thẻ khối thành xuống dòng, gộp khoảng trắng.
// Không cố parse HTML hoàn chỉnh — chỉ cần nội dung đọc được cho model.
function htmlToText(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function fetchTool(input = {}, ctx = {}) {
  const { url, error } = clampUrl(input.url);
  if (error) return `fetch: ${error}`;
  const maxChars = Math.max(500, Number(input.maxChars) || DEFAULT_CHARS);
  const asText = input.raw !== true;

  let res;
  try {
    res = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; FreePi-GUI agent)',
        accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.8'
      },
      signal: ctx.signal || AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (err) {
    return `fetch: không kết nối được ${url.toString()} — ${String((err && err.message) || err)}`;
  }

  const ctype = String(res.headers.get('content-type') || '');
  let body = '';
  try {
    const buf = Buffer.from(await res.arrayBuffer());
    body = buf.subarray(0, MAX_BYTES).toString('utf8');
  } catch (err) {
    return `fetch: đọc body lỗi — ${String((err && err.message) || err)}`;
  }

  if (!res.ok) {
    return `fetch: HTTP ${res.status} cho ${url.toString()}\n\n${body.slice(0, 1200)}`;
  }

  const isHtml = /text\/html|application\/xhtml/i.test(ctype) || /^\s*<(!doctype|html)/i.test(body);
  let text = asText && isHtml ? htmlToText(body) : body;
  const truncated = text.length > maxChars;
  if (truncated) text = text.slice(0, maxChars);

  const head = [
    `${url.toString()} → HTTP ${res.status}${ctype ? ` · ${ctype.split(';')[0]}` : ''}`,
    `${body.length} ký tự${isHtml && asText ? ' (đã chuyển HTML → text)' : ''}${truncated ? ` · CẮT còn ${maxChars}` : ''}`
  ].join('\n');
  return `${head}\n\n${text}`;
}

module.exports = { tools: { fetch: fetchTool }, htmlToText, clampUrl };
