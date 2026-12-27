const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { BrowserWindow, shell, session } = require('electron');

// Chỉ đọc tệp của phiên, kể cả khi đường dẫn đi qua liên kết thư mục.
function checkedFile(run, name) {
  if (!run.projectFiles.has(name)) throw Error('Tệp không thuộc phiên này.');
  const root = fs.realpathSync(run.folder);
  const file = fs.realpathSync(path.resolve(root, name));
  const rel = path.relative(root, file);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.statSync(file).isFile())
    throw Error('Tệp nằm ngoài dự án.');
  return file;
}

async function resultAction(parent, run, action, name) {
  if (!run) throw Error('Không tìm thấy phiên làm việc.');
  if (action === 'folder') {
    const error = await shell.openPath(run.folder);
    return { ok: !error, error };
  }
  const file = checkedFile(run, name);
  if (action === 'read') {
    if (fs.statSync(file).size > 1024 * 1024 || !/\.(html?|css|[cm]?[jt]sx?|json|md|txt|py|xml|svg|csv|ya?ml|vue|svelte|scss|sql|java|go|rs|php|c|cpp|h)$/i.test(file)) {
      shell.showItemInFolder(file);
      return { ok: true };
    }
    return { ok: true, text: await fs.promises.readFile(file, 'utf8') };
  }
  if (action !== 'preview' || !/\.html?$/i.test(file)) throw Error('Cần chọn trang HTML.');
  // Cửa sổ độc lập, không nạp cầu IPC của Pi, không chia sẻ cookie hay quyền truy cập.
  const ses = session.fromPartition('preview-' + require('node:crypto').randomUUID());
  ses.setPermissionRequestHandler((_, __, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', e => e.preventDefault());
  const allowed = new Set();
  for (const entry of run.projectFiles) {
    try { allowed.add(checkedFile(run, entry)); } catch { /* Tệp đã bị xóa. */ }
  }
  ses.webRequest.onBeforeRequest((req, done) => {
    let cancel = true;
    try {
      const url = new URL(req.url);
      if (url.protocol === 'file:' && !url.host) {
        const target = fileURLToPath(url);
        cancel = !allowed.has(target) || fs.realpathSync(target) !== target;
      } else if (url.protocol === 'data:' && req.resourceType === 'image') cancel = false;
    } catch {}
    done({ cancel });
  });
  const view = new BrowserWindow({
    parent, width: 1100, height: 760, autoHideMenuBar: true, title: 'Dominus · Xem trước website',
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-attach-webview', e => e.preventDefault());
  view.on('closed', () => ses.webRequest.onBeforeRequest(null));
  try { await view.loadURL(pathToFileURL(file).href); }
  catch (err) { if (!view.isDestroyed()) view.destroy(); throw err; }
  return { ok: true };
}

module.exports = { resultAction, checkedFile };
