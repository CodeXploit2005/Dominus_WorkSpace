// agent/tools/fs.js — tool đọc/ghi/sửa/tìm file cho agent.
//
// Cùng TÊN và cùng THAM SỐ với tool của pi (read, write, edit, glob, grep, ls) để
// prompt hệ thống và prompt Multi-agent hiện có dùng lại được, không phải viết lại.
//
// An toàn:
//   * Ngoại lệ chỉ đọc SKILL.md đã liệt kê. Các đường dẫn khác bị kẹp trong root: đường dẫn ra
//     ngoài, symlink trỏ ra ngoài đều bị từ chối (resolveInRoot).
//   * Có trần kích thước đọc/ghi, số dòng, số kết quả tìm — không để một lệnh làm treo app.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MAX_READ_BYTES = 200 * 1024;      // 200 KB một lần đọc
const MAX_WRITE_BYTES = 2 * 1024 * 1024;
const MAX_OUT_LINES = 2000;
const MAX_OUT_CHARS = 50000;
const MAX_MATCHES = 100;

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out',
  '__pycache__', '.venv', 'venv', '.next', '.nuxt', '.cache', 'coverage', '.gradle', 'target'
]);

// Đường dẫn hiển thị trong output luôn là tương đối so với root (gọn, không lộ ổ đĩa).
function rel(root, p) {
  const r = path.relative(root, p) || '.';
  return r.split(path.sep).join('/');
}

function resolveInRoot(root, p) {
  const raw = String(p == null ? '' : p).trim();
  if (!raw) return { ok: false, error: 'thiếu "path"' };
  if (raw.includes('\0')) return { ok: false, error: 'đường dẫn chứa ký tự không hợp lệ' };
  const abs = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(root, raw);
  const base = path.resolve(root);
  const norm = path.normalize(abs);
  if (norm !== base && !norm.startsWith(base + path.sep)) {
    return { ok: false, error: `đường dẫn ra ngoài thư mục làm việc: ${raw}` };
  }
  // Chặn symlink trỏ ra ngoài (nếu file đã tồn tại).
  try {
    const real = fs.realpathSync(norm);
    const realBase = fs.realpathSync(base);
    if (real !== realBase && !real.startsWith(realBase + path.sep)) {
      return { ok: false, error: `đường dẫn qua symlink ra ngoài thư mục làm việc: ${raw}` };
    }
    return { ok: true, abs: norm, real };
  } catch {
    return { ok: true, abs: norm, real: norm };   // chưa tồn tại (write): dùng đường dẫn đã chuẩn hoá
  }
}

function clip(text, maxLines = MAX_OUT_LINES, maxChars = MAX_OUT_CHARS) {
  let s = String(text == null ? '' : text);
  let note = '';
  if (s.length > maxChars) {
    s = s.slice(0, maxChars);
    note += `\n… (cắt bớt: quá ${maxChars} ký tự)`;
  }
  const lines = s.split('\n');
  if (lines.length > maxLines) {
    s = lines.slice(0, maxLines).join('\n');
    note += `\n… (cắt bớt: quá ${maxLines} dòng)`;
  }
  return s + note;
}

function isBinary(buf) {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

// ---------------------------------------------------------------- read
async function read(input, ctx) {
  let r = resolveInRoot(ctx.root, input.path);
  // Chỉ đọc đúng tài liệu kỹ năng mà Dominus đã giới thiệu cho dự án.
  if (!r.ok && typeof input.path==='string' && path.isAbsolute(input.path) &&
      !input.path.includes('\0') && /^SKILL\.md$/i.test(path.basename(input.path))) {
    const skill = require('../prompt').listSkills(ctx.root).find(s =>
      path.isAbsolute(s.file) && path.relative(s.file,input.path)==='');
    if (skill) r={ok:true,abs:skill.file};
  }
  if (!r.ok) return r.error;
  let st;
  try { st = await fsp.stat(r.abs); } catch { return `không tìm thấy file: ${input.path}`; }
  if (st.isDirectory()) return `${input.path} là THƯ MỤC — dùng tool ls để liệt kê`;
  if (st.size > MAX_READ_BYTES) {
    return `file lớn (${st.size} byte > ${MAX_READ_BYTES}) — dùng offset/limit để đọc từng phần`;
  }
  const buf = await fsp.readFile(r.abs);
  if (isBinary(buf)) return `${input.path} có vẻ là file nhị phân (${buf.length} byte) — không đọc được dạng text`;
  const all = buf.toString('utf8').split('\n');
  const offset = Math.max(1, Number(input.offset) || 1);
  const limit = Math.min(MAX_OUT_LINES, Math.max(1, Number(input.limit) || MAX_OUT_LINES));
  const slice = all.slice(offset - 1, offset - 1 + limit);
  const numbered = slice.map((line, i) => `${offset + i}\t${line}`).join('\n');
  const total = all.length;
  const note = total > offset - 1 + slice.length
    ? `\n\n[còn ${total - (offset - 1 + slice.length)} dòng nữa — đọc tiếp với offset=${offset + slice.length}]`
    : '';
  return `# ${rel(ctx.root, r.abs)} (${total} dòng)\n${clip(numbered)}${note}`;
}

// ---------------------------------------------------------------- write
async function write(input, ctx) {
  const r = resolveInRoot(ctx.root, input.path);
  if (!r.ok) return r.error;
  const content = String(input.content == null ? '' : input.content);
  if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) return `nội dung quá lớn (> ${MAX_WRITE_BYTES} byte)`;
  await fsp.mkdir(path.dirname(r.abs), { recursive: true });
  const commit = ctx.changes?.prepare(r.abs,content);
  await fsp.writeFile(r.abs, content, {encoding:'utf8',flag:ctx.exclusiveCreate ? 'wx' : 'w'});
  commit?.();
  ctx.onFile?.(r.abs);
  const lines = content ? content.split('\n').length : 0;
  return `đã ghi ${rel(ctx.root, r.abs)} (${Buffer.byteLength(content, 'utf8')} byte, ${lines} dòng)`;
}

// ---------------------------------------------------------------- edit
// Sửa theo từng cặp oldText → newText, khớp CHÍNH XÁC và DUY NHẤT trong file.
// Không khớp ⇒ báo lỗi rõ (agent phải đọc lại file), trùng nhiều chỗ cũng báo lỗi.
async function edit(input, ctx) {
  const r = resolveInRoot(ctx.root, input.path);
  if (!r.ok) return r.error;
  const edits = Array.isArray(input.edits)
    ? input.edits
    : (input.oldText != null ? [{ oldText: input.oldText, newText: input.newText }] : []);
  if (!edits.length) return 'thiếu "edits" (mảng {oldText, newText})';
  let src;
  try { src = await fsp.readFile(r.abs, 'utf8'); } catch { return `không tìm thấy file: ${input.path}`; }
  const originalSource = src;
  const done = [];
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i] || {};
    const oldText = String(e.oldText == null ? '' : e.oldText);
    const newText = String(e.newText == null ? '' : e.newText);
    if (!oldText) return `edits[${i}].oldText rỗng — không sửa gì`;
    const first = src.indexOf(oldText);
    if (first < 0) return `edits[${i}]: KHÔNG tìm thấy đoạn cần sửa trong ${input.path} (đọc lại file rồi thử lại)`;
    const second = src.indexOf(oldText, first + oldText.length);
    if (second >= 0) return `edits[${i}]: đoạn cần sửa xuất hiện NHIỀU LẦN trong ${input.path} — cần thêm ngữ cảnh cho duy nhất`;
    src = src.slice(0, first) + newText + src.slice(first + oldText.length);
    done.push(i);
  }
  if (Buffer.byteLength(src, 'utf8') > MAX_WRITE_BYTES) return `kết quả quá lớn (> ${MAX_WRITE_BYTES} byte)`;
  if (src === originalSource) return 'tool edit lỗi: nội dung không thay đổi. Chọn đúng đoạn cần sửa.';
  const commit = ctx.changes?.prepare(r.abs,src);
  await fsp.writeFile(r.abs, src, 'utf8');
  commit?.();
  ctx.onFile?.(r.abs);
  return `đã sửa ${rel(ctx.root, r.abs)} (${done.length} chỗ)`;
}

// ---------------------------------------------------------------- ls
async function ls(input, ctx) {
  const r = resolveInRoot(ctx.root, input.path || '.');
  if (!r.ok) return r.error;
  let items;
  try { items = await fsp.readdir(r.abs, { withFileTypes: true }); } catch { return `không đọc được thư mục: ${input.path || '.'}`; }
  items.sort((a, b) => (Number(b.isDirectory()) - Number(a.isDirectory())) || a.name.localeCompare(b.name));
  const rows = items.slice(0, MAX_OUT_LINES).map(d => (d.isDirectory() ? `${d.name}/` : d.name));
  const more = items.length > rows.length ? `\n… (còn ${items.length - rows.length} mục)` : '';
  return `${rel(ctx.root, r.abs)} (${items.length} mục)\n${rows.join('\n')}${more}` || '(thư mục rỗng)';
}

// ---------------------------------------------------------------- glob
// Chuyển glob → RegExp: hỗ trợ **, *, ?, {a,b}, [abc].
function globToRe(pattern) {
  let out = '';
  let i = 0;
  const s = String(pattern).replace(/\\/g, '/');
  while (i < s.length) {
    const c = s[i];
    if (c === '*') {
      if (s[i + 1] === '*') {
        // "**/" hoặc "**"
        const slash = s[i + 2] === '/' ? 3 : 2;
        out += '(?:[^/]*(?:/|$))*';
        i += slash;
        continue;
      }
      out += '[^/]*';
      i++;
      continue;
    }
    if (c === '?') { out += '[^/]'; i++; continue; }
    if (c === '{') {
      const end = s.indexOf('}', i);
      if (end > i) {
        out += `(?:${s.slice(i + 1, end).split(',').map(x => x.replace(/[.+^$()|]/g, '\\$&')).join('|')})`;
        i = end + 1;
        continue;
      }
    }
    if (c === '[') {
      const end = s.indexOf(']', i);
      if (end > i) { out += s.slice(i, end + 1); i = end + 1; continue; }
    }
    out += c.replace(/[.+^$()|\\]/g, '\\$&');
    i++;
  }
  return new RegExp(`^${out}$`, 'i');
}

async function walk(root, dir, opts, hits, depth = 0) {
  if (hits.stop || depth > 24) return;
  let items;
  try { items = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const d of items) {
    if (hits.stop) return;
    if (opts.signal && opts.signal.aborted) { hits.stop = true; return; }
    if (d.name.startsWith('.') && opts.skipDot !== false) {
      if (SKIP_DIRS.has(d.name)) continue;
    }
    if (d.isDirectory()) {
      if (SKIP_DIRS.has(d.name)) continue;
      await walk(root, path.join(dir, d.name), opts, hits, depth + 1);
    } else if (d.isFile()) {
      // Phải `await`: grep cần ĐỌC file trong onFile, bỏ await thì hàm quét kết thúc
      // trước khi đọc xong và luôn báo "không khớp".
      await opts.onFile(path.join(dir, d.name));
    }
  }
}

async function glob(input, ctx) {
  const r = resolveInRoot(ctx.root, input.path || '.');
  if (!r.ok) return r.error;
  const re = globToRe(input.pattern || '*');
  const hits = { stop: false };
  const found = [];
  await walk(ctx.root, r.abs, {
    signal: ctx.signal,
    onFile: abs => {
      const relative = rel(ctx.root, abs);
      const slash = relative.replace(/\\/g, '/');
      if (re.test(path.posix.basename(slash)) || re.test(slash)) {
        found.push(relative);
        if (found.length >= MAX_MATCHES) hits.stop = true;
      }
    }
  }, hits);
  found.sort();
  if (!found.length) return `không có file khớp "${input.pattern}" trong ${rel(ctx.root, r.abs)}`;
  const more = found.length >= MAX_MATCHES ? `\n… (dừng ở ${MAX_MATCHES} kết quả)` : '';
  return `${found.length} file khớp "${input.pattern}":\n${found.join('\n')}${more}`;
}

// ---------------------------------------------------------------- grep
async function grep(input, ctx) {
  const pattern = String(input.pattern || '');
  if (!pattern) return 'thiếu "pattern"';
  const r = resolveInRoot(ctx.root, input.path || '.');
  if (!r.ok) return r.error;
  let re;
  try {
    const src = input.literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern;
    re = new RegExp(src, input.ignoreCase ? 'i' : '');
  } catch (e) {
    return `"pattern" không phải regex hợp lệ: ${String((e && e.message) || e)}`;
  }
  const only = input.glob ? globToRe(input.glob) : null;
  const ctxLines = Math.min(10, Math.max(0, Number(input.context) || 0));
  const limit = Math.min(MAX_MATCHES, Math.max(1, Number(input.limit) || MAX_MATCHES));
  const hits = { stop: false };
  const out = [];
  let matches = 0;
  const visit = async abs => {
    if (hits.stop) return;
    let st;
    try { st = await fsp.stat(abs); } catch { return; }
    if (st.size > MAX_READ_BYTES) return;
    let buf;
    try { buf = await fsp.readFile(abs); } catch { return; }
    if (isBinary(buf)) return;
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      matches++;
      const from = Math.max(0, i - ctxLines);
      const to = Math.min(lines.length - 1, i + ctxLines);
      const block = [];
      for (let k = from; k <= to; k++) block.push(`${k + 1}${k === i ? ':' : '-'}${lines[k]}`);
      out.push(`${rel(ctx.root, abs)}:${block.join('\n')}`);
      if (matches >= limit) { hits.stop = true; return; }
    }
  };
  // Đường dẫn là file ⇒ chỉ grep file đó; là thư mục ⇒ đi cả cây.
  const st = await fsp.stat(r.abs).catch(() => null);
  if (!st) return `không tìm thấy: ${input.path}`;
  if (st.isFile()) {
    await visit(r.abs);
  } else {
    await walk(ctx.root, r.abs, {
      signal: ctx.signal,
      onFile: async abs => {
        if (only) {
          const slash = rel(ctx.root, abs).replace(/\\/g, '/');
          if (!only.test(path.posix.basename(slash)) && !only.test(slash)) return;
        }
        await visit(abs);
      }
    }, hits);
  }
  if (!matches) return `không khớp "${pattern}"`;
  const more = matches >= limit ? `\n… (dừng ở ${limit} kết quả)` : '';
  return clip(`${matches} kết quả khớp "${pattern}":\n${out.join('\n')}`) + more;
}

module.exports = {
  name: 'fs',
  resolveInRoot, globToRe, rel, clip,
  tools: { read, write, edit, ls, glob, grep }
};
