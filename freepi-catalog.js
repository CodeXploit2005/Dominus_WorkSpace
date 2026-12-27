// Catalog model của FreePi — nguồn ĐÚNG là gateway `GET /client-version`.
//
// VÌ SAO PHẢI ĐỔI NGUỒN (lỗi thật 10/12): tab Multi-agent báo
//   "chưa nhập khoá FreePi (Providers → FreePi inference API)"
// và không chọn được model. Hai nguyên nhân đo được:
//   1. `freepi-api.js` đọc khoá từ `<userData>/freepi-api.json` — người dùng nhập khoá
//      trong hộp "Providers" (file `~/.free-pi/agent/models.json`) nên app không thấy.
//   2. Kể cả ĐÚNG khoá (`ak_…` 35 ký tự, đo ngày 10/12):
//      `GET https://inference.freepi.ai/v1/models` chỉ trả **1 model**
//      (`deepseek-v4.1-flash`), KHÔNG phải catalog 32 model của tài khoản.
//
// Nguồn thật (đo: HTTP 200, 7 244 byte, 32 model) là cái CLI dùng:
//      GET https://api.freepi.ai/client-version
//      Authorization: Bearer <JWT trong ~/.free-pi/agent/credentials.json>
//      x-client-version: <bản CLI>
//   → { model, default_model, models:[{ id, name, display_name, free, access,
//       usage_x, note, section }], min, latest, notice, … }
//
// Module thuần Node (không require electron) để test bằng `node test-freepi-catalog.js`
// với fetch giả. Nguyên tắc: API lỗi ⇒ dùng cache đĩa + `stale:true`, KHÔNG bịa model.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CATALOG_URL = 'https://api.freepi.ai/client-version';
const TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 12000;
const CACHE_FILE = 'freepi-catalog-cache.json';
const PROVIDER = 'free-pi';

let userDataDir = '';
let ttlMs = TTL_MS;
let memCache = null;       // { at, value }
let lastError = '';

function setUserDataDir(dir) { userDataDir = String(dir || ''); memCache = null; return userDataDir; }
function setTtlMs(ms) {
  const n = Number(ms);
  if (Number.isFinite(n) && n >= 0) ttlMs = n;
  return ttlMs;
}
function cacheFile() { return userDataDir ? path.join(userDataDir, CACHE_FILE) : ''; }

// JWT mà CLI đang dùng. Chỉ ĐỌC để gắn header; không log, không trả về renderer.
function credentialsPath(agentDirOverride) {
  if (agentDirOverride) return path.join(agentDirOverride, 'credentials.json');
  if (process.env.PI_CODING_AGENT_DIR) return path.join(process.env.PI_CODING_AGENT_DIR, 'credentials.json');
  return path.join(os.homedir(), '.free-pi', 'agent', 'credentials.json');
}

function readToken(agentDirOverride) {
  try {
    const j = JSON.parse(fs.readFileSync(credentialsPath(agentDirOverride), 'utf8'));
    return typeof j.token === 'string' ? j.token.trim() : '';
  } catch { return ''; }
}

// Bản CLI đang cài: dùng làm x-client-version (gateway coi đây là client hợp lệ).
function clientVersion(agentDirOverride) {
  const file = path.join(path.dirname(credentialsPath(agentDirOverride)), 'last-seen-version');
  try { const v = fs.readFileSync(file, 'utf8').trim(); if (/^\d+\.\d+/.test(v)) return v; } catch {}
  // Không có file ⇒ dùng bản đã cài trong máy (chỉ để gateway không chặn).
  try {
    const p = path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'free-pi-cli', 'package.json');
    const v = JSON.parse(fs.readFileSync(p, 'utf8')).version;
    if (v) return String(v);
  } catch {}
  return '0.6.34';
}

// Một dòng model của /client-version → dòng dùng chung cho picker
// ({ provider, id, access, usage } — đúng thứ ui-models/ui-multiagent đang đọc).
function normalizeRow(m) {
  if (!m) return null;
  const id = typeof m === 'string' ? m : (m.id || m.model);
  if (!id) return null;
  const access = typeof m.access === 'string' && m.access
    ? m.access
    : (m.free === true ? 'free' : (m.free === false ? 'premium_only' : ''));
  return {
    provider: PROVIDER,
    id: String(id),
    ref: `${PROVIDER}/${id}`,
    label: String(m.display_name || m.name || id),
    name: String(m.name || m.display_name || id),
    access,
    usage: Number(m.usage_x) || 0,
    section: typeof m.section === 'string' ? m.section : '',
    note: typeof m.note === 'string' ? m.note : '',
    source: 'freepi-catalog'
  };
}

function normalizeList(models) {
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(models) ? models : []) {
    const row = normalizeRow(m);
    if (!row || seen.has(row.ref)) continue;
    seen.add(row.ref);
    out.push(row);
  }
  return out;
}

// Model của các provider TỰ THÊM (fosta, bansos…) trong models.json của pi: chúng
// KHÔNG có trong /client-version nhưng vẫn phải chọn được trong tab MA.
function extraProviderRows() {
  const rows = [];
  let providers = [];
  try { providers = (require('./models').listProviders().providers || []); } catch { return rows; }
  for (const p of providers) {
    if (!p || p.id === PROVIDER || p.id === 'particle') continue;
    for (const m of Array.isArray(p.models) ? p.models : []) {
      const id = typeof m === 'string' ? m : (m && m.id);
      if (!id) continue;
      rows.push({
        provider: p.id, id: String(id), ref: `${p.id}/${id}`,
        label: String(id), name: String(id),
        access: '', usage: 0, section: '', note: p.name || '',
        source: 'provider'
      });
    }
  }
  return rows;
}

function readCache() {
  const file = cacheFile();
  if (!file) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || !Array.isArray(j.models) || !j.models.length) return null;
    return { at: Number(j.at) || 0, models: j.models, notice: j.notice || '' };
  } catch { return null; }
}

function writeCache(models, notice) {
  const file = cacheFile();
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), models, notice: notice || '' }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

// Gọi /client-version một lần. Trả { ok, models, notice, defaultModel, min, latest[, code, error] }.
async function fetchCatalog(opts = {}) {
  const token = typeof opts.token === 'string' ? opts.token : readToken(opts.agentDir);
  if (!token) {
    // Không phải lỗi chặn: provider tự thêm vẫn chạy được, chỉ thiếu catalog của FreePi.
    return { ok: false, code: 'no_token', error: 'chưa có token tài khoản — danh sách model lấy từ nhà cung cấp đã thêm trong Dominus' };
  }
  const doFetch = opts.fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return { ok: false, code: 'no_fetch', error: 'môi trường này không có fetch' };
  const url = opts.url || CATALOG_URL;
  const timeoutMs = Number(opts.timeoutMs) || TIMEOUT_MS;
  const t0 = Date.now();
  let res;
  try {
    res = await doFetch(url, {
      headers: {
        authorization: `Bearer ${token}`,
        'x-client-version': opts.clientVersion || clientVersion(opts.agentDir),
        accept: 'application/json'
      },
      signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(timeoutMs) : undefined
    });
  } catch (err) {
    const msg = String((err && err.message) || err);
    const code = /timeout|abort/i.test(msg) ? 'timeout' : 'network';
    return { ok: false, code, url, error: `Không gọi được ${url}: ${msg}` };
  }
  const text = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
  if (!res.ok) {
    return {
      ok: false, code: (res.status === 401 || res.status === 403) ? 'http_401' : 'http',
      status: res.status, url, ms: Date.now() - t0,
      error: res.status === 401 || res.status === 403
        ? `gateway từ chối JWT (HTTP ${res.status}) — chạy /login lại`
        : (text || `HTTP ${res.status}`).slice(0, 300)
    };
  }
  let json = null;
  try { json = JSON.parse(text); } catch {
    return { ok: false, code: 'bad_json', status: res.status, url, ms: Date.now() - t0, error: 'gateway trả body không phải JSON' };
  }
  const models = normalizeList(json && json.models);
  if (!models.length) {
    return { ok: false, code: 'bad_json', status: res.status, url, ms: Date.now() - t0, error: 'gateway không trả model nào' };
  }
  return {
    ok: true,
    models,
    notice: typeof json.notice === 'string' ? json.notice : '',
    defaultModel: json.model || json.default_model || '',
    min: json.min || '',
    latest: json.latest || '',
    url, status: res.status, ms: Date.now() - t0, at: Date.now()
  };
}

// getCatalog: nguồn chính cho picker của tab MA và tab thường.
// Trả { ok, models, total, source:'api'|'cache', stale, error, code, notice, at }.
async function getCatalog(opts = {}) {
  const force = opts.force === true;
  const useTtl = Number.isFinite(Number(opts.ttlMs)) ? Number(opts.ttlMs) : ttlMs;
  const withExtras = list => (opts.withProviders === false ? list : [...list, ...extraProviderRows()]);

  if (!force && memCache && (Date.now() - memCache.at) < useTtl) {
    return pack(withExtras(memCache.models), { source: 'cache', stale: false, at: memCache.at, notice: memCache.notice });
  }

  const r = await fetchCatalog(opts);
  if (r.ok) {
    memCache = { at: r.at, models: r.models, notice: r.notice };
    writeCache(r.models, r.notice);
    lastError = '';
    return pack(withExtras(r.models), {
      source: 'api', stale: false, at: r.at, status: r.status, ms: r.ms, url: r.url,
      notice: r.notice, defaultModel: r.defaultModel, min: r.min, latest: r.latest
    });
  }

  lastError = r.error || r.code || 'lỗi không rõ';
  const disk = readCache();
  if (disk && disk.models.length) {
    return pack(withExtras(disk.models), {
      source: 'cache', stale: true, at: disk.at, notice: disk.notice,
      code: r.code || 'error', status: r.status || 0, error: lastError, url: r.url || CATALOG_URL
    });
  }
  // Máy mới / không dùng FreePi: KHÔNG có JWT ⇒ vẫn phải trả model của các provider
  // tự thêm trong models.json, nếu không picker trống và không chọn được model nào.
  const extras = opts.withProviders === false ? [] : extraProviderRows();
  if (extras.length) {
    return pack(extras, {
      source: 'providers', stale: false, at: Date.now(),
      code: r.code || 'error', status: r.status || 0, error: lastError, url: r.url || CATALOG_URL
    });
  }
  return {
    ok: false, models: [], total: 0, source: 'none', stale: true, at: 0,
    code: r.code || 'error', status: r.status || 0, error: lastError, url: r.url || CATALOG_URL
  };
}

function pack(models, extra = {}) {
  return {
    ok: true,
    models,
    total: models.length,
    complete: true,
    provider: PROVIDER,
    ...extra
  };
}

function lastErrorOf() { return lastError; }
function resetCache() { memCache = null; lastError = ''; return true; }

module.exports = {
  CATALOG_URL, CACHE_FILE, TTL_MS, PROVIDER,
  setUserDataDir, setTtlMs, cacheFile, credentialsPath, readToken, clientVersion,
  normalizeRow, normalizeList, extraProviderRows,
  fetchCatalog, getCatalog, lastErrorOf, resetCache
};
