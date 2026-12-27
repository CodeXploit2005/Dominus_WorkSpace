// Cấu hình của Dominus.
//
// Dùng chung hồ sơ AppData cho bản chạy trực tiếp và bản đóng gói.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const rootDir = path.resolve(__dirname, '..');
const SETTINGS_NAME = 'dominus-desktop.json';
const LEGACY_NAME = 'free-pi-desktop.json';

const settingsPath = () => process.env.FP_SETTINGS_PATH ||
  path.join(app.getPath('userData'), SETTINGS_NAME);

function sourceSettingsPath() {
  const current = path.join(rootDir, SETTINGS_NAME);
  return fs.existsSync(current) ? current : path.join(rootDir, LEGACY_NAME);
}

function legacySettingsPaths() {
  if (process.env.FP_SETTINGS_PATH) return [];
  const dirs = [
    app.getPath('userData'),
    path.dirname(process.execPath),   // bản portable / copy tay
    rootDir,                          // chạy từ source
    path.join(rootDir, '..'),         // cạnh thư mục project
    'E:\\cmder'                       // nơi đặt bản dev trước đây
  ];
  const seen = new Set();
  const out = [];
  for (const d of dirs) {
    for (const name of [SETTINGS_NAME, LEGACY_NAME]) {
      const p = path.join(d, name);
      if (p !== settingsPath() && !seen.has(p)) { seen.add(p); out.push(p); }
    }
  }
  return out;
}

function readSettings() {
  for (const p of [settingsPath(), ...legacySettingsPaths()]) {
    try {
      const s = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (s && typeof s === 'object') return s;
    } catch {}
  }
  return {};
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  const file = settingsPath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {}
  return next;
}

// Phiên Electron cũ chưa có khóa một cửa sổ. Chỉ kiểm tra lúc chuyển hồ sơ trên Windows.
function focusBeforeMigration() {
  if (app.isPackaged || process.platform !== 'win32' || process.env.FP_SETTINGS_PATH ||
      path.basename(app.getPath('userData')) !== 'free-pi-gui' ||
      !fs.existsSync(sourceSettingsPath()) || readSettings().unifiedProfile) return false;
  const script = [
    "$other = Get-Process -Name electron -ErrorAction SilentlyContinue |",
    "Where-Object { $_.Path -eq $env:PI_GUI_EXE -and $_.MainWindowTitle -eq 'Free Pi' } | Select-Object -First 1;",
    "if ($other) { (New-Object -ComObject WScript.Shell).AppActivate($other.Id) | Out-Null; Write-Output 'found' }"
  ].join(' ');
  const result = require('node:child_process').spawnSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 6000, encoding: 'utf8', env: { ...process.env, PI_GUI_EXE: process.execPath } });
  return result.stdout?.trim() === 'found';
}

// Nhập hồ sơ nguồn một lần trước khi chuyển hẳn sang AppData.
function migrateSettingsIfNeeded() {
  const target = settingsPath();
  try {
    const old = sourceSettingsPath();
    if (!process.env.FP_SETTINGS_PATH && !app.isPackaged && fs.existsSync(old) && old !== target) {
      const previous = path.join(app.getPath('userData'), LEGACY_NAME);
      const profile = fs.existsSync(target) ? target : previous;
      const current = fs.existsSync(profile) ? JSON.parse(fs.readFileSync(profile, 'utf8')) : {};
      if (current.unifiedProfile) {
        if (!fs.existsSync(target)) fs.copyFileSync(profile, target, fs.constants.COPYFILE_EXCL);
        return restoreProjectFiles(current, target);
      }
      const source = JSON.parse(fs.readFileSync(old, 'utf8'));
      const merge = (key, id) => {
        const items = [...(source[key] || []), ...(current[key] || [])];
        return items.filter((v, i) => items.findIndex(x => id(x) === id(v)) === i);
      };
      const next = {
        ...current, ...source, unifiedProfile: true,
        theme: source.theme || 'light',
        recentFolders: merge('recentFolders', f => f.toLowerCase()),
        multiagentTabs: merge('multiagentTabs', t => t.id),
        tabs: merge('tabs', t => t.sessionId || t.folder)
      };
      collectLegacyProjectFiles(next);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(target)) fs.copyFileSync(target, target + '.before-merge-' + Date.now());
      const tmp = target + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, target);
      return true;
    }
    if (fs.existsSync(target)) return restoreProjectFiles(readSettings(), target);
    const legacy = readSettings();
    if (!Object.keys(legacy).length) return false;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(legacy, null, 2), 'utf8');
    return true;
  } catch (err) {
    throw new Error('Không hợp nhất được cấu hình Dominus: ' + err.message);
  }
}

// Các tab cũ đôi khi mất projectBase khi được tạo lại từ thư mục dự án.
function collectLegacyProjectFiles(settings) {
  let changed = false;
  for (const tab of settings.multiagentTabs || []) {
    if (!tab || typeof tab.folder !== 'string' || tab.projectFiles?.length ||
        !/^Website - [a-z0-9]{6}$/i.test(path.basename(tab.folder))) continue;
    const base = tab.projectBase || app.getPath('documents');
    if (path.relative(base, path.dirname(tab.folder)) || !fs.existsSync(tab.folder)) continue;
    const files = fs.readdirSync(tab.folder, { withFileTypes: true })
      .filter(d => d.isFile() && !d.name.startsWith('.') && /\.(html?|css|m?js|png|jpg|webp|svg|woff2?)$/i.test(d.name))
      .map(d => d.name);
    if (!files.length) continue;
    tab.projectFiles = files;
    changed = true;
  }
  return changed;
}

function restoreProjectFiles(settings, target) {
  if (!collectLegacyProjectFiles(settings)) return false;
  const tmp = target + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), 'utf8');
  fs.renameSync(tmp, target);
  return true;
}

function currentFolder() {
  const s = readSettings();
  if (s.folder && fs.existsSync(s.folder)) return s.folder;
  return app.getPath('documents');
}

// Folder gần đây: dùng cho dropdown breadcrumb ("Mở tab mới ở folder này").
function recentFolders() {
  const s = readSettings();
  const list = Array.isArray(s.recentFolders) ? s.recentFolders : [];
  return list.filter(d => typeof d === 'string' && fs.existsSync(d));
}

function pushRecentFolder(folder) {
  if (typeof folder !== 'string' || !folder) return;
  const list = recentFolders().filter(d => d.toLowerCase() !== folder.toLowerCase());
  list.unshift(folder);
  writeSettings({ recentFolders: list.slice(0, 8) });
}

// Trạng thái tab của lần chạy trước (để mở lại đúng các phiên đang làm dở).
function savedTabs() {
  const s = readSettings();
  return Array.isArray(s.tabs) ? s.tabs : [];
}

module.exports = {
  rootDir, settingsPath, focusBeforeMigration, readSettings, writeSettings, migrateSettingsIfNeeded,
  currentFolder, recentFolders, pushRecentFolder, savedTabs
};
