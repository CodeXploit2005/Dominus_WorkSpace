// agent/endpoints.js — từ một ref model (`provider/model`) suy ra ĐỊA CHỈ + KHOÁ để gọi.
//
// Vì sao cần: tab API trước đây LUÔN gọi `https://api.freepi.ai/v1` (hằng số trong
// agent/llm.js) + JWT trong `~/.free-pi/agent/credentials.json`. Điều đó có nghĩa
// "Providers & API keys" của app không có tác dụng gì với tab API: thêm provider
// Fosta/Bansos xong vẫn chạy qua gateway FreePi.
//
// Nay thứ tự ưu tiên:
//   1. provider khai trong `~/.free-pi/agent/models.json` (đúng file màn hình
//      "Providers & API keys" đang sửa) ⇒ dùng baseUrl + apiKey của provider đó;
//   2. còn lại (free-pi / particle / không rõ) ⇒ gateway FreePi + JWT credentials,
//      hoặc API key người dùng nhập (FP_API_KEY / settings.apiKey);
//   3. `settings.apiBaseUrl` cho phép đổi địa chỉ gateway (mirror, test, self-host).
//
// Test: node test-agent-endpoints.js  (không tốn token — chỉ đọc file)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readToken } = require('../freepi-catalog');

const FREEPI_BASE = 'https://api.freepi.ai/v1';
// Provider "của FreePi" — chúng KHÔNG có baseUrl riêng trong models.json mà dùng
// gateway + JWT, nên phải loại khỏi nhánh BYO.
const FREEPI_PROVIDERS = new Set(['free-pi', 'particle']);

function agentDir() {
  return require('./home').agentHome();
}

function modelsFile() {
  return path.join(agentDir(), 'models.json');
}

function readModels(override) {
  // Đọc theo thứ tự home mới → home cũ của pi (agent/home.js).
  if (!override) {
    const { data } = require('./home').readJson('models.json');
    return data && typeof data === 'object' ? data : {};
  }
  try {
    const j = JSON.parse(fs.readFileSync(override, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
}

// `$ENV_VAR` ⇒ đọc biến môi trường; `!command` ⇒ không hỗ trợ (trả rỗng); còn lại là khoá thật.
function expandKey(k) {
  const s = String(k == null ? '' : k).trim();
  if (!s) return '';
  if (s.startsWith('$')) return String(process.env[s.slice(1)] || '');
  if (s.startsWith('!')) return '';
  return s;
}

function splitRef(ref) {
  const s = String(ref || '').trim();
  const i = s.indexOf('/');
  if (i <= 0) return { provider: 'free-pi', modelId: s };
  return { provider: s.slice(0, i), modelId: s.slice(i + 1) };
}

// Trả { provider, modelId, baseUrl, apiKey, token, source, api }.
//   source: 'providers' (BYO trong models.json) | 'settings' | 'freepi'
function resolveEndpoint(ref, opts = {}) {
  const { provider, modelId } = splitRef(ref);
  const data = opts.models || readModels(opts.modelsPath);
  const p = data && data.providers ? data.providers[provider] : null;

  // 1. Provider BYO khai trong models.json.
  if (p && !FREEPI_PROVIDERS.has(provider)) {
    const baseUrl = String(p.baseUrl || '').trim().replace(/\/+$/, '');
    if (baseUrl) {
      return {
        provider, modelId,
        baseUrl: normalizeBase(baseUrl),
        apiKey: expandKey(p.apiKey),
        token: '',
        api: p.api || 'openai-completions',
        source: 'providers'
      };
    }
  }

  // 2. Gateway FreePi (hoặc mirror tự đặt).
  const overrideBase = String(opts.baseUrl || process.env.FP_LLM_BASE_URL || '').trim();
  return {
    provider, modelId,
    baseUrl: normalizeBase(overrideBase || FREEPI_BASE),
    apiKey: String(opts.apiKey || process.env.FP_API_KEY || ''),
    token: String(opts.token || '') || readToken(opts.agentDir),
    api: 'openai-completions',
    source: overrideBase ? 'settings' : 'freepi'
  };
}

// Đảm bảo base luôn kết thúc bằng /v1 (client tự nối `/chat/completions`).
function normalizeBase(baseUrl) {
  const s = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!s) return FREEPI_BASE;
  if (/\/v1$/.test(s)) return s;
  return `${s}/v1`;
}

module.exports = { resolveEndpoint, normalizeBase, splitRef, expandKey, modelsFile, agentDir, FREEPI_BASE };
