// Chỉ giữ bản đối chiếu trong bộ nhớ, không đưa nội dung tệp vào lịch sử API.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { diffLines } = require('diff');
const LIMIT = 2 * 1024 * 1024;

function checked(root, name) {
  const file = path.resolve(root, name);
  const rel = path.relative(root, file);
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep).includes('..') ||
      rel.includes(':') || fs.realpathSync(path.dirname(file)) !== path.dirname(file)) {
    throw Error('Đường dẫn nằm ngoài dự án hoặc qua liên kết.');
  }
  const st = fs.lstatSync(file, {throwIfNoEntry:false});
  if (st && (!st.isFile() || st.nlink !== 1)) throw Error('Không hỗ trợ liên kết hoặc tệp đặc biệt.');
  return file;
}

function snapshot(file) {
  const st = fs.statSync(file, {throwIfNoEntry:false});
  if (!st) return null;
  if (st.size > LIMIT) throw Error('Tệp quá lớn.');
  const raw = fs.readFileSync(file);
  if (raw.includes(0) || !require('node:buffer').isUtf8(raw)) throw Error('Tệp không phải văn bản UTF-8.');
  return raw.toString('utf8');
}

function compare(a,b) {
  return diffLines(a || '', b || '', {timeout:80, maxEditLength:2500});
}

class WorkspaceChanges {
  constructor(folder) {
    this.folder = path.resolve(folder);
    this.id = randomUUID();
    this.entries = new Map();
    this.bytes = 0;
  }

  // Gọi trước khi ghi, chỉ chốt sau khi ghi thành công.
  prepare(file, text) {
    const name = path.relative(this.folder, file).split(path.sep).join('/');
    const prev = this.entries.get(name);
    let before, limited = false;
    try {
      const current = snapshot(checked(this.folder, name));
      if (prev && (prev.limited || prev.after !== current)) throw Error('Có thay đổi bên ngoài.');
      before = prev ? prev.before : current;
      const size = Buffer.byteLength(before || '') + Buffer.byteLength(text);
      if (this.bytes + size > 12 * LIMIT) throw Error('Vượt giới hạn bộ nhớ.');
    } catch { limited = true; }
    return () => {
      this.bytes -= prev?.size || 0;
      if (!limited && before === text) { this.entries.delete(name); return; }
      const size = limited ? 0 : Buffer.byteLength(before || '') + Buffer.byteLength(text);
      this.bytes += size;
      this.entries.set(name, limited ? {name,limited,size} : {name,before,after:text,size});
    };
  }

  finish(tab) {
    if (!this.entries.size) return null;
    const files = [];
    for (const entry of this.entries.values()) {
      const {name,before,after,limited} = entry;
      const parts = limited ? null : compare(before,after);
      const row = {name,created:!limited && before === null, limited, exact:!!parts, plus:0, minus:0};
      for (const part of parts || []) {
        if (part.added) row.plus += part.count;
        if (part.removed) row.minus += part.count;
      }
      files.push(row);
    }
    let home = files.find(f=>/(^|\/)index\.html?$/i.test(f.name))?.name || files.find(f=>/\.html?$/i.test(f.name))?.name;
    const asset = files.find(f=>/\.(css|m?js|svg)$/i.test(f.name));
    if (!home && asset && !this.nextProject) {
      let dir = path.dirname(asset.name);
      for (;;) {
        const candidate = path.join(dir,'index.html');
        try {
          if (fs.existsSync(checked(this.folder,candidate))) { home=candidate; break; }
        } catch { break; }
        if (dir === '.' || path.dirname(dir) === dir) break;
        dir = path.dirname(dir);
      }
    }
    this.summary = {role:'changes', id:this.id, files, home, canUndo:files.every(f=>!f.limited),
      inspected:this.inspected || [], validation:this.validation, build:this.build};
    const history = tab.changes ||= new Map();
    history.set(this.id,this);
    while (history.size > 10 || [...history.values()].reduce((sum,c)=>sum+c.bytes,0) > 16*LIMIT) {
      const oldest = history.values().next().value;
      oldest.summary.expired = true;
      history.delete(oldest.id);
    }
    return this.summary;
  }

  detail(name) {
    const entry = this.entries.get(name);
    if (!entry || entry.limited) throw Error('Không có bản đối chiếu cho tệp này.');
    const parts = compare(entry.before,entry.after);
    return {ok:true,parts,source:entry.after,before:parts ? undefined : entry.before};
  }

  undo() {
    if (!this.summary.canUndo || this.summary.undone) throw Error('Không thể hoàn tác lượt này.');
    const validate = e => {
      const file = checked(this.folder,e.name);
      if (snapshot(file) !== e.after) throw Error(e.name + ' đã thay đổi sau lượt này. Đã chặn hoàn tác.');
      return file;
    };
    for (const e of this.entries.values()) validate(e);
    const done = [];
    try {
      for (const e of this.entries.values()) {
        const file = validate(e);
        if (e.before === null) fs.unlinkSync(file);
        else fs.writeFileSync(file,e.before);
        done.push(e);
      }
    } catch (err) {
      for (const e of done.reverse()) {
        const file = checked(this.folder,e.name);
        if (snapshot(file) === e.before) fs.writeFileSync(file,e.after);
      }
      throw err;
    }
    this.summary.undone = true;
  }

  // Cho phép tải tài nguyên tĩnh cục bộ của trang, không cấp quyền đọc cả dự án.
  preview(name) {
    if (!name || (!this.entries.has(name) && name !== this.summary?.home) || this.summary?.undone)
      throw Error('Trang không còn trong lượt này.');
    const projectFiles = new Set([name]);
    let budget = 4 * LIMIT;
    for (const entry of projectFiles) {
      if (projectFiles.size >= 400 || budget <= 0) break;
      if (!/\.(html?|css|m?js)$/i.test(entry)) continue;
      try {
        const file = checked(this.folder,entry);
        const text = snapshot(file);
        if (!text) continue;
        budget -= Buffer.byteLength(text);
        const refs = /(?:\b(?:src|href)\s*=\s*|url\(\s*|@import\s+|\b(?:import|from)\s+)["']?([^"'<>\r\n)]+?\.(?:css|m?js|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|html?))(?=[?#"'\s)>])/gi;
        for (const hit of text.matchAll(refs)) {
          if (projectFiles.size >= 400) break;
          try {
            const ref = decodeURIComponent(hit[1]);
            if (/^[/\\]|:/.test(ref)) continue;
            const relative = path.relative(this.folder,path.resolve(path.dirname(file),ref));
            if (relative.split(path.sep).some(p=>p.startsWith('.') || p==='node_modules')) continue;
            if (fs.existsSync(checked(this.folder,relative))) projectFiles.add(relative.split(path.sep).join('/'));
          } catch { /* Bỏ qua đường dẫn không hợp lệ. */ }
        }
      } catch { /* Tệp có thể đã bị di chuyển. */ }
    }
    return {folder:this.folder,projectFiles};
  }
}
module.exports = {WorkspaceChanges};
