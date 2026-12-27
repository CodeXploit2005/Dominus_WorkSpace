// Chỉ chạy chuỗi lệnh cố định cho dự án do Dominus vừa khởi tạo.
// Không thực thi script cài đặt của gói hoặc lệnh tùy ý trong phản hồi model.
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {confirmFiles}=require('./workspace-delivery');
const catalog={'lucide-react':'^0.469.0','framer-motion':'^12','motion':'^12',clsx:'^2.1.1',
  'tailwind-merge':'^3',zustand:'^5','react-icons':'^5','date-fns':'^4',zod:'^4',recharts:'^3'};
function dependencies(changes) {
  const deps={};
  for(const {name,after} of changes.entries.values()){
    if(!/\.[jt]sx?$/.test(name)||!after) continue;
    const imports=require('typescript').preProcessFile(after,true,true).importedFiles;
    for(const {fileName} of imports){
      const pkg=fileName.split('/')[0];
      if(Object.hasOwn(catalog,pkg)) deps[pkg]=catalog[pkg];
    }
  }
  return deps;
}
function toolchain(){
  const win=process.platform==='win32';
  const candidates=(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute);
  if(win)candidates.unshift(path.join(process.env.ProgramFiles||'C:\\Program Files','nodejs'));
  for(const dir of candidates){
    const node=path.join(dir,win?'node.exe':'node');
    const npm=path.join(dir,win?'node_modules/npm/bin/npm-cli.js':'npm');
    if(fs.existsSync(node)&&fs.existsSync(npm))return {node,npm:fs.realpathSync(npm)};
  }
  throw Error('Chưa tìm thấy Node.js và npm trong PATH. Cần Node.js 20.9 trở lên.');
}
function run(cwd,bin,args,signal,limit=180000){
  return new Promise((resolve,reject)=>{
    signal?.throwIfAborted();
    const env={NEXT_TELEMETRY_DISABLED:'1',CI:'1',NO_COLOR:'1'};
    for(const k of ['PATH','SystemRoot','ComSpec','TEMP','TMP','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','PATHEXT','LANG','WINDIR','ProgramFiles'])
      if(process.env[k])env[k]=process.env[k];
    const child=spawn(bin,args,{cwd,env,shell:false,windowsHide:true,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']});
    let log='',stop='';
    const add=data=>{log=(log+data).slice(-6000)};
    child.stdout.on('data',add);child.stderr.on('data',add);
    function cancel(){
      if(stop||!child.pid)return;
      stop=signal?.aborted?'Đã dừng.':'Quá thời gian chờ '+limit/1000+' giây.';
      if(process.platform==='win32')spawn(path.join(process.env.SystemRoot,'System32/taskkill.exe'),['/pid',String(child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'}).on('error',()=>child.kill());
      else try{process.kill(-child.pid,'SIGKILL')}catch{child.kill()}
    }
    const timer=setTimeout(cancel,limit);
    signal?.addEventListener('abort',cancel,{once:true});
    function finish(err){
      clearTimeout(timer);signal?.removeEventListener('abort',cancel);
      if(err) reject(err); else resolve(log);
    }
    child.once('error',finish);
    child.once('close',code=>finish(stop||code!==0?Error(stop||log.trim()||'Lệnh trả mã '+code):null));
  });
}
function clean(error,root){
  return String(error.message).replaceAll(root,'.').replace(/\x1b\[[0-9;]*m/g,'')
    .replace(/https?:\/\/\S+|(?:[A-Z]:[\\/]|\/home\/|\/Users\/)\S+/gi,'…')
    .replace(/(?:token|password|secret|api[_-]?key)\s*[:=]\s*\S+/gi,'[ẩn]').slice(-1500);
}
async function build({changes,frame,signal,note,inspect}){
  const root=changes.folder;
  let phase='Kiểm tra dự án';
  try{
    signal?.throwIfAborted();
    const conflict=confirmFiles(changes);
    if(conflict)throw Error(conflict);
    // Với dự án đã có từ trước, không chạy node_modules hay cấu hình lạ trên máy.
    // Dựng lại trong thư mục tạm từ khung đã đối chiếu và nguồn của lượt này.
    if(changes.existingPage){
      const tmp=await fs.promises.mkdtemp(path.join(require('node:os').tmpdir(),'dominus-check-'));
      try{
        const copy=new (require('./workspace-changes').WorkspaceChanges)(tmp);
        const put=(name,data)=>{
          const file=path.join(tmp,name);
          fs.mkdirSync(path.dirname(file),{recursive:true});
          const commit=copy.prepare(file,data);
          fs.writeFileSync(file,data,{flag:'wx'});commit();
        };
        for(const [name,data] of Object.entries(frame))put(name,data);
        for(const {name,after} of changes.entries.values()){
          if(!/^(?:app|components|lib|styles|public|data)\/(?:[\w-]+\/)*[\w.-]+$/.test(name) || name.includes('..'))throw Error('Không hỗ trợ tệp '+name);
          put(name,after);
        }
        const result=await build({changes:copy,frame:{...frame},signal,note,inspect});
        if(!result.ok)return result;
        signal?.throwIfAborted();
        const changed=confirmFiles(changes);
        if(changed)throw Error(changed);
        const target=await fs.promises.mkdtemp(path.join(root,'.dominus-preview-'));
        await fs.promises.cp(path.join(tmp,'out'),target,{recursive:true});
        changes.previewFolder=target;
        return {...result,isolated:true};
      }finally{
        await fs.promises.rm(tmp,{recursive:true,force:true,maxRetries:2}).catch(()=>{});
      }
    }
    const {node,npm}=toolchain();
    const extra=dependencies(changes);
    const manifest=JSON.parse(frame['package.json']);
    Object.assign(manifest.dependencies,extra);
    const data=JSON.stringify(manifest,null,2)+'\n';
    const file=path.join(root,'package.json');
    if(fs.readFileSync(file,'utf8')!==frame['package.json'])throw Error('package.json đã thay đổi bên ngoài.');
    if(data!==frame['package.json']){
      const commit=changes.prepare(file,data);
      fs.writeFileSync(file,data);commit();frame['package.json']=data;
    }
    const blocked=['.npmrc','.env','.env.local','.env.production','.env.production.local','next.config.js','next.config.ts','babel.config.js','.babelrc'];
    if(blocked.some(n=>fs.existsSync(path.join(root,n))))throw Error('Có cấu hình ngoài khung mới. Đã dừng tự động build.');
    if(changes.installedManifest!==data){
      phase='Cài thư viện';
      note('Đang cài thư viện bằng npm'+(Object.keys(extra).length?' · '+Object.keys(extra).join(', '):''));
      await run(root,node,[npm,'install','--ignore-scripts','--prefer-offline','--no-audit','--no-fund','--fetch-retries=1','--fetch-timeout=40000'],signal);
      changes.installedManifest=data;
    }
    phase='Build Next.js';
    note('Đang build Next.js và kiểm tra kiểu TypeScript…');
    await run(root,node,[path.join(root,'node_modules/next/dist/bin/next'),'build'],signal);
    if(!fs.statSync(path.join(root,'out/index.html')).size)throw Error('Không có trang đầu ra.');
    phase='Kiểm tra giao diện';
    const screens=inspect ? await inspect({folder:path.join(root,'out'),signal,note}) : [];
    return {ok:true,screens,extra:Object.keys(extra)};
  }catch(e){return {ok:false,phase,repairable:phase==='Build Next.js'||phase==='Kiểm tra giao diện',message:clean(e,root)}}
}
module.exports={build,dependencies};
