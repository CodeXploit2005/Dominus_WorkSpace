// Quản lý endpoint tuỳ chỉnh của pi: ~/.free-pi/agent/models.json
//
// Đây là cách chính thức để thêm một API "chuẩn OpenAI/Anthropic" mà pi chưa có
// sẵn. Lưu ý quan trọng đã kiểm tra trong free-pi-cli: nếu provider id trùng với
// các id BYO của free-pi (openai, anthropic, opencode, opencode-go, openrouter)
// thì CLI CHẶN mọi baseUrl khác origin chính thức. Vì vậy endpoint mới phải dùng
// một provider id riêng (ví dụ "fosta") — khi đó khoá được gửi thẳng tới endpoint
// của bạn và không ảnh hưởng cách tính credits/quảng cáo.
const fs = require('node:fs');
const path = require('node:path');
const { agentDir } = require('./cli');

const RESERVED = new Set(['openai', 'anthropic', 'opencode', 'opencode-go', 'openrouter', 'free-pi', 'particle']);

function modelsPath() {
  return path.join(agentDir(), 'models.json');
}

function readModels() {
  const file = modelsPath();
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch {
    // Chưa có file trong home MỚI: đọc bản của home cũ (~/.free-pi/agent) để người dùng
    // vừa nâng cấp vẫn thấy provider đã khai. Ghi thì luôn ghi vào home mới.
    try {
      const { data } = require('./agent/home').readJson('models.json');
      if (data && data.providers) return { data, file, exists: true, legacy: true };
    } catch {}
    return { data: { $schema: 'https://pi.dev/schemas/models.schema.json', providers: {} }, file, exists: false };
  }
  let data;
  try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { data = null; }
  if (!data || typeof data !== 'object') data = { $schema: 'https://pi.dev/schemas/models.schema.json', providers: {} };
  if (!data.providers || typeof data.providers !== 'object') data.providers = {};
  return { data, file, exists: true };
}

// Che khoá khi trả về renderer: GUI chỉ hiện "có/không", không bao giờ hiện lại key.
function maskKey(k) {
  if (typeof k !== 'string' || !k) return '';
  if (k.startsWith('$')) return k;                     // tham chiếu env, không phải khoá
  if (k.startsWith('!')) return '!command';
  if (k.length <= 10) return '••••••';
  return k.slice(0, 5) + '••••' + k.slice(-4);
}

function modelsOf(provider) {
  const list = Array.isArray(provider && provider.models) ? provider.models : [];
  return list.filter(m => m && typeof m.id === 'string').map(m => ({
    id: m.id,
    api: m.api || provider.api || 'openai-completions',
    contextWindow: m.contextWindow || 0,
    maxTokens: m.maxTokens || 0,
    input: Array.isArray(m.input) ? m.input : ['text'],
    // reasoning phải đi qua GUI: pi chỉ cho chọn mức suy nghĩ khi field này true
    // (pi-ai getSupportedThinkingLevels). Không khai thì model chỉ có đúng `off`.
    reasoning: m.reasoning === true ? true : (m.reasoning === false ? false : null),
    thinkingLevelMap: m.thinkingLevelMap || null,
    compat: m.compat || null
  }));
}

function listProviders() {
  const { data, exists } = readModels();
  const out = [];
  for (const [id, p] of Object.entries(data.providers)) {
    if (!p || typeof p !== 'object') continue;
    out.push({
      id,
      name: typeof p.name === 'string' && p.name ? p.name : id,
      baseUrl: upstreamOf(p),
      api: p.api || 'openai-completions',
      keyMask: maskKey(p.apiKey),
      hasKey: typeof p.apiKey === 'string' && p.apiKey.length > 0,
      reserved: RESERVED.has(id),
      models: modelsOf(p)
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return { providers: out, file: modelsPath(), exists };
}

// "Codex Fosta" -> "codex-fosta"; luôn tránh id dành riêng của free-pi.
function slugId(name) {
  const base = String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  let id = base || 'custom';
  if (RESERVED.has(id)) id = `${id}-custom`;
  return id;
}

function hostId(baseUrl) {
  try {
    const u = new URL(baseUrl);
    return slugId(u.hostname.split('.').filter(Boolean).slice(0, -1).join('-') || u.hostname);
  } catch { return 'custom'; }
}

// Đoán adapter theo tên model: claude-* chỉ nói /v1/messages (Anthropic), phần
// còn lại dùng /v1/chat/completions (OpenAI).
function guessApi(modelId) {
  return /^claude/i.test(String(modelId)) ? 'anthropic-messages' : 'openai-completions';
}

function apiForModel(provider, modelId) {
  const list = Array.isArray(provider.models) ? provider.models : [];
  const hit = list.find(m => m && m.id === modelId);
  return (hit && hit.api) || provider.api || guessApi(modelId);
}

// Gọi GET <baseUrl>/models để biết endpoint sống và có model gì. Chỉ gửi khoá
// tới đúng baseUrl người dùng vừa nhập.
async function probeEndpoint(baseUrl, apiKey, opts = {}) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return { ok: false, error: 'Base URL phải bắt đầu bằng http:// hoặc https://' };
  const url = `${base}/models`;
  let res;
  try {
    res = await fetch(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(15000)
    });
  } catch (err) {
    return { ok: false, error: `Không kết nối được ${url}: ${String((err && err.message) || err)}` };
  }
  const text = await res.text().catch(() => '');
  let json = null;
  try { json = JSON.parse(text); } catch {}
  const arr = json
    ? (Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : Array.isArray(json) ? json : [])
    : [];
  const models = [];
  for (const m of arr) {
    const id = typeof m === 'string' ? m : (m && (m.id || m.name || m.model));
    if (!id) continue;
    const caps = (m && m.capabilities) || {};
    const vision = caps.vision === true || (Array.isArray(m && m.input) && m.input.includes('image'));
    models.push({
      id: String(id),
      contextWindow: Number((m && (m.context_length || m.context_window || m.contextWindow || caps.contextWindow)) || 0) || 0,
      maxTokens: Number((m && (m.max_output_tokens || m.max_completion_tokens || m.maxTokens || caps.maxOutput)) || 0) || 0,
      vision,
      api: guessApi(id),
      reasoning: guessReasoning(String(id))
    });
  }
  const dialects = res.ok && !opts.quick ? await probeDialects(base, apiKey, models[0] && models[0].id) : null;
  return {
    ok: res.ok,
    status: res.status,
    url,
    models,
    dialects,
    error: res.ok ? '' : (text || `HTTP ${res.status}`).slice(0, 500)
  };
}

// Đoán model có suy nghĩ hay không. CHỈ là đoán để điền sẵn checkbox — người dùng
// sửa được, và pi là chỗ quyết định cuối cùng (mở /thinking là biết thật).
const REASONING_HINT = /(^|[-_/])(gpt-5|gpt-6|o3|o4|deepseek-r|deepseek-v4|qwq|qwen3|qwen4|glm-4\.[5-9]|glm-5|kimi-k2|kimi-k3|claude|gemini-3|gemini-4|grok-[3-9]|minimax-m[23]|magistral|thinking)/i;
function guessReasoning(id) {
  return REASONING_HINT.test(String(id || ''));
}

// Endpoint tự thêm có thể nói được một, hai hay cả ba dialect. Dò bằng request
// RỖNG: đường nào có thật thì trả 4xx (thiếu tham số), đường không có trả 404/405.
// Nhờ vậy biết được claude của Bansos nên khai anthropic-messages hay
// openai-completions mà không phải đoán theo tên.
const DIALECT_PATHS = [
  { api: 'openai-completions', path: '/chat/completions' },
  { api: 'anthropic-messages', path: '/messages' },
  { api: 'openai-responses', path: '/responses' }
];
async function probeDialects(base, apiKey, modelId) {
  const out = [];
  for (const d of DIALECT_PATHS) {
    let status = 0;
    try {
      const res = await fetch(`${base}${d.path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(modelId ? { model: modelId } : {}),
        signal: AbortSignal.timeout(12000)
      });
      status = res.status;
      try { await res.text(); } catch {}
    } catch { status = 0; }
    out.push({ api: d.api, path: d.path, status, exists: status !== 0 && status !== 404 && status !== 405 });
  }
  return out;
}

// Số dư token của endpoint tự thêm. Fosta mở GET /v1/usage → quota + bảng hệ số
// nhân token của từng model. Endpoint khác không có thì trả ok:false, GUI bỏ qua.
// Endpoint không có GET /usage (bansos.gratis) nhưng vẫn có cặp endpoint billing kiểu
// OpenAI: /dashboard/billing/subscription + /dashboard/billing/usage. Hai field đó KHÔNG
// cùng đơn vị — đã đo khớp tới từng token:
//   còn lại = hard_limit_usd × 10.000 − total_usage × 100
// Trần kỳ (500M/tuần + bonus) không có trong API, nên lấy `quotaCeiling` trong models.json.
const BILLING_TOKEN_PER_USD = 10000;
const BILLING_TOKEN_PER_UNIT = 100;

async function fetchJson(url, key) {
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    let json = null;
    try { json = await res.json(); } catch {}
    return { ok: res.ok, status: res.status, json };
  } catch (err) {
    return { ok: false, status: 0, json: null, error: String((err && err.message) || err) };
  }
}

async function readBillingUsage(provider, base, key) {
  const url = `${base}/dashboard/billing/subscription`;
  const [sub, use] = await Promise.all([
    fetchJson(url, key),
    fetchJson(`${base}/dashboard/billing/usage`, key)
  ]);
  if (!sub.ok || !use.ok || !sub.json || !use.json) return null;
  const limitUsd = Number(sub.json.hard_limit_usd);
  const totalUsage = Number(use.json.total_usage);
  if (!Number.isFinite(limitUsd) || !Number.isFinite(totalUsage)) return null;
  const remaining = Math.max(0, Math.round(limitUsd * BILLING_TOKEN_PER_USD - totalUsage * BILLING_TOKEN_PER_UNIT));
  // Chưa khai trần (hoặc trần cũ thấp hơn số dư — có bonus/tuần mới) thì lấy chính số dư:
  // khi đó "đã dùng" = 0 cho tới lần đọc sau, thà thiếu còn hơn bịa.
  const ceiling = Math.max(Number(provider && provider.quotaCeiling) || 0, remaining);
  const used = Math.max(0, ceiling - remaining);
  return {
    ok: true,
    url,
    billing: true,
    quota: {
      limit: ceiling,
      used,
      remaining,
      percentUsed: ceiling ? (used / ceiling) * 100 : 0
    },
    today: { charged: 0, requests: 0 },
    multipliers: []
  };
}

async function readUsage(provider) {
  const base = upstreamOf(provider);
  // LM Studio có thể trả HTTP 200 cho đường dẫn không tồn tại.
  try {
    const host=new URL(base).hostname.replace(/\.$/,'');
    if (/^(?:localhost|127\..*|0\.0\.0\.0|\[::1\])$/.test(host) || host.endsWith('.localhost'))
      return {ok:false,skipped:true};
  } catch { return {ok:false,error:'Base URL không hợp lệ'}; }
  const key = (provider && provider.apiKey) || '';
  if (!base || !key) return { ok: false, error: 'thiếu baseUrl hoặc khoá' };
  const url = `${base}/usage`;
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
  } catch (err) {
    return { ok: false, error: `Không kết nối được ${url}: ${String((err && err.message) || err)}` };
  }
  if (!res.ok) {
    const billing = await readBillingUsage(provider, base, key);
    if (billing) return billing;
    return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  }
  let json = null;
  try { json = await res.json(); } catch {}
  if (!json || typeof json !== 'object') return { ok: false, error: 'không phải JSON' };

  if (!json.quota || typeof json.quota!=='object') return {ok:false,error:'Không có dữ liệu hạn mức'};
  const q = json.quota;
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const multipliers = Array.isArray(json.pricing && json.pricing.modelMultipliers)
    ? json.pricing.modelMultipliers
        .filter(m => m && m.match)
        .map(m => ({ match: String(m.match).toLowerCase(), multiplier: num(m.multiplier) }))
    : [];
  const today = (json.periods && json.periods.today) || {};
  return {
    ok: true,
    url,
    quota: {
      limit: num(q.limit),
      used: num(q.used),
      remaining: num(q.remaining),
      percentUsed: num(q.percentUsed)
    },
    today: { charged: num(today.charged), requests: num(today.requests) },
    multipliers
  };
}

function upstreamOf(provider) {
  const p = provider || {};
  return String(p.upstreamBaseUrl || p.baseUrl || '').trim().replace(/\/+$/, '');
}

// Cổng proxy nội bộ (xem llm-proxy.js). Dùng để nhận ra provider đang bị trỏ vào
// một proxy đã chết thay vì url thật.
const PROXY_PORT_RE = /^http:\/\/127\.0\.0\.1:(4891[5-9])(\/|$)/i;

function isProxyBase(baseUrl) {
  return PROXY_PORT_RE.test(String(baseUrl || ''));
}

// Địa chỉ thật của provider, kể cả khi đang bị trỏ vào proxy.
// `proxyOrigins` là bản đồ cứu hộ: lần trước trỏ vào proxy thì ghi lại url thật ở đây,
// nên kể cả models.json bị kill giữa lúc ghi vẫn còn đường về.
function realBaseOf(data, id) {
  const p = (data.providers || {})[id];
  if (!p) return '';
  const saved = (data.proxyOrigins || {})[id];
  const real = String(p.upstreamBaseUrl || saved || '').trim().replace(/\/+$/, '');
  if (real && !isProxyBase(real)) return real;
  const base = String(p.baseUrl || '').trim().replace(/\/+$/, '');
  return isProxyBase(base) ? '' : base;
}

// Trả khoá thật của một provider — CHỈ khi renderer xin (IPC providers:key).
// Không nhét vào listProviders(): mở hộp thoại không phải lúc rải khoá ra DOM.
function providerKey(id) {
  const { data } = readModels();
  const p = (data.providers || {})[id];
  if (!p) return { ok: false, error: 'không có provider "' + id + '"' };
  const raw = p.apiKey;
  const key = typeof raw === 'string' ? raw : '';
  const kind = !key ? 'none' : key.startsWith('$') ? 'env' : key.startsWith('!') ? 'cmd' : 'text';
  return {
    ok: true,
    id,
    key,
    kind,
    masked: maskKey(key),
    hasKey: key.length > 0,
    baseUrl: upstreamOf(p),
    upstreamBaseUrl: p.upstreamBaseUrl || '',
    proxied: isProxyBase(p.baseUrl)
  };
}

// Trỏ baseUrl của một provider vào proxy cục bộ; địa chỉ thật giữ ở upstreamBaseUrl
// (và ghi thêm vào proxyOrigins để lần sau cứu được kể cả khi mất upstreamBaseUrl).
// Trả về { upstream, baseUrl } hoặc null nếu không cần/không được.
function pointProviderAtProxy(id, proxyBaseUrl) {
  const { data } = readModels();
  const provider = (data.providers || {})[id];
  if (!provider) return null;
  const proxy = String(proxyBaseUrl || '').replace(/\/+$/, '');
  if (!proxy) return null;
  const real = realBaseOf(data, id);
  if (!real || real === proxy) return null;
  data.proxyOrigins = data.proxyOrigins || {};
  data.proxyOrigins[id] = real;
  const already = provider.baseUrl === proxy && provider.upstreamBaseUrl === real;
  if (already && data.proxyOrigins[id] === real) return { upstream: real, baseUrl: proxy };
  provider.upstreamBaseUrl = real;
  provider.baseUrl = proxy;
  writeModels(data);
  return { upstream: real, baseUrl: proxy };
}

// Trả baseUrl về địa chỉ thật (không xoá upstreamBaseUrl/proxyOrigins để lần sau dùng lại).
function restoreProviderBase(id) {
  const { data } = readModels();
  const provider = (data.providers || {})[id];
  if (!provider || !isProxyBase(provider.baseUrl)) return false;
  const real = realBaseOf(data, id);
  if (!real) return false;
  provider.baseUrl = real;
  writeModels(data);
  return true;
}

// Cứu MỌI provider đang trỏ vào proxy chết (app bị kill cứng, crash, hoặc bản cũ chỉ
// cứu "bansos"). Chạy đầu khiReady, trước applyProxy().
function repairStaleProxyPointers() {
  const { data } = readModels();
  const fixed = [];
  let dirty = false;
  for (const [id, p] of Object.entries(data.providers || {})) {
    if (!p || !isProxyBase(p.baseUrl)) continue;
    const real = realBaseOf(data, id);
    if (!real) continue;               // không biết url thật: để nguyên, main sẽ bỏ qua
    p.baseUrl = real;
    if (p.upstreamBaseUrl && p.upstreamBaseUrl !== real) p.upstreamBaseUrl = real;
    fixed.push(id);
    dirty = true;
  }
  if (dirty) writeModels(data);
  return fixed;
}

// Các provider cần bọc proxy: mọi provider KHÔNG dành riêng có cùng hostname nằm
// trong danh sách host. Trước đây chỉ bọc đúng id "bansos", nên bansos-1/2/3
// (cùng endpoint, khác khoá) đi thẳng và ăn 503.
function proxyTargets(hosts) {
  const { data } = readModels();
  const want = (Array.isArray(hosts) && hosts.length ? hosts : ['bansos.gratis'])
    .map(h => String(h || '').toLowerCase().trim()).filter(Boolean);
  const out = [];
  for (const [id, p] of Object.entries(data.providers || {})) {
    if (!p || RESERVED.has(id)) continue;
    const real = realBaseOf(data, id);
    if (!real) continue;
    let host = '';
    try { host = new URL(real).hostname.toLowerCase(); } catch { continue; }
    // khớp chính xác host hoặc tên miền con của host đã khai
    const hit = want.some(h => host === h || host.endsWith('.' + h));
    if (!hit) continue;
    out.push({ id, upstream: real, key: typeof p.apiKey === 'string' ? p.apiKey : '' });
  }
  return out;
}

function writeModels(data) {
  const file = modelsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Sao lưu trước khi ghi: nếu người dùng sửa hỏng thì còn đường lui.
  if (fs.existsSync(file)) {
    try { fs.copyFileSync(file, file + '.bak'); } catch {}
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch {}
  fs.renameSync(tmp, file);
  return file;
}

// Thêm/cập nhật một endpoint. `models` là danh sách [{id, api, contextWindow, maxTokens}]
function saveProvider({ id, name, baseUrl, apiKey, models = [], api = 'openai-completions', replace = true }) {
  const { data } = readModels();
  const existing = data.providers[id];
  if (existing && RESERVED.has(id)) {
    return { ok: false, error: `"${id}" là provider id dành riêng của Dominus, dùng tên khác (ví dụ ${id}-custom).` };
  }
  const key = typeof apiKey === 'string' && apiKey.trim()
    ? apiKey.trim()
    : (existing && typeof existing.apiKey === 'string' ? existing.apiKey : '');

  const merged = [];
  const prev = existing && Array.isArray(existing.models) ? existing.models : [];
  const wanted = replace ? models : [...prev, ...models];
  const seen = new Set();
  for (const m of wanted) {
    const mid = typeof m === 'string' ? m : m && m.id;
    if (!mid || seen.has(mid)) continue;
    seen.add(mid);
    const prevEntry = prev.find(p => p && p.id === mid) || {};
    const entry = { id: mid, api: (m && m.api) || prevEntry.api || apiForModel(existing || {}, mid) };
    const ctx = (m && m.contextWindow) || prevEntry.contextWindow;
    const max = (m && m.maxTokens) || prevEntry.maxTokens;
    if (ctx) entry.contextWindow = Number(ctx);
    if (max) entry.maxTokens = Number(max);
    // reasoning/compat/thinkingLevelMap phải giữ được khi lưu lại: thiếu `reasoning`
    // là pi khoá model ở đúng một mức `off` (xem model-caps.js).
    const reasoning = m && typeof m.reasoning === 'boolean'
      ? m.reasoning
      : (typeof prevEntry.reasoning === 'boolean' ? prevEntry.reasoning : null);
    if (reasoning !== null) entry.reasoning = reasoning;
    const compat = (m && m.compat) || prevEntry.compat;
    if (compat && typeof compat === 'object') entry.compat = compat;
    const tlm = (m && m.thinkingLevelMap) || prevEntry.thinkingLevelMap;
    if (tlm && typeof tlm === 'object') entry.thinkingLevelMap = tlm;
    // 6 model của nhà cung cấp đều đọc ảnh; nếu sau này gặp model chỉ text thì sửa tay.
    entry.input = Array.isArray(prevEntry.input) ? prevEntry.input : ['text', 'image'];
    merged.push(entry);
  }

  data.providers[id] = {
    ...(existing || {}),
    name: name || (existing && existing.name) || id,
    baseUrl: String(baseUrl || (existing && existing.baseUrl) || '').trim().replace(/\/+$/, ''),
    api: (existing && existing.api) || api,
    apiKey: key,
    models: merged
  };
  try {
    const file = writeModels(data);
    return { ok: true, file, provider: listProviders().providers.find(p => p.id === id) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// Ghi bổ sung khai báo suy nghĩ cho MỘT model đã lưu, không động tới các field khác.
// Dùng cho nút "khai báo lại" trong menu Thinking/Effort: model chưa khai `reasoning`
// thì pi chỉ cho đúng một mức `off`, bấm một cái là sửa được.
function setModelThinking(providerId, modelId, patch = {}) {
  const { data } = readModels();
  const provider = (data.providers || {})[providerId];
  if (!provider) return { ok: false, error: 'không có provider này trong models.json' };
  const list = Array.isArray(provider.models) ? provider.models : [];
  let entry = list.find(m => m && m.id === modelId);
  if (!entry) {
    entry = { id: modelId };
    list.push(entry);
    provider.models = list;
  }
  if (typeof patch.reasoning === 'boolean') entry.reasoning = patch.reasoning;
  if (typeof patch.api === 'string' && patch.api) entry.api = patch.api;
  if (patch.compat === null) delete entry.compat;
  else if (patch.compat && typeof patch.compat === 'object') entry.compat = { ...(entry.compat || {}), ...patch.compat };
  if (patch.thinkingLevelMap === null) delete entry.thinkingLevelMap;
  else if (patch.thinkingLevelMap && typeof patch.thinkingLevelMap === 'object') entry.thinkingLevelMap = patch.thinkingLevelMap;
  try {
    writeModels(data);
    return { ok: true, model: modelsOf(provider).find(m => m.id === modelId) || null };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function removeProvider(id) {
  const { data } = readModels();
  if (!data.providers[id]) return { ok: false, error: 'Không có provider này.' };
  delete data.providers[id];
  try { writeModels(data); return { ok: true }; }
  catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
}

// Trần kỳ (500M/tuần + bonus) chỉ có trong tin nhắn bot, API không trả. Ghi lại đỉnh số dư
// đã thấy: tuần mới / nhận bonus thì số dư vượt trần cũ → cập nhật, nhờ vậy "đã dùng"
// tự đúng lại mà không phải nhập tay.
function setQuotaCeiling(id, ceiling) {
  const value = Number(ceiling);
  const { data } = readModels();
  const provider = (data.providers || {})[id];
  if (!provider || !Number.isFinite(value) || value <= 0) return false;
  if (Number(provider.quotaCeiling) >= value) return false;
  provider.quotaCeiling = Math.round(value);
  writeModels(data);
  return true;
}

module.exports = {
  modelsPath, readModels, listProviders, probeEndpoint, readUsage, saveProvider, removeProvider,
  setModelThinking, setQuotaCeiling, upstreamOf, pointProviderAtProxy, restoreProviderBase,
  providerKey, repairStaleProxyPointers, proxyTargets, isProxyBase, realBaseOf,
  slugId, hostId, guessApi, guessReasoning, apiForModel, maskKey, RESERVED
};
