// agent/model-guard.js — phát hiện gateway FreePi TỰ ĐỔI model (không phải người dùng chọn).
//
// VÌ SAO CẦN: client gửi `"model": "particle"` nhưng KHÔNG quyết định ai trả lời. Server
// trả về `chunk.model` khác ⇒ pi (và app) chỉ ghi nhận rồi thôi: không cảnh báo, không
// dừng. Đo trên máy này (session 2026-12-09T17-28-54): 128 request khai báo
// `free-pi/particle` nhưng thực tế chạy `deepseek-v4-flash-0731`, context 310k–396k
// token/request ⇒ ~46,7M token × ~200 credit/M ≈ 9.000 credit.
//
// CÁCH NHẬN BIẾT: so "họ" (family) của model khai báo với model thực phục vụ. Engine
// thật luôn có đuôi khác ("-0731", "-1017", tiền tố provider) nên so nguyên tên sẽ báo
// động giả mọi lượt. Đo thật 10/12 bằng chính gateway:
//   gửi "particle"            → served "particle-ai/particle-1"          ✓ cùng họ
//   gửi "deepseek-v4.1-flash"  → served "deepseek-ai/deepseek-v41-flash-1017" ✓ cùng họ
//   khai báo particle, served deepseek-…                               ✗ ĐỔI
//
// Mức độ tốn credit (đo từ log người dùng, ~200 credit/M token):
//   117M–211M token qua Particle-1  → 0 credit
//   46,7M token qua engine khác     → ~9.000 credit
// Nên coi họ `particle` là miễn phí, mọi họ khác là CÓ THỂ tốn credit.

// Họ model = chuỗi chữ cái đầu của tên, bỏ provider và phần số/phiên bản.
//   "deepseek-ai/deepseek-v41-flash-1017" -> "deepseek"
//   "particle-ai/particle-1"              -> "particle"
//   "glm-5.3-flash"                       -> "glm"
function family(id) {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return '';
  const bare = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  const m = /^[a-z]+/.exec(bare);
  return m ? m[0] : '';
}

// Token "đủ nghĩa" của một id: bỏ provider, bỏ số thuần (phiên bản/ngày) và các
// từ đệm như "free"/"ai".
//   "subq-savant-1.4-free" -> ["subq","savant"]
//   "particle-ai/particle-1" -> ["particle"]
const FILLER = new Set(['free', 'ai', 'chat', 'latest', 'preview', 'instruct', 'base', 'model']);
function coreTokens(id) {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return [];
  const bare = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  // Tách cả ranh giới CHỮ↔SỐ ("glm5.3flash" -> glm|5|3|flash) rồi mới bỏ số/từ đệm:
  // không tách thì "glm5" là một token và không bao giờ khớp "glm".
  const parts = bare.split(/[^a-z0-9]+/).flatMap(t => t.split(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/));
  return [...new Set(parts.filter(t => t.length > 1 && !/^\d+$/.test(t) && !FILLER.has(t)))];
}

// Bản "phẳng" của một id: bỏ provider + bỏ MỌI dấu phân cách, chữ thường.
//   "glm-5.3-flash"            -> "glm53flash"
//   "glm5.3flash"              -> "glm53flash"   (cùng model, gateway viết khác)
//   "deepseek-ai/deepseek-v41-flash-1017" -> "deepseekv41flash1017"
// CẦN có bước này: gateway hay trả tên đã bỏ gạch nối (glm5.3flash) nên so token
// thô sẽ ra ["glm","flash"] vs ["glm5","3flash"] ⇒ báo động giả "tự đổi model".
function flatId(id) {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return '';
  const bare = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  return bare.replace(/[^a-z0-9]+/g, '');
}

// Bỏ đuôi ngày/build (segment cuối là cụm ≥ 3 chữ số) rồi mới làm phẳng:
//   "deepseek-ai/deepseek-v41-flash-1017" -> "deepseekv41flash"
//   "claude-opus-5.5-20260101"            -> "claudeopus55"
// Phải cắt TRƯỚC khi bỏ dấu phân cách: bỏ dấu trước thì "5.5" + "20260101" dính
// thành một cụm số và bị cắt sạch, làm 5.5 ≡ 5.4.
function noBuild(id) {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return '';
  const bare = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  return bare.replace(/[-_.:](\d{3,})$/, '').replace(/[^a-z0-9]+/g, '');
}

// Phiên bản của model = nhóm số ĐẦU TIÊN trong id, bỏ hết dấu phân cách.
//   "glm-5.3-flash"                        -> "53"
//   "glm5.3flash"                          -> "53"
//   "deepseek-v4.1-flash"                  -> "41"
//   "deepseek-ai/deepseek-v41-flash-1017"  -> "41"
//   "particle-ai/particle-1"               -> "1"
function versionOf(id) {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return '';
  const bare = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  // Chỉ gộp số theo '.' và '_' (phiên bản). Dấu '-' là RANH GIỚI segment nên
  // "5.5-20260101" phải ra "55", không phải "5520260101".
  const m = /(\d+(?:[._]\d+)*)/.exec(bare);
  if (!m) return '';
  return m[1].replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
}

// Cùng một model hay không. Ba mức, dễ đến khó:
//   1) giống hệt sau khi bỏ dấu:  glm-5.3-flash ≡ glm5.3flash
//   2) giống sau khi bỏ đuôi build: deepseek-v4.1-flash ≡ …-v41-flash-1017
//   3) mọi token của bên NGẮN nằm trong bên dài: savant-1.4 ≡ subq-savant-1.4-free
// Nhờ vậy "gemini-4-carbon" vẫn khác "gemini-4-hydrogen".
function sameModel(a, b) {
  const fa = flatId(a);
  const fb = flatId(b);
  if (!fa || !fb) return false;
  if (fa === fb) return true;
  if (noBuild(a) === noBuild(b)) return true;
  // Cùng họ nhưng KHÁC phiên bản thì là model khác: "glm-5.3-flash" vs
  // "glm-5.4-flash" (tên token giống nhau nên bước dưới sẽ nhầm là cùng model).
  const va = versionOf(a);
  const vb = versionOf(b);
  if (va && vb && va !== vb) return false;
  const A = coreTokens(a);
  const B = coreTokens(b);
  if (!A.length || !B.length) return false;
  const [small, big] = A.length <= B.length ? [A, B] : [B, A];
  const set = new Set(big);
  return small.every(t => set.has(t));
}

// Họ được đo là KHÔNG tốn credit. Người dùng đổi được qua settings.freeFamilies —
// gateway có thể thêm họ miễn phí mới mà app không cần phát hành bản mới.
const FREE_FAMILIES = new Set(['particle']);

function freeSet(extra) {
  const set = new Set(FREE_FAMILIES);
  for (const f of Array.isArray(extra) ? extra : []) {
    const v = String(f || '').trim().toLowerCase();
    if (v) set.add(v);
  }
  return set;
}

// Trả null nếu không có gì bất thường; ngược lại là bản ghi để UI hiện banner + tạm dừng.
// Thiếu dữ liệu (chưa có served, chưa biết declared) ⇒ KHÔNG đoán.
function detectSwap({ declared, served, freeFamilies } = {}) {
  if (!served) return null;
  if (!declared) return null;
  if (!family(declared) || !family(served)) return null;
  // Chỉ báo khi model THỰC SỰ khác model đang chọn (không so với một model mặc định).
  if (sameModel(declared, served)) return null;
  return { declared: String(declared || ''), served: String(served), billable: !freeSet(freeFamilies).has(family(served)) };
}

// Câu thông báo cho người dùng: nói đúng cái đã xảy ra và hậu quả.
function swapMessage(swap) {
  const served = String((swap && swap.served) || '?');
  const declared = String((swap && swap.declared) || '');
  const from = declared ? ` (bạn chọn ${declared})` : '';
  const why = 'vì pool model miễn phí đã quá tải';
  const cost = swap && swap.billable
    ? 'Lượt này BỊ TÍNH CREDIT (ước tính ~200 credit mỗi 1M token).'
    : 'Model này có thể vẫn miễn phí, nhưng khác model bạn chọn.';
  return `Gateway tự đổi sang model ${served}${from} ${why}. ${cost} Bấm "Tiếp tục" nếu bạn đồng ý dùng model đó.`;
}

module.exports = { family, coreTokens, flatId, versionOf, sameModel, detectSwap, swapMessage, freeSet, FREE_FAMILIES };
