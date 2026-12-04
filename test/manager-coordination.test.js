import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'clawchat-coordination-'));
process.env.CLAWCHAT_HOME=path.join(tmp,'account');test.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {Store}=await import('../lib/store.js'),{Hub}=await import('../lib/hub.js'),{ManagerBot}=await import('../lib/manager-bot.js');
const {CoordinationMemory}=await import('../lib/manager-memory.js'),{workInstructions,makeWork,ownerUpdate,publicGoalMessage,updateWorkStep}=await import('../lib/room-work.js');
const {citedOnly,decisionTail}=await import('../lib/manager-language.js'),{groupUnderstanding,proposalChoice,scopedMessages}=await import('../lib/manager-context.js');
const {reviewCondition,requiresVisual,memberQuestion}=await import('../lib/manager-routing.js');
const pause=ms=>new Promise(r=>setTimeout(r,ms)),wait=async fn=>{for(let i=0;i<320;i++){if(fn())return;await pause(8);}assert.fail('等待状态超时');};
function setup(model=()=>({actions:[{type:'reply',text:'已登记。'}]}),worker=()=>({ok:true,text:'已回答。'})){
  const st=new Store(),h=new Hub(st,{run:(a,p)=>({done:Promise.resolve(worker(a,p)).then(r=>({steps:[],...r})),kill(){}})});
  const room=st.createRoom({name:'山川图册'+Math.random().toString(36).slice(2,8),members:['gpt','gemini','deepseek'],permission:'project',cwd:fs.mkdtempSync(path.join(tmp,'project-'))});
  const m=new ManagerBot({store:st,hub:h,load:()=>null,save(){},run:(a,p)=>({done:Promise.resolve(model(JSON.parse(p.prompt),p.systemPrompt)).then(x=>({ok:true,text:typeof x==='string'?x:JSON.stringify(x)})),kill(){}})});
  m.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read:true,assign:true,stop:true}]});
  return {m,h,st,room,close:()=>{m.close();h.shutdown();}};
}
test('同群的三句独立改口按消息序号写入，后一条模型回复即使先就绪也不能越过前一条', async t => {
  const texts = ['再靠左一点', '再暖一点', '字数再少一点'];
  const fields = ['composition', 'visual', 'length'];
  const replies = texts.map(() => Promise.withResolvers());
  const calls = [];
  let inFlight = 0, peak = 0;
  const f = setup(async data => {
    const index = texts.indexOf(data.本轮原话);
    calls.push({ index, version: data.当前事项[0].version });
    peak = Math.max(peak, ++inFlight);
    await replies[index].promise;
    inFlight--;
    return { kind: 'amend', workId: data.引用事项, field: fields[index], quote: texts[index], replace: true };
  });
  t.after(f.close);
  const w = makeWork(f.st, f.h, f.room, {group:true, source:'邀请函', sourceId:'seed'});
  // 同一批事件以 3、1、2 的顺序到达，数据库序号仍是 1、2、3。
  const messages = texts.map(text => f.st.appendMessage(f.room.id, {from:'user', text}));
  for (const i of [2, 0, 1]) f.h.publishMessage(f.room.id, messages[i]);
  await wait(() => calls.length > 0);
  replies[2].resolve();
  replies[1].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{index:0, version:w.version}]);
  replies[0].resolve();
  await wait(() => !f.m.groupQueues.has(f.room.id));
  const state = f.st.getState(f.room.id);
  assert.equal(peak, 1);
  assert.deepEqual(calls.map(c => c.version), [w.version, w.version+1, w.version+2]);
  assert.deepEqual(state.roomWorks[0].requirements.map(n => n.text), texts);
  assert.deepEqual(state.coordinationDecisions.map(d => [d.seq, d.version]),
    messages.map((m, i) => [m.seq, w.version+i+1]));
});

test('另一群可以先完成，关闭后排队消息和迟到的结果都不写入', async t => {
  const slow = Promise.withResolvers(), calls = [];
  const f = setup(async data => {
    calls.push(data.本轮原话);
    if (data.本轮原话 === '再靠左一点') await slow.promise;
    return {kind:'amend', workId:data.引用事项, field:'visual', quote:data.本轮原话};
  });
  t.after(f.close);
  const other = f.st.createRoom({name:'另一个图册', members:['gpt','gemini'], cwd:f.room.cwd});
  f.m.configure({enabled:true, agent:'gpt', grants:[f.room,other].map(r => ({roomId:r.id,read:true,assign:true,stop:false}))});
  for (const r of [f.room,other]) makeWork(f.st,f.h,r,{group:true,source:'图册',sourceId:'seed'});
  const post = (r, text) => f.h.post(r.id, {from:'user', text});
  post(f.room, '再靠左一点');
  post(f.room, '字数再少一点');
  post(other, '再暖一点');
  await wait(() => f.st.getState(other.id).coordinationDecisions?.length === 1);
  f.m.close();
  slow.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.m.groupQueues.size, 0);
  assert.deepEqual(calls, ['再靠左一点','再暖一点']);
  assert.equal(f.st.getState(f.room.id).coordinationDecisions?.length || 0, 0);
});

test('明确指令立即生效，较早的隐含改口只补自己的字段且不能覆盖后来同字段决定', async t => {
  for (const [next, keep] of [['画幅改成4:3，暂停回传', true], ['构图改为靠右', false], ['构图右上角保留标志', true]]) {
    const gate = Promise.withResolvers();
    let reading = false;
    const f = setup(async data => {
      reading = true;
      await gate.promise;
      return {kind:'amend', workId:data.引用事项, field:'composition', quote:data.本轮原话, replace:true};
    });
    t.after(f.close);
    makeWork(f.st,f.h,f.room,{group:true,source:'邀请函',sourceId:'seed'});
    f.h.postUserMessage(f.room.id, '再靠左一点');
    await wait(() => reading);
    f.h.postUserMessage(f.room.id, next);
    const before = f.st.getState(f.room.id).roomWorks[0];
    if (next.includes('暂停回传')) assert.equal(before.allowReturn, false);
    gate.resolve();
    await wait(() => !f.m.groupQueues.has(f.room.id));
    const after = f.st.getState(f.room.id).roomWorks[0];
    assert.equal(after.lastSource, before.lastSource);
    assert.equal(after.lastSeq, before.lastSeq);
    assert.equal(after.requirements.some(n => n.text === '再靠左一点'), keep);
    assert.ok(after.requirements.some(n => next.includes(n.text)));
    if (next.includes('暂停回传')) assert.equal(after.allowReturn, false);
  }
});

test('补记较早的构图要求后，后来明确派给成员且尚未开工的步骤沿用新版', async t => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const f = setup(async data => {
    started.resolve();
    await gate.promise;
    return {kind:'amend', workId:data.引用事项, field:'composition', quote:data.本轮原话, replace:true};
  });
  t.after(f.close);
  makeWork(f.st,f.h,f.room,{group:true,source:'邀请函',sourceId:'seed'});
  f.h.postUserMessage(f.room.id,'再靠左一点');
  await started.promise;
  const later = f.h.post(f.room.id,{from:'user',to:['gpt'],text:'画幅改成4:3，现在开始制作。'});
  publicGoalMessage(f.st,f.h,f.room,later);
  const queued = f.st.getState(f.room.id).taskPlan.steps.at(-1);
  assert.equal(queued.status,'queued');
  gate.resolve();
  await wait(() => !f.m.groupQueues.has(f.room.id));
  const {roomWorks,taskPlan} = f.st.getState(f.room.id);
  const step = taskPlan.steps.find(s => s.id === queued.id);
  assert.ok(roomWorks[0].requirements.some(n => n.text === '再靠左一点'));
  assert.equal(step.status,'queued');
  assert.ok(!step.superseded);
  assert.equal(step.workVersion,roomWorks[0].version);
  assert.ok(step.workVersion > queued.workVersion);
});

test('群聊入口点名开工会读到此前全部决定，等待期间按停止不会再唤醒成员', async t => {
  for (const stop of [false,true]) {
    const gate=Promise.withResolvers(),started=Promise.withResolvers(),runs=[],prompts=[];
    const f=setup(async data=>{
      started.resolve();
      await gate.promise;
      return {kind:'amend',workId:data.引用事项,field:'composition',quote:data.本轮原话,replace:true};
    },(agent,p)=>{
      prompts.push(p.prompt);
      const step=f.st.getState(f.room.id).taskPlan?.steps.find(s=>s.agent===agent&&s.status==='running');
      if(step)runs.push({version:step.workVersion,prompt:p.prompt});
      return {ok:true,text:'已完成当前邀请函。'};
    });
    t.after(f.close);
    makeWork(f.st,f.h,f.room,{group:true,source:'邀请函',sourceId:'seed'});
    f.h.postUserMessage(f.room.id,'再靠左一点');
    await started.promise;
    await wait(()=>!f.h.runs.size);
    f.h.postUserMessage(f.room.id,'请ChatGPT现在把画幅改成4:3。');
    assert.equal(f.st.getState(f.room.id).taskPlan.steps.at(-1).status,'queued');
    assert.equal(runs.length,0);
    if(stop)f.h.stop(f.room.id,'gpt');
    gate.resolve();
    await wait(()=>!f.m.groupQueues.has(f.room.id));
    if(stop){
      assert.equal(runs.length,0);
      assert.equal(f.st.getState(f.room.id).taskPlan.steps.at(-1).execution,'stopped');
      const count=prompts.length;
      f.h.postUserMessage(f.room.id,'ChatGPT，早上好。');
      await wait(()=>prompts.length>count&&!f.h.runs.size);
      assert.match(prompts.at(-1),/老板.*停|被.*停/);
      assert.equal(runs.length,0);
      assert.equal(f.st.getState(f.room.id).taskPlan.steps.at(-1).execution,'stopped');
      continue;
    }
    await wait(()=>f.st.getState(f.room.id).taskPlan.steps.at(-1).status==='delivered');
    const {roomWorks,taskPlan}=f.st.getState(f.room.id);
    assert.equal(runs.length,1);
    assert.match(runs[0].prompt,/再靠左一点/);
    assert.equal(runs[0].version,roomWorks[0].version);
    assert.equal(taskPlan.steps.at(-1).workVersion,roomWorks[0].version);
    assert.ok(!taskPlan.steps.at(-1).superseded);
  }
});

test('分开听取转述、质疑和确定的局部删改，不替老板开工',async t=>{
  const f=setup(),{m,h,st,room}=f;t.after(f.close);
  let w=makeWork(st,h,room,{group:true,source:'制作图册',sourceId:'g0',sourceSeq:0,update:{items:['青溪','松岭','云峰']}});
  assert.equal(citedOnly('同事说要改成海报'),true);
  assert.equal(ownerUpdate('同事说要改成海报',w),null);
  const text='怎么又有松岭？删掉松岭，保留青溪和云峰，先暂停制作。';
  assert.match(decisionTail(text),/删掉松岭/);
  const edited=ownerUpdate(text,w);assert.deepEqual(edited.items,['青溪','云峰']);
  const amended=makeWork(st,h,room,{prior:w,update:edited,source:text,sourceId:'g1'});
  assert.equal(amended.stage,'hold');assert.equal(st.getState(room.id).taskPlan.steps.length,0);
  assert.equal(ownerUpdate('怎么还有松岭？',amended),null);
  assert.equal(ownerUpdate('如果改成海报呢',amended),null);assert.ok(m);
});
test('同事项公开提案按序号与原文交接，私聊和无关事项不进入来源',t=>{
  const f=setup(),{h,st,room,m}=f;t.after(f.close);
  const w=makeWork(st,h,room,{source:'春季图册',group:true,sourceId:'public',sourceSeq:0});
  const a=h.post(room.id,{from:'gpt',text:'路线一：溪涧踏青；路线二：山顶观云。'});h.post(room.id,{from:'gpt',dm:'gpt',text:'路线一：私下人名；路线二：秘密账号。'});
  const other=h.post(room.id,{from:'gemini',text:'方案一：夜游古城；方案二：沿途野花。'});
  assert.equal(proposalChoice(m,room,'boss','就用Gemini的第二个方案',w).seq,other.seq);
  const picked=proposalChoice(m,room,'boss','就用ChatGPT给的第二条路线，交给写手。',w);
  assert.equal(picked.seq,a.seq);assert.equal(picked.text,'山顶观云');
  assert.doesNotMatch(JSON.stringify(scopedMessages(m,room.id,'boss',{work:w})),/秘密|私下人名/);
  const next=makeWork(st,h,room,{prior:w,update:{quote:'采用第二条',chosen:picked},source:'采用第二条',sourceId:'owner'});assert.match(workInstructions(next),/山顶观云/);
});
test('自然补充有原句、明确字段才改版，同字段替换不覆盖其他要求',async t=>{
  let id;const f=setup(data=>({kind:'amend',workId:id,field:'composition',quote:data.本轮原话,replace:true})),{m,st,room,h}=f;t.after(f.close);
  let w=makeWork(st,h,room,{group:true,source:'活动邀请函',sourceId:'a',sourceSeq:0});id=w.id;
  w=makeWork(st,h,room,{prior:w,update:{quote:'居中构图。保留水印'},sourceId:'b'});
  const msg={from:'user',seq:4,text:'再靠左一点'};await groupUnderstanding(m,room.id,msg);
  const next=st.getState(room.id).roomWorks[0];assert.ok(next.version>w.version);assert.match(workInstructions(next),/再靠左一点/);assert.match(workInstructions(next),/保留水印/);assert.doesNotMatch(workInstructions(next),/居中构图/);
  assert.ok(st.getState(room.id).coordinationDecisions.some(s=>s.seq===4&&s.kind==='amend'));assert.equal(st.getState(room.id).taskPlan.steps.length,0);
  assert.equal(publicGoalMessage(st,h,room,{from:'gemini',seq:6,text:'改成海报'}),undefined);
});
test('长期设置按所属群和老板隔离，纠正与遗忘持久化，本次构图不晋升为默认',t=>{
  const f=setup(),{m,st,room,h}=f;t.after(f.close);let n=0;
  const tell=(x,b='owner')=>m.memory.handle(room,{binding:b,text:x,id:'p'+(++n)});
  assert.equal(tell('这次用对称构图'),null);tell('以后交付格式默认 PDF');tell('以后交付格式换成 PNG');
  assert.equal(m.memory.entries(room.id,'owner').length,1);assert.match(tell('有哪些默认偏好'),/PNG/);assert.doesNotMatch(tell('有哪些默认偏好'),/PDF/);assert.doesNotMatch(tell('有哪些默认偏好','other'),/PNG/);
  assert.match(tell('以后 Gemini 负责审核'),/Gemini/);assert.equal(m.memory.roles(room.id,'owner')[0].agent,'gemini');
  const fresh={...m,store:new Store(),grant:()=>true};assert.equal(new CoordinationMemory(fresh).roles(room.id,'owner').length,1);
  tell('不要忘记默认PNG格式');assert.equal(m.memory.entries(room.id,'owner').length,2);
  tell('忘掉交付格式');assert.equal(m.memory.entries(room.id,'owner').length,1);assert.equal(m.memory.roles(room.id,'owner').length,1);
  makeWork(st,h,room,{group:true,source:'新事项',sourceId:'new'});assert.doesNotMatch(workInstructions(st.getState(room.id).roomWorks[0]),/对称|PNG/);
});
test('巡查只读现有步骤，拒绝相同建议不重复；后台检索不触发成员或回传',t=>{
  let calls=0;const f=setup(()=>{calls++;return 'unused'},()=>{calls++;return {ok:true}}),{st,m,room,h}=f;t.after(f.close);
  const w=makeWork(st,h,room,{source:'施工手册',sourceId:'w',group:true,tasks:[{id:'s',agent:'gpt',role:'make',text:'整理附图'}]});updateWorkStep(st,h,room.id,'s',{status:'partial',resultSeq:3,manifest:{missing:['节点图']}});
  assert.match(m.view('chat').suggestions[0].text,/节点图/);assert.equal(m.memory.cards(room.id,'').length,1);
  assert.match(m.memory.handle(room,{binding:'',id:'q',text:'巡查一下'}),/节点图/);m.memory.handle(room,{binding:'',id:'d',text:'忽略第一条建议'});
  assert.deepEqual(m.view('chat').suggestions,[]);assert.equal(calls,0);assert.equal(st.getState(room.id).roomWorks[0].version,w.version);
});
test('质疑不升级为重做，问同伴意见不改变分工；审完与审过关分开',()=>{
  assert.equal(memberQuestion('帮我问问编辑的意见'),true);assert.equal(memberQuestion('不用去问问他们'),false);
  assert.equal(reviewCondition('请把审核完成后发我',false),'finished');assert.equal(reviewCondition('审核通过后再发给我',false),'passed');assert.equal(reviewCondition('生成完发我',false),null);
  assert.ok(requiresVisual('逐张审图并核对构图'));assert.equal(requiresVisual('不能只看文件名，要逐张看图复核。'),true);assert.ok(!requiresVisual('只核对文件名与数量，不看图'));
});
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6vZkAAAAASUVORK5CYII=','base64');
test('同版本制作→目视审核传入真实两份附件；成员只凭文字说通过不能冒作目视',async t=>{
  let r,seen=[],f;
  const plan=({本轮请求:text})=>text?.includes('开始制作')?{actions:[{type:'assign',roomId:r,agent:'gpt',role:'make',text:'生成两张图片'},{type:'assign',roomId:r,agent:'gemini',role:'review',after:'gpt',text:'逐张审图并核对构图'}]}:{actions:[{type:'reply',text:'收到'}]};
  const worker=(a,p)=>{if(a==='gpt'){const lines=['河灯','竹叶'].map((s,i)=>{const dest=path.join(p.room.cwd,s+'.png');fs.writeFileSync(dest,Buffer.concat([png,Buffer.from([i])]));return '交付文件：'+s+'｜'+dest;});return {ok:true,text:lines.join('\n')};}assert.equal(p.room.permission,'readonly');seen=p.images;return {ok:true,text:'审核结论：通过。'};};
  f=setup(plan,worker);t.after(f.close);r=f.room.id;const {m,st,room}=f;
  const sub=async text=>{const id=m.submit(text,{binding:'local'});await wait(()=>m.state.requests.find(x=>x.id===id)?.state==='done');return m.state.requests.find(x=>x.id===id);};
  await sub('切换到'+room.name);await sub('选定河灯、竹叶。');const done=await sub('开始制作这两张图片，制作完让审核人逐张审图。');
  const review=done.tasks.find(t=>t.role==='review');assert.equal(seen.length,2,JSON.stringify({input:review.reviewInput,roles:done.tasks.map(t=>({role:t.role,items:t.imageItems,reason:t.reason})),steps:st.getState(r).taskPlan.steps.map(s=>({status:s.status,m:s.manifest}))}));assert.equal(review.verdict,'pass');assert.deepEqual(review.reviewInput.evidence.map(s=>s.item),['河灯','竹叶']);
  assert.ok(seen.every(x=>fs.existsSync(x.path)));const messages=st.getMessages(room.id);assert.equal(messages.filter(m=>m.managerKind==='review'&&m.images.length===2).length,1);
});
test('自然撤下一项只影响具名题材，不误删否定句或局部设计',()=>{
  const active={items:['渡口','码头','船坞']};
  for(const t of ['把码头这项先撤下','这轮跳过码头','码头留到下次','码头先不做了'])assert.deepEqual(ownerUpdate(t,active)?.items,['渡口','船坞'],t);
  assert.equal(ownerUpdate('不要撤下码头',active)?.items,undefined);
  assert.equal(ownerUpdate('把码头的水印删掉',active)?.items,undefined);
});
test('口语交接时制作人与后续审核人都能获准，提到参考人员不算点名',async()=>{
  const {assignmentIntent}=await import('../lib/assignment.js');const {AGENTS}=await import('../lib/agents.js');
  assert.deepEqual(assignmentIntent('请 ChatGPT 制作新包，完成后交 DeepSeek Harness 复核，通过后再发我。',AGENTS).named,['gpt','dsh']);
  assert.deepEqual(assignmentIntent('请 ChatGPT 整理文案，参考 Gemini 的版式。',AGENTS).named,['gpt']);
});
test('群内观察模式不派工，恢复不重放。清空保留记忆与清空并忘记分开',async t=>{
  const f=setup();t.after(f.close);const {room,m,h,st}=f;
  const say=async text=>{const id=m.submit(text,{binding:'o'});await wait(()=>m.state.requests.find(x=>x.id===id)?.state==='done');return m.state.requests.find(x=>x.id===id);};
  await say('切换到'+room.name);await say('以后默认交付 PNG，这次用 JPG。');
  assert.ok(m.memory.entries(room.id,'o')[0].value.includes('PNG'));assert.doesNotMatch(m.memory.entries(room.id,'o')[0].value,/JPG/);assert.match(JSON.stringify(st.getState(room.id).roomWorks),/JPG/);
  await say('本群切到观察模式');assert.equal(m.grant(room.id,'assign'),false);const held=await say('让写手制作海报');assert.equal(held.tasks.length,0);assert.equal(st.getState(room.id).coordinationObservations.length,1);
  await say('本群恢复协调执行');assert.equal(m.grant(room.id,'assign'),true);assert.equal(st.getMessages(room.id).filter(x=>x.managerTaskId).length,0);
  h.clearRoom(room.id,false);assert.equal(m.memory.entries(room.id,'o').length,1);
  h.clearRoom(room.id,true);assert.deepEqual(m.memory.entries(room.id,'o'),[]);
});
test('只有公开群的老板能建立共享职责，私聊偏好不会进入另一个人的规划',t=>{
 const f=setup();t.after(f.close);const {room,m}=f;
 assert.equal(m.memory.group(room.id,{from:'user',seq:3,text:'以后 Gemini 负责审稿'}),true);assert.equal(m.memory.roles(room.id,'another')[0].agent,'gemini');
 assert.equal(m.memory.group(room.id,{from:'gpt',seq:5,text:'以后我负责审稿'}),false);assert.equal(m.memory.group(room.id,{from:'user',dm:'gpt',seq:6,text:'以后默认秘密配色'}),false);
 m.memory.handle(room,{binding:'one',id:'s',text:'以后默认交付 PDF'});
 assert.equal(m.memory.context(room.id,'another').some(x=>x.value.includes('PDF')),false);
});
test('清单逗号后的暂缓和验收说明不占选项；复合反问中明确增删留按用户原话处理',async()=>{
 const {explicitItems}=await import('../lib/room-work.js');
 assert.deepEqual(explicitItems('本轮选择海棠、竹笛、老桥，先只记录三项清单，不派单。'),['海棠','竹笛','老桥']);
 assert.deepEqual(explicitItems('就选松树,老街,风车，每项一张。'),['松树','老街','风车']);
 const next=ownerUpdate('不是说要脚步声吗？关门声删掉，风声保留，今天先不录。',{items:['风声','关门声']});
 assert.deepEqual(next.items,['风声','脚步声']);assert.match(next.quote,/先不录/);
});
test('证据不足暂停回传只约束发送，仍能按用户明确要求制作和复核',async()=>{
 const {approvalHeld,cancelReturn,canStartWork}=await import('../lib/room-work.js');
 const {beforeConditionalReturn}=await import('../lib/manager-language.js');
 const t='现在开始制作并交审核人复核。只有审核通过后才把本轮原件发给我。证据不足或没通过时暂停回传。';
 assert.equal(cancelReturn(t),false);assert.equal(approvalHeld(t),false);assert.ok(canStartWork(t,{stage:'hold'},'make'));
 assert.match(beforeConditionalReturn(t),/通过后才把本轮原件发给我/);assert.doesNotMatch(beforeConditionalReturn(t),/暂停回传/);
 assert.equal(approvalHeld('先暂停制作，不要开工。'),true);assert.equal(cancelReturn('取消回传，继续制作。'),true);
});
test('完整审阅长报告后再截短摘要，前段退改意见和尾部条件仍不能变成通过',async()=>{
 const {outcomePatch}=await import('../lib/room-work.js');
 const detail='第三张原图的主体、颜色和顺序与生效要求一致。\n'.repeat(145);
 const p=text=>outcomePatch({state:'done'}, {seq:8,text},{role:'review'});
 assert.equal(p(detail+'\n**审核结论：通过**\n').verdict,'pass');assert.ok(p(detail).resultText.length<=1800);
 assert.equal(p('第一张需要修改。\n'+detail+'\n审核结论：通过').verdict,'changes');
 assert.notEqual(p(detail+'\n如果审核通过以后再发。\n> 审核结论：通过').verdict,'pass');
});
