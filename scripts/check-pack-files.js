// Chặn lỗi "thiếu file trong bản đóng gói".
//
// package.json > build.files là DANH SÁCH CỐ ĐỊNH. Thêm một module mới ở tiến trình
// chính mà quên khai báo thì bản cài đặt sẽ chết lúc khởi động: Electron bật hộp thoại
// "A JavaScript error occurred in the main process" (modal) và không mở cửa sổ.
// Script này quét mọi require('./x') trong các file được đóng gói và báo thiếu.
//
// Bản cũ chỉ nhận mục phẳng (`ui-core.js`) nên BỎ QUA toàn bộ `agent/**` — đúng những
// file mới thêm mà dễ quên nhất. Nay nhận cả đường dẫn con và tự đổi `require('./x')`
// thành `x/index.js` khi đó là thư mục.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const files = (pkg.build && pkg.build.files) || [];

// Chuẩn hoá về dạng "a/b.js" (posix) để so sánh với require tương đối.
const norm = p => p.replace(/\\/g, '/').replace(/^\.\//, '');
// Chỉ những mục là file .js (bỏ "!node_modules/.bin/**").
const shipped = new Set(files.filter(f => /^[\w./-]+\.js$/.test(f)).map(norm));
const problem = [];

// Tìm file thật cho một require tương đối: `x`, `x.js`, `x/index.js`.
function resolveShipped(fromFile, target) {
  const fromDir = path.posix.dirname(norm(fromFile));
  const base = path.posix.normalize(path.posix.join(fromDir, target));
  const candidates = /\.js$/.test(base)
    ? [base]
    : [`${base}.js`, `${base}/index.js`];
  return candidates.find(c => shipped.has(c)) || null;
}

for (const file of shipped) {
  const abs = path.join(root, file);
  if (!fs.existsSync(abs)) { problem.push(`${file}: được khai trong build.files nhưng không có trên đĩa`); continue; }
  const src = fs.readFileSync(abs, 'utf8');
  for (const m of src.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
    if (!resolveShipped(file, m[1])) {
      const fromDir = path.posix.dirname(norm(file));
      const base = path.posix.normalize(path.posix.join(fromDir, m[1]));
      problem.push(`${file} cần './${m[1]}' nhưng build.files thiếu "${/\.js$/.test(base) ? base : base + '.js'}"`);
    }
  }
}

// Skill đi kèm app: mỗi `skills/<ten>/SKILL.md` phải có trên đĩa VÀ được khai trong
// build.files (hoặc extraResources). Thiếu khai thì bản cài mất skill mà app vẫn chạy
// (agent/skills-seed.js chỉ bỏ qua) nên không ai thấy lỗi. Khai rồi mà file không có cũng
// là lỗi: lúc chạy seed sẽ không chép được gì.
const extraRes = ((pkg.build && pkg.build.extraResources) || []).map(e => norm(String((e && e.from) || '')));
const declared = [...files.map(norm), ...extraRes].filter(Boolean);
// 'skills' / 'skills/**' phủ cả thư mục; 'skills/x/SKILL.md' phủ đúng một file.
function covers(dec, rel) {
  const d = dec.replace(/\/+$/, '');
  if (!d) return false;
  if (d === rel) return true;
  if (d.endsWith('/**')) return rel.startsWith(d.slice(0, -3) + '/');
  return rel.startsWith(d + '/');
}
const skillFiles = [];
const missingSkill = new Set();
try {
  for (const d of fs.readdirSync(path.join(root, 'skills'), { withFileTypes: true }).filter(e => e.isDirectory())) {
    const rel = `skills/${d.name}/SKILL.md`;
    if (!fs.existsSync(path.join(root, rel))) { problem.push(`${rel}: không có trên đĩa`); missingSkill.add(rel); continue; }
    if (!declared.some(dec => covers(dec, rel))) problem.push(`${rel}: chưa khai trong build.files/extraResources`);
    else skillFiles.push(rel);
  }
} catch {}
for (const dec of declared) {
  if (!dec.startsWith('skills/') || dec.endsWith('/**') || missingSkill.has(dec)) continue;
  if (!fs.existsSync(path.join(root, dec))) problem.push(`${dec}: được khai nhưng không có trên đĩa`);
}

if (problem.length) {
  console.error('Đóng gói sẽ thiếu file — thêm vào build.files trong package.json:');
  for (const p of [...new Set(problem)]) console.error('  · ' + p);
  process.exit(1);
}
console.log(`build.files đủ: ${shipped.size + skillFiles.length} file, mọi require('./x') đều có mặt`
  + `${skillFiles.length ? `, ${skillFiles.length} SKILL.md đi kèm` : ''}.`);
