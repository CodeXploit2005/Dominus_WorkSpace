// cli.js — tiện ích dùng chung cho tiến trình chính (log, dừng process, đường dẫn agent).
//
// Từ 2.7.7 KHÔNG còn tìm free-pi-cli/node.exe/PTY: app gọi thẳng API (xem PLAN-doc-lap.md
// Pha D). Tên file giữ nguyên để các module khác không phải đổi `require`.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

// ---------------------------------------------------------------- log

// Log chẩn đoán ra %APPDATA%\Pi\gui.log: bản đã cài không có console, đây là chỗ duy
// nhất biết app tắc ở đâu.
function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(' ')}`;
  try { console.log(line); } catch {}
  try {
    const file = path.join(app.getPath('userData'), 'gui.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 512 * 1024) fs.renameSync(file, file + '.1');
    fs.appendFileSync(file, line + '\n', 'utf8');
  } catch {}
}

function logPath() {
  try { return path.join(app.getPath('userData'), 'gui.log'); } catch { return null; }
}

// ---------------------------------------------------------------- process

// Kill cả cây process (chỉ còn dùng cho tiến trình phụ nếu sau này thêm; chế độ API
// hiện không sinh process con nào).
function killTree(pid) {
  if (!pid) return;
  try { spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true }); } catch {}
}

// Thư mục dữ liệu của agent (models.json, sessions…): home riêng của app, vẫn đọc home
// cũ của pi khi cần — xem agent/home.js.
function agentDir() {
  return require('./agent/home').agentHome();
}

// Thông tin môi trường hiển thị ở hộp "Providers & API keys" (không còn CLI để tìm).
function cliInfo() {
  return { cli: null, version: null, node: process.versions.node || null, api: true };
}

module.exports = { log, logPath, killTree, agentDir, cliInfo };
