const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {tools}=require('../agent/tools/fs');
const {createClient}=require('../agent/llm');
test('SSE nhận DONE thì hoàn tất dù máy chủ chưa đóng kết nối',async()=>{
  let cancelled=false;
  const body=new ReadableStream({start(c){
    const send=s=>c.enqueue(new TextEncoder().encode(s));
    send('data: {"choices":[{"delta":{"content":"ok"}}]}\r\n\r\n');
    send('data: {"usage":{"total_tokens":17}}\n\ndata: [DO');
    send('NE]\n\n');
  },cancel(){cancelled=true;}});
  const client=createClient({apiKey:'test',baseUrl:'https://test.invalid',fetchImpl:async()=>new Response(body,{headers:{'content-type':'text/event-stream'}})});
  const res=await client.chat({model:'test',messages:[{role:'user',content:'hi'}]});
  assert.equal(res.text,'ok');
  assert.equal(res.usage.totalTokens,17);
  assert.ok(cancelled);
});
test('Dừng ngắt ngay thời gian chờ hàng đợi HTTP 503',async()=>{
  const controller=new AbortController();
  let requests=0;
  const client=createClient({apiKey:'test',baseUrl:'https://test.invalid',fetchImpl:async()=>{
    requests++;
    return new Response('queue is full',{status:503,headers:{'retry-after':'2'}});
  }});
  const start=Date.now();
  await assert.rejects(client.chat({model:'test',messages:[{role:'user',content:'hi'}],signal:controller.signal,
    onRetry:e=>{assert.equal(e.code,'queue_full');setTimeout(()=>controller.abort(),10)}}),{code:'cancelled'});
  assert.equal(requests,1);
  assert.ok(Date.now()-start<1000);
});

test('chỉ đọc tài liệu kỹ năng đã giới thiệu, không ghi ngoài dự án',async t=>{
  const base=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dominus-skill-'));
  const root=path.join(base,'project');
  const home=path.join(base,'home');
  const prior=process.env.FP_AGENT_DIR;
  process.env.FP_AGENT_DIR=home;
  t.after(()=>{
    if(prior===undefined) delete process.env.FP_AGENT_DIR;
    else process.env.FP_AGENT_DIR=prior;
    fs.rmSync(base,{recursive:true,force:true});
  });
  fs.mkdirSync(root);
  const dir=path.join(home,'skills','demo');
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'SKILL.md');
  fs.writeFileSync(file,'global-demo');
  fs.writeFileSync(path.join(dir,'private.md'),'private');
  const read=p=>tools.read({path:p},{root});
  assert.match(await read(file),/global-demo/);
  assert.match(await read(path.join(dir,'private.md')),/ra ngoài/);
  assert.match(await tools.write({path:file,content:'oops'},{root}),/ra ngoài/);
  assert.equal(fs.readFileSync(file,'utf8'),'global-demo');
  fs.mkdirSync(path.join(root,'skills','demo'),{recursive:true});
  fs.writeFileSync(path.join(root,'skills','demo','SKILL.md'),'local-demo');
  assert.match(await read(file),/ra ngoài/);
  assert.match(await read('skills/demo/SKILL.md'),/local-demo/);
});

test('nhận ngay sự kiện CRLF bị chia giữa hai gói mạng',async()=>{
  const parts=[];
  const body=new ReadableStream({start(c){
    const push=s=>c.enqueue(new TextEncoder().encode(s));
    push(': ping\r\n\r\ndata: {"choices":[{"delta":{"content":"A"}}]}\r\n\r');
    push('\ndata: {"choices":[{"delta":{"content":"B"}}]}\r\n\r\n');
    c.close();
  }});
  const client=createClient({apiKey:'test',baseUrl:'https://test.invalid',fetchImpl:async()=>new Response(body,{headers:{'content-type':'text/event-stream'}})});
  await client.chat({model:'test',messages:[{role:'user',content:'hi'}],onDelta:s=>parts.push(s)});
  assert.deepEqual(parts,['A','B']);
});

test('gói giữ kết nối không kéo dài hạn chờ hoặc tự lặp lại bước Workspace',async t=>{
  let attempts=0, arms=0;
  const original=global.setTimeout;
  t.mock.method(global,'setTimeout',(fn,ms,...args)=>{
    if(ms===120000) arms++;
    return original(fn,ms===120000?50:ms,...args);
  });
  const client=createClient({apiKey:'test',baseUrl:'https://test.invalid',sleepImpl:async()=>{},
    fetchImpl:async(url,{signal})=>{
      attempts++;
      const body=new ReadableStream({start(c){
        const ping=()=>c.enqueue(new TextEncoder().encode(': ping\n\n'));
        ping();
        const timer=setInterval(ping,10);
        const stop=original(()=>{clearInterval(timer);c.close();},250);
        signal.addEventListener('abort',()=>{clearInterval(timer);clearTimeout(stop);c.error(signal.reason);});
      }});
      return new Response(body,{headers:{'content-type':'text/event-stream'}});
    }});
  await assert.rejects(client.chat({workspace:true,model:'test',messages:[{role:'user',content:'hi'}]}),{code:'idle_timeout'});
  assert.equal(arms,1);
  assert.equal(attempts,1);
});
