// Khung do Dominus cung cấp, không chạy lệnh hoặc nhận script cài đặt từ model.
const fs=require('node:fs');
const path=require('node:path');
// Nhận diện dự án cũ qua manifest và trang thật, không dựa vào index.html ở thư mục gốc.
function existing(root,task,request){
  if(!task || task.onlyFile || task.svgPath || !/\b(?:web|website|next[ .-]?js|landing|app)\b|giao diện|trang chủ/i.test(request) ||
     /\b(?:html|vite|vue|svelte|angular|python|php|svg)\b|\.html?\b/i.test(request))return null;
  try {
    const read=name=>{
      const file=path.join(root,name),s=fs.lstatSync(file);
      if(!s.isFile() || s.nlink!==1 || s.size>204800 || path.relative(file,fs.realpathSync(file)))throw Error();
      return fs.readFileSync(file,'utf8');
    };
    const raw=read('package.json'),manifest=JSON.parse(raw);
    if(!manifest.dependencies?.next && !manifest.devDependencies?.next)return null;
    const page=read('app/page.tsx');
    const tailwind=!!(manifest.devDependencies?.tailwindcss || manifest.dependencies?.tailwindcss);
    const frame=scaffold(tailwind);
    let managed=false;
    try{
      managed=Object.entries(frame).every(([n,data])=>read(n)===data) &&
        fs.readdirSync(path.join(root,'app')).every(n=>['layout.tsx','globals.css','page.tsx'].includes(n));
    }catch{}
    return {page,tailwind,frame:managed?frame:null};
  } catch {return null}
}
// Chỉ nối lại khung nguyên vẹn chưa có trang. Không nhận dự án lạ để chạy npm.
function pending(root,task) {
  if (!task?.nextProject) return null;
  const files=scaffold(task.tailwind);
  try {
    const allowed=new Set(['app',...Object.keys(files)]);
    if(fs.readdirSync(root).some(n=>!allowed.has(n)))return null;
    const app=path.join(root,'app');
    if(!fs.lstatSync(app).isDirectory() || fs.readdirSync(app).some(n=>!allowed.has('app/'+n)))return null;
    for(const [name,data] of Object.entries(files)){
      const file=path.join(root,name), st=fs.lstatSync(file);
      if(!st.isFile() || st.nlink!==1 || st.size!==Buffer.byteLength(data) || fs.readFileSync(file,'utf8')!==data)return null;
    }
    return files;
  } catch {return null}
}
const json=data=>JSON.stringify(data,null,2)+'\n';
function scaffold(tailwind=true) {
  const manifest={
    name:'dominus-web',private:true,version:'0.1.0',
    scripts:{dev:'next dev',build:'next build',typecheck:'tsc --noEmit'},
    dependencies:{next:'^16.5.3',react:'^19.3.1','react-dom':'^19.3.1'},
    devDependencies:{typescript:'^5.9.3','@types/node':'^24','@types/react':'^19','@types/react-dom':'^19'}
  };
  if (tailwind) Object.assign(manifest.devDependencies,{tailwindcss:'^4.3.5','@tailwindcss/postcss':'^4.3.5',postcss:'^8'});
  return {
    'package.json':json(manifest),
    'next.config.mjs':'export default { output: "export", images: { unoptimized: true } };\n',
    'tsconfig.json':json({compilerOptions:{target:'ES2017',lib:['dom','dom.iterable','esnext'],strict:true,allowJs:true,
      skipLibCheck:true,noEmit:true,esModuleInterop:true,module:'esnext',moduleResolution:'bundler',
      resolveJsonModule:true,isolatedModules:true,jsx:'react-jsx',incremental:true,plugins:[{name:'next'}]},
      include:['next-env.d.ts','**/*.ts','**/*.tsx','.next/types/**/*.ts','.next/dev/types/**/*.ts'],exclude:['node_modules']}),
    ...(tailwind ? {'postcss.config.mjs':'export default { plugins: { "@tailwindcss/postcss": {} } };\n'} : {}),
    'app/globals.css':(tailwind?'@import "tailwindcss";\n':'')+'body { margin: 0; font-family: Arial, sans-serif; }\n',
    'app/layout.tsx':'import "./globals.css";\nimport type { ReactNode } from "react";\n\nexport default function Layout({ children }: { children: ReactNode }) {\n  return <html lang="vi"><body>{children}</body></html>;\n}\n',
    '.gitignore':'node_modules/\n.next/\nout/\n*.tsbuildinfo\nnext-env.d.ts\n.env*\n'
  };
}
function start(root,task) {
  if (!task?.nextProject) return null;
  const names=fs.readdirSync(root);
  if (names.some(n=>!/^(\.git|\.gitignore|readme\.md|agents\.md|index\.html?|styles?\.css|script\.js)$/i.test(n))) return null;
  const files=scaffold(task.tailwind);
  if (names.includes('.gitignore')) delete files['.gitignore'];
  return files;
}
function check(changes,files) {
  const issues=[];
  for (const [name,content] of Object.entries(files)) {
    if (changes.resumedFrame && !changes.entries.has(name)) {
      try {
        const file=path.join(changes.folder,name);
        if(fs.lstatSync(file).isFile() && fs.readFileSync(file,'utf8')===content)continue;
      }catch{}
    }
    if (changes.entries.get(name)?.after!==content) issues.push('Thiếu hoặc đã thay đổi tệp khung '+name);
  }
  const page=changes.entries.get('app/page.tsx')?.after||'';
  if (!/^\s*['"]use client['"]/.test(page)) {
    for (const m of page.matchAll(/^import\s*\{\s*(use(?:State|Effect|Reducer|Ref|LayoutEffect))\s*\}\s*from\s*['"]react['"];?[ \t]*$/gm)) {
      if (page.split(m[1]).length===2) issues.push('app/page.tsx: remove this unused client hook import with edit. oldText='+JSON.stringify(m[0])+', newText="".');
    }
  }
  if (!/\bexport\s+default\b/.test(page) || /<!doctype|<html\b|<body\b/i.test(page))
    issues.push('Cần app/page.tsx xuất mặc định một React component, không dùng HTML nguyên trang.');
  if (files['postcss.config.mjs'] && !/\bclassName\s*=/.test(page))
    issues.push('Cần sử dụng className với Tailwind CSS trong app/page.tsx.');
  return issues;
}
// Phát hiện trường hợp trang chỉ có tiêu đề bọc trong các thẻ bố cục.
function headingOnly(source){
  const tags=[...source.matchAll(/<([A-Za-z][\w.]*)\b/g)].map(m=>m[1]);
  return tags.filter(n=>/^h[1-6]$/.test(n)).length===1 &&
    tags.every(n=>/^(?:main|div|section|header|span|h[1-6])$/.test(n)) &&
    !/\b(?:children|createElement)\b|\.map\s*\(/.test(source);
}
function status(root,query,recent){
  const q=query.normalize('NFD').replace(/\p{M}/gu,'').replace(/đ/gi,'d').toLowerCase()
    .replace(/[?!.,]+/g,' ').trim().replace(/\s+/g,' ');
  if(!/^(?:(?:vay|the|la|roi|ban|da|no|web|website|du an|app|trang web|gio|nay) )*(?:(?:chay|lam|build|code|cai|tao|viet) )?(?:xong|hoan tat|hoan thanh|chay duoc|build duoc)(?: roi)? (?:chua|ch|ko|khong)(?: ban| vay| a| nhi| the| em)*$/.test(q))return '';
  const stat=name=>{
    try{
      const file=path.join(root,name);
      if(path.relative(file,fs.realpathSync(file)))return null;
      const st=fs.statSync(file);
      return st.isFile() && st.size ? st:null;
    }catch{return null}
  };
  const page=stat('app/page.tsx');
  if(recent?.build?.ok===false)return 'Chưa xong. '+recent.build.phase+' — '+recent.build.message;
  if(!page){
    if(recent?.summary?.home && stat(recent.summary.home))return 'Đã ghi '+recent.summary.home+(recent.validation?.screens?.length?' và kiểm tra giao diện.':' nhưng chưa xác nhận trang chạy được.');
    return 'Chưa có kết quả chạy được xác nhận trong Workspace này.';
  }
  let simple=false;
  try{simple=page.size<65536 && headingOnly(fs.readFileSync(path.join(root,'app/page.tsx'),'utf8'))}catch{}
  const entry=recent?.previewFolder?path.basename(recent.previewFolder)+'/index.html':'out/index.html';
  const output=stat(entry);
  const current=output && ['app/page.tsx','app/layout.tsx','app/globals.css','package.json','next.config.mjs'].every(n=>(stat(n)?.mtimeMs||0)<=output.mtimeMs);
  const info=current?'Đã có bản xuất '+entry+'.':!stat('node_modules/next/package.json')?'Đã ghi app/page.tsx nhưng chưa thấy Next.js được cài trong dự án.':'Đã ghi app/page.tsx nhưng chưa xác nhận bản build mới.';
  if(simple)return 'Trang hiện chỉ có tiêu đề. '+info;
  return current && recent?.build?.ok ? 'Đã build thành công. '+info : info;
}
module.exports={scaffold,start,check,pending,headingOnly,status,existing};
