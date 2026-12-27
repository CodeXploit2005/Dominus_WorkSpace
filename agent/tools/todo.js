// agent/tools/todo.js — danh sách việc tự theo dõi của agent.
//
// Cùng hợp đồng với tool `todo` của pi: list / add / toggle / clear. Danh sách nằm
// trong bộ nhớ của lượt (ctx.todo), không ghi đĩa — mỗi lượt agent tự quản việc của nó.
const MAX_ITEMS = 50;

function ensure(ctx) {
  if (!Array.isArray(ctx.todo)) ctx.todo = [];
  return ctx.todo;
}

function render(list) {
  if (!list.length) return '(danh sách trống)';
  return list.map(t => `${t.done ? '[x]' : '[ ]'} ${t.id}. ${t.text}`).join('\n');
}

async function todo(input, ctx) {
  const list = ensure(ctx);
  const action = String(input.action || 'list').toLowerCase();

  if (action === 'list') return render(list);

  if (action === 'add') {
    const text = String(input.text == null ? '' : input.text).trim();
    if (!text) return 'thiếu "text" để thêm việc';
    if (list.length >= MAX_ITEMS) return `danh sách đã đủ ${MAX_ITEMS} mục — xoá bớt trước`;
    const id = list.reduce((m, t) => Math.max(m, t.id), 0) + 1;
    list.push({ id, text: text.slice(0, 300), done: false });
    return `đã thêm #${id}\n${render(list)}`;
  }

  if (action === 'toggle') {
    const id = Number(input.id);
    const item = list.find(t => t.id === id);
    if (!item) return `không có mục #${input.id}`;
    item.done = !item.done;
    return render(list);
  }

  if (action === 'clear') {
    list.length = 0;
    return '(đã xoá hết)';
  }

  return `action không hợp lệ: ${action} (chỉ list / add / toggle / clear)`;
}

module.exports = { name: 'todo', tools: { todo }, MAX_ITEMS };
