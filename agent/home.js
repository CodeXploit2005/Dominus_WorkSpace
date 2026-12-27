// agent/home.js — "nhà" của agent: nơi chứa models.json, AGENTS.md, sessions, credentials.
//
// Trước đây mọi thứ nằm ở `~/.free-pi/agent` — thư mục của free-pi-cli. Máy mới chỉ dùng
// app (không cài CLI) không nên bị sinh ra thư mục tên `free-pi`, nên từ 2.7.7:
//
//   GHI  → %APPDATA%\Dominus\agent, hoặc hồ sơ cũ còn trên máy.
//   ĐỌC  → home mới trước, rồi `~/.free-pi/agent` (để phiên cũ + models.json cũ vẫn dùng được)
//
// Vẫn nhận PI_CODING_AGENT_DIR (biến của pi) làm ưu tiên cao nhất — người dùng đang trỏ
// agent dir cho cả pi lẫn app sẽ không bị đổi hành vi.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OLD_DIR_NAME = ['.free-pi', 'agent'];

function profileDirectory(base) {
  const current = path.join(base, 'Dominus');
  const legacy = path.join(base, 'free-pi-gui');
  return fs.existsSync(current) || !fs.existsSync(legacy) ? current : legacy;
}

// Thư mục GHI (và là home ưu tiên khi đọc).
function agentHome() {
  if (process.env.FP_AGENT_DIR) return process.env.FP_AGENT_DIR;
  if (process.env.PI_CODING_AGENT_DIR) return process.env.PI_CODING_AGENT_DIR;
  // app.getPath('userData') cần electron — module này dùng chung với test Node nên tự dựng.
  const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(profileDirectory(base), 'agent');
}

// Thư mục CŨ của pi/CLI (chỉ để đọc).
function legacyHome() {
  return path.join(os.homedir(), ...OLD_DIR_NAME);
}

// Danh sách home để ĐỌC, đã bỏ trùng và bỏ thư mục không tồn tại.
function readHomes() {
  const seen = new Set();
  const out = [];
  for (const d of [agentHome(), legacyHome()]) {
    if (!d) continue;
    const k = path.resolve(d).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    try { if (fs.existsSync(d)) out.push(d); } catch {}
  }
  return out;
}

// Tìm file trong các home (mới trước). Trả đường dẫn đầu tiên tồn tại, hoặc ''.
function findFile(name) {
  for (const dir of readHomes()) {
    const p = path.join(dir, name);
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return '';
}

// Đọc JSON trong các home; trả { file, data } của bản ĐẦU TIÊN đọc được.
function readJson(name) {
  for (const dir of readHomes()) {
    const file = path.join(dir, name);
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data && typeof data === 'object') return { file, data };
    } catch {}
  }
  return { file: path.join(agentHome(), name), data: null };
}

// Đọc text trong các home (AGENTS.md…).
function readText(name, maxChars = 0) {
  for (const dir of readHomes()) {
    const file = path.join(dir, name);
    try {
      const text = fs.readFileSync(file, 'utf8');
      return { file, text: maxChars > 0 ? text.slice(0, maxChars) : text };
    } catch {}
  }
  return null;
}

// Tạo home mới nếu chưa có, và chép những file cấu hình của người dùng từ home cũ
// (models.json = danh sách provider, AGENTS.md = rule, default-model.json = model chọn).
// KHÔNG chép credentials.json: bí mật của CLI, không thuộc app.
const COPY_ON_FIRST_RUN = ['models.json', 'AGENTS.md', 'default-model.json'];

function ensureHome() {
  const home = agentHome();
  try { fs.mkdirSync(home, { recursive: true }); } catch {}
  const legacy = legacyHome();
  if (path.resolve(home).toLowerCase() === path.resolve(legacy).toLowerCase()) return { home, copied: [] };
  const copied = [];
  for (const name of COPY_ON_FIRST_RUN) {
    const dst = path.join(home, name);
    const src = path.join(legacy, name);
    try {
      if (fs.existsSync(dst) || !fs.existsSync(src)) continue;
      fs.copyFileSync(src, dst);
      copied.push(name);
    } catch {}
  }
  return { home, copied };
}

module.exports = { profileDirectory, agentHome, legacyHome, readHomes, findFile, readJson, readText, ensureHome, COPY_ON_FIRST_RUN };
