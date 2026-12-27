const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createClient}=require('../agent/llm');
const request={model:'mock',messages:[{role:'user',content:'test'}]};
function setup(leader=false){
  const streams=[];
  const client=createClient({apiKey:'mock',clientVersion:'test',retryPartialLeader:leader,
    sleepImpl:async()=>{},retry:{attempts:leader?2:0},fetchImpl:async(_, {signal})=>{
      const body=new ReadableStream({start(c){
        signal.addEventListener('abort',()=>c.error(signal.reason));
        streams.push({signal,send:content=>c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({choices:[{delta:{content}}]})}\n\n`)),end:()=>c.close(),fail:()=>c.error(new Error('disconnect'))});
      }});
      return new Response(body);
    }});
  return {client,streams};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('Stream nhận đều vượt 60 giây vẫn hoàn tất',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {client,streams}=setup(); const result=client.chat(request); await tick();
  for(let n=0;n<3;n++){t.mock.timers.tick(55000); streams[0].send('x'); await tick();}
  streams[0].end(); assert.equal((await result).text,'xxx'); assert.equal(streams[0].signal.aborted,false);
});
test('Im lặng 120 giây ngắt kết nối',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {client,streams}=setup(); const result=client.chat(request); await tick();
  t.mock.timers.tick(120000); assert.equal(streams[0].signal.aborted,true);
  await assert.rejects(result,{code:'idle_timeout'});
});
test('Leader bỏ phần dở và nhận kế hoạch mới',async()=>{
  const {client,streams}=setup(true); const result=client.chat(request); await tick();
  streams[0].send('partial'); await tick(); streams[0].fail(); await tick();
  streams[1].send('ok'); streams[1].end(); assert.equal((await result).text,'ok');
});
test('Ngắt giữa chừng hai lần thì dừng',async()=>{
  const {client,streams}=setup(true); const result=client.chat(request); await tick();
  for(let i=0;i<2;i++){streams[i].send('partial'); await tick(); streams[i].fail(); if(!i) await tick();}
  await assert.rejects(result,{code:'stream_broken'}); assert.equal(streams.length,2);
});
test('Dừng bằng tay không thử lại',async()=>{
  const {client,streams}=setup(true); const ctl=new AbortController();
  const result=client.chat({...request,signal:ctl.signal}); await tick(); ctl.abort();
  await assert.rejects(result,{code:'cancelled'}); assert.equal(streams.length,1);
});
