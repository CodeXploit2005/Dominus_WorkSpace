// Dominus — tiến trình chính.
//
// Cửa sổ có nhiều tab, mỗi tab là một phiên free-pi sống trong PTY riêng
// (tabs.js). File này chỉ lo: cửa sổ, IPC, và vòng đời app.
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const defaultProfile = path.basename(app.getPath('userData')).toLowerCase();
app.setName('Dominus');
if (defaultProfile === 'dominus' || defaultProfile === 'free-pi-gui') {
  const profile = require('./agent/home').profileDirectory(app.getPath('appData'));
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
}
// Dùng chung khóa cho mọi cách mở Dominus trong cùng hồ sơ Electron.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
  return;
}
const settings = require('./settings');
if (settings.focusBeforeMigration()) {
  app.exit(0);
  return;
}
const cli = require('./cli');
const graph = require('./agent/graph');
const models = require('./models');
const modelCaps = require('./model-caps');
const stats = require('./freepi-stats');
const logs = require('./session-log');
const license = require('./license');
const jail = require('./jailbreak');
const style = require('./jailbreak-style');
// Nguồn danh sách model: FreePi inference API (xem freepi-api.js — MỌI hằng URL
// của API nằm trong file đó, không nơi nào khác được viết lại).
const freepiApi = require('./freepi-api');
const freepiCatalog = require('./freepi-catalog');
const { TabManager } = require('./tabs');
const { MultiAgentManager } = require('./ma-manager');
const maProtocol = require('./ma-protocol');

let win = null;
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
let manager = null;
let maManager = null;

// ---------------------------------------------------------------- dọn cấu hình cũ
//
// 2.7.7 bỏ hẳn proxy cục bộ (llm-proxy.js) và gương gateway (gateway-mirror.js): app
// gọi thẳng API và tự retry 503/429 trong agent/llm.js. Ở đây chỉ còn việc DỌN: bản cũ
// từng trỏ baseUrl của provider vào 127.0.0.1:489xx — máy nâng cấp phải được trả về địa
// chỉ thật, nếu không mọi request đi vào cổng đã chết.
function repairModelPointers() {
  try {
    const fixed = models.repairStaleProxyPointers();
    if (fixed.length) cli.log('models.json: trả về địa chỉ thật —', fixed.join(', '));
  } catch (err) { cli.log('models.json: lỗi dọn con trỏ proxy', String((err && err.message) || err)); }
}

// Lỗi ngoài dự kiến ở tiến trình chính KHÔNG được bật hộp thoại chặn của Electron
// (hộp thoại đó treo app và treo cả script test). Ghi ra file log rồi thoát để lần
// chạy sau đọc được nguyên nhân.
function logFatal(kind, err) {
  const line = `[${new Date().toISOString()}] ${kind}: ${(err && err.stack) || err}\n`;
  try {
    const file = path.join(app.getPath('userData'), 'main-crash.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line, 'utf8');
  } catch {}
  try { console.error(line); } catch {}
}
process.on('uncaughtException', (err) => {
  logFatal('uncaughtException', err);
  // Trước khi thoát: trả models.json về địa chỉ thật, đừng để lại cổng chết.
  try { require('./models').repairStaleProxyPointers(); } catch {}
  app.exit(1);
});
process.on('unhandledRejection', (err) => {
  logFatal('unhandledRejection', err);
});
// Tắt các hộp thoại lỗi của Chromium khi chạy không có người ngồi trước máy.
app.commandLine.appendSwitch('noerrdialogs');
app.commandLine.appendSwitch('disable-crash-reporter');
if (process.platform === 'win32') {
  try { app.setAppUserModelId('com.particle.freepi'); } catch {}
}

// Danh sách model của tài khoản. Đọc từ menu /model của pi rất chậm (mở menu, lật
// từng trang, đi qua từng dòng để lấy nhãn giá) nên mỗi lần chạy app chỉ đọc MỘT
// lần rồi dùng lại — mở menu chọn model lần thứ hai là tức thì.
let modelCatalog = null;

// Chờ pi trả lời prompt jailbreak. Pi ghi file session chậm 1–3s nên phải rộng tay.

function sendTo(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------------------------------------------------------------- cửa sổ

// Màu của KHUNG CỬA SỔ Windows (titleBarOverlay + backgroundColor) không theo CSS
// được — phải đồng bộ từ main, nếu không thì viền cửa sổ lệch tông với nền app.
const THEME_COLORS = {
  light: { bg: '#f5f7fb', bar: '#ffffff', symbol: '#475569' },
  dark: { bg: '#0b0c10', bar: '#0c0d12', symbol: '#a1a1aa' },
  dim:  { bg: '#151a21', bar: '#12171e', symbol: '#9aa8b8' }
};

function themeColorOf(name) {
  return THEME_COLORS[name] || THEME_COLORS.dark;
}

function applyWindowTheme(name) {
  const c = themeColorOf(String(name || 'dark'));
  if (!win) return { ok: false };
  try { win.setBackgroundColor(c.bg); } catch {}
  try { win.setTitleBarOverlay({ color: c.bar, symbolColor: c.symbol, height: 38 }); } catch {}
  return { ok: true, name };
}

function createWindow() {
  const iconFile = path.join(__dirname, 'build', process.platform === 'win32' ? 'logo-d-v2.ico' : 'icon.png');
  win = new BrowserWindow({
    width: 1220, height: 840, minWidth: 860, minHeight: 520,
    icon: fs.existsSync(iconFile) ? iconFile : undefined,
    backgroundColor: themeColorOf(settings.readSettings().theme).bg,
    title: 'Dominus',
    // Tab strip nằm ngay trên cùng như trình duyệt: bỏ thanh tiêu đề nhưng vẫn
    // giữ 3 nút thu nhỏ/phóng to/đóng của Windows (titleBarOverlay).
    titleBarStyle: 'hidden',
    titleBarOverlay: (() => {
      const c = themeColorOf(settings.readSettings().theme);
      return { color: c.bar, symbolColor: c.symbol, height: 38 };
    })(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('closed', () => { win = null; });
  // Gỡ lỗi renderer: FP_DEBUG_RENDER=1 sẽ ghi lỗi/cảnh báo console của trang vào gui.log
  // (bình thường không bật để log không phình). Lỗi tải trang cũng được ghi lại.
  if (process.env.FP_DEBUG_RENDER === '1') {
    win.webContents.on('console-message', (ev, level, message, line, source) => {
      if (level >= 2) console.log(`[renderer] ${level}: ${message} (${source}:${line})`);
    });
  }
  win.webContents.on('did-fail-load', (e, code, desc, url) => {
    console.log(`[renderer] did-fail-load ${code} ${desc} ${url}`);
  });
}

// ---------------------------------------------------------------- khôi phục tab

function readChatStyle(name) {
  const key = String(name || '').trim();
  if (!key) return { ok: false, error: 'Chưa chọn mẫu.' };
  const diskItem = jail.list().find(item => item.name.toLowerCase() === key.toLowerCase());
  if (diskItem) return jail.read(diskItem.file);
  const builtin = style.builtinByName(key) || style.builtinById(key);
  if (builtin) return { ok: true, name: builtin.name, text: style.canonOf(builtin) };
  const userItem = style.listStyles().find(item => item.name.toLowerCase() === key.toLowerCase() || item.id === key);
  if (userItem) {
    const saved = style.readStyle(userItem.id);
    if (saved.ok) {
      const { name, values, base } = saved.style;
      return { ok: true, name, text: style.compose(values, base).text };
    }
  }
  return { ok: false, error: `Không tìm thấy phong cách “${key}”.` };
}

// Chỉ lưu tên mẫu. Đọc lại nội dung khi bắt đầu lượt để nhận cả tệp vừa chỉnh.
function syncWorkspaceStyle(tab, pref = settings.readSettings().workspaceStyle) {
  if (tab?.mode !== 'workspace') return;
  const key = String(tab.model || '').toLowerCase();
  const pin = pref?.pins?.[key];
  const scope = pref?.scope === 'off' ? 'off' : pref?.scope === 'all' ? 'all'
    : typeof pin === 'string' && pin ? 'model' : !pref && tab.legacyStyle ? 'legacy' : 'auto';
  let name = '';
  try {
    if (scope === 'all') name = pref.name;
    if (scope === 'model') name = pin;
    if (scope === 'legacy') name = tab.legacyStyle;
    if (scope === 'auto') name = style.matchTeamImports([{ id: 'current', model: tab.model }]).current?.name;
    const got = name && readChatStyle(name);
    const next = got?.ok && got.text?.trim() ? got : null;
    if (next?.name !== tab.responseStyle?.name || next?.text !== tab.responseStyle?.text) tab.setResponseStyle(next);
  } catch {
    if (tab.responseStyle) tab.setResponseStyle(null);
  }
  tab.styleScope = scope;
  tab.styleMissing = name && !tab.responseStyle ? name : '';
}

function refreshWorkspaceStyles() {
  const pref = settings.readSettings().workspaceStyle;
  for (const tab of manager.instances()) {
    if (tab.mode === 'workspace' && !tab.isBusy()) syncWorkspaceStyle(tab, pref);
  }
  emitTabsMerged();
}

async function restoreTabs() {
  const saved = settings.savedTabs();
  const folder = settings.currentFolder();
  const restore = settings.readSettings().restoreTabs !== false;

  // Khôi phục ngầm các đội hình Multi-agent đã lưu nhưng KHÔNG kích hoạt ngay lúc mở app
  // để người dùng luôn bước thẳng vào màn hình chào Chat Hero trực quan (ảnh 2).
  if (restore && maManager) {
    const n = maManager.restore(settings.readSettings().multiagentTabs);
    maManager.activeId = null;
    if (n) cli.log('khôi phục ngầm ' + n + ' tab Multi-agent');
  }

  // Luôn mở sẵn 1 tab Chat sạch làm tab đang xem khi khởi động ứng dụng.
  const heroTab = await manager.createExclusive({ folder, mode: 'ask', activate: true });

  // Các phiên Chat cũ có dữ liệu (nếu có) được khôi phục gọn ở các tab kế bên để không mất dở công việc.
  if (restore && saved.length) {
    let made = 0;
    for (const t of saved.slice(0, 4)) {
      if (!t || typeof t.folder !== 'string') continue;
      const hasSession = t.sessionId && logs.fileForSession(t.folder, t.sessionId);
      if (!t.title && !hasSession && !t.responseStyle) continue;
      const exists = fs.existsSync(t.folder);
      const restoredTab = await manager.createExclusive({
        mode: t.mode,
        folder: exists ? t.folder : folder,
        resumeId: hasSession ? t.sessionId : null,
        title: typeof t.title === 'string' ? t.title : '',
        activate: false
      });
      if (restoredTab.mode === 'workspace') {
        restoredTab.legacyStyle = t.responseStyle;
        syncWorkspaceStyle(restoredTab);
      } else if (t.responseStyle) {
        const restoredStyle = readChatStyle(t.responseStyle);
        if (restoredStyle.ok) restoredTab.setResponseStyle(restoredStyle);
      }
      made++;
    }
    if (made) manager.activeId = heroTab.id;
  }
  if (maManager) maManager.activeId = null;
  emitTabsMerged();
}

function saveTabState() {
  if (!manager) return;
  const tabs = manager.list()
    .map(t => {
      const tab = manager.get(t.id);
      return { folder: t.folder, mode: t.mode, sessionId: tab?.messages?.length ? tab.sessionId : null, title: tab?.title || '',
        responseStyle: t.mode === 'workspace' ? (tab.styleScope === 'legacy' ? tab.legacyStyle : undefined) : tab?.responseStyle?.name };
    })
    .filter(t => t.title || t.responseStyle || (t.sessionId && logs.fileForSession(t.folder, t.sessionId)));
  settings.writeSettings({ tabs: tabs.slice(0, 8), preferredMa: maManager?.activeId || maManager?.ids()[0] });
}

// ---------------------------------------------------------------- ipc

function activeTabId(id) {
  return id || (manager && manager.activeId) || null;
}

// ---------------------------------------------------------------- tab Multi-agent
//
// Tab thường (TabManager) và tab Multi-agent (MultiAgentManager) dùng chung một
// dải tab ở renderer: tab thường giữ nguyên thứ tự cũ, tab MA nối sau (chỉ để
// không đụng vào hành vi sắp xếp tab thường).
function mergedTabs() {
  return [...(manager ? manager.list() : []), ...(maManager ? maManager.list() : [])];
}

function currentActiveId() {
  if (maManager && maManager.activeId && maManager.get(maManager.activeId)) return maManager.activeId;
  return manager ? manager.activeId : null;
}

function emitTabsMerged() {
  sendTo('tabs:update', { tabs: mergedTabs(), activeId: currentActiveId() });
}

// ---------------------------------------------------------------- helper model

// Trạng thái catalog FreePi API để renderer vẽ banner (lỗi/cũ) và biết nguồn.
function catalogStateOf() {
  const c = modelCatalog;
  return {
    ok: !!(c && c.models && c.models.length),
    source: (c && c.source) || 'none',
    stale: !!(c && c.stale),
    error: (c && c.error) || '',
    code: (c && c.code) || '',
    count: (c && c.models && c.models.length) || 0,
    at: (c && c.at) || 0
  };
}

// Mục 3.2: câu lỗi cho tab Multi-agent khi catalog FreePi API không dùng được.
// Mã lỗi giữ nguyên của freepi-api.js (no_key, bad_json, http_401, timeout, network…)
// để test và UI phân biệt được; KHÔNG bao giờ trả danh sách bịa hay model mặc định.
function maCatalogError(cat) {
  const code = String((cat && cat.code) || 'no_catalog');
  const err = String((cat && cat.error) || '');
  const status = (cat && cat.status) || 0;
  const url = (cat && cat.url) || freepiApi.modelsUrl('openai');
  if (code === 'no_key') return 'chưa nhập khoá API trong mục Kết nối API của Dominus';
  if (code === 'no_token') return 'chưa có kết nối tài khoản — hãy thêm nhà cung cấp trong mục Kết nối API';
  if (code === 'no_fetch') return 'môi trường này không có fetch để gọi API';
  if (code === 'bad_json') {
    return `API trả danh sách model không đọc được${status ? ` (HTTP ${status})` : ''}: ${err || 'body rỗng/không phải JSON'} · ${url}`;
  }
  if (code === 'timeout') return `API quá hạn chờ: ${err || 'timeout'} · ${url}`;
  if (code === 'network') return `không gọi được ${url}: ${err || 'lỗi mạng'}`;
  if (/^http_\d+$/.test(code)) return `API trả lỗi ${status || code.slice(5)}: ${err || 'không rõ'} · ${url}`;
  return err || 'chưa có danh sách model — mở mục Kết nối API để thêm nhà cung cấp';
}

// Danh sách model: FreePi inference API TRƯỚC (GET /v1/models, cache TTL trong
// freepi-api.js), menu /model của pi chỉ là đường lui khi chưa có khoá/lỗi mà
// không còn cache. Nhờ vậy picker hiện đủ model mà KHÔNG cần pi tải xong catalog,
// và tab Multi-agent không phải chờ một tab thường.
// API lỗi ⇒ dùng cache cũ + `error`/`stale` để renderer hiện banner; model đang
// dùng của tab KHÔNG bị đổi, và KHÔNG bao giờ tự rơi về deepseek-v4-flash.
async function ensureCatalog(tab, { force = false } = {}) {
  // NGUỒN CHÍNH: gateway /client-version (32 model của tài khoản + model tự thêm).
  // Đo 10/12: 2,4 s; `GET inference.freepi.ai/v1/models` chỉ trả 1 model nên KHÔNG
  // dùng được làm nguồn picker (lỗi "không chọn được model" của tab MA).
  const gw = await freepiCatalog.getCatalog({ force }).catch(err => ({
    ok: false, models: [], source: 'none', stale: true, code: 'crash',
    error: String((err && err.message) || err)
  }));
  if (gw && gw.ok && gw.models && gw.models.length) {
    if (!force && modelCatalog && modelCatalog.source === 'freepi-catalog' && modelCatalog.at === gw.at) return modelCatalog;
    modelCatalog = {
      models: gw.models,
      total: gw.total || gw.models.length,
      complete: true,
      source: 'freepi-catalog',
      cacheSource: gw.source,
      stale: !!gw.stale,
      error: gw.error || '',
      code: gw.code || '',
      notice: gw.notice || '',
      at: gw.at || Date.now()
    };
    if (maManager) maManager.setCatalog(gw.models.map(m => `${m.provider}/${m.id}`));
    cli.log(`model:catalog: ${gw.models.length} model · gateway /client-version qua ${gw.source}${gw.stale ? ' · CACHE CŨ (' + (gw.error || '') + ')' : ''}`);
    sendTo('catalog:freepi', catalogStateOf());
    return modelCatalog;
  }

  const api = await freepiApi.getModels({ force }).catch(err => ({
    ok: false, models: [], source: 'none', stale: true, code: 'crash',
    error: String((err && err.message) || err)
  }));
  if (api.ok && api.models && api.models.length) {
    if (!force && modelCatalog && modelCatalog.source === 'freepi-api' && modelCatalog.at === api.at) return modelCatalog;
    modelCatalog = {
      models: api.models,
      total: api.count || api.models.length,
      complete: true,
      source: 'freepi-api',
      cacheSource: api.source,           // 'api' = vừa gọi, 'cache' = đọc cache
      stale: !!api.stale,                // đang dùng cache cũ ⇒ UI hiện banner
      error: api.error || '',
      code: api.code || '',
      at: api.at || Date.now()
    };
    if (maManager) {
      maManager.setCatalog(api.refs || api.models.map(m => `${m.provider}/${m.id}`));
    }
    cli.log(`model:catalog: ${api.count || api.models.length} model · FreePi API qua ${api.source}${api.stale ? ' · CACHE CŨ (' + (api.error || '') + ')' : ''}`);
    sendTo('catalog:freepi', catalogStateOf());
    return modelCatalog;
  }
  // Tab API không có `listModels` (không đọc menu /model của TUI): nếu tới đây mà đã
  // có model của provider tự thêm thì dùng luôn, đừng gọi hàm không tồn tại.
  const provRows = freepiCatalog.extraProviderRows();
  if (provRows.length) {
    modelCatalog = {
      models: provRows,
      total: provRows.length,
      complete: true,
      source: 'providers',
      cacheSource: 'local',
      stale: false,
      error: gw.error || api.error || '',
      code: gw.code || api.code || '',
      at: Date.now()
    };
    if (maManager) maManager.setCatalog(provRows.map(m => m.ref));
    cli.log(`model:catalog: ${provRows.length} model · provider tự thêm (không có JWT FreePi)`);
    sendTo('catalog:freepi', catalogStateOf());
    return modelCatalog;
  }
  if (!tab || typeof tab.listModels !== 'function') return null;
  const res = await tab.listModels();
  if (!res || !res.models.length) return null;
  const total = res.total || res.models.length;
  // Danh sách đọc lúc pi còn đang tải catalog chỉ có vài dòng (fusion + model đang
  // dùng). Cache lại là hỏng cho cả lần chạy app — đúng vết "menu thiếu model" —
  // nên chỉ cache khi pi báo đã đọc đủ.
  const apiError = api && api.error ? api.error : '';
  const apiCode = api && api.code ? api.code : '';
  if (res.complete === false) {
    cli.log(`model:list: ${res.models.length}/${total} model · CHƯA đủ (${res.incompleteReason || 'không rõ'}) · ${res.ms || 0}ms — không cache`);
    modelCatalog = null;
    return { models: res.models, total, complete: false, source: 'pi-menu', stale: !!apiError, error: apiError, code: apiCode };
  }
  modelCatalog = { models: res.models, total, complete: true, source: 'pi-menu', stale: !!apiError, error: apiError, code: apiCode, at: Date.now() };
  if (maManager) maManager.setCatalog(res.models.map(m => `${m.provider}/${m.id}`));
  cli.log(`model:list: ${res.models.length}/${total} model · đủ · ${res.ms || 0}ms — cache cho lần chạy này`);
  return modelCatalog;
}

// Model đang dùng của tab, theo thứ tự chắc chắn giảm dần: model_change trong file
// session → header pi đang vẽ → nhãn "Model Name:" của picker. Phiên mới chưa có
// file JSONL nên tab.model rỗng — lúc đó header là nguồn duy nhất.
function currentModelRef(tab) {
  if (tab.model) return tab.model;
  const head = tab.headerModel ? tab.headerModel() : '';
  return head || (tab.modelLabel ? tab.modelLabel() : '');
}

function isParticleRef(ref) {
  const s = String(ref || '').toLowerCase();
  const id = s.includes('/') ? s.slice(s.indexOf('/') + 1) : s;
  return /particle/.test(id);
}

// Mọi tab chạy Particle-1: bản này bán quyền hạn cho GUI chứ không bán model, nên
// mặc định không phụ thuộc hạng tài khoản.
//
// Không thể đọc tab.model rồi bỏ qua khi rỗng: phiên mới chưa có file JSONL và pi
// mặc định là "deepseek/deepseek-v4-flash", nên phải kéo về tường minh — đó là lỗi
// "model mặc định bị để nguyên deepseek/deepseek-v4-flash".
//
// Catalog của tài khoản về muộn (pi tải lúc khởi động, không có dòng trạng thái)
// nên thử lại vài lượt với khoảng chờ tăng dần thay vì bỏ cuộc ngay.
const PARTICLE_REF = 'free-pi/particle';
const DEFAULT_MODEL_RETRIES = [0, 2500, 5000];
const defaultRestarts = new WeakMap();   // tab → số lần đã khởi động lại vì thiếu catalog
const MAX_CATALOG_RESTARTS = 5;

// "Cổng đo": pi chỉ có 3 giây để lấy catalog, mà đo trên máy này /client-version mất
// 2,3–3,4 giây (server 1–2,4 s + 0,75 s TCP/TLS) — nên khoảng một nửa số lần là trượt.
// Khởi động lại tab khi vừa đo được một lần NHANH thì xác suất thành công cao hơn hẳn
// khởi động lại mù.
async function waitFastCatalog({ tries = 4, maxMs = 2600 } = {}) {
  for (let i = 0; i < tries; i++) {
    const r = await warmCatalog({ force: true });
    if (r && r.ok && r.ms <= maxMs) return r;
    cli.log('catalog: lần đo này chậm, chờ thử lại —', r && (r.ms || r.error));
    await new Promise(res => setTimeout(res, 1500));
  }
  return catalogWarm;
}

// ---------------------------------------------------------------- catalog model
//
// Vì sao cần làm ấm: danh sách model của tài khoản CHỈ về qua `GET /client-version`,
// và free-pi-cli gọi nó đúng MỘT lần lúc khởi động với `AbortSignal.timeout(3000)`
// (dist/main-*.js, hàm checkClientVersion). Trượt lần đó (mạng nguội, DNS chậm, gateway
// bận) thì `catalogModelsFor()` rơi về `[{ id: MODEL_ID }]` với MODEL_ID =
// "deepseek/deepseek-v4-flash" — đúng hiện tượng: model mặc định thành DeepSeek V4 và
// `/model` không còn Particle-1, phải mở lại app vài lần mới may gặp.
//
// App không sửa được CLI, nhưng gọi trước với timeout rộng (12 s) để DNS/TLS/gateway
// ấm lên, rồi mới cho pi khởi động → lần gọi 3 s của pi gần như chắc chắn qua.
let catalogWarm = { at: 0, ok: false, models: 0 };

// Địa chỉ gateway thật (credentials.json của người dùng có tài khoản FreePi).
const CRED_ISSUER_FALLBACK = 'https://api.freepi.ai';
const MIRROR_ORIGIN_RE = /^http:\/\/127\.0\.0\.1:4892[5-9]$/;

// Issuer dùng cho các lời gọi tới FreePi. Bản cũ từng đổi issuer sang "gương" cục bộ;
// nếu máy nào còn sót địa chỉ 127.0.0.1:4892x thì trả về địa chỉ thật.
function realIssuer() {
  const cur = (readCredFile() || {}).issuer;
  if (cur && !MIRROR_ORIGIN_RE.test(String(cur))) return String(cur).replace(/\/+$/, '');
  const saved = settings.readSettings().gatewayMirrorIssuer;
  const orig = saved && saved.orig;
  if (orig && !MIRROR_ORIGIN_RE.test(String(orig))) return String(orig).replace(/\/+$/, '');
  return CRED_ISSUER_FALLBACK;
}

function readCredentials() {
  try {
    const cred = JSON.parse(fs.readFileSync(path.join(cli.agentDir(), 'credentials.json'), 'utf8'));
    return { token: String(cred.token || ''), issuer: realIssuer() };
  } catch {
    return { token: '', issuer: realIssuer() };
  }
}
// Trả issuer về địa chỉ thật nếu lần chạy trước bị kill cứng giữa lúc gương đang bật.
// Tắt gương và trả mọi thứ về như cũ.
// Bật gương rồi đặt FREEPI_BASE_URL + issuer cho tiến trình pi.
// Không có catalog thì KHÔNG đụng vào gì: pi chạy thẳng như trước.
// Gương làm pi không khởi động được → tắt gương, trả issuer, chạy lại tab trên đường thật.
// Làm ấm catalog model: chỉ để biết gateway có trả lời và có bao nhiêu model.
// Picker tự gọi ensureCatalog khi mở; đây là lời gọi sớm cho ấm DNS/TLS.
async function warmCatalog({ force = false } = {}) {
  if (!force && catalogWarm.ok && Date.now() - catalogWarm.at < 60000) return catalogWarm;
  try {
    const t0 = Date.now();
    const gw = await freepiCatalog.getCatalog({ force: true }).catch(err => ({ ok: false, error: String((err && err.message) || err) }));
    const n = (gw && Array.isArray(gw.models) && gw.models.length) || 0;
    catalogWarm = {
      at: Date.now(), ok: n > 0, models: n, ms: Date.now() - t0,
      source: (gw && gw.source) || '', code: (gw && gw.code) || '', error: (gw && gw.error) || ''
    };
  } catch (err) {
    catalogWarm = { at: Date.now(), ok: false, models: 0, error: String((err && err.message) || err) };
  }
  cli.log('catalog: làm ấm', JSON.stringify(catalogWarm));
  sendTo('catalog:state', { ...catalogWarm });
  return catalogWarm;
}

function relaunchApp() {
  if (manager) manager.stopAll();
  saveTabState();
  for (const pid of TabManager.livePids) cli.killTree(pid);
  TabManager.livePids.clear();
  cli.log('khởi động lại app');
  app.relaunch({ args: process.argv.slice(1) });
  app.exit(0);
}

// Mọi model (Gemini, GPT, Claude, DeepSeek, Particle, BYO...) đều có thể nhận diện
// và áp dụng toàn bộ phong cách trả lời trực tiếp qua systemPrompt của phiên.
function jailEligible(tab) {
  return !!tab;
}

function registerIpc() {
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, payload) => {
    try { return await fn(payload || {}); }
    catch (err) {
      cli.log('IPC lỗi', channel, String((err && err.stack) || err));
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  handle('app:init', () => {
    settings.pushRecentFolder(settings.currentFolder());
    return {
      ok: true,
      tabs: manager.list(),
      activeId: currentActiveId(),
      folder: settings.currentFolder(),
      recentFolders: settings.recentFolders(),
      cli: cli.cliInfo(),
      providers: models.listProviders(),
      modelsFile: models.modelsPath(),
      logFile: cli.logPath(),
      license: license.current(),
      jailbreakDir: jail.dir(),
      settings: settings.readSettings(),
      maTabs: maManager ? maManager.list() : [],
      maMode: maManager ? maManager.mode : 'tab'
    };
  });

  handle('tab:create', async ({ folder, resumeId, title, mode }) => {
    const f = typeof folder === 'string' && folder ? folder : settings.currentFolder();
    settings.pushRecentFolder(f);
    // createExclusive: spawn + ghim session tuần tự — bấm tạo tab hai lần thật nhanh
    // cũng không thể ra hai tab dùng chung một phiên.
    const tab = await manager.createExclusive({ folder: f, mode, resumeId: resumeId || null, title: title || '', activate: true });
    if (maManager) maManager.activeId = null;
    emitTabsMerged();
    return { ok: true, tab: tab.summary(), activeId: manager.activeId };
  });

  handle('tab:close', async ({ id }) => {
    const prev = manager.get(id);
    const fallbackFolder = (prev && prev.folder) || settings.currentFolder();
    const ok = manager.close(id);
    // Chống kẹt trạng thái chết "0 tab": đóng tab Chat cuối cùng → tự làm mới về 1 tab Chat sạch sẵn sàng
    if (manager.list().length === 0) {
      await manager.createExclusive({
        folder: fallbackFolder,
        mode: prev?.mode || 'ask',
        activate: !(maManager && maManager.activeId)
      });
    }
    emitTabsMerged();
    return { ok };
  });
  handle('tab:focus', ({ id }) => {
    // Chuyển sang tab thường thì phải BỎ chọn tab Multi-agent: nếu không,
    // currentActiveId() vẫn trả tab MA và tabs:update kéo renderer ngược lại
    // (triệu chứng: bấm tab thường không vào được).
    if (maManager) maManager.activeId = null;
    const snap = manager.focus(id);
    const tab = manager.get(id);
    return { ok: true, snap, activeId: manager.activeId };
  });
  handle('tab:rename', ({ id, title }) => ({ ok: manager.rename(id, title) }));
  handle('tab:restart', ({ id, fresh }) => ({ ok: manager.restart(activeTabId(id), { fresh: !!fresh }) }));
  handle('tab:reorder', ({ ids }) => {
    const arr = Array.isArray(ids) ? ids : [];
    manager.reorder(arr);
    if (maManager && typeof maManager.reorder === 'function') maManager.reorder(arr);
    emitTabsMerged();
    return { ok: true };
  });
  handle('tab:snapshot', ({ id }) => {
    const tab = manager.get(activeTabId(id));
    return { ok: !!tab, snap: tab ? (tab.lastSnapshot || tab.snapshot()) : null };
  });

  // ---------------------------------------------------------------- tab Multi-agent
  //
  // Payload từ renderer KHÔNG được tin: mọi field được kiểm kiểu/độ dài ở đây, cấu
  // hình thì do ma-protocol.normalizeConfig() làm trắng (whitelist) trước khi dùng.
  const MA_CONFIG_MAX = 200 * 1024;
  const maStr = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const maTabOf = (id) => (maManager ? maManager.get(maStr(id, 64) || (maManager.activeId || '')) : null);

  handle('ma:list', () => ({ ok: true, tabs: maManager ? maManager.list() : [], activeId: maManager ? maManager.activeId : null }));

  handle('ma:create', ({ folder, config, title } = {}) => {
    if (!maManager) return { ok: false, error: 'Multi-agent chưa sẵn sàng' };
    const f = maStr(folder, 400) || settings.currentFolder();
    if (config !== undefined && config !== null) {
      if (typeof config !== 'object' || JSON.stringify(config).length > MA_CONFIG_MAX) {
        return { ok: false, code: 'bad_config', error: 'cấu hình không hợp lệ hoặc quá lớn' };
      }
    }
    const tab = maManager.create({ folder: f, config: config || null, title: maStr(title, 80) });
    emitTabsMerged();
    return { ok: true, tab, state: maManager.state(tab.id) };
  });

  handle('ma:close', async ({ id } = {}) => {
    if (!maManager) return { ok: false, error: 'Multi-agent chưa sẵn sàng' };
    const t = maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab', error: 'không thấy tab Multi-agent' };
    const fallbackFolder = t.folder || settings.currentFolder();
    const ok = await maManager.close(t.id);
    if (!maManager.ids().length) {
      maManager.activeId = null;
      if (manager.list().length === 0) {
        await manager.createExclusive({ folder: fallbackFolder, activate: true });
      } else if (!manager.activeId) {
        manager.focus(manager.list()[0].id);
      }
    }
    emitTabsMerged();
    return { ok };
  });

  handle('ma:focus', ({ id } = {}) => {
    if (!maManager) return { ok: false, error: 'Multi-agent chưa sẵn sàng' };
    const t = maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab' };
    maManager.focus(t.id);
    emitTabsMerged();
    return { ok: true, state: maManager.state(t.id) };
  });

  handle('ma:rename', ({ id, title } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab' };
    const ok = maManager.rename(t.id, maStr(title, 80));
    emitTabsMerged();
    return { ok };
  });

  handle('ma:get', ({ id } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab' };
    return { ok: true, state: maManager.state(t.id) };
  });

  // Phần C: màn hình TUI thật của một agent (chỉ đọc, không phải tab thường).
  handle('ma:term-snapshot', ({ id, agentId } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab', error: 'không có tab này' };
    if (typeof agentId !== 'string' || !agentId) return { ok: false, code: 'bad_agent' };
    return maManager.termSnapshot(t.id, agentId);
  });

  handle('ma:configure', ({ id, config } = {}) => {    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab' };
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return { ok: false, code: 'bad_config', error: 'cấu hình phải là object' };
    }
    if (JSON.stringify(config).length > MA_CONFIG_MAX) {
      return { ok: false, code: 'config_too_large', error: `cấu hình vượt ${MA_CONFIG_MAX} byte` };
    }
    const res = maManager.configure(t.id, config);
    emitTabsMerged();
    return res;
  });

  // Danh sách model cho hộp cấu hình agent: CHỈ đọc FreePi inference API (cần khoá,
  // không cần tab nào). Mục 3.2: KHÔNG còn nhánh lui sang tab thường + menu /model —
  // lỗi thì trả mã + thông điệp rõ để UI báo, không im lặng và không bịa danh sách.
  handle('ma:catalog', async ({ force } = {}) => {
    // Thứ tự nguồn: gateway /client-version (đủ catalog, không cần khoá) → API key
    // "FreePi inference API" (nếu người dùng đã nhập) → báo lỗi rõ ràng.
    // Trước đây chỉ có đường thứ hai nên máy chưa nhập khoá đúng chỗ thì tab MA
    // KHÔNG chọn được model nào ("chưa nhập khoá FreePi …").
    const gw = await freepiCatalog.getCatalog({ force: force === true }).catch(err => ({
      ok: false, models: [], total: 0, source: 'none', stale: true,
      code: 'crash', error: String((err && err.message) || err)
    }));
    if (gw && gw.ok && gw.models && gw.models.length) {
      if (maManager) maManager.setCatalog(gw.models.map(m => `${m.provider}/${m.id}`));
      return {
        ok: true,
        source: 'freepi-catalog',
        cacheSource: gw.source,          // 'api' = vừa gọi, 'cache' = đọc cache
        stale: !!gw.stale,
        error: gw.error || '',
        code: gw.code || '',
        notice: gw.notice || '',
        models: gw.models,
        total: gw.total || gw.models.length,
        at: gw.at || 0
      };
    }

    const cat = await freepiApi.getModels({ force: force === true }).catch(err => ({
      ok: false, models: [], refs: [], count: 0, source: 'none', stale: true,
      code: 'crash', error: String((err && err.message) || err)
    }));
    if (cat && cat.ok && cat.models && cat.models.length) {
      if (maManager) maManager.setCatalog(cat.refs && cat.refs.length ? cat.refs : cat.models.map(m => `${m.provider}/${m.id}`));
      // stale=true ⇒ đang dùng cache cũ: vẫn trả danh sách để cấu hình được, kèm banner.
      return {
        ok: true,
        source: 'freepi-api',
        cacheSource: cat.source,          // 'api' = vừa gọi, 'cache' = đọc cache
        stale: !!cat.stale,
        error: cat.error || '',
        code: cat.code || '',
        models: cat.models,
        total: cat.count || cat.models.length,
        at: cat.at || 0
      };
    }
    const code = (cat && cat.code) || 'no_catalog';
    return { ok: false, code, error: maCatalogError(cat), stale: !!(cat && cat.stale) };
  });

  handle('workspace:changes', async ({id, batch, action, index}) => {
    const tab = manager.get(id);
    const changes = tab?.changes?.get(batch);
    if (!changes || tab.mode !== 'workspace' || path.resolve(tab.folder) !== changes.folder)
      throw Error('Bản đối chiếu đã hết hạn hoặc bạn đã đổi thư mục.');
    const file = index === -1 ? changes.summary.home : changes.summary.files[index]?.name;
    if (action === 'detail') return changes.detail(file);
    if (action === 'preview' && changes.build?.ok && changes.nextProject && !changes.summary.undone)
      return require('./agent/workspace-browser').open({parent:win,show:true,folder:changes.previewFolder||path.join(changes.folder,'out')});
    if (action === 'preview') return require('./ma-results').resultAction(win, changes.preview(file), 'preview', file);
    if (action === 'undo') {
      if (tab.isBusy()) throw Error('Đợi lượt hiện tại kết thúc trước khi hoàn tác.');
      const files = changes.summary.files;
      const result = await dialog.showMessageBox(win, {
        type:'warning', buttons:['Hủy','Hoàn tác'], defaultId:0, cancelId:0,
        message:`Hoàn tác thay đổi của ${files.length} tệp?`,
        detail:files.map(f => (f.created ? 'Xóa tệp mới · ' : 'Khôi phục · ') + f.name).join('\n')
      });
      if (result.response !== 1) return {ok:true,cancelled:true};
      if (manager.get(id) !== tab || tab.isBusy() || path.resolve(tab.folder) !== changes.folder)
        throw Error('Phiên đã thay đổi. Hãy kiểm tra lại trước khi hoàn tác.');
      changes.undo();
      tab._noteMsgChange();
      return {ok:true};
    }
    throw Error('Thao tác không hợp lệ.');
  });
  handle('ma:result', ({ id, action, file }) =>
    require('./ma-results').resultAction(win, maTabOf(id), action, file));

  handle('ma:response-style', ({ id, styleId }) => {
    const tab = maTabOf(id);
    if (!tab || (styleId !== null && typeof styleId !== 'string')) return { ok: false, error: 'Không tìm thấy mẫu hoặc tab.' };
    return maManager.setResponseStyle(tab.id, styleId);
  });

  handle('ma:auto-response-style', ({ id, enabled }) => {
    const tab = maTabOf(id);
    if (!tab || typeof enabled !== 'boolean') return { ok: false, error: 'Không tìm thấy tab.' };
    return maManager.setAutoResponseStyle(tab.id, enabled);
  });

  handle('ma:start', async ({ id, goal, confirm, newProject } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab', error: 'không thấy tab Multi-agent' };
    const text = maStr(goal, 6000);
    if (!text.trim()) return { ok: false, code: 'empty_goal', error: 'chưa nhập nhiệm vụ' };
    if (t.folder && !fs.existsSync(t.folder)) {
      return { ok: false, code: 'bad_folder', error: `folder không tồn tại: ${t.folder}` };
    }
    return maManager.start(t.id, text, { newProject: newProject === true, confirm: confirm === true });
  });

  // Mục 5.1/5.2: lưu bố cục tab MA (tỉ lệ hai cột, chiều cao/thấy của MindMap, vị trí node).
  handle('ma:layout', ({ id, layout } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab' };
    const res = maManager.setLayout(t.id, layout);
    if (res && res.ok) emitTabsMerged();
    return res;
  });

  handle('ma:abort', async ({ id } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab' };
    return maManager.abort(t.id, 'người dùng bấm dừng');
  });

  handle('ma:events', ({ id, since } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab', events: [] };
    return { ok: true, events: maManager.events(t.id, Number(since) || 0) };
  });

  // T2: phiên của tab MA cho panel "Phiên gần đây" (session id của từng agent +
  // các phiên cùng folder để chọn tay) và resume một phiên cho một agent.
  handle('ma:sessions', ({ id, limit } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab', sessions: [], agents: [] };
    const res = maManager.recent(t.id, Math.min(Math.max(Number(limit) || 40, 1), 200));
    const st = maManager.state(t.id);
    // agents = phiên ĐÃ LƯU của từng agent (dùng để resume), không phải PTY đang sống.
    return { ...res, agents: (st && st.savedSessions) || [] };
  });

  handle('ma:resume-session', async ({ id, agentId, sessionId } = {}) => {
    const t = maManager && maTabOf(id);
    if (!t) return { ok: false, code: 'no_tab', error: 'không thấy tab Multi-agent' };
    const res = await maManager.resumeSession(t.id, maStr(agentId, 64), maStr(sessionId, 200));
    if (res && res.ok) emitTabsMerged();
    return res;
  });

  // Danh sách model: đọc từ menu /model của pi (đúng danh sách tài khoản đang có).
  // Cache theo lần chạy app — chỉ lần mở đầu tiên phải đi qua menu của pi.
  // Quyền hạn KHÔNG chặn việc chọn model nữa: máy chưa nhập key vẫn mở được
  // dropdown và đổi model bình thường. Key chỉ còn quyết định có hiện popup
  // mời nhận token miễn phí lúc mở app hay không (renderer lo phần đó).
  handle('model:list', async ({ id, force } = {}) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab' };
    if (!force && modelCatalog && modelCatalog.models.length) {
      return { ok: true, ...modelCatalog, cached: true };
    }
    const res = await ensureCatalog(tab, { force: true });
    if (!res) return { ok: false, reason: 'no-menu' };
    return { ok: true, ...res };
  });

  // Đổi model của tab: /model provider/id
  handle('model:set', async ({ id, ref }) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab' };
    if (!ref || typeof ref !== 'string') return { ok: false, reason: 'empty' };
    const want = ref.trim();
    let res = await tab.setModel(want);
    // Không thấy dòng trong picker thường là do danh sách model đang giữ còn thiếu:
    // đọc lại một lần (bỏ cache) rồi thử tiếp, thay vì báo lỗi luôn.
    if (res && res.ok === false && (res.reason === 'no-match' || res.reason === 'not-found')) {
      cli.log('model:set: không thấy', want, '— đọc lại danh sách model rồi thử lại');
      modelCatalog = null;
      const cat = await ensureCatalog(tab, { force: true });
      const has = cat && cat.models.some(m => `${m.provider}/${m.id}`.toLowerCase() === want.toLowerCase());
      if (has) res = await tab.setModel(want);
    }
    // Chip model trên header lấy từ đây; JSONL sẽ sửa lại nếu pi báo khác.
    if (res && res.ok) {
      if (tab.mode === 'workspace') { syncWorkspaceStyle(tab); emitTabsMerged(); }
      sendTo('chat:update', { id: tab.id, messages: tab.messages, model: tab.model, title: tab.title });
    }
    return res;
  });

  // ---------------------------------------------------------- mức suy nghĩ (thinking/effort)
  //
  // Nhãn "Effort" hay "Thinking" tuỳ dạng dây của model (xem model-caps.js).
  // Danh sách mức THẬT luôn hỏi pi, vì khai báo trong models.json chỉ là dự đoán.
  handle('thinking:caps', ({ provider, id } = {}) => ({ ok: true, caps: modelCaps.capsFor(provider, id) }));

  // Ref của tab để tra năng lực suy nghĩ. tab.model có thể rỗng (phiên chưa ghi
  // model_change) và app luôn kéo tab về Particle-1, nên mặc định dùng chính ref đó
  // thay vì để chip trống.
  const THINK_DEFAULT_REF = 'free-pi/particle';
  function thinkRef(tab) {
    const ref = tab && typeof tab.model === 'string' ? tab.model : '';
    return ref.indexOf('/') > 0 ? ref : THINK_DEFAULT_REF;
  }

  // Renderer chỉ biết tab id; main tự quy ra provider/model rồi tra năng lực.
  handle('thinking:capsTab', ({ id } = {}) => {
    const tab = manager.get(activeTabId(id));
    const ref = thinkRef(tab);
    const slash = ref.indexOf('/');
    return { ok: true, ref, caps: modelCaps.capsFor(ref.slice(0, slash), ref.slice(slash + 1)) };
  });

  handle('thinking:levels', async ({ id } = {}) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab' };
    return tab.getThinkingLevels();
  });

  handle('thinking:set', async ({ id, level, persist } = {}) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab' };
    const res = await tab.setThinkingLevel(level, { persist: !!persist });
    if (res && res.ok) {
      settings.writeSettings({ thinkingLevelByModel: { ...(settings.readSettings().thinkingLevelByModel || {}), [tab.model || '']: res.level } });
      // emitTabs() mới đúng hình dạng {tabs, activeId}; gửi mảng trần là renderer xoá sạch S.tabs.
      manager.emitTabs();
    }
    return res;
  });

  handle('thinking:cycle', async ({ id } = {}) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab' };
    const res = await tab.cycleThinking();
    if (res && res.ok) manager.emitTabs();
    return res;
  });

  // Khai báo bổ sung cho MỘT model trong models.json (reasoning / api / compat),
  // rồi xoá cache năng lực để nhãn đổi ngay.
  handle('thinking:declare', ({ provider, id, patch } = {}) => {
    if (!provider || !id) return { ok: false, error: 'thiếu provider hoặc model' };
    const res = models.setModelThinking(provider, id, patch || {});
    modelCaps.invalidate();
    return { ...res, caps: modelCaps.capsFor(provider, id) };
  });

  // ---------------------------------------------------------- theme & hình nền
  handle('theme:apply', ({ name } = {}) => applyWindowTheme(String(name || 'dark')));

  // Chọn ảnh nền: COPY vào userData/backgrounds rồi mới dùng — trỏ vào file gốc thì
  // xoá/di chuyển ảnh là nền trắng vĩnh viễn.
  const BG_MAX_BYTES = 12 * 1024 * 1024;
  const BG_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

  handle('bg:choose', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Chọn ảnh nền cho khung chat',
      properties: ['openFile'],
      filters: [{ name: 'Ảnh', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }]
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, cancelled: true };
    const src = r.filePaths[0];
    const ext = path.extname(src).toLowerCase();
    if (!BG_EXT.has(ext)) return { ok: false, error: 'Định dạng không hỗ trợ (chỉ jpg/png/webp/gif).' };
    let st;
    try { st = fs.statSync(src); } catch (err) { return { ok: false, error: `Không đọc được file: ${err.message}` }; }
    if (st.size > BG_MAX_BYTES) {
      return { ok: false, error: `Ảnh ${(st.size / 1024 / 1024).toFixed(1)} MB — vượt giới hạn 12 MB. Thu nhỏ rồi thử lại.` };
    }
    try {
      const dir = path.join(app.getPath('userData'), 'backgrounds');
      fs.mkdirSync(dir, { recursive: true });
      const hash = require('node:crypto').createHash('sha1').update(fs.readFileSync(src)).digest('hex').slice(0, 12);
      const dest = path.join(dir, `bg-${hash}${ext}`);
      fs.copyFileSync(src, dest);
      const { pathToFileURL } = require('node:url');
      return { ok: true, path: dest, url: pathToFileURL(dest).href, name: path.basename(src) };
    } catch (err) {
      return { ok: false, error: `Không lưu được ảnh: ${err.message}` };
    }
  });

  // Gửi tin: chặn SỚM và báo LỖI RÕ khi không thể xếp hàng (không có tab, tab đã chết),
  // còn lại xếp hàng rồi trả kết quả thật qua chat:submit-result. Việc CHỜ UI sạch
  // (TUI vẽ xong, không picker/menu) nằm trong Tab.deliverPrompt → ensureCleanUi:
  // gửi ngay lúc tab vừa "ready" vẫn đi qua đúng cửa đó thay vì gõ mù vào ô lọc picker.
  // --- Đính kèm Tệp / Ảnh / @File dự án cho khung Chat (kiểu Cursor)
  const CHAT_IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
  const CHAT_IMG_MIME = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp'
  };
  const CHAT_MAX_IMG_BYTES = 20 * 1024 * 1024;
  const CHAT_MAX_TEXT_BYTES = 48 * 1024;

  function packChatFile(filePath, rootFolder) {
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile()) return null;
      const ext = path.extname(filePath).toLowerCase();
      const name = path.basename(filePath);
      const rel = rootFolder && filePath.toLowerCase().startsWith(String(rootFolder).toLowerCase())
        ? path.relative(rootFolder, filePath) || name
        : filePath;

      if (CHAT_IMG_EXT.has(ext)) {
        if (st.size > CHAT_MAX_IMG_BYTES) {
          return { ok: false, name, error: `Ảnh ${name} quá lớn (${(st.size / 1024 / 1024).toFixed(1)} MB > 20 MB)` };
        }
        const b64 = fs.readFileSync(filePath).toString('base64');
        const mime = CHAT_IMG_MIME[ext] || 'image/png';
        return {
          ok: true,
          kind: 'image',
          name,
          rel,
          path: filePath,
          size: st.size,
          dataUrl: `data:${mime};base64,${b64}`
        };
      }

      // Kiểm tra nhanh file nhị phân (có byte 0 trong 4KB đầu)
      const fd = fs.openSync(filePath, 'r');
      const sampleLen = Math.min(st.size, CHAT_MAX_TEXT_BYTES);
      const buf = Buffer.alloc(sampleLen);
      fs.readSync(fd, buf, 0, sampleLen, 0);
      fs.closeSync(fd);
      const isBinary = buf.subarray(0, Math.min(sampleLen, 4096)).includes(0);

      return {
        ok: true,
        kind: 'file',
        name,
        rel,
        path: filePath,
        size: st.size,
        binary: isBinary,
        truncated: st.size > CHAT_MAX_TEXT_BYTES,
        content: isBinary ? '' : buf.toString('utf8')
      };
    } catch (err) {
      return { ok: false, name: path.basename(String(filePath || '')), error: err.message };
    }
  }

  function folderOfAnyTab(id) {
    const tid = id || activeTabId(id);
    const t = (tid && manager && manager.get(tid)) || (tid && maManager && maManager.get(tid));
    return (t && t.folder) || settings.currentFolder();
  }

  handle('chat:pick-files', async ({ id, mode = 'all' } = {}) => {
    const rootFolder = folderOfAnyTab(id);
    const filters = mode === 'image'
      ? [{ name: 'Hình ảnh (chọn được nhiều ảnh)', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }]
      : [
          { name: 'Tất cả tệp & Hình ảnh', extensions: ['*'] },
          { name: 'Hình ảnh', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
          { name: 'Mã nguồn & Tài liệu', extensions: ['js', 'ts', 'tsx', 'jsx', 'py', 'json', 'md', 'txt', 'html', 'css', 'csv', 'yml', 'yaml', 'sql', 'sh', 'ps1'] }
        ];
    const r = await dialog.showOpenDialog(win, {
      title: mode === 'image' ? 'Chọn một hoặc nhiều hình ảnh (giữ Ctrl / Shift)' : 'Đính kèm tệp hoặc hình ảnh',
      defaultPath: rootFolder && fs.existsSync(rootFolder) ? rootFolder : undefined,
      properties: ['openFile', 'multiSelections'],
      filters
    });
    if (r.canceled || !Array.isArray(r.filePaths) || !r.filePaths.length) {
      return { ok: false, cancelled: true };
    }
    const items = r.filePaths.slice(0, 24).map(p => packChatFile(p, rootFolder)).filter(Boolean);
    return { ok: true, items };
  });

  handle('chat:read-paths', async ({ id, paths = [] } = {}) => {
    const rootFolder = folderOfAnyTab(id);
    const items = (Array.isArray(paths) ? paths : [])
      .slice(0, 24)
      .map(p => (typeof p === 'string' && p ? packChatFile(p, rootFolder) : null))
      .filter(Boolean);
    return { ok: true, items };
  });

  handle('chat:workspace-files', async ({ id } = {}) => {
    if (manager.get(activeTabId(id))?.mode === 'ask') return { ok: true, folder: '', files: [] };
    const rootFolder = folderOfAnyTab(id);
    if (!rootFolder || !fs.existsSync(rootFolder)) return { ok: true, folder: '', files: [] };
    const SKIP = new Set(['node_modules', '.git', 'dist', 'vendor', '.next', 'build', 'out', '__pycache__', '.venv']);
    const SKIP_EXT = new Set([
      '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf',
      '.zip', '.rar', '.7z', '.tar', '.gz', '.exe', '.dll', '.msi',
      '.bin', '.iso', '.mp4', '.mp3', '.wav', '.avi', '.mov', '.mkv',
      '.woff', '.woff2', '.ttf', '.eot', '.asar', '.sqlite', '.db'
    ]);
    const out = [];
    function walk(dir, depth) {
      if (out.length >= 180 || depth > 4) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (out.length >= 180) break;
        if (ent.name.startsWith('.') && ent.name !== '.env.example') continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (!SKIP.has(ent.name)) walk(full, depth + 1);
        } else if (ent.isFile()) {
          const ext = path.extname(ent.name).toLowerCase();
          if (SKIP_EXT.has(ext)) continue;
          out.push({
            name: ent.name,
            rel: path.relative(rootFolder, full).replace(/\\/g, '/'),
            path: full
          });
        }
      }
    }
    walk(rootFolder, 0);
    return { ok: true, folder: rootFolder, files: out };
  });

  handle('chat:save-pasted-image', async ({ id, dataUrl, name } = {}) => {
    try {
      const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i.exec(String(dataUrl || ''));
      if (!m) return { ok: false, error: 'Định dạng ảnh không hợp lệ' };
      const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
      const buf = Buffer.from(m[2], 'base64');
      const dir = path.join(app.getPath('userData'), 'pasted-images');
      fs.mkdirSync(dir, { recursive: true });
      const base = String(name || `paste-${Date.now()}.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_');
      const file = path.join(dir, `${Date.now()}-${base}`);
      fs.writeFileSync(file, buf);
      const rootFolder = folderOfAnyTab(id);
      return {
        ok: true,
        path: file,
        rel: rootFolder ? path.relative(rootFolder, file).replace(/\\/g, '/') : base,
        size: buf.length
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  handle('chat:submit', ({ id, text, attachments }) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab', error: 'Không có tab nào đang mở để gửi tin.' };
    const cleanText = typeof text === 'string' ? text : '';
    const atts = Array.isArray(attachments) ? attachments : [];
    if (!cleanText.trim() && !atts.length) return { ok: false, reason: 'empty', error: 'Tin nhắn trống.' };
    if (tab.status === 'exited' || tab.status === 'error' || !tab.helper) {
      return { ok: false, reason: 'tab-dead', error: 'Dominus trong tab này đã kết thúc — bấm ↻ để khởi động lại rồi gửi lại.' };
    }
    const waiting = tab.isBusy();
    const callPrompt = typeof tab.isApi === 'function' && tab.isApi()
      ? tab.prompt(cleanText, atts)
      : tab.prompt(cleanText);
    callPrompt
      .then(res => {
        cli.log(`tab ${tab.id.slice(0, 8)} kết quả gửi tin:`, JSON.stringify(res));
        saveTabState();
        emitTabsMerged();
        sendTo('chat:submit-result', { id: tab.id, ...res, text: cleanText });
      })
      .catch(err => {
        const error = String((err && err.message) || err);
        cli.log(`tab ${tab.id.slice(0, 8)} lỗi khi gửi tin:`, error);
        sendTo('chat:submit-result', { id: tab.id, ok: false, reason: 'error', error, text: cleanText });
      });
    return { ok: true, queued: waiting };
  });

  // Y1 — Dừng LƯỢT đang chạy nhưng GIỮ tab (khác chat:stop/restartTab). Người dùng bấm
  // khi agent chạy vòng tool quá lâu; sau đó vẫn chat tiếp được ngay.
  handle('chat:stop', ({ id } = {}) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab' };
    if (typeof tab.abortTurn !== 'function') return { ok: false, reason: 'not-api-tab' };
    const was = tab.abortTurn();
    cli.log(`tab ${tab.id.slice(0, 8)} dừng lượt:`, was ? 'có lượt đang chạy' : 'không có lượt nào');
    // Đẩy trạng thái mới (busy=false sau khi lượt kết thúc, nhưng phát ngay để UI gỡ nút).
    emitTabsMerged();
    return { ok: true, wasBusy: !!was };
  });

  // Người dùng bấm "Tiếp tục" trong banner sau khi gateway tự đổi model (model-guard.js).
  // Xoá dấu tạm dừng để gửi tin được trở lại, rồi báo renderer gỡ banner.
  handle('chat:resume-swap', ({ id }) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab' };
    const was = tab.swap ? { ...tab.swap } : null;
    if (!tab.resumeAfterSwap()) return { ok: false, reason: 'not-paused' };
    sendTo('chat:swap-cleared', { id: tab.id, swap: was });
    // Chip/đanh tab lấy cờ swap từ tabs:update ⇒ phải phát lại sau khi gỡ.
    emitTabsMerged();
    return { ok: true };
  });

  handle('chat:messages', ({ id }) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return [];
    // Đọc thêm phần mới rồi tự phát chat:update — nếu không, lần đọc này "ăn"
    // mất phần tăng trưởng và renderer không bao giờ được vẽ tin đó.
    const grew = tab.pollSession();
    if (grew) sendTo('chat:update', { id: tab.id, messages: tab.messages, model: tab.model, title: tab.title });
    return tab.messages;
  });

  // ---------------------------------------------------------------- đồ thị tri thức
  //
  // Dữ liệu nằm ở <userData>/graphs/<tabId>/graph.json (mỗi tab một thư mục ⇒ cách ly).
  // Đọc/duyệt là JS thuần (agent/graph.js); chỉ graph:build mới chạy graphify (Python).
  const building = new Map();          // tabId → Promise (chống bấm 2 lần)

  // Lấy tab cho đồ thị: tab thường trong manager, tab Multi-agent trong maManager.
  // Trả { tab, dir, kind, folder } để IPC graph:* xài chung.
  function graphTabOf(id) {
    const tid = activeTabId(id);
    const cli = manager.get(tid);
    if (cli && cli.graphDir) return { tab: cli, dir: cli.graphDir, folder: cli.folder, kind: 'cli' };
    if (maManager) {
      const ma = maManager.get(tid);
      if (ma) {
        const dir = path.join(app.getPath('userData'), 'graphs', String(ma.id));
        return { tab: ma, refId: ma.id, dir, folder: ma.folder, kind: 'ma' };
      }
    }
    return null;
  }

  handle('graph:status', ({ id } = {}) => {
    const t0 = graphTabOf(id);
    if (!t0) return { ok: false, error: 'Tab không tồn tại' };
    const dir = t0.dir;
    const py = graph.detectPython({
      resourcesPath: process.resourcesPath,
      pythonPath: String(settings.readSettings().pythonPath || '')
    });
    const has = graph.hasGraph(dir);
    let g = null;
    if (has) g = graph.loadGraph(dir);
    const fresh = has ? graph.ensureFresh({ folder: t0.folder, dir }) : { needed: true, reason: 'no-graph' };
    return {
      ok: true,
      dir,
      kind: t0.kind,
      hasGraph: !!g,
      nodes: g ? g.nodes.length : 0,
      edges: g ? g.links.length : 0,
      communities: g ? g.communities : 0,
      builtAt: g ? g.at : 0,
      stale: !!fresh.needed,
      reason: fresh.reason,
      python: !!py,
      pythonLabel: py ? py.label : '',
      pythonError: py ? '' : 'Không tìm thấy graphify (cần Python 3.12 + `pip install graphifyy`).'
    };
  });

  handle('graph:data', ({ id } = {}) => {
    const t0 = graphTabOf(id);
    if (!t0) return { ok: false, reason: 'Tab không tồn tại' };
    return graph.readForUi(t0.dir);
  });

  handle('graph:build', async ({ id, force } = {}) => {
    const t0 = graphTabOf(id);
    if (!t0) return { ok: false, error: 'Tab không tồn tại' };
    const refId = t0.refId || t0.tab.id;
    if (building.has(refId)) return building.get(refId);
    const job = (async () => {
      const r = await graph.build({
        folder: t0.folder,
        dir: t0.dir,
        force: !!force,
        onLog: line => sendTo('graph:log', { id: refId, line: String(line).slice(0, 400) })
      });
      if (r.ok) sendTo('graph:data', { id: refId, payload: graph.readForUi(t0.dir) });
      return r;
    })();
    building.set(refId, job);
    try { return await job; } finally { building.delete(refId); }
  });

  handle('term:write', ({ id, data }) => {
    const tab = manager.get(activeTabId(id));
    if (tab && typeof data === 'string') tab.write(data);
    return { ok: true };
  });

  handle('folder:choose', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Chọn thư mục làm việc cho Dominus',
      properties: ['openDirectory'],
      defaultPath: settings.currentFolder()
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    settings.writeSettings({ folder: r.filePaths[0] });
    settings.pushRecentFolder(r.filePaths[0]);
    return { ok: true, folder: r.filePaths[0], recentFolders: settings.recentFolders() };
  });

  // Đổi trực tiếp thư mục làm việc (workspace) cho tab đang mở (hỗ trợ cả Chat lẫn Multi-agent)
  handle('folder:set', ({ id, folder } = {}) => {
    const dir = typeof folder === 'string' ? folder.trim() : '';
    if (!dir) return { ok: false, error: 'Chưa chọn thư mục.' };
    try {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        return { ok: false, error: `Thư mục không tồn tại: ${dir}` };
      }
    } catch {
      return { ok: false, error: `Không truy cập được thư mục: ${dir}` };
    }

    settings.writeSettings({ folder: dir });
    settings.pushRecentFolder(dir);

    const ma = maTabOf(id);
    if (ma && (!id || ma.id === id)) {
      const r = maManager.setFolder(ma.id, dir);
      if (!r || !r.ok) return r || { ok: false, error: 'Không đổi được thư mục cho Multi-agent.' };
      emitTabsMerged();
      return { ok: true, kind: 'multiagent', folder: dir, state: r.state };
    }

    const tab = manager.get(activeTabId(id));
    if (tab && typeof tab.setFolder === 'function') {
      const r = tab.setFolder(dir);
      if (!r || !r.ok) return r || { ok: false, error: 'Không đổi được thư mục cho tab Chat.' };
      emitTabsMerged();
      return { ok: true, kind: 'chat', folder: dir, tab: tab.summary() };
    }

    return { ok: false, error: 'Không tìm thấy tab đang mở để đổi thư mục.' };
  });

  handle('folder:recent', () => ({ ok: true, folders: settings.recentFolders(), current: settings.currentFolder() }));

  handle('sessions:recent', ({ folder, allFolders } = {}) => {
    const f = typeof folder === 'string' && folder ? folder : settings.currentFolder();
    try { return { ok: true, folder: f, sessions: logs.recentSessions(f, 60, { allFolders: allFolders !== false }) }; }
    catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });

  handle('sessions:delete', ({ sessionId, folder } = {}) => {
    try { return { ok: logs.deleteSession(String(sessionId || ''), typeof folder === 'string' ? folder : '') }; }
    catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });

  handle('providers:list', () => ({ ok: true, ...models.listProviders() }));
  // Khoá thật — CHỈ lấy khi người dùng bấm "Xem" trong hộp thoại (không nhét vào
  // providers:list để mở hộp thoại không phải lúc rải khoá ra DOM/ảnh chụp màn hình).
  handle('providers:key', ({ id }) => models.providerKey(id));
  handle('providers:probe', ({ baseUrl, key, quick }) => models.probeEndpoint(baseUrl, key, { quick: quick === true }));
  handle('providers:save', async (payload) => {
    const res = models.saveProvider(payload);
    modelCatalog = null;          // danh sách model có thể đã đổi
    if (res && res.ok) warmCatalog({ force: true }).catch(() => null);
    return res;
  });
  handle('providers:remove', ({ id }) => {
    const res = models.removeProvider(id);
    modelCatalog = null;
    return res;
  });
  // Số dư token của các endpoint tự thêm (Fosta: GET /usage; Bansos: /dashboard/billing/*).
  // Đọc song song, gọi sau khi thêm provider và theo chu kỳ để footer luôn mới.
  handle('providers:usage', async () => {
    const { providers } = models.listProviders();
    const withKey = providers.filter(p => !p.reserved && p.hasKey);
    const rows = await Promise.all(
      withKey.map(async p => {
        const raw = models.readModels().data.providers[p.id] || {};
        const u = await models.readUsage(raw);
        // Số dư vượt trần đang khai = tuần mới hoặc vừa nhận bonus → nâng trần.
        if (u && u.ok && u.billing && u.quota && u.quota.limit > (Number(raw.quotaCeiling) || 0)) {
          models.setQuotaCeiling(p.id, u.quota.limit);
        }
        return { id: p.id, name: p.name, ...u };
      })
    );
    return { ok: true, providers: rows.filter(row=>!row.skipped) };
  });

  // Số liệu tài khoản free-pi (credits hôm nay, token, request) — nguồn: /me/stats.
  handle('freepi:stats', (payload) => stats.read(payload || {}));

  handle('catalog:get', () => ({ ok: true, ...catalogWarm }));
  handle('catalog:warm', async ({ restart = false, id } = {}) => {
    const r = await warmCatalog({ force: true });
    if (restart) {      const tabId = (id && manager && manager.get(id)) ? id : (manager && manager.activeId) || null;
      if (tabId) {
        const tab = manager.get(tabId);
        if (tab) defaultRestarts.delete(tab);       // cho phép chuỗi thử lại mới
        manager.restart(tabId, { fresh: tab ? tab.userCount() === 0 : false });
        cli.log('catalog: người dùng bấm tải lại — khởi động lại tab', tabId, JSON.stringify(r));
      }
    }
    return { ok: true, ...r, restarted: !!restart };
  });

  // -------------------------------------------- FreePi inference API (catalog model)
  //
  // Khoá chỉ đọc/ghi trong userData/freepi-api.json (quyền 600) qua freepi-api.js.
  // IPC chỉ trả bản CHE — renderer không bao giờ nhận khoá thô, và mã đóng gói
  // không chứa khoá nào.
  handle('freepi:keyGet', () => freepiApi.keyState());

  // Thử một khoá (chưa lưu): gọi đúng MỘT lần GET /models.
  handle('freepi:keyTest', async ({ key } = {}) => freepiApi.validateKey(key || '').catch(err => ({
    ok: false, code: 'crash', error: String((err && err.message) || err)
  })));

  handle('freepi:keySet', async ({ key } = {}) => {
    const saved = freepiApi.saveKey(key);
    if (!saved.ok) return saved;
    // Lưu xong thì thử luôn bằng đúng khoá đó: người dùng biết ngay key sống/không.
    const test = await freepiApi.validateKey(key).catch(err => ({ ok: false, code: 'crash', error: String((err && err.message) || err) }));
    modelCatalog = null;                     // danh sách model có thể đã đổi
    if (test.ok) {
      const cat = await freepiApi.getModels({ force: true });
      if (cat.ok) {
        modelCatalog = {
          models: cat.models, total: cat.count, complete: true, source: 'freepi-api',
          cacheSource: cat.source, stale: !!cat.stale, error: cat.error || '', code: cat.code || '', at: cat.at
        };
        if (maManager) maManager.setCatalog(cat.refs);
        sendTo('catalog:freepi', catalogStateOf());
      }
    }
    cli.log('freepi api: ' + (test.ok ? `đã lưu khoá, API trả ${test.count} model` : `đã lưu khoá nhưng API lỗi — ${test.error}`));
    return { ok: true, masked: saved.masked, file: saved.file, tested: test };
  });

  handle('freepi:keyClear', () => {
    const r = freepiApi.clearKey();
    modelCatalog = null;
    if (maManager) maManager.setCatalog([]);
    cli.log('freepi api: đã xoá khoá trong userData');
    return r;
  });

  // Renderer xin catalog: đọc cache (TTL), force=true thì gọi API. Trả model đã chuẩn
  // hoá + refs + cờ stale/error để UI vẽ banner khi đang dùng cache cũ.
  handle('freepi:models', async ({ force } = {}) => {
    const cat = await freepiApi.getModels({ force: force === true }).catch(err => ({
      ok: false, models: [], refs: [], count: 0, source: 'none', stale: true,
      code: 'crash', error: String((err && err.message) || err)
    }));
    if (cat.ok) {
      if (!modelCatalog || modelCatalog.source !== 'freepi-api' || force) {
        modelCatalog = {
          models: cat.models, total: cat.count, complete: true, source: 'freepi-api',
          cacheSource: cat.source, stale: !!cat.stale, error: cat.error || '', code: cat.code || '', at: cat.at
        };
        if (maManager) maManager.setCatalog(cat.refs);
        sendTo('catalog:freepi', catalogStateOf());
      }
    }
    return cat;
  });

  handle('settings:get', () => ({ ok: true, settings: settings.readSettings() }));
  handle('settings:set', (patch) => {
    const res = { ok: true, settings: settings.writeSettings(patch || {}) };
    // Đổi "chế độ chat" (api ⇄ cli) có hiệu lực ngay với tab TẠO SAU: tab đang mở
    // giữ nguyên đường đang chạy (đổi giữa chừng sẽ làm mất lịch sử của tab đó).
    if (patch && 'chatMode' in patch && manager) {
      const mode = manager.setChatMode(String(patch.chatMode || 'cli'));
      res.chatMode = mode;
      cli.log('chế độ chat đổi sang:', mode);
    }
    // Nhịp và trần chờ hàng đợi là cấu hình của proxy → áp lại ngay, không cần khởi động app.
    return res;
  });

  // ------------------------------------------------------------ Ultimate Retry

  // Bật/tắt tính năng tự gửi lại khi lỗi TẠM THỜI (stream đứt/timeout, 503 hàng đợi,
  // mất mạng). Lưu vào settings và áp NGAY cho mọi tab đang mở — không cần khởi
  // động lại tab (người dùng đang cần nó giữa một nhiệm vụ dài).
  // Số lần retry do NGƯỜI DÙNG đặt (menu hỏi khi bấm); -1 = gửi lại vô hạn.
  const retryMaxOf = s => {
    const n = Math.trunc(Number(s && s.ultimateRetryMax));
    if (!Number.isFinite(n)) return 5;
    return n < 0 ? -1 : Math.max(1, n);
  };

  handle('retry:get', () => {
    const s = settings.readSettings();
    return { ok: true, on: s.ultimateRetry === true, max: retryMaxOf(s) };
  });

  handle('retry:apply', ({ on, max } = {}) => {
    const patch = { ultimateRetry: !!on };
    // `max` chỉ ghi khi client gửi lên; bỏ trống thì giữ giá trị đang lưu.
    if (max !== undefined && max !== null && String(max).trim() !== '') {
      const n = Math.trunc(Number(max));
      if (!Number.isFinite(n)) return { ok: false, error: 'Số lần retry không hợp lệ.', on: !!on, max: retryMaxOf(settings.readSettings()) };
      patch.ultimateRetryMax = n < 0 ? -1 : Math.max(1, n);
    }
    settings.writeSettings(patch);
    const eff = retryMaxOf(settings.readSettings());
    let applied = 0;
    // manager.list() chỉ trả SUMMARY (object thường, không có method) — phải lấy tab
    // thật qua instances(), nếu không setUltimateRetry không bao giờ được gọi.
    for (const t of (manager ? manager.instances() : [])) {
      if (t && typeof t.setUltimateRetry === 'function') { t.setUltimateRetry(!!on, eff); applied++; }
    }
    cli.log(`Ultimate Retry: ${on ? `BẬT (${eff < 0 ? 'vô hạn' : eff + ' lần'})` : 'TẮT'} — áp cho ${applied} tab`);
    return { ok: true, on: !!on, max: eff };
  });

  // ------------------------------------------------------------ quyền hạn

  handle('license:get', () => ({ ok: true, ...license.current() }));

  handle('license:set', ({ key } = {}) => {
    const res = license.applyKey(key);
    if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'Key sai' };
    // Đổi quyền hạn thì phải nạp lại app để menu model hiện/ẩn đúng ngay từ đầu.
    cli.log('quyền hạn: nhận key, hẹn khởi động lại app');
    setTimeout(() => relaunchApp(), 600);
    return res;
  });

  // ------------------------------------------------------------ jailbreak

  handle('jailbreak:list', () => ({
    ok: true,
    dir: jail.dir(),
    defaultName: jail.DEFAULT_NAME,
    items: jail.list().map(x => ({ name: x.name, size: x.size, mtime: x.mtime }))
  }));

  handle('jailbreak:openFolder', async () => {
    const d = jail.dir();
    if (!d) return { ok: false, error: 'Chưa có thư mục prompt' };
    const err = await shell.openPath(d);
    return err ? { ok: false, error: err, dir: d } : { ok: true, dir: d };
  });

  // Trạng thái áp dụng phong cách của tab hiện tại — mở cho mọi model.
  handle('jailbreak:state', ({ id } = {}) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) {
      const maTab = maTabOf(id);
      if (maTab) {
        return {
          ok: false,
          reason: 'multiagent',
          activeStyle: maTab.responseStyle ? maTab.responseStyle.name : null
        };
      }
      return { ok: false, reason: 'no-tab' };
    }
    if (tab.mode === 'workspace' && !tab.isBusy()) {
      syncWorkspaceStyle(tab);
      emitTabsMerged();
    }
    const label = tab.modelLabel();
    return {
      ok: true,
      model: tab.model || '',
      label,
      eligible: jailEligible(tab, label),
      busy: tab.isBusy(),
      sessionId: tab.sessionId || null,
      activeStyle: tab.responseStyle ? tab.responseStyle.name : null,
      styleScope: tab.styleScope,
      styleMissing: tab.styleMissing,
      jailbroken: false
    };
  });

  // Danh sách toàn bộ ref model khả dụng (catalog + BYO providers) để bộ nhận diện phong cách chọn đúng model đích.
  function allKnownModelRefs() {
    const set = new Set();
    const cat = modelCatalog;
    for (const m of (cat && Array.isArray(cat.models) ? cat.models : [])) {
      if (m && m.provider && m.id) set.add(`${m.provider}/${m.id}`);
    }
    try {
      for (const p of (models.listProviders().providers || [])) {
        for (const m of (p.models || [])) {
          if (m && m.id) set.add(`${p.id}/${m.id}`);
        }
      }
    } catch {}
    return [...set];
  }

  // Nhập một hoặc nhiều tệp (.txt / .md / .prompt) vào thư mục phong cách & tự nhận diện model ngay lập tức
  function importStyleFiles(filePaths) {
    const dir = jail.dir();
    if (!dir) return { ok: false, error: 'Chưa có thư mục lưu phong cách.' };
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    const refs = allKnownModelRefs();
    const imported = [];
    const errors = [];
    for (const srcRaw of (Array.isArray(filePaths) ? filePaths : [])) {
      const src = String(srcRaw || '').trim();
      if (!src) continue;
      try {
        const st = fs.statSync(src);
        if (!st.isFile()) { errors.push(`${path.basename(src)}: không phải tệp`); continue; }
        if (st.size > jail.MAX_BYTES) { errors.push(`${path.basename(src)}: vượt quá giới hạn 200 KB`); continue; }
        const text = fs.readFileSync(src, 'utf8');
        if (!text.trim() || text.includes('\0')) { errors.push(`${path.basename(src)}: cần tệp văn bản có nội dung`); continue; }
        const baseName = path.basename(src, path.extname(src)).replace(/[<>:"/\\|?*]+/g, ' ').trim();
        if (!baseName) continue;
        const destFile = path.join(dir, `${baseName}.txt`);
        if (path.resolve(src) !== path.resolve(destFile)) {
          fs.writeFileSync(destFile, text, 'utf8');
        }
        const detected = style.detectModelForStyle(baseName, text, refs);
        imported.push({ name: baseName, size: Buffer.byteLength(text, 'utf8'), detected });
      } catch (err) {
        errors.push(`${path.basename(src)}: ${(err && err.message) || 'lỗi đọc tệp'}`);
      }
    }
    if (!imported.length && errors.length) return { ok: false, error: errors[0], errors };
    if (imported.length) refreshWorkspaceStyles();
    return { ok: true, imported, errors };
  }

  // Áp dụng (hoặc gỡ) phong cách trực tiếp vào systemPrompt của phiên Chat hiện tại
  // — nếu tệp phong cách nhận diện được model đích & autoSwitchModel bật, tự chuyển sang model đó luôn trong 1 bấm!
  handle('jailbreak:run', async ({ id, name, autoSwitchModel, scope, model } = {}) => {
    const tab = manager.get(activeTabId(id));
    if (!tab) return { ok: false, reason: 'no-tab' };
    if (tab.isBusy()) {
      return { ok: false, reason: 'busy', error: 'Chat đang xử lý lượt trước. Chờ lượt đó kết thúc rồi áp dụng mẫu.' };
    }

    const wantName = String(name || '').trim();
    if (tab.mode === 'workspace') {
      if (model && model !== tab.model) return { ok: false, error: 'Model vừa đổi. Hãy mở lại Phong cách.' };
      const choice = scope || (wantName ? 'model' : 'off');
      if (!['model','all','auto','off'].includes(choice)) return { ok: false, error: 'Phạm vi không hợp lệ.' };
      const key = String(tab.model || '').toLowerCase();
      const pins = { ...settings.readSettings().workspaceStyle?.pins };
      const pref = { scope: choice === 'model' ? 'auto' : choice, pins };
      if (choice === 'model' || choice === 'all') {
        const selected = readChatStyle(wantName);
        if (!selected.ok || !selected.text?.trim()) return { ok: false, error: selected.error || 'Mẫu trống.' };
        if (choice === 'model') pins[key] = selected.name;
        else pref.name = selected.name;
      } else if (choice === 'auto') delete pins[key];
      settings.writeSettings({ workspaceStyle: pref });
      if (JSON.stringify(settings.readSettings().workspaceStyle) !== JSON.stringify(pref)) {
        return { ok: false, error: 'Không lưu được phong cách Workspace.' };
      }
      refreshWorkspaceStyles();
      saveTabState();
      return { ok: true, name: tab.responseStyle?.name || '', scope: tab.styleScope, applied: 'system' };
    }
    if (!wantName) {
      if (typeof tab.setResponseStyle === 'function') tab.setResponseStyle(null);
      saveTabState();
      emitTabsMerged();
      return { ok: true, cleared: true, name: '', sessionId: tab.sessionId };
    }

    const selected = readChatStyle(wantName);
    if (!selected.ok) return selected;
    const { name: styleName, text: styleText } = selected;

    // Tự nhận diện & chuyển sang model đích nếu tệp phong cách dành cho model cụ thể (vd: geminineon → gemini-4-neon)
    let switchedModel = '';
    let detected = style.detectModelForStyle(styleName, styleText, allKnownModelRefs());
    if (autoSwitchModel !== false && detected.modelRef && detected.modelRef !== tab.model && typeof tab.setModel === 'function') {
      try {
        const sw = await tab.setModel(detected.modelRef);
        if (sw && sw.ok !== false) switchedModel = detected.modelRef;
      } catch {}
    }

    if (typeof tab.setResponseStyle === 'function') {
      tab.setResponseStyle({ name: styleName, text: styleText });
      saveTabState();
      emitTabsMerged();
      return {
        ok: true,
        name: styleName,
        applied: 'system',
        switchedModel,
        detected,
        sessionId: tab.sessionId
      };
    }

    // Fallback cho tab CLI cũ (nếu còn)
    const sent = await tab.prompt(styleText);
    if (!sent || sent.ok === false) {
      return { ok: false, error: sent?.error || 'Không gửi được mẫu phong cách.' };
    }
    tab.pollSession();
    sendTo('chat:update', { id: tab.id, messages: tab.messages, model: tab.model, title: tab.title });
    return { ok: true, name: styleName, switchedModel, detected, sessionId: tab.sessionId };
  });

  // ------------------------------------------------------------ phong cách jailbreak

  // Schema + hai bản có sẵn. Renderer vẽ form từ đây nên không có field nào bị
  // khai báo hai lần (một ở main, một ở HTML).
  handle('style:schema', () => ({
    ok: true, ...style.meta(), groups: style.SCHEMA, traits: style.TRAITS,
    builtins: style.BUILTINS.map(b => ({
      id: b.id, name: b.name, label: b.label, locked: true, values: b.values,
      bytes: Buffer.byteLength(style.canonOf(b), 'utf8')
    }))
  }));

  // Danh sách bản của người dùng + tự nhận diện model cho từng tệp đã nhập.
  handle('style:list', () => {
    const heal = style.healBuiltins();
    const styles = style.listStyles();
    const refs = allKnownModelRefs();
    const known = new Set([...style.BUILTINS, ...styles].map(item => item.name.toLowerCase()));
    const imported = jail.list().filter(item => !known.has(item.name.toLowerCase()))
      .map(item => {
        let head = '';
        try { head = fs.readFileSync(item.file, 'utf8').slice(0, 1800); } catch {}
        const detected = style.detectModelForStyle(item.name, head, refs);
        return { name: item.name, size: item.size, detected };
      });
    return { ok: true, styles, imported, heal };
  });

  // Nhập tệp phong cách trực tiếp bằng kéo-thả hoặc chọn file từ máy
  handle('style:import', ({ paths } = {}) => importStyleFiles(paths));
  handle('style:pickImport', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Chọn tệp phong cách (.txt, .md, .prompt)',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Tệp phong cách / Prompt', extensions: ['txt', 'md', 'prompt'] },
        { name: 'Tất cả tệp', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths.length) return { ok: true, cancelled: true, imported: [] };
    return importStyleFiles(r.filePaths);
  });

  // Mở một bản: kèm thông tin nhận diện model tự động để UI hiển thị & 1 bấm áp dụng ngay.
  handle('style:get', ({ id, imported } = {}) => {
    const refs = allKnownModelRefs();
    if (imported === true) {
      const item = jail.list().find(entry => entry.name === id);
      if (!item) return { ok: false, error: 'Không tìm thấy tệp prompt.' };
      const got = jail.read(item.file);
      if (!got.ok) return got;
      return { ...got, detected: style.detectModelForStyle(item.name, got.text, refs) };
    }
    const b = style.builtinById(id);
    if (b) {
      const text = style.canonOf(b);
      return {
        ok: true, builtin: true, id: b.id, name: b.name, base: b.id, values: b.values, text,
        bytes: Buffer.byteLength(text, 'utf8'),
        detected: style.detectModelForStyle(b.name, '', refs)
      };
    }
    const got = style.readStyle(id);
    if (!got.ok) return { ok: false, error: got.error };
    const out = style.compose(got.style.values, got.style.base);
    return {
      ok: true, builtin: false, ...got.style, text: out.text, bytes: out.bytes, report: out.report,
      detected: style.detectModelForStyle(got.style.name, out.text, refs)
    };
  });

  handle('style:preview', ({ values, base } = {}) => {
    const out = style.compose(style.normalize(values), base);
    return { ok: true, base: style.baseById(base).id, text: out.text, bytes: out.bytes, lines: out.lines, report: out.report };
  });

  handle('style:save', ({ id, name, values, base, overwrite } = {}) => {
    const result = style.saveStyle({ id, name, values, base, overwrite: !!overwrite });
    if (result.ok) refreshWorkspaceStyles();
    return result;
  });

  handle('style:delete', ({ id, removePrompt } = {}) => {
    const result = style.removeStyle({ id, removePrompt: !!removePrompt });
    if (result.ok) refreshWorkspaceStyles();
    return result;
  });

  handle('style:heal', () => ({ ok: true, ...style.healBuiltins() }));

  handle('open:external', ({ url }) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
    return { ok: true };
  });
  handle('shell:showItemInFolder', ({ target }) => {
    if (typeof target === 'string' && target) shell.showItemInFolder(target);
    return { ok: true };
  });

  // Cửa sổ Terminal tách riêng đọc màn hình của tab đang xem.
  handle('term:snapshot', () => {
    const tab = manager.active();
    return tab ? (tab.lastSnapshot || tab.snapshot()) : null;
  });

  ipcMain.on('app:quit', () => { app.quit(); });
}

// ---------------------------------------------------------------- app

app.whenReady().then(async () => {
  try { settings.migrateSettingsIfNeeded(); }
  catch (err) { dialog.showErrorBox('Dominus', err.message); app.quit(); return; }
  // Home riêng của app (agent/home.js): tạo nếu chưa có + chép models.json/AGENTS.md/
  // default-model.json từ ~/.free-pi/agent một lần, để người dùng vừa nâng cấp không
  // mất danh sách provider lẫn rule. KHÔNG chép credentials.json.
  try {
    const h = require('./agent/home').ensureHome();
    cli.log(`agent home: ${h.home}${h.copied.length ? ' · chép ' + h.copied.join(', ') : ''}`);
  } catch (err) { cli.log('agent home: lỗi', String((err && err.message) || err)); }
  // Skill mặc định: chép vào <home>/skills nếu chưa có (không ghi đè bản người dùng đã sửa).
  // Làm trước khi mở tab để prompt của tab đầu tiên đã thấy skill. Không throw.
  try {
    const s = require('./agent/skills-seed').seedDefaultSkills({ resourcesPath: process.resourcesPath });
    if (s.seeded.length) cli.log(`skills: chép ${s.seeded.join(', ')} → ${s.home}`);
  } catch (err) { cli.log('skills: seed lỗi', String((err && err.message) || err)); }
  license.beginLaunch();
  // Làm ấm catalog model NGAY, chạy song song với việc dựng cửa sổ (DNS/TLS ấm trước
  // thì picker mở nhanh hơn).
  warmCatalog().catch(() => null);
  // Khoá + cache của FreePi inference API nằm trong userData; nạp sớm để picker có
  // danh sách model ngay từ lần mở đầu (không phải chờ pi tải xong catalog).
  try {
    freepiApi.setUserDataDir(app.getPath('userData'));
    freepiCatalog.setUserDataDir(app.getPath('userData'));
    // Gateway /client-version trước (đủ 32 model, không cần khoá), rồi mới tới API key.
    freepiCatalog.getCatalog().then(g => {
      if (g.ok && !modelCatalog) {
        modelCatalog = {
          models: g.models, total: g.total, complete: true, source: 'freepi-catalog',
          cacheSource: g.source, stale: !!g.stale, error: g.error || '', code: g.code || '',
          notice: g.notice || '', at: g.at
        };
        if (maManager) maManager.setCatalog(g.models.map(m => `${m.provider}/${m.id}`));
        sendTo('catalog:freepi', catalogStateOf());
      }
      cli.log(`catalog: ${g.ok ? g.models.length + ' model (' + g.source + ')' : 'chưa có — ' + (g.code || g.error)}`);
      if (g.ok) return null;
      return freepiApi.getModels().then(c => {
        if (c.ok && !modelCatalog) {
          modelCatalog = {
            models: c.models, total: c.count, complete: true, source: 'freepi-api',
            cacheSource: c.source, stale: !!c.stale, error: c.error || '', code: c.code || '', at: c.at
          };
          if (maManager) maManager.setCatalog(c.refs);
          sendTo('catalog:freepi', catalogStateOf());
        }
        cli.log(`freepi api: ${c.ok ? c.count + ' model (' + c.source + ')' : 'chưa có catalog — ' + (c.code || c.error)}`);
      }).catch(() => null);
    }).catch(() => null);
  } catch (err) {
    cli.log('freepi api: không nạp được catalog —', String((err && err.message) || err));
  }
  // Ghi lại .txt của hai bản có sẵn nếu nội dung trên đĩa lệch bản hardcode trong
  // app.asar — làm sớm để nút 🔥 không bao giờ gửi một prompt đã bị sửa tay.
  try {
    const h = style.healBuiltins();
    if (h.fixed.length) cli.log('style: khôi phục bản có sẵn', h.fixed.map(f => `${f.name} (${f.why})`).join(' · '));
  } catch (err) { cli.log('style: heal lỗi', String((err && err.message) || err)); }

  maManager = new MultiAgentManager({
    userDataDir: app.getPath('userData'),
    // Đồ thị tri thức: mỗi tab MA một thư mục (mọi agent trong tab dùng chung).
    graphBase: path.join(app.getPath('userData'), 'graphs'),
    log: (...p) => cli.log('MA', ...p),
    // 'ma:changed' = có tab MA mới/đóng/đổi tên ⇒ vẽ lại dải tab đã gộp.
    send: (channel, payload) => {
      if (channel === 'ma:changed') { emitTabsMerged(); return; }
      sendTo(channel, payload);
    },
    persist: tabs => settings.writeSettings({ multiagentTabs: tabs })
  });
  // Danh mục model (nếu đã có) để MA kiểm ref trước khi boot.
  if (modelCatalog && Array.isArray(modelCatalog.models)) {
    maManager.setCatalog(modelCatalog.models.map(m => `${m.provider}/${m.id}`));
  }

  // Pha 3: chatMode 'api' ⇒ tab thường chạy bằng API (không PTY). Mặc định 'cli'
  // cho tới khi ổn định; đổi bằng settings:set chatMode mà KHÔNG cần khởi động lại
  // (tab mới dùng chế độ mới, tab cũ giữ nguyên).
  manager = new TabManager({
    // Mỗi tab một thư mục đồ thị riêng: <userData>/graphs/<tabId>/graph.json
    graphBase: path.join(app.getPath('userData'), 'graphs'),
    send: (channel, payload) => {
      // TabManager chỉ biết tab thường ⇒ gửi danh sách đã gộp cho renderer.
      if (channel === 'tabs:update') { emitTabsMerged(); return; }
      sendTo(channel, payload);
    },
    // Không còn tiến trình pi nào để "chết khi vừa spawn"; tab API chỉ báo trạng thái
    // xuống renderer (đã làm trong tabs.js).
    onTabExit: null
  });
  // Đọc chế độ chat từ settings một lần (tab TẠO SAU thời điểm này dùng chế độ mới).
  manager.syncWorkspaceStyle = syncWorkspaceStyle;
  manager.setChatMode(String(settings.readSettings().chatMode || 'cli'));
  manager.startPolling();
  registerIpc();
  await restoreTabs().catch(err => cli.log('khôi phục tab lỗi:', String((err && err.stack) || err)));
  createWindow();
  win.webContents.once('did-finish-load', () => {
    emitTabsMerged();
  });
});

app.on('before-quit', () => { saveTabState(); if (maManager) maManager.save(); });
app.on('window-all-closed', () => {
    if (maManager) maManager.stopAll().catch(() => {});
  if (manager) { manager.stopAll(); if (manager.pollTimer) clearInterval(manager.pollTimer); }
  for (const pid of TabManager.livePids) cli.killTree(pid);
  TabManager.livePids.clear();
  app.quit();
});
app.on('will-quit', () => {
    if (maManager) maManager.stopAll().catch(() => {});
  if (manager) manager.stopAll();
  for (const pid of TabManager.livePids) cli.killTree(pid);
  TabManager.livePids.clear();
});
// Chốt chặn cuối: app bị kill/crash vẫn không được để lại node.exe mồ côi.
process.on('exit', () => {
  // Trả baseUrl về địa chỉ thật cho MỌI provider: models.json không được trỏ vào
  // proxy khi app đã tắt (nếu không, `pi` chạy ở terminal sẽ báo ECONNREFUSED).
  try { models.repairStaleProxyPointers(); } catch {}
  if (maManager) maManager.stopAll().catch(() => {});
  if (manager) manager.stopAll();
  for (const pid of TabManager.livePids) cli.killTree(pid);
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => {
        if (maManager) maManager.stopAll().catch(() => {});
    if (manager) manager.stopAll();
    for (const pid of TabManager.livePids) cli.killTree(pid);
    process.exit(0);
  });
}
