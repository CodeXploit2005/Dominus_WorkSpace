// ui-graph.js — khung "Đồ thị tri thức" chuẩn Obsidian / Linear (chỉ đọc + tương tác).
// Hai nơi dùng CHUNG một bộ vẽ:
//   1. #graphPanel   — cột phải trong tab Chat, mở/đóng cùng cột panel Nhật ký.
//   2. #maGraphWrap  — toàn khung khi chọn chế độ [ Đồ thị ] ở tab Multi-agent.
//
// Vẽ bằng <svg> tự dựng, KHÔNG phụ thuộc CDN ngoài (chạy 100% offline).
// Tính năng nổi bật:
//   · Cạnh cong Bezier mềm dịu phân cấp (trong cụm vs liên cụm) tránh rối mắt
//   · Vùng quầng phân cụm (cluster halo) + nhãn cụm ngữ nghĩa
//   · Chế độ Spotlight chuẩn Obsidian khi rê hoặc chọn nút (làm mờ nút/cạnh ngoài)
//   · Thanh tìm kiếm nổi (Search), bộ lọc cụm bấm trực tiếp (Cluster Pills),
//     bảng Inspector chi tiết file:dòng + danh sách liên kết Gọi tới / Được gọi bởi,
//     và thanh điều khiển Zoom (+/- / Vừa khung).
(function () {
  const FP = (window.FP = window.FP || {});
  const $ = id => document.getElementById(id);

  const MAX_DRAW = 420;             // trần node vẽ ở panel phải
  const view = () => ({ scale: 1, tx: 0, ty: 0, svg: null, g: null, vb: null, onZoomChange: null });

  // Các kiểu xếp người dùng chọn được từ nút "Kiểu xếp" (nhớ trong settings.graphLayout).
  const LAYOUTS = [
    { id: 'rings', name: 'Vòng cụm' },
    { id: 'disc', name: 'Đĩa cụm' },
    { id: 'lattice', name: 'Lưới cụm' },
    { id: 'force', name: 'Lực theo cạnh' }
  ];

  const state = {
    open: false,                    // panel phải
    maOpen: false,                  // khung Đồ thị trong tab MA
    layout: 'rings',                // kiểu xếp đang chọn (dùng chung 2 khung)
    tabId: null,
    payload: null,                  // dữ liệu panel phải
    maPayload: null,                // dữ liệu panel MA
    status: null,
    hot: new Set(),                 // label đang được model đọc
    error: '',                      // lỗi dựng gần nhất
    mainView: view(),
    maView: view(),
    hotTimer: null
  };

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Bảng màu hài hoà chuẩn Obsidian / Linear — rõ nét trên cả Dark và Light mode, không chói gắt.
  const PALETTE = [
    '#818cf8', '#38bdf8', '#34d399', '#f59e0b', '#c084fc', '#fb7185',
    '#2dd4bf', '#60a5fa', '#fb923c', '#a78bfa', '#4ade80', '#f472b6'
  ];
  const communityColor = c => (c == null || c < 0)
    ? '#94a3b8'
    : PALETTE[((c % PALETTE.length) + PALETTE.length) % PALETTE.length];

  // ---------------------------------------------------------------- panel phải

  FP.graphSetVisible = function (on) {
    const panel = $('graphPanel');
    if (!panel) return;
    const want = on === undefined ? panel.hidden : !!on;
    const term = $('termPanel');
    if (want && term && !term.hidden && FP.toggleTermPanel) FP.toggleTermPanel(false);
    panel.hidden = !want;
    state.open = want;
    const b = document.querySelector('main.body');
    if (b) b.classList.toggle('split-graph', want);
    const sp = $('graphSplit');
    if (sp) sp.hidden = !want;
    const btn = $('showGraph');
    if (btn) btn.classList.toggle('on', want);
    if (want) FP.graphRefresh(); else state.tabId = null;
  };

  FP.graphToggle = function () {
    const panel = $('graphPanel');
    FP.graphSetVisible(panel ? panel.hidden : true);
  };

  FP.graphNote = function (text) {
    const el = $('graphNote');
    if (el) el.textContent = String(text || '');
  };

  // Nạp trạng thái + dữ liệu rồi vẽ. opts.force = dựng lại trước khi vẽ.
  FP.graphRefresh = async function (opts = {}) {
    const at = FP.activeTab && FP.activeTab();
    const tabId = at && at.id;
    if (!tabId) return;
    state.tabId = tabId;
    if (opts.force) {
      FP.graphNote('Đang dựng đồ thị… (lần đầu có thể mất vài giây)');
      state.error = '';
      try {
        const r = await window.freePi.graphBuild(tabId, !!opts.hard);
        if (!r || !r.ok) state.error = `Dựng thất bại: ${(r && (r.error || r.code)) || 'không rõ lỗi'}`;
        else if (r.code === 'recent' || r.code === 'empty') state.error = 'Đồ thị rỗng — kiểm tra lại thư mục tab (có file code không?) rồi bấm Dựng lại.';
      } catch (err) {
        state.error = `Dựng thất bại: ${(err && err.message) || err}`;
      }
      if (state.error) FP.graphNote(state.error);
    }
    let st = null, data = null;
    try {
      st = await window.freePi.graphStatus(tabId);
      data = await window.freePi.graphData(tabId);
    } catch (err) {
      FP.graphNote(`Không đọc được đồ thị: ${err && err.message}`);
      return;
    }
    if (state.tabId !== tabId) return;
    state.status = st;
    state.payload = data && data.ok ? data : null;
    FP.graphPaint();
  };

  // Thẻ trạng thái rỗng trực quan, có hướng dẫn và nút bấm ngay chính giữa.
  function renderGraphEmptyCard(target, st) {
    const hasPy = !(st && st.python === false);
    const title = hasPy
      ? (target === 'ma' ? 'Chưa dựng Đồ thị tri thức cho phiên Multi-agent' : 'Tab này chưa có Đồ thị tri thức')
      : 'Chưa sẵn sàng công cụ quét Graphify';
    const desc = hasPy
      ? (target === 'ma'
        ? 'Quét cấu trúc hàm, class và liên kết import để mọi Agent trong tab cùng tra cứu bản đồ kiến trúc dự án.'
        : 'Quét mã nguồn trong thư mục của tab để gom cụm kiến trúc trực quan và giúp AI định vị hàm/class tức thì.')
      : esc((st && st.pythonError) || 'Không tìm thấy runtime Python / graphify để quét mã nguồn trên máy.');
    const btnLabel = hasPy ? 'Quét &amp; Dựng đồ thị ngay' : 'Kiểm tra lại';

    return `<div class="graph-empty">
      <div class="ge-card">
        <div class="ge-emblem" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="6" r="2.6"/><circle cx="18" cy="18" r="2.6"/>
            <path d="m8.3 10.8 7.4-3.6"/><path d="m8.3 13.2 7.4 3.6"/><path d="M18 8.6v6.8" stroke-dasharray="2 2.5"/>
          </svg>
        </div>
        <div class="ge-title">${title}</div>
        <div class="ge-desc${hasPy ? '' : ' warn'}">${desc}</div>
        <button type="button" class="ge-cta${hasPy ? '' : ' secondary'}" data-gbuild="${target}">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>
          <span>${btnLabel}</span>
        </button>
        <div class="ge-tags">
          <span>Phân cụm kiến trúc</span>
          <span>Spotlight tương tác</span>
          <span>Tự sáng khi AI đọc</span>
        </div>
      </div>
    </div>`;
  }

  // Vẽ lại panel phải từ state.payload (không gọi IPC).
  FP.graphPaint = function () {
    const host = $('graphHost');
    if (!host) return;
    const st = state.status || {};
    const p = state.payload;
    const btn = $('graphBuild');
    if (btn) {
      btn.disabled = false;
      btn.textContent = st.hasGraph ? 'Dựng lại' : 'Dựng đồ thị';
      btn.title = st.python !== false
        ? 'Chạy graphify để đọc lại toàn bộ code của thư mục này'
        : (st.pythonError || 'Không tìm thấy graphify trên máy');
      btn.classList.toggle('disabled', st.python === false);
    }
    if (!p) {
      host.innerHTML = renderGraphEmptyCard('main', st);
      FP.graphNote(state.error || (st.python === false ? (st.pythonError || 'Thiếu graphify') : 'Sẵn sàng quét thư mục của tab hiện tại'));
      return;
    }
    draw(host, p, state.mainView, {});
    const when = st.builtAt ? new Date(st.builtAt).toLocaleString('vi-VN') : '';
    const info = `${p.total} node · ${p.communities} cụm${st.stale ? ' · code đã đổi, nên dựng lại' : ''}${when ? ` · ${when}` : ''}`;
    FP.graphNote(state.error || info);
  };

  // ---------------------------------------------------------------- panel MA (tab Đồ thị)

  FP.maGraphToggle = function (force) {
    const wrap = $('maGraphWrap');
    if (!wrap) return;
    const open = force === undefined ? wrap.hidden : !!force;
    wrap.hidden = !open;
    state.maOpen = open;
    const btn = $('maGraphBtn');
    if (btn) btn.classList.toggle('on', open);
    const t = (FP.activeTab && FP.activeTab()) || {};
    if (window.freePi.maLayout) window.freePi.maLayout(t.id, { graphOpen: !!open }).catch(() => {});
    if (open) FP.maGraphLoad(FP.S.activeId);
  };

  FP.maGraphApplyLayout = function (st) {
    const wrap = $('maGraphWrap');
    if (!wrap) return;
    const lay = (st && st.layout) || {};
    const open = !!lay.graphOpen;
    const h = Number(lay.graphH);
    wrap.hidden = !open;
    if (Number.isFinite(h) && h >= 120) wrap.style.setProperty('--ma-graph-h', `${Math.round(h)}px`);
    const btn = $('maGraphBtn');
    if (btn) btn.classList.toggle('on', open);
    state.maOpen = open;
    if (open) FP.maGraphLoad((st && st.tab && st.tab.id) || (FP.activeTab() && FP.activeTab().id));
  };

  FP.maGraphNote = function (text) {
    const el = $('maGraphMeta');
    if (el) el.textContent = String(text || '');
  };

  FP.maGraphLoad = async function (maId, opts = {}) {
    const id = maId || (FP.activeTab() && FP.activeTab().id);
    if (!id) return;
    if (opts.force) {
      FP.maGraphNote('Đang dựng đồ thị…');
      try {
        const r = await window.freePi.graphBuild(id, !!opts.hard);
        FP.maGraphNote(r && r.ok ? `Đã dựng: ${r.nodes} node` : `Dựng thất bại: ${(r && (r.error || r.code)) || '?'}`);
      } catch (err) { FP.maGraphNote(`Dựng thất bại: ${err && err.message}`); }
    }
    let st = null, data = null;
    try {
      st = await window.freePi.graphStatus(id);
      data = await window.freePi.graphData(id);
    } catch (err) { FP.maGraphNote(`Không đọc được đồ thị: ${err && err.message}`); return; }
    if (FP.activeTab() && FP.activeTab().id !== id) return;
    state.maPayload = data && data.ok ? data : null;
    const host = $('maGraphHost');
    if (!host) return;
    if (!state.maPayload) {
      host.innerHTML = renderGraphEmptyCard('ma', st || {});
      FP.maGraphNote(st && st.python === false ? (st.pythonError || 'Thiếu graphify') : 'Sẵn sàng dựng đồ thị dùng chung cho toàn bộ Agent');
      return;
    }
    draw(host, state.maPayload, state.maView, { maxDraw: 520, labelCap: 38 });
    const btn = $('maGraphBuild');
    if (btn) btn.textContent = 'Dựng lại';
    FP.maGraphNote(`${state.maPayload.total} node · ${state.maPayload.communities} cụm · bấm vào nút để soi liên kết`);
  };

  // ---------------------------------------------------------------- vẽ

  function svgEl(name, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name);
    if (attrs) for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }

  // ---------------------------------------------------------------- kiểu xếp (giữ nguyên tương thích test-graph-view.js)

  function clusterGroups(nodes) {
    const byComm = new Map();
    for (const n of nodes) {
      const c = n.community == null ? -1 : n.community;
      if (!byComm.has(c)) byComm.set(c, []);
      byComm.get(c).push(n);
    }
    return [...byComm.values()].sort((a, b) => b.length - a.length);
  }

  function clusterRadius(n) { return n <= 1 ? 10 : 14 + Math.sqrt(n) * 16; }

  function putDisc(pos, group, cx, cy, r) {
    const n = group.length;
    group.forEach((node, i) => {
      if (n === 1) { pos.set(node.id, { x: cx, y: cy, n: node }); return; }
      const a = i * 2.399963229728653;
      const rr = r * Math.sqrt((i + 0.5) / n);
      pos.set(node.id, { x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr, n: node });
    });
  }

  // Vòng cụm cải tiến: tâm cụm giãn thoáng hơn để mỗi module là một chòm sao tách biệt.
  function layoutRings(nodes) {
    const pos = new Map();
    const clusters = clusterGroups(nodes);
    const K = clusters.length;
    const bigR = K <= 1 ? 0 : 280 + Math.sqrt(nodes.length) * 72;
    clusters.forEach((group, ci) => {
      const ang = (ci / Math.max(1, K)) * Math.PI * 2 - Math.PI / 2;
      const cx = Math.cos(ang) * bigR;
      const cy = Math.sin(ang) * bigR;
      const n = group.length;
      const r0 = n <= 1 ? 0 : Math.min(220, 22 + Math.sqrt(n) * 28);
      if (n <= 10) {
        group.forEach((node, i) => {
          const a = (i / Math.max(1, n)) * Math.PI * 2;
          const jitter = 1 + ((i * 37) % 11) / 48;
          pos.set(node.id, { x: cx + Math.cos(a) * r0 * jitter, y: cy + Math.sin(a) * r0 * jitter, n: node });
        });
      } else {
        putDisc(pos, group, cx, cy, r0);
      }
    });
    return pos;
  }

  function layoutDisc(nodes) {
    const pos = new Map();
    const clusters = clusterGroups(nodes);
    const radii = clusters.map(g => clusterRadius(g.length));
    const gap = 52;
    const total = radii.reduce((s, r) => s + 2 * r + gap, 0);
    const R = Math.max(90, total / (2 * Math.PI));
    let acc = 0;
    clusters.forEach((group, i) => {
      const mid = acc + (2 * radii[i] + gap) / 2;
      const ang = (mid / total) * Math.PI * 2 - Math.PI / 2;
      putDisc(pos, group, Math.cos(ang) * R, Math.sin(ang) * R, radii[i]);
      acc += 2 * radii[i] + gap;
    });
    return pos;
  }

  function layoutLattice(nodes) {
    const pos = new Map();
    const clusters = clusterGroups(nodes);
    const radii = clusters.map(g => clusterRadius(g.length));
    const cell = Math.max(...radii) * 2 + 64;
    const cols = Math.max(1, Math.ceil(Math.sqrt(clusters.length)));
    const rows = Math.max(1, Math.ceil(clusters.length / cols));
    clusters.forEach((group, i) => {
      const cx = ((i % cols) - (cols - 1) / 2) * cell;
      const cy = (Math.floor(i / cols) - (rows - 1) / 2) * cell;
      putDisc(pos, group, cx, cy, radii[i]);
    });
    return pos;
  }

  function layoutForce(nodes, links) {
    const seed = layoutRings(nodes);
    const idx = new Map(nodes.map((n, i) => [n.id, i]));
    const N = nodes.length;
    const x = new Float64Array(N), y = new Float64Array(N);
    nodes.forEach((n, i) => { const q = seed.get(n.id); x[i] = q.x; y[i] = q.y; });
    const E = [];
    for (const l of links) {
      const a = idx.get(l.source), b = idx.get(l.target);
      if (a != null && b != null && a !== b) E.push(a, b);
    }
    const k = 130;
    let temp = 80;
    for (let it = 0; it < 90; it++) {
      const dx = new Float64Array(N), dy = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          let vx = x[i] - x[j], vy = y[i] - y[j];
          let d2 = vx * vx + vy * vy;
          if (d2 < 1e-4) { vx = 0.01 * (i + 1); vy = 0.01 * (j + 1); d2 = vx * vx + vy * vy; }
          const d = Math.sqrt(d2);
          const f = (k * k) / d;
          const ux = vx / d, uy = vy / d;
          dx[i] += ux * f; dy[i] += uy * f;
          dx[j] -= ux * f; dy[j] -= uy * f;
        }
      }
      for (let e = 0; e < E.length; e += 2) {
        const a = E[e], b = E[e + 1];
        const vx = x[a] - x[b], vy = y[a] - y[b];
        const d = Math.max(1e-3, Math.hypot(vx, vy));
        const f = (d * d) / k;
        const ux = vx / d, uy = vy / d;
        dx[a] -= ux * f; dy[a] -= uy * f;
        dx[b] += ux * f; dy[b] += uy * f;
      }
      for (let i = 0; i < N; i++) {
        const d = Math.max(1e-3, Math.hypot(dx[i], dy[i]));
        const step = Math.min(d, temp);
        x[i] += (dx[i] / d) * step - x[i] * 0.004;
        y[i] += (dy[i] / d) * step - y[i] * 0.004;
      }
      temp = Math.max(0.5, temp * 0.97);
    }
    const pos = new Map();
    nodes.forEach((n, i) => pos.set(n.id, { x: x[i], y: y[i], n }));
    return pos;
  }

  function relax(pos, minSep, rounds = 24) {
    const items = [...pos.values()];
    const min2 = minSep * minSep;
    for (let r = 0; r < rounds; r++) {
      let moved = 0;
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i], b = items[j];
          let vx = b.x - a.x, vy = b.y - a.y;
          let d2 = vx * vx + vy * vy;
          if (d2 >= min2) continue;
          if (d2 < 1e-6) { vx = 0.5; vy = 0.3; d2 = vx * vx + vy * vy; }
          const d = Math.sqrt(d2);
          const push = (minSep - d) / 2 + 0.01;
          const ux = vx / d, uy = vy / d;
          a.x -= ux * push; a.y -= uy * push;
          b.x += ux * push; b.y += uy * push;
          moved++;
        }
      }
      if (!moved) break;
    }
  }

  function layoutPositions(nodes, links) {
    let pos;
    if (state.layout === 'disc') pos = layoutDisc(nodes);
    else if (state.layout === 'lattice') pos = layoutLattice(nodes);
    else if (state.layout === 'force') pos = layoutForce(nodes, links);
    else pos = layoutRings(nodes);
    if (!pos.size) return pos;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const q of pos.values()) {
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const span = Math.max(maxX - minX, maxY - minY, 1);
    const sc = 420 / span;
    for (const q of pos.values()) { q.x = (q.x - cx) * sc; q.y = (q.y - cy) * sc; }
    relax(pos, 34, 48);
    return pos;
  }

  // Tính đường cong Bezier bậc 2 giữa 2 điểm (a → b) để cạnh tách nhau mềm mại.
  function bezierPath(a, b, bend) {
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const off = len * bend;
    const cx = mx + nx * off;
    const cy = my + ny * off;
    return `M${a.x.toFixed(1)},${a.y.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
  }

  // Gom thông tin các cụm: tên module chính, danh sách node, tâm và bán kính bao.
  function computeCommunities(nodes, pos) {
    const byComm = new Map();
    for (const n of nodes) {
      const c = n.community == null ? -1 : n.community;
      if (!byComm.has(c)) byComm.set(c, { id: c, nodes: [], files: new Map() });
      const e = byComm.get(c);
      e.nodes.push(n);
      const f = String(n.file || '').split(/[\\/]/).pop();
      if (f) e.files.set(f, (e.files.get(f) || 0) + 1);
    }
    const list = [];
    for (const e of byComm.values()) {
      const top = [...e.files.entries()].sort((a, b) => b[1] - a[1])[0];
      const name = top ? top[0] : `Cụm ${e.id}`;
      let sx = 0, sy = 0, cnt = 0;
      for (const n of e.nodes) {
        const q = pos.get(n.id);
        if (!q) continue;
        sx += q.x; sy += q.y; cnt++;
      }
      const cx = cnt ? sx / cnt : 0;
      const cy = cnt ? sy / cnt : 0;
      let maxR = 0;
      for (const n of e.nodes) {
        const q = pos.get(n.id);
        if (!q) continue;
        maxR = Math.max(maxR, Math.hypot(q.x - cx, q.y - cy));
      }
      list.push({
        id: e.id,
        name,
        color: communityColor(e.id),
        count: e.nodes.length,
        nodes: e.nodes,
        cx, cy, r: maxR
      });
    }
    return list.sort((a, b) => b.count - a.count);
  }

  function shortLabel(s, max = 26) {
    const t = String(s || '');
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  }

  // ---------------------------------------------------------------- vẽ đồ thị tương tác Obsidian

  function draw(host, p, v, opts) {
    const nodes = p.nodes.slice(0, opts.maxDraw || MAX_DRAW);
    const keep = new Set(nodes.map(n => n.id));
    const links = p.links.filter(l => keep.has(l.source) && keep.has(l.target));

    const pos = layoutPositions(nodes, links);
    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const commOf = new Map(nodes.map(n => [n.id, n.community == null ? -1 : n.community]));
    const communities = computeCommunities(nodes, pos);
    const commById = new Map(communities.map(c => [c.id, c]));

    // Bảng kề cho Spotlight + Node Inspector (Outbound / Inbound)
    const outMap = new Map();
    const inMap = new Map();
    const adjMap = new Map();
    for (const n of nodes) {
      outMap.set(n.id, []);
      inMap.set(n.id, []);
      adjMap.set(n.id, new Set([n.id]));
    }
    for (const l of links) {
      if (l.source === l.target) continue;
      if (outMap.has(l.source)) outMap.get(l.source).push({ id: l.target, rel: l.relation || '' });
      if (inMap.has(l.target)) inMap.get(l.target).push({ id: l.source, rel: l.relation || '' });
      if (adjMap.has(l.source)) adjMap.get(l.source).add(l.target);
      if (adjMap.has(l.target)) adjMap.get(l.target).add(l.source);
    }

    const xs = [...pos.values()].map(q => q.x), ys = [...pos.values()].map(q => q.y);
    const rawMinX = Math.min(...xs, 0), rawMaxX = Math.max(...xs, 0);
    const rawMinY = Math.min(...ys, 0), rawMaxY = Math.max(...ys, 0);
    const k = Math.max(1, (rawMaxX - rawMinX) / 420);
    const padX = 110 * k, padY = 85 * k;
    const minX = rawMinX - padX, maxX = rawMaxX + padX;
    const minY = rawMinY - padY, maxY = rawMaxY + padY;
    const vbW = maxX - minX, vbH = maxY - minY;
    v.vb = { minX, minY, w: vbW, h: vbH, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };

    const svg = svgEl('svg', {
      viewBox: `${minX} ${minY} ${vbW} ${vbH}`,
      preserveAspectRatio: 'xMidYMid meet',
      class: 'graph-svg'
    });

    // Bộ lọc phát sáng nhẹ cho nút đang được soi / đọc
    const defs = svgEl('defs', {});
    const flt = svgEl('filter', { id: `gGlow_${host.id}`, x: '-60%', y: '-60%', width: '220%', height: '220%' });
    flt.appendChild(svgEl('feGaussianBlur', { stdDeviation: (2.8 * k).toFixed(2), result: 'blur' }));
    const merge = svgEl('feMerge', {});
    merge.appendChild(svgEl('feMergeNode', { in: 'blur' }));
    merge.appendChild(svgEl('feMergeNode', { in: 'SourceGraphic' }));
    flt.appendChild(merge);
    defs.appendChild(flt);
    svg.appendChild(defs);

    const g = svgEl('g', {});
    svg.appendChild(g);

    const gHalos = svgEl('g', { class: 'graph-layer-halos' });
    const gEdges = svgEl('g', { class: 'graph-layer-edges' });
    const gNodes = svgEl('g', { class: 'graph-layer-nodes' });
    const gLabels = svgEl('g', { class: 'graph-layer-labels' });
    const gFocusLabels = svgEl('g', { class: 'graph-layer-focus' });
    g.appendChild(gHalos);
    g.appendChild(gEdges);
    g.appendChild(gNodes);
    g.appendChild(gLabels);
    g.appendChild(gFocusLabels);

    const maxDeg = Math.max(1, ...nodes.map(n => n.deg || 0));

    // Tính bán kính an toàn không chồng lấn giữa các nút
    const qs = [...pos.values()];
    const nnD = qs.map((a, i) => {
      let best = Infinity;
      for (let j = 0; j < qs.length; j++) { if (j !== i) best = Math.min(best, Math.hypot(a.x - qs[j].x, a.y - qs[j].y)); }
      return best;
    }).sort((a, b) => a - b);
    const pLow = nnD[Math.floor(nnD.length * 0.01)] || 0;
    const rScale = pLow > 0 ? Math.max(0.22, Math.min(1, (pLow * 0.34) / (11 * k))) : 1;
    const radiusOf = n => (3.2 + Math.sqrt((n.deg || 0) / maxDeg) * 8.2) * k * rScale;

    // 1. Lớp vùng quầng cụm (Cluster Halo) — hiển thị khi cụm gọn (< 32% chiều rộng đồ thị)
    const haloEls = new Map();
    const placed = [];
    const maxHaloR = Math.max(vbW, vbH) * 0.32;
    if (state.layout !== 'force') {
      for (const comm of communities) {
        if (comm.count < 2 || comm.r > maxHaloR) continue;
        const hr = comm.r + 18 * k;
        const hg = svgEl('g', { class: 'graph-halo-group', 'data-comm': String(comm.id) });
        hg.appendChild(svgEl('circle', {
          cx: comm.cx.toFixed(1), cy: comm.cy.toFixed(1), r: hr.toFixed(1),
          class: 'graph-halo',
          fill: comm.color,
          stroke: comm.color,
          'stroke-width': (1.1 * k).toFixed(2),
          'stroke-dasharray': `${(4 * k).toFixed(1)} ${(4 * k).toFixed(1)}`
        }));
        if (comm.count >= 3) {
          const tagTxt = `${shortLabel(comm.name, 22)} · ${comm.count}`;
          const tagFont = 9.2 * k;
          const tagY = comm.cy - hr - 7 * k;
          const tagW = tagTxt.length * tagFont * 0.62;
          placed.push({ x: comm.cx - tagW * 0.55, y: tagY - tagFont * 1.1, w: tagW * 1.1, h: tagFont * 1.6 });
          const lbl = svgEl('text', {
            x: comm.cx.toFixed(1), y: tagY.toFixed(1),
            'text-anchor': 'middle',
            class: 'graph-cluster-tag',
            fill: comm.color,
            'font-size': tagFont.toFixed(1)
          });
          lbl.textContent = tagTxt;
          hg.appendChild(lbl);
        }
        gHalos.appendChild(hg);
        haloEls.set(comm.id, hg);
      }
    }

    // 2. Lớp cạnh cong Bezier dịu mắt (phân cấp intra-cluster vs cross-cluster)
    const edgeRecs = [];
    for (let i = 0; i < links.length; i++) {
      const l = links[i];
      const a = pos.get(l.source), b2 = pos.get(l.target);
      if (!a || !b2 || l.source === l.target) continue;
      const cA = commOf.get(l.source);
      const cB = commOf.get(l.target);
      const sameComm = cA === cB;
      const sign = (i % 2 === 0 ? 1 : -1);
      const bend = sameComm ? (0.11 * sign) : (0.17 * sign);
      const w = Math.min(1.1, Math.max(0, Number(l.weight) || 1) * 0.14);
      const strokeW = ((sameComm ? 0.95 : 0.72) + w * 0.45) * k;
      const col = sameComm ? communityColor(cA) : '#7c879f';
      const pathEl = svgEl('path', {
        d: bezierPath(a, b2, bend),
        class: `graph-link ${sameComm ? 'intra' : 'cross'}`,
        fill: 'none',
        stroke: col,
        'stroke-width': strokeW.toFixed(2),
        'data-s': l.source,
        'data-t': l.target,
        'data-rel': l.relation || ''
      });
      gEdges.appendChild(pathEl);
      edgeRecs.push({ el: pathEl, s: l.source, t: l.target, sameComm, cA, cB, baseW: strokeW, baseCol: col });
    }

    // 3. Lớp nút (Node) — Hub lớn có vòng hào quang mảnh sang trọng
    const nodeEls = new Map();
    const hubThreshold = Math.max(4, Math.round(maxDeg * 0.45));
    for (const q of pos.values()) {
      const n = q.n;
      const r = radiusOf(n);
      const col = communityColor(n.community);
      const isHot = state.hot.has(n.label);
      const isHub = (n.deg || 0) >= hubThreshold;
      const ng = svgEl('g', {
        class: `graph-node-wrap${isHot ? ' hot' : ''}${isHub ? ' hub' : ''}`,
        'data-id': n.id,
        'data-comm': String(n.community == null ? -1 : n.community)
      });
      if (isHub || isHot) {
        ng.appendChild(svgEl('circle', {
          cx: q.x.toFixed(1), cy: q.y.toFixed(1), r: (r + 3.4 * k * rScale).toFixed(1),
          class: 'graph-node-ring',
          fill: 'none',
          stroke: isHot ? '#fbbf24' : col,
          'stroke-width': (1.15 * k).toFixed(2)
        }));
      }
      const cl = svgEl('circle', {
        cx: q.x.toFixed(1), cy: q.y.toFixed(1), r: r.toFixed(1),
        fill: col,
        class: `graph-node${isHot ? ' hot' : ''}`,
        'data-label': n.label,
        'data-id': n.id
      });
      const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      t.textContent = `${n.label}\n${n.file}${n.loc ? ':' + n.loc : ''} · ${n.deg || 0} liên kết`;
      cl.appendChild(t);
      ng.appendChild(cl);
      gNodes.appendChild(ng);
      nodeEls.set(n.id, { wrap: ng, circle: cl, r, col, q, n });
    }

    // 4. Lớp nhãn tổng quan (chỉ hiện các Hub nổi bật, tránh đè cả nhãn nút khác lẫn nhãn cụm)
    const labelFont = 10.2 * k;
    const overlaps = r => placed.some(o => r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h);
    const labelCand = nodes.slice().sort((a, b) => (b.deg || 0) - (a.deg || 0)).slice(0, 120);
    const labelEls = new Map();
    const labelCap = opts.labelCap || 32;
    let shown = 0;
    for (const n of labelCand) {
      const q = pos.get(n.id);
      if (!q) continue;
      const label = shortLabel(n.label, 24);
      const rr = radiusOf(n);
      const w0 = label.length * labelFont * 0.58;
      const boxW = w0 * 1.32;
      const boxH = labelFont * 1.7;
      let rect = { x: q.x + rr + 4.5 * k, y: q.y - labelFont * 0.72, w: boxW, h: boxH };
      let txX = rect.x;
      let anchor = 'start';
      if (overlaps(rect)) {
        const leftRect = { x: q.x - rr - 4.5 * k - boxW, y: rect.y, w: boxW, h: boxH };
        if (overlaps(leftRect)) continue;
        rect = leftRect;
        txX = q.x - rr - 4.5 * k;
        anchor = 'end';
      }
      placed.push(rect);
      const isHot = state.hot.has(n.label);
      const tx = svgEl('text', {
        x: txX.toFixed(1), y: (q.y + labelFont * 0.36).toFixed(1),
        'text-anchor': anchor,
        class: `graph-lbl${isHot ? ' hot' : ''}`,
        'data-id': n.id,
        'font-size': labelFont.toFixed(1),
        'stroke-width': (3.2 * k).toFixed(1)
      });
      tx.textContent = label;
      gLabels.appendChild(tx);
      labelEls.set(n.id, tx);
      shown++;
      if (shown >= labelCap) break;
    }

    // Node model vừa đọc luôn có nhãn nổi bật
    for (const lbl of state.hot) {
      const q = [...pos.values()].find(p2 => p2.n.label === lbl);
      if (!q || labelEls.has(q.n.id)) continue;
      const tx = svgEl('text', {
        x: (q.x + radiusOf(q.n) + 5 * k).toFixed(1), y: (q.y + labelFont * 0.36).toFixed(1),
        class: 'graph-lbl hot', 'data-id': q.n.id,
        'font-size': labelFont.toFixed(1), 'stroke-width': (3.2 * k).toFixed(1)
      });
      tx.textContent = shortLabel(lbl, 26);
      gLabels.appendChild(tx);
      labelEls.set(q.n.id, tx);
    }

    // Xoá cũ và lắp SVG + lớp HUD tương tác
    host.innerHTML = '';
    host.appendChild(svg);

    // --- HUD 1: Thanh Tìm kiếm nổi góc trên-trái
    const hudSearch = document.createElement('div');
    hudSearch.className = 'graph-hud-search';
    hudSearch.innerHTML = `
      <svg class="ghs-ico" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
      <input type="text" class="ghs-input" placeholder="Tìm hàm, class, file…" autocomplete="off" spellcheck="false">
      <span class="ghs-cnt" hidden></span>
      <button type="button" class="ghs-clr" title="Xoá tìm kiếm" hidden>×</button>
    `;
    host.appendChild(hudSearch);

    // --- HUD 2: Bảng soi chi tiết nút (Node Inspector) góc trên-phải
    const inspector = document.createElement('div');
    inspector.className = 'graph-inspector';
    inspector.hidden = true;
    host.appendChild(inspector);

    // --- HUD 3: Thanh điều khiển thu phóng (+ / - / % / Vừa khung) góc dưới-phải
    const hudZoom = document.createElement('div');
    hudZoom.className = 'graph-hud-zoom';
    hudZoom.innerHTML = `
      <button type="button" data-z="in" title="Phóng to">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
      </button>
      <span class="ghz-pct">100%</span>
      <button type="button" data-z="out" title="Thu nhỏ">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 12h14"/></svg>
      </button>
      <span class="ghz-sep"></span>
      <button type="button" data-z="fit" title="Đưa về vừa khung">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>
      </button>
    `;
    host.appendChild(hudZoom);

    // --- HUD 4: Dải lọc cụm bấm được (Interactive Cluster Pills) góc dưới-trái
    const legendBox = buildInteractiveLegend(communities);
    if (legendBox) host.appendChild(legendBox);

    // Trạng thái tương tác cục bộ cho khung vẽ này
    let selectedId = null;
    let hoveredId = null;
    let activeComm = null;
    let searchQuery = '';
    let searchMatches = new Set();

    const pctEl = hudZoom.querySelector('.ghz-pct');
    v.onZoomChange = () => {
      if (pctEl) pctEl.textContent = `${Math.round((v.scale || 1) * 100)}%`;
    };

    // Di chuyển camera mượt tới 1 toạ độ (wx, wy) trong hệ user của <svg>
    function focusPoint(wx, wy, targetScale) {
      const s = targetScale || Math.max(v.scale || 1, 1.55);
      v.scale = Math.max(0.35, Math.min(5, s));
      v.tx = v.vb.cx - wx * v.scale;
      v.ty = v.vb.cy - wy * v.scale;
      applyTransform(v);
      if (v.onZoomChange) v.onZoomChange();
    }

    // Vẽ nhãn nổi bật cho nút đang Spotlight và hàng xóm trực tiếp (luôn rõ nét, không che mất)
    function renderFocusLabels(focusId, neighborIds) {
      gFocusLabels.innerHTML = '';
      if (!focusId) return;
      const list = [focusId, ...[...neighborIds].filter(id => id !== focusId).slice(0, 14)];
      const fPlaced = [];
      const fOverlaps = r => fPlaced.some(o => r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h);
      for (const id of list) {
        const rec = nodeEls.get(id);
        if (!rec) continue;
        const isMain = id === focusId;
        const fSize = (isMain ? 11.4 : 9.8) * k;
        const txt = shortLabel(rec.n.label, isMain ? 30 : 22);
        const tw = txt.length * fSize * 0.6 + 10 * k;
        const th = fSize * 1.55;
        const rx = rec.q.x + rec.r + 5 * k;
        const ry = rec.q.y - th * 0.5;
        const box = { x: rx, y: ry, w: tw, h: th };
        if (!isMain && fOverlaps(box)) continue;
        fPlaced.push(box);

        const fg = svgEl('g', { class: `graph-flbl${isMain ? ' main' : ''}` });
        fg.appendChild(svgEl('rect', {
          x: (rx - 4 * k).toFixed(1),
          y: ry.toFixed(1),
          width: tw.toFixed(1),
          height: th.toFixed(1),
          rx: (4.5 * k).toFixed(1),
          class: 'graph-flbl-bg',
          stroke: isMain ? rec.col : 'none',
          'stroke-width': isMain ? (1.1 * k).toFixed(2) : '0'
        }));
        const te = svgEl('text', {
          x: (rx + 1 * k).toFixed(1),
          y: (rec.q.y + fSize * 0.34).toFixed(1),
          'font-size': fSize.toFixed(1),
          class: 'graph-flbl-txt'
        });
        te.textContent = txt;
        fg.appendChild(te);
        gFocusLabels.appendChild(fg);
      }
    }

    // Cập nhật toàn bộ hiệu ứng Spotlight / Lọc cụm / Tìm kiếm
    function syncVisualState() {
      const focusId = hoveredId || selectedId;
      const hasSearch = searchQuery.length > 0;
      const hasComm = activeComm !== null;
      const activeSpotlight = !!focusId || hasSearch || hasComm;

      svg.classList.toggle('is-spotlight', activeSpotlight);

      let litNodes = null;
      if (focusId) {
        litNodes = adjMap.get(focusId) || new Set([focusId]);
      } else if (hasSearch) {
        litNodes = searchMatches;
      } else if (hasComm) {
        litNodes = new Set(nodes.filter(n => (n.community == null ? -1 : n.community) === activeComm).map(n => n.id));
      }

      // 1. Nút
      for (const [id, rec] of nodeEls) {
        const isMain = id === focusId || id === selectedId;
        const isLit = !litNodes || litNodes.has(id);
        rec.wrap.classList.toggle('dim', activeSpotlight && !isLit);
        rec.wrap.classList.toggle('lit', activeSpotlight && isLit);
        rec.wrap.classList.toggle('selected', id === selectedId);
        rec.wrap.classList.toggle('focused', isMain);
        if (isMain) rec.circle.setAttribute('filter', `url(#gGlow_${host.id})`);
        else rec.circle.removeAttribute('filter');
      }

      // 2. Cạnh cong Bezier
      for (const er of edgeRecs) {
        let edgeLit = false;
        if (focusId) {
          edgeLit = (er.s === focusId || er.t === focusId);
        } else if (hasSearch) {
          edgeLit = searchMatches.has(er.s) && searchMatches.has(er.t);
        } else if (hasComm) {
          edgeLit = (er.cA === activeComm && er.cB === activeComm) || (er.cA === activeComm || er.cB === activeComm);
        }
        er.el.classList.toggle('dim', activeSpotlight && !edgeLit);
        er.el.classList.toggle('lit', activeSpotlight && edgeLit);
        if (focusId && edgeLit) {
          const focNode = nodeById.get(focusId);
          er.el.setAttribute('stroke', focNode ? communityColor(focNode.community) : er.baseCol);
          er.el.setAttribute('stroke-width', (er.baseW * 1.9).toFixed(2));
        } else {
          er.el.setAttribute('stroke', er.baseCol);
          er.el.setAttribute('stroke-width', er.baseW.toFixed(2));
        }
      }

      // 3. Quầng cụm
      for (const [cid, hg] of haloEls) {
        if (hasComm) {
          hg.classList.toggle('dim', cid !== activeComm);
          hg.classList.toggle('lit', cid === activeComm);
        } else if (focusId) {
          const focComm = commOf.get(focusId);
          hg.classList.toggle('dim', cid !== focComm);
          hg.classList.toggle('lit', cid === focComm);
        } else {
          hg.classList.remove('dim', 'lit');
        }
      }

      // 4. Nhãn tổng quan vs Nhãn Spotlight
      for (const [id, tx] of labelEls) {
        const hideForFocus = !!focusId;
        const dimForFilter = !focusId && activeSpotlight && litNodes && !litNodes.has(id);
        tx.classList.toggle('dim', hideForFocus || dimForFilter);
      }
      renderFocusLabels(focusId, litNodes || new Set());
    }

    // Dựng nội dung thẻ Inspector cho nút được chọn
    function renderInspector(id) {
      if (!id || !nodeById.has(id)) {
        inspector.hidden = true;
        inspector.innerHTML = '';
        return;
      }
      const n = nodeById.get(id);
      const col = communityColor(n.community);
      const comm = commById.get(n.community == null ? -1 : n.community);
      const outs = (outMap.get(id) || []).filter(x => nodeById.has(x.id));
      const ins = (inMap.get(id) || []).filter(x => nodeById.has(x.id));

      const mkChips = (arr, emptyTxt) => {
        if (!arr.length) return `<div class="gi-empty">${emptyTxt}</div>`;
        return `<div class="gi-chips">${arr.slice(0, 12).map(x => {
          const nb = nodeById.get(x.id);
          const nc = communityColor(nb.community);
          return `<button type="button" class="gi-chip" data-jump="${esc(nb.id)}" title="${esc(nb.label)} (${esc(nb.file || '')})">
            <i style="background:${nc}"></i><span>${esc(shortLabel(nb.label, 22))}</span>
          </button>`;
        }).join('')}${arr.length > 12 ? `<span class="gi-more">+${arr.length - 12} khác</span>` : ''}</div>`;
      };

      const filePath = `${n.file || '—'}${n.loc ? `:${n.loc}` : ''}`;
      inspector.innerHTML = `
        <div class="gi-bar" style="background:${col}"></div>
        <div class="gi-head">
          <span class="gi-dot" style="background:${col}"></span>
          <div class="gi-titles">
            <div class="gi-name" title="${esc(n.label)}">${esc(n.label)}</div>
            <div class="gi-file" title="${esc(filePath)}">${esc(filePath)}</div>
          </div>
          <button type="button" class="gi-close" title="Đóng (Esc)">×</button>
        </div>
        <div class="gi-stats">
          <span class="gi-pill"><i style="background:${col}"></i>${esc(comm ? shortLabel(comm.name, 18) : 'Cụm')}</span>
          <span class="gi-pill mono">${outs.length} gọi tới</span>
          <span class="gi-pill mono">${ins.length} gọi vào</span>
        </div>
        <div class="gi-sec">
          <div class="gi-sec-t">Gọi tới (${outs.length})</div>
          ${mkChips(outs, 'Không gọi trực tiếp nút nào')}
        </div>
        <div class="gi-sec">
          <div class="gi-sec-t">Được gọi bởi (${ins.length})</div>
          ${mkChips(ins, 'Chưa có nút nào gọi vào')}
        </div>
      `;
      inspector.hidden = false;

      const closeBtn = inspector.querySelector('.gi-close');
      if (closeBtn) closeBtn.addEventListener('click', () => selectNode(null));
      inspector.querySelectorAll('[data-jump]').forEach(btn => {
        btn.addEventListener('click', () => {
          const jid = btn.getAttribute('data-jump');
          selectNode(jid, true);
        });
      });
    }

    const note = host.id === 'maGraphHost' ? FP.maGraphNote : FP.graphNote;

    function selectNode(id, panTo = false) {
      selectedId = id && nodeById.has(id) ? id : null;
      renderInspector(selectedId);
      syncVisualState();
      if (selectedId) {
        const rec = nodeEls.get(selectedId);
        if (rec) {
          note(`${rec.n.label} — ${rec.n.file}${rec.n.loc ? ':' + rec.n.loc : ''} · ${rec.n.deg || 0} liên kết`);
          if (panTo) focusPoint(rec.q.x, rec.q.y, Math.max(v.scale || 1, 1.6));
        }
      }
    }

    // Sự kiện rê chuột Spotlight tức thì
    svg.addEventListener('pointerover', ev => {
      const wrap = ev.target && ev.target.closest && ev.target.closest('.graph-node-wrap');
      const nid = wrap ? wrap.getAttribute('data-id') : null;
      if (nid !== hoveredId) {
        hoveredId = nid;
        syncVisualState();
      }
    });
    svg.addEventListener('pointerout', ev => {
      const wrap = ev.target && ev.target.closest && ev.target.closest('.graph-node-wrap');
      if (!wrap) return;
      const rel = ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest('.graph-node-wrap');
      if (rel !== wrap && hoveredId !== null) {
        hoveredId = null;
        syncVisualState();
      }
    });

    // Bấm nút → mở Inspector & Spotlight; bấm khoảng trống → bỏ chọn
    svg.addEventListener('click', ev => {
      if (svg._dragMoved) { svg._dragMoved = false; return; }
      const wrap = ev.target && ev.target.closest && ev.target.closest('.graph-node-wrap');
      if (wrap) {
        const nid = wrap.getAttribute('data-id');
        selectNode(nid === selectedId ? null : nid, false);
      } else if (selectedId) {
        selectNode(null);
      }
    });

    // Tìm kiếm nút theo tên hoặc file
    const sInp = hudSearch.querySelector('.ghs-input');
    const sCnt = hudSearch.querySelector('.ghs-cnt');
    const sClr = hudSearch.querySelector('.ghs-clr');
    const runSearch = () => {
      searchQuery = String(sInp.value || '').trim().toLowerCase();
      sClr.hidden = !searchQuery;
      if (!searchQuery) {
        searchMatches = new Set();
        sCnt.hidden = true;
        syncVisualState();
        return;
      }
      const hits = nodes.filter(n =>
        String(n.label || '').toLowerCase().includes(searchQuery) ||
        String(n.file || '').toLowerCase().includes(searchQuery)
      );
      searchMatches = new Set(hits.map(n => n.id));
      sCnt.textContent = hits.length ? `${hits.length}` : '0';
      sCnt.classList.toggle('zero', !hits.length);
      sCnt.hidden = false;
      syncVisualState();
    };
    sInp.addEventListener('input', runSearch);
    sInp.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { sInp.value = ''; runSearch(); sInp.blur(); }
      else if (ev.key === 'Enter' && searchMatches.size) {
        const firstId = [...searchMatches][0];
        selectNode(firstId, true);
      }
    });
    sClr.addEventListener('click', () => { sInp.value = ''; runSearch(); sInp.focus(); });

    // Bộ lọc cụm bấm trực tiếp (Interactive Cluster Pills)
    if (legendBox) {
      legendBox.addEventListener('click', ev => {
        const pill = ev.target.closest('button[data-comm]');
        if (!pill) return;
        const val = pill.getAttribute('data-comm');
        if (val === 'all') {
          activeComm = null;
          FP.graphFit(host.id === 'maGraphHost' ? 'ma' : 'main');
        } else {
          const cid = Number(val);
          activeComm = (activeComm === cid) ? null : cid;
          if (activeComm !== null) {
            const comm = commById.get(activeComm);
            if (comm) focusPoint(comm.cx, comm.cy, 1.35);
          } else {
            FP.graphFit(host.id === 'maGraphHost' ? 'ma' : 'main');
          }
        }
        legendBox.querySelectorAll('button[data-comm]').forEach(b => {
          const bVal = b.getAttribute('data-comm');
          b.classList.toggle('on', activeComm === null ? bVal === 'all' : Number(bVal) === activeComm);
        });
        syncVisualState();
      });
    }

    // Nút phóng to / thu nhỏ / vừa khung
    hudZoom.addEventListener('click', ev => {
      const btn = ev.target.closest('button[data-z]');
      if (!btn) return;
      const act = btn.getAttribute('data-z');
      if (act === 'fit') {
        FP.graphFit(host.id === 'maGraphHost' ? 'ma' : 'main');
        return;
      }
      const factor = act === 'in' ? 1.25 : 1 / 1.25;
      const ns = Math.max(0.25, Math.min(6, v.scale * factor));
      const cx = v.vb.cx, cy = v.vb.cy;
      v.tx = cx - (cx - v.tx) * (ns / v.scale);
      v.ty = cy - (cy - v.ty) * (ns / v.scale);
      v.scale = ns;
      applyTransform(v);
      if (v.onZoomChange) v.onZoomChange();
    });

    v.svg = svg;
    v.g = g;
    applyTransform(v);
    wirePanZoom(svg, v);
    if (v.onZoomChange) v.onZoomChange();
  }

  // Dải lọc cụm bấm được: "Tất cả" + 6 cụm lớn nhất
  function buildInteractiveLegend(communities) {
    if (!communities.length) return null;
    const box = document.createElement('div');
    box.className = 'graph-legend';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'graph-legend-item on';
    allBtn.dataset.comm = 'all';
    allBtn.textContent = `Tất cả · ${communities.reduce((s, c) => s + c.count, 0)}`;
    box.appendChild(allBtn);

    for (const c of communities.slice(0, 6)) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'graph-legend-item';
      chip.dataset.comm = String(c.id);
      chip.title = `Lọc cụm ${c.name} (${c.count} node)`;
      const dot = document.createElement('i');
      dot.style.background = c.color;
      chip.appendChild(dot);
      chip.appendChild(document.createTextNode(`${shortLabel(c.name, 18)} · ${c.count}`));
      box.appendChild(chip);
    }
    if (communities.length > 6) {
      const more = document.createElement('span');
      more.className = 'graph-legend-more';
      more.textContent = `+${communities.length - 6} cụm`;
      box.appendChild(more);
    }
    return box;
  }

  // ---------------------------------------------------------------- chọn kiểu xếp

  const layoutName = id => (LAYOUTS.find(l => l.id === id) || LAYOUTS[0]).name;

  function repaintGraphs() {
    const host = $('graphHost');
    if (host && state.payload) draw(host, state.payload, state.mainView, {});
    const mhost = $('maGraphHost');
    if (mhost && state.maPayload) draw(mhost, state.maPayload, state.maView, { maxDraw: 520, labelCap: 38 });
  }

  function syncLayoutUi() {
    for (const [btnId, menuId] of [['graphLayoutBtn', 'graphLayoutMenu'], ['maGraphLayoutBtn', 'maGraphLayoutMenu']]) {
      const btn = $(btnId), menu = $(menuId);
      if (btn) {
        btn.textContent = `${layoutName(state.layout)} ▾`;
        btn.setAttribute('aria-expanded', 'false');
      }
      if (menu) {
        menu.hidden = true;
        menu.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.layout === state.layout));
      }
    }
  }

  function setGraphLayout(id) {
    if (LAYOUTS.some(l => l.id === id) && id !== state.layout) {
      state.layout = id;
      if (window.freePi.setSettings) window.freePi.setSettings({ graphLayout: id }).catch(() => {});
      for (const v of [state.mainView, state.maView]) { v.scale = 1; v.tx = 0; v.ty = 0; }
      repaintGraphs();
    }
    syncLayoutUi();
  }

  function wireLayoutPicker(btnId, menuId) {
    const btn = $(btnId), menu = $(menuId);
    if (!btn || !menu) return;
    menu.innerHTML = '';
    for (const l of LAYOUTS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.dataset.layout = l.id;
      b.textContent = l.name;
      b.addEventListener('click', () => setGraphLayout(l.id));
      menu.appendChild(b);
    }
    const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      const open = menu.hidden;
      document.querySelectorAll('.graph-layout-menu').forEach(m => { m.hidden = true; });
      document.querySelectorAll('[aria-haspopup="menu"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
      if (!open) return;
      const r = btn.getBoundingClientRect();
      const w = 190;
      menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
      menu.style.top = `${Math.round(r.bottom + 4)}px`;
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
    });
    menu.addEventListener('click', ev => ev.stopPropagation());
    document.addEventListener('click', close);
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape') close(); });
    window.addEventListener('resize', close);
  }

  function applyTransform(v) {
    if (!v || !v.g) return;
    v.g.setAttribute('transform', `translate(${v.tx} ${v.ty}) scale(${v.scale})`);
  }

  // Kéo để dịch, lăn chuột để phóng to/thu nhỏ, neo tại con trỏ (tương thích 100% test-graph-view.js).
  function wirePanZoom(svg, v) {
    const toLocal = (x, y) => {
      const m = svg.getScreenCTM && svg.getScreenCTM();
      if (!m) return { x, y };
      const i = m.inverse();
      return { x: i.a * x + i.c * y + i.e, y: i.b * x + i.d * y + i.f };
    };
    let drag = null;
    svg.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      drag = { id: ev.pointerId, p: toLocal(ev.clientX, ev.clientY), tx: v.tx, ty: v.ty };
      svg._dragMoved = false;
      try { svg.setPointerCapture(ev.pointerId); } catch {}
      svg.style.cursor = 'grabbing';
    });
    svg.addEventListener('pointermove', ev => {
      if (!drag || ev.pointerId !== drag.id) return;
      const p = toLocal(ev.clientX, ev.clientY);
      const dx = p.x - drag.p.x, dy = p.y - drag.p.y;
      if (Math.abs(dx) + Math.abs(dy) > 1) svg._dragMoved = true;
      v.tx = drag.tx + dx;
      v.ty = drag.ty + dy;
      applyTransform(v);
    });
    const end = ev => {
      if (!drag || ev.pointerId !== drag.id) return;
      drag = null;
      svg.style.cursor = '';
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('wheel', ev => {
      ev.preventDefault();
      const p = toLocal(ev.clientX, ev.clientY);
      const s = Math.max(0.25, Math.min(6, v.scale * (ev.deltaY < 0 ? 1.12 : 1 / 1.12)));
      v.tx = p.x - (p.x - v.tx) * (s / v.scale);
      v.ty = p.y - (p.y - v.ty) * (s / v.scale);
      v.scale = s;
      applyTransform(v);
      if (v.onZoomChange) v.onZoomChange();
    }, { passive: false });
  }

  FP.graphFit = function (which) {
    const list = which === 'ma' ? [state.maView] : which === 'main' ? [state.mainView] : [state.mainView, state.maView];
    for (const v of list) {
      v.scale = 1; v.tx = 0; v.ty = 0;
      applyTransform(v);
      if (v.onZoomChange) v.onZoomChange();
    }
  };

  // ---------------------------------------------------------------- model đọc node

  FP.graphHighlight = function (labels) {
    if (!Array.isArray(labels) || !labels.length) return;
    state.hot = new Set(labels.map(String));
    for (const [hostId, payload] of [['graphHost', state.payload], ['maGraphHost', state.maPayload]]) {
      const host = $(hostId);
      if (!host || !payload || !host.querySelector('svg')) continue;
      const v = hostId === 'maGraphHost' ? state.maView : state.mainView;
      draw(host, payload, v, hostId === 'maGraphHost' ? { maxDraw: 520, labelCap: 38 } : {});
    }
    clearTimeout(state.hotTimer);
    state.hotTimer = setTimeout(() => {
      state.hot = new Set();
      for (const v of [state.mainView, state.maView]) {
        if (v.svg) v.svg.querySelectorAll('.hot').forEach(el => el.classList.remove('hot'));
      }
    }, 12000);
  };

  // ---------------------------------------------------------------- khởi động

  document.addEventListener('DOMContentLoaded', () => {
    wireLayoutPicker('graphLayoutBtn', 'graphLayoutMenu');
    wireLayoutPicker('maGraphLayoutBtn', 'maGraphLayoutMenu');
    syncLayoutUi();
    if (window.freePi.getSettings) {
      window.freePi.getSettings().then(r => {
        const v = r && r.settings && r.settings.graphLayout;
        if (LAYOUTS.some(l => l.id === v)) { state.layout = v; syncLayoutUi(); }
      }).catch(() => {});
    }

    const btn = $('graphBuild');
    if (btn) btn.addEventListener('click', () => FP.graphRefresh({ force: true }));
    const fit = $('graphFit');
    if (fit) fit.addEventListener('click', () => FP.graphFit('main'));
    const gClose = $('graphClose');
    if (gClose) gClose.addEventListener('click', () => FP.graphSetVisible(false));
    const tg = $('showGraph');
    if (tg) tg.addEventListener('click', () => FP.graphToggle());

    const gHost = $('graphHost');
    if (gHost) gHost.addEventListener('click', e => {
      if (e.target.closest('[data-gbuild="main"]')) FP.graphRefresh({ force: true });
    });
    const maHost = $('maGraphHost');
    if (maHost) maHost.addEventListener('click', e => {
      if (e.target.closest('[data-gbuild="ma"]')) FP.maGraphLoad(null, { force: true });
    });

    const maBtn = $('maGraphBtn');
    if (maBtn) maBtn.addEventListener('click', () => FP.maGraphToggle());
    const maBuild = $('maGraphBuild');
    if (maBuild) maBuild.addEventListener('click', () => FP.maGraphLoad(null, { force: true }));
    const maFit = $('maGraphFit');
    if (maFit) maFit.addEventListener('click', () => FP.graphFit('ma'));

    const sp = $('graphSplit');
    if (sp) {
      let w = 400;
      window.freePi.getSettings && window.freePi.getSettings().then(r => {
        const v = r && r.settings && Number(r.settings.graphWidth);
        if (Number.isFinite(v) && v >= 260) {
          w = v;
          document.querySelector('main.body').style.setProperty('--graph-w', `${w}px`);
        }
      }).catch(() => {});
      sp.addEventListener('mousedown', ev => {
        ev.preventDefault();
        const b = document.querySelector('main.body');
        const move = e => {
          w = Math.max(260, Math.min(Math.round(window.innerWidth * 0.7), b.getBoundingClientRect().right - e.clientX));
          b.style.setProperty('--graph-w', `${w}px`);
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          document.body.classList.remove('dragging-col');
          if (window.freePi.setSettings) window.freePi.setSettings({ graphWidth: w }).catch(() => {});
        };
        document.body.classList.add('dragging-col');
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    }

    const msp = $('maGraphSplit');
    if (msp) {
      let h = 240;
      window.freePi.getSettings && window.freePi.getSettings().then(r => {
        const v = r && r.settings && Number(r.settings.maGraphH);
        if (Number.isFinite(v) && v >= 120) {
          h = v;
          const wrap = $('maGraphWrap');
          if (wrap) wrap.style.setProperty('--ma-graph-h', `${h}px`);
        }
      }).catch(() => {});
      msp.addEventListener('mousedown', ev => {
        ev.preventDefault();
        const wrap = $('maGraphWrap');
        const panel = $('maPanel');
        const move = e => {
          const bottom = panel ? panel.getBoundingClientRect().bottom : window.innerHeight;
          h = Math.max(120, Math.round(bottom - e.clientY));
          wrap.style.setProperty('--ma-graph-h', `${h}px`);
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          document.body.classList.remove('dragging-col');
          const t = (FP.activeTab && FP.activeTab()) || {};
          if (window.freePi.maLayout) window.freePi.maLayout(t.id, { graphH: h }).catch(() => {});
        };
        document.body.classList.add('dragging-col');
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    }

    if (window.freePi.onGraphData) {
      window.freePi.onGraphData(ev => {
        if (!ev) return;
        const at = FP.activeTab && FP.activeTab();
        if (!at || at.id !== ev.id) return;
        const p = ev.payload && ev.payload.ok ? ev.payload : null;
        if (state.open) { state.payload = p; FP.graphPaint(); }
        if (state.maOpen) { state.maPayload = p; FP.maGraphLoad(at.id); }
      });
    }
    if (window.freePi.onGraphLog) {
      window.freePi.onGraphLog(ev => {
        if (!ev) return;
        const at = FP.activeTab && FP.activeTab();
        if (!at || at.id !== ev.id) return;
        const line = String(ev.line || '').trim().slice(0, 160);
        if (state.open) FP.graphNote(line);
        if (state.maOpen) FP.maGraphNote(line);
      });
    }
    if (window.freePi.onGraphHighlight) {
      window.freePi.onGraphHighlight(ev => {
        const at = FP.activeTab && FP.activeTab();
        if (!at || !ev || at.id !== ev.id) return;
        FP.graphHighlight(ev.nodes);
      });
    }
  });

  // Cho test headless (scripts/test-graph-view.js) và kiểm thử giao diện gọi trực tiếp.
  FP._graphTest = { layoutRings, layoutDisc, layoutLattice, layoutForce, layoutPositions, relax, wirePanZoom, draw: (host, p, opts) => draw(host, p, host && host.id === 'maGraphHost' ? state.maView : state.mainView, opts || {}) };
})();
