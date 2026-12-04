import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'clawchat-progress-'));
process.env.CLAWCHAT_HOME=path.join(dir,'data');
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
const {wantsProgressFact,progressSources,readProgressFact}=await import('../lib/manager-progress.js');
const {Store}=await import('../lib/store.js'),{Hub}=await import('../lib/hub.js'),{ManagerBot}=await import('../lib/manager-bot.js');
const {makeWork}=await import('../lib/room-work.js');
const tick=()=>new Promise(r=>setTimeout(r,10));
test('具体缺项属于只读查询；普通状态、转述、改口和要求追问同伴保留各自流程',()=>{
  for(const s of ['稿件还差哪些章节？只是查进度，不用派人重做。','目前哪位在审？','哪一处没有核实？','合同还剩几份？'])assert.ok(wantsProgressFact(s),s);
  for(const s of ['进度','还缺哪个封面？请把缺的补齐。','正文还剩哪几节？第三节换成附录。','请问问老周还缺什么','同事建议说还差哪些素材？','如果还差几个零件就先不排期。','还缺哪项？把交付时间提前到周五','还缺哪项？把审核人改为 Gemini','还缺哪项？把青溪撤下','还缺哪项？然后发到群里','还缺哪项？取消回传'])assert.equal(wantsProgressFact(s),false,s);
});
function fixture(){
 const store=new Store(),hub=new Hub(store,{run:()=>{throw Error('核查进度不得派工');}});
 const room=store.createRoom({name:'城南账册-'+Math.random().toString(36).slice(2,8),members:['gpt','gemini'],cwd:fs.mkdtempSync(path.join(dir,'project-'))});
 let reads=0;const m=new ManagerBot({store,hub,load:()=>null,save(){},run:(a,p)=>{
  const d=JSON.parse(p.prompt);assert.ok(Array.isArray(d.群聊公开消息));reads++;
  const row=d.群聊公开消息[0].messages.find(x=>x.text.includes('铜版封面'));return {done:Promise.resolve({ok:true,text:JSON.stringify(row?{seq:row.seq,quote:'还差铜版封面'}:{})}),kill(){}};
 }});
 m.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read:true,assign:true,stop:true}]});
 m.rememberRoom('boss',room.id);
 const create=(work,prior)=>makeWork(store,hub,room,{binding:'boss',prior,sourceId:'owner-'+work,source:work,update:{goal:work},tasks:[{id:work,agent:'gpt',role:'make',text:work}]});
 return {m,room,hub,store,create,close(){m.close();hub.shutdown();},reads:()=>reads};
}
test('只读查询使用当版公开制作回执，并向老板指出准确缺项；不派单、不改群说明',async t=>{
 const f=fixture();t.after(()=>f.close());const {m,room,store,hub}=f,w=f.create('印样');
 hub.post(room.id,{from:'user',to:['gpt'],managerTaskId:'印样',text:'开始这一版的核对。'});
 hub.post(room.id,{from:'gpt',text:'印样的正文已核，当前还差铜版封面。'});
 hub.post(room.id,{from:'gpt',dm:'gpt',text:'另有保密册页。'});
 const before=JSON.stringify(store.getState(room.id).taskPlan);const id=m.submit('印样还差哪一件？只是查进度，不用派人重做。',{binding:'boss'});
 let req;for(let i=0;i<250;i++){req=m.state.requests.find(x=>x.id===id);if(req?.state==='done')break;await tick();}
 assert.equal(req.state,'done');assert.equal(f.reads(),1);assert.match(req.reply,/还差铜版封面/);assert.doesNotMatch(req.reply,/保密册页/);assert.deepEqual(req.tasks,[]);assert.equal(before,JSON.stringify(store.getState(room.id).taskPlan));
 assert.deepEqual(req.readScopes,[room.id]);assert.deepEqual(progressSources(m,room,'boss',w).map(s=>s.text),['印样的正文已核，当前还差铜版封面。']);
});
test('同群两件事只读明确归属的公开回执；无来源、编造引语、撤权、换版都不能给答案',async t=>{
 const f=fixture();t.after(()=>f.close());const {m,store,room,hub}=f;const w=f.create('纪念册'),other=f.create('站牌');
 const ok=hub.post(room.id,{from:'gpt',managerResultId:'纪念册',text:'仍缺一处照片。'});
 hub.post(room.id,{from:'gemini',managerResultId:'站牌',text:'站牌缺的是雕版稿。'});hub.post(room.id,{from:'gpt',text:'讨论另一活动的草图。'});
 hub.post(room.id,{from:'gemini',pm:'gpt',pmIn:'gpt',text:'成员私信。'});
 const rows=progressSources(m,room,'boss',w);assert.equal(rows.length,1);assert.equal(rows[0].seq,ok.seq);
 const orig=m.ask.bind(m);m.ask=async()=>JSON.stringify({seq:ok.seq,quote:'已完成全部原件'});assert.match(await readProgressFact(m,room,'boss','还缺哪里？',w),/还没有说明/);
 m.ask=async()=>{m.grant=()=>false;return JSON.stringify({seq:ok.seq,quote:'仍缺一处照片'});};assert.doesNotMatch(await readProgressFact(m,room,'boss','还缺哪里？',w),/照片/);
 m.grant=()=>true;m.ask=async()=>{const next=store.getState(room.id);const i=next.roomWorks.findIndex(it=>it.id===w.id);next.roomWorks[i]={...next.roomWorks[i],version:w.version+1};return JSON.stringify({seq:ok.seq,quote:'仍缺一处照片'});};
 assert.doesNotMatch(await readProgressFact(m,room,'boss','还缺哪里？',w),/照片/);m.ask=orig;assert.notEqual(w.id,other.id);
});

test('即使只有一个公开事项，明确回复旧版或别件的来源也不进入本版查询',()=>{
 const w={id:'one',version:2,shared:true,scope:'public'},room={id:'r',members:['gpt','gemini']};
 const msgs=[{seq:4,from:'user',managerTaskId:'one@1'},{seq:5,from:'user',managerTaskId:'other'},{seq:9,from:'user',managerTaskId:'one@2'},{seq:10,from:'gpt',text:'当前规格缺插图。'},
 {seq:11,from:'gpt',replyTo:{seq:4},text:'旧版缺底图。'},{seq:12,from:'gpt',replyTo:{seq:5},text:'另件缺文字。'},{seq:13,from:'gpt',managerResultId:'one@1',text:'旧版晚到。'},
 {seq:14,from:'gemini',text:'我在另做杂志封面。'},{seq:15,from:'gpt',replyTo:{seq:10},text:'此处还没交。'}];
 const state={roomWorks:[w],taskPlan:{steps:[{id:'one@2',attempt:'one@2',agent:'gpt',workId:w.id,workVersion:2}]}};
 const mgr={grant:()=>true,store:{getMessages:()=>msgs,getState:()=>state,getRoom:()=>room}};
 assert.deepEqual(progressSources(mgr,room,'binding',w).map(r=>r.seq),[10,15]);
});
test('长回执中部与结尾都可以取证，无成员答复时仅凭公开审核派单能告知负责人',async t=>{
 const f=fixture();t.after(()=>f.close());const {m,store,room,hub}=f,w=f.create('分册');
 const state=store.getState(room.id);state.taskPlan.steps.push({id:'审稿单',agent:'gemini',workId:w.id,workVersion:w.version,role:'review'});store.saveState(room.id,state);
 const order=hub.post(room.id,{from:'user',to:['gemini'],managerTaskId:'审稿单',text:'复核该版本。'});assert.match(await readProgressFact(m,room,'boss','目前谁负责审核？',w),new RegExp('第 '+order.seq+' 条'));
 hub.post(room.id,{from:'user',to:['gpt'],managerTaskId:'分册',text:'分册制作。'});
 const report=hub.post(room.id,{from:'gpt',text:'前文说明。'.repeat(390)+'中间核对的结果还缺铜版封面。'+'后续细节。'.repeat(400)+'最终确认还差一份书脊。'});
 const found=progressSources(m,room,'boss',w).find(r=>r.seq===report.seq);assert.match(found.text,/中间核对的结果还缺铜版封面/);assert.match(found.text,/最终确认还差一份书脊/);
 m.ask=async()=>JSON.stringify({seq:report.seq,quote:'中间核对的结果还缺铜版封面。'});assert.match(await readProgressFact(m,room,'boss','还缺哪一项？',w),/铜版封面/);
});
test('撤回读取或切换绑定以后，前一条澄清中的私有事项不能再喂给规划器',async t=>{
 const f=fixture();t.after(()=>f.close());const {m,store,hub,room}=f;
 const first=makeWork(store,hub,room,{binding:'boss',source:'红铜特殊稿',sourceId:'a',update:{goal:'红铜特殊稿'}});
 makeWork(store,hub,room,{binding:'boss',source:'乌木内部稿',sourceId:'b',update:{goal:'乌木内部稿'}});
 assert.equal(first.shared,false);
 const id=m.submit('还差哪项？',{binding:'boss'});let req;
 for(let i=0;i<150;i++){req=m.state.requests.find(x=>x.id===id);if(req?.state==='done')break;await tick();}
 assert.match(req.clarification,/乌木内部稿/);assert.match(req.clarification,/红铜特殊稿/);
 const plan=(binding)=>m.planningData({id:'later',binding,at:Date.now()+1000,text:'收到'},room,[room.id]);
 assert.ok(plan('boss').等待回答的问题);assert.doesNotMatch(JSON.stringify(plan('')),/乌木内部稿|红铜特殊稿/);
 m.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read:false,assign:true,stop:true}]});
 assert.equal(plan('boss').等待回答的问题,undefined);assert.doesNotMatch(JSON.stringify(plan('boss')),/乌木内部稿|红铜特殊稿/);
});
