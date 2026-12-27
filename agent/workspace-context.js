// Lập bản đồ nhỏ theo từng yêu cầu. Không lưu trích đoạn vào lịch sử chat.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Script } = require('node:vm');

const skip = /^(?:node_modules|vendor|dist|build|coverage|out|target|venv|__pycache__|cache|logs?|tmp|backups?|secrets?|credentials?|private|keys?)$/i;
const sensitive = /(?:^|[._-])(?:env|auth|passwords?|tokens?|secrets?|credentials?|private|api[-_]?keys?|cookies?|service[-_]?account|keystore|id_rsa|lock|min|bundle)(?:[._-]|$)/i;
const source = /\.(?:[cm]?[jt]sx?|html?|css|scss|vue|svelte|py|go|rs|rb|php|java|kt|cs|cpp|h|c|swift|dart|lua|sql|astro)$/i;
const entry = /^(?:app|main|index|server|styles?|script|routes?)\./i;
const normalize = str => str.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/đ/g,'d');
const aliases = [
  ['dang nhap','login signin'],['dang ky','signup register'],['gio hang','cart'],
  ['thanh toan','checkout payment'],['tim kiem','search'],['san pham','product'],
  ['giao dien','app styles theme'],['nut','button'],['mau','color theme'],['trang chu','home index'],
  ['mat khau','password'],['cai dat','settings'],['don hang','order'],['thong bao','notification toast']
];
function relevant(request, task) {
  const q = normalize(request);
  if (/\b(?:dung|khong|ko|k) (?:tu |can |duoc )*(?:doc|quet|truy cap|mo file)|do not (?:read|scan)|without reading|\b(?:vi du|code mau|chat only|ra chat|trong chat)\b/.test(q)) return false;
  return !!task || /\b(?:du an|codebase|workspace|trong repo|ma nguon|project|thu muc|tim loi|debug|refactor|trien khai|nang cap|doc file|xem file|doc tep|xem tep)\b|\.(?:html?|css|[cm]?[jt]sx?|json|py|go|java|php|vue)\b/.test(q);
}

async function inspect(folder, request, signal, recent = []) {
  const root = await fs.realpath(folder);
  const home = os.homedir();
  const broad = [home,path.parse(root).root,os.tmpdir(),...['Documents','Desktop','Downloads'].map(n=>path.join(home,n))]
    .some(p=>p.toLowerCase()===root.toLowerCase());
  const q = normalize(request).slice(0,3000);
  const terms = new Set((q+' '+aliases.filter(([vn])=>q.includes(vn)).map(a=>a[1]).join(' '))
    .match(/[a-z0-9_]{3,}/g)?.filter(t=>!['cho','toi','giup','file','code','duoc','nay','trong','lam','the','cua','voi','sua','fix','hay','minh','nhung','ban','mot','them'].includes(t)) || []);
  const keywords=[...terms].slice(0,24);
  const files=[], dirs=[''];
  const until = Date.now()+600;
  let visited=0;
  for (const dir of dirs) {
    if (signal?.aborted || ++visited>80 || files.length>=450 || Date.now()>until) break;
    const entries = await fs.readdir(path.join(root,dir),{withFileTypes:true}).catch(()=>[]);
    for (const item of entries) {
      const n=item.name;
      if (n.startsWith('.') || item.isSymbolicLink() || sensitive.test(n) || skip.test(n)) continue;
      const name=dir ? dir+'/'+n : n;
      if (item.isDirectory()) {
        if (!broad && dirs.length<200 && name.split('/').length<=6) dirs.push(name);
        continue;
      }
      if (!item.isFile() || !(source.test(n) || /^(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|README\.md)$/i.test(n))) continue;
      const explicit=q.includes(normalize(n));
      if (broad && !explicit && !recent.includes(name) && !/^(?:index\.html?|styles?\.css|script\.js)$/i.test(n)) continue;
      const score=(explicit?100:0)+(recent.includes(name)?9:0)+(entry.test(n)?6:0)+(n==='package.json'?8:0)
        +keywords.filter(t=>normalize(name).includes(t)).length*12;
      files.push({name,score});
      if (files.length>=450) break;
    }
  }
  files.sort((a,b)=>b.score-a.score);
  const candidates=[];
  let budget=768*1024;
  for (const item of files.slice(0,48)) {
    if (signal?.aborted || budget<=0 || Date.now()>until) break;
    try {
      const file=path.join(root,item.name);
      const st=await fs.lstat(file);
      if (!st.isFile() || st.nlink!==1 || st.size>budget || st.size>196608 || await fs.realpath(file)!==file) continue;
      budget-=st.size;
      const text=await fs.readFile(file,'utf8');
      if (text.includes('\0') || /-----BEGIN [^\n]*PRIVATE KEY|\b(?:api[_-]?key|password|secret|token)\b["']?\s*[:=]\s*["'][^"']{6,}/i.test(text)) continue;
      const lines=text.split(/\r?\n/);
      let best=0,at=0;
      for (let i=0;i<Math.min(lines.length,1500);i++) {
        const line=normalize(lines[i].slice(0,400));
        let hits=0;
        for (const t of keywords) if (line.includes(t)) hits++;
        if (hits>best) {best=hits;at=i;}
      }
      const start=Math.max(0,at-8);
      const snippet=lines.slice(start,start+40).map((l,i)=>(start+i+1)+' '+l).join('\n').slice(0,2100);
      candidates.push({name:item.name,score:item.score+best*5,snippet});
    } catch { /* Tệp có thể vừa đổi hoặc bị khóa. */ }
  }
  const top=candidates.sort((a,b)=>b.score-a.score).filter(f=>f.score>0 || files.length<=4).slice(0,4);
  return {files:files.length,read:top.map(f=>f.name),data:JSON.stringify({
    paths:files.slice(0,60).map(f=>f.name), excerpts:top.map(({name,snippet})=>({name,snippet}))
  })};
}

// Chỉ phân tích cú pháp, không thực thi mã của dự án.
function validate(changes) {
  const issues=[],checked=[],assets=[];
  const disk=require('node:fs');
  for (const {name,after} of changes.entries.values()) {
    if (typeof after!=='string' || after.length>512000) continue;
    // Kiểm tra tham chiếu tĩnh mới, bỏ qua URL ngoài dự án và đường dẫn do framework sinh.
    if (/\.html?$/i.test(name) && !/<base\b/i.test(after)) {
      const markup=after.replace(/<!--[\s\S]*?-->/g,'');
      for (const [tag] of markup.matchAll(/<(?:script|link)\s[^>]{1,2048}>/gi)) {
        const value=/^<script\b/i.test(tag) ? tag.match(/\ssrc\s*=\s*["']([^"']+)["']/i)
          : /\srel\s*=\s*["']stylesheet["']/i.test(tag) && tag.match(/\shref\s*=\s*["']([^"']+)["']/i);
        if (!value) continue;
        const ref=value[1].split(/[?#]/)[0];
        if (/^<script\b/i.test(tag) && /\.tsx$/i.test(ref) && !/^(?:https?:)?\/\//i.test(ref)){
          issues.push(name+' — trình duyệt không chạy trực tiếp '+ref+'. Dùng bản build Next.js hoặc JavaScript đã biên dịch.');
          continue;
        }
        if (!/\.(?:css|m?js)$/i.test(ref) || /^[/\\]|[:{}$%]/.test(ref)) continue;
        const target=path.resolve(changes.folder,path.dirname(name),ref);
        const relative=path.relative(changes.folder,target);
        if (path.isAbsolute(relative) || relative.split(path.sep).some(s=>s.startsWith('.'))) continue;
        if (assets.length+issues.length>=40) break;
        try {
          if (path.relative(target,disk.realpathSync(target)) || !disk.statSync(target).isFile()) continue;
          assets.push(relative.split(path.sep).join('/'));
        } catch (e) {
          if (e.code==='ENOENT' && !changes.entries.get(name)?.before?.includes(value[1]))
            issues.push(name+' — thiếu tệp liên kết '+ref);
        }
      }
      continue;
    }
    try {
      if (/\.json$/i.test(name) && !/(?:tsconfig|jsconfig)\b/i.test(name)) JSON.parse(after.replace(/^\uFEFF/,''));
      else if (/\.(tsx|ts|jsx)$/i.test(name) && !/\.d\.ts$/i.test(name)) {
        const ts=require('typescript');
        const result=ts.transpileModule(after,{fileName:name,reportDiagnostics:true,
          compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2020}});
        const issue=result.diagnostics?.find(d=>d.category===ts.DiagnosticCategory.Error);
        if (issue) throw Error(ts.flattenDiagnosticMessageText(issue.messageText,' '));
      }
      else if (/\.(?:js|cjs)$/i.test(name) && !/\b(?:import|export|await)\b/.test(after)) new Script(after,{filename:name});
      else continue;
      checked.push(name);
    } catch (e) { issues.push(name+' — '+String(e.message).slice(0,150)); }
  }
  return {issues,checked,assets:[...new Set(assets)]};
}
module.exports={inspect,relevant,validate};
