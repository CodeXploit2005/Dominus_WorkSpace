// Số liệu tài khoản free-pi, đọc từ API thật của freepi.ai.
//
// Nguồn: GET https://api.freepi.ai/me/stats — cùng JWT mà CLI đang dùng (lưu ở
// ~/.free-pi/agent/credentials.json, field `token`). Endpoint này là thứ trang
// https://freepi.ai/dashboard/usage hiển thị, nên số ở footer khớp dashboard:
//   remaining_credits_today / allowance_credits  → credits còn lại / trần ngày
//   bonus_wallet_credits                          → ví credits (mua/thưởng)
//   prompt_tokens_today + completion_tokens_today → token hôm nay
//   lifetime.prompt_tokens + lifetime.completion_tokens → tổng token đã dùng
//   lifetime.request_count, request_count_today   → số request
//
// Token chỉ được đọc để gắn header, không ghi log, không trả về renderer.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STATS_URL = 'https://api.freepi.ai/me/stats';
const TTL_MS = 120000;   // 2 phút: đủ mới, không spam API
const TIMEOUT_MS = 10000;

let cache = { at: 0, value: null };

// Tôn trọng home riêng của app (agent/home.js): máy không cài CLI vẫn đọc đúng chỗ và
// test không bị "dính" credentials thật của người dùng.
function credentialsPath() {
  try {
    const { findFile } = require('./agent/home');
    const hit = findFile('credentials.json');
    if (hit) return hit;
  } catch {}
  return path.join(os.homedir(), '.free-pi', 'agent', 'credentials.json');
}

function readToken() {
  try {
    const json = JSON.parse(fs.readFileSync(credentialsPath(), 'utf8'));
    return typeof json.token === 'string' ? json.token : '';
  } catch {
    return '';
  }
}

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

async function fetchStats() {
  const token = readToken();
  // code:'no_account' để renderer biết đây KHÔNG phải lỗi mạng — máy này chỉ dùng
  // provider tự thêm, nên ẩn hẳn phần số dư FreePi thay vì báo lỗi.
  if (!token) return { ok: false, code: 'no_account', error: 'chưa đăng nhập tài khoản trong Dominus' };
  let res;
  try {
    res = await fetch(STATS_URL, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (err) {
    return { ok: false, error: `Không kết nối được ${STATS_URL}: ${String((err && err.message) || err)}` };
  }
  if (res.status === 401) return { ok: false, status: 401, error: 'token tài khoản đã hết hạn — hãy cập nhật lại kết nối API' };
  if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  let j = null;
  try { j = await res.json(); } catch {}
  if (!j || typeof j !== 'object') return { ok: false, error: 'không phải JSON' };

  const life = j.lifetime || {};
  const promptToday = num(j.prompt_tokens_today);
  const completionToday = num(j.completion_tokens_today);
  const promptLife = num(life.prompt_tokens);
  const completionLife = num(life.completion_tokens);
  return {
    ok: true,
    url: STATS_URL,
    at: Date.now(),
    handle: j.handle || '',
    tier: j.tier || '',
    lane: j.lane || '',
    refillAt: j.refill_at || '',
    // credits trong ngày
    allowanceCredits: num(j.allowance_credits),
    remainingCredits: num(j.remaining_credits_today),
    usedCredits: Math.max(0, num(j.allowance_credits) - num(j.remaining_credits_today)),
    // ví
    bonusCredits: num(j.bonus_wallet_credits ?? j.bonus_credits),
    premiumCredits: num(j.premium_credits),
    creditUsd: num(j.credit_usd),
    // token
    promptTokensToday: promptToday,
    completionTokensToday: completionToday,
    todayTokens: promptToday + completionToday,
    promptTokensLifetime: promptLife,
    completionTokensLifetime: completionLife,
    lifetimeTokens: promptLife + completionLife,
    // request & tiền
    requestCountToday: num(j.request_count_today),
    lifetimeRequests: num(life.request_count),
    spentUsdToday: num(j.spent_usd_today),
    capUsdToday: num(j.cap_usd_today),
    spentUsdLifetime: num(life.spent_usd)
  };
}

// force = true để bỏ qua cache (bấm làm mới, hoặc sau khi đổi provider).
// ttlMs: thời gian sống của cache — ui-theme đặt nhịp cập nhật ngắn hơn 2 phút thì
// truyền TTL theo nhịp đó, nếu không thì nửa số lần đọc trả lại số cũ.
async function read({ force = false, ttlMs } = {}) {
  const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : TTL_MS;
  if (!force && cache.value && Date.now() - cache.at < ttl) return cache.value;
  const value = await fetchStats();
  // Lỗi thì vẫn giữ cache cũ để footer không nhảy về trống.
  if (value.ok) cache = { at: Date.now(), value };
  return value.ok ? value : { ...value, stale: cache.value && cache.value.ok ? cache.value : null };
}

module.exports = { read, fetchStats, STATS_URL, credentialsPath };
