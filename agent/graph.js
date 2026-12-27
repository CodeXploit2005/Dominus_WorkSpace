// agent/graph.js — ĐỒ THỊ TRI THỨC của project (tích hợp graphify).
//
// Chia làm 2 phần rất khác nhau:
//   1. BUILD  — gọi graphify (Python) để trích AST ra graph.json. Chậm (giây), cần Python.
//   2. TRUY VẤN — đọc graph.json và trả lời bằng JavaScript thuần (KHÔNG cần Python).
//      Nhờ vậy model vẫn dùng được đồ thị kể cả khi runtime Python hỏng (chỉ nút
//      "Dựng đồ thị" bị vô hiệu), và mỗi câu hỏi chỉ tốn ~5ms thay vì ~900ms spawn.
//
// CÁCH LY THEO TAB: mỗi tab một thư mục <base>/<tabId>. Mọi lệnh build đều đặt
// GRAPHIFY_OUT=<thư mục đó> nên KHÔNG bao giờ ghi graphify-out vào repo người dùng.
//
// Schema graph.json (networkx node_link_data, edges="links") — đo thật 12/12/2026:
//   node: { id, label, community, file_type, norm_label, source_file, source_location }
//   link: { source, target, relation, confidence, confidence_score, context, weight }
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BUILD_TIMEOUT_MS = 10 * 60 * 1000;     // repo lớn nhất cũng đủ
const QUERY_MAX_NODES = 400;                 // trần node một lần duyệt
const RECENT_BUILD_MS = 20 * 1000;           // chống dựng liên tục

// ---------------------------------------------------------------- python

// Thứ tự dò: settings/app tự đặt → bản nhúng trong bộ cài → py -3.12 → python → graphify.exe
let PY = null;              // { file, args, envExtra, label }
let PY_ERROR = '';

function candidateList({ resourcesPath, pythonPath } = {}) {
  const out = [];
  if (pythonPath) out.push({ file: pythonPath, args: ['-m', 'graphify'], label: pythonPath });
  if (process.env.FP_PYTHON) out.push({ file: process.env.FP_PYTHON, args: ['-m', 'graphify'], label: 'FP_PYTHON' });
  // Khi chạy từ mã nguồn, Electron trỏ resourcesPath đến node_modules.
  // Dùng cùng bộ Python và pydeps mà trình đóng gói lấy từ vendor.
  const roots = new Set([resourcesPath, process.resourcesPath, path.resolve(__dirname, '..', 'vendor')]);
  for (const root of roots) {
    if (!root) continue;
    // Bộ cài: resources/python/python.exe + resources/pydeps (vendor)
    const exe = path.join(root, 'python', 'python.exe');
    if (fs.existsSync(exe)) {
      out.push({
        file: exe,
        args: ['-m', 'graphify'],
        envExtra: {
          PYTHONHOME: path.join(root, 'python'),
          PYTHONPATH: path.join(root, 'pydeps')
        },
        label: 'bundled'
      });
    }
  }
  out.push({ file: 'py', args: ['-3.12', '-m', 'graphify'], label: 'py -3.12' });
  out.push({ file: 'python', args: ['-m', 'graphify'], label: 'python' });
  const scripts = path.join(process.env.APPDATA || '', 'Python', 'Python312', 'Scripts', 'graphify.exe');
  if (fs.existsSync(scripts)) out.push({ file: scripts, args: [], label: 'graphify.exe' });
  return out;
}

// Chạy thử `--version`; lưu cái đầu tiên chạy được (cache cả lỗi để không dò lại).
function detectPython(opts = {}) {
  if (PY) return PY;
  if (PY_ERROR && !opts.force) return null;
  for (const c of candidateList(opts)) {
    const r = spawnSyncSafe(c, ['--version'], 15000);
    if (r.ok && /graphify\s+\d/i.test(r.out)) {
      PY = c;
      PY_ERROR = '';
      return PY;
    }
  }
  PY_ERROR = 'Không tìm thấy graphify. Cần Python 3.12 + `pip install --user graphifyy` (Python 3.15 KHÔNG cài được).';
  return null;
}

function resetPython() { PY = null; PY_ERROR = ''; }

function spawnSyncSafe(cmd, args, timeoutMs) {
  // Dùng spawnSync kiểu "chỉ lấy stdout" — đồng bộ vì chỉ chạy 1 lần lúc khởi động.
  const { spawnSync } = require('node:child_process');
  try {
    const r = spawnSync(cmd.file, [...cmd.args, ...args], {
      timeout: timeoutMs,
      windowsHide: true,
      encoding: 'utf8',
      env: { ...process.env, ...(cmd.envExtra || {}) }
    });
    return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`, code: r.status };
  } catch (err) {
    return { ok: false, out: String((err && err.message) || err), code: -1 };
  }
}

// ---------------------------------------------------------------- đường dẫn

function dirFor(baseDir, tabId) {
  return path.join(baseDir, String(tabId || 'none').replace(/[^\w.-]/g, '_'));
}
function graphPath(dir) { return path.join(dir, 'graph.json'); }
function hasGraph(dir) {
  try { return fs.statSync(graphPath(dir)).isFile(); } catch { return false; }
}

// ---------------------------------------------------------------- build

const lastBuild = new Map();   // dir → ms

// Dựng/cập nhật đồ thị. Trả { ok, ms, nodes, edges, out, code }.
// `onLog(line)` tuỳ chọn để UI thấy tiến trình.
function build({ folder, dir, force = false, timeoutMs = BUILD_TIMEOUT_MS, onLog } = {}) {
  return new Promise(resolve => {
    const py = detectPython();
    if (!py) return resolve({ ok: false, code: 'no-python', error: PY_ERROR });

    const prev = lastBuild.get(dir) || 0;
    if (!force && Date.now() - prev < RECENT_BUILD_MS && hasGraph(dir)) {
      return resolve({ ok: true, code: 'recent', skipped: true, nodes: 0, edges: 0 });
    }

    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    const t0 = Date.now();
    // `update` nếu đã có graph (tăng dần, nhanh), `extract` nếu chưa.
    const sub = hasGraph(dir) && !force ? 'update' : 'extract';
    const args = [...py.args, sub, folder, '--code-only'];
    const child = spawn(py.file, args, {
      cwd: folder,
      windowsHide: true,
      env: {
        ...process.env,
        ...(py.envExtra || {}),
        GRAPHIFY_OUT: dir,
        GRAPHIFY_NO_AUTO_REFRESH: '1'   // không tự cài skill/làm mới ngoài ý muốn
      }
    });

    let out = '';
    const cap = s => { if (out.length < 200000) out += s; };
    child.stdout.on('data', d => { const s = d.toString(); cap(s); if (onLog) onLog(s); });
    child.stderr.on('data', d => { const s = d.toString(); cap(s); if (onLog) onLog(s); });

    let done = false;
    const finish = res => { if (done) return; done = true; clearTimeout(timer); resolve(res); };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, code: 'timeout', error: `quá ${Math.round(timeoutMs / 1000)}s`, out });
    }, timeoutMs);

    child.on('error', err => finish({ ok: false, code: 'spawn', error: String((err && err.message) || err) }));
    child.on('close', code => {
      const ms = Date.now() - t0;
      if (code !== 0) return finish({ ok: false, code: `exit${code}`, error: tailLines(out, 6), out, ms });
      const g = loadGraph(dir, { reload: true });
      lastBuild.set(dir, Date.now());
      finish({
        ok: !!g && g.nodes.length > 0,
        code: g && g.nodes.length ? 'ok' : 'empty',
        ms,
        nodes: g ? g.nodes.length : 0,
        edges: g ? g.links.length : 0,
        communities: g ? g.communities : 0,
        out
      });
    });
  });
}

// Đồ thị có "cũ" so với code không? Chỉ xét 400 file mtime lớn nhất (rẻ).
function ensureFresh({ folder, dir, limit = 400 } = {}) {
  if (!hasGraph(dir)) return { needed: true, reason: 'no-graph' };
  let gAt = 0;
  try { gAt = fs.statSync(graphPath(dir)).mtimeMs; } catch { return { needed: true, reason: 'no-graph' }; }
  const files = [];
  const walk = (d, n) => {
    if (files.length >= limit) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (files.length >= limit) return;
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist' || e.name === 'graphify-out') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, n + 1);
      else if (/\.(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|cs|c|cpp|rb|php|kt|scala)$/i.test(e.name)) {
        try { files.push(fs.statSync(p).mtimeMs); } catch {}
      }
    }
  };
  walk(folder, 0);
  const newest = files.length ? Math.max(...files) : 0;
  return { needed: newest > gAt, reason: newest > gAt ? 'stale' : 'fresh', files: files.length };
}

function tailLines(s, n) {
  return String(s || '').trim().split('\n').slice(-n).join('\n').slice(0, 1200);
}

// ---------------------------------------------------------------- nạp graph.json

const cache = new Map();     // dir → { at, nodes, links, byId, adj, rev, idx, communities }

function loadGraph(dir, { reload = false } = {}) {
  let at = 0;
  try { at = fs.statSync(graphPath(dir)).mtimeMs; } catch { return null; }
  const hit = cache.get(dir);
  if (!reload && hit && hit.at === at) return hit;

  let raw;
  try { raw = JSON.parse(fs.readFileSync(graphPath(dir), 'utf8')); } catch { return null; }
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const links = Array.isArray(raw.links) ? raw.links : [];

  const byId = new Map();
  const adj = new Map();     // id → [{ to, link }]
  const rev = new Map();     // id → [{ from, link }]
  const comm = new Set();
  for (const n of nodes) {
    byId.set(n.id, n);
    adj.set(n.id, []);
    rev.set(n.id, []);
    if (n.community != null) comm.add(n.community);
  }
  for (const l of links) {
    if (adj.has(l.source)) adj.get(l.source).push({ to: l.target, link: l });
    if (rev.has(l.target)) rev.get(l.target).push({ from: l.source, link: l });
  }
  const g = { at, nodes, links, byId, adj, rev, communities: comm.size, dir };
  cache.set(dir, g);
  return g;
}

// Bản gọn cho renderer: chỉ node nhiều cạnh nhất + cạnh nối giữa chúng.
function readForUi(dir, maxNodes = 1200) {
  const g = loadGraph(dir);
  if (!g) return { ok: false, reason: 'chưa có đồ thị cho tab này — bấm "Dựng đồ thị"' };
  const deg = new Map(g.nodes.map(n => [n.id, (g.adj.get(n.id) || []).length + (g.rev.get(n.id) || []).length]));
  const keep = [...g.nodes].sort((a, b) => (deg.get(b.id) || 0) - (deg.get(a.id) || 0)).slice(0, maxNodes);
  const keepIds = new Set(keep.map(n => n.id));
  const nodes = keep.map(n => ({
    id: n.id,
    label: n.label || n.id,
    community: n.community == null ? -1 : n.community,
    file: n.source_file || '',
    loc: n.source_location || '',
    deg: deg.get(n.id) || 0
  }));
  const links = g.links.filter(l => keepIds.has(l.source) && keepIds.has(l.target))
    .map(l => ({ source: l.source, target: l.target, relation: l.relation || '' }));
  return { ok: true, nodes, links, communities: g.communities, total: g.nodes.length, dir };
}

// ---------------------------------------------------------------- truy vấn (JS thuần)

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'how', 'what', 'where', 'when',
  'does', 'đó', 'này', 'thì', 'những', 'của', 'trong', 'một', 'và', 'có', 'khi', 'làm', 'sao',
  'cho', 'với', 'các', 'để', 'khi', 'ra', 'vào', 'nó', 'tôi', 'mình', 'hãy', 'được']);

function terms(text) {
  return [...new Set(String(text || '').toLowerCase().split(/[^a-z0-9_]+/)
    .filter(t => t.length > 1 && !STOP.has(t)))].slice(0, 12);
}

function scoreNodes(g, ts) {
  const scored = [];
  for (const n of g.nodes) {
    const lab = String(n.norm_label || n.label || n.id).toLowerCase();
    const id = String(n.id).toLowerCase();
    const file = String(n.source_file || '').toLowerCase();
    let s = 0;
    for (const t of ts) {
      if (lab === t) s += 6;
      else if (lab.includes(t)) s += 4;
      else if (id.includes(t)) s += 2.5;
      else if (file.includes(t)) s += 1.5;
    }
    if (s > 0) scored.push({ n, s });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored;
}

function nodeLine(n, g) {
  const deg = (g.adj.get(n.id) || []).length + (g.rev.get(n.id) || []).length;
  return `NODE ${n.label || n.id} [src=${n.source_file || '?'} loc=${n.source_location || '?'} community=${n.community == null ? '?' : n.community} deg=${deg}]`;
}
function edgeLine(l) {
  return `EDGE ${l.source} -[${l.relation || 'rel'}]-> ${l.target}${l.confidence ? ` (${l.confidence})` : ''}`;
}

// BFS có giới hạn độ sâu thật (traverse() ở trên gom 1 mức; hàm này đúng nghĩa depth).
function bfsDepth(g, seeds, depth = 2, maxNodes = QUERY_MAX_NODES, reverseOnly = false) {
  const level = new Map();
  const q = [];
  for (const s of seeds) { level.set(s, 0); q.push(s); }
  const edges = [];
  for (let i = 0; i < q.length; i++) {
    const id = q[i];
    const d = level.get(id);
    if (d >= depth) continue;
    const neigh = reverseOnly ? (g.rev.get(id) || []).map(x => ({ next: x.from, link: x.link }))
      : [...(g.adj.get(id) || []).map(x => ({ next: x.to, link: x.link })),
        ...(g.rev.get(id) || []).map(x => ({ next: x.from, link: x.link }))];
    for (const { next, link } of neigh) {
      if (edges.length < maxNodes * 3) edges.push(link);
      if (next && !level.has(next) && level.size < maxNodes) { level.set(next, d + 1); q.push(next); }
    }
  }
  return { ids: [...level.keys()], level, edges };
}

const tok = s => Math.ceil(String(s || '').length / 4);

function cut(text, budget) {
  const maxChars = Math.max(400, budget * 4);
  if (text.length <= maxChars) return text;
  const head = text.slice(0, maxChars);
  const at = head.lastIndexOf('\n');
  return `${at > 200 ? head.slice(0, at) : head}\n… (cắt bớt cho vừa ~${budget} token — tăng budget hoặc hỏi cụ thể hơn)`;
}

function query({ dir, question, depth = 2, budget = 1200, dfs = false, seedLabels = [] } = {}) {
  const g = loadGraph(dir);
  if (!g) return { ok: false, code: 'no-graph', out: 'Chưa có đồ thị cho tab này — cần dựng đồ thị trước (nút "Dựng đồ thị").' };
  const ts = terms(question);
  if (!ts.length) return { ok: false, code: 'empty-question', out: 'Câu hỏi rỗng hoặc chỉ có từ dừng — nêu tên khái niệm/hàm/file cụ thể.' };

  let seeds = [];
  if (seedLabels.length) {
    for (const lab of seedLabels) {
      const hit = findNodes(g, lab);
      if (hit.length) seeds.push(hit[0].id);
    }
  }
  const scored = scoreNodes(g, ts);
  if (!seeds.length) seeds = scored.slice(0, 6).map(x => x.n.id);
  if (!seeds.length) {
    return {
      ok: false, code: 'no_seeds',
      out: `Không có node nào khớp từ khoá: ${ts.join(', ')}.\n`
        + `Gợi ý: thử từ khoá là tên hàm/class/file, hoặc dùng tool "graph_god_nodes" để xem các thành phần trung tâm.`
    };
  }

  const dep = Math.min(6, Math.max(1, Number(depth) || 2));
  const { ids, level } = bfsDepth(g, seeds, dep);
  const seedLabelsOut = seeds.map(id => (g.byId.get(id) || {}).label || id);
  const lines = [];
  lines.push(`Graph: ${path.basename(dir)}/graph.json (${g.nodes.length} node) | Traversal: ${dfs ? 'DFS' : 'BFS'} depth=${dep} | Start: [${seedLabelsOut.slice(0, 4).map(s => `'${s}'`).join(', ')}] | ${ids.length} node`);

  const inSet = new Set(ids);
  const edges = g.links.filter(l => inSet.has(l.source) && inSet.has(l.target));
  // Thứ tự: node gần hạt giống trước, cùng mức thì theo mật độ liên kết.
  ids.sort((a, b) => (level.get(a) ?? 9) - (level.get(b) ?? 9));
  for (const id of ids) {
    const n = g.byId.get(id);
    if (n) lines.push(nodeLine(n, g));
  }
  for (const l of edges.slice(0, 240)) lines.push(edgeLine(l));

  const out = cut(lines.join('\n'), Math.min(4000, Math.max(200, Number(budget) || 1200)));
  return { ok: true, out, nodes: ids.map(id => (g.byId.get(id) || {}).label).filter(Boolean).slice(0, 40), total: ids.length };
}

// Tìm node theo label/id gần đúng (không phân biệt hoa thường, bỏ ký tự đặc biệt).
function findNodes(g, label) {
  const want = String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!want) return [];
  const exact = [], part = [];
  for (const n of g.nodes) {
    const a = String(n.norm_label || '').replace(/[^a-z0-9]+/g, '');
    const b = String(n.label || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const c = String(n.id || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (a === want || b === want || c === want) exact.push(n);
    else if (b.includes(want) || c.includes(want)) part.push(n);
  }
  return exact.length ? exact : part;
}

function pathOf({ dir, from, to, maxHops = 6 } = {}) {
  const g = loadGraph(dir);
  if (!g) return { ok: false, code: 'no-graph', out: 'Chưa có đồ thị cho tab này.' };
  const A = findNodes(g, from), B = findNodes(g, to);
  if (!A.length) return { ok: false, code: 'no-from', out: `Không thấy node "${from}". Thử tên khác hoặc dùng graph_query.` };
  if (!B.length) return { ok: false, code: 'no-to', out: `Không thấy node "${to}". Thử tên khác hoặc dùng graph_query.` };
  if (A.length > 6 || B.length > 6) {
    return { ok: false, code: 'ambiguous', out: `Tên mơ hồ.\nA: ${A.slice(0, 8).map(n => n.label).join(', ')}\nB: ${B.slice(0, 8).map(n => n.label).join(', ')}` };
  }

  // BFS hai chiều (coi cạnh là vô hướng — phù hợp để "A liên quan B thế nào")
  let best = null;
  for (const a of A) for (const b of B) {
    const prev = new Map([[a.id, null]]);
    const q = [a.id];
    while (q.length) {
      const id = q.shift();
      if (id === b.id) break;
      const step = [...(g.adj.get(id) || []).map(x => ({ next: x.to, link: x.link, dir: 'fwd' })),
        ...(g.rev.get(id) || []).map(x => ({ next: x.from, link: x.link, dir: 'rev' }))];
      for (const s of step) {
        if (!s.next || prev.has(s.next)) continue;
        prev.set(s.next, { id, link: s.link, dir: s.dir });
        q.push(s.next);
      }
    }
    if (!prev.has(b.id)) continue;
    const chain = [];
    let cur = b.id;
    while (cur && prev.get(cur)) { const p = prev.get(cur); chain.unshift({ from: p.id, to: cur, link: p.link, dir: p.dir }); cur = p.id; }
    if (!best || chain.length < best.length) best = chain;
  }
  if (!best) {
    return { ok: false, code: 'no-path', out: `Không có đường đi giữa "${A[0].label}" và "${B[0].label}" trong ${maxHops} hop.` };
  }
  const lines = [`Shortest path (${best.length} hop):`];
  lines.push(`  ${(g.byId.get(best[0].from) || {}).label || best[0].from}`);
  for (const h of best) {
    const arrow = h.dir === 'fwd' ? `-[${h.link.relation || 'rel'}]->` : `<-[${h.link.relation || 'rel'}]-`;
    lines.push(`  ${arrow} ${(g.byId.get(h.to) || {}).label || h.to}`);
  }
  const files = [...new Set(best.map(h => h.link.source_file).filter(Boolean))];
  if (files.length) lines.push(`Files: ${files.join(', ')}`);
  return { ok: true, out: lines.join('\n'), nodes: best.map(h => (g.byId.get(h.to) || {}).label).filter(Boolean) };
}

function explain({ dir, node, limit = 20 } = {}) {
  const g = loadGraph(dir);
  if (!g) return { ok: false, code: 'no-graph', out: 'Chưa có đồ thị cho tab này.' };
  const hits = findNodes(g, node);
  if (!hits.length) {
    return { ok: false, code: 'no-node', out: `Không thấy node "${node}". Đồ thị chỉ chứa khai báo (function/class/import), không có biến gán kiểu FP.renderChat. Thử graph_query theo từ khoá.` };
  }
  const n = hits[0];
  const out = [...(g.adj.get(n.id) || []).slice(0, limit).map(x => ({ other: x.to, link: x.link, dir: 'out' })),
    ...(g.rev.get(n.id) || []).slice(0, limit).map(x => ({ other: x.from, link: x.link, dir: 'in' }))];
  const lines = [`NODE ${n.label || n.id}`, nodeLine(n, g).replace(/^NODE /, '  ')];
  for (const o of out) {
    const lab = (g.byId.get(o.other) || {}).label || o.other;
    lines.push(o.dir === 'out' ? `  --[${o.link.relation || 'rel'}]--> ${lab}` : `  <--[${o.link.relation || 'rel'}]-- ${lab}`);
  }
  if (out.length >= limit * 2) lines.push(`  … (chỉ hiện ${limit} mỗi chiều)`);
  return { ok: true, out: cut(lines.join('\n'), 1200), nodes: [n.label].filter(Boolean) };
}

function affected({ dir, node, depth = 2 } = {}) {
  const g = loadGraph(dir);
  if (!g) return { ok: false, code: 'no-graph', out: 'Chưa có đồ thị cho tab này.' };
  const hits = findNodes(g, node);
  if (!hits.length) return { ok: false, code: 'no-node', out: `Không thấy node "${node}". Thử graph_query trước.` };
  const dep = Math.min(5, Math.max(1, Number(depth) || 2));
  const { ids, level } = bfsDepth(g, [hits[0].id], dep, QUERY_MAX_NODES, true);
  const lines = [`Affected by ${hits[0].label || hits[0].id} (duyệt ngược, depth=${dep}) — ${ids.length - 1} node:`];
  ids.filter(id => id !== hits[0].id).sort((a, b) => (level.get(a) ?? 9) - (level.get(b) ?? 9))
    .slice(0, 120).forEach(id => {
      const n = g.byId.get(id) || {};
      lines.push(`- ${n.label || id} [${n.source_file || '?'}:${n.source_location || '?'}] (cấp ${level.get(id)})`);
    });
  if (ids.length <= 1) lines.push('- (không có phụ thuộc ngược — node này là lá)');
  return { ok: true, out: cut(lines.join('\n'), 1200), nodes: ids.map(id => (g.byId.get(id) || {}).label).filter(Boolean).slice(0, 30) };
}

function godNodes({ dir, top = 10 } = {}) {
  const g = loadGraph(dir);
  if (!g) return { ok: false, code: 'no-graph', out: 'Chưa có đồ thị cho tab này.' };
  const rows = g.nodes.map(n => ({
    label: n.label || n.id,
    file: n.source_file || '',
    loc: n.source_location || '',
    community: n.community,
    degree: (g.adj.get(n.id) || []).length + (g.rev.get(n.id) || []).length
  })).sort((a, b) => b.degree - a.degree).slice(0, Math.min(50, Math.max(1, Number(top) || 10)));
  const lines = [`Top ${rows.length}/${g.nodes.length} node trung tâm (bậc = số cạnh):`];
  rows.forEach((r, i) => lines.push(`${i + 1}. ${r.label} — bậc ${r.degree} [${r.file}:${r.loc} · cụm ${r.community ?? '?'}]`));
  return { ok: true, out: lines.join('\n'), nodes: rows.map(r => r.label) };
}

function stats({ dir } = {}) {
  const g = loadGraph(dir);
  if (!g) return { ok: false, out: 'Chưa có đồ thị cho tab này.' };
  const conf = {};
  for (const l of g.links) conf[l.confidence || '?'] = (conf[l.confidence || '?'] || 0) + 1;
  return {
    ok: true,
    out: `Đồ thị: ${g.nodes.length} node · ${g.links.length} cạnh · ${g.communities} cụm\n`
      + Object.entries(conf).map(([k, v]) => `  ${k}: ${v}`).join('\n')
  };
}

module.exports = {
  // python
  detectPython, resetPython,
  // đường dẫn / build
  dirFor, graphPath, hasGraph, build, ensureFresh, loadGraph, readForUi,
  // truy vấn JS thuần
  query, pathOf, explain, affected, godNodes, stats, findNodes,
  // export cho test
  _internal: { terms, scoreNodes, bfsDepth, cut, tok }
};
