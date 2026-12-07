import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'cc-lock-'));
process.env.CLAWCHAT_HOME=path.join(root,'data');
const {Hub}=await import('../lib/hub.js');
const {Store}=await import('../lib/store.js');
const {runAcp}=await import('../lib/acp.js');
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const original='dsh:session-1',replacement='dsh:session-2';
const locked={ok:false,session:original,sessionBusy:true,promptSent:false,steps:[],error:'busy'};
const reply={ok:true,session:replacement,text:'已处理副本',steps:[]};
const raw='@DeepSeek Harness 请制作一份文字副本，保留水印。只在聊天中回答，不要使用工具，不要发布。';
async function until(fn) {
  for(let i=0;i<400;i++){if(fn())return;await delay(6);}
  assert.fail('隔离回合未完成');
}
function setup(t,script,agent='dsh') {
  const store=new Store(),calls=[];
  const room=store.createRoom({name:'占用演练',cwd:root,members:[agent,'gpt','claude'],collab:false,permission:'project'});
  const state=store.getState(room.id),msgs=()=>store.getMessages(room.id);
  const hub=new Hub(store,{run(a,o){
    const {promise,resolve}=Promise.withResolvers();
    const c={...o,agent:a,saved:state.sessions[agent],atRisk:!!state.effectRuns?.[agent],finish:resolve};
    calls.push(c);const result=script(c,calls.length);if(result)resolve(result);
    return {done:promise,kill(){resolve({...locked})}};
  }});
  t.after(()=>hub.shutdown());
  const add=m=>hub.post(room.id,m);
  add({from:'user',to:[agent],text:'公开代号：杉木724。'});
  add({from:agent,text:'上次校对结果。'});
  add({from:'user',dm:'claude',text:'他人私聊不可见'});
  add({from:'user',dm:agent,text:'此前本人的私聊不得混入公开续聊'});
  add({from:'user',managerTaskId:'unrelated',to:[agent],text:'无关派单不可见'});
  state.sessions[agent]=original;state.cursors[agent]=4;store.saveState(room.id);
  const send=(...args)=>hub.postUserMessage(room.id,...args);
  const quiet=async()=>{await delay(12);await until(()=>!hub.runs.size&&!hub.wanted.size)};
  return {room,store,hub,state,send,quiet,calls,msgs};
}
test('写锁 制作任务在发出前换会话，保留原文、可见历史、权限和工作区，单次交付',async t=>{
  const f=setup(t,(c,n)=>n===1?locked:reply);
  f.send(raw);await f.quiet();
  assert.equal(f.calls[0].atRisk,true);
  assert.deepEqual(f.calls.map(c=>[c.agent,c.session,c.saved]),[['dsh',original,original],['dsh',null,original]]);
  const [a,b]=f.calls;assert.deepEqual(a.room,b.room);assert.deepEqual(a.images,b.images);assert.equal(b.systemPrompt,a.systemPrompt);
  assert.match(b.prompt,/杉木724[\s\S]+上次校对结果/);assert.doesNotMatch(b.prompt,/私聊不可见|私聊不得混入|无关派单/);
  assert.ok(b.prompt.endsWith(a.prompt));assert.equal(b.messages.filter(m=>m.text===raw).length,1);assert.equal(b.prompt.split('【本轮用户原话】').length,2);
  assert.equal(f.state.sessions.dsh,replacement);assert.equal(f.state.effectRuns?.dsh,undefined);
  assert.equal(f.state.taskPlan.steps.at(-1).status,'delivered');
  assert.equal(f.msgs().filter(m=>m.text===reply.text).length,1);assert.equal(f.msgs().filter(m=>m.text===raw).length,1);
});
test('写锁 旧版遗留 lost 不自动重发旧指令，用户新请求仍可继续',async t=>{
  const f=setup(t,(c,n)=>n===1?locked:reply);
  f.hub.post(f.room.id,{from:'user',to:['dsh'],text:'已中断的发布请求标记'});
  f.state.effectRuns={dsh:{status:'lost',through:5}};
  await f.hub.startTurn(f.room.id,'dsh',[]);assert.equal(f.calls.length,0);
  f.send(raw);await f.quiet();assert.equal(f.calls.length,2);
  assert.match(f.calls[1].prompt,/杉木724/);assert.ok(f.calls[1].prompt.includes(raw));
  assert.doesNotMatch(f.calls[1].prompt,/已中断的发布请求标记/);assert.equal(f.state.sessions.dsh,replacement);
});
test('写锁 代派任务只执行一次且不混入另一个派单',async t=>{
  const f=setup(t,(c,n)=>n===1?locked:reply);
  const result=await f.hub.postManagerTask(f.room.id,'dsh','核对校对码','audit-job',null,false,'make');
  assert.equal(result.state,'done');assert.equal(f.calls.length,2);
  const next=f.calls[1];assert.match(next.prompt,/核对校对码/);assert.doesNotMatch(next.prompt,/私聊不可见|私聊不得混入|无关派单/);
  assert.equal(f.msgs().filter(m=>m.managerTaskId==='audit-job').length,1);
});
test('写锁 私聊保持私聊，公开回执不泄露',async t=>{
  const f=setup(t,(c,n)=>n===1?locked:reply);f.send('制作一份副本。',[],'dsh');await f.quiet();
  assert.equal(f.calls.length,2);assert.match(f.calls[1].prompt,/此前本人的私聊/);assert.doesNotMatch(f.calls[1].prompt,/他人私聊/);
  assert.ok(f.msgs().filter(m=>m.seq>5).every(m=>m.dm==='dsh'));
});
for(const [name,err] of [
  ['原会话编号不符',{session:'dsh:other'}],['已发送',{promptSent:true}],['有执行步骤',{steps:[{kind:'run'}]}],
  ['缺少发送状态',{promptSent:undefined}],['普通错误文字',{sessionBusy:false,error:'session already locked'}],
  ['收到部分答复',{text:'已经处理'}]
])test('写锁 无可靠的未执行证明不重发 '+name,async t=>{
  const f=setup(t,()=>({...locked,...err}));f.send(raw);await f.quiet();
  assert.equal(f.calls.length,1);assert.equal(f.state.sessions.dsh,original);assert.equal(f.state.effectRuns.dsh.status,'lost');
});
test('写锁 新会话失败没有第三次，保留原绑定和读取位置',async t=>{
  const f=setup(t,(c,n)=>n===1?locked:{...locked,session:replacement,error:'session not found'});
  f.send(raw);await f.quiet();assert.equal(f.calls.length,2);
  assert.equal(f.state.sessions.dsh,original);assert.equal(f.state.cursors.dsh,4);
  assert.equal(f.msgs().filter(m=>m.failedOrder).length,1);
});
test('写锁 停止优先于恢复，迟到的占用信号无效',async t=>{
  const f=setup(t,()=>undefined);f.send(raw);await until(()=>f.calls.length===1);
  f.send('停止任务');await f.quiet();assert.equal(f.calls.length,1);assert.equal(f.state.sessions.dsh,original);
});
test('写锁 新会话运行时停下，原会话不被替换',async t=>{
  const f=setup(t,(c,n)=>n===1?locked:undefined);f.send(raw);await until(()=>f.calls.length===2||!f.hub.runs.size);
  assert.equal(f.calls.length,2);f.send('停止任务');await f.quiet();
  assert.equal(f.state.sessions.dsh,original);assert.ok(!f.msgs().some(m=>m.text===reply.text));
});
async function acp(prefix,method,failAt,details,code=-32603,load=false) {
  const sent=[],sid='native-123';
  const handle=runAcp({room:{cwd:root},prompt:'合成指令',session:prefix+sid},{
    bin:'fake',args:[],name:'隔离成员',prefix,resumeMethod:method,
    spawnJsonl(bin,args,{onEvent}){
      const {promise,resolve}=Promise.withResolvers();
      return {done:promise,end(){resolve({})},kill(){resolve({})},write(line){
        const q=JSON.parse(line);sent.push(q.method);
        const error=load&&q.method==='session/resume'?{code:-32601,message:'unsupported'}:q.method===failAt?{code,message:'Internal error',data:{details}}:null;
        const result=q.method==='initialize'?{protocolVersion:1,agentCapabilities:{loadSession:true}}:{sessionId:sid,stopReason:'end_turn'};
        queueMicrotask(()=>onEvent({id:q.id,...(error?{error}:{result})}));return true;
      }};
    }});
  return {result:await handle.done,sent};
}
const conflict='session "native-123" is already owned by an active write handle';
for(const prefix of ['dsh:','workbuddy:','doubao:','agy:','kimi:'])test('写锁 ACP 只信打开原会话前的对应写锁 '+prefix,async()=>{
  const method=prefix==='doubao:'?'session/load':'session/resume';
  const {result,sent}=await acp(prefix,method,method,conflict);
  assert.equal(result.sessionBusy,true);assert.equal(result.promptSent,false);assert.ok(!sent.includes('session/prompt'));
  const late=await acp(prefix,method,'session/prompt',conflict);
  assert.ok(!late.result.sessionBusy);assert.equal(late.sent.filter(m=>m==='session/prompt').length,1);
});
test('写锁 ACP resume 不支持时仍能识别 load 被占用',async()=>{
  const {result}=await acp('dsh:','session/resume','session/load',conflict,-32603,true);
  assert.equal(result.sessionBusy,true);assert.equal(result.promptSent,false);
});
for(const [desc,details,code] of [['其他会话',conflict.replace('native-123','unrelated'),-32603],['无关内部错误','database locked',-32603],['认证失败',conflict,-32000]])
  test('写锁 ACP 禁止宽泛匹配 '+desc,async()=>assert.ok(!(await acp('dsh:','session/resume','session/resume',details,code)).result.sessionBusy));
