const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {runTurn} = require('../agent/loop');
const {WorkspaceChanges} = require('../agent/workspace-changes');
test('minh họa CSS trong brief giao diện và giới hạn tệp không cho phép chỉ đổi tiêu đề',async t=>{
  const {file,run,requests}=setup(t);
  const next=require('../agent/next-project');
  const intent=require('../agent/workspace-delivery').intent;
  const prompt='Code lại website Next.js, minh họa ly cà phê bằng CSS. Chỉ sửa app/page.tsx.';
  assert.ok(intent(prompt));
  assert.equal(intent('Cho ví dụ minh họa bằng CSS'),null);
  fs.mkdirSync(file('app'));
  for(const [name,data] of Object.entries(next.scaffold(true)))fs.writeFileSync(file(name),data);
  fs.writeFileSync(file('app/page.tsx'),'export default function Home(){return <h1>Welcome</h1>}');
  const done=action('done',undefined,{summary:'Xong'});
  const res=await run(prompt,[action('read','app/page.tsx'),action('edit','app/page.tsx',{newText:'export default function Home(){return <h1 className="p-4">Mộc</h1>}'}),done,done,done],{autoBuild:true,localFiles:true});
  assert.equal(requests[1].responseFormat.json_schema.name,'replace_page');
  assert.match(requests[3].messages.at(-2).content,/chỉ có tiêu đề/);
  assert.equal(res.error.code,'project_check');
});
test('vừa ghi HTML có thể sửa tiếp, không dùng tên tệp ví dụ',async t=>{
  const {run,requests,file}=setup(t);
  await run('Tạo website HTML',[action('write','index.html',{content:html}),
    action('edit','index.html',{oldText:'Xin chào',newText:'Xin chào Dominus'}),
    action('done',undefined,{summary:'Xong'})],{localFiles:true});
  assert.ok(!requests[0].messages[0].content.includes('src/app.js'));
  assert.match(fs.readFileSync(file('index.html'),'utf8'),/Xin chào Dominus/);
});
test('HTML không được nạp thẳng TSX bằng script',()=>{
  const {validate}=require('../agent/workspace-context');
  const entry={name:'index.html',after:'<script type="module" src="/app/page.tsx"></script>'};
  assert.match(validate({entries:new Map([[entry.name,entry]])}).issues[0],/không chạy trực tiếp/);
});
test('không thăm dò hạn mức máy local kể cả khi có khóa',async t=>{
  const models=require('../models');
  const spy=t.mock.method(global,'fetch',async()=>{throw Error('unexpected')});
  for(const host of ['localhost','127.0.0.1','[::1]']){
    assert.ok((await models.readUsage({baseUrl:'http://'+host+':1235/v1',apiKey:'test'})).skipped);
  }
  assert.equal(spy.mock.callCount(),0);
});
test('hỏi tiến độ không gọi model, không thay nhiệm vụ đang chạy',async t=>{
  const {file}=setup(t);
  fs.mkdirSync(file('app'));
  fs.writeFileSync(file('app/page.tsx'),'export default function Home(){return <div><h1>Welcome</h1></div>}');
  const {AgentTab}=require('../agent/agent-tab');
  const tab=new AgentTab({mode:'workspace',folder:file(''),model:'test/mock',client:{chat:()=>assert.fail()}});
  tab._appendMessages=()=>{};
  assert.match((await tab.prompt('là chạy xong chưa ???')).text,/chỉ có tiêu đề/);
  tab.busy=true;
  assert.match((await tab.prompt('xong chưa')).text,/vẫn đang/);
  assert.equal(tab._pending.length,0);
});
test('nối lại khung bị ngắt, phát hiện trang chỉ có tiêu đề và yêu cầu sửa',async t=>{
  const {file,run,changes,requests}=setup(t);
  const next=require('../agent/next-project');
  fs.mkdirSync(file('app'));
  for(const [name,data] of Object.entries(next.scaffold(true)))fs.writeFileSync(file(name),data);
  const page='export default function Page(){return <main className="flex"><h1>Welcome</h1></main>}';
  const done=action('done',undefined,{summary:'Xong'});
  const result=await run('Tạo web Nextjs Tailwind CSS bán hàng',[action('write','app/page.tsx',{content:page}),done,done,done],{autoBuild:true,localFiles:true});
  assert.equal(changes.resumedFrame,true);
  assert.equal(changes.entries.size,1);
  assert.ok(requests[2].messages.some(m=>m.content?.includes('chỉ có tiêu đề')));
  assert.equal(requests[2].responseFormat.json_schema.name,'page_edit');
  assert.equal(result.error.code,'project_check');
  assert.equal(next.pending(file(''),{nextProject:true,tailwind:true}),null);
});
const svg='<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
test('lưu khối SVG thành tệp thật, giữ tên do người dùng chọn',async t=>{
  const {run,file,changes,events}=setup(t);
  const result=await run('Tạo logo.svg',[{text:'**svg**\n```svg\n'+svg+'\n```'}]);
  assert.match(result.text,/Đã tạo và đọc lại logo.svg/);
  assert.match(fs.readFileSync(file('logo.svg'),'utf8'),/xmlns=.*<circle/);
  assert.equal(changes.entries.size,1);
  assert.ok(events.some(e=>e.type==='tool_start' && e.input.path==='logo.svg'));
});
test('SVG thô sau lần thử lại và không chỉ định tên',async t=>{
  const {run,file}=setup(t);
  await run('Vẽ logo SVG',[{text:'**svg**'},{text:svg}]);
  assert.ok(fs.existsSync(file('image.svg')));
});
test('SVG lỗi, bị cắt, có mã chạy hoặc trùng tên không được tự lưu',async t=>{
  for (const reply of [{text:svg.replace('/>','>')},{text:svg,finishReason:'length'},
      {text:svg.replace('<circle','<script/> <circle')},{text:svg+svg},{text:svg}]) {
    const {run,file,changes}=setup(t);
    if (reply.text===svg && !reply.finishReason) fs.writeFileSync(file('logo.svg'),'old');
    await run('Tạo logo.svg',[reply,reply]);
    assert.equal(changes.entries.size,0);
    if (fs.existsSync(file('logo.svg'))) assert.equal(fs.readFileSync(file('logo.svg'),'utf8'),'old');
  }
});
test('chỉ xin ví dụ SVG thì không lưu',async t=>{
  const {run,changes}=setup(t);
  assert.equal((await run('Vẽ SVG ví dụ trong chat',[{text:svg}])).text,svg);
  assert.equal(changes.entries.size,0);
});
const html = '<!doctype html>\n<html><head><style>body{color:blue}</style></head><body>Xin chào</body></html>';
const css = 'body { color: green; }\nbutton { color: blue; }';
const noTools=()=>Object.assign(Error('This model does not support tools'),{code:'http_400'});
test('khung tự động giới hạn trang đầu và không chạy build nếu người dùng từ chối',async t=>{
  const {run,requests,changes}=setup(t);
  await run('Tạo web Nextjs Tailwind CSS, không chạy build',[
    action('write','app/page.tsx',{content:'export default function Home(){return <div className="flex">Hi</div>}'}),
    action('done',undefined,{summary:'xong'})
  ],{autoBuild:true,localFiles:true});
  assert.deepEqual(requests[0].responseFormat.json_schema.schema.properties.path.enum,['app/page.tsx']);
  assert.ok(!changes.build);
  assert.ok(changes.entries.has('app/page.tsx'));
});
test('chỉ cài gói từ danh mục, không lấy tên gói lạ hoặc lệnh model đề xuất',()=>{
  const {dependencies}=require('../agent/workspace-build');
  const entries=new Map([['app/page.tsx',{name:'app/page.tsx',after:'import {Coffee} from "lucide-react"; import "bad-package"; import "./foo";'}]]);
  assert.deepEqual(Object.keys(dependencies({entries})),['lucide-react']);
});
test('phát hiện giao diện web tràn ngang và yêu cầu sửa trước khi hoàn tất',async t=>{
  const {run,requests,changes}=setup(t);
  let checks=0;
  const result=await run('Tạo website HTML',[{text:html},
    {toolCalls:[{name:'edit',input:{path:'index.html',oldText:'Xin chào',newText:'Chào'}}]},
    {text:'Đã sửa.'}],{autoBuild:true,inspectWeb:async()=>{if(!checks++)throw Error('Tràn ngang 80px');return [1280,390]}});
  assert.match(requests[1].messages.at(-1).content,/Tràn ngang/);
  assert.equal(result.text,'Đã sửa.');
  assert.deepEqual(changes.validation.screens,[1280,390]);
});
test('Next.js không nhận index.html thay cho trang TSX, giữ tệp cũ và hỗ trợ hoàn tác',async t=>{
  const {run,file,changes}=setup(t);
  fs.writeFileSync(file('index.html'),'old');
  const result=await run('Code web bằng nextjs typescript taiwindcss',[
    action('write','index.html',{content:html}),
    action('done',undefined,{summary:'Xong'}),
    action('write','app/page.tsx',{content:'export default function Home(){return <h1 className="text-xl">Hi</h1>}' }),
    action('done',undefined,{summary:'Xong'})],{localFiles:true});
  assert.match(result.text,/Đã tạo dự án Next/);
  assert.ok(changes.validation.checked.includes('app/page.tsx'));
  assert.ok(JSON.parse(fs.readFileSync(file('package.json'))).devDependencies.tailwindcss);
  assert.equal(changes.finish({}).home,undefined);
  changes.undo();
  assert.equal(fs.readFileSync(file('index.html'),'utf8'),'old');
  assert.ok(!fs.existsSync(file('package.json')));
});
test('Next.js thiếu trang không báo xong và từ chối duyệt không ghi tệp',async t=>{
  const a=setup(t);
  const r=await a.run('Tạo web Next.js Tailwind CSS',Array(3).fill({text:'Xong'}));
  assert.match(r.text,/chưa hoàn tất/);
  const b=setup(t);
  const denied=await b.run('Tạo web Next.js',[],{approve:async()=>false});
  assert.equal(denied.ok,false);
  assert.equal(b.changes.entries.size,0);
});
test('Qwen local chỉ ghi tệp yêu cầu, hiển thị tiến độ, không hiện JSON',async t=>{
  const {run,events,file,requests}=setup(t);
  const local=require('../agent/workspace-compat').localCoder;
  assert.equal(local('http://localhost:1235/v1','dominus-local/qwen2.5-coder-7b-instruct-abliterated'),true);
  assert.equal(local('https://example.org/v1','provider/qwen2.5-coder-7b'),false);
  const result=await run('Tạo file src/title.tsx cho Next.js. Không tạo thêm tệp.',[
    action('write','extra.js',{content:'bad'}),action('write','src/title.tsx',{content:'export default () => <h1>Mộc</h1>'}),
    action('done',undefined,{summary:'Đã ghi tiêu đề.'})],{localFiles:true});
  assert.equal(result.text,'Đã ghi tiêu đề.');
  assert.equal(fs.existsSync(file('extra.js')),false);
  assert.ok(fs.existsSync(file('src/title.tsx')));
  assert.ok(events.some(e=>e.type==='tool_prepare'&&e.file==='src/title.tsx'&&e.chars>0));
  assert.ok(requests.every(r=>r.maxTokens===1536 && r.responseFormat && !r.tools));
});
for (const mode of ['slow','idle','limit','cancel']) test('đồng hồ model local · '+mode,async t=>{
  const {run,file}=setup(t);
  t.mock.timers.enable({apis:['setTimeout']});
  const ctrl=new AbortController();
  const code='// '+'a'.repeat(900)+'\nexport default 42';
  let count=0;
  const result=await run('Tạo file src/value.js',[],{localFiles:true,signal:ctrl.signal,client:{chat:async req=>{
    if (count++) return {...action('done',undefined,{summary:'Xong'}),usage:{}};
    const reply=action('write','src/value.js',{content:code});
    if(mode==='slow'){
      for(let i=0;i<reply.text.length;i+=100){
        t.mock.timers.tick(60000);
        req.signal.throwIfAborted();
        req.onDelta(reply.text.slice(i,i+100));
      }
    }else{
      req.onDelta(reply.text.slice(0,80));
      if(mode==='cancel') ctrl.abort();
      if(mode==='idle'){t.mock.timers.tick(100000);req.onDelta(' ');t.mock.timers.tick(80000)}
      if(mode==='limit')for(let i=0;i<20;i++){req.onDelta('a');t.mock.timers.tick(60000)}
      req.signal.throwIfAborted();
    }
    return {...reply,usage:{}};
  }}});
  if(mode==='slow')assert.equal(fs.readFileSync(file('src/value.js'),'utf8'),code);
  else {
    assert.ok(!fs.existsSync(file('src/value.js')));
    if(mode==='cancel')assert.equal(result.stopped,'cancelled');
    else assert.match(result.error.message,mode==='idle'?/3 phút/:/20 phút/);
  }
});
test('mất phản hồi sau ls và glob vẫn báo đúng bước đã nhận',async t=>{
  const {run,requests}=setup(t);
  const result=await run('Xem thư mục dự án',[
    {toolCalls:[{name:'ls',input:{path:'.'}},{name:'glob',input:{pattern:'*.js'}}]},
    Object.assign(Error('API không gửi thêm nội dung trong 120 giây.'),{code:'idle_timeout'})
  ],{tools:['ls','glob']});
  assert.equal(result.error.code,'idle_timeout');
  assert.match(result.error.message,/ls, glob.*120 giây.*Chưa có thao tác ghi/);
  assert.equal(requests.length,2);
});
test('phát hiện và bổ sung JS thiếu, bỏ qua liên kết từ xa',async t=>{
  const {run,file,changes,requests}=setup(t);
  const page=html.replace('</body>','<script src="app.js?v=2"></script><script src="https://example.org/cdn.js"></script></body>');
  await run('Tạo website',[{text:page},{toolCalls:[{name:'write',input:{path:'app.js',content:'const x=1;'}}]},{text:'Đã sửa.'}]);
  assert.match(requests[1].messages.at(-1).content,/app.js/);
  assert.equal(fs.readFileSync(file('app.js'),'utf8'),'const x=1;');
  assert.deepEqual(changes.validation.assets,['app.js']);
  assert.deepEqual(changes.validation.issues,[]);
});
const action=(dominus,path,extra={})=>({text:JSON.stringify({dominus,path,...extra})});
test('API văn bản đọc, sửa, tạo, kiểm tra và hoàn tác trong cùng dự án',async t=>{
  const {run,file,changes,requests}=setup(t);
  fs.writeFileSync(file('app.js'),'const color="red"');
  const result=await run('Sửa app.js và tạo trang web',[
    noTools(),action('read','app.js'),action('edit','app.js',{oldText:'red',newText:'blue'}),
    action('write','index.html',{content:html}),{text:'Đã cập nhật.'}
  ]);
  assert.equal(result.text,'Đã cập nhật.');
  assert.equal(fs.readFileSync(file('app.js'),'utf8'),'const color="blue"');
  assert.equal(fs.readFileSync(file('index.html'),'utf8'),html);
  assert.ok(requests.slice(1).every(r=>!r.tools && !r.toolChoice && !r.messages.some(m=>m.role==='tool'||m.tool_calls)));
  assert.match(requests[2].messages.at(-1).content,/red/);
  assert.ok(changes.validation.checked.includes('app.js'));
  assert.equal(changes.finish({}).canUndo,true);
  changes.undo();
  assert.equal(fs.readFileSync(file('app.js'),'utf8'),'const color="red"');
  assert.equal(fs.existsSync(file('index.html')),false);
});
test('API bỏ qua tools vẫn tạo tệp theo đúng giao thức dự phòng',async t=>{
  const {run,file}=setup(t);
  await run('Tạo file app.css',[{text:css},action('write','app.css',{content:css}),{text:'Xong'}]);
  assert.equal(fs.readFileSync(file('app.css'),'utf8'),css);
});
test('không thực hiện lệnh, đường dẫn ra ngoài, tệp bí mật hoặc ghi từ câu hỏi',async t=>{
  for(const [q,a] of [
    ['Tạo web',action('bash','main.js')],['Tạo web',action('write','../x.js',{content:'bad'})],
    ['Tạo web',action('read','credentials.json')],['Chỉ giải thích',action('write','x.js',{content:'bad'})]
  ]){
    const {run,events}=setup(t);
    await run(q,[noTools(),a,a]);
    assert.ok(!events.some(e=>e.type==='tool_start'));
  }
});
test('không ghi đè và không sửa khi bản trên đĩa thay đổi lúc duyệt',async t=>{
  const {run,file,changes}=setup(t);
  fs.writeFileSync(file('app.js'),'original');
  await run('Sửa app.js',[noTools(),action('write','app.js',{content:'bad'}),action('read','app.js'),
    action('edit','app.js',{oldText:'original',newText:'bad'}),{text:'Không thể sửa.'}],
    {approve:async({name})=>{if(name==='edit') fs.appendFileSync(file('app.js'),' user');return true}});
  assert.equal(fs.readFileSync(file('app.js'),'utf8'),'original user');
  assert.equal(changes.entries.size,0);
});
test('dừng đọc lặp vô ích',async t=>{
  const {run,events}=setup(t);
  const read={toolCalls:[{name:'read',input:{path:'missing.js'}}]};
  const res=await run('Sửa missing.js',[read,read,read]);
  assert.match(res.text,/lặp lại/);
  assert.equal(events.filter(e=>e.type==='tool_start').length,2);
});
test('tự tìm đúng mã, bỏ tệp nhạy cảm và không lưu trích đoạn vào lịch sử', async t=>{
  const {run,file,requests}=setup(t);
  fs.mkdirSync(file('src'));
  fs.mkdirSync(file('node_modules'));
  fs.writeFileSync(file('src/Checkout.js'),'function submitPayment() {return "PAYMENT_MARKER"}');
  for (const n of ['.env','private.js','secrets.js','node_modules/checkout.js']) fs.writeFileSync(file(n),'SECRET_MARKER');
  const result=await run('Kiểm tra nút thanh toán trong dự án',[{text:'ok'}]);
  const payload=JSON.stringify(requests[0].messages);
  assert.match(payload,/PAYMENT_MARKER/);
  assert.doesNotMatch(payload,/SECRET_MARKER/);
  assert.doesNotMatch(JSON.stringify(result.messages),/PAYMENT_MARKER/);
  await run('Không cần đọc file trong dự án',[{text:'ok'}]);
  assert.doesNotMatch(JSON.stringify(requests[1].messages),/PAYMENT_MARKER/);
});
test('tự kiểm tra, sửa lại cú pháp và đối chiếu trên đĩa',async t=>{
  const {run,file,changes,requests}=setup(t);
  const write=content=>({toolCalls:[{name:'write',input:{path:'login.js',content}}]});
  const result=await run('Sửa đăng nhập bị treo',[write('function login( {'),{text:'xong'},write('function login() {}'),{text:'Đã sửa.'}]);
  assert.equal(requests[2].toolChoice,'required');
  assert.match(requests[2].messages.at(-1).content,/login.js/);
  assert.equal(result.text,'Đã sửa.');
  assert.equal(fs.readFileSync(file('login.js'),'utf8'),'function login() {}');
  assert.deepEqual(changes.validation.checked,['login.js']);
});
test('dừng sau hai lượt sửa khi JSON vẫn lỗi',async t=>{
  const {run,requests}=setup(t);
  const result=await run('Tạo file settings.json',[{toolCalls:[{name:'write',input:{path:'settings.json',content:'{'}}]},...Array(3).fill({text:'xong'})]);
  assert.equal(requests.length,4);
  assert.match(result.text,/còn lỗi cú pháp/);
});
function setup(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dominus-delivery-'));
  const changes = new WorkspaceChanges(root);
  const requests=[],events=[];
  const file = name=>path.join(root,name);
  async function run(prompt, replies,extra={}) {
    return runTurn({root,changes,model:'demo/test',workspaceRequest:prompt,
      messages:[{role:'user',content:prompt}],tools:['read','write','edit'],systemPrompt:'Test',
      onEvent:e=>events.push(e),
      client:{chat:async req=>{
        requests.push(req);
        const r=replies.shift();
        if(r instanceof Error)throw r;
        assert.ok(r,'Có lượt gọi dư');
        req.onDelta(r.text || '');
        return {usage:{totalTokens:1,promptTokens:1,completionTokens:0},...r};
      }},...extra});
  }
  return {run,changes,requests,events,file};
}
test('HTML nguyên trang được lưu độc quyền, trả thẻ xem trước',async t=>{
  const {run,file,changes,events}=setup(t);
  const res=await run('Code cho tôi cái web cơ bản đi',[{text:'```html\n'+html+'\n```'}]);
  assert.equal(fs.readFileSync(file('index.html'),'utf8').trim(),html);
  assert.equal(changes.finish({}).home,'index.html');
  assert.match(res.text,/Đã tạo/);
  assert.ok(!events.some(e=>e.type==='text' && e.text.includes('<html>')));
});
test('nhận CSS dạng chữ, yêu cầu lại công cụ, đối chiếu tệp',async t=>{
  const {run,file,requests,changes}=setup(t);
  fs.writeFileSync(file('style.css'),'body { color: red; }');
  const input={path:'style.css',oldText:'red',newText:'blue'};
  const res=await run('Đổi màu trong file style.css',[{text:css},{toolCalls:[{name:'edit',input,arguments:JSON.stringify(input)}]},{text:css}]);
  assert.equal(requests[1].toolChoice,'required');
  assert.equal(requests.length,3);
  assert.equal(fs.readFileSync(file('style.css'),'utf8'),'body { color: blue; }');
  assert.equal(changes.entries.size,1);
  assert.match(res.text,/Đã ghi/);
  assert.ok(!res.newMessages.some(m=>m.role==='assistant' && m.content.includes('body {')));
});
test('model chỉ dán mã không thể ghi đè trang có sẵn',async t=>{
  const {run,file,requests,changes}=setup(t);
  fs.writeFileSync(file('index.html'),'old');
  const res=await run('Tạo website',[{text:html},{text:html}]);
  assert.equal(requests.length,2);
  assert.equal(fs.readFileSync(file('index.html'),'utf8'),'old');
  assert.equal(changes.entries.size,0);
  assert.match(res.text,/Chưa xác nhận/);
});
test('từ chối ghi và có tệp mới xuất hiện khi chờ duyệt',async t=>{
  const {run,file}=setup(t);
  const res=await run('Tạo một website',[{text:html}],{approve:async()=>false});
  assert.ok(!fs.existsSync(file('index.html')));
  assert.match(res.text,/TỪ CHỐI/);
  await run('Tạo một website',[{text:html}],{approve:async()=>{fs.writeFileSync(file('index.html'),'other');return true}});
  assert.equal(fs.readFileSync(file('index.html'),'utf8'),'other');
});
test('yêu cầu ví dụ hoặc không sửa file vẫn trả lời trong chat',async t=>{
  const {run,file}=setup(t);
  for (const q of ['Giải thích HTML','Chỉ viết code ra chat','Tạo web ví dụ, đừng ghi file','Tạo website thế nào?']) {
    const result=await run(q,[{text:html}]);
    assert.equal(result.text,html,q);
    assert.ok(!fs.existsSync(file('index.html')));
  }
});
test('API không hỗ trợ required chỉ thử lại hữu hạn',async t=>{
  const {run,requests}=setup(t);
  const err=Object.assign(new Error('tool_choice required unsupported'),{code:'http_400'});
  const res=await run('Sửa file main.js',[{text:'Đã làm xong'},err,{text:'Đã làm xong'}]);
  assert.equal(requests.length,3);
  assert.equal(requests[2].toolChoice,undefined);
  assert.doesNotMatch(res.text,/Đã làm xong/);
});
