// agent/tools/shell.js — tool `bash` (chạy lệnh trong thư mục làm việc).
//
// Trên Windows lệnh chạy bằng PowerShell (đúng như môi trường app đang chạy); trên
// Linux/macOS chạy bằng bash. Giữ tên tool là `bash` để prompt cũ không phải sửa.
//
// An toàn: đây là tool MẠNH, nên phải có trần thời gian, trần đầu ra và cách huỷ dứt
// điểm (kill cả cây tiến trình). Quyền quyết định có chạy tool này hay không thuộc về
// `loop.js` (danh sách tool theo vai) — module này không tự nới quyền.
const { spawn } = require('node:child_process');

const MAX_OUT = 50000;          // ký tự
const DEFAULT_TIMEOUT = 120000; // 2 phút
const MAX_TIMEOUT = 15 * 60 * 1000;

function shellCmd() {
  if (process.platform === 'win32') {
    return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'] };
  }
  return { file: '/bin/bash', args: ['-lc'] };
}

function killTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
  } catch {}
}

// Chạy một lệnh, trả về text cho model đọc (có cả exit code).
function run(input, ctx = {}) {
  const command = String(input.command == null ? '' : input.command);
  if (!command.trim()) return Promise.resolve('thiếu "command"');
  const timeout = Math.min(MAX_TIMEOUT, Math.max(1000, Number(input.timeout) || DEFAULT_TIMEOUT));
  const { file, args } = shellCmd();

  return new Promise(resolve => {
    let out = '';
    let done = false;
    const finish = text => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(text);
    };
    const child = spawn(file, [...args, command], {
      cwd: ctx.root || process.cwd(),
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...process.env, ...(ctx.env || {}) },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const timer = setTimeout(() => {
      killTree(child);
      finish(`(hết thời gian ${Math.round(timeout / 1000)}s — đã dừng lệnh)\n\n${out.slice(0, MAX_OUT)}`);
    }, timeout);

    const onData = d => {
      if (out.length < MAX_OUT * 2) out += d.toString();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    child.on('error', err => finish(`không chạy được lệnh: ${String((err && err.message) || err)}`));
    child.on('close', code => {
      const body = out.length > MAX_OUT
        ? out.slice(0, MAX_OUT) + `\n… (cắt bớt: quá ${MAX_OUT} ký tự)`
        : out;
      finish(`${body}${body && !body.endsWith('\n') ? '\n' : ''}[exit ${code}]`);
    });

    // Huỷ theo tín hiệu của lượt (người dùng bấm Dừng).
    if (ctx.signal) {
      const onAbort = () => { killTree(child); finish(`(đã huỷ lệnh)\n\n${out.slice(0, MAX_OUT)}`); };
      if (ctx.signal.aborted) onAbort();
      else ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

module.exports = { name: 'shell', tools: { bash: run }, shellCmd, killTree };
