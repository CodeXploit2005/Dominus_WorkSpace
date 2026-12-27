const {test} = require('node:test');
const assert = require('node:assert/strict');
const {MultiAgentRun} = require('../ma-orchestrator');
const {createRunner} = require('../ma-runner');
const agents = ['leader','worker','tester','worker2'].map(id => ({
  id, name:id, role:id.replace('2',''), model:'test/demo'
}));
const config = {agents,limits:{maxWorkers:1,maxRounds:1}};
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const hang = () => new Promise(()=>{});
const runner = chat => createRunner({mode:'api',folder:process.cwd(),agent:agents[1],client:{chat}});
const answer = {text:'ok',finishReason:'stop',usage:{}};

test('khôi phục chuỗi phụ thuộc sau khi sửa và từ chối chốt sớm',async()=>{
  // Hai quyết định không khả thi liên tiếp, cho Leader hai lần sửa.
  const run=new MultiAgentRun({config:{agents,limits:{maxWorkers:1,maxRounds:4,reportRetries:2}}});
  run.plan=async()=>run.addTasks([{id:'T1',title:'A'},{id:'T2',title:'B',deps:['T1']}]);
  const calls=[];
  run.runBatch=async([task])=>{
    calls.push(task.id);
    task.attempts++;
    task.status=calls.length===1?'failed':'completed';
  };
  const decisions=[{decision:'finish'},{decision:'continue'},
    {decision:'retry',retry:[{taskId:'T1',instruction:'sửa A'}]},{decision:'finish'}];
  run.leaderStep=async()=>({ok:true,parsed:decisions.shift()});
  const result=await run.start('test');
  assert.equal(result.ok,true);
  assert.deepEqual(calls,['T1','T1','T2']);
  assert.equal(run.events.filter(e=>e.code==='finish_with_pending').length,1);
});
test('không báo thành công khi Tester chưa cho PASS',async()=>{
  const run=new MultiAgentRun({config});
  run.plan=async()=>run.addTasks([{id:'T1',title:'A'}]);
  run.runBatch=async([task])=>{task.status='waiting'};
  run.leaderStep=async()=>({ok:true,parsed:{decision:'finish'}});
  const result=await run.start('test');
  assert.equal(result.ok,false);
  assert.equal(result.state.endReason,'finish_pending');
});

test('API im lặng, thu hồi lượt rồi chạy tiếp', async()=>{
  let n=0;
  const r=runner(()=>++n===1?hang():answer);
  const beats=[];
  assert.equal((await r.ask('1',{idleTimeoutMs:100,progressEveryMs:10,maxTaskMs:900,onProgress:e=>beats.push(e.kind)})).code,'idle_timeout');
  assert.ok(beats.includes('heartbeat'));
  assert.equal(r.busy,false);
  assert.equal((await r.ask('2')).ok,true);
});
test('dữ liệu đang về không bị ngắt nhầm, trần cứng vẫn có hiệu lực',async()=>{
  const r=runner(async req=>{
    for(let i=0;i<5;i++){await sleep(30);req.onDelta('a')}
    return answer;
  });
  assert.equal((await r.ask('1',{idleTimeoutMs:110})).ok,true);
  assert.equal((await r.ask('2',{idleTimeoutMs:110,maxTaskMs:80})).code,'max_task');
  await sleep(100);
  assert.equal(r.textBuf,'');
});
test('giao theo phụ thuộc, xoay Worker và chỉ hỏi Leader một lần sau PASS',async()=>{
  const seen=[];
  const replies=[
    {tasks:['a','b','c'].map((id,i)=>({id,title:id,goal:id,acceptance:['ok'],deps:i?['abc'[i-1]]:[]}))},
    ...['T1','T2','T3'].flatMap(task_id=>[
      {task_id,status:'completed',summary:'ok',evidence:['ok']},
      {task_id,verdict:'PASS',summary:'ok',evidence:['ok']}
    ]),
    {decision:'finish',reason:'ok',final_summary:'ok'}
  ];
  const run=new MultiAgentRun({config,folder:process.cwd(),
    apiClient:{chat:async()=>({...answer,text:JSON.stringify(replies.shift())})},
    onEvent:e=>{if(['task_start','test_start'].includes(e.type))seen.push([e.agentId,e.taskId])}
  });
  const result=await run.start('test');
  assert.equal(result.ok,true,JSON.stringify(result.state.error));
  assert.deepEqual(seen,[['worker','T1'],['tester','T1'],['worker2','T2'],['tester','T2'],['worker','T3'],['tester','T3']]);
  assert.equal(result.state.round,1);
});
test('Dừng khi Leader treo và chạy lại cùng tab',async()=>{
  const runners=new Map();
  const run=new MultiAgentRun({config,folder:process.cwd(),apiClient:{chat:hang},runners});
  const result=run.start('test');
  await sleep(50);
  const old=runners.get('leader');
  assert.ok(old.busy);
  await run.abort();
  assert.equal((await result).state.endReason,'cancelled');
  const next=new MultiAgentRun({config,runners,apiClient:{chat:async()=>answer},folder:process.cwd()});
  next.config=run.config;
  const fresh=next.runnerFor(agents[0]);
  assert.notEqual(fresh,old);
  assert.equal((await fresh.ask('test')).ok,true);
});
test('Dừng ngay giữa thời gian chờ thử lại',async()=>{
  const run=new MultiAgentRun({config});
  run.plan=async()=>{await run.waitRetry(8000)};
  const result=run.start('test');
  await run.abort();
  assert.equal((await result).state.endReason,'cancelled');
  assert.equal(run.events.filter(e=>e.type==='run_end').length,1);
});
test('không lặp vô hạn khi cùng một yêu cầu sửa không tiến triển',async()=>{
  const run=new MultiAgentRun({config:{agents,limits:{maxRetries:-1,maxRounds:-1}}});
  run.plan=async()=>run.addTasks([{id:'T1',title:'test',goal:'test'}]);
  run.runBatch=async([task])=>{task.attempts++;task.status='waiting'};
  run.decide=async()=>({decision:'retry',retry:[{taskId:'T1',instruction:'test'}]});
  const result=await run.start('test');
  assert.equal(result.state.endReason,'no_progress');
  assert.equal(result.state.round,5);
});
