import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';

const home=fs.mkdtempSync(path.join(os.tmpdir(),'clawchat-dependencies-'));
process.env.CLAWCHAT_HOME=home;
const {Store}=await import('../lib/store.js'), {Hub}=await import('../lib/hub.js');
const {ManagerBot}=await import('../lib/manager-bot.js'), {setMemberName}=await import('../lib/agents.js');
const {makeWork}=await import('../lib/room-work.js');
test.after(()=>fs.rmSync(home,{recursive:true,force:true}));
const until=async f=>{for(let i=0;i<400;i++){if(f())return;await pause(5);}assert.fail('等待实际调度超时');};
const response=text=>({done:Promise.resolve({ok:true,text,steps:[]}),kill(){}});
function setup(t,plans,members=['gpt','dsh','claude','gemini']){
  const store=new Store(),room=store.createRoom({name:'派单依赖-'+Math.random().toString(36).slice(2,7),members,cwd:home,permission:'project'}),calls=[];
  const hub=new Hub(store,{run(agent,o){let resolve;const done=new Promise(r=>{resolve=r;});calls.push({agent,room:o.room,prompt:o.prompt,finish:text=>resolve({ok:true,text,steps:[]})});return {done,kill(){resolve({ok:false,text:'已停止',steps:[]});}};}});
  const manager=new ManagerBot({store,hub,load:()=>null,save(){},run(_a,o){const p=JSON.parse(o.prompt);return response(JSON.stringify({actions:plans(room,p,store)}));}});
  hub.on('event',e=>{if(['rooms','status'].includes(e.type))manager.schedule();});
  const grant=r=>({roomId:r.id,read:true,assign:true,stop:true});manager.configure({enabled:true,agent:'gpt',grants:[grant(room)]});
  manager.rememberRoom('老板',room.id);t.after(()=>{manager.close();hub.shutdown();});
  const submit=text=>{const id=manager.submit(text,{binding:'老板'});return ()=>manager.state.requests.find(r=>r.id===id);};
  return {store,hub,manager,room,calls,submit,grant};
}
const assign=(room,agent,role,text,more={})=>({type:'assign',roomId:room.id,agent,role,text,...more});
const orders=f=>f.store.getMessages(f.room.id).filter(m=>m.managerTaskId);
// 合成天文馆演练。制作步骤用成员编号作为步骤引用，群与事项由用例创建。
const firstText='为夜空讲堂的观测器材卡制作图稿，展示入门望远镜和寻星镜。请参考校时卡的版式，使用深色底和白线轮廓。生图完成后发到群里，请棉杉审核。';
const secondText='等白榆出图后开始审核，核对两种器材的轮廓和标注方向，请在群里列出标错的器材编号，全部标对时写明通过。';
test('以成员编号引用制作步骤时，审核人收到该次公开交付后才开始',async t=>{
  setMemberName('gpt','白榆');setMemberName('dsh','棉杉');t.after(()=>{setMemberName('gpt','');setMemberName('dsh','');});
  const owner='请白榆制作观测器材图稿，棉杉负责审核。';let work;
  const f=setup(t,r=>[{type:'brief',roomId:r.id,workId:work.id,quote:owner},assign(r,'gpt','make',firstText),assign(r,'dsh','review',secondText,{after:'gpt'})]);
  work=makeWork(f.store,f.hub,f.room,{source:'夜空讲堂的观测器材图卡',sourceId:'原事项',binding:'老板',update:{goal:'夜空讲堂的观测器材图卡'}});
  const get=f.submit(owner);await until(()=>f.calls.length||get()?.state==='failed');
  assert.equal(f.calls.length,1,get().reply);assert.equal(f.calls[0].agent,'gpt');assert.notEqual(f.calls[0].room.returnOnly,true);
  const [maker,review]=get().tasks;assert.equal(maker.retrieval,false);assert.equal(maker.workId,work.id);assert.deepEqual(review.dependsOn,[maker.id]);
  assert.deepEqual(orders(f).map(o=>[o.managerKind,o.to]),[['make',['gpt']]]);
  f.calls[0].finish('供独立审核的本次回执。');await until(()=>f.calls.length===2);
  assert.equal(f.calls[1].agent,'dsh');assert.equal(f.calls[1].room.permission,'readonly');assert.match(f.calls[1].prompt,/供独立审核的本次回执/);
  f.calls[1].finish('审核结论：通过');await until(()=>get().state==='done');
});
test('老板自己说按现有样式生图后发到群里，换成员也不会误入只读取件',async t=>{
  const f=setup(t,r=>[assign(r,'gemini','make','按现有样式开始生图。出图后发到群里。'),assign(r,'claude','review','核对这次图稿',{after:'gemini'})]);
  const projects=path.join(home,'projects');fs.mkdirSync(projects,{recursive:true});
  const project=fs.realpathSync(fs.mkdtempSync(path.join(projects,'drawing-')));
  f.store.updateRoom(f.room.id,{cwd:project});
  const get=f.submit('请让 Gemini 按现有样式开始生图，出图后发到群里，Claude 负责把关。');await until(()=>f.calls.length||get().state==='failed');
  assert.equal(f.calls[0]?.agent,'gemini',get().reply);assert.equal(get().tasks[0].retrieval,false);assert.equal(get().tasks[0].role,'make');assert.ok(get().tasks[0].workId);assert.equal(orders(f).length,1);
  const png=path.join(project,'图稿.png');
  fs.writeFileSync(png,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJ4kAAAAASUVORK5CYII=','base64'));
  f.calls[0].finish('本轮交付的新图稿。\n交付文件：'+png);await until(()=>f.calls.length===2);assert.equal(f.calls[1].agent,'claude');f.calls[1].finish('审核结论：通过');await until(()=>get().state==='done');
});
test('老板明确重发上回制成的原图依旧只读，规划器的取件说法不能创造无依据的调取',async t=>{
  const f=setup(t,r=>[assign(r,'gpt','make','把上次的成品原图重发到群里。'),assign(r,'dsh','review','核对文稿',{after:'gpt'})]);
  const previous=f.submit('请让 ChatGPT 把上次开始生图时留存的原图重发到群里，不用再生图。');await until(()=>f.calls.length||previous().state==='failed');
  assert.equal(previous().tasks[0]?.retrieval,true,previous().reply);assert.equal(f.calls[0]?.room.returnOnly,true);
  f.calls[0].finish('没有找到。');await until(()=>!['working','planning','queued'].includes(previous().state));
  const wrong=f.submit('让 ChatGPT 开始生图，DeepSeek Harness 负责把关。');await until(()=>wrong().state==='failed'||f.calls.length>1);
  assert.equal(f.calls.length,1,'无授权的历史取件不能执行');assert.equal(wrong().state,'failed');
});
test('同一成员负责两个步骤时，审核能精确引用具名步骤',async t=>{
  const f=setup(t,r=>[assign(r,'gemini','plan','拟定宣传方案',{step:'准备文字'}),assign(r,'gemini','make','撰写本轮对外文稿',{step:'制作稿',after:'准备文字'}),assign(r,'claude','review','审核成稿',{after:'制作稿'})]);
  const get=f.submit('请让 Gemini 先拟方案然后撰写文稿，Claude 负责审核。');await until(()=>f.calls.length||get().state==='failed');assert.equal(f.calls.length,1,get().reply);
  const [a,b,c]=get().tasks;assert.deepEqual(b.dependsOn,[a.id]);assert.deepEqual(c.dependsOn,[b.id]);
  const copy='沿着河岸走到第七盏灯下，就能看见桥墩旁的水面亮了起来。';
  const ask=f.manager.ask.bind(f.manager);
  f.manager.ask=(p,d,...rest)=>d.kind==='draft'&&d.publicReply===copy?Promise.resolve(JSON.stringify({status:'delivered',quote:copy})):ask(p,d,...rest);
  f.calls[0].finish('方案已检查。');await until(()=>f.calls.length===2);f.calls[1].finish(copy);await until(()=>f.calls.length===3);assert.ok(f.calls[2].prompt.includes(copy));f.calls[2].finish('审核结论：通过');await until(()=>get().state==='done');
});
test('同群分别取回旧稿和独立复核时，旧件权限只给老板指名的取件人',async t=>{
  const f=setup(t,r=>[assign(r,'gpt','make','把上次的文稿原件发到群里。'),assign(r,'gemini','review','复核本轮材料，在群里公开审核结论。')]);
  const get=f.submit('请让 ChatGPT 把上次的文稿原件发到群里；请让 Gemini 复核本轮材料，把审核结论发到群里。');
  await until(()=>f.calls.length||get().state==='failed');
  assert.deepEqual(get().tasks.map(t=>[t.agent,t.retrieval]),[['gpt',true],['gemini',false]],get().reply);
  assert.equal(f.calls[0].room.returnOnly,true);f.calls[0].finish('未找到旧文件。');
  await until(()=>f.calls.length===2);assert.equal(f.calls[1].agent,'gemini');assert.equal(f.calls[1].room.permission,'readonly');assert.notEqual(f.calls[1].room.returnOnly,true);f.calls[1].finish('审核结论：通过');
});
test('重复成员、名称冲突、未知项、自依赖和循环一律在开工之前拒绝',async t=>{
  const jobs=[
    [['gpt','plan','a'],['gpt','make','b'],['claude','review','c','gpt']],
    [['gemini','make','gpt'],['gpt','make','草案'],['claude','review','c','gpt']],
    [['gpt','make','a'],['claude','review','c','上轮清稿']],
    [['gemini','make','a','a']],
    [['gpt','make','a','b'],['claude','review','b','a']],
  ];let spec;
  const f=setup(t,r=>spec.map(([agent,role,step,after])=>assign(r,agent,role,role==='review'?'核对本次成果':'处理本轮事项',{step,...(after&&{after})})));
  for(spec of jobs){const get=f.submit('请开始制作本轮宣传材料和审核。');await until(()=>get().state==='failed'||!!f.calls.length);assert.equal(f.calls.length,0,JSON.stringify(spec));assert.match(get().reply,/步骤依赖不明确/);}
});
test('其他房间或事项里的同名步骤不能为当前派单提供前置',async t=>{
  let other,multi=false;const f=setup(t,r=>multi?[assign(other,'gemini','make','撰写文稿',{step:'另一项'}),assign(r,'claude','review','独立审核',{after:'gemini'})]:[assign(r,'claude','review','独立审核',{after:'旧步骤'})]);
  other=f.store.createRoom({name:'隔离二群',members:['gemini','gpt'],cwd:home,permission:'project'});f.manager.configure({enabled:true,agent:'gpt',grants:[f.grant(f.room),f.grant(other)]});
  makeWork(f.store,f.hub,f.room,{binding:'老板',source:'先前事项',sourceId:'old',tasks:[{id:'旧步骤',agent:'gemini',role:'make',text:'旧稿'}]});
  const one=f.submit('让 Claude 负责审核本轮文稿。');await until(()=>one().state==='failed'||f.calls.length);assert.equal(f.calls.length,0);assert.match(one().reply,/步骤依赖不明确/);
  multi=true;const two=f.submit('请'+other.name+'让 Gemini 撰写本轮材料；'+f.room.name+'让 Claude 审核。');await until(()=>two().state==='failed'||f.calls.length);assert.equal(f.calls.length,0);assert.match(two().reply,/步骤依赖不明确/);
});
