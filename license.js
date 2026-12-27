// Quyền hạn của bản cài (☰ → Quyền hạn) + danh sách session đã Jailbreak.
//
// File trạng thái là JSON mã hoá AES-256-GCM, nằm ngay trong thư mục cài (cạnh
// Pi.exe) để đi theo bản cài thay vì lẫn giữa các bản; nơi nào ghi không được
// (Program Files, ổ chỉ đọc) thì tự lùi về %APPDATA%\free-pi-gui.
//
// Khoá mã hoá suy ra từ hằng số của app + tên máy + tên user: mở file bằng
// Notepad chỉ thấy base64, chép sang máy khác thì không giải mã được, sửa tay
// một byte thì thẻ GCM sai và cả file bị coi như rỗng (mất quyền). Đây là hàng
// rào cho người dùng bình thường — khoá nằm ngay trong app, không phải bảo vệ
// chống dịch ngược.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { app } = require('electron');
const cli = require('./cli');

const FILE_NAME = 'dominus-community-state.dat';
const MAGIC = 'FPL1';
const SALT = 'fp-gui/license/salt/v1';
const PEPPER = process.env.DOMINUS_STATE_CONTEXT || 'dominus-community-v1';
const LAUNCHES = 3;



// ---------------------------------------------------------------- khoá & niêm phong

function machineKey() {
  let user = '';
  try { user = os.userInfo().username; } catch {}
  const seed = [PEPPER, os.hostname(), user, process.platform].join('|');
  return crypto.scryptSync(seed, SALT, 32);
}

function seal(value) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', machineKey(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return [MAGIC, iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}

function unseal(text) {
  const parts = String(text || '').trim().split('.');
  if (parts.length !== 4 || parts[0] !== MAGIC) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', machineKey(), Buffer.from(parts[1], 'base64'));
    d.setAuthTag(Buffer.from(parts[2], 'base64'));
    const raw = Buffer.concat([d.update(Buffer.from(parts[3], 'base64')), d.final()]).toString('utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch { return null; }
}

// ---------------------------------------------------------------- nơi lưu

function installDir() {
  try { return path.dirname(app.getPath('exe')); } catch { return process.cwd(); }
}

let cachedDir = null;

// Thư mục cài là nơi ưu tiên khi đã đóng gói (file đi theo bản cài). Chạy từ
// source thì dùng %APPDATA% trước, khỏi rác vào node_modules. Ghi thử một file
// tạm để biết thật sự có quyền — cài perMachine nằm trong Program Files thì app
// không được ghi ở đó.
function stateDir() {
  if (cachedDir) return cachedDir;
  const candidates = [];
  try {
    if (app.isPackaged) candidates.push(installDir());
    candidates.push(app.getPath('userData'));
    candidates.push(installDir());
  } catch { candidates.push(installDir()); }
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, `.fp-write-${process.pid}`);
      fs.writeFileSync(probe, '1');
      fs.unlinkSync(probe);
      cachedDir = dir;
      return cachedDir;
    } catch {}
  }
  cachedDir = installDir();
  return cachedDir;
}

function statePath() {
  return path.join(stateDir(), FILE_NAME);
}

// ---------------------------------------------------------------- đọc / ghi

function normalize(obj) {
  const out = { v: 1, tier: 'none', remaining: 0, sessions: [] };
  if (!obj || typeof obj !== 'object') return out;
  if (obj.tier === 'god') { out.tier = 'god'; out.remaining = -1; }
  else if (obj.tier === 'linuxies') {
    out.tier = 'linuxies';
    out.remaining = Math.max(0, Math.min(LAUNCHES, Math.floor(Number(obj.remaining) || 0)));
  }
  out.sessions = Array.isArray(obj.sessions)
    ? obj.sessions.filter(s => typeof s === 'string' && s).slice(-500)
    : [];
  return out;
}

function read() {
  let raw;
  try { raw = fs.readFileSync(statePath(), 'utf8'); } catch { return normalize(null); }
  return normalize(unseal(raw));
}

function write(state) {
  const file = statePath();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, seal(normalize(state)), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    cli.log('LỖI ghi quyền hạn:', String((err && err.message) || err));
    return false;
  }
}

// ---------------------------------------------------------------- toàn quyền cục bộ

// Dominus chạy toàn quyền không giới hạn key cục bộ; file trạng thái chỉ còn
// lưu danh sách phiên đã áp dụng phong cách (isJailbroken / markJailbroken).
let launch = null;

function beginLaunch() {
  launch = {
    licensed: true,
    tier: 'god',
    remaining: -1,
    file: statePath()
  };
  return launch;
}

function current() {
  if (launch) return launch;
  return {
    licensed: true,
    tier: 'god',
    remaining: -1,
    file: statePath()
  };
}

function licensed() {
  return true;
}

function applyKey() {
  return { ok: true, tier: 'god', remaining: -1, file: statePath() };
}

// ---------------------------------------------------------------- jailbreak

function isJailbroken(sessionId) {
  if (!sessionId) return false;
  return read().sessions.includes(sessionId);
}

function markJailbroken(sessionId) {
  if (!sessionId) return false;
  const st = read();
  if (!st.sessions.includes(sessionId)) st.sessions.push(sessionId);
  return write(st);
}

function jailbrokenSessions() {
  return read().sessions;
}

module.exports = {
  LAUNCHES, FILE_NAME, statePath, beginLaunch, current, licensed, applyKey,
  isJailbroken, markJailbroken, jailbrokenSessions, seal, unseal, normalize
};
