// Origine riêng cho mỗi lần xem. Chỉ phục vụ tệp đầu ra, không mở cổng mạng.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {BrowserWindow,session}=require('electron');
const types={html:'text/html; charset=utf-8',js:'text/javascript',mjs:'text/javascript',css:'text/css',svg:'image/svg+xml',ico:'image/x-icon',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',woff2:'font/woff2',woff:'font/woff',json:'application/json',txt:'text/plain',avif:'image/avif'};
async function open({folder,signal,note,parent,show=false,files,entry='index.html'}){
  const root=fs.realpathSync(folder);
  if(path.relative(root,folder))throw Error('Không mở tệp qua liên kết.');
  const ses=session.fromPartition('dominus-web-'+randomUUID());
  const origin='https://preview.invalid';
  ses.setPermissionRequestHandler((_,__,cb)=>cb(false));
  ses.setPermissionCheckHandler(()=>false);
  ses.on('will-download',e=>e.preventDefault());
  ses.webRequest.onBeforeRequest((r,cb)=>cb({cancel:!r.url.startsWith(origin+'/')&&!r.url.startsWith('data:image/')&&!r.url.startsWith('blob:'+origin+'/')}));
  ses.protocol.handle('https',async req=>{
    try{
      const url=new URL(req.url);
      if(url.origin!==origin||req.method!=='GET')return new Response(null,{status:403});
      let name=decodeURIComponent(url.pathname.slice(1))||entry;
      if(name.endsWith('/'))name+='index.html';
      if(!path.extname(name))name+='.html';
      const type=types[path.extname(name).slice(1).toLowerCase()];
      if(!type||name.includes(':')||name.includes('\\')||name.split('/').some(s=>!s||s.startsWith('.'))|| (files&&!files.has(name)))throw Error();
      const file=path.join(root,name);
      const st=await fs.promises.lstat(file);
      if(!st.isFile()||st.nlink!==1||st.size>24*1024*1024||path.relative(file,await fs.promises.realpath(file)))throw Error();
      return new Response(await fs.promises.readFile(file),{headers:{'Content-Type':type,'Cache-Control':'no-store'}});
    }catch{return new Response(null,{status:404})}
  });
  const win=new BrowserWindow({show:false,parent,width:1280,height:820,useContentSize:true,autoHideMenuBar:true,
    webPreferences:{session:ses,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,disableDialogs:true}});
  const web=win.webContents;
  web.setWindowOpenHandler(()=>({action:'deny'}));
  web.on('will-attach-webview',e=>e.preventDefault());
  web.on('will-navigate',(e,url)=>{if(!url.startsWith(origin+'/'))e.preventDefault()});
  const errors=new Set();
  web.on('console-message',(_,details)=>{if(details.level==='error' && /Uncaught|Minified React error/.test(details.message))errors.add(details.message.slice(0,200))});
  const close=()=>{if(!win.isDestroyed())win.destroy()};
  win.once('closed',()=>{ses.protocol.unhandle('https');ses.webRequest.onBeforeRequest(null)});
  signal?.addEventListener('abort',close,{once:true});
  let timer,keep=false;
  try{
    signal?.throwIfAborted();
    const inspect=async()=>{
      await win.loadURL(origin+'/'+entry.split('/').map(encodeURIComponent).join('/'));
      if(show){win.show();keep=true;return {ok:true}}
      const screens=[];
      for(const [width,height] of [[1280,820],[390,844]]){
        note('Đang kiểm tra giao diện · '+width+' × '+height);
        win.setContentSize(width,height);
        await new Promise(r=>setTimeout(r,600));
        const state=await web.executeJavaScript(`({
          empty: !document.body.innerText.trim() && !document.querySelector("img,canvas,svg,video"),
          width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth,
          missing:[...document.images].filter(img=>img.complete && !img.naturalWidth && img.src.startsWith(location.origin+'/'))
            .slice(0,3).map(img=>new URL(img.src).pathname.slice(0,150))
        })`);
        if(state.missing.length)throw Error('Ảnh nội bộ không tải được: '+state.missing.join(', ')+'. Thay bằng CSS hoặc SVG nội tuyến nếu chưa có tệp ảnh.');
        if(state.empty)throw Error('Trang trống ở '+width+'px');
        if(state.overflow>3)throw Error('Trang tràn ngang '+state.overflow+'px ở '+width+'px');
        if(errors.size)throw Error([...errors][0]);
        screens.push(state.width);
      }
      return screens;
    };
    return await Promise.race([inspect(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Hết thời gian tải trang.')),18000)})]);
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',close);
    if(!keep)close();
  }
}
module.exports={open};
