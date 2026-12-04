import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'clawchat-draft-receipt-'));
process.env.CLAWCHAT_HOME=path.join(root,'data');
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const {Store}=await import('../lib/store.js'),{Hub}=await import('../lib/hub.js'),{ManagerBot}=await import('../lib/manager-bot.js');
const {saveAttachment}=await import('../lib/attachments.js');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<600;i++){const value=fn();if(value)return value;await delay(5);}throw Error('等待隔离群回执超时');}
const waitResult=(f,id)=>until(()=>f.m.state.requests.find(r=>r.id===id&&!['working','planning','queued'].includes(r.state)));
const raw='@选题员 请提供展区安排和讲解重点。收到资料之后我再撰写竹影步道的导语。';
const body='欢迎来到竹影步道。请看看地上的影子，细长的竹叶把光切成许多小片，风一吹，这些形状也跟着挪动了。';
const follow='站点顺序和开放时间还请另行确认。';
const input='采用Gemini刚提的第二个方案。请ChatGPT按这项起草一段导览词。';
const proposals='方案一：木刻展台。\n方案二：竹影步道。';
async function fixture(t,replies){
  const store=new Store(),room=store.createRoom({name:'展览文字测试'+Math.random().toString(36).slice(2,8),members:['gpt','gemini'],permission:'project',cwd:root});
  const calls=[],releases=[],stops=[];let saved;
  const hub=new Hub(store,{run:(agent,o)=>{
    const order=o.messages.findLast(m=>m.managerTaskId),n=calls.length;
    calls.push({agent,order,o});let end;
    const done=new Promise(resolve=>end=resolve);const finish=text=>end({ok:true,text,steps:[],session:n===0?'main-session':'ephemeral-session-'+n});
    releases[n]=finish;
    const reply=n===0?'待选方向有水面慢行和石刻观察。':replies[n-1];
    if(reply!==null)finish(typeof reply==='function'?reply(order):reply||'请把路线发给我，我会起草初稿。');
    return{done,kill(){stops.push(n);end({ok:false,error:'测试停止',steps:[]});},steer(){throw Error('补稿不允许插话');}};
  }});
  let plans=0;
  const m=new ManagerBot({store,hub,load:()=>null,save:v=>{saved=structuredClone(v);},run:()=>({done:Promise.resolve({ok:true,text:JSON.stringify({actions:plans++===0?
    [{type:'brief',roomId:room.id,workId:'new',goal:'筹备海报主题'},{type:'assign',roomId:room.id,agent:'gpt',role:'plan',text:'整理备选主题供选。'}]:
    [{type:'question',roomId:room.id,agent:'gemini',text:'是否需要先核对是哪条路线？'}]})}),kill(){}})});
  const configure=(read,assign=true)=>m.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read,assign,stop:true}]});
  const ask=m.ask.bind(m);
  m.ask=(prompt,data,...args)=>data.kind==='draft'
    ? Promise.resolve(JSON.stringify({status:data.publicReply.includes(body)?'delivered':'needs_input',quote:data.publicReply}))
    : ask(prompt,data,...args);
  configure(true);t.after(()=>{m.close();hub.shutdown();});
  const f={store,room,m,hub,calls,releases,stops,configure,saved:()=>saved};
  const prep=m.submit(room.name+'先筹备海报主题，等我选定再写正文。');
  assert.equal((await waitResult(f,prep)).state,'done');
  f.proposal=store.appendMessage(room.id,{from:'gemini',text:proposals});
  store.appendMessage(room.id,{from:'gpt',text:'这是一条不能放进补稿提示的私人工作记忆。',dm:'gpt'});
  return f;
}
const work=(f,id)=>f.store.getState(f.room.id).roomWorks.find(w=>w.id===id);
const plan=(f,id)=>f.store.getState(f.room.id).taskPlan.steps.find(s=>s.id===id);
const posts=f=>f.store.getMessages(f.room.id).filter(m=>m.managerTaskId);
const pre=m=>m.managerKind==='draft-retry';

test('同一作者补交正文时，独立回合重新获得写作偏好', async t => {
  const f = await fixture(t, [raw, body]);
  f.m.memory.handle(f.room, { binding: '', id: 'style', text: '以后默认署名竹影编辑部。' });
  const request = await waitResult(f, f.m.submit(input));
  assert.equal(request.tasks[0].executed, true);
  for (const call of f.calls.slice(1)) {
    assert.match(call.o.prompt, /默认署名竹影编辑部/);
    assert.doesNotMatch(call.order.text, /默认署名竹影编辑部/);
  }
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[2].order.managerKind, 'draft-retry');
  assert.equal(f.calls[2].o.session, null);
});

test('结构化英文缺料只向同一作者补一次，补稿用新派单编号，显式失败不重派',async t=>{
  const wrap=(status,text)=>order=>text+'\n'+String.fromCharCode(96).repeat(3)+'clawchat-receipt\n'+JSON.stringify({
    v:1,attempt:order.managerTaskId,version:order.managerWork.version,status,evidence:status==='delivered'?[{type:'body'}]:[]
  })+'\n'+String.fromCharCode(96).repeat(3);
  const f=await fixture(t,[wrap('needs_input','Waiting for the site notes.'),wrap('delivered',body)]);
  const r=await waitResult(f,f.m.submit(input)),task=r.tasks[0];assert.equal(task.executed,true);assert.equal(task.memberReceipt.status,'delivered');
  const again=posts(f).filter(pre);assert.equal(again.length,1);assert.deepEqual(again[0].to,['gpt']);assert.equal(task.attemptId,again[0].managerTaskId);
  const failed=await fixture(t,[wrap('failed','The source could not be opened.')]);const q=await waitResult(failed,failed.m.submit(input));
  assert.equal(q.tasks[0].executed,false);assert.equal(q.tasks[0].memberReceipt.status,'failed');assert.equal(posts(failed).filter(pre).length,0);
});

test('索要资料并承诺稍后写作不能算正文，只让同一原负责人在本事项只读补交一次',async t=>{
 const f=await fixture(t,[raw,null]),id=f.m.submit(input);
 await until(()=>f.calls.length===3||!['working','queued','planning'].includes(f.m.state.requests.find(x=>x.id===id)?.state));
 const pending=f.m.state.requests.find(r=>r.id===id),task=pending.tasks[0];
 assert.equal(pending.state,'working',JSON.stringify([pending.reply,pending.result,f.calls.map(c=>c.order?.managerKind)]));
 assert.equal(task.executed,false);assert.equal(f.calls.length,3);
 const again=f.calls[2], first=f.calls[1];assert.equal(again.agent,first.agent);assert.equal(again.o.room.id,f.room.id);
 assert.equal(again.o.room.permission,'readonly');assert.equal(again.o.room.returnOnly,true);assert.equal(again.o.ephemeral,true);assert.equal(again.o.session,null);
 assert.equal(again.o.onApproval,undefined);assert.equal(again.o.onCodexImage,undefined);assert.deepEqual(again.o.images,[]);assert.equal(again.o.desktopWorkspace,null);
 assert.deepEqual(again.o.messages.map(m=>m.managerTaskId),[again.order.managerTaskId]);
 assert.deepEqual(again.order.managerWork,first.order.managerWork);assert.deepEqual(again.order.to,['gpt']);assert.ok(pre(again.order));
 assert.match(again.o.prompt,/竹影步道/);assert.doesNotMatch(again.o.prompt,/不能放进补稿提示|木刻展台|仅回答可据实确认的事实/);
 assert.notEqual(again.order.managerTaskId,first.order.managerTaskId);
 f.m.finishTask(id,task.id,{state:'done',text:body},false,first.order.managerTaskId);
 assert.equal(f.m.state.requests.find(r=>r.id===id).state,'working');
 f.releases[2](body+'\n'+follow+'\n<私聊老板>不可转发的细节</私聊老板>\n<私聊Gemini>不可私下联络</私聊Gemini>\n![附件](./不应读取.png)');
 const r=await waitResult(f,id),st=f.store.getState(f.room.id);assert.equal(r.state,'done');assert.equal(r.tasks[0].executed,true);
 assert.match(r.result,/细长的竹叶/);assert.doesNotMatch(r.result,/不可转发|不可私下|不应读取/);
 const receipts=f.store.getMessages(f.room.id).filter(m=>m.managerResultId===again.order.managerTaskId);
 assert.equal(receipts.length,1);assert.equal(receipts[0].inlineImages,undefined);
 assert.ok(!f.store.getMessages(f.room.id).some(m=>m.text?.includes('不可私下联络')||m.text?.includes('不可转发的细节')));
 const steps=st.taskPlan.steps.filter(s=>s.workId===task.workId&&s.workVersion===task.workVersion);assert.equal(steps.length,1);assert.equal(steps[0].id,task.id);
 assert.equal(steps[0].resultSeq,receipts[0].seq);assert.equal(steps[0].status,'delivered');assert.equal(steps[0].tries,2);assert.equal(st.sessions.gpt,'ephemeral-session-1');
 assert.deepEqual(f.calls.map(c=>c.agent),['gpt','gpt','gpt']);
});

test('第二次仍只索要材料则显示正文未交，不启动第三次',async t=>{
 const f=await fixture(t,[raw,'还请把沿途站点和看点发我。等资料到齐后再写初稿。']),id=f.m.submit(input);
 const r=await waitResult(f,id),task=r.tasks[0];assert.equal(r.state,'failed');assert.equal(task.executed,false);
 assert.equal(task.state,'failed');assert.match(r.result,/尚未收到可核对的草稿正文/);assert.doesNotMatch(r.result,/已完成|等资料/);
 assert.equal(plan(f,task.id).status,'blocked');assert.equal(plan(f,task.id).resultText,'');
 f.m.schedule();await delay(15);assert.equal(posts(f).filter(pre).length,1);
});

test('已有正文再请核实细节，不重复派；普通筹备回执仍不要求交初稿',async t=>{
 const f=await fixture(t,[body+'\n'+follow]),id=f.m.submit(input),r=await waitResult(f,id);
 assert.equal(r.state,'done');assert.match(r.result,/竹叶/);assert.equal(f.calls.length,2);assert.equal(posts(f).filter(pre).length,0);
});

test('撤掉读取权限、更新现行版本或撤下原提案，均不能补交旧版',async t=>{
 for(const cause of ['read','version','author','hold']){
  await t.test(cause,async t=>{
    const f=await fixture(t,[null,null]),id=f.m.submit(input);await until(()=>f.calls.length===2);
    const task=f.m.state.requests.find(x=>x.id===id).tasks[0],w=work(f,task.workId);
    if(cause==='read')f.configure(false);if(cause==='version'){w.version++;w.changeKind='group';}
    if(cause==='author')w.adoptedFrom={...w.adoptedFrom,from:'gpt'};
    if(cause==='hold')w.publicationHeld=true;
    f.releases[1](raw);const r=await waitResult(f,id);assert.equal(r.tasks[0].executed,false);
    assert.equal(f.calls.length,2);assert.equal(posts(f).filter(pre).length,0);assert.doesNotMatch(r.result,/已完成/);
  });
 }
});

test('补交运行期间撤权、改版或手动停止，迟到的正文不能计为在办交付',async t=>{
 for(const cause of ['read','version','stop']){
  await t.test(cause,async t=>{
    const f=await fixture(t,[raw,null]),id=f.m.submit(input);await until(()=>f.calls.length===3);
    const task=f.m.state.requests.find(x=>x.id===id).tasks[0];
    if(cause==='read')f.configure(false);
    if(cause==='version'){const w=work(f,task.workId);w.version++;w.changeKind='group';f.m.pump();}
    if(cause==='stop')f.m.stop('',id);
    f.releases[2](body);const r=await waitResult(f,id);assert.equal(r.tasks[0].executed,false);
    assert.equal(f.calls.length,3);assert.deepEqual(f.stops,[2]);assert.doesNotMatch(r.result,/细长的竹叶|已完成/);
  });
 }
});

test('重启只收已有公开回执，不因原先的承诺自动再派',async t=>{
 const f=await fixture(t,[null]),id=f.m.submit(input);await until(()=>f.calls.length===2);
 const task=f.m.state.requests.find(r=>r.id===id).tasks[0];const saved=f.saved();f.m.close();f.releases[1](raw);
 await until(()=>f.store.getState(f.room.id).managerOutcome?.id===task.id);
 const fresh=new ManagerBot({store:f.store,hub:f.hub,load:()=>saved,save(){},run:()=>{throw Error('不该重新规划');}});t.after(()=>fresh.close());
 await fresh.restoreTaskResults(f.room.id);const r=fresh.state.requests.find(r=>r.id===id);
 assert.equal(r.tasks[0].executed,false);assert.equal(r.state,'failed');assert.match(r.result,/尚未收到可核对的草稿正文/);assert.equal(posts(f).filter(pre).length,0);
});

test('仅接受与公开回执明确关联的实际上传文稿，不以链接或回调自述代替正文',async t=>{
 const f=await fixture(t,[]),{draftReceipt,hasDraftBody}=await import('../lib/manager-draft.js');
 const task={roomId:f.room.id,draftProposal:{text:'竹影步道'}},up=await saveAttachment(f.store.uploadsDir(f.room.id),'初稿.txt','text/plain',Buffer.from(body));
 const other=f.store.createRoom({name:'无关群',members:['gpt']});const foreign=await saveAttachment(f.store.uploadsDir(other.id),'他项.txt','text/plain',Buffer.from(body));
 assert.equal(draftReceipt(f.m,task,null,body),'');assert.equal(draftReceipt(f.m,task,{files:[foreign]},raw),'');
 assert.equal(draftReceipt(f.m,task,{files:[up]},raw),body);assert.equal(draftReceipt(f.m,task,{},'交付文件：/tmp/已有草稿.txt'),'');
 for(const s of [raw,'请确认站点顺序和主要看点。收到资料后再写。','已完成，详见附件或负责人发来的上版文档。','竹影步道','> 这段长引述只是当时提案人所说的原话。'])assert.equal(hasDraftBody(s,'竹影步道'),false,s);
 for(const s of [body,body+'\n'+follow,'导览词初稿：'+body,'正文：'+body+' '+follow])assert.equal(hasDraftBody(s,'竹影步道'),true,s);
});

test('说明缺少材料没有交稿；称呼和核实问题不应遮住同一行的正文',async()=>{
 const {hasDraftBody}=await import('../lib/manager-draft.js');
 const topic='竹影步道';
 for(const text of [
   '目前只有线路名称，缺少站点顺序和主要看点。',
   '写导览词需要路线的站点顺序、主要看点和开放时间。',
   '感谢老板的信任，竹影步道这个方向很有意思。请补充沿途的主要看点。',
   '@选题员 请发一下资料。材料齐全后再动笔。',
 ])assert.equal(hasDraftBody(text,topic),false,text);
 for(const text of [
   '@选题员 请查收。欢迎走进竹影步道，循着细叶的响声听一听风从哪里来。',
   '@选题员 欢迎走进竹影步道，循着细叶的响声听一听风从哪里来。',
   '欢迎走进竹影步道，循着细叶的响声听一听风从哪里来，另请确认开放时间。',
   '导游词\n> 欢迎走进竹影步道，循着细叶的响声听一听风从哪里来。',
 ])assert.equal(hasDraftBody(text,topic),true,text);
});
