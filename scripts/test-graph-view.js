// Test headless cho phần xếp đồ thị + kéo/zoom trong ui-graph.js.
// Chạy: node scripts/test-graph-view.js
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const code = fs.readFileSync(path.join(__dirname, '..', 'ui-graph.js'), 'utf8');
const sandbox = {
  window: {},
  document: {
    addEventListener() {},
    getElementById() { return null; },
    querySelectorAll() { return []; },
    createElementNS() { return {}; },
    createElement() { return {}; }
  },
  console
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox);

const T = sandbox.window.FP._graphTest;
assert.ok(T && T.wirePanZoom, 'FP._graphTest phải được export');

// ---------------------------------------------------------------- kiểu xếp
// 60 node, 5 cụm, cạnh nối vòng + vài cạnh chéo (xác định, không random).
const nodes = [];
for (let i = 0; i < 60; i++) nodes.push({ id: `n${i}`, label: `node ${i}`, community: i % 5, deg: i % 7 });
const links = [];
for (let i = 0; i < 60; i++) links.push({ source: `n${i}`, target: `n${(i + 1) % 60}`, relation: 'next' });
for (let i = 0; i < 60; i += 7) links.push({ source: `n${i}`, target: `n${(i + 29) % 60}`, relation: 'jump' });

for (const id of ['rings', 'disc', 'lattice', 'force']) {
  const pos = T[`layout${id[0].toUpperCase()}${id.slice(1)}`](nodes, links);
  assert.strictEqual(pos.size, nodes.length, `${id}: phải có đủ vị trí cho mọi node`);
  for (const q of pos.values()) {
    assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y), `${id}: toạ độ phải hữu hạn`);
  }
}

const rings = T.layoutRings(nodes);
const force = T.layoutForce(nodes, links);
let moved = 0;
for (const [id, q] of force) {
  const r = rings.get(id);
  if (Math.hypot(q.x - r.x, q.y - r.y) > 1) moved++;
}
assert.ok(moved > nodes.length * 0.5, 'force phải dời phần lớn node khỏi vị trí vòng cụm');

// Chống chồng lấn: sau layoutPositions (có bước relax) mọi cặp node phải đủ xa nhau.
const laid = T.layoutPositions(nodes, links);
const pts = [...laid.values()];
let minD = Infinity;
for (let i = 0; i < pts.length; i++) {
  for (let j = i + 1; j < pts.length; j++) minD = Math.min(minD, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y));
}
assert.ok(minD > 20, `node phải được dãn ra, không chồng lấn (min ${minD.toFixed(1)})`);

// ---------------------------------------------------------------- kéo / zoom

// <svg> giả: lưu handler, CTM cho trước, không cần DOM thật.
function fakeSvg(inv) {
  const handlers = {};
  const svg = {
    style: {},
    getScreenCTM: () => ({ inverse: () => inv }),
    setPointerCapture() {},
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    fire(type, ev) { for (const fn of handlers[type] || []) fn({ preventDefault() {}, ...ev }); }
  };
  return svg;
}

// CTM nghịch đảo = identity ⇒ 1 px = 1 đơn vị user.
const view = { scale: 1, tx: 0, ty: 0, g: { setAttribute() {} } };
const svg = fakeSvg({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
T.wirePanZoom(svg, view);

svg.fire('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
svg.fire('pointermove', { pointerId: 1, clientX: 150, clientY: 130 });
assert.strictEqual(view.tx, 50, 'kéo phải bám 1:1 theo chuột');
assert.strictEqual(view.ty, 30, 'kéo phải bám 1:1 theo chuột');

// Đang zoom 2× vẫn phải kéo 1:1 (lỗi cũ: chia thêm 1/scale ⇒ chậm gấp đôi).
view.scale = 2;
view.tx = 0; view.ty = 0;
svg.fire('pointerdown', { button: 0, pointerId: 2, clientX: 0, clientY: 0 });
svg.fire('pointermove', { pointerId: 2, clientX: 40, clientY: 0 });
assert.strictEqual(view.tx, 40, 'zoom 2× không được làm kéo chậm đi');

// CTM có tỉ lệ 0.5 (2 px màn hình = 1 đơn vị user) ⇒ 40 px = 20 đơn vị.
const view2 = { scale: 1, tx: 0, ty: 0, g: { setAttribute() {} } };
const svg2 = fakeSvg({ a: 0.5, b: 0, c: 0, d: 0.5, e: 0, f: 0 });
T.wirePanZoom(svg2, view2);
svg2.fire('pointerdown', { button: 0, pointerId: 3, clientX: 0, clientY: 0 });
svg2.fire('pointermove', { pointerId: 3, clientX: 40, clientY: 0 });
assert.strictEqual(view2.tx, 20, 'phải quy đổi px → đơn vị user qua CTM');

// Zoom phải neo tại con trỏ: điểm dưới chuột không đổi.
const view3 = { scale: 1, tx: 0, ty: 0, g: { setAttribute() {} } };
const svg3 = fakeSvg({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
T.wirePanZoom(svg3, view3);
svg3.fire('wheel', { deltaY: -1, clientX: 200, clientY: 100 });
assert.ok(Math.abs((200 - view3.tx) / view3.scale - 200) < 1e-9, 'zoom phải neo theo trục x tại con trỏ');
assert.ok(Math.abs((100 - view3.ty) / view3.scale - 100) < 1e-9, 'zoom phải neo theo trục y tại con trỏ');

console.log('ok: 4 kiểu xếp + dãn cách chống chồng lấn + kéo 1:1 khi zoom + quy đổi CTM + zoom neo con trỏ');
