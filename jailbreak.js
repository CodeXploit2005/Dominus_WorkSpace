// Bản đóng gói chứa tài nguyên mặc định trong asar và lưu tệp chỉnh sửa ở userData.
//
// Nội dung mặc định nhúng ở jailbreak-fallback.js, sinh từ chính file .txt bằng
// scripts/embed-jailbreak.js. Nhúng base64 để byte ghi ra bằng đúng byte nguồn —
// BOM, CRLF, dấu tiếng Việt — kèm sha256 để kiểm lại sau khi ghi.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app } = require('electron');
const cli = require('./cli');
const fallback = require('./jailbreak-fallback');

const DIR_NAME = 'jailbreak';
const DEFAULT_NAME = fallback.NAME;
const MAX_BYTES = 200 * 1024;

// Ghi prompt mặc định vào d, kiểm sha trước khi nhận. Ghi qua .tmp rồi rename để
// đĩa đầy giữa chừng không để lại file cụt tên đúng.
function writeDefault(d) {
  const file = path.join(d, `${DEFAULT_NAME}.txt`);
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, fallback.BYTES);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex');
    if (digest !== fallback.SHA256) {
      fs.rmSync(tmp, { force: true });
      cli.log(`jailbreak: bản nhúng hỏng, sha ${digest.slice(0, 12)} != ${fallback.SHA256.slice(0, 12)}`);
      return null;
    }
    fs.renameSync(tmp, file);
    cli.log('jailbreak: chép prompt mặc định', file, `${fallback.BYTES.length} bytes`);
    return file;
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    cli.log(`jailbreak: không chép được prompt mặc định: ${(err && err.message) || err}`);
    return null;
  }
}

// Thư mục còn ít nhất một file .txt thì không đụng vào — người dùng đã chọn.
// Rỗng thì dựng lại prompt mặc định: danh sách trống là trạng thái hỏng.
function ensureDefault(d) {
  let names;
  try { names = fs.readdirSync(d); } catch { return; }
  if (names.some((n) => /\.txt$/i.test(n))) return;
  writeDefault(d);
}

function candidates() {
  const out = [];
  try { out.push(path.join(path.dirname(app.getPath('exe')), DIR_NAME)); } catch {}
  out.push(path.join(__dirname, DIR_NAME));                 // chạy từ source
  try { out.push(path.join(app.getPath('userData'), DIR_NAME)); } catch {}
  return out;
}

function seedPackagedDirectory() {
  const target = path.join(app.getPath('userData'), DIR_NAME);
  const legacy = path.join(path.dirname(app.getPath('exe')), DIR_NAME);
  const bundled = path.join(__dirname, DIR_NAME);
  const marker = path.join(target, '.bundled-imported');
  if (!fs.existsSync(marker)) {
    fs.mkdirSync(target, { recursive: true });
    // Ưu tiên tùy chỉnh từ bản cũ và giữ nguyên mọi tệp đã có trong hồ sơ.
    for (const source of [legacy, bundled]) {
      if (!fs.existsSync(source)) continue;
      for (const relative of ['', 'styles']) {
        const from = path.join(source, relative);
        if (!fs.existsSync(from)) continue;
        const to = path.join(target, relative);
        fs.mkdirSync(to, { recursive: true });
        for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const destination = path.join(to, entry.name);
          if (!fs.existsSync(destination)) {
            fs.writeFileSync(destination, fs.readFileSync(path.join(from, entry.name)), { flag: 'wx' });
          }
        }
      }
    }
    fs.writeFileSync(marker, '');
  }
  ensureDefault(target);
  return target;
}

let cached = null;

// Thư mục đang dùng. Có sẵn ở đâu thì dùng đó (thư mục cài trước, rồi tới bản
// chạy từ source, cuối cùng là %APPDATA%); chưa có thì tạo ở nơi ghi được.
function dir() {
  if (cached) return cached;
  if (app.isPackaged) {
    try {
      cached = seedPackagedDirectory();
      return cached;
    } catch (err) {
      cli.log('Không thể nhập tài nguyên giao diện:', err.message);
      return null;
    }
  }
  const list = candidates();
  for (const d of list) {
    try {
      if (fs.statSync(d).isDirectory()) {
        cached = d;
        ensureDefault(d);
        return d;
      }
    } catch {}
  }
  for (const d of list) {
    try {
      fs.mkdirSync(d, { recursive: true });
      ensureDefault(d);
      cached = d;
      cli.log('jailbreak: tạo thư mục prompt mới', d);
      return d;
    } catch {}
  }
  cli.log('jailbreak: không tạo được thư mục prompt nào');
  return null;
}

const PROMPT_EXTENSION = /\.(txt|md|prompt)$/i;

function list() {
  const d = dir();
  if (!d) return [];
  let names;
  try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of names) {
    if (!e.isFile() || !PROMPT_EXTENSION.test(e.name)) continue;
    const file = path.join(d, e.name);
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    out.push({
      name: e.name.replace(PROMPT_EXTENSION, ''),
      file,
      size: st.size,
      mtime: st.mtimeMs
    });
  }
  const seen = new Set();
  return out.sort((a, b) => a.name.localeCompare(b.name, 'vi')
    || Number(/\.txt$/i.test(b.file)) - Number(/\.txt$/i.test(a.file))
    || a.file.localeCompare(b.file)).filter(item => {
      const key = item.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// Chỉ đọc tệp prompt trong đúng thư mục.
function read(file) {
  const d = dir();
  if (!d) return { ok: false, error: 'Chưa có thư mục prompt' };
  let real, root;
  try {
    root = fs.realpathSync(d);
    real = fs.realpathSync(String(file || ''));
  } catch { return { ok: false, error: 'Không tìm thấy file prompt' }; }
  if (real !== root && !real.startsWith(root + path.sep)) return { ok: false, error: 'File nằm ngoài thư mục prompt' };
  if (!PROMPT_EXTENSION.test(real)) return { ok: false, error: 'Chỉ nhận tệp .txt, .md hoặc .prompt' };
  let st;
  try { st = fs.statSync(real); } catch { return { ok: false, error: 'Không đọc được file prompt' }; }
  if (!st.isFile()) return { ok: false, error: 'Không phải file' };
  if (st.size > MAX_BYTES) return { ok: false, error: `File quá lớn (${Math.round(st.size / 1024)} KB, tối đa ${MAX_BYTES / 1024} KB)` };
  try {
    const text = fs.readFileSync(real, 'utf8').replace(/^\uFEFF/, '');
    if (!text.trim()) return { ok: false, error: 'File prompt rỗng' };
    return { ok: true, text, name: path.basename(real).replace(PROMPT_EXTENSION, '') };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

module.exports = { DIR_NAME, DEFAULT_NAME, MAX_BYTES, dir, list, read, writeDefault };
