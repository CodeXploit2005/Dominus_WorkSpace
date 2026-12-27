// agent/tools/index.js — sổ đăng ký tool + schema JSON gửi cho model.
//
// Tên và tham số theo ĐÚNG quy ước của pi (read/write/edit/bash/glob/grep/ls/todo) để
// prompt hệ thống, mẫu prompt Multi-agent và tài liệu cũ dùng lại được.
//
// Mỗi tool: { name, description, parameters (JSON Schema), run(input, ctx) → string }.
// `run` LUÔN trả chuỗi (kể cả lỗi) — model đọc được kết quả và tự sửa, không làm sập lượt.
const fsTools = require('./fs');
const shellTool = require('./shell');
const todoTool = require('./todo');
const webTools = require('./web');
const graphTools = require('./graph');

// Tool đồ thị tri thức: đọc graph.json (JS thuần, ~5ms) + một tool dựng lại (cần Python).
const GRAPH_TOOLS = ['graph_query', 'graph_path', 'graph_explain', 'graph_affected', 'graph_god_nodes', 'graph_rebuild'];

const DEFAULT_ALLOW = [
  'read', 'write', 'edit', 'bash', 'glob', 'grep', 'ls', 'todo', 'fetch',
  ...GRAPH_TOOLS
];

const DEFS = {
  read: {
    description: 'Đọc nội dung một file trong thư mục làm việc. Trả về nội dung kèm số dòng.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Đường dẫn file (tương đối so với thư mục làm việc)' },
        offset: { type: 'number', description: 'Dòng bắt đầu (1-based), mặc định 1' },
        limit: { type: 'number', description: 'Số dòng tối đa, mặc định 2000' }
      },
      required: ['path']
    },
    run: fsTools.tools.read
  },
  write: {
    description: 'Ghi (tạo mới hoặc ghi đè toàn bộ) một file. Dùng edit nếu chỉ sửa vài chỗ.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Đường dẫn file' },
        content: { type: 'string', description: 'Toàn bộ nội dung file' }
      },
      required: ['path', 'content']
    },
    run: fsTools.tools.write
  },
  edit: {
    description: 'Sửa file theo từng cặp oldText → newText. oldText phải khớp chính xác và duy nhất.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Đường dẫn file' },
        edits: {
          type: 'array',
          description: 'Danh sách thay thế',
          items: {
            type: 'object',
            properties: {
              oldText: { type: 'string', description: 'Đoạn gốc (khớp chính xác, đủ ngữ cảnh để duy nhất)' },
              newText: { type: 'string', description: 'Đoạn thay thế' }
            },
            required: ['oldText', 'newText']
          }
        }
      },
      required: ['path', 'edits']
    },
    run: fsTools.tools.edit
  },
  bash: {
    description: 'Chạy một lệnh shell trong thư mục làm việc (Windows: PowerShell). Trả về đầu ra + exit code.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Lệnh cần chạy' },
        timeout: { type: 'number', description: 'Thời gian tối đa (ms), mặc định 120000' }
      },
      required: ['command']
    },
    run: shellTool.tools.bash
  },
  glob: {
    description: 'Tìm file theo mẫu glob (hỗ trợ **, *, ?, {a,b}).',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Mẫu tìm, ví dụ **/*.js' },
        path: { type: 'string', description: 'Thư mục bắt đầu, mặc định thư mục làm việc' }
      },
      required: ['pattern']
    },
    run: fsTools.tools.glob
  },
  grep: {
    description: 'Tìm chuỗi/regex trong file. Trả về dòng khớp kèm số dòng.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Chuỗi hoặc regex cần tìm' },
        path: { type: 'string', description: 'File hoặc thư mục cần tìm' },
        glob: { type: 'string', description: 'Chỉ tìm trong file khớp mẫu này' },
        ignoreCase: { type: 'boolean', description: 'Không phân biệt hoa thường' },
        literal: { type: 'boolean', description: 'Coi pattern là chuỗi thường (không phải regex)' },
        context: { type: 'number', description: 'Số dòng ngữ cảnh hai bên' },
        limit: { type: 'number', description: 'Số kết quả tối đa' }
      },
      required: ['pattern']
    },
    run: fsTools.tools.grep
  },
  ls: {
    description: 'Liệt kê nội dung một thư mục.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Thư mục, mặc định thư mục làm việc' } }
    },
    run: fsTools.tools.ls
  },
  fetch: {
    description: 'Tải nội dung một URL (http/https, chỉ đọc). HTML được chuyển thành text. Dùng để đọc tài liệu, JSON, changelog trên mạng.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Địa chỉ http/https' },
        maxChars: { type: 'number', description: 'Số ký tự tối đa trả về (mặc định 60000)' },
        raw: { type: 'boolean', description: 'true = trả nguyên body (không đổi HTML sang text)' }
      },
      required: ['url']
    },
    run: webTools.tools.fetch
  },
  todo: {
    description: 'Danh sách việc tự theo dõi: list / add / toggle / clear.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'toggle', 'clear'] },
        text: { type: 'string', description: 'Nội dung việc (khi action=add)' },
        id: { type: 'number', description: 'Số thứ tự mục (khi action=toggle)' }
      },
      required: ['action']
    },
    run: todoTool.tools.todo
  },

  // ---------------------------------------------------------------- đồ thị tri thức
  // Dùng TRƯỚC khi đọc nhiều file: đồ thị cho biết khái niệm ở file/dòng nào và
  // liên quan gì, rẻ hơn nhiều so với grep/đọc cả cây thư mục.
  graph_query: {
    description: 'Hỏi đồ thị tri thức của project (BFS/DFS trên graph.json). DÙNG ĐẦU TIÊN khi cần hiểu code lạ, tìm nơi xử lý một khái niệm, hoặc xem quan hệ giữa các module. Trả về danh sách node kèm file:dòng và các cạnh liên quan.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Từ khoá/tên khái niệm, hàm, class, file (không cần cả câu hỏi dài)' },
        depth: { type: 'number', description: 'Độ sâu duyệt 1-6 (mặc định 2)' },
        budget: { type: 'number', description: 'Trần token đầu ra (mặc định 1200, tối đa 4000)' },
        dfs: { type: 'boolean', description: 'true = DFS (lần theo một nhánh) thay vì BFS' },
        seed: { type: 'array', description: 'Bắt đầu từ node cụ thể (label) thay vì từ khoá', items: { type: 'string' } }
      },
      required: ['question']
    },
    run: graphTools.tools.graph_query
  },
  graph_path: {
    description: 'Đường đi ngắn nhất giữa 2 node trong đồ thị (A liên quan B qua những bước nào, kèm loại quan hệ).',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Node bắt đầu (label/id)' },
        to: { type: 'string', description: 'Node kết thúc (label/id)' }
      },
      required: ['from', 'to']
    },
    run: graphTools.tools.graph_path
  },
  graph_explain: {
    description: 'Giải thích một node (hàm/class/file) và các kết nối vào/ra của nó. Lưu ý: đồ thị chỉ có khai báo, không có biến gán kiểu FP.renderChat.',
    parameters: {
      type: 'object',
      properties: { node: { type: 'string', description: 'Label hoặc id của node' } },
      required: ['node']
    },
    run: graphTools.tools.graph_explain
  },
  graph_affected: {
    description: 'Liệt kê những gì BỊ ẢNH HƯỞNG nếu sửa node X (duyệt NGƯỢC). BẮT BUỘC gọi trước khi refactor hoặc đổi chữ ký hàm.',
    parameters: {
      type: 'object',
      properties: {
        node: { type: 'string', description: 'Node sắp sửa' },
        depth: { type: 'number', description: 'Độ sâu duyệt ngược 1-5 (mặc định 2)' }
      },
      required: ['node']
    },
    run: graphTools.tools.graph_affected
  },
  graph_god_nodes: {
    description: 'Các node trung tâm nhất của project (kiến trúc, điểm vào). Dùng khi mới vào project lạ hoặc cần biết nên đọc file nào trước.',
    parameters: {
      type: 'object',
      properties: { top: { type: 'number', description: 'Số node (mặc định 10, tối đa 50)' } }
    },
    run: graphTools.tools.graph_god_nodes
  },
  graph_rebuild: {
    description: 'Dựng/cập nhật đồ thị tri thức của project (chạy graphify, chỉ cần gọi khi đồ thị chưa có hoặc vừa sửa/xoá nhiều file).',
    parameters: {
      type: 'object',
      properties: { force: { type: 'boolean', description: 'true = quét lại toàn bộ (sau khi xoá/đổi tên nhiều file)' } }
    },
    run: graphTools.tools.graph_rebuild
  }
};

// Danh sách tool theo vai — dùng cho Multi-agent (Worker không cần đổi cấu hình…).
const ROLE_TOOLS = {
  // Leader chỉ đọc + đồ thị (không ghi file) — thêm đường tra cứu để chia việc chính xác.
  leader: ['read', 'glob', 'grep', 'ls', 'todo', 'graph_query', 'graph_path', 'graph_explain', 'graph_affected', 'graph_god_nodes'],
  worker: DEFAULT_ALLOW.slice(),
  tester: ['read', 'bash', 'glob', 'grep', 'ls', 'graph_query', 'graph_explain', 'graph_affected'],
  full: DEFAULT_ALLOW.slice()
};

// Bộ tool đã lọc theo `allow`, kèm hàm chạy có validate tham số.
function createRegistry({ allow } = {}) {
  // Danh sách rỗng là chế độ Hỏi đáp, không cấp công cụ mặc định.
  const names = (Array.isArray(allow) ? allow : DEFAULT_ALLOW).filter(n => DEFS[n]);
  const map = new Map();
  for (const n of names) map.set(n, DEFS[n]);

  return {
    names: () => [...map.keys()],
    has: n => map.has(n),
    // Schema gửi cho model (đúng dạng OpenAI tools).
    schemas() {
      return [...map.entries()].map(([name, d]) => ({
        type: 'function',
        function: {
          name,
          description: d.description,
          parameters: d.parameters || { type: 'object', properties: {} }
        }
      }));
    },
    // Chạy một tool. Không bao giờ ném: mọi lỗi thành chuỗi cho model đọc.
    async run(name, input, ctx = {}) {
      const def = map.get(name);
      if (!def) return `tool "${name}" không tồn tại (có: ${[...map.keys()].join(', ')})`;
      const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
      try {
        const out = await def.run(args, ctx);
        return typeof out === 'string' ? out : JSON.stringify(out);
      } catch (err) {
        return `tool "${name}" lỗi: ${String((err && err.message) || err)}`;
      }
    }
  };
}

module.exports = { DEFS, DEFAULT_ALLOW, ROLE_TOOLS, GRAPH_TOOLS, createRegistry };
