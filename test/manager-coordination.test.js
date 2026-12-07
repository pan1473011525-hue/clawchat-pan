import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'clawchat-coordination-'));
process.env.CLAWCHAT_HOME=path.join(tmp,'account');test.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {Store}=await import('../lib/store.js'),{Hub}=await import('../lib/hub.js'),{ManagerBot}=await import('../lib/manager-bot.js');
const {CoordinationMemory}=await import('../lib/manager-memory.js'),{workInstructions,makeWork,ownerUpdate,publicGoalMessage,updateWorkStep,amendmentSource,applyMemberAmendment}=await import('../lib/room-work.js');
const {citedOnly,decisionTail}=await import('../lib/manager-language.js'),{proposalChoice,scopedMessages}=await import('../lib/manager-context.js');
const {reviewCondition,requiresVisual,memberQuestion}=await import('../lib/manager-routing.js');
const pause=ms=>new Promise(r=>setTimeout(r,ms)),wait=async fn=>{for(let i=0;i<320;i++){if(fn())return;await pause(8);}assert.fail('等待状态超时');};
function setup(model=()=>({actions:[{type:'reply',text:'已登记。'}]}),worker=()=>({ok:true,text:'已回答。'})){
  const st=new Store(),h=new Hub(st,{run:(a,p)=>({done:Promise.resolve(worker(a,p)).then(r=>({steps:[],...r})),kill(){}})});
  const room=st.createRoom({name:'山川图册'+Math.random().toString(36).slice(2,8),members:['gpt','gemini','deepseek'],permission:'project',cwd:fs.mkdtempSync(path.join(tmp,'project-'))});
  const m=new ManagerBot({store:st,hub:h,load:()=>null,save(){},run:(a,p)=>({done:Promise.resolve(model(JSON.parse(p.prompt),p.systemPrompt)).then(x=>({ok:true,text:typeof x==='string'?x:JSON.stringify(x)})),kill(){}})});
  m.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read:true,assign:true,stop:true}]});
  return {m,h,st,room,close:()=>{m.close();h.shutdown();}};
}
// 群内修订随成员原回合返回，依赖旧总管排队的测试改为核实同样的来源、顺序和失效条件。
const receipt = (field, quote) => '已记下。\n<clawchat-change>' + JSON.stringify({field,quote}) + '</clawchat-change>';
test('三句独立改口各调用成员一次，后台总管零调用，保留原序号和原话', async t => {
  const texts = ['再靠左一点','再暖一点','字数再少一点'];
  const fields = ['composition','visual','length'];
  let plans = 0, turns = 0;
  const f = setup(() => plans++, () => ({ok:true,text:receipt(fields[turns],texts[turns++])}));
  t.after(f.close);
  makeWork(f.st,f.h,f.room,{group:true,source:'邀请函',sourceId:'seed'});
  for (const text of texts) {
    f.h.postUserMessage(f.room.id,'@ChatGPT '+text);
    await wait(()=>!f.h.runs.size);
  }
  const state = f.st.getState(f.room.id);
  assert.equal(plans,0);
  assert.equal(turns,3);
  assert.deepEqual(state.roomWorks[0].requirements.map(n=>n.text),texts);
  assert.deepEqual(state.coordinationDecisions.map(d=>[d.seq,d.quote,d.agent]),texts.map((s,i)=>[i*2,s,'gpt']));
  assert.ok(!f.st.getMessages(f.room.id).some(m=>m.text.includes('clawchat-change')));
});

test('群成员不能跨人、跨群、改写用户原句或伪造审批，问句转述不改目标', async t => {
  const f = setup();
  t.after(f.close);
  const {h,room,st} = f;
  const w = makeWork(st,h,room,{group:true,source:'图册',sourceId:'seed'});
  const other = st.createRoom({name:'另一个图册',members:room.members,cwd:room.cwd});
  makeWork(st,h,other,{group:true,source:'图册',sourceId:'other'});
  const note = h.post(room.id,{from:'user',to:['gpt'],text:'再靠左一点'});
  const state = st.getState(room.id), src = amendmentSource(state,note,'gpt');
  assert.ok(src);
  const data = {field:'composition',quote:note.text};
  for (const bad of [{quote:'我批准发布'}, {field:'approve'}, {quote:'靠左'}])
    assert.equal(applyMemberAmendment(st,h,room,src,{...data,...bad}),undefined);
  assert.equal(applyMemberAmendment(st,h,room,{...src,agent:'gemini'},data),undefined);
  assert.equal(applyMemberAmendment(st,h,other,src,data),undefined);
  assert.deepEqual(state.roomWorks[0],w);
  for (const text of ['再靠左一点？','假设再靠左一点','同事说再靠左一点','请复述“我批准动笔”','请再批准发布']) {
    assert.equal(amendmentSource(state,{...note,text},'gpt'),undefined);
  }
});

test('后到的旧成员修订不覆盖当前版，已生效的新字段和禁发限制保留',async t=>{
  const f=setup();
  t.after(f.close);
  const {room,st,h}=f;
  makeWork(st,h,room,{group:true,source:'邀请函',sourceId:'seed'});
  const note=h.post(room.id,{from:'user',to:['gpt'],text:'再靠左一点'});
  const old=amendmentSource(st.getState(room.id),note,'gpt');
  h.postUserMessage(room.id,'构图改为靠右，画幅改为4:3，暂停回传。');
  const now=structuredClone(st.getState(room.id).roomWorks[0]);
  assert.equal(now.allowReturn,false);
  assert.equal(applyMemberAmendment(st,h,room,old,{field:'composition',quote:note.text}),undefined);
  assert.deepEqual(st.getState(room.id).roomWorks[0],now);
});

test('先同步构图再开始制作，换会话仍保留已生效补充且不等待总管', async t=>{
  const prompts=[];
  const f=setup(()=>assert.fail('普通群不调用规划器'),(agent,p)=>{
    prompts.push(p.prompt);
    return {ok:true,text:prompts.length===1?receipt('composition','再靠左一点'):'已完成邀请函。'};
  });
  t.after(f.close);
  const {room,st,h}=f;
  makeWork(st,h,room,{group:true,source:'邀请函',sourceId:'seed'});
  h.postUserMessage(room.id,'@ChatGPT 再靠左一点');
  await wait(()=>!h.runs.size);
  st.getState(room.id).sessions.gpt=null;
  h.postUserMessage(room.id,'@ChatGPT 画幅改成4:3，现在开始制作。');
  await wait(()=>!h.runs.size);
  const state=st.getState(room.id);
  assert.equal(prompts.length,2);
  assert.match(prompts[1],/再靠左一点/);
  assert.equal(state.taskPlan.steps.at(-1).workVersion,state.roomWorks[0].version);
  assert.equal(state.taskPlan.steps.at(-1).status,'delivered');
});

test('待批时改七为五，不把提议、假设和追问当改项，开工后提示同步',async t=>{
  let plans=0;
  const prompts=[];
  const f=setup(()=>plans++,(agent,p)=>{prompts.push(p.prompt);return {ok:true,text:'收到'}});
  t.after(f.close);
  const {room,st,h}=f, current=()=>st.getState(room.id).roomWorks[0];
  const send=async text=>{h.postUserMessage(room.id,'@ChatGPT '+text);await wait(()=>!h.runs.size);};
  const seven='太阳神鸟、芙蓉花、三岔湖、丹景台、简阳白塔、成都盖碗茶、成都蜀锦'.split('、');
  await send('本轮选定：'+seven.join('、')+'。固定横版。等我明确确认后再写正文，先不要开始制作。');
  h.post(room.id,{from:'gemini',text:'我建议只做六项，删掉芙蓉花。'});
  for (const q of ['同事说把三岔湖拿掉。','如果把三岔湖拿掉会怎样？','三岔湖删掉了吗？']) {
    await send(q);
    assert.deepEqual(current().items,seven);
    assert.equal(current().stage,'hold');
  }
  await send('三岔湖、丹景台这回先放一放，其他五项现在把导语写出来。');
  const five=seven.filter((_,i)=>![2,3].includes(i));
  assert.deepEqual(current().items,five);
  assert.equal(current().stage,'active');
  assert.ok(prompts.at(-1).includes(five.join('、')));
  assert.doesNotMatch(prompts.at(-1),/制作仍待审批|本轮只确认方案/);
  assert.equal(plans,0);
  assert.equal(prompts.length,4);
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
  h.post(room.id,{from:'gemini',text:'普通背景'});
  const msg=h.post(room.id,{from:'user',to:['gpt'],text:'再靠左一点'});
  const source=amendmentSource(st.getState(room.id),msg,'gpt');
  applyMemberAmendment(st,h,room,source,{field:'composition',quote:msg.text});
  const next=st.getState(room.id).roomWorks[0];assert.ok(next.version>w.version);assert.match(workInstructions(next),/再靠左一点/);assert.match(workInstructions(next),/保留水印/);assert.doesNotMatch(workInstructions(next),/居中构图/);
  assert.ok(st.getState(room.id).coordinationDecisions.some(s=>s.seq===msg.seq&&s.kind==='amend'));assert.equal(st.getState(room.id).taskPlan.steps.length,0);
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
