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

test('写锁 旧制作回执丢失只在新指令成功后解除，重启续作和排队都不重放旧任务',async t=>{
  // 可控回执：1 旧制作失败（留下 lost）、2 新指令也失败、3 新指令成功、4 重启前正在干的一轮
  const f=setup(t,(c,n)=>n===1?{ok:false,error:'磁盘写满了',session:null,steps:[]}
    :n===2?{ok:false,error:'网络断了',session:null,steps:[]}
    :n===3?{ok:true,session:replacement,text:'校对结果在第 3 段',steps:[]}:undefined);
  const make='@DeepSeek Harness 请制作一份文字副本，保留水印。';
  f.send(make);await f.quiet();
  assert.equal(f.calls.length,1);
  const lost=f.state.effectRuns?.dsh;
  assert.equal(lost?.status,'lost');
  assert.ok(Number.isInteger(lost.through));
  // 同事 @ 不是老板主动发给本人的新指令：不另开回合，也不解除旧 lost
  f.hub.post(f.room.id,{from:'gpt',text:'@DeepSeek Harness 你再看一眼这个'});
  await f.quiet();
  assert.equal(f.calls.length,1);
  assert.equal(f.state.effectRuns?.dsh,lost);
  // drainWanted 不能越过旧 lost 自动重放旧制作
  const k=f.hub.key(f.room.id,'dsh');
  f.hub.wanted.set(k,{then:[]});f.hub.drainWanted(f.room.id,'dsh');await delay(20);
  assert.equal(f.calls.length,1);
  assert.equal(f.state.effectRuns?.dsh,lost);
  f.hub.wanted.delete(k);
  // 新指令失败：不解除
  f.send('请核对一下上次的校对码。',[],'dsh');await f.quiet();
  assert.equal(f.calls.length,2);
  assert.equal(f.state.effectRuns?.dsh,lost);
  assert.ok(f.calls[1].prompt.includes('请核对一下上次的校对码'));
  assert.doesNotMatch(f.calls[1].prompt,/保留水印/);
  // 老板主动发给本人的新指令成功：只解除对应旧 lost，随原流程落盘，旧制作原文不重放
  f.send('请把校对结果贴出来。',[],'dsh');await f.quiet();
  assert.equal(f.calls.length,3);
  assert.equal(f.state.effectRuns?.dsh,undefined);
  assert.ok(f.calls[2].prompt.includes('请把校对结果贴出来'));
  assert.doesNotMatch(f.calls[2].prompt,/保留水印/);
  assert.equal(new Store().getState(f.room.id).effectRuns?.dsh,undefined);
  assert.equal(f.msgs().filter(m=>m.text===make).length,1);
  assert.ok(f.calls.slice(1).every(c=>!/保留水印/.test(c.prompt)));
  // 解除以后排着的活可以正常开工，旧制作仍然不重放
  f.hub.wanted.set(k,{then:[]});f.hub.drainWanted(f.room.id,'dsh');await delay(20);
  assert.equal(f.hub.wanted.has(k),false);
  assert.equal(f.calls.length,3);
  // 重启续作：重启前正在干的一轮，重新打开后自动接着做（旧 lost 已解除，不再挡住）
  f.send('请继续整理第三段。',[],'dsh');
  await until(()=>f.calls.length===4);
  assert.ok(f.calls[3].prompt.includes('请继续整理第三段'));
  f.hub.restarting=true;
  await f.hub.shutdown();
  const store2=new Store(),calls2=[];
  const hub2=new Hub(store2,{run(a,o){const {promise,resolve}=Promise.withResolvers();
    calls2.push({agent:a,prompt:o.prompt,session:o.session});
    setTimeout(()=>resolve({ok:true,text:'第三段也整理好了',steps:[],session:'dsh:session-3'}),5);
    return {done:promise,kill(){resolve({ok:false,error:'已停止',steps:[]})}}}});
  t.after(()=>hub2.shutdown());
  hub2.noticeInterrupted();
  await until(()=>calls2.length===1);
  assert.match(calls2[0].prompt,/请继续整理第三段/);
  assert.doesNotMatch(calls2[0].prompt,/保留水印|制作一份文字副本/);
  await delay(40);
  assert.equal(calls2.length,1);
  assert.equal(store2.getState(f.room.id).interrupted?.dsh,undefined);
});

function steerSetup(t){
  const store=new Store(),calls=[],steerAnswers=[];
  const original='dsh:session-1',replacement='dsh:session-2';
  const room=store.createRoom({name:'占用重开',cwd:root,members:['dsh','gpt'],collab:false,permission:'project'});
  const state=store.getState(room.id),msgs=()=>store.getMessages(room.id);
  const hub=new Hub(store,{run(a,o){
    const {promise,resolve}=Promise.withResolvers();
    const call={agent:a,prompt:o.prompt,images:o.images,session:o.session,saved:state.sessions[a],steers:[],finish:resolve};
    calls.push(call);
    return {done:promise,
      steer(prompt,images){call.steers.push([prompt,images]);const {promise:p,resolve:r}=Promise.withResolvers();steerAnswers.push(r);return p;},
      kill(){resolve({ok:false,error:'已停止',session:o.session,steps:[]})}};
  }});
  t.after(()=>hub.shutdown());
  state.sessions.dsh=original;store.saveState(room.id);
  return {store,room,state,msgs,hub,calls,steerAnswers,original,replacement,key:hub.key(room.id,'dsh')};
}

test('写锁 插话确定没发出去时同一 run 重开一次，原指令只执行一次，拒收追问按序各一次',async t=>{
  const f=steerSetup(t);
  const first='@DeepSeek Harness 请先整理今天的校对清单。',one='@DeepSeek Harness 另外把水印那一行也核一下。',two='@DeepSeek Harness 还有落款日期。';
  f.hub.postUserMessage(f.room.id,first,[{id:'fixture.png',type:'image/png'}],null,null,null,null,[],'fixture-wx');
  await until(()=>f.calls.length===1);
  assert.equal(f.calls[0].session,f.original);
  const atStart=f.state.cursors.dsh;
  // 别的私聊只给对应的人看：这一轮公开续聊和重开都不能把它带进来
  f.hub.post(f.room.id,{from:'user',dm:'gpt',text:'只给 ChatGPT 的私聊：不要把这段带给别人'});
  f.hub.postUserMessage(f.room.id,one);
  await until(()=>f.calls[0].steers.length===1);
  f.hub.postUserMessage(f.room.id,two);
  await delay(20);
  assert.equal(f.calls[0].steers.length,1,'前一批还在等回执，后一批排队');
  assert.equal(f.state.cursors.dsh,atStart,'插话没收到回执前游标不抢跑');
  f.steerAnswers.shift()(false); // 可控回执：确定没发出去
  await until(()=>f.hub.wanted.has(f.key));
  assert.equal(f.state.cursors.dsh,atStart);
  // 写锁回执到了：匹配原会话、sessionBusy、promptSent:false，且插话确定没发出 → 同一 run 重开一次
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await until(()=>f.calls.length===2);
  assert.equal(f.calls[1].session,null);
  assert.equal(f.calls[1].saved,f.original,'成功之前不换绑定');
  assert.ok(f.calls[1].prompt.includes(first));
  assert.deepEqual(f.calls[1].images,f.calls[0].images,'附件照原样带上');
  assert.doesNotMatch(f.calls[1].prompt,/另外把水印那一行也核一下|还有落款日期/,'拒收的追问不重复塞进原回合');
  assert.ok(!f.calls[1].prompt.includes('只给 ChatGPT 的私聊'),'别人的私聊不混进重开的回合');
  assert.ok(f.msgs().some(m=>m.from==='system'&&/原会话正在另一处打开/.test(m.text)));
  // 重开成功才换绑定；两条被拒的追问按原序各补一次，游标随原流程推进
  f.calls[1].finish({ok:true,session:f.replacement,text:'整理好了',steps:[]});
  await until(()=>f.calls.length===3);
  assert.equal(f.calls[2].saved,f.replacement);
  const follow=f.calls[2].prompt;
  assert.ok(follow.includes(one)&&follow.indexOf(one)<follow.indexOf(two),'拒收的追问按原序一起补上');
  assert.equal(follow.match(/另外把水印那一行也核一下/g).length,1);
  f.calls[2].finish({ok:true,session:f.replacement,text:'都核过了',steps:[]});
  await until(()=>!f.hub.runs.size&&!f.hub.wanted.size);
  assert.equal(f.calls.length,3,'原指令只在重开后执行一次，不再多开一轮');
  assert.equal(f.state.sessions.dsh,f.replacement);
  assert.ok(f.msgs().some(m=>m.from==='dsh'&&m.wechatOrigin==='fixture-wx'),'重开后仍保留微信来源');
  assert.ok(f.msgs().some(m=>m.from==='dsh'&&m.text==='整理好了'));
});

test('写锁 插话已收到后不重开、也不重派已交付内容；回执未定时等落定再重开',async t=>{
  // 收到回执：确实送出去了，不重开；之后也不能把已收到的内容再派一遍
  const f=steerSetup(t);
  const first='@DeepSeek Harness 先按第一版做。',follow='@DeepSeek Harness 再加一行说明。';
  f.hub.postUserMessage(f.room.id,first);
  await until(()=>f.calls.length===1);
  f.hub.postUserMessage(f.room.id,follow);
  await until(()=>f.calls[0].steers.length===1);
  f.steerAnswers.shift()(true);
  await delay(20);
  assert.equal(f.state.cursors.dsh,f.hub.store.getMessages(f.room.id).length-1,'收到了才推进读取进度');
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await delay(80);
  assert.equal(f.calls.length,1,'插话已送出去，不重开原会话');
  assert.equal(f.state.sessions.dsh,f.original);
  f.hub.postUserMessage(f.room.id,'@DeepSeek Harness 再说一句进度。');
  await until(()=>f.calls.length===2);
  assert.ok(f.calls.slice(1).every(c=>!resentAsOrder(c.prompt,first)&&!resentAsOrder(c.prompt,follow)),'已收到的内容不得当成新消息重派');
  f.calls[1].finish({ok:true,session:f.replacement,text:'进度正常',steps:[]});
  await delay(40);
  await f.hub.shutdown();
  // 回执还没到：不抢跑；迟到的明确拒收落定后，同一 run 重开一次（断言要补到迟到回执之后）
  const g=steerSetup(t);
  g.hub.postUserMessage(g.room.id,first);
  await until(()=>g.calls.length===1);
  g.hub.postUserMessage(g.room.id,follow);
  await until(()=>g.calls[0].steers.length===1);
  g.calls[0].finish({ok:false,session:g.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await delay(60);
  assert.equal(g.calls.length,1,'插话回执未定，不抢跑');
  assert.equal(g.state.sessions.dsh,g.original);
  g.steerAnswers.shift()(false);
  await until(()=>g.calls.length===2);
  assert.equal(g.calls[1].session,null,'迟到的明确拒收落定后安全重开');
  assert.ok(g.calls[1].prompt.includes(first));
  g.calls[1].finish({ok:true,session:g.replacement,text:'重开好了',steps:[]});
  await delay(60);
  await g.hub.shutdown();
});

test('写锁 代派和交接都不解除旧制作丢失，正常新指令成功才解除',async t=>{
  const f=setup(t,(c,n)=>n===1?{ok:false,error:'磁盘写满了',session:null,steps:[]}:{ok:true,session:replacement,text:'交接说明和任务回执',steps:[]});
  f.send('@DeepSeek Harness 请制作一份文字副本，保留水印。');await f.quiet();
  const lost=f.state.effectRuns?.dsh;
  assert.equal(lost?.status,'lost');
  // 代派任务成功也不算老板主动发给本人的新指令
  const managed=await f.hub.postManagerTask(f.room.id,'dsh','核对派生任务的校对码','audit-lost',null,false,'make');
  assert.equal(managed.state,'done');
  assert.equal(f.state.effectRuns?.dsh,lost,'代派回合不解除旧制作丢失');
  // 交接回合（换新会话时由 dsh 向 gpt 交代情况）确实处理到老板的新指令，但同样不解除
  f.hub.askBrief(f.room.id,'gpt','dsh');
  f.send('@DeepSeek Harness 请汇报校对进度。');await f.quiet();
  assert.ok(f.calls.some(c=>/换了一个新会话|重新交代/.test(c.prompt)),'交接回合真的跑过');
  assert.equal(f.state.effectRuns?.dsh,lost,'交接回合不解除旧制作丢失');
  // 之后老板正常发给本人的新指令成功，才解除
  f.send('请把校对结果贴出来。',[],'dsh');await f.quiet();
  assert.equal(f.state.effectRuns?.dsh,undefined,'正常新指令成功后才解除');
  assert.doesNotMatch(f.calls.at(-1).prompt,/【本轮用户原话】[^\n]*保留水印/,'旧制作不当作新指令重放');
});

// 后续轮次是否把旧内容当成新消息/历史背景再派（任务背景摘要里的旧目标属于背景，不算重派）
function resentAsOrder(prompt,text){
  const escaped=text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return new RegExp('(?:【本轮用户原话】|【历史背景】)[^\\n]*'+escaped,'u').test(prompt);
}

// R2：写锁与插话回执的可控时序。假运行器每次调用都挂起，插话回执由测试决定。
function r2Phase(t,{steer,members=['dsh','gpt'],collab=false}={}){
  const store=new Store(),calls=[];
  const original='dsh:session-1',replacement='dsh:session-2';
  const room=store.createRoom({name:'R2 竞态',cwd:root,members,collab,permission:'project'});
  const state=store.getState(room.id);
  state.sessions.dsh=original;store.saveState(room.id);
  const hub=new Hub(store,{run(a,o){
    const {promise,resolve}=Promise.withResolvers();
    const call={agent:a,session:o.session,prompt:o.prompt,images:o.images,saved:state.sessions[a],steers:[],finish:resolve,
      approve:()=>o.onApproval?.({title:'执行命令'})};
    calls.push(call);
    const handle={done:promise,kill(){resolve({ok:false,error:'已停止',steps:[],session:o.session})}};
    if(steer)handle.steer=(prompt,images)=>{call.steers.push([prompt,images]);return steer(call,call.steers.length);};
    return handle;
  }});
  t.after(()=>hub.shutdown());
  const settle=async(ms=1000)=>{const end=Date.now()+ms;while(Date.now()<end){if(!hub.runs.size&&!hub.wanted.size&&!hub.permissionAsks?.size)return true;await delay(10);}return false;};
  const finish=(call,text='R2 假回执')=>{try{call.finish({ok:true,text,steps:[],session:replacement});}catch{}};
  return {store,room,state,hub,calls,original,replacement,settle,finish,msgs:()=>store.getMessages(room.id),key:hub.key(room.id,'dsh')};
}

test('R2 插话抛错、拒绝或无返回值是结果不明，不能当成明确拒收去重开',async t=>{
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const follow='@DeepSeek Harness 另外把水印那一行也核一下。';
  const make='@DeepSeek Harness 请制作一份文字副本，保留水印。';
  for(const [name,behavior,text] of [
    ['插话抛错',()=>{throw new Error('插话写入失败');},first],
    ['插话 Promise 拒绝',()=>Promise.reject(new Error('回执失败')),first],
    ['插话无返回值',()=>undefined,first],
    ['制作回合插话抛错',()=>{throw new Error('插话写入失败');},make],
    ['制作回合插话拒绝',()=>Promise.reject(new Error('回执失败')),make],
  ]){
    const f=r2Phase(t,{steer:behavior});
    f.hub.postUserMessage(f.room.id,text);
    await until(()=>f.calls.length===1);
    f.hub.postUserMessage(f.room.id,follow);
    await until(()=>f.calls[0].steers.length===1);
    f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
    await f.settle(900);
    assert.equal(f.calls.length,1,`${name}：结果不明不得重开或重派`);
    assert.equal(f.state.sessions.dsh,f.original,`${name}：不得换绑定`);
    assert.ok(!f.msgs().some(m=>m.from==='system'&&/原会话正在另一处打开/.test(m.text)),`${name}：不得出重开提示`);
    assert.ok(f.calls.every(c=>!c.prompt.includes(follow)),`${name}：结果不明的追问不得重送`);
    if(text===make)assert.equal(f.state.effectRuns?.dsh?.status,'lost',`${name}：制作回合保持丢失、不重放`);
    await delay(40);
    assert.equal(f.calls.length,1,`${name}：后续也不得借原会话重派`);
  }
  // 尝试过插话、但写锁回执缺 promptSent：不能再按「没插话」的缺字段兼容放行去开新会话
  {
    const f=r2Phase(t,{steer:()=>false});
    f.hub.postUserMessage(f.room.id,first);
    await until(()=>f.calls.length===1);
    f.hub.postUserMessage(f.room.id,follow);
    await until(()=>f.calls[0].steers.length===1);
    f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,steps:[],error:'busy'});
    await f.settle(900);
    const later=f.calls.slice(1);
    assert.ok(later.every(c=>c.session!==null),'尝试过插话时缺 promptSent 不得开新会话');
    assert.ok(later.every(c=>!resentAsOrder(c.prompt,first)),'缺 promptSent 时原指令也不得重派');
    assert.equal(f.state.sessions.dsh,f.original,'失败回合本身不换绑定');
    for(const call of later)f.finish(call);
    await f.settle(900);
  }
});

test('R2 写锁先到、插话后明确拒收：等回执落定再安全重开一次，追问随后各一次',async t=>{
  let answer;
  const f=r2Phase(t,{steer:()=>new Promise((resolve)=>{answer=resolve;})});
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const follow='@DeepSeek Harness 另外把水印那一行也核一下。';
  f.hub.postUserMessage(f.room.id,first);
  await until(()=>f.calls.length===1);
  f.hub.postUserMessage(f.room.id,follow);
  await until(()=>f.calls[0].steers.length===1);
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await delay(80);
  assert.equal(f.calls.length,1,'回执未定时不抢跑');
  assert.ok(!f.msgs().some(m=>m.from==='system'&&/出错了|原会话正在另一处打开/.test(m.text)),'未定时不出假失败');
  answer(false); // 迟到的明确拒收
  await until(()=>f.calls.length===2);
  assert.equal(f.calls[1].session,null,'同一 run 用新会话重开');
  assert.ok(f.calls[1].prompt.includes(first),'原指令先执行');
  assert.doesNotMatch(f.calls[1].prompt,/另外把水印那一行也核一下/,'确认前不把追问塞进原回合');
  f.calls[1].finish({ok:true,session:f.replacement,text:'整理好了',steps:[]});
  await until(()=>f.calls.length===3);
  assert.ok(f.calls[2].prompt.includes(follow),'明确拒收的追问重开后按序补一次');
  assert.equal(f.calls[2].prompt.match(/另外把水印那一行也核一下/g).length,1);
  f.calls[2].finish({ok:true,session:f.replacement,text:'都核过了',steps:[]});
  await f.settle(1200);
  assert.equal(f.calls.length,3,'不再多开');
  assert.equal(f.state.sessions.dsh,f.replacement);
});

test('R2 同步拒收加排队追问遇写锁：落定后同一 run 重开，原指令在前、两条追问各一次',async t=>{
  const f=r2Phase(t,{steer:()=>false});
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const one='@DeepSeek Harness 另外把水印那一行也核一下。';
  const two='@DeepSeek Harness 还有落款日期。';
  f.hub.postUserMessage(f.room.id,first);
  f.hub.postUserMessage(f.room.id,one);
  f.hub.postUserMessage(f.room.id,two);
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await until(()=>f.calls.length===2);
  assert.equal(f.calls[1].session,null,'落定后重开原 run');
  assert.ok(f.calls[1].prompt.includes(first));
  assert.doesNotMatch(f.calls[1].prompt,/另外把水印那一行也核一下|还有落款日期/,'没确认的追问不塞原回合');
  assert.ok(!f.msgs().some(m=>m.from==='system'&&/出错了/.test(m.text)),'不出现假失败');
  f.calls[1].finish({ok:true,session:f.replacement,text:'整理好了',steps:[]});
  await until(()=>f.calls.length===3);
  const follow=f.calls[2].prompt;
  assert.ok(follow.includes(one)&&follow.indexOf(one)<follow.indexOf(two),'被拒的两条追问按序一起补上');
  assert.equal(follow.match(/另外把水印那一行也核一下/g).length,1);
  assert.equal(follow.match(/还有落款日期/g).length,1);
  f.calls[2].finish({ok:true,session:f.replacement,text:'都核过了',steps:[]});
  await f.settle(1200);
  assert.equal(f.calls.length,3);
  // 制作回合也一样：确认都没发出去才重开，不能误留 lost，也不重放两次
  const make='@DeepSeek Harness 请制作一份文字副本，保留水印。';
  const g=r2Phase(t,{steer:()=>false});
  g.hub.postUserMessage(g.room.id,make);
  g.hub.postUserMessage(g.room.id,one);
  g.calls[0].finish({ok:false,session:g.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await until(()=>g.calls.length===2);
  assert.equal(g.calls[1].session,null,'制作回合也安全重开');
  assert.ok(g.calls[1].prompt.includes(make),'原制作指令先执行');
  assert.ok(!g.msgs().some(m=>m.from==='system'&&/出错了/.test(m.text)),'制作回合也不出假失败');
  g.calls[1].finish({ok:true,session:g.replacement,text:'副本做好了',steps:[]});
  await until(()=>g.calls.length===3);
  g.calls[2].finish({ok:true,session:g.replacement,text:'水印核过了',steps:[]});
  await g.settle(1200);
  assert.equal(g.state.effectRuns?.dsh,undefined,'成功后不留下 lost');
  assert.equal(g.msgs().filter(m=>m.text===make).length,1,'制作指令只落一次');
});

test('R2 写锁后等待回执期间被停止：停止优先，不重开也不补派原因不明的追问',async t=>{
  let answer;
  const f=r2Phase(t,{steer:()=>new Promise((resolve)=>{answer=resolve;})});
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const follow='@DeepSeek Harness 另外把水印那一行也核一下。';
  f.hub.postUserMessage(f.room.id,first);
  await until(()=>f.calls.length===1);
  f.hub.postUserMessage(f.room.id,follow);
  await until(()=>f.calls[0].steers.length===1);
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await delay(80);
  f.hub.stop(f.room.id,'dsh');
  answer(false);
  await f.settle(900);
  assert.equal(f.calls.length,1,'停止以后不重开');
  assert.equal(f.state.sessions.dsh,f.original);
  assert.ok(f.msgs().some(m=>m.from==='system'&&/已停止/.test(m.text)),'按停止收尾，而不是假装失败');
  await delay(40);
  assert.equal(f.calls.length,1,'不补派原因不明的追问');
});

test('R2 写锁已发提示词、已请求权限、已收一批插话又拒收时，等待队列不得重派旧指令',async t=>{
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const follow='@DeepSeek Harness 另外把水印那一行也核一下。';
  const probe='@DeepSeek Harness 顺便说下现在的进度。';
  const check=async(f,label)=>{
    await delay(80);
    f.hub.postUserMessage(f.room.id,probe);
    await until(()=>f.calls.length>1);
    await delay(60);
    const later=f.calls.slice(1);
    assert.ok(later.every(c=>!resentAsOrder(c.prompt,first)),`${label}：已交付/执行不明的原指令不得再派`);
    assert.ok(later.every(c=>c.session!==null),`${label}：不得换新会话重派旧内容`);
    for(const call of later)f.finish(call);
    await f.settle(1500);
    assert.ok(f.calls.slice(1).every(c=>!resentAsOrder(c.prompt,first)),`${label}：之后也不得重派原指令`);
  };
  // (a) 写锁显示已发过提示词
  {
    const f=r2Phase(t,{steer:()=>false});
    f.hub.postUserMessage(f.room.id,first);
    await until(()=>f.calls.length===1);
    f.hub.postUserMessage(f.room.id,follow);
    await until(()=>f.calls[0].steers.length===1);
    f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:true,steps:[],error:'busy'});
    await check(f,'已发提示词');
  }
  // (b) 写锁前已经申请过权限
  {
    const f=r2Phase(t,{steer:()=>false});
    f.hub.postUserMessage(f.room.id,first);
    await until(()=>f.calls.length===1);
    f.hub.postUserMessage(f.room.id,follow);
    await until(()=>f.calls[0].steers.length===1);
    const asking=f.calls[0].approve();
    assert.ok(asking&&typeof asking.then==='function','假运行器要真的发出权限请求');
    f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
    await check(f,'已请求权限');
  }
  // (a2) 写锁已发过提示词、而且这一轮没有可插话的通道（排队项来自普通等待队列）
  {
    const f=r2Phase(t,{});
    f.hub.postUserMessage(f.room.id,first);
    await until(()=>f.calls.length===1);
    f.hub.postUserMessage(f.room.id,follow); // 不能插话：排队
    await delay(20);
    f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:true,steps:[],error:'busy'});
    await check(f,'已发提示词且不能插话');
  }
  // (c) 先接受一批插话，又拒收下一批：按同一个句柄的插话次数驱动，先真后假
  {
    const outcomes=[];
    const f=r2Phase(t,{steer:(call)=>{const accepted=call.steers.length===1;outcomes.push(accepted);return accepted;}});
    const one='@DeepSeek Harness 另外把水印那一行也核一下。';
    const two='@DeepSeek Harness 还有落款日期。';
    f.hub.postUserMessage(f.room.id,first);
    await until(()=>f.calls.length===1);
    f.hub.postUserMessage(f.room.id,one);
    f.hub.postUserMessage(f.room.id,two);
    await until(()=>f.calls[0].steers.length===2);
    assert.deepEqual(outcomes,[true,false],'同一轮先接受一批、再拒收下一批');
    assert.equal(f.state.cursors.dsh,1,'接受的插话才推进读取进度');
    f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:true,steps:[],error:'busy'});
    await delay(80);
    f.hub.postUserMessage(f.room.id,probe);
    await until(()=>f.calls.length>1);
    await delay(60);
    const later=f.calls.slice(1);
    assert.ok(later.every(c=>!resentAsOrder(c.prompt,first)),'已接受插话后不得重派原指令');
    assert.ok(later.every(c=>!resentAsOrder(c.prompt,one)),'已接受的插话不得重派');
    assert.ok(later.filter(c=>resentAsOrder(c.prompt,two)).length===1,'明确拒收的追问恰好补一次');
    for(const call of later)f.finish(call);
    await f.settle(1500);
    assert.equal(f.calls.reduce((n,c)=>n+(resentAsOrder(c.prompt,two)?1:0),0),1,'第二批全程恰好补一次');
    assert.ok(f.calls.slice(1).every(c=>!resentAsOrder(c.prompt,first)&&!resentAsOrder(c.prompt,one)),'之后也不得重派已交付内容');
  }
});

test('R2 lost 按实际收件人判断，私聊窗口点名别人不算解锁本人',async t=>{
  const make='@DeepSeek Harness 请制作一份文字副本，保留水印。';
  const follow='@DeepSeek Harness 你再看一眼这个。';
  // 1) 在 dsh 的私聊窗口只点名 ChatGPT：同事接力 @dsh 不得解锁 dsh 的旧制作记录
  {
    const f=r2Phase(t,{steer:()=>false,collab:true});
    f.hub.postUserMessage(f.room.id,make);
    await until(()=>f.calls.length===1);
    f.calls[0].finish({ok:false,error:'假磁盘满了',session:null,steps:[]});
    await f.settle(900);
    const lost=f.state.effectRuns?.dsh;
    assert.equal(lost?.status,'lost');
    f.hub.postUserMessage(f.room.id,'@ChatGPT 请核对一下这段。',[],'dsh');
    await until(()=>f.calls.length===2);
    f.calls[1].finish({ok:true,text:'已经交回',steps:[],session:f.replacement});
    await f.settle(900);
    f.hub.post(f.room.id,{from:'gpt',text:follow}); // 同事接力 @dsh
    f.hub.wake(f.room.id,'dsh');
    await delay(120);
    assert.equal(f.calls.length,2,'同事 @dsh 不能把别人私聊窗口里的点名当成给他的新指令');
    assert.equal(f.state.effectRuns?.dsh,lost,'别人的私聊窗口点名不得解锁 dsh 的旧记录');
    // 之后老板真的在群里点名 dsh，成功后才解除
    f.hub.postUserMessage(f.room.id,'@DeepSeek Harness 请把校对结果贴出来。');
    await until(()=>f.calls.length===3);
    assert.ok(f.calls[2].prompt.includes('请把校对结果贴出来'));
    f.calls[2].finish({ok:true,text:'贴出来了',steps:[],session:f.replacement});
    await f.settle(900);
    assert.equal(f.state.effectRuns?.dsh,undefined,'老板明确点名本人的新指令成功后才解除');
  }
  // 2) 反过来：在 ChatGPT 的私聊窗口里明确点名 dsh，普通指令必须能到达 dsh
  {
    const f=r2Phase(t,{steer:()=>false});
    f.hub.postUserMessage(f.room.id,make);
    await until(()=>f.calls.length===1);
    f.calls[0].finish({ok:false,error:'假磁盘满了',session:null,steps:[]});
    await f.settle(900);
    assert.equal(f.state.effectRuns?.dsh?.status,'lost');
    f.hub.postUserMessage(f.room.id,'@DeepSeek Harness 请把校对结果贴出来。',[],'gpt');
    await until(()=>f.calls.length===2);
    assert.ok(f.calls[1].prompt.includes('请把校对结果贴出来'),'在别人私聊窗口明确点名 dsh 的指令要能到达 dsh');
    f.calls[1].finish({ok:true,text:'贴出来了',steps:[],session:f.replacement});
    await f.settle(900);
    assert.equal(f.state.effectRuns?.dsh,undefined,'明确点名 dsh 的新指令成功后才解除');
    assert.ok(f.msgs().some(m=>m.from==='dsh'&&m.dm==='gpt'),'回复仍回到点名时所在的私人窗口');
  }
  // 3) 兼容没有 to 的旧私聊：dm 就是收件人
  {
    const f=r2Phase(t,{steer:()=>false});
    f.hub.postUserMessage(f.room.id,make);
    await until(()=>f.calls.length===1);
    f.calls[0].finish({ok:false,error:'假磁盘满了',session:null,steps:[]});
    await f.settle(900);
    assert.equal(f.state.effectRuns?.dsh?.status,'lost');
    f.hub.post(f.room.id,{from:'user',dm:'dsh',text:'请把校对结果贴出来。'});
    f.hub.wake(f.room.id,'dsh');
    await until(()=>f.calls.length===2);
    f.calls[1].finish({ok:true,text:'贴出来了',steps:[],session:f.replacement});
    await f.settle(900);
    assert.equal(f.state.effectRuns?.dsh,undefined,'无 to 的旧私聊按 dm 认收件人');
  }
});

test('R3 换新后的会话再失败时，等待队列不得把同一老板指令当本轮任务重派',async t=>{
  const f=r2Phase(t,{steer:()=>false});
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const follow='@DeepSeek Harness 另外把水印那一行也核一下。';
  f.hub.postUserMessage(f.room.id,first);
  await until(()=>f.calls.length===1);
  f.hub.postUserMessage(f.room.id,follow); // 明确拒收的追问
  await until(()=>f.calls[0].steers.length===1);
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await until(()=>f.calls.length===2);
  assert.equal(f.calls[1].session,null,'写锁后先安全换新');
  assert.equal(f.state.sessions.dsh,f.original,'换新成功前保留原会话绑定');
  // 新会话已发提示词、已有执行迹象后失败
  f.calls[1].finish({ok:false,session:null,promptSent:true,steps:[{kind:'say',text:'做了一半'}],error:'新会话也失败'});
  await until(()=>f.calls.length===3);
  const next=f.calls[2];
  assert.ok(!resentAsOrder(next.prompt,first),'同一老板指令不得作为这一轮任务重派');
  assert.ok(resentAsOrder(next.prompt,follow),'未送达的新请求仍要保留并按序补一次');
  assert.equal(f.state.sessions.dsh,f.original,'换新未成功，绑定仍是原会话');
  f.finish(next);
  await f.settle(1500);
  assert.equal(f.calls.length,3,'原指令最多安全换新一次');
  const disk=new Store();
  assert.ok(disk.getState(f.room.id).cursors.dsh>=1,'补送后读取进度越过这条追问');
  // 新会话改为「已申请权限」后失败，同样不得把同一老板指令重派
  {
    const g=r2Phase(t,{steer:()=>false});
    const first2='@DeepSeek Harness 请核对一下第三段的标点。';
    const follow2='@DeepSeek Harness 另外把页脚也看一下。';
    g.hub.postUserMessage(g.room.id,first2);
    await until(()=>g.calls.length===1);
    g.hub.postUserMessage(g.room.id,follow2);
    await until(()=>g.calls[0].steers.length===1);
    g.calls[0].finish({ok:false,session:g.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
    await until(()=>g.calls.length===2);
    assert.equal(g.calls[1].session,null,'先安全换新');
    const asking=g.calls[1].approve();
    assert.ok(asking&&typeof asking.then==='function','换新后的会话发出权限请求');
    g.calls[1].finish({ok:false,session:null,steps:[],error:'换新后失败'});
    await until(()=>g.calls.length===3);
    const next=g.calls[2];
    assert.ok(!resentAsOrder(next.prompt,first2),'已请求权限后失败，同一老板指令不得重派');
    assert.ok(resentAsOrder(next.prompt,follow2),'未送达的新请求仍要保留');
    assert.equal(g.state.sessions.dsh,g.original,'换新未成功，绑定仍是原会话');
    g.finish(next);
    await g.settle(1500);
  }
});

test('R3 一批结果不明、二批只排队：写锁失败只消费不明的一批，第二批按序补一次',async t=>{
  let rejectFirst;
  const f=r2Phase(t,{steer:(call)=>call.steers.length===1
    ? new Promise((_,reject)=>{rejectFirst=reject;})
    : false});
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const one='@DeepSeek Harness 另外把水印那一行也核一下。';
  const two='@DeepSeek Harness 还有落款日期。';
  f.hub.postUserMessage(f.room.id,first);
  await until(()=>f.calls.length===1);
  f.hub.postUserMessage(f.room.id,one);
  await until(()=>f.calls[0].steers.length===1);
  f.hub.postUserMessage(f.room.id,two); // 只排队，尚未调用
  await delay(10);
  rejectFirst(new Error('回执失败')); // 第一批结果不明
  await delay(50);
  assert.equal(f.calls[0].steers.length,1,'第二批只排队时不得调用旧句柄');
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  // 写锁失败后会唤醒补送未被消费的第二批：说明消费水位没有越过它
  await until(()=>f.calls.length===2);
  const later=f.calls[1];
  assert.ok(resentAsOrder(later.prompt,two),'第二批在之后的轮次按序补一次');
  assert.ok(!resentAsOrder(later.prompt,one),'结果不明的第一批不重派');
  assert.ok(!resentAsOrder(later.prompt,first),'原指令不重派');
  f.finish(later);
  await f.settle(1500);
  const disk=new Store();
  assert.ok(disk.getState(f.room.id).cursors.dsh>=2,'重读磁盘后读取进度越过第二批');
  assert.equal(f.calls.length,2);
});

test('R3 主回合成功时不自动重发回执不明的第一批',async t=>{
  const f=r2Phase(t,{steer:()=>Promise.reject(new Error('回执失败'))});
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const follow='@DeepSeek Harness 另外把水印那一行也核一下。';
  f.hub.postUserMessage(f.room.id,first);
  await until(()=>f.calls.length===1);
  f.hub.postUserMessage(f.room.id,follow);
  await until(()=>f.calls[0].steers.length===1);
  await delay(40);
  f.calls[0].finish({ok:true,text:'原任务完成',steps:[],session:f.replacement});
  await delay(150);
  assert.equal(f.calls.length,1,'回执不明的插话不得自动开新轮重发');
  assert.ok(f.msgs().some(m=>m.from==='dsh'&&m.text==='原任务完成'));
  f.hub.postUserMessage(f.room.id,'@DeepSeek Harness 说下进度。');
  await until(()=>f.calls.length===2);
  assert.ok(!resentAsOrder(f.calls[1].prompt,follow),'回执不明的插话不得作为新消息重派');
  assert.ok(resentAsOrder(f.calls[1].prompt,'说下进度'));
  f.finish(f.calls[1]);
  await f.settle(1500);
});

test('R3 写锁等待超时后迟到的回执不能让第二批再碰旧句柄',async t=>{
  let answerFirst;
  const f=r2Phase(t,{steer:(call)=>call.steers.length===1
    ? new Promise((resolve)=>{answerFirst=resolve;})
    : false});
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const one='@DeepSeek Harness 另外把水印那一行也核一下。';
  const two='@DeepSeek Harness 还有落款日期。';
  f.hub.postUserMessage(f.room.id,first);
  await until(()=>f.calls.length===1);
  f.hub.postUserMessage(f.room.id,one);
  await until(()=>f.calls[0].steers.length===1);
  f.hub.postUserMessage(f.room.id,two);
  await delay(10);
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:false,steps:[],error:'busy'});
  await delay(1400); // 等待有界：超过等待上限，按结果不明收尾
  assert.equal(f.calls[0].steers.length,1,'等待期间第二批不得调用旧句柄');
  answerFirst(false); // 合法迟到回执
  await delay(100);
  assert.equal(f.calls[0].steers.length,1,'超时收尾后迟到的回执不能让第二批再调用旧句柄');
  assert.equal(f.state.sessions.dsh,f.original);
  await f.settle(1500);
});

test('R3 停止后迟到的回执不能让第二批再碰旧句柄',async t=>{
  let answerFirst;
  const f=r2Phase(t,{steer:(call)=>call.steers.length===1
    ? new Promise((resolve)=>{answerFirst=resolve;})
    : false});
  const first='@DeepSeek Harness 请先整理今天的校对清单。';
  const one='@DeepSeek Harness 另外把水印那一行也核一下。';
  const two='@DeepSeek Harness 还有落款日期。';
  f.hub.postUserMessage(f.room.id,first);
  await until(()=>f.calls.length===1);
  f.hub.postUserMessage(f.room.id,one);
  await until(()=>f.calls[0].steers.length===1);
  f.hub.postUserMessage(f.room.id,two);
  await delay(10);
  f.hub.stop(f.room.id,'dsh');
  await delay(30);
  answerFirst(false); // 停止后迟到的回执
  await delay(100);
  assert.equal(f.calls[0].steers.length,1,'停止后第二批不得再调用旧句柄');
  assert.equal(f.state.sessions.dsh,f.original);
  assert.ok(f.msgs().some(m=>m.from==='system'&&/已停止/.test(m.text)));
  await f.settle(1500);
});

test('R3 代派遇写锁失败不得推进成员公开游标，重读后公开消息仍送达一次',async t=>{
  const f=r2Phase(t,{steer:()=>false});
  f.hub.post(f.room.id,{from:'user',text:'公开消息序号零，之后要读一次。',to:['gpt']});
  const task=f.hub.postManagerTask(f.room.id,'dsh','代派任务：整理校对表','r3-task-1',null,false);
  await until(()=>f.calls.length===1);
  assert.equal(f.calls[0].session,f.original);
  assert.ok(String(f.calls[0].prompt).includes('整理校对表'),'代派这一轮只收到派单');
  f.calls[0].finish({ok:false,session:f.original,sessionBusy:true,promptSent:true,steps:[],error:'busy'});
  await Promise.resolve(task).catch(()=>{});
  await f.settle(1200);
  const disk=new Store();
  assert.equal(disk.getState(f.room.id).cursors.dsh,-1,'代派失败不得推进成员公开游标');
  assert.ok(!disk.getMessages(f.room.id).some(m=>m.from==='dsh'),'代派失败不得重派代派任务');
  const before=f.calls.length;
  f.hub.wake(f.room.id,'dsh'); // 重读后唤醒
  await until(()=>f.calls.length>before);
  const next=f.calls.at(-1);
  assert.ok(resentAsOrder(next.prompt,'公开消息序号零'),'公开消息仍应作为本轮新消息送达一次');
  assert.ok(!String(next.prompt).includes('整理校对表'),'代派任务不得重派');
  f.finish(next);
  await f.settle(1500);
});

// 真实适配器在普通传输错误时不会补写 promptSent。按送到传输层的本轮原话计数。
for (const route of ['resume','load','fallback']) test('0-A1 换新已写入后失败不重派，拒收的同事请求仍到达 · '+route, async t=>{
  const store=new Store(), prompts=[], launches=[];
  const room=store.createRoom({name:'换新回传',cwd:root,members:['dsh','gpt'],collab:true,permission:'project'});
  const state=store.getState(room.id);
  state.sessions.dsh='dsh:native-123';
  store.saveState(room.id);
  let unlock;
  const hub=new Hub(store,{run(agent,opts){
    const attempt=launches.push(opts.session);
    return runAcp(opts,{bin:'fake',args:[],name:'离线成员',prefix:'dsh:',resumeMethod:route==='load'?'session/load':'session/resume',
      spawnJsonl(bin,args,{onEvent}){
        const proc=Promise.withResolvers();
        const end=()=>proc.resolve({});
        return {done:proc.promise,kill:end,end,write(line){
          const q=JSON.parse(line);
          const emit=body=>queueMicrotask(()=>onEvent({id:q.id,...body}));
          if(q.method==='initialize') emit({result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
          else if(q.method==='session/resume'&&route==='fallback') emit({error:{code:-32601,message:'unsupported'}});
          else if(attempt===1 && ['session/resume','session/load'].includes(q.method))
            unlock=()=>emit({error:{code:-32603,message:'Internal error',data:{details:conflict}}});
          else if(q.method==='session/prompt'){
            prompts.push(q.params.prompt.map(part=>part.text||'').join('\n'));
            if(attempt===2) emit({error:{code:-32603,message:'模拟传输中断'}});
            else emit({result:{stopReason:'end_turn'}});
          }else emit({result:{sessionId:q.params.sessionId || 'session-new'}});
          return true;
        }};
      }});
  }});
  t.after(()=>hub.shutdown());
  hub.postUserMessage(room.id,'@DeepSeek Harness 校验原稿甲619。');
  await until(()=>unlock);
  hub.post(room.id,{from:'gpt',text:'@DeepSeek Harness 核对乙782的另一项。'});
  hub.wake(room.id,'dsh');
  await until(()=>hub.wanted.has(hub.key(room.id,'dsh')));
  unlock();
  await until(()=>!hub.runs.size&&!hub.wanted.size);
  assert.deepEqual(launches,['dsh:native-123',null,'dsh:native-123']);
  assert.equal(prompts.length,2);
  assert.match(prompts[0],/【本轮用户原话】[^\n]*甲619/);
  assert.doesNotMatch(prompts[0],/乙782/);
  assert.doesNotMatch(prompts[1],/【本轮用户原话】[^\n]*甲619/);
  assert.match(prompts[1],/乙782/);
  assert.ok(new Store().getState(room.id).cursors.dsh>=1);
});

for (const mode of ['成功','收到','拒绝回执','明确未发','超时']) test('0-A2 结束后封住旧句柄，逐批结算 · '+mode, async t=>{
  const ack=Promise.withResolvers();
  const f=r2Phase(t,{steer:(_c,n)=>n===1?ack.promise:false,collab:true});
  const send=text=>f.hub.postUserMessage(f.room.id,'@DeepSeek Harness '+text);
  send('核对甲361。');
  const run=f.hub.runs.get(f.key), first=f.calls[0];
  send('再核对乙472。');
  await until(()=>first.steers.length===1);
  send('还有丙583。');
  assert.equal(run.steerPending,2);
  if(mode==='成功')f.finish(first);
  else first.finish({ok:false,session:f.original,promptSent:true,error:'连接中断',steps:[]});
  await until(()=>run.resultReady);
  if(mode==='超时')await until(()=>f.calls.length>1);
  if(mode==='拒绝回执')ack.reject(Error('连接已断'));
  else ack.resolve(mode!=='明确未发' && mode!=='超时');
  await run.steerChain;
  await until(()=>f.calls.length>1);
  assert.equal(first.steers.length,1,'排队批次不能交给已经结束的句柄');
  const next=f.calls[1];
  assert.equal(resentAsOrder(next.prompt,'甲361'),false);
  assert.equal(resentAsOrder(next.prompt,'乙472'),mode==='明确未发');
  assert.ok(resentAsOrder(next.prompt,'丙583'));
  if(mode==='明确未发')assert.ok(next.prompt.indexOf('乙472')<next.prompt.indexOf('丙583'));
  const lastInput=f.msgs().at(-1);
  assert.equal(lastInput.seq,3,'三条用户消息后，上一轮的回复或报错已落盘');
  assert.equal(lastInput.from,mode==='成功'?'dsh':'system');
  f.finish(next);
  assert.ok(await f.settle());
  assert.equal(f.calls.length,2);
  assert.equal(new Store().getState(f.room.id).cursors.dsh,lastInput.seq);
});

for(const sent of [true,undefined,false])test('0-A2 插话先拒收，原回合随后失败 · '+String(sent),async t=>{
  const f=r2Phase(t,{steer:()=>false});
  f.hub.postUserMessage(f.room.id,'@DeepSeek Harness 核对原始甲861。');
  const run=f.hub.runs.get(f.key);
  f.hub.postUserMessage(f.room.id,'@DeepSeek Harness 另核对乙972。');
  await run.steerChain;
  f.calls[0].finish({ok:false,session:f.original,error:'模拟传输中断',steps:[],
    ...(sent!==undefined && {promptSent:sent})});
  await until(()=>f.calls.length===2);
  assert.equal(resentAsOrder(f.calls[1].prompt,'原始甲861'),sent===false);
  assert.ok(resentAsOrder(f.calls[1].prompt,'乙972'));
  f.finish(f.calls[1]);
  assert.ok(await f.settle());
  assert.equal(f.calls.length,2);
});

for(const kind of ['他人的指令','同事陈述','系统点名','私信他人','本人追问','同事接力'])test('0-A3 写锁后按实际收件人唤醒 · '+kind,async t=>{
  const f=r2Phase(t,{collab:true,steer:()=>false});
  const post=m=>f.hub.post(f.room.id,m);
  f.hub.postUserMessage(f.room.id,'@DeepSeek Harness 核对甲413。');
  const run=f.hub.runs.get(f.key);
  if(kind==='他人的指令')f.hub.postUserMessage(f.room.id,'@ChatGPT 请你核对乙524。');
  if(kind==='同事陈述')post({from:'gpt',text:'乙524 已检查。'});
  if(kind==='系统点名')post({from:'system',text:'@DeepSeek Harness 状态变化乙524。'});
  if(kind==='私信他人')post({from:'user',dm:'gpt',to:['gpt'],text:'请核对乙524。'});
  if(kind==='本人追问')f.hub.postUserMessage(f.room.id,'@DeepSeek Harness 再核对乙524。');
  if(kind==='同事接力'){
    post({from:'gpt',text:'@DeepSeek Harness 请帮我核对乙524。'});
    f.hub.wake(f.room.id,'dsh');
  }
  await run.steerChain;
  f.calls[0].finish({...locked,promptSent:true});
  await until(()=>f.hub.runs.get(f.key)!==run);
  const next=f.calls.filter(c=>c.agent==='dsh').slice(1);
  const targeted=['本人追问','同事接力'].includes(kind);
  assert.equal(next.length,targeted?1:0);
  if(targeted){
    assert.ok(next[0].prompt.includes('乙524'));
    assert.ok(!resentAsOrder(next[0].prompt,'甲413'));
    f.finish(next[0]);
  }
  for(const c of f.calls.filter(c=>c.agent==='gpt'))f.finish(c);
  assert.ok(await f.settle());
  assert.equal(f.calls.filter(c=>c.agent==='dsh').length,targeted?2:1);
});
