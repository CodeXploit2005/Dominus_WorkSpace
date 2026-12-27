// agent/skills-seed.js — chép các skill mặc định vào `<home>/skills` ở lần chạy đầu.
//
// Nguồn: `resources/skills` của bản đóng gói. Chạy từ source (không có resources/skills)
// thì rơi về `path.join(__dirname, '..', 'skills')` của repo.
//
// KHÔNG BAO GIỜ ghi đè: file đã có thì giữ nguyên (người dùng có thể đã sửa), nên chạy
// lại nhiều lần không nhân bản và không làm mất chỉnh sửa. Mọi lỗi đều bị nuốt để app
// vẫn khởi động được khi home chỉ đọc hoặc hết quyền.
const fs = require('node:fs');
const path = require('node:path');
const { agentHome } = require('./home');

const DEFAULT_SKILLS = ['ui-ux-promax', 'ponytail'];

// Thư mục chứa skill mặc định đi kèm app.
function defaultSkillsDir(resourcesPath) {
  if (resourcesPath) {
    const inRes = path.join(String(resourcesPath), 'skills');
    try { if (fs.existsSync(inRes)) return inRes; } catch {}
  }
  return path.join(__dirname, '..', 'skills');
}

// Trả { home, src, seeded, kept, failed } để chỗ gọi log được; không throw.
function seedDefaultSkills(opts = {}) {
  const out = { home: '', src: '', seeded: [], kept: [], failed: [] };
  try {
    out.home = opts.home || agentHome();
    out.src = defaultSkillsDir(opts.resourcesPath);
    const destRoot = path.join(out.home, 'skills');
    for (const name of DEFAULT_SKILLS) {
      const from = path.join(out.src, name, 'SKILL.md');
      const to = path.join(destRoot, name, 'SKILL.md');
      try {
        // Đã có ⇒ giữ bản hiện tại (có thể người dùng đã sửa).
        if (fs.existsSync(to)) { out.kept.push(name); continue; }
        const text = fs.readFileSync(from, 'utf8');
        fs.mkdirSync(path.dirname(to), { recursive: true });
        // 'wx' = chỉ tạo mới; đua với tiến trình khác thì EEXIST chứ không ghi đè.
        fs.writeFileSync(to, text, { flag: 'wx' });
        out.seeded.push(name);
      } catch (err) {
        if (err && err.code === 'EEXIST') out.kept.push(name); else out.failed.push(name);
      }
    }
  } catch {
    // home/nguồn không dùng được: bỏ qua, app vẫn chạy.
  }
  return out;
}

module.exports = { seedDefaultSkills, defaultSkillsDir, DEFAULT_SKILLS };
