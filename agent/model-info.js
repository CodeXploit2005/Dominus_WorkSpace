// agent/model-info.js — cửa sổ ngữ cảnh + trần output của từng model FreePi.
//
// Chép NGUYÊN VĂN bảng của CLI (`src/provider.ts` trong bundle free-pi-cli) để nén ngữ
// cảnh tính đúng ngưỡng 90% cho từng model thay vì đoán 128k cho tất cả.
//
// Cách CLI xác định cửa sổ: lấy phần sau dấu "/" cuối cùng của id, tra bảng; model
// `deepseek-v4.1-flash*`/`deepseek-v4-flash*` dùng 420k; còn lại 262 144.
const CONTEXT_WINDOW = 420000;
const UNKNOWN_MODEL_WINDOW = 262144;
const MAX_OUTPUT_TOKENS = 32768;

const CONTEXT_WINDOWS = {
  particle: 420000,
  'deepseek-v4-flash': 420000,
  'deepseek-v4-pro': 420000,
  'glm-5.3-flash': 420000,
  'hy4-flash': 420000,
  'ling-3.1-flash': 420000,
  'solar-mini-4': 420000,
  fusion: 420000,
  '🧨 fusion': 420000,
  'ling-3.0-tiny': 262144,
  'ling-3.0-flash': 262144,
  'qwen3.5-35b-darkbloom': 262144,
  'gpt-oss-20b': 131072,
  'qwen3.7-flash': 185000,
  'gpt-6.2-astra': 195000,
  'savant-1.4': 3400000,
  'deepseek-v4.1-flash-1017-ultrafast': 200000,
  'deepseek-v4.1-flash-600tps': 200000,
  'abliterated-large-v2': 200000
};

// 'free-pi/particle' → 'particle'; 'bansos/deepseek/x' → 'x' (giống CLI).
function modelId(ref) {
  const s = String(ref == null ? '' : ref).trim();
  if (!s) return '';
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

// Cửa sổ ngữ cảnh cho model của provider NGOÀI (không có trong bảng FreePi). Đoán theo
// họ model; đây chỉ là con số dùng để quyết định lúc nén ngữ cảnh — đoán thấp thì nén
// sớm (an toàn), đoán cao thì có thể bị server trả 400 “context length exceeded”.
const FAMILY_WINDOWS = [
  [/^claude/i, 200000],                       // Claude 3/4/5
  [/^gpt-(5|6)/i, 400000],                     // GPT-5/6
  [/^gpt-4/i, 128000],
  [/^(o3|o4)/i, 200000],
  [/^gemini-(2|3|4)/i, 1000000],
  [/^(glm-4\.[5-9]|glm-5)/i, 200000],
  [/^(kimi-k?(2|3))/i, 256000],
  [/^(qwen(2\.5|3|4)|qwq)/i, 131072],
  [/^grok-[3-9]/i, 256000],
  [/^deepseek-(v3|r1)/i, 128000],
  [/^minimax-m[23]/i, 200000]
];

function contextWindowFor(ref) {
  // LƯU Ý (sửa 11/12, lỗi "mất ngữ cảnh" của provider ngoài): model of provider TỰ
  // THÊM như suppertoken (SuperToken) có id rất giống model FreePi (vd
  // `st/deepseek-v4.1-flash-free`). Trước đây bảng FreePi được tra TRƯỚC nên app xem
  // nó là 420k (và nén ngữ cảnh không bao giờ kích hoạt cho tới khi gửi quá tải lên
  // server ⇒ model quên việc đang làm). Khai báo `contextWindow` trong models.json của
  // NGƯỜI DÙNG phải ưu tiên hơn bảng — chỉ dùng bảng cho provider free-pi/particle.
  const declared = declaredWindow(ref);
  if (declared) return declared;

  const isFreePi = /^(free-pi|particle)\/?/i.test(String(ref || '').trim());
  const id = modelId(ref);
  if (isFreePi) {
    if (CONTEXT_WINDOWS[id]) return CONTEXT_WINDOWS[id];
    if (id.startsWith('deepseek-v4.1-flash') || id.startsWith('deepseek-v4-flash')) return CONTEXT_WINDOW;
  }
  // Model provider ngoài: đoán theo họ trước, rồi tới khai báo trong models.json.
  for (const [re, n] of FAMILY_WINDOWS) {
    if (re.test(id)) return n;
  }
  return UNKNOWN_MODEL_WINDOW;
}

// Cửa sổ ngữ cảnh khai trong models.json (provider/model).
function declaredWindow(ref) {
  try {
    const { data } = require('./home').readJson('models.json');
    if (!data || typeof data !== 'object') return 0;
    const s = String(ref || '');
    const i = s.indexOf('/');
    const provider = i > 0 ? s.slice(0, i) : '';
    const id = i > 0 ? s.slice(i + 1) : s;
    const p = provider && data.providers ? data.providers[provider] : null;
    const m = p && Array.isArray(p.models) ? p.models.find(x => x && x.id === id) : null;
    const n = Number(m && (m.contextWindow || m.context_window || p && p.contextWindow));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch { return 0; }
}

module.exports = {
  CONTEXT_WINDOW, UNKNOWN_MODEL_WINDOW, MAX_OUTPUT_TOKENS, CONTEXT_WINDOWS,
  modelId, contextWindowFor
};
