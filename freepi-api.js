// FreePi inference API — nguồn danh sách model của GUI.
//
// Trước đây GUI đọc danh sách model bằng cách mở menu /model của pi rồi lật từng
// trang (chậm và phụ thuộc pi tải xong catalog). Module này gọi thẳng API:
//
//   GET <base>/models
//   Authorization: Bearer <key>
//
// MỌI hằng về URL/đường dẫn của API nằm ĐÚNG MỘT CHỖ trong file này (FREEPI_BASE +
// MODELS_PATH). Không nơi nào khác trong mã nguồn được viết lại chuỗi
// "inference.freepi.ai".
//
// Khoá KHÔNG hardcode: chỉ đọc từ file cấu hình trong userData, do người dùng nhập
// qua UI (Providers → FreePi inference API). Module THUẦN Node (không require
// Electron) để test được bằng `node test-freepi-api.js` với fetch giả.
//
// Nguyên tắc khi API lỗi: dùng cache cũ (in-memory + file) và trả `stale=true` +
// `error` để UI hiện banner. KHÔNG bao giờ tự bịa hay tự rơi về model mặc định.
const fs = require('node:fs');
const path = require('node:path');

// --------------------------------------------------------------- hằng DUY NHẤT
//
// openai:    https://inference.freepi.ai/v1   (chat/completions, models)
// anthropic: https://inference.freepi.ai      (messages — không có /v1)
const FREEPI_BASE = Object.freeze({
  openai: 'https://inference.freepi.ai/v1',
  anthropic: 'https://inference.freepi.ai'
});

const MODELS_PATH = '/models';

// Provider id dùng trong ref "/model provider/id" (khớp ref của pi: free-pi/particle).
const FREEPI_PROVIDER = 'free-pi';

// TTL của cache: quá hạn thì lần đọc sau gọi lại mạng (nhưng vẫn dùng được cache cũ
// khi mạng lỗi).
const DEFAULT_TTL_MS = 10 * 60 * 1000;

// Tên file trong userData (chỉ dùng khi có truyền path — test truyền thư mục tạm).
const KEY_FILE = 'freepi-api.json';          // { apiKey, savedAt }  — quyền 600
const CACHE_FILE = 'freepi-api-cache.json';  // { at, models }

// ------------------------------------------------------------------ trạng thái
let userDataDir = '';      // rỗng ⇒ không đọc/ghi file khoá (test dùng path tạm)
let cachePathOverride = '';
let ttlMs = DEFAULT_TTL_MS;
let memCache = null;       // { at, models, source }
let lastError = '';
let lastKeyStateAt = 0;

// main gọi setUserDataDir(app.getPath('userData')). Test có thể trỏ thư mục tạm.
function setUserDataDir(dir) {
  userDataDir = String(dir || '');
  memCache = null;
  return userDataDir;
}

function setTtlMs(ms) {
  const n = Number(ms);
  if (Number.isFinite(n) && n >= 0) ttlMs = n;
  return ttlMs;
}

function keyFile() {
  return userDataDir ? path.join(userDataDir, KEY_FILE) : '';
}

// Cache file: ưu tiên path do test truyền, sau đó tới userData.
function cacheFile(explicit) {
  if (explicit) return String(explicit);
  if (cachePathOverride) return cachePathOverride;
  return userDataDir ? path.join(userDataDir, CACHE_FILE) : '';
}

function modelsUrl(base) {
  const which = base === 'anthropic' ? 'anthropic' : 'openai';
  return FREEPI_BASE[which] + MODELS_PATH;
}

// ---------------------------------------------------------------- khoá API
//
// Khoá nằm trong userData (mặc định %APPDATA%/Pi/freepi-api.json), quyền 600.
// Renderer chỉ nhận bản CHE; mã đóng gói không chứa khoá nào.

function maskKey(k) {
  const s = typeof k === 'string' ? k : '';
  if (!s) return '';
  if (s.length <= 10) return '••••••';
  return s.slice(0, 5) + '••••' + s.slice(-4);
}

function readKey() {
  const file = keyFile();
  if (!file) return '';
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof data.apiKey === 'string' ? data.apiKey.trim() : '';
  } catch { return ''; }
}

function saveKey(key) {
  const value = String(key || '').trim();
  if (!value) return { ok: false, error: 'khoá rỗng' };
  if (/\s/.test(value)) return { ok: false, error: 'khoá không được chứa khoảng trắng' };
  if (!/^[A-Za-z0-9._\-]{12,200}$/.test(value)) {
    return { ok: false, error: 'khoá trông không hợp lệ (12–200 ký tự chữ/số/._-)' };
  }
  const file = keyFile();
  if (!file) return { ok: false, error: 'chưa biết thư mục userData' };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ apiKey: value, savedAt: new Date().toISOString() }, null, 2),
      { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch {}
    fs.renameSync(tmp, file);
    return { ok: true, masked: maskKey(value), file };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function clearKey() {
  const file = keyFile();
  if (!file) return { ok: true };
  try {
    fs.rmSync(file, { force: true });
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// Trạng thái cho renderer: KHÔNG bao giờ trả khoá thô.
// `reveal=true` chỉ dùng cho IPC riêng cần điền lại ô nhập (như providers:key).
function keyState({ reveal = false } = {}) {
  const key = reveal ? readKey() : '';
  const stored = key || readKey();
  lastKeyStateAt = Date.now();
  return {
    ok: true,
    hasKey: stored.length > 0,
    masked: maskKey(stored),
    key: reveal ? stored : undefined,     // chỉ có khi renderer XIN RÕ
    file: keyFile(),
    modelsUrl: modelsUrl('openai'),
    base: { openai: FREEPI_BASE.openai, anthropic: FREEPI_BASE.anthropic },
    ttlMs
  };
}

// --------------------------------------------------------- gọi API (thuần)
//
// listModels → { ok, models:[{id, provider, ref}], refs, fetchedAt, source:'api',
//                status, url, ms } hoặc { ok:false, code, error, ... }
async function listModels(opts = {}) {
  const base = opts.base === 'anthropic' ? 'anthropic' : 'openai';
  const key = typeof opts.key === 'string' ? opts.key.trim() : readKey();
  if (!key) {
    return { ok: false, code: 'no_key', error: 'chưa nhập khoá API trong mục Kết nối API của Dominus' };
  }
  const doFetch = opts.fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return { ok: false, code: 'no_fetch', error: 'môi trường này không có fetch' };
  }
  const url = modelsUrl(base);
  const timeoutMs = Number(opts.timeoutMs) || 15000;
  const t0 = Date.now();
  let res;
  try {
    res = await doFetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(timeoutMs) : undefined
    });
  } catch (err) {
    const msg = String((err && err.message) || err);
    const code = /timeout|abort/i.test(msg) ? 'timeout' : 'network';
    return { ok: false, code, url, error: `Không gọi được ${url}: ${msg}` };
  }
  const text = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
  let json = null;
  let parsed = false;
  try { if (text) { json = JSON.parse(text); parsed = true; } } catch { parsed = false; }
  if (!res.ok) {
    const code = (res.status === 401 || res.status === 403) ? 'http_401' : 'http';
    return {
      ok: false, code, status: res.status, url, ms: Date.now() - t0,
      error: code === 'http_401'
        ? `API từ chối khoá (HTTP ${res.status}) — kiểm tra lại khoá API trong Dominus`
        : (text || `HTTP ${res.status}`).slice(0, 300)
    };
  }
  // 200 nhưng body rỗng / không phải JSON / không có mảng model ⇒ bad_json.
  if (!parsed) {
    return { ok: false, code: 'bad_json', status: res.status, url, ms: Date.now() - t0, error: 'API trả body rỗng hoặc không phải JSON' };
  }
  const arr = json
    ? (Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : Array.isArray(json) ? json : [])
    : [];
  const models = normalizeList(arr);
  if (!models.length) {
    return { ok: false, code: 'bad_json', status: res.status, url, ms: Date.now() - t0, error: 'API trả danh sách model rỗng' };
  }
  return {
    ok: true,
    models,
    refs: models.map(m => m.ref),
    fetchedAt: Date.now(),
    source: 'api',
    status: res.status,
    url,
    ms: Date.now() - t0
  };
}

// Chuẩn hoá response (chuỗi | {id} | dòng có capabilities) về dạng dùng chung.
// provider mặc định 'free-pi' ⇒ ref "free-pi/<id>" khớp catalog hiện có.
function normalizeList(arr) {
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(arr) ? arr : []) {
    const row = normalizeModel(m);
    if (!row || seen.has(row.ref)) continue;
    seen.add(row.ref);
    out.push(row);
  }
  return out;
}

function normalizeModel(m) {
  const id = typeof m === 'string' ? m : (m && (m.id || m.name || m.model));
  if (!id) return null;
  const provider = (m && typeof m.provider === 'string' && m.provider) || FREEPI_PROVIDER;
  const caps = (m && m.capabilities) || {};
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    id: String(id),
    provider,
    ref: `${provider}/${id}`,
    label: (m && (m.display_name || m.name) && String(m.display_name || m.name) !== String(id))
      ? String(m.display_name || m.name) : '',
    contextWindow: num(m && (m.context_length || m.context_window || m.contextWindow || caps.contextWindow)),
    maxTokens: num(m && (m.max_output_tokens || m.max_completion_tokens || m.maxTokens || caps.maxOutput)),
    vision: caps.vision === true || (Array.isArray(m && m.input) && m.input.includes('image')),
    reasoning: typeof (m && m.reasoning) === 'boolean' ? m.reasoning : (caps.reasoning === true ? true : null),
    api: /^claude/i.test(String(id)) ? 'anthropic-messages' : 'openai-completions',
    source: 'freepi-api'
  };
}

// Đưa danh sách bất kỳ (ref chuỗi, {provider,id}, dòng API) về mảng ref duy nhất.
function normalizeRefs(list) {
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(list) ? list : []) {
    let ref = '';
    if (typeof m === 'string') ref = m.trim();
    else if (m && m.provider && m.id) ref = `${m.provider}/${m.id}`;
    else if (m && m.id) ref = String(m.id);
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    out.push(ref);
  }
  return out;
}

// "Thử" một khoá: gọi ĐÚNG MỘT lần /models, không đụng cache.
async function validateKey(key, opts = {}) {
  const r = await listModels({ ...opts, key: String(key || '').trim() || readKey() });
  if (r.ok) {
    return {
      ok: true, count: r.models.length, ms: r.ms, status: r.status, url: r.url,
      sample: r.models.slice(0, 5).map(m => m.id)
    };
  }
  return { ok: false, code: r.code, error: r.error, status: r.status || 0, url: r.url };
}

// ------------------------------------------------------------------ cache TTL

function readCacheFile(file) {
  const target = cacheFile(file);
  if (!target) return null;
  try {
    const data = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!data || !Array.isArray(data.models) || !data.models.length) return null;
    const at = Number(data.at) || 0;
    return { at, models: data.models, ageMs: at ? Date.now() - at : Infinity };
  } catch { return null; }
}

function writeCacheFile(models, file) {
  const target = cacheFile(file);
  if (!target) return false;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), models }, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    return true;
  } catch { return false; }
}

// getModels: nguồn cho picker. `force` = bỏ qua TTL, gọi lại API.
// Trả { ok, models, refs, count, at, source:'api'|'cache'|'none', stale, error, code }.
async function getModels(opts = {}) {
  const force = opts.force === true;
  const useTtl = Number.isFinite(Number(opts.ttlMs)) ? Number(opts.ttlMs) : ttlMs;
  const fresh = memCache && (Date.now() - memCache.at) < useTtl;

  if (!force && fresh) {
    return pack(memCache.models, { source: 'cache', stale: false, at: memCache.at, cached: true });
  }

  const r = await listModels(opts);
  if (r.ok) {
    memCache = { at: r.fetchedAt, models: r.models, source: 'api' };
    writeCacheFile(r.models, opts.cachePath);
    lastError = '';
    return pack(r.models, { source: 'api', stale: false, at: r.fetchedAt, status: r.status, ms: r.ms, url: r.url });
  }

  lastError = r.error || r.code || 'lỗi không rõ';
  // API lỗi ⇒ dùng cache CŨ (bộ nhớ trước, rồi tới file) và báo stale để UI hiện banner.
  const disk = readCacheFile(opts.cachePath);
  const cached = (memCache && memCache.models && memCache.models.length ? memCache : disk);
  if (cached && cached.models && cached.models.length) {
    const at = cached.at || 0;
    return pack(cached.models, {
      source: 'cache', stale: true, at, ageMs: at ? Date.now() - at : Infinity,
      code: r.code || 'error', status: r.status || 0, error: lastError, url: r.url || modelsUrl(opts.base)
    });
  }
  return {
    ok: false, models: [], refs: [], count: 0, total: 0, complete: false,
    source: 'none', stale: true, at: 0,
    code: r.code || 'error', status: r.status || 0, error: lastError, url: r.url || modelsUrl(opts.base)
  };
}

function pack(models, extra = {}) {
  const refs = normalizeRefs(models);
  return {
    ok: true,
    models,
    refs,
    count: models.length,
    total: models.length,
    complete: true,
    provider: FREEPI_PROVIDER,
    ...extra
  };
}

// Dùng cho test: xoá cache trong bộ nhớ.
function resetCache() { memCache = null; lastError = ''; return true; }

// Bí danh đúng hợp đồng: toRefs(models) → ['provider/id', …] (dùng cho maManager.setCatalog).
const toRefs = normalizeRefs;

// Lưu/đọc cache ra file JSON: { keyMasked, models, fetchedAt }. Chỉ ghi khi có filePath
// (test dùng os.tmpdir()); không có thì bỏ qua, không tạo file bí mật nào.
function saveCache(filePath, models, keyMasked) {
  const target = String(filePath || '');
  if (!target) return { ok: false, error: 'thiếu filePath' };
  const list = Array.isArray(models) && models.length ? models : ((memCache && memCache.models) || []);
  if (!list.length) return { ok: false, error: 'không có model nào để lưu' };
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      keyMasked: typeof keyMasked === 'string' ? keyMasked : maskKey(readKey()),
      models: list,
      fetchedAt: Date.now()
    }, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    return { ok: true, file: target, count: list.length };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function loadCache(filePath) {
  const target = String(filePath || '');
  if (!target) return { ok: false, error: 'thiếu filePath' };
  try {
    const data = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!data || !Array.isArray(data.models)) return { ok: false, error: 'cache không đúng định dạng' };
    return {
      ok: true, file: target, models: data.models,
      refs: normalizeRefs(data.models),
      fetchedAt: Number(data.fetchedAt) || 0,
      keyMasked: typeof data.keyMasked === 'string' ? data.keyMasked : '',
      count: data.models.length
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// Tên đúng hợp đồng cho nguồn cache TTL trong bộ nhớ (ủy quyền cho getModels: cùng
// ngữ nghĩa "trong TTL thì khỏi gọi mạng, hết TTL thì gọi lại, API lỗi thì trả cache cũ").
async function getCachedModels(opts = {}) { return getModels(opts); }

function lastErrorOf() { return lastError; }
function clearMemCache() { memCache = null; }

module.exports = {
  FREEPI_BASE, MODELS_PATH, FREEPI_PROVIDER, DEFAULT_TTL_MS, KEY_FILE, CACHE_FILE,
  setUserDataDir, setTtlMs, keyFile, cacheFile, modelsUrl,
  maskKey, readKey, saveKey, clearKey, keyState,
  listModels, validateKey, normalizeList, normalizeModel, normalizeRefs, toRefs,
  getModels, getCachedModels, saveCache, loadCache,
  readCacheFile, writeCacheFile, resetCache, clearMemCache, lastErrorOf,
  _debug: () => ({ userDataDir, cachePathOverride, ttlMs, memCacheAt: memCache && memCache.at })
};
