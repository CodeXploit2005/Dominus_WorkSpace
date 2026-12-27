// Test Ultimate Retry: (1) bật/tắt phải áp vào TAB THẬT, không phải summary;
// (2) vòng retry đọc lại cấu hình MỖI lần thử (bật giữa lượt vẫn có hiệu lực).
// Chạy: node scripts/test-ultimate-retry.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-retry-'));
process.env.FP_AGENT_DIR = tmp;

// tabs.js -> cli.js -> electron: chỉ cần app.getPath cho test.
const load = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'electron') return { app: { getPath: () => tmp, isPackaged: false } };
  return load.apply(this, arguments);
};
const { TabManager } = require('../tabs');
Module._load = load;

// (1) retry:apply phải gọi được method trên tab thật.
{
  const m = new TabManager({});
  const calls = [];
  const real = { id: 'a', summary: () => ({ id: 'a' }), setUltimateRetry: (on, max) => calls.push([on, max]) };
  m.tabs.set('a', real);
  m.order.push('a');
  assert.equal(m.instances()[0], real, 'instances() trả tab thật');
  assert.deepEqual(m.list(), [{ id: 'a' }], 'list() vẫn chỉ trả summary');
  for (const t of m.instances()) if (typeof t.setUltimateRetry === 'function') t.setUltimateRetry(true, -1);
  assert.deepEqual(calls, [[true, -1]], 'setUltimateRetry được gọi trên tab thật');
}

// (2) Lỗi 503 hàng đợi phải được thử lại; bật Ultimate Retry GIỮA lượt cũng ăn.
const { AgentTab, isTransientTurnError } = require('../agent/agent-tab');
assert.equal(isTransientTurnError({
  ok: false, stopped: 'error',
  error: { code: 'queue_full', message: 'máy chủ đang bận/hàng đợi đầy (HTTP 503)' }
}), true, 'queue_full là lỗi tạm thời');

const realSetTimeout = global.setTimeout;
global.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, 0, ...a);   // bỏ chờ backoff
const okReply = () => ({
  text: 'xong', reasoning: '', toolCalls: [],
  usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, model: 'free-pi/particle'
});
const busy = () => {
  const e = new Error('máy chủ đang bận/hàng đợi đầy (HTTP 503): admission queue is full');
  e.code = 'queue_full';
  return e;
};

(async () => {
  try {
    // 2a: retryMax = 2, lỗi 2 lần rồi xong.
    let n = 0;
    const tab = new AgentTab({
      folder: tmp, model: 'free-pi/particle', ultimateRetry: true, retryMax: 3,
      client: { chat: async () => { if (++n <= 2) throw busy(); return okReply(); } }
    });
    const res = await tab._turn('thử');
    assert.equal(res.ok, true, 'lượt cuối phải thành công');
    assert.equal(n, 3, 'đúng 3 lần gọi (2 lỗi + 1 thành công)');
    assert.ok(tab.logLines.some(l => l.includes('Ultimate Retry 1/3')), 'có log retry 1/3');

    // 2b: bắt đầu TẮT (max -1), bật trong lúc lỗi đầu tiên ⇒ vẫn phải thử lại.
    let m = 0;
    const tab2 = new AgentTab({
      folder: tmp, model: 'free-pi/particle', ultimateRetry: false, retryMax: -1,
      client: {
        chat: async () => {
          m++;
          if (m === 1) { tab2.setUltimateRetry(true, -1); throw busy(); }
          return okReply();
        }
      }
    });
    const res2 = await tab2._turn('thử');
    assert.equal(res2.ok, true, 'bật giữa lượt: lần thử lại thành công');
    assert.equal(m, 2, 'đã thử lại đúng 1 lần');
    assert.ok(tab2.logLines.some(l => l.includes('Ultimate Retry 1/∞')), 'log hiện ∞');
    console.log('ok: Ultimate Retry áp vào tab thật + đọc cấu hình lại mỗi lần thử');
  } finally {
    global.setTimeout = realSetTimeout;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
