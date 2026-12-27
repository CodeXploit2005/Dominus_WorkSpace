// agent/tools/graph.js — 6 tool cho model làm việc với ĐỒ THỊ TRI THỨC của project.
//
// Toàn bộ phần đọc/duyệt là JavaScript thuần (agent/graph.js) nên KHÔNG cần Python,
// chạy ~5ms/câu. Chỉ `graph_rebuild` mới gọi graphify (Python) để trích AST.
//
// Mọi tool trả CHUỖI (không ném), đúng quy ước của agent/tools/index.js.
// `ctx.graph.dir` do AgentTab truyền xuống; thiếu ⇒ trả câu hướng dẫn thay vì lỗi.
const g = require('../graph');

function noGraph(ctx) {
  if (!ctx || !ctx.graph || !ctx.graph.dir) {
    return 'Tab này chưa bật đồ thị (không có ctx.graph). Báo người dùng mở panel Đồ thị.';
  }
  if (!g.hasGraph(ctx.graph.dir)) {
    // Câu này là MỆNH LỆNH cho model: chưa có đồ thị thì tự gọi graph_rebuild luôn,
    // không hỏi lại người dùng (trước đây chỉ là gợi ý nên model hay dừng lại hỏi).
    return 'Chưa có đồ thị cho tab này. Gọi graph_rebuild NGAY (đừng hỏi lại người dùng), rồi gọi lại chính tool vừa rồi.';
  }
  return null;
}

// Báo UI sáng các node vừa đọc (tuỳ chọn; không có ctx.emit thì bỏ qua).
function show(nodes, ctx) {
  try {
    if (ctx && typeof ctx.emit === 'function' && Array.isArray(nodes) && nodes.length) {
      ctx.emit({ type: 'graph-highlight', nodes: nodes.slice(0, 40) });
    }
  } catch { /* không bao giờ để lỗi UI làm hỏng lượt */ }
}

const s = v => String(v == null ? '' : v);

const tools = {
  // Hỏi đồ thị: duyệt BFS/DFS từ các node khớp từ khoá.
  async graph_query(input, ctx) {
    const bad = noGraph(ctx); if (bad) return bad;
    const r = g.query({
      dir: ctx.graph.dir,
      question: s(input.question).slice(0, 400),
      depth: Number(input.depth) || 2,
      budget: Number(input.budget) || 1200,
      dfs: !!input.dfs,
      seedLabels: Array.isArray(input.seed) ? input.seed.slice(0, 4).map(String) : []
    });
    show(r.nodes, ctx);
    return r.out || '(không có kết quả)';
  },

  // Đường đi giữa 2 khái niệm.
  async graph_path(input, ctx) {
    const bad = noGraph(ctx); if (bad) return bad;
    const r = g.pathOf({ dir: ctx.graph.dir, from: s(input.from), to: s(input.to) });
    show(r.nodes, ctx);
    return r.out || '(không có kết quả)';
  },

  // Giải thích 1 node + kết nối.
  async graph_explain(input, ctx) {
    const bad = noGraph(ctx); if (bad) return bad;
    const r = g.explain({ dir: ctx.graph.dir, node: s(input.node) });
    show(r.nodes, ctx);
    return r.out || '(không có kết quả)';
  },

  // Ảnh hưởng ngược: sửa X thì cái gì có thể vỡ.
  async graph_affected(input, ctx) {
    const bad = noGraph(ctx); if (bad) return bad;
    const r = g.affected({ dir: ctx.graph.dir, node: s(input.node), depth: Number(input.depth) || 2 });
    show(r.nodes, ctx);
    return r.out || '(không có kết quả)';
  },

  // Các node trung tâm (điểm vào của kiến trúc).
  async graph_god_nodes(input, ctx) {
    const bad = noGraph(ctx); if (bad) return bad;
    const r = g.godNodes({ dir: ctx.graph.dir, top: Number(input.top) || 10 });
    show(r.nodes, ctx);
    return r.out || '(không có kết quả)';
  },

  // Dựng/cập nhật đồ thị — chỉ tool này cần Python.
  async graph_rebuild(input, ctx) {
    if (!ctx || !ctx.graph || !ctx.graph.dir) return 'Tab này chưa bật đồ thị (không có ctx.graph).';
    const r = await g.build({
      folder: ctx.graph.folder || ctx.root,
      dir: ctx.graph.dir,
      // mặc định KHÔNG force: dùng 'update' tăng dần cho nhanh; force khi refactor xoá code.
      force: !!input.force
    });
    if (!r.ok) {
      return `Không dựng được đồ thị (${r.code || 'error'}): ${r.error || (r.out || '').slice(-400)}`
        + (r.code === 'no-python' ? '\nCần Python 3.12 + graphifyy (xem panel Đồ thị).' : '');
    }
    if (r.skipped) return `Đồ thị vừa được dựng cách đây ít giây, bỏ qua lần này. Dùng force=true nếu vừa sửa code.`;
    return `Đã dựng đồ thị: ${r.nodes} node · ${r.edges} cạnh · ${r.communities} cụm (${r.ms} ms).`;
  }
};

module.exports = { tools };
