import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'clawchat-proposal-'));
process.env.CLAWCHAT_HOME=path.join(tmp,'data');test.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {Store}=await import('../lib/store.js'),{Hub}=await import('../lib/hub.js'),{ManagerBot}=await import('../lib/manager-bot.js');
const {selectedProposalOrder,scopedMessages,proposalChoice}=await import('../lib/manager-context.js');
const {workIn}=await import('../lib/room-work.js');
const instruction='采用Gemini刚提的第二个方案。请ChatGPT按这项起草一段导语。';
const proposals='两项海报主题。\n方案一：玻璃回收。\n方案二：旧书循环。';
const own='方案一：公园摄影。\n方案二：屋顶风向。';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(predicate){for(let i=0;i<700;i++){if(predicate())return;await pause(8);}throw Error('等待隔离群超时');}
function setup(t,members=['gpt','gemini']){
  const st=new Store(),room=st.createRoom({name:'公共艺术核对'+Math.random().toString(36).slice(2,7),members,permission:'project',cwd:tmp});const calls=[];
  let worked=0;const h=new Hub(st,{run:()=>({done:Promise.resolve({ok:true,text:worked++?'旧书循环让读完的书遇见新的读者。把封面翻过来，写下一句给下一位读者的留言，让一个故事在社区里多一次相遇。':own,steps:[]}),kill(){}})});
  const m=new ManagerBot({store:st,hub:h,load:()=>null,save(){},run:(_a,p)=>{const q=JSON.parse(p.prompt);calls.push(q);return{done:Promise.resolve({ok:true,text:JSON.stringify({actions:calls.length===1?[{type:'brief',roomId:room.id,workId:'new',goal:'筹备海报主题'},{type:'assign',roomId:room.id,agent:'gpt',role:'plan',text:'整理备选主题供选。'}]:[{type:'question',roomId:room.id,agent:'gemini',text:'你说的第二项是否等于其他人列出的第二项？'}]})}),kill(){}};}});
  // 交稿后的只读理解独立于派单规划。核对员只看实际派出后写回的公开正文。
  const ask=m.ask.bind(m);
  m.ask=(prompt,data,...args)=>data.kind==='draft'&&st.getMessages(room.id).some(row=>row.managerResultId&&row.text===data.publicReply)
    ? Promise.resolve(JSON.stringify({status:'delivered',quote:data.publicReply})):ask(prompt,data,...args);
  m.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read:true,assign:true,stop:true}]});t.after(()=>{m.close();h.shutdown()});return{m,st,room,calls};
}
async function open(f){const id=f.m.submit(f.room.name+'先筹备海报主题，等我选定再写正文。');await until(()=>f.m.state.requests.some(r=>r.id===id&&r.state==='done'));return workIn(f.st.getState(f.room.id),'');}

test('私聊开立的事项能读到后来署名的公开提案，区分提案人与执行人，纠正规划器多问',async t=>{
  const f=setup(t),{m,st,room,calls}=f;st.appendMessage(room.id,{from:'gemini',text:'提前讨论的旧方案一：柳叶。方案二：枫叶。'});
  const w=await open(f);assert.equal(w.sourceSeq,null);const p=st.appendMessage(room.id,{from:'gemini',text:proposals});st.appendMessage(room.id,{from:'gpt',text:own});
  st.appendMessage(room.id,{from:'gemini',text:'方案一：私人。方案二：不能取。',dm:'gemini'});
  assert.equal(scopedMessages(m,room.id,'',{work:w}).some(r=>r.seq===p.seq),true);
  assert.equal(scopedMessages(m,room.id,'',{work:w}).some(r=>r.text.includes('提前讨论')),false);
  const chosen=selectedProposalOrder(m,room,'',instruction);assert.equal(chosen.chosen.seq,p.seq);assert.equal(chosen.worker,'gpt');
  let plannerCalls = 0;
  m.run = () => { plannerCalls++; throw new Error('隔离规划器故障'); };
  const id=m.submit(instruction);await until(()=>m.state.requests.some(r=>r.id===id&&['done','failed'].includes(r.state)));
  const r=m.state.requests.find(r=>r.id===id);assert.equal(r.state,'done',r.reply);assert.deepEqual(r.tasks.map(t=>[t.agent,t.kind,t.role]),[['gpt','assignment','make']]);assert.equal(r.tasks[0].draftRequired,true);assert.equal(r.tasks[0].draftProposal.sourceSeq,p.seq);assert.match(r.tasks[0].text,/旧书循环/);assert.doesNotMatch(r.tasks[0].text,/屋顶风向|不能取/);
  assert.equal(plannerCalls,0);
  assert.equal(calls.length,1,'只在首次筹备时规划');
  const current=workIn(st.getState(room.id),'');assert.equal(current.adoptedFrom.from,'gemini');assert.equal(current.adoptedFrom.seq,p.seq);
  m.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read:false,assign:true,stop:false}]});
  const hidden=m.view('chat').requests.find(q=>q.id===id);assert.equal(hidden.result,'');assert.equal(hidden.reply,'');assert.equal(hidden.tasks[0].draftProposal,undefined);assert.doesNotMatch(JSON.stringify(hidden),/旧书循环/);assert.doesNotMatch(JSON.stringify(m.view('preview').last),/旧书循环/);
});

test('从识别到派单之间提案或版本变化时须重新确认，群里没有新派单', async t => {
  for (const changed of ['source','version','author']) {
    const f = setup(t), {m,st,room} = f;
    await open(f);
    const msg = st.appendMessage(room.id, {from:'gemini',text:proposals});
    assert.equal(selectedProposalOrder(m,room,'',instruction).chosen.seq,msg.seq);
    const before = st.getMessages(room.id).filter(r => r.managerTaskId).length;
    let armed = true;
    const roles = m.memory.roles.bind(m.memory);
    m.memory.roles = (...args) => {
      if (armed) {
        armed = false;
        queueMicrotask(() => {
          if (changed === 'version') workIn(st.getState(room.id),'').version++;
          if (changed === 'source') st.appendMessage(room.id,{from:'gemini',text:'方案一：江滩。方案二：红叶。'});
          if (changed === 'author') msg.from = 'gpt';
        });
      }
      return roles(...args);
    };
    const id=m.submit(instruction);
    await until(()=>m.state.requests.some(r=>r.id===id&&['done','failed'].includes(r.state)));
    const result=m.state.requests.find(r=>r.id===id);
    assert.match(result.clarification,/重新确认/,changed);
    assert.equal(result.tasks.length,0);
    assert.equal(st.getMessages(room.id).filter(r=>r.managerTaskId).length,before);
  }
});

test('组合命令、多事项、旧提案、缺权限及没有提出者姓名时不能强行恢复派单',async t=>{
 const {m,st,room}=setup(t);st.appendMessage(room.id,{from:'gemini',text:proposals});const w=await open({m,st,room});assert.equal(selectedProposalOrder(m,room,'',instruction),null);assert.deepEqual(proposalChoice(m,room,'',instruction,w),{missing:true});
 st.appendMessage(room.id,{from:'gemini',text:proposals});
 for(const text of [instruction+'再发给我。',instruction.replace('起草一段导语','询问现有进展'),instruction.replace('Gemini刚提的','刚提的'),instruction.replace('第二个','第三个'),instruction.replace('请ChatGPT','请ChatGPT和Gemini'),instruction.replace('。请','。如果合适请'),instruction.replace('一段导语','一段导语并把它发到客户群'),instruction.replace('一段导语','一段导语并上传官网'),instruction.replace('一段导语','一段导语并叫Gemini写标题')])assert.equal(selectedProposalOrder(m,room,'',text),null,text);
 assert.equal(selectedProposalOrder({...m,grant:()=>false},room,'',instruction),null);
 st.getState(room.id).roomWorks.push({...w,id:'other',scope:'public',shared:true});assert.equal(selectedProposalOrder(m,room,'',instruction),null);
});

test('两个成员的名字部分相同，最后写入的选项和给执行人的说明仍来自指定作者',async t=>{
 const f=setup(t,['gpt','dsh','deepseek']),{m,st,room}=f;await open(f);
 const original=st.appendMessage(room.id,{from:'dsh',text:'方案一：吊灯。方案二：台灯。'});
 st.appendMessage(room.id,{from:'deepseek',text:'方案一：信封。方案二：邮票。'});
 const compound='采用DeepSeek Harness刚提的第二个方案。请ChatGPT按这项起草一段导语，并请Gemini复核字数。';assert.equal(selectedProposalOrder(m,room,'',compound),null);assert.equal(proposalChoice(m,room,'',compound,workIn(st.getState(room.id),'')).seq,original.seq);
 const id=m.submit('采用DeepSeek Harness刚提的第二个方案。请ChatGPT按这项起草一段导语。');
 await until(()=>m.state.requests.some(r=>r.id===id&&['done','failed'].includes(r.state)));
 const r=m.state.requests.find(r=>r.id===id);assert.equal(r.state,'done',r.reply);assert.equal(r.tasks.length,1);assert.equal(r.tasks[0].agent,'gpt');
 const cur=workIn(st.getState(room.id),'');assert.equal(cur.adoptedFrom.seq,original.seq);assert.equal(cur.adoptedFrom.from,'dsh');assert.match(r.tasks[0].text,/台灯/);assert.doesNotMatch(r.tasks[0].text,/邮票/);
});

test('同一作者转述他人内容或回复另一个事项，不能盖过本轮署名的提案',async t=>{
 const f=setup(t),{m,st,room}=f,w=await open(f);const correct=st.appendMessage(room.id,{from:'gemini',text:proposals});
 const side=st.appendMessage(room.id,{from:'user',text:'准备另一个项目',managerTaskId:'side-task'});
 st.getState(room.id).taskPlan.steps.push({id:'side-task',workId:'other-work',role:'plan',agent:'gemini'});
 const foreign=st.appendMessage(room.id,{from:'gemini',replyTo:{seq:side.seq},text:'方案一：茶壶。方案二：茶杯。'});
 const nested=st.appendMessage(room.id,{from:'gemini',replyTo:{seq:foreign.seq},text:'方案一：糖。方案二：盐。'});
 st.appendMessage(room.id,{from:'gemini',text:'我没有提案，只是转述。\n> 方案一：绿豆。\n> 方案二：红豆。'});
 const msgs=scopedMessages(m,room.id,'',{work:w});assert.equal(msgs.some(row=>[side.seq,foreign.seq,nested.seq].includes(row.seq)),false);
 assert.equal(selectedProposalOrder(m,room,'',instruction).chosen.seq,correct.seq);
});

test('回复旧版步骤或显式属于另一事项的派单即便较晚出现也不能覆盖当前提案',async t=>{
 const f=setup(t),{m,st,room}=f,w=await open(f),state=st.getState(room.id);w.version=2;
 const anchor=st.appendMessage(room.id,{from:'user',managerTaskId:'current-dispatch',managerWork:{id:w.id,version:2},text:'筹备新的一版'});state.taskPlan.steps.push({id:'current-dispatch',workId:w.id,workVersion:2,sourceSeq:anchor.seq});
 const newest=st.appendMessage(room.id,{from:'gemini',text:proposals});
 const old=st.appendMessage(room.id,{from:'user',text:'旧任务',managerTaskId:'superseded'});state.taskPlan.steps.push({id:'superseded',workId:w.id,workVersion:1,superseded:true});
 st.appendMessage(room.id,{from:'gemini',text:'方案一：花盆。方案二：鱼缸。',replyTo:{seq:old.seq}});
 const other=st.appendMessage(room.id,{from:'user',text:'另一事项的派单',managerTaskId:'gone',managerWork:{id:'foreign',version:2}});
 st.appendMessage(room.id,{from:'gemini',text:'方案一：地图。方案二：铁盒。',replyTo:{seq:other.seq}});
 assert.equal(proposalChoice(m,room,'',instruction,w).seq,newest.seq);assert.equal(selectedProposalOrder(m,room,'',instruction).chosen.seq,newest.seq);
});
