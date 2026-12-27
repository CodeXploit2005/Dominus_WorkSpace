// Năng lực suy nghĩ của từng model: mức nào có, và cái núm đó điều khiển cái gì.
//
// Pi chỉ có một biến (thinkingLevel ∈ off/minimal/low/medium/high/xhigh/max); khác
// nhau là *dạng dây* gửi lên nhà cung cấp. Bảng dưới đây lấy đúng quy tắc của
// pi-ai 1.2.0 — chép lại từ source để GUI gọi đúng tên:
//
//   api/agent             | field gửi đi                    | nhãn UI
//   ----------------------|---------------------------------|-----------
//   openai-completions    | reasoning_effort                | Effort
//   openai-responses      | reasoning.effort                | Effort
//   azure-openai-responses| reasoning.effort                | Effort
//   openai-codex-responses| reasoning.effort                | Effort
//   anthropic-messages    | output_config.effort  (adaptive)| Effort
//                         | thinking.budget_tokens (cũ)     | Thinking
//   google-*              | thinkingLevel         (Gemini 3+)| Effort
//                         | thinkingBudget        (Gemini 2.5)| Thinking
//   bedrock / mistral     | adaptive → reasoning, còn lại budget
//
// "Adaptive" là mốc phân chia: model tự quyết nghĩ bao nhiêu, người dùng chỉ chọn
// mức ưu tiên ⇒ gọi là Effort. Model cũ ăn ngân sách token cố định ⇒ gọi là
// Thinking. Quy tắc mốc đó:
//   - Claude 4.6 trở lên (Opus/Sonnet 4.6, 4.7, 4.8, Opus 5, Sonnet 5, Haiku 5,
//     Fable 5, Mythos 5) ⇒ adaptive, pi gửi `output_config.effort`
//     (trong catalog pi đánh dấu bằng `compat.forceAdaptiveThinking === true`).
//   - Claude 4.5 trở về trước ⇒ chỉ có budget_tokens.
//   - Gemini 3 / Gemini 4 / Gemma 4 ⇒ thinkingLevel rời; Gemini 2.5 trở về trước ⇒ thinkingBudget.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const models = require('./models');

const EFFORT_APIS = new Set([
  'openai-completions', 'openai-responses', 'azure-openai-responses', 'openai-codex-responses'
]);
const BUDGET_APIS = new Set(['anthropic-messages', 'mistral-conversations', 'pi-messages']);
const GOOGLE_APIS = new Set(['google-generative-ai', 'google-vertex']);

// Thứ tự mức của pi (pi-ai/dist/models.js: EXTENDED_THINKING_LEVELS).
const ALL_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// Gemini dùng thinkingLevel rời thay vì thinkingBudget — chép đúng regex của
// pi-ai/dist/api/google-shared.js để GUI không lệch với pi.
function googleUsesLevel(id) {
  const s = String(id || '').toLowerCase();
  return /gemini-3(?:\.\d+)?-(?:pro|flash)/.test(s)
    || /gemini-(?:[4-9]|[1-9]\d)/.test(s)
    || s === 'gemini-flash-latest'
    || s === 'gemini-flash-lite-latest'
    || /gemma-?4/.test(s);
}

// Bedrock không có compat trong catalog, pi tự dò theo tên model — chép lại.
function bedrockIsAdaptive(id) {
  const s = String(id || '').toLowerCase().replace(/[\s_.:]+/g, '-');
  return ['opus-4-6', 'opus-4-7', 'opus-4-8', 'opus-5', 'sonnet-4-6', 'sonnet-5', 'haiku-5', 'fable-5']
    .some(k => s.includes(k));
}

// Mức mà pi sẽ cho chọn: map[level] === null là pi chặn; xhigh/max chỉ có khi map
// khai (giống getSupportedThinkingLevels).
function levelsFromMap(map) {
  const m = map && typeof map === 'object' ? map : null;
  return ALL_LEVELS.filter(level => {
    const mapped = m ? m[level] : undefined;
    if (mapped === null) return false;
    if (level === 'xhigh' || level === 'max') return mapped !== undefined;
    return true;
  });
}

// ---------------------------------------------------------------- catalog của pi

let catalogCache = null;

// Thư mục dữ liệu model của pi-ai (khai báo api/reasoning/thinkingLevelMap của từng
// model dựng sẵn). App không còn phụ thuộc pi-ai để CHẠY, nhưng dữ liệu này là thứ duy
// nhất biết Claude 5 là "adaptive" hay Gemini dùng level — nên vẫn đọc nếu có sẵn.
//
// Thứ tự tìm: biến môi trường → node_modules của app → npx cache (free-pi-cli) → npm global.
function piAiDataDir() {
  const rel = ['@earendil-works', 'pi-ai', 'dist', 'providers', 'data'];
  const roots = [];
  if (process.env.FP_PI_AI_DATA) roots.push(process.env.FP_PI_AI_DATA);
  roots.push(path.join(__dirname, 'node_modules', ...rel));
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const npx = path.join(local, 'npm-cache', '_npx');
  try {
    for (const d of fs.readdirSync(npx)) roots.push(path.join(npx, d, 'node_modules', ...rel));
  } catch {}
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  roots.push(path.join(appData, 'npm', 'node_modules', ...rel));
  for (const dir of roots) {
    try { if (fs.statSync(path.join(dir, 'openai.json')).isFile()) return dir; } catch {}
  }
  return null;
}

// Bảng 'provider/id' -> { api, reasoning, adaptive, map }. Đọc một lần rồi giữ.
//
// Mỗi file là một cây lồng nhau (khoá kiểu "chat:gpt-5", "classifier:gpt-6-luna")
// nên phải đi đệ quy tìm object có `id` + `api`, không đoán theo hình dạng file.
function catalog() {
  if (catalogCache) return catalogCache;
  const map = new Map();
  const dir = piAiDataDir();
  if (dir) {
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch {}
    const add = (m, fallbackProvider) => {
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;
      if (typeof m.api === 'string' && typeof m.id === 'string') {
        if (m.type !== 'classifier' && m.type !== 'image') {
          const provider = m.provider || fallbackProvider;
          map.set(`${provider}/${m.id}`.toLowerCase(), {
            api: m.api,
            reasoning: m.reasoning === true,
            adaptive: (m.compat && m.compat.forceAdaptiveThinking === true) || false,
            map: m.thinkingLevelMap || null
          });
        }
        return;
      }
      for (const v of Object.values(m)) add(v, fallbackProvider);
    };
    for (const file of files) {
      let json;
      try { json = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { continue; }
      add(json, file.replace(/\.json$/, ''));
    }
  }
  catalogCache = map;
  return map;
}

function invalidate() { catalogCache = null; }

// ---------------------------------------------------------------- tra cứu

// Nhãn theo api: 'effort' khi model tự quyết định độ sâu (chọn mức ưu tiên),
// 'thinking' khi phải đặt ngân sách token, 'none' khi không có suy nghĩ.
function registerOf({ api, adaptive, id }) {
  if (EFFORT_APIS.has(api)) return 'effort';
  if (GOOGLE_APIS.has(api)) return googleUsesLevel(id) ? 'effort' : 'thinking';
  if (api === 'anthropic-messages') return adaptive ? 'effort' : 'thinking';
  if (api === 'bedrock-converse-stream') return bedrockIsAdaptive(id) ? 'effort' : 'thinking';
  if (BUDGET_APIS.has(api)) return 'thinking';
  return 'thinking';
}

// Provider của gateway free-pi: mọi model đều đi qua openai-completions, nên luôn
// là núm effort — kể cả khi model gốc bên dưới là Claude hay Gemini.
const GATEWAY_PROVIDERS = new Set(['free-pi', 'particle', 'fusion', 'free-pi-defense']);

// Thông tin đầy đủ cho một model "provider/id" mà GUI đang hiển thị.
// source: catalog | models.json | gateway | guess
function capsFor(provider, id) {
  const prov = String(provider || '');
  const modelId = String(id || '');

  // 1) Endpoint tự thêm của người dùng: đọc thẳng models.json.
  const custom = models.readModels().data.providers || {};
  const p = custom[prov];
  if (p) {
    const list = Array.isArray(p.models) ? p.models : [];
    const m = list.find(x => x && x.id === modelId) || {};
    const api = m.api || models.apiForModel(p, modelId) || 'openai-completions';
    const declared = m.reasoning === true || m.reasoning === false;
    const reasoning = m.reasoning === true;
    const adaptive = (m.compat && m.compat.forceAdaptiveThinking === true) || false;
    const levels = levelsFromMap(m.thinkingLevelMap);
    return {
      provider: prov, id: modelId, api, declared, reasoning,
      adaptive, levels,
      register: reasoning ? registerOf({ api, adaptive, id: modelId }) : 'none',
      source: declared ? 'models.json' : 'guess',
      levelMap: m.thinkingLevelMap || null
    };
  }

  // 2) Catalog của pi (provider dựng sẵn: anthropic, openai, google…).
  const hit = catalog().get(`${prov}/${modelId}`.toLowerCase());
  if (hit) {
    return {
      provider: prov, id: modelId, api: hit.api, declared: true,
      reasoning: hit.reasoning, adaptive: hit.adaptive,
      levels: levelsFromMap(hit.map),
      register: hit.reasoning ? registerOf({ api: hit.api, adaptive: hit.adaptive, id: modelId }) : 'none',
      source: 'catalog',
      levelMap: hit.map
    };
  }

  // 3) Gateway free-pi: catalog của tài khoản do gateway trả về lúc chạy, không có
  //    trong file nào trên đĩa — mọi model đều là openai-completions.
  return {
    provider: prov, id: modelId, api: 'openai-completions', declared: true,
    reasoning: true, adaptive: false,
    levels: levelsFromMap(null),
    register: GATEWAY_PROVIDERS.has(prov.toLowerCase()) ? 'effort' : registerOf({ api: 'openai-completions', adaptive: false, id: modelId }),
    source: 'gateway',
    levelMap: null
  };
}

// Bảng cho toàn bộ model đang thấy trong menu, để renderer không phải gọi từng
// cái một.
function capsForAll(list) {
  const out = {};
  for (const row of Array.isArray(list) ? list : []) {
    if (!row || !row.provider || !row.id) continue;
    out[`${row.provider}/${row.id}`] = capsFor(row.provider, row.id);
  }
  return out;
}

module.exports = {
  capsFor, capsForAll, registerOf, levelsFromMap, invalidate,
  piAiDataDir, catalog, ALL_LEVELS, EFFORT_APIS, GOOGLE_APIS, BUDGET_APIS
};
