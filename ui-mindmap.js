// Renderer — MindMap của tab Multi-agent (mục 5.2): khung quan hệ agent bằng SVG thuần.
//
// Nguyên tắc:
//   * Không thư viện ngoài, không canvas: chỉ <svg> + CSS đã có trong style.css.
//   * Toạ độ node lưu theo tab (ma:layout → multiagentTabs[i].layout.nodes) dạng %.
//   * Chỉ vẽ lại khi "chữ ký" state đổi; khi tab ẩn thì không chạy animation.
//   * Mọi text lấy từ state/cấu hình đều qua FP.esc trước khi vào DOM.
window.FP = window.FP || {};

(function (FP) {
  const $ = id => document.getElementById(id);

  const mind = {
    tabId: null,
    sig: '',
    dragging: null,
    saveTimer: 0,
    sigEls: [],
    motion: false,
    // Nhãn chạy dọc dây: một vòng requestAnimationFrame DUY NHẤT cho cả MindMap.
    //   on   — người dùng bật/tắt (nút "Chữ chạy" trong khung MindMap)
    //   init — đã đọc lựa chọn đã lưu của tab chưa
    //   raf  — id vòng lặp đang chạy (0 = không chạy ⇒ không rò rỉ)
    //   items — [{ el, tp, phase }] đúng MỘT phần tử cho mỗi cạnh hợp lệ
    //     wps  — số từ/giây (limits.flowWordsPerSec, 2..30, mặc định 10)
    flow: { on: true, init: false, raf: 0, t0: 0, items: [], wps: 10, bail: '' },
    view: { w: 1000, h: 600 },       // viewBox hiện tại (= px khung), gán lại trong render()
    sizes: {},                      // id → { w, h } của node đang vẽ
    ro: null,                       // ResizeObserver của khung
    lastSt: null
  };
  FP.MIND = mind;

  try {
    mind.motion = !window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch { mind.motion = true; }

  const VIEW_W = 1000;   // chỉ dùng làm dự phòng khi khung chưa có kích thước
  const VIEW_H = 600;

  // --- Hình học node, tính bằng px CSS thật ---
  // viewBox của <svg> LUÔN bằng kích thước khung ⇒ 1 đơn vị = 1px, không có phép scale
  // nào áp lên khối chứa chữ. Nhãn dài thì XUỐNG DÒNG trong max-width, không co ngang.
  const NODE_W = 176;        // max-width của khung (padding nằm bên trong)
  const PAD_X = 12;
  const PAD_Y = 10;
  const LABEL_FS = 14;       // font-size nhãn chính (>= 13px)
  const LABEL_LH = 19;
  const SUB_FS = 13;         // font-size dòng phụ (model) — vẫn >= 13px
  const SUB_LH = 17;
  const MAX_LABEL_LINES = 3;
  const MAX_SUB_LINES = 2;

  // --- Nhãn chạy dọc dây nối ---
  //
  // Chữ chạy KHÔNG còn là hằng số: nội dung lấy từ chính lượt giao tiếp thật của run
  // (event task_start/test_start/task_report/verdict mang trường `text` = đầu prompt gửi
  // đi hoặc đầu phản hồi; xem ma-orchestrator.js). Ở đây chỉ giữ NHÃN MÔ TẢ cho
  // aria-label/tooltip của cạnh — không bao giờ là nội dung chữ chạy.
  const EDGE_ARIA = { leader: 'dây Leader ↔ Leader dự phòng', assign: 'dây Leader → Worker', test: 'dây Worker → Tester', verdict: 'dây Tester → Leader' };
  const FLOW_SPEED = 22;         // %/giây
  const FLOW_FROM = 8;           // bắt đầu ở 8% chiều dài dây (né khung node nguồn)
  const FLOW_SPAN = 84;          // … và kết thúc ở 92% (né khung node đích)
const FLOW_WORD_GAP_PX = 9;    // khe hở giữa hai từ liền kề (px) — chữ chạy nối đuôi
  const SIG_MAX = 3;             // tối đa 3 hiệu ứng chữ thật đồng thời
  const SIG_TEXT_MAX = 40;       // rút gọn ≤ 40 ký tự (tổng của mọi từ)
  // Thời gian sống KHÔNG còn là hằng cứng: phải đủ cho TỪ CUỐI đi hết dây
  //   lifeMs = FLOW_SPAN/FLOW_SPEED*1000 + (n-1)*(1000/wps)
  // ⇒ SIG_MS là SÀN (một vòng chạy tối thiểu), SIG_LIFE_MAX là trần (không giữ DOM lâu).
  const SIG_MS = 3000;           // sàn thời gian sống
  const SIG_LIFE_MAX = 8000;     // trần thời gian sống
  const SIG_WORD_MAX = 10;       // tối đa 10 từ mỗi hiệu ứng
  const FLOW_WPS_DEFAULT = 10;   // từ/giây — khớp limits.flowWordsPerSec
  const FLOW_WPS_MIN = 2;
  const FLOW_WPS_MAX = 30;

  // Hash chuỗi → số, để vị trí "ngẫu nhiên" ổn định theo tabId.
  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rng(seed) {
    let x = seed || 1;
    return () => {
      x ^= x << 13; x >>>= 0;
      x ^= x >> 17;
      x ^= x << 5; x >>>= 0;
      return x / 4294967296;
    };
  }

  // Ngắt dòng theo TỪ trong maxW (thay cho việc co chữ theo chiều ngang).
  // Từ nào dài hơn cả dòng (vd. tên model không có dấu cách) thì cắt cứng — tương đương
  // word-break: break-all. Ước lượng bề rộng ký tự ≈ 0.56em là đủ an toàn cho font hệ thống.
  function wrapLines(text, fontPx, maxW, maxLines) {
    const maxChars = Math.max(4, Math.floor(maxW / (fontPx * 0.56)));
    const words = String(text == null ? '' : text).split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (let w of words) {
      while (w.length > maxChars) {
        if (cur) { lines.push(cur); cur = ''; }
        lines.push(w.slice(0, maxChars));
        w = w.slice(maxChars);
      }
      if (!cur) cur = w;
      else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    if (!lines.length) lines.push('');
    if (lines.length > maxLines) {
      const kept = lines.slice(0, maxLines);
      kept[maxLines - 1] = kept[maxLines - 1].replace(/\s+$/, '') + '…';
      return kept;
    }
    return lines;
  }

  // Kích thước + số dòng của một node (khung cao lên theo số dòng, không nén chữ).
  function measureNode(n) {
    const innerW = NODE_W - PAD_X * 2;
    const labelLines = wrapLines(n.label, LABEL_FS, innerW, MAX_LABEL_LINES);
    const subText = n.model ? `${n.name} · ${n.model}` : n.name;
    const subLines = wrapLines(subText, SUB_FS, innerW, MAX_SUB_LINES);
    const h = PAD_Y * 2 + labelLines.length * LABEL_LH + 2 + subLines.length * SUB_LH;
    return { w: NODE_W, h: Math.max(46, Math.round(h)), labelLines, subLines };
  }

  const ROLE_LABEL = { leader: 'Leader', worker: 'Worker', tester: 'Tester' };

  // Danh sách node suy ra TỪ CẤU HÌNH (không nhận từ model).
  function nodeList(st) {
    const agents = (st.config && st.config.agents) || [];
    const leaders = agents.filter(a => a.role === 'leader');
    let workerN = 0;
    let testerN = 0;
    return agents.map(a => {
      let label = ROLE_LABEL[a.role] || a.role;
      if (a.role === 'leader') label = a.backup ? 'Sub-Leader' : 'Main-Leader';
      else if (a.role === 'worker') label = `Worker-${++workerN}`;
      else if (a.role === 'tester') label = `Tester-${++testerN}`;
      return { id: a.id, role: a.role, backup: !!a.backup, label, name: a.name || a.id, model: a.model || '' };
    });
  }
  FP.mindNodes = nodeList;

  // --------------------------------------------------------------- cách xếp
  //
  // Ba cách xếp dựng sẵn — mỗi lần bấm "Xếp lại" đổi sang cách kế tiếp (vòng tròn
  // 0 → 1 → 2 → 0). Mục tiêu: DÂY DỄ NHÌN. Trước đây "Xếp lại" đặt vị trí NGẪU NHIÊN
  // nên worker/tester rơi lung tung, dây cắt chéo nhau và chữ chạy chồng lên node.
  //   A. hàng dọc  : Leader hàng trên · Worker hàng giữa · Tester hàng dưới
  //   B. cột       : Leader cột trái · Worker cột giữa · Tester cột phải
  //   C. so le     : Leader trên · Worker zigzag · Tester dưới (rộng, thoáng)
  const LAYOUT_NAMES = ['hàng dọc', 'cột trái→phải', 'so le'];
  FP.mindLayoutNames = () => LAYOUT_NAMES.slice();

  const clampPos = (x, y) => ({ x: Math.min(0.94, Math.max(0.06, x)), y: Math.min(0.93, Math.max(0.07, y)) });
  const spread = (n, pad = 0.14) => {
    if (n <= 1) return [0.5];
    const span = 1 - pad * 2;
    return Array.from({ length: n }, (_, i) => pad + (span * i) / (n - 1));
  };

  function presetPositions(idx, nodes) {
    const leaders = nodes.filter(n => n.role === 'leader');
    const workers = nodes.filter(n => n.role === 'worker');
    const testers = nodes.filter(n => n.role === 'tester');
    const main = leaders.find(n => !n.backup) || leaders[0];
    const sub = leaders.find(n => n.backup && n !== main);
    const out = {};
    const kind = ((idx % 3) + 3) % 3;

    if (kind === 1) {
      // B. cột trái → phải
      if (main) out[main.id] = clampPos(0.12, sub ? 0.3 : 0.5);
      if (sub) out[sub.id] = clampPos(0.12, 0.72);
      const ys = spread(workers.length, 0.12);
      workers.forEach((w, i) => { out[w.id] = clampPos(0.5, ys[i]); });
      const ty = spread(testers.length, 0.35);
      testers.forEach((t, i) => { out[t.id] = clampPos(0.87, ty[i]); });
      return out;
    }

    if (kind === 2) {
      // C. so le: worker xen kẽ hai hàng để dây không cắt qua nhau
      if (main) out[main.id] = clampPos(0.5, 0.1);
      if (sub) out[sub.id] = clampPos(0.86, 0.19);
      const xs = spread(workers.length, 0.12);
      workers.forEach((w, i) => { out[w.id] = clampPos(xs[i], i % 2 ? 0.62 : 0.42); });
      const tx = spread(testers.length, 0.38);
      testers.forEach((t, i) => { out[t.id] = clampPos(tx[i], 0.87); });
      return out;
    }

    // A (mặc định). hàng dọc: Leader trên · Worker giữa · Tester dưới
    if (main) out[main.id] = sub ? clampPos(0.3, 0.12) : clampPos(0.5, 0.12);
    if (sub) out[sub.id] = clampPos(0.72, 0.12);
    const xs = spread(workers.length, 0.13);
    workers.forEach((w, i) => { out[w.id] = clampPos(xs[i], 0.5); });
    const tx = spread(testers.length, 0.38);
    testers.forEach((t, i) => { out[t.id] = clampPos(tx[i], 0.87); });
    return out;
  }

  function positions(st, nodes) {
    const saved = (st.layout && st.layout.nodes) || {};
    const idx = Number(st.layout && st.layout.layoutIdx) || 0;
    const preset = presetPositions(idx, nodes);
    const out = {};
    nodes.forEach(n => {
      // Vị trí người dùng ĐÃ KÉO thì tôn trọng; còn lại lấy theo cách xếp đang chọn.
      if (saved[n.id] && Number.isFinite(saved[n.id].x) && Number.isFinite(saved[n.id].y)) {
        out[n.id] = { x: saved[n.id].x, y: saved[n.id].y };
      } else if (preset[n.id]) {
        out[n.id] = preset[n.id];
      } else {
        out[n.id] = clampPos(0.5, 0.5);
      }
    });
    return out;
  }

  // Trạng thái hiển thị của từng agent: vàng(đang chạy) / đỏ(lỗi) / xanh dương(chờ) /
  // xanh lá(xong PASS) / xám(chưa chạy).
  function agentState(st, nodes) {
    const run = st.run || {};
    const tasks = run.tasks || [];
    const prog = run.progress || [];
    const out = {};
    nodes.forEach(n => {
      const mine = tasks.filter(t => t.agentId === n.id);
      const running = mine.some(t => t.status === 'running') || prog.some(p => p.agentId === n.id);
      const failed = mine.some(t => t.status === 'failed') ||
        (run.events || []).some(e => e.type === 'agent_error' && e.agentId === n.id);
      const done = mine.some(t => t.status === 'completed' && t.verdict && t.verdict.verdict === 'PASS');
      const waited = (run.status === 'running' || run.status === 'planning');
      let cls = 'act-gray';
      if (running) cls = 'act-yellow';
      else if (failed) cls = 'act-red';
      else if (done) cls = 'act-green';
      else if (waited) cls = 'act-blue';
      out[n.id] = cls;
    });
    return out;
  }

  function activeLeaderId(st, nodes) {
    const lead = (st.run && st.run.leader) || {};
    const main = nodes.find(n => n.role === 'leader' && !n.backup);
    const sub = nodes.find(n => n.role === 'leader' && n.backup);
    if (lead.onBackup && sub) return sub.id;
    return main ? main.id : (sub ? sub.id : '');
  }

  function links(st, nodes) {
    const out = [];
    const main = nodes.find(n => n.role === 'leader' && !n.backup);
    const sub = nodes.find(n => n.role === 'leader' && n.backup);
    const workers = nodes.filter(n => n.role === 'worker');
    const testers = nodes.filter(n => n.role === 'tester');
    const act = activeLeaderId(st, nodes);
    if (main && sub) out.push({ from: main.id, to: sub.id, kind: 'leader' });
    const leader = nodes.find(n => n.id === act);
    if (leader) {
      for (const w of workers) out.push({ from: leader.id, to: w.id, kind: 'assign' });
      for (const t of testers) out.push({ from: t.id, to: leader.id, kind: 'verdict' });
    }
    for (const w of workers) for (const t of testers) out.push({ from: w.id, to: t.id, kind: 'test' });
    return out;
  }
  FP.mindLinks = links;

  const sigOf = (st, nodes, pos) => JSON.stringify({
    id: st.tab.id,
    a: nodes.map(n => n.id + n.label + n.model).join('|'),
    s: Object.values(agentState(st, nodes)).join(''),
    l: (st.run && st.run.leader) || null,
    p: nodes.map(n => `${pos[n.id].x.toFixed(3)},${pos[n.id].y.toFixed(3)}`).join('|'),
    t: (st.run && (st.run.tasks || []).map(t => t.id + t.status).join('|')) || ''
  });

  // Dây luôn vẽ từ node PHÍA TRÊN xuống node phía dưới.
  //
  // Vì sao: chữ "chạy dọc dây" bám hướng của <path> (textPath). Path đi từ dưới
  // LÊN thì chữ bị xoay 180° (đọc ngược, lộn đầu xuống) — đúng lỗi 3.2. Neo đầu path
  // ở node có y nhỏ hơn thì mọi nhãn đều xuôi chiều đọc, bất kể cạnh nối ai với ai.
  function edgeEnds(a, b, W, H) {
    const ax = a.x * W, ay = a.y * H, bx = b.x * W, by = b.y * H;
    return (ay <= by) ? { x1: ax, y1: ay, x2: bx, y2: by } : { x1: bx, y1: by, x2: ax, y2: ay };
  }

  function curveD(e) {
    const mx = (e.x1 + e.x2) / 2;
    return `M ${e.x1.toFixed(1)} ${e.y1.toFixed(1)} C ${mx.toFixed(1)} ${e.y1.toFixed(1)}, ${mx.toFixed(1)} ${e.y2.toFixed(1)}, ${e.x2.toFixed(1)} ${e.y2.toFixed(1)}`;
  }

  function svgEl(name, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    return el;
  }

  function render(st, opts = {}) {
    const host = $('maMind');
    if (!host) return;
    mind.lastSt = st;
    // viewBox = kích thước THẬT của khung ⇒ chữ luôn được vẽ ở tỉ lệ 1:1,
    // không còn preserveAspectRatio 'none' (thứ gây scaleX/scaleY lệch và bóp chữ).
    const W = Math.max(240, Math.round(host.clientWidth || VIEW_W));
    const H = Math.max(140, Math.round(host.clientHeight || VIEW_H));
    mind.view = { w: W, h: H };

    const nodes = nodeList(st);
    const pos = positions(st, nodes);
    const sig = sigOf(st, nodes, pos) + `#${W}x${H}`;
    if (!opts.force && sig === mind.sig) return;
    mind.sig = sig;

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'xMidYMid meet' });
    const lk = links(st, nodes);
    const stMap = agentState(st, nodes);

    // Dây nối (vẽ trước để nằm dưới node).
    const edgePaths = [];
    lk.forEach((l, i) => {
      const a = pos[l.from], b = pos[l.to];
      if (!a || !b) return;
      const ends = edgeEnds(a, b, W, H);
      const d = curveD(ends);
      const path = svgEl('path', { d, class: 'ma-mlink', id: `mlink-${i}`, 'data-from': l.from, 'data-to': l.to, 'data-kind': l.kind });
      svg.appendChild(path);
      edgePaths.push(path);
    });

    // Node: khung cao theo số dòng, chữ nằm trong max-width nên không bị nén ngang.
    nodes.forEach(n => {
      const p = pos[n.id];
      const cx = p.x * W, cy = p.y * H;
      const m = measureNode(n);
      mind.sizes[n.id] = { w: m.w, h: m.h };
      const g = svgEl('g', {
        class: `ma-mnode ${stMap[n.id] || 'act-gray'}`,
        'data-agent': n.id,
        transform: `translate(${(cx - m.w / 2).toFixed(1)},${(cy - m.h / 2).toFixed(1)})`
      });
      const rect = svgEl('rect', { width: m.w, height: m.h, rx: 8, 'stroke-width': 2 });
      g.appendChild(rect);
      m.labelLines.forEach((ln, i) => {
        const t = svgEl('text', { x: PAD_X, y: (PAD_Y + LABEL_FS * 0.95 + i * LABEL_LH).toFixed(1), class: 'lbl' });
        t.textContent = ln;
        g.appendChild(t);
      });
      const subTop = PAD_Y + m.labelLines.length * LABEL_LH + 2;
      m.subLines.forEach((ln, i) => {
        const t = svgEl('text', { x: PAD_X, y: (subTop + SUB_FS * 0.92 + i * SUB_LH).toFixed(1), class: 'sub' });
        t.textContent = ln;
        g.appendChild(t);
      });
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      const cur = (st.run && (st.run.tasks || []).find(t => t.agentId === n.id && t.status === 'running'));
      title.textContent = `${n.label} — ${n.name}\nmodel: ${n.model}${cur ? `\nđang làm: ${cur.id} ${cur.title}` : ''}`;
      g.appendChild(title);
      svg.appendChild(g);
    });

    host.innerHTML = '';
    host.appendChild(svg);
    mind.svg = svg;
    mind.pos = pos;
    mind.tabId = st.tab.id;
    // Nhãn chạy dọc dây: dựng lại từ đầu mỗi lần render (svg vừa bị thay ⇒ nhãn cũ đi theo),
    // không bao giờ có 2 nhãn cho cùng một cạnh.
    if (!mind.flow.init) {
      const saved = st.layout && st.layout.mindFlow;
      mind.flow.on = typeof saved === 'boolean' ? saved : mind.motion;
      mind.flow.init = true;
      paintFlowBtn();
    }
    // Tốc độ chữ của tab (limits.flowWordsPerSec, mặc định 10, clamp 2..30).
    setWps(wpsOf(st), false);
    buildFlow(svg, edgePaths);
    watchResize(host);
    bindDrag();
  }

  // Đổi kích thước khung ⇒ vẽ lại (vì viewBox tính bằng px thật).
  function watchResize(host) {
    if (mind.ro || typeof ResizeObserver !== 'function') return;
    let timer = 0;
    try {
      mind.ro = new ResizeObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          // Khung bị ẩn/đang ở tab khác (kích thước 0) thì không vẽ lại — tránh vẽ lại
          // vô ích và tránh dựng lại nhãn chạy khi người dùng đã rời tab.
          if (!host.clientWidth || !host.clientHeight) return;
          if (mind.dragging || !mind.lastSt || !mind.svg) return;
          mind.sig = '';
          render(mind.lastSt, { force: true });
        }, 120);
      });
      mind.ro.observe(host);
    } catch { mind.ro = null; }
  }

  function bindDrag() {
    if (!mind.svg) return;
    mind.svg.querySelectorAll('.ma-mnode').forEach(g => {
      g.addEventListener('mousedown', ev => {
        ev.preventDefault();
        const host = $('maMind');
        if (!host) return;
        const rect = host.getBoundingClientRect();
        const id = g.getAttribute('data-agent');
        g.classList.add('dragging');
        mind.dragging = { id, rect, host };
        const move = e => {
          const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
          const p = mind.pos[id] = { x, y };
          const sz = mind.sizes[id] || { w: NODE_W, h: 46 };
          const vw = (mind.view && mind.view.w) || VIEW_W, vh = (mind.view && mind.view.h) || VIEW_H;
          g.setAttribute('transform', `translate(${(x * vw - sz.w / 2).toFixed(1)},${(y * vh - sz.h / 2).toFixed(1)})`);
          redrawLinks();
        };
        const up = () => {
          g.classList.remove('dragging');
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          mind.dragging = null;
          scheduleSave();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
      g.addEventListener('click', ev => {
        // Click (không kéo) → mở terminal của agent đó.
        if (mind.dragging) return;
        const id = g.getAttribute('data-agent');
        const tab = FP.activeTab && FP.activeTab();
        if (tab && FP.maTermOpen) {
          if ($('termPanel') && $('termPanel').hidden) FP.toggleTermPanel(true);
          FP.maTermPickAgent && FP.maTermPickAgent(id);
        }
      });
      g.addEventListener('dblclick', ev => {
        ev.preventDefault();
        const id = g.getAttribute('data-agent');
        const st = FP.maStateOf && FP.maStateOf(FP.S.activeId);
        const task = st && st.run && (st.run.tasks || []).find(t => t.agentId === id && t.status !== 'completed');
        if (!task) return;
        const el = document.querySelector(`#maTasks .ma-task[data-task="${task.id}"]`);
        if (el) { el.classList.add('hl'); el.scrollIntoView({ block: 'nearest' }); setTimeout(() => el.classList.remove('hl'), 1600); }
      });
    });
  }

  function redrawLinks() {
    if (!mind.svg || !mind.pos) return;
    const st = FP.maStateOf && FP.maStateOf(mind.tabId);
    if (!st) return;
    const nodes = nodeList(st);
    const lk = links(st, nodes);
    const paths = mind.svg.querySelectorAll('.ma-mlink');
    lk.forEach((l, i) => {
      const path = paths[i];
      const a = mind.pos[l.from], b = mind.pos[l.to];
      if (!path || !a || !b) return;
      const vw = (mind.view && mind.view.w) || VIEW_W, vh = (mind.view && mind.view.h) || VIEW_H;
      path.setAttribute('d', curveD(edgeEnds(a, b, vw, vh)));
    });
  }

  function scheduleSave() {
    clearTimeout(mind.saveTimer);
    mind.saveTimer = setTimeout(() => save(), 400);
  }

  function save() {
    const tabId = mind.tabId;
    if (!tabId || !mind.pos) return;
    const nodes = {};
    for (const [k, v] of Object.entries(mind.pos)) nodes[k] = { x: v.x, y: v.y };
    const st = FP.maStateOf && FP.maStateOf(tabId);
    // layoutIdx phải đi cùng nodes: nếu không, lần bấm "Xếp lại" sau đọc lại idx cũ từ
    // server (undefined) nên luôn nhảy về cách xếp 1 chứ không xoay vòng 0→1→2→0.
    const layoutIdx = Number(st && st.layout && st.layout.layoutIdx) || 0;
    if (window.freePi.maLayout) window.freePi.maLayout(tabId, { nodes, layoutIdx }).catch(() => {});
    if (st) st.layout = { ...(st.layout || {}), nodes, layoutIdx };
  }

  // Xếp lại: đổi sang cách xếp KẾ TIẾP trong 3 cách dựng sẵn rồi lưu.
  // Trả về tên cách xếp vừa áp dụng (UI hiện nhắc).
  FP.maMindReset = function () {
    const tabId = mind.tabId;
    const st = tabId && FP.maStateOf && FP.maStateOf(tabId);
    if (!st) return '';
    const nodes = nodeList(st);
    const cur = Number(st.layout && st.layout.layoutIdx) || 0;
    const next = ((cur % 3) + 1) % 3;
    const pos = presetPositions(next, nodes);
    // Ghi ĐÈ toạ độ đã kéo: người dùng vừa yêu cầu xếp lại thì ý muốn của họ là thế.
    st.layout = { ...(st.layout || {}), layoutIdx: next, nodes: { ...pos } };
    mind.pos = { ...pos };
    mind.sig = '';
    render(st, { force: true });
    save();
    return LAYOUT_NAMES[next];
  };

  // ------------------------------------------------------- nhãn chạy dọc dây nối
  //
  // Mỗi cạnh hợp lệ có ĐÚNG MỘT <text><textPath> bám vào path của cạnh đó; mọi nhãn được
  // cập nhật startOffset bằng MỘT vòng requestAnimationFrame chung. Vòng lặp tự dừng khi:
  // tắt hiệu ứng, khung MindMap ẩn/đổi tab (svg bị xoá), hoặc cửa sổ bị ẩn — nên không có
  // rAF nào chạy tiếp sau khi rời tab (kiểm bằng FP.MIND.flow.raf === 0).
  // Tốc độ chữ = limits.flowWordsPerSec của tab (2..30, mặc định 10 từ/giây).
  function wpsOf(st) {
    const n = Number(st && st.limits && st.limits.flowWordsPerSec);
    if (!Number.isFinite(n)) return FLOW_WPS_DEFAULT;
    return Math.min(FLOW_WPS_MAX, Math.max(FLOW_WPS_MIN, Math.round(n)));
  }

  function setWps(v, persist) {
    const n = Number(v);
    mind.flow.wps = Number.isFinite(n)
      ? Math.min(FLOW_WPS_MAX, Math.max(FLOW_WPS_MIN, Math.round(n)))
      : FLOW_WPS_DEFAULT;
    const inp = $('maMindFlowWps');
    if (inp) {
      inp.value = String(mind.flow.wps);
      inp.title = `Số từ mỗi giây (≈ ${Math.round(1000 / mind.flow.wps)} ms/từ)`;
    }
    if (persist) saveWps();
    return mind.flow.wps;
  }

  // Ghi tốc độ vào cấu hình tab (limits.flowWordsPerSec) — CHỈ gọi ma:configure, không
  // tự sửa state cục bộ để server vẫn là nguồn sự thật.
  function saveWps() {
    const tabId = mind.tabId;
    const st = tabId && FP.maStateOf && FP.maStateOf(tabId);
    if (!st || !window.freePi.maConfigure) return;
    const cfg = st.config || {};
    if (!Array.isArray(cfg.agents) || !cfg.agents.length) return;   // chưa có cấu hình hợp lệ
    const limits = { ...(cfg.limits || {}), flowWordsPerSec: mind.flow.wps };
    window.freePi.maConfigure(tabId, { ...cfg, limits }).catch(() => {});
  }

  // Ô nhập tốc độ, dựng cạnh nút "Chữ chạy" (không phải sửa index.html).
  function ensureWpsInput() {
    const btn = $('maMindFlow');
    if (!btn || !btn.parentNode) return null;
    let inp = $('maMindFlowWps');
    if (!inp) {
      inp = document.createElement('input');
      inp.id = 'maMindFlowWps';
      inp.type = 'number';
      inp.min = String(FLOW_WPS_MIN);
      inp.max = String(FLOW_WPS_MAX);
      inp.step = '1';
      inp.className = 'ma-mini-num';
      inp.setAttribute('aria-label', 'Tốc độ chữ chạy (từ/giây)');
      inp.style.cssText = 'width:60px;text-align:center;font:inherit;padding:2px 4px;border-radius:6px;' +
        'border:1px solid var(--accent-soft);background:transparent;color:inherit';
      let timer = 0;
      inp.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => setWps(inp.value, true), 400);
      });
      inp.addEventListener('change', () => setWps(inp.value, true));
      btn.parentNode.insertBefore(inp, btn.nextSibling);
    }
    if (String(inp.value) !== String(mind.flow.wps)) inp.value = String(mind.flow.wps);
    return inp;
  }

  function paintFlowBtn() {
    const btn = $('maMindFlow');
    if (!btn) return;
    btn.textContent = `Chữ chạy: ${mind.flow.on ? 'bật' : 'tắt'}`;
    btn.classList.toggle('on', mind.flow.on);
    btn.setAttribute('aria-pressed', mind.flow.on ? 'true' : 'false');
    ensureWpsInput();
  }

  function stopFlow() {
    if (mind.flow.raf) { cancelAnimationFrame(mind.flow.raf); mind.flow.raf = 0; }
  }

  function hasWords(it) {
    return !!(it && it.words && it.words.some(w => w.tp && String(w.tp.textContent || '').length));
  }

  function applyFlowVisible() {
    const on = mind.flow.on;
    for (const it of mind.flow.items) {
      if (!it.el || !it.el.style) continue;
      // Hiện khi hiệu ứng chữ chạy bật, hoặc khi nhãn đang MANG CHỮ THẬT của một lượt
      // giao tiếp (kể cả lúc người dùng đã tắt chữ chạy).
      it.el.style.display = (on || hasWords(it)) ? '' : 'none';
    }
  }

  function startFlow() {
    // Điều kiện xét TRƯỚC, và mọi nhánh "không chạy được" đều DỌN vòng lặp cũ
    // (cancel + raf = 0) — nhờ vậy không bao giờ còn rAF mồ côi khi khung ẩn/đổi tab.
    const wrap = $('maMindWrap');
    const canRun = !!mind.flow.on && mind.flow.items.length > 0 && !!mind.motion &&
      !!wrap && !wrap.hidden && !!wrap.offsetParent && !document.hidden;
    if (!canRun) { stopFlow(); return; }
    if (mind.flow.raf) return;         // đã có ĐÚNG MỘT vòng đang chạy
    stopFlow();                        // dọn id cũ (phòng khi id còn sót từ lần trước)
    mind.flow.t0 = (window.performance && performance.now()) || Date.now();
    const step = now => {
      mind.flow.raf = 0;
      const w = $('maMindWrap');
      // Tự dừng khi khung bị ẩn / chuyển sang tab khác / không còn nhãn: vòng lặp không
      // thể sống tiếp sau khi rời tab MA.
      if (!mind.flow.on || !mind.flow.items.length || !mind.svg || !w || w.hidden ||
          !w.offsetParent || document.hidden) return;
      const sec = (now - mind.flow.t0) / 1000;
      for (const it of mind.flow.items) {
        if (!it.el.isConnected) continue;
        const words = it.words || [];
        if (!words.length) continue;
        // Bề rộng THẬT của từng từ (px) → % chiều dài dây. Trước đây khoảng cách là
        // hằng số FLOW_SPEED/wps = 2,2% ≈ 13 px trong khi một từ rộng ~30–60 px ⇒ các
        // từ DÁN chồng lên nhau thành một khối (lỗi 3.1).
        const lenPx = it.lenPx || (it.lenPx = pathLenOf(it.edge));
        const lastW = words[words.length - 1];
        const clusterPct = lenPx > 0 ? ((lastW.at + lastW.w) / lenPx) * 100 : 0;
        // Cả cụm (từ đầu → hết từ cuối) đi hết FLOW_SPAN rồi mới quay lại: nhờ vậy thứ
        // tự luôn ỔN ĐỊNH và không bao giờ có từ nhảy về đầu khi từ khác còn giữa dây.
        const total = FLOW_SPAN + Math.max(clusterPct, 1);
        const base = (it.phase + sec * FLOW_SPEED) % total;
        for (let i = 0; i < words.length; i++) {
          const w = words[i];
          // Từ sau nằm SAU từ trước đúng bề rộng của chính nó ⇒ nối đuôi, không chồng.
          const pct = FLOW_FROM + base - (lenPx > 0 ? (w.at / lenPx) * 100 : 0);
          const visible = pct >= FLOW_FROM - 0.01 && pct <= FLOW_FROM + FLOW_SPAN;
          if (visible !== w.shown) {
            w.shown = visible;
            w.tp.style.opacity = visible ? '' : '0';
          }
          if (visible) w.tp.setAttribute('startOffset', pct.toFixed(2) + '%');
        }
      }
      mind.flow.raf = requestAnimationFrame(step);
    };
    // Gọi frame đầu bằng tay — cả file chỉ có MỘT chỗ gọi rAF cho vòng lặp này.
    // Bọc try/catch: frame đầu chạy ĐỒNG BỘ trong startFlow, không được để lỗi DOM ở
    // đây làm hỏng cả lượt gán chữ.
    try { step((window.performance && performance.now()) || Date.now()); } catch { /* vòng lặp tự bật lại sau */ }
  }

  // Dựng khung chữ cho đúng các path vừa vẽ — luôn reset danh sách trước, nên re-render
  // không thể sinh nhãn trùng. NỘI DUNG chữ để TRỐNG: chữ chỉ xuất hiện khi có lượt giao
  // tiếp thật (FP.maMindSignal gán text vào đúng textPath của cạnh đó).
  function buildFlow(svg, paths) {
    stopFlow();
    // Chữ đang chạy phải SỐNG SÓT qua lần render lại (resize khung, state đổi): render
    // dựng lại toàn bộ <text> mới nên nếu không chép lại, chữ sẽ biến mất giữa chừng.
    const now = Date.now();
    const alive = [];
    for (const it of mind.flow.items) {
      if (!it.words || !it.words.length || !it.sigAt) continue;
      const life = it.lifeMs || SIG_MS;
      if (now - it.sigAt >= life) continue;                 // đã hết hạn ⇒ bỏ
      if (it.timer) { clearTimeout(it.timer); it.timer = 0; } // timer cũ bám DOM sắp bỏ
      alive.push({ edge: it.edge, words: it.words.map(w => w.text), sigAt: it.sigAt, lifeMs: life });
    }
    mind.flow.items = [];
    if (!svg || !paths || !paths.length) return;
    paths.forEach(path => {
      if (!path.id) return;
      const kind = path.getAttribute('data-kind') || '';
      const t = svgEl('text', {
        class: 'ma-mflow',
        'data-edge': path.id,
        'data-kind': kind,
        'data-from': path.getAttribute('data-from') || '',
        'data-to': path.getAttribute('data-to') || '',
        'aria-hidden': 'true'
      });
      // Tooltip/aria — CHỖ DUY NHẤT còn dùng nhãn mô tả của loại cạnh.
      const title = svgEl('title', {});
      title.textContent = EDGE_ARIA[kind] || 'dây nối agent';
      t.appendChild(title);
      t.setAttribute('aria-label', EDGE_ARIA[kind] || 'dây nối agent');
      // KHÔNG tạo textPath hằng: mỗi từ là một <textPath> riêng, chỉ sinh ra khi có
      // lượt giao tiếp thật (bindWords) — nhờ vậy không bao giờ có chữ bịa trên dây.
      svg.appendChild(t);
      // Lệch pha theo thứ tự cạnh để nhiều nhãn không dồn về cùng một chỗ.
      const item = { el: t, tp: null, words: [], edge: path.id, kind, phase: mind.flow.items.length * 37, timer: 0, lifeMs: 0 };
      mind.flow.items.push(item);
      // Gắn lại chữ của tín hiệu còn hạn (nếu có) vào khung vừa dựng.
      const keep = alive.find(a => a.edge === item.edge);
      if (keep) {
        bindWords(item, keep.words);
        item.sigAt = keep.sigAt;
        item.lifeMs = keep.lifeMs;
        const left = Math.max(200, keep.lifeMs - (now - keep.sigAt));
        item.timer = setTimeout(() => { clearSignal(item); applyFlowVisible(); }, left);
      }
    });
    applyFlowVisible();
    if (mind.flow.on) startFlow();
  }

  FP.maMindFlowSet = function (on, opts = {}) {
    mind.flow.on = !!on;
    mind.flow.init = true;
    paintFlowBtn();
    applyFlowVisible();
    if (mind.flow.on) startFlow(); else stopFlow();
    if (opts.persist && mind.tabId && window.freePi.maLayout) {
      window.freePi.maLayout(mind.tabId, { mindFlow: mind.flow.on }).catch(() => {});
    }
    return mind.flow.on;
  };
  FP.maMindFlow = () => mind.flow.on;

  // ------------------------------------------------------------------ hiệu ứng chữ chạy
  //
  // Chữ chạy = NỘI DUNG THẬT của lượt giao tiếp trong run, không phải nhãn hằng:
  //   task_start  → đầu prompt Leader vừa gửi Worker        (Leader → Worker)
  //   test_start  → đầu prompt nghiệm thu gửi Tester        (Worker → Tester)
  //   task_report → đầu phản hồi/báo cáo thật của Worker    (Worker → Leader)
  //   verdict     → đầu kết luận thật của Tester           (Tester → Leader)
  // Event mang chữ thật trong trường `text` (ma-orchestrator.js phát ra; tối đa 240 ký tự),
  // ở đây rút gọn ≤ 40 ký tự, tối đa 3 hiệu ứng cùng lúc, tự xoá sau ~3s.
  const SIGNAL = {
    task_start: { from: 'leader', to: 'worker' },
    task_report: { from: 'worker', to: 'leader' },
    test_start: { from: 'worker', to: 'tester' },
    verdict: { from: 'tester', to: 'leader' },
    leader_switch: { from: 'leader', to: 'leader' }
  };

  // Chữ thật của một event: ưu tiên `text` do run phát ra, rồi tới các trường nội dung
  // khác (summary/error/partial/title) — KHÔNG có nhãn hằng nào ở đây.
  function realTextOf(ev) {
    const cands = [ev && ev.text, ev && ev.summary, ev && ev.error, ev && ev.partial, ev && ev.title, ev && ev.reason];
    for (const c of cands) {
      const s = String(c == null ? '' : c).replace(/\s+/g, ' ').trim();
      if (s) return s.slice(0, SIG_TEXT_MAX);
    }
    return '';
  }

  // Tách câu thành TỪNG TỪ: tối đa SIG_WORD_MAX từ, tổng ≤ SIG_TEXT_MAX ký tự.
  // Câu không có dấu cách mà dài hơn trần thì cắt cứng thành một từ duy nhất.
  function wordsOf(text) {
    const raw = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!raw) return [];
    const out = [];
    let used = 0;
    for (const w of raw.split(' ')) {
      if (out.length >= SIG_WORD_MAX) break;
      const add = (out.length ? 1 : 0) + w.length;
      if (used + add > SIG_TEXT_MAX) break;
      out.push(w);
      used += add;
    }
    if (!out.length) out.push(raw.slice(0, SIG_TEXT_MAX));
    return out;
  }

  // Thời gian sống đủ cho CẢ CỤM chạy hết dây, kẹp trong [SIG_MS, SIG_LIFE_MAX].
  // Tính theo bề rộng ĐO ĐƯỢC của cụm (px → % đường dây), không theo số từ: cụm rộng
  // thì từ cuối vào muộn hơn, cần sống lâu hơn mới đọc được hết.
  function lifeMsFor(item) {
    const words = (item && item.words) || [];
    const lenPx = (item && item.lenPx) || 0;
    const last = words[words.length - 1];
    const clusterPct = (lenPx > 0 && last) ? ((last.at + last.w) / lenPx) * 100 : 0;
    const travel = ((FLOW_SPAN + Math.max(clusterPct, 1)) / FLOW_SPEED) * 1000;
    return Math.min(SIG_LIFE_MAX, Math.max(SIG_MS, Math.round(travel)));
  }

  // Gắn N từ vào khung chữ của một cạnh: MỖI TỪ MỘT <textPath> cùng href, lệch nhau
  // đúng BỀ RỘNG ĐO ĐƯỢC của từ trước (+ khe hở) nên chạy nối đuôi như dòng chữ.
  // Chiều dài thật của path (px) — cơ sở để đổi bề rộng từ (px) ra % đường dây.
  function pathLenOf(edgeId) {
    try {
      const p = mind.svg && mind.svg.querySelector(`#${CSS.escape(edgeId)}`);
      const n = p && p.getTotalLength ? p.getTotalLength() : 0;
      return Number.isFinite(n) && n > 1 ? n : 0;
    } catch { return 0; }
  }

  // Bề rộng một từ khi vẽ bằng <textPath>: đo thật, không đoán theo số ký tự
  // (chữ có dấu tiếng Việt rộng hơn chữ thường).
  function wordWidth(tp, text) {
    try {
      const w = tp.getComputedTextLength ? tp.getComputedTextLength() : 0;
      if (Number.isFinite(w) && w > 0) return w;
    } catch {}
    return Math.max(12, String(text).length * 7.5);
  }

  function bindWords(item, words) {
    if (!item || !item.el) return;
    for (const w of item.words || []) if (w.tp && w.tp.parentNode) w.tp.parentNode.removeChild(w.tp);
    item.words = [];
    item.tp = null;
    item.lenPx = pathLenOf(item.edge);
    let at = 0;                                  // vị trí từ đầu cụm (px)
    const lenPx = item.lenPx || 0;
    words.forEach((w, i) => {
      const tp = svgEl('textPath', {
        href: `#${item.edge}`,
        startOffset: FLOW_FROM.toFixed(2) + '%',
        'data-word': String(i)
      });
      tp.textContent = w;
      item.el.appendChild(tp);
      const wPx = wordWidth(tp, w);
      // ĐẶT SẴN chỗ của từ theo thứ tự đọc (px → %). Cần thiết vì vòng chạy có thể
      // KHÔNG chạy: người dùng tắt "Chữ chạy", hoặc cửa sổ bị che (document.hidden)
      // ⇒ nếu mọi từ cứ nằm ở FLOW_FROM thì chúng chồng lên nhau thành một cục.
      const atPct = lenPx > 0 ? (at / lenPx) * 100 : 0;
      const initPct = FLOW_FROM + atPct;
      // Dây ngắn mà cụm chữ dài: từ nào không còn chỗ thì ẨN hẳn, KHÔNG kéo về sát mép
      // (kéo về là chồng lên từ trước — đúng lỗi đang sửa). Vòng chạy sẽ cho nó hiện
      // khi trượt vào khoảng chạy.
      const fits = initPct <= FLOW_FROM + FLOW_SPAN + 0.01;
      if (fits) tp.setAttribute('startOffset', initPct.toFixed(2) + '%');
      else tp.style.opacity = '0';
      item.words.push({ tp, text: w, at, w: wPx, shown: fits });
      if (i === 0) item.tp = tp;      // tương thích code cũ: tp = từ đầu tiên
      at += wPx + FLOW_WORD_GAP_PX;  // từ sau nằm sau đúng bề rộng từ trước + khe hở
    });
  }

  // Xoá chữ của một hiệu ứng: gỡ HẾT textPath con + huỷ timer hẹn giờ.
  function clearSignal(item) {
    if (!item) return;
    if (item.timer) { clearTimeout(item.timer); item.timer = 0; }
    for (const w of item.words || []) {
      if (w.tp) {
        w.tp.textContent = '';
        if (w.tp.parentNode) w.tp.parentNode.removeChild(w.tp);
      }
    }
    item.words = [];
    item.tp = null;
    item.lifeMs = 0;
  }

  // Lý do bỏ qua tín hiệu gần nhất — chỉ để chẩn đoán flaky (test đọc FP.MIND.flow.bail).
  function bail(why) {
    mind.flow.bail = why;
    return null;
  }

  FP.maMindSignal = function (ev, st) {
    mind.flow.bail = '';
    if (!st || !ev) return bail('no_state');
    const spec = SIGNAL[ev.type];
    if (!spec) return bail('no_spec');
    const wrap = $('maMindWrap');
    // Chỉ bỏ khi khung ĐÃ ĐÓNG hẳn (hidden) hoặc cửa sổ bị ẩn. Trước đây còn bỏ khi
    // offsetParent === null — trạng thái đó đến rồi đi theo layout/scroll nên tạo flaky:
    // chữ không bao giờ được tạo dù khung vẫn mở. Việc "không chạy khi vô hình" đã do
    // startFlow() lo (nó kiểm wrap.hidden/offsetParent/document.hidden mỗi frame).
    // CHỈ bỏ khi khung MindMap đã đóng hẳn. Không xét document.hidden: gán chữ không
    // cần nhìn thấy khung (vòng chạy đã tự dừng khi ẩn — startFlow kiểm mỗi frame),
    // còn xét nó ở đây thì cửa sổ bị che (occluded) làm mất luôn chữ dù khung vẫn mở.
    if (wrap && wrap.hidden) return bail('hidden');
    // Khung đang mở mà SVG chưa có (chưa render / vừa bị dựng lại) ⇒ dựng ĐỒNG BỘ ngay
    // trong lượt gọi này để việc gán chữ không phụ thuộc frame hay render sau.
    if (!mind.svg || !mind.svg.isConnected) {
      if (!mind.lastSt) return bail('no_svg');
      mind.sig = '';
      render(mind.lastSt, { force: true });
    }
    if (!mind.svg) return bail('no_svg');

    const nodes = nodeList(st);
    const act = activeLeaderId(st, nodes);
    const leaders = nodes.filter(n => n.role === 'leader');
    // Xác định cặp (from,to) theo loại event.
    let fromId = ev.agentId, toId = '';
    if (ev.type === 'task_start') {
      fromId = act; toId = ev.agentId;
    } else if (ev.type === 'task_report') {
      toId = act;
    } else if (ev.type === 'test_start') {
      fromId = ev.agentId; toId = nodes.find(n => n.role === 'tester') ? nodes.find(n => n.role === 'tester').id : '';
    } else if (ev.type === 'verdict') {
      fromId = nodes.find(n => n.role === 'tester') ? nodes.find(n => n.role === 'tester').id : '';
      toId = act;
    } else if (ev.type === 'leader_switch') {
      fromId = ev.from || (leaders[0] && leaders[0].id);
      toId = ev.to || (leaders[1] && leaders[1].id);
    }
    if (!fromId || !toId) return bail('no_pair');
    const path = mind.svg.querySelector(`.ma-mlink[data-from="${CSS.escape(fromId)}"][data-to="${CSS.escape(toId)}"]`) ||
      mind.svg.querySelector('.ma-mlink');
    if (!path) return bail('no_path');

    const text = realTextOf(ev);
    if (!text) return bail('no_text');     // không có nội dung thật ⇒ không bịa chữ

    // Tìm khung chữ của ĐÚNG cạnh này (mỗi cạnh đúng một <text>).
    let item = mind.flow.items.find(it => it.edge === path.id) || null;
    if (!item) {
      // Cạnh chưa có khung (hiếm): tạo ngay một khung bám path này.
      const t = svgEl('text', { class: 'ma-mflow', 'data-edge': path.id, 'data-kind': path.getAttribute('data-kind') || '', 'aria-hidden': 'true' });
      mind.svg.appendChild(t);
      item = { el: t, tp: null, words: [], edge: path.id, kind: path.getAttribute('data-kind') || '', phase: 0, timer: 0, lifeMs: 0 };
      mind.flow.items.push(item);
    }

    // Tối đa SIG_MAX hiệu ứng đồng thời (đếm theo TÍN HIỆU, không theo từ): đẩy cái cũ nhất.
    const active = mind.flow.items.filter(hasWords);
    if (active.length >= SIG_MAX) {
      const oldest = active.filter(it => it !== item).sort((a, b) => (a.sigAt || 0) - (b.sigAt || 0))[0];
      clearSignal(oldest);
    }

    // Tách câu thành từng từ rồi cho chạy nối đuôi; chạy hết dây mới hết hiệu ứng.
    // prefers-reduced-motion: KHÔNG tách/chạy — hiện nguyên câu tại chỗ và nháy màu dây.
    const words = mind.motion ? wordsOf(text) : [String(text).slice(0, SIG_TEXT_MAX)];
    if (!words.length) return bail('no_words');
    bindWords(item, words);
    item.sigAt = Date.now();
    item.lifeMs = lifeMsFor(item);
    if (item.timer) clearTimeout(item.timer);
    item.timer = setTimeout(() => { clearSignal(item); applyFlowVisible(); }, item.lifeMs);
    applyFlowVisible();
    if (mind.flow.on) startFlow();

    // Tôn trọng prefers-reduced-motion: vẫn hiện chữ nhưng chỉ nháy màu dây, không chạy.
    if (!mind.motion) {
      path.classList.add('hot');
      setTimeout(() => path.classList.remove('hot'), 900);
    }

    // Theo dõi bằng chứng cho test: danh sách textPath (cấp TỪ) đang có chữ.
    mind.sigEls = mind.flow.items
      .filter(hasWords)
      .reduce((acc, it) => acc.concat(it.words.filter(w => w.tp && w.tp.textContent).map(w => w.tp)), []);
  };

  // ------------------------------------------------------------------ mở/đóng khung
  FP.maMindToggle = function (force) {
    const wrap = $('maMindWrap');
    if (!wrap) return;
    const st = FP.maStateOf && FP.maStateOf(FP.S.activeId);
    const open = force === undefined ? wrap.hidden : !!force;
    wrap.hidden = !open;
    const btn = $('maMindBtn');
    if (btn) btn.classList.toggle('on', !!open);
    if (st) {
      st.layout = { ...(st.layout || {}), mindOpen: !!open };
      if (window.freePi.maLayout) window.freePi.maLayout(st.tab.id, { mindOpen: !!open }).catch(() => {});
    }
    if (open && st) { mind.sig = ''; render(st, { force: true }); }
    if (!open) {
      // Đóng khung ⇒ dừng vòng lặp nhãn chạy ngay, không để rAF chạy trên svg đã bị xoá.
      stopFlow();
      // Huỷ mọi hẹn tự xoá chữ đang chờ (không để timer bám vào DOM đã dọn).
      for (const it of mind.flow.items) clearSignal(it);
      mind.flow.items = [];
      const host = $('maMind');
      if (host) host.innerHTML = '';
      mind.sig = '';
      mind.svg = null;
      mind.sigEls = [];
    }
    if (FP.maRender) FP.maRender();
  };

  FP.maMindRender = function (st) {
    const wrap = $('maMindWrap');
    if (!wrap || wrap.hidden || !st) return;
    render(st);
    // render() bỏ qua khi chữ ký không đổi (vd. quay lại tab cũ) — vẫn phải bật lại
    // vòng lặp nhãn chạy nếu nó đã tự dừng lúc rời tab.
    if (mind.flow.on && !mind.flow.raf) startFlow();
  };

  // Chiều cao khung: mặc định 45% vùng panel, kéo được, lưu theo tab.
  FP.maMindSetHeight = function (px) {
    const wrap = $('maMindWrap');
    if (!wrap) return;
    const h = Math.max(120, Math.min(Math.round(px), Math.round(window.innerHeight * 0.8)));
    wrap.style.setProperty('--ma-mind-h', `${h}px`);
    const st = FP.maStateOf && FP.maStateOf(FP.S.activeId);
    if (st && window.freePi.maLayout) window.freePi.maLayout(st.tab.id, { mindHeight: h }).catch(() => {});
  };

  FP.maMindApplyLayout = function (st) {
    const wrap = $('maMindWrap');
    if (!wrap || !st) return;
    const h = st.layout && Number(st.layout.mindHeight);
    if (Number.isFinite(h) && h >= 120) wrap.style.setProperty('--ma-mind-h', `${h}px`);
    // Lựa chọn bật/tắt "Chữ chạy" đi theo tab (lưu trong layout.mindFlow).
    const flow = st.layout && st.layout.mindFlow;
    if (typeof flow === 'boolean' && flow !== mind.flow.on) {
      mind.flow.on = flow;
      mind.flow.init = true;
      paintFlowBtn();
      applyFlowVisible();
    }
    // Tốc độ chữ đi theo cấu hình tab (limits.flowWordsPerSec).
    setWps(wpsOf(st), false);
    ensureWpsInput();
  };

  // Nút "Chữ chạy" trong đầu khung MindMap.
  if ($('maMindFlow')) {
    $('maMindFlow').addEventListener('click', () => FP.maMindFlowSet(!mind.flow.on, { persist: true }));
    paintFlowBtn();
  }
})(window.FP);
