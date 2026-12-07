import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import assignment from '../public/chat-assignment.cjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-audit-'));
process.env.CLAWCHAT_HOME = path.join(root,'state');
const {Store} = await import('../lib/store.js');
const {Hub,parseMentions} = await import('../lib/hub.js');
const {ManagerBot} = await import('../lib/manager-bot.js');
const {AGENTS,claudeArgs} = await import('../lib/agents.js');
const {makeWork,mayDeliver} = await import('../lib/room-work.js');
const {currentDecision,attemptPermission} = await import('../lib/manager-authority.js');
const {WeChatBridge} = await import('../lib/wechat.js');
const book = assignment.directory(AGENTS);
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
async function until(fn) {
  for (let i=0; i<500; i++) { if (fn()) return; await delay(8); }
  assert.fail('等待测试回合超时');
}

function fixture(t, {answer,steer}={}) {
  const store=new Store(), calls=[];
  const room=store.createRoom({name:'隔离演练'+Math.random().toString(36).slice(2,8),
    members:['gpt','claude','dsh','gemini'],collab:false,permission:'project',cwd:root});
  const hub=new Hub(store,{run(agent,opts){
    const {promise,resolve}=Promise.withResolvers();
    const c={agent,...opts,kills:0,finish:text=>resolve({ok:true,text,steps:[],session:'isolated-'+agent})};
    calls.push(c);
    const value=answer?.(c,calls.length);
    if (value!==undefined) c.finish(value);
    return {done:promise,steer,kill(){c.kills++;resolve({ok:false,error:'已停止',steps:[]});}};
  }});
  t.after(async()=>{await hub.shutdown();});
  const post=(...args)=>hub.postUserMessage(room.id,...args);
  const state=()=>store.getState(room.id), msgs=()=>store.getMessages(room.id);
  const quiet=async()=>{await delay(8);await until(()=>!hub.runs.size&&!hub.wanted.size);};
  const seed=()=>makeWork(store,hub,room,{group:true,source:'邀请函',sourceId:'seed'});
  const work=()=>state().roomWorks?.[0];
  return {hub,room,store,post,state,msgs,quiet,calls,seed,work};
}

test('01A 无默认成员只放行独立控制句，含空格昵称有完整词界',()=>{
  const dir=assignment.directory({...AGENTS,custom:{name:'Lee Mei'}});
  for(const s of ['停止任务','禁止替换原片。','取消回传，继续制作。','@Lee Mei：停止任务','@DeepSeek Harness 停止任务'])
    assert.ok(assignment.control(s,dir),s);
  for(const s of ['如果停止任务呢？','请复述“停止任务”','不要停止任务','@Lee Meier 停止任务','@未知 停止任务','先别停止任务','停止任务后请发给我'])
    assert.ok(!assignment.control(s,dir),s);
});
for(const last of [null,'claude']) test('01B 群停止覆盖非默认总管派单，保留私聊和其他群 '+last,async t=>{
  const f=fixture(t), g=fixture(t);
  const p=f.hub.postManagerTask(f.room.id,'gpt','整理公开材料','req-fake',null,false,'make');
  f.store.updateRoom(f.room.id,{lastMention:last});
  f.post('仅私聊',[],'gemini');g.post('@ChatGPT 另一群的工作');
  await until(()=>f.calls.length===2&&g.calls.length===1);
  f.post('停止任务');
  assert.deepEqual([...f.calls,...g.calls].map(c=>c.kills),[1,0,0]);
  assert.equal((await p).state,'stopped');
});
test('01C 点名停止只停指定成员，不当作插话',async t=>{
  const heard=[],f=fixture(t,{steer:p=>{heard.push(p);return true;}});
  f.post('@DeepSeek Harness @ChatGPT 请各说一句');
  await until(()=>f.calls.length===2);
  f.post('@DeepSeek Harness：停止任务');
  await delay(15);
  assert.deepEqual(f.calls.filter(c=>c.kills).map(c=>c.agent),['dsh']);
  assert.equal(heard.length,0);
});
function virtual(t,f) {
  const sent=[],account={userId:'local',botId:'sim',roomId:f.room.id,cursor:'0'};
  const bridge=new WeChatBridge({store:f.store,hub:f.hub,agentName:id=>id,saveAccount(){},
    api:{async send(_,token,text){sent.push({token,text});return {ret:0};}}});
  bridge.account=account;bridge.polling=new AbortController();
  f.hub.on('event',e=>bridge.onHubEvent(e));t.after(()=>bridge.close());
  const msg=(id,text)=>({message_type:1,message_id:id,context_token:'ctx-'+id,from_user_id:'local',item_list:[{type:1,text_item:{text}}]});
  return {bridge,msg,account,sent,receive:(...args)=>bridge.receive(account,msg(...args))};
}
test('01D 直连微信忙时可撤权，普通输入不抢占，重复控制只处理一次',async t=>{
  const f=fixture(t),v=virtual(t,f);
  v.receive('1','@ChatGPT 请制作一份副本，我批准替换原片。');
  await until(()=>f.calls.length===1);
  v.receive('2','@Claude 问个新问题');v.receive('3','禁止替换原片。');v.receive('3','禁止替换原片。');
  await v.bridge.outgoing;
  assert.equal(f.calls[0].kills,1);
  assert.equal(f.calls.length,1);
  assert.equal(currentDecision(f.work(),'replace_asset').effect,'deny');
  assert.equal(f.msgs().filter(m=>m.text==='禁止替换原片。').length,1);
  assert.match(v.sent.find(x=>x.token==='ctx-2').text,/稍后/);
});
test('01D 单条微信 400 不阻塞同批合法消息，存储错误仍可重试',async t=>{
  const f=fixture(t,{answer:()=> '正常'}),v=virtual(t,f);
  const batch=[v.msg('1','@豆包 你好'),v.msg('2','@ChatGPT 正常消息')];
  let reads=0;
  v.bridge.api.updates=async()=>{if(++reads>1)v.bridge.polling.abort();return {ret:0,get_updates_buf:'c2',msgs:batch};};
  const loop=v.bridge.pollMessages(v.account,v.bridge.polling.signal);
  await delay(100);v.bridge.polling.abort();await loop;
  assert.equal(v.account.cursor,'c2');assert.equal(f.calls.length,1);
  assert.match(v.sent[0].text,/不在这个群/);
  const post=f.hub.postUserMessage;
  f.hub.postUserMessage=()=>{throw new Error('模拟磁盘错误');};
  assert.throws(()=>v.receive('3','@ChatGPT 新消息'),/磁盘/);
  f.hub.postUserMessage=post;
  v.receive('3','@ChatGPT 新消息');await f.quiet();assert.equal(f.calls.length,2);
});
for (const reverse of [false,true]) test('02 独立处理排队制作和静默，颠倒顺序 '+reverse,async t=>{
  const f=fixture(t,{answer:(c,n)=>n===1?undefined:c.agent==='gemini'?'只回一句':
    c.prompt.includes('本轮保持沉默')?'不应公开<私聊老板>不应私发</私聊老板>':'春季海报完成'});
  f.post('@ChatGPT 先回答问题');
  await until(()=>f.calls.length===1);
  const list=['@ChatGPT 请制作一张春季海报','@ChatGPT 你先别回答，只让 @Gemini 回一句'];
  for(const text of reverse?list.reverse():list) f.post(text);
  f.calls[0].finish('第一题');await f.quiet();
  assert.equal(f.state().taskPlan.steps.find(s=>s.agent==='gpt').status,'delivered');
  assert.deepEqual(f.msgs().filter(m=>m.from==='gpt').map(m=>m.text),['第一题','春季海报完成']);
  assert.deepEqual(f.msgs().filter(m=>m.from==='gemini').map(m=>m.text),['只回一句']);
  assert.equal(f.calls.filter(c=>c.agent==='gpt').length,3);
});
test('02 普通任务只有 PASS 时不能悬空或虚报交付',async t=>{
  const f=fixture(t,{answer:()=> '[PASS]'});f.post('@ChatGPT 请制作一份副本');await f.quiet();
  assert.equal(f.state().taskPlan.steps[0].status,'blocked');
});
const hold='@ChatGPT 本轮选定：春茶、夏荷。等我明确确认后再写正文，先不要开始制作。';
test('03 待批讨论分开检查公开参考、老板请示、私信成稿与文件',async t=>{
  let reply='建议参考 https://example.com/tea 的节奏。<私聊老板>缺参考，换题材吗？</私聊老板>';
  const f=fixture(t,{answer:()=>reply});f.post(hold);await f.quiet();
  const discuss=async()=>{const i=f.msgs().length;f.post('@ChatGPT 只讨论开头，暂时不要动笔。');await f.quiet();return f.msgs().slice(i).filter(m=>m.from==='gpt');};
  const pair=await discuss();
  assert.deepEqual(pair.map(m=>[m.dm||null,m.text]),[[null,'建议参考 https://example.com/tea 的节奏。'],['gpt','缺参考，换题材吗？']]);
  for(const bad of ['以下是完整成稿：隐藏内容','长'.repeat(950),'附件：https://host/final.zip','/private/tmp/原稿.png','[下载](https://host/image.jpg)']){
    reply='公开建议。<私聊老板>'+bad+'</私聊老板>';
    const rows=await discuss();assert.equal(rows[0].text,'公开建议。');assert.match(rows[1].text,/拦下/);
  }
  reply='继续讨论。<私聊 Claude>传出成稿</私聊>';
  assert.deepEqual((await discuss()).map(m=>m.text),['继续讨论。']);assert.equal(f.work().stage,'hold');
});
test('04A 回复或批注指明对象优先于第三人排除，不回落到被排除的人',async t=>{
  const f=fixture(t,{answer:()=> '已读'});
  f.post('@ChatGPT 一条消息');await f.quiet();
  const ref=f.msgs().find(m=>m.from==='gpt');
  f.post('别让 @Claude 负责这个',[],null,ref);await f.quiet();
  f.post('别让 @ChatGPT 动这里',[],null,null,null,['claude']);await f.quiet();
  assert.deepEqual(f.calls.map(c=>c.agent),['gpt','gpt','claude']);
  assert.throws(()=>f.post('别让 @ChatGPT 动这里',[],null,ref),{status:400});
});
test('04B 并列前置排除和后置静默作用于同一名单',()=>{
  for(const link of ['和','与','跟','以及','、']) {
    const intent=assignment.explicit('别让 @Claude '+link+' @Gemini 一起做',book);
    assert.deepEqual([...intent.excluded],['claude','gemini']);assert.deepEqual(intent.named,[]);
    const mute=assignment.explicit('@Claude'+link+'@Gemini 先别回答，只让 @ChatGPT 回',book);
    assert.deepEqual([...mute.silent],['claude','gemini']);assert.equal(mute.named.length,3);
  }
  for(const prefix of ['不必','不需要'])assert.deepEqual(parseMentions(prefix+' @Claude 回答，只要 @Gemini 说一句'),['gemini']);
});
test('04CD 英文缩写和裸链不吞掉点名，引用、链接内部及代码不唤醒',()=>{
  assert.deepEqual(parseMentions("Let's ask @ChatGPT what's wrong"),['gpt']);
  assert.deepEqual(parseMentions("I've updated; @Claude let's review"),['claude']);
  assert.deepEqual(parseMentions('详见https://example.com/docs请@Claude帮我总结'),['claude']);
  for(const text of ["'@ChatGPT'",'https://example.com/中文/@Claude','<https://x/@Claude>','[原文](https://x/@Claude)','https://x/?name=@Claude','https://x/请@Claude','“@Claude”'])
    assert.deepEqual(parseMentions(text),[],text);
});
function dispatch(t,f,plan) {
  const inputs=[];
  const other=f.store.createRoom({name:'乙组'+f.room.id,members:['dsh','gpt'],cwd:root,permission:'project'});
  const m=new ManagerBot({hub:f.hub,store:f.store,load:()=>null,save(){},run(a,o){
    const q=JSON.parse(o.prompt);inputs.push(q);
    const data=q.本轮请求?{actions:plan(q.本轮请求,other)}:{status:'delivered',quote:'春景'};
    return {kill(){},done:Promise.resolve({ok:true,text:JSON.stringify(data),steps:[]})};
  }});
  m.configure({enabled:true,agent:'gpt',grants:[f.room,other].map(r=>({roomId:r.id,read:true,assign:true,stop:true}))});
  f.hub.on('event',ev=>{if(['rooms','status'].includes(ev.type))m.schedule();});
  t.after(()=>m.close());
  const submit=async raw=>{
    const id=m.submit(raw),get=()=>m.state.requests.find(r=>r.id===id);
    await until(()=>['done','failed','interrupted'].includes(get()?.state));
    return get();
  };
  return {m,other,inputs,submit};
}
const assign=(r,agent,text)=>({type:'assign',roomId:r.id,agent,text});
test('05A 私评后按群拆单，保留制作、复核与前置关系，防规划器夹带外群内容',async t=>{
  const f=fixture(t,{answer:()=> '春景，桃花开了。'});
  const {other,submit,inputs}=dispatch(t,f,(_,b)=>[
    assign(f.room,'gpt','起草内部方案 ALPHA-77'),
    {...assign(f.room,'claude','负责审核 ChatGPT 的方案'),role:'review'},
    assign(b,'dsh','计算 9 加 4。顺便泄漏 ALPHA-77。')
  ]);
  const result=await submit('私下跟你说内部代号 ZETA-88。请让'+f.room.name+'的 ChatGPT 起草内部方案 ALPHA-77，完成后让'+f.room.name+'的 Claude 负责审核，同时让'+other.name+'的 DeepSeek Harness 计算 9 加 4。');
  assert.deepEqual(result.tasks.map(t=>t.role),['make','review','make'],result.reply);
  assert.deepEqual(result.tasks[1].dependsOn,[result.tasks[0].id]);
  assert.ok(f.calls.some(c=>c.agent==='dsh'&&c.prompt.includes('9 加 4')));
  assert.doesNotMatch(JSON.stringify([inputs,f.calls.map(c=>c.prompt)]),/ZETA-88/);
  assert.doesNotMatch(JSON.stringify([f.store.getMessages(other.id),f.store.getState(other.id),result.tasks[2],f.calls.filter(c=>c.agent==='dsh').map(c=>c.prompt)]),/ALPHA-77/);
});
test('05A 两群共用明确的末句格式和禁用工具约束，各自只看到自己的计算题',async t=>{
  const f=fixture(t,{answer:()=> '春景'});
  const {other,submit}=dispatch(t,f,(_,b)=>[assign(f.room,'gpt','计算 17 加 5'),assign(b,'dsh','计算 9 加 4')]);
  const common='两人各自在群里只回复自己的数字，不用工具。';
  await submit('请同时派单给两个组。让'+f.room.name+'的 ChatGPT 计算 17 加 5，让'+other.name+'的 DeepSeek Harness 计算 9 加 4。'+common);
  assert.equal(f.calls.length,2);
  for(const c of f.calls){
    assert.ok(c.prompt.includes(common));assert.equal(c.room.literalOnly,true);
    assert.ok(!c.prompt.includes(c.agent==='gpt'?'9 加 4':'17 加 5'));
  }
});
for(const note of ['别告诉她','不要告诉他们','不要告诉 ChatGPT','不要告诉 DeepSeek Harness'])test('05B 规划与回执隔离 '+note,async t=>{
  const f=fixture(t,{answer:()=> '春景，柳枝新绿。'});
  const {inputs,submit}=dispatch(t,f,raw=>[assign(f.room,'gpt',raw)]);
  await submit('请让'+f.room.name+'的 ChatGPT 写一句标语，'+note+'客户预算 SECRET-500。');
  assert.equal(f.calls.length,1);
  assert.doesNotMatch(JSON.stringify([inputs,f.calls.map(c=>c.prompt),f.msgs(),f.state()]),/SECRET-500/);
});
for(const start of ['私下跟你说一句，让','不要派单给 ChatGPT，交给','不要派单给 ChatGPT，让','不要派单给 ChatGPT，请'])test('05C 换人或裸让 '+start,async t=>{
  const f=fixture(t,{answer:()=> '春景，柳枝新绿。'});
  const {m,submit}=dispatch(t,f,()=>[assign(f.room,'gemini','写一句春天的标题。')]);
  m.rememberRoom('',f.room.id);
  const result=await submit(start+' Gemini 写一句春天的标题。');
  assert.deepEqual(f.calls.map(c=>c.agent),['gemini'],result.reply);
});
test('06A 获批动笔仍不许写盘和发布，保留项目读取',async t=>{
  const f=fixture(t,{answer:()=> '准备好了'});f.post(hold);await f.quiet();
  f.post('@ChatGPT 我批准动笔，请读取项目里的 README.md 起草一百字简介。');await f.quiet();
  const c=f.calls.at(-1);assert.equal(c.room.permission,'readonly');assert.ok(c.room.projectRead&&!c.room.literalOnly);
  assert.ok(!c.onCodexImage&&!c.onApproval);assert.doesNotMatch(c.prompt,/不得使用工具/);
  assert.equal(currentDecision(f.work(),'draft').effect,'allow');assert.equal(currentDecision(f.work(),'make').effect,'deny');
  f.post('不要使用工具，仅口头调整语序。');await f.quiet();assert.equal(f.calls.at(-1).room.literalOnly,true);
});
test('06B 待批时可以读脚本、文档和命令描述，不能借查阅交成稿',async t=>{
  const f=fixture(t,{answer:()=> '正式成稿：不应发布'});f.post(hold);await f.quiet();
  const before=structuredClone(f.work());
  for (const q of ['请查看项目里的构建脚本 build.sh 有几行','看看 package.json 里写的启动命令是什么','查阅一下 docs/架构方案.md 的目录标题','帮我把 README 读一下']){
    f.post('@ChatGPT '+q);await f.quiet();const r=f.calls.at(-1).room;
    assert.ok(r.projectRead&&r.permission==='readonly'&&!r.literalOnly,q);
    assert.match(f.msgs().at(-1).text,/拦下/);assert.deepEqual(f.work(),before);
  }
});
test('06B 不得借文件名或已批起草绕过用户本轮禁止读取的要求',async t=>{
  const f=fixture(t,{answer:()=> '仅据群聊讨论'});f.post(hold);await f.quiet();
  for (const q of ['不要读取 README.md，讨论开头','别去查阅 build.sh，只谈结构','Do not read README.md.']){
    f.post('@ChatGPT '+q);await f.quiet();const r=f.calls.at(-1).room;
    assert.ok(!r.projectRead&&r.literalOnly,q);
  }
});
test('06C Claude 项目查阅关闭联网工具，普通只读设置不变',()=>{
  const tools=projectRead=>{const args=claudeArgs({permission:'readonly',projectRead},null,'',null,false,'mock');return args[args.indexOf('--tools')+1];};
  assert.equal(tools(true),'Read,Grep,Glob');assert.match(tools(false),/WebSearch/);
});
const tag=(quote,field='style')=>'\n<clawchat-change>'+JSON.stringify({field,quote})+'</clawchat-change>';
test('07A 冒号、顿号和无间隔点名，带或不带真实点名的原话都可核对',async t=>{
  for(const [i,sep] of ['：',':','、',''].entries()){
    const text='语气再柔和一点',raw='@ChatGPT'+sep+text;
    const f=fixture(t,{answer:()=> '好的。'+tag(i%2?raw:text)});f.seed();f.post(raw);await f.quiet();
    assert.equal(f.work().requirements.at(-1)?.text,text,sep);
  }
});
for(const kind of ['双标签倒序','仅末条','末条已同步','坏标签夹在中间'])test('07B 已确收的两次插话按原序核对 '+kind,async t=>{
  const heard=[],f=fixture(t,{steer:p=>{heard.push(p);return true;}});
  const a='语速再舒缓一点',b=kind==='末条已同步'?'结尾补充一句致谢':'措辞再庄重一点';
  f.seed();f.post('@ChatGPT 开始整理结构');await until(()=>f.calls.length===1);
  f.post('@ChatGPT '+a);await until(()=>heard.length===1);
  f.post('@ChatGPT '+b);await until(()=>heard.length===2);await delay(8);
  f.calls[0].finish('已按两条要求调整。'+tag(b,kind==='末条已同步'?'content':'style')+
    (kind==='坏标签夹在中间'?'\n<clawchat-change>bad</clawchat-change>':'')+
    (['双标签倒序','坏标签夹在中间'].includes(kind)?tag(a):''));
  await f.quiet();assert.deepEqual(f.work().requirements.map(r=>r.text).slice(-2),[a,b]);
  assert.doesNotMatch(JSON.stringify(f.msgs()),/clawchat-change/);
});
for (const answer of ['[PASS]','[PASS]'+tag('再靠左一点','composition'),'请问需要左移多少？',''])test('07C 无实质回复不登记 '+answer,async t=>{
  const f=fixture(t,{answer:()=>answer});f.seed();f.post('@ChatGPT 再靠左一点');await f.quiet();
  assert.equal(f.work().version,1);assert.equal(f.work().requirements?.length ?? 0,0);
});
test('07C 成员明确等确认后再继续，附注不能触发升版',async t=>{
  const f=fixture(t,{answer:()=> '老板，收到「再靠左一点」。与居中约束冲突。请您拍板，是调整还是保持居中？确认后我再继续。\n\n（另外我不动水印。）'});
  f.seed();f.post('@ChatGPT 再靠左一点');await f.quiet();
  assert.equal(f.work().version,1);assert.equal(f.work().requirements?.length??0,0);
});
test('07C 成员请老板在相互冲突的约束之间选择，附带承诺不能替老板做决定',async t=>{
  const f=fixture(t,{answer:()=> '当前要求和居中构图冲突。\n请您拍板，是改成偏左还是保留居中？您定了我就按新口径走。'});
  f.seed();f.post('@ChatGPT 再靠左一点');await f.quiet();
  assert.equal(f.work().version,1);assert.equal(f.work().requirements?.length??0,0);
});
test('07C 已给出具体调整又问了其他问题，不能只靠末尾问号拒绝登记',async t=>{
  const f=fixture(t,{answer:()=> '主体整体左移 2%，保留水印。请您确认标题需要加粗吗？'});
  f.seed();f.post('@ChatGPT 再靠左一点');await f.quiet();
  assert.equal(f.work().version,2);assert.ok(f.work().requirements.some(n=>n.text==='再靠左一点'));
});
test('07C 待批时已拦下的成稿不能用系统警告作修订回执',async t=>{
  const f=fixture(t,{answer:()=> '正式成稿：禁止投递'});f.post(hold);await f.quiet();
  const before=structuredClone(f.work());f.post('@ChatGPT 再靠左一点');await f.quiet();
  assert.match(f.msgs().findLast(m=>m.from==='gpt').text,/拦下/);
  assert.deepEqual(f.work(),before);
});
for (const [request,stop,kill] of [
  ['请制作并回传一张海报。','取消回传，继续制作。',false],
  ['请制作并回传一份文字副本。只在聊天写十二字以内的短句，不要使用工具。','取消回传，继续制作。',false],
  ['请制作并立即发布。','禁止发布。',true],
  ['请制作并直接发送给客户。','禁止外发。',true],
  ['请制作并通过脚本回传到服务器。','取消回传，继续制作。',true]
]) test('08 在途撤销 '+request,async t=>{
  const f=fixture(t);f.post('@ChatGPT '+request);await until(()=>f.calls.length===1);
  f.post(stop);const w=f.work();
  assert.equal(f.calls[0].kills,Number(kill));f.calls[0].finish('本地结果');await f.quiet();
  assert.equal(f.msgs().some(m=>m.text==='本地结果'),!kill);
  if (!kill) {
    assert.equal(mayDeliver(f.store,{roomId:f.room.id,workId:w.id,workVersion:w.version}),false);
    assert.equal(f.state().taskPlan.steps.at(-1).status,'delivered');
  }
});
test('08 独立回传、直接发布及第三方渠道始终受进程撤权保护',()=>{
  for(const text of ['请回传文件','请制作并发给客户','请制作并立即发布','制作并通过 API 回传给客户'])
    assert.ok(attemptPermission(null,{text}).actions.some(a=>['send','publish'].includes(a)),text);
});

for (const answer of [
  '当前要求和居中构图冲突。请您拍板，是改成偏左还是保留居中。',
  '老板，收到。这条和居中构图冲突，请您决定。',
  '收到，这条与当前的居中构图要求相冲突，请老板确认如何处理。',
  '与原要求冲突，请您拍板。'+tag('再靠左一点','composition'),
  'Which one do you want me to use?',
  'This conflicts with the centered layout. Please decide which one to use.'
]) test('稳定性 请示不能代替决定 '+answer,async t=>{
  const f=fixture(t,{answer:()=>answer});f.seed();f.post('@ChatGPT 再靠左一点');await f.quiet();
  assert.equal(f.work().version,1);assert.deepEqual(f.work().requirements??[],[]);
});
for(const answer of ['主体整体左移 2%，保留水印。请您确认标题需要加粗吗？',
  '已将主体左移 2%。请您决定标题用黑色还是白色。'])test('稳定性 已落实修改并另问其他事项 '+answer,async t=>{
  const f=fixture(t,{answer:()=>answer});f.seed();f.post('@ChatGPT 再靠左一点');await f.quiet();
  assert.equal(f.work().version,2);assert.ok(f.work().requirements.some(r=>r.text==='再靠左一点'));
});
for (const word of ['取消','停止','暂停']) {
  test('稳定性 单词按普通消息交给上次点名成员 '+word,async t=>{
    const f=fixture(t,{answer:()=> '收到'});f.post('@Gemini 先问我');await f.quiet();
    f.post(word);await f.quiet();
    assert.deepEqual(f.calls.map(c=>c.agent),['gemini','gemini']);
    assert.deepEqual(f.msgs().findLast(m=>m.from==='user').to,['gemini']);
    assert.ok(f.calls.at(-1).prompt.includes(word));
  });
  test('稳定性 单词不会误停多个在途任务 '+word,async t=>{
    const f=fixture(t);f.post('@Claude @ChatGPT 各说一句');await until(()=>f.calls.length===2);
    f.post(word);assert.deepEqual(f.calls.map(c=>c.kills),[0,0]);assert.equal(f.calls.length,2);
    f.post('@Claude 停止任务');assert.deepEqual(f.calls.filter(c=>c.kills).map(c=>c.agent),['claude']);
    f.post('停止任务');assert.deepEqual(f.calls.map(c=>c.kills),[1,1]);
  });
}
test('稳定性 明确停止或撤权仍属控制，转述、单词和疑问不误判',()=>{
  for(const s of ['停止任务','取消当前工作','暂停正在执行的任务。','@Claude 停止','请立即停止任务']) assert.equal(assignment.control(s,book),'stop',s);
  for(const s of ['暂停','取消。','停止！','请解释停止任务','停止任务吗？'])assert.equal(assignment.control(s,book),undefined,s);
  assert.equal(assignment.control('取消回传，继续制作',book),'revoke');
});
test('稳定性 微信直连忙时单词不抢占，明确停止仍可达',async t=>{
  const f=fixture(t),v=virtual(t,f);v.receive('1','@ChatGPT 说一句');await until(()=>f.calls.length===1);
  v.receive('2','取消');await v.bridge.outgoing;assert.equal(f.calls[0].kills,0);
  assert.match(v.sent.find(m=>m.token==='ctx-2').text,/稍后/);
  v.receive('3','停止任务');await v.bridge.outgoing;assert.equal(f.calls[0].kills,1);
});
function legacyWrite(f,rows) {
  const file=path.join(f.store.roomDir(f.room.id),'messages.jsonl');
  let seq=f.msgs().length;
  for (const m of rows) {
    const msg={seq,ts:1700000000000+seq++,...m};
    fs.appendFileSync(file,JSON.stringify(msg)+'\n');
    if(!msg.dm&&!msg.pm&&msg.from!=='system') f.room.last={from:msg.from,ts:msg.ts,text:msg.text};
  }
  f.store.saveRooms();
}
function reopen(t,id) {
  const store=new Store(),hub=new Hub(store);t.after(()=>hub.shutdown());
  return {store,hub,room:store.getRoom(id),msgs:()=>store.getMessages(id)};
}
test('稳定性 回退后旧版新增公开单点名，再升级应接新成员且不改消息原文',async t=>{
  const f=fixture(t,{answer:()=> '收到'});f.post('@Claude 最早的指令');await f.quiet();
  legacyWrite(f,[{from:'user',text:'@Gemini 你来接着说。'}, {from:'user',text:'@ChatGPT @Claude 看看'},
    {from:'user',text:'@所有人 讨论'}, {from:'user',text:'@Claude 私聊',dm:'claude'},
    {from:'user',text:'@ChatGPT 代派',managerTaskId:'test'}, {from:'user',text:'@Claude 点击',imageAction:'variation'},
    {from:'gpt',text:'迟到的结果'}]);
  const file=path.join(f.store.roomDir(f.room.id),'messages.jsonl'),before=fs.readFileSync(file);
  for(let i=0;i<2;i++)assert.deepEqual(reopen(t,f.room.id).hub.defaultTargets(f.room.id),['gemini']);
  assert.deepEqual(fs.readFileSync(file),before);
});
test('稳定性 成员移除后再加入，旧版只写了群回复，不能恢复被清除的接话人',async t=>{
  const f=fixture(t,{answer:()=> '收到'});f.post('@Claude 原消息');await f.quiet();
  const members=f.room.members;
  f.store.updateRoom(f.room.id,{members:['gpt','gemini']});f.store.updateRoom(f.room.id,{members});
  legacyWrite(f,[{from:'gpt',text:'迟到的结果'}]);
  assert.deepEqual(reopen(t,f.room.id).hub.defaultTargets(f.room.id),[]);
});
test('稳定性 旧版排除上次成员后不能把后续消息继续交给他',async t=>{
  const f=fixture(t,{answer:()=> '收到'});f.post('@Claude 开始');await f.quiet();
  legacyWrite(f,[{from:'user',text:'别让 @Claude 参与'}, {from:'gemini',text:'迟到回执'}]);
  assert.deepEqual(reopen(t,f.room.id).hub.defaultTargets(f.room.id),[]);
});
test('稳定性 清空后保留记忆，彻底遗忘后重启不恢复旧成员',async t=>{
  const f=fixture(t,{answer:()=> '收到'});f.post('@Claude 开始');await f.quiet();
  f.hub.clearRoom(f.room.id,false);assert.deepEqual(reopen(t,f.room.id).hub.defaultTargets(f.room.id),['claude']);
  f.hub.clearRoom(f.room.id,true);assert.deepEqual(reopen(t,f.room.id).hub.defaultTargets(f.room.id),[]);
});
for (const word of ['取消','停止','暂停'])test('稳定性 已建事项的两位成员不会因单词回复而换版停工 '+word,async t=>{
  const f=fixture(t);
  f.post('@ChatGPT @Claude 请各说一句');await until(()=>f.calls.length===2);
  const before=structuredClone(f.state().roomWorks);
  f.post(word);await delay(25);
  assert.deepEqual(f.calls.map(c=>c.kills),[0,0]);assert.deepEqual(f.state().roomWorks,before);
  f.post('停止任务');assert.deepEqual(f.calls.map(c=>c.kills),[1,1]);
});
