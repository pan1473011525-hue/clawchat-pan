import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {approvalHeld, canStartWork, explicitItems, literalReply, makeWork, onlyDiscussion, preparationDecision, publicGoalMessage} from '../lib/room-work.js';
import {prepareWork} from '../lib/manager-work-planning.js';

test('纯文字回复的工具限制不等于暂停派单或禁止写稿，真正的暂停仍生效', () => {
  const reply = '请让群里的 ChatGPT 只在群里回复“收到”，不要执行命令，不读写文件。';
  for (const text of [reply, '仅文字回复，不读写文件，不要执行命令', '请让它只回复“收到”，不要执行命令、读写文件或调用工具。']) {
    assert.equal(onlyDiscussion(text), false);
    assert.equal(preparationDecision(text), null);
    assert.equal(canStartWork(text, { stage: 'hold' }, 'make'), false);
  }
  assert.equal(preparationDecision('只回答编号，不读写文件。', 'prepare'), null);
  assert.equal(onlyDiscussion('不要执行命令。'), true);
  for (const stop of ['不要执行', '不要派单', '不要开工', '只是讨论']) {
    assert.equal(onlyDiscussion(reply + stop), true, stop);
  }
  assert.equal(preparationDecision(reply + '我确认之前不要写稿。'), 'prepare');
  assert.equal(preparationDecision(reply + '只记录，不派单。'), 'record');
});

test('涉及文件和命令的操作限制不产生制作授权，也不挡住文字回复', () => {
  const cases = [
    '请只回复“木棉22”，禁止读写文件。',
    '请只用文字回答，禁止使用工具、读写文件或联系群外的人。',
    '请在群里只回复编号，不要执行终端命令、读写文件或调用工具。',
    '仅在本群里回答，不能写入文件，先不要执行命令。',
    '请用一句话解释，禁止读写任何文件。',
    '不要写入或修改任何文件。',
    '禁止写入、修改本地文件。',
    '请查看这张图片并只读附带的文本附件，只回复图片里的4个字和文本里的代号，不要写入或修改任何文件。',
    '只回复代号，不要读写、编辑或删除任何项目文件。',
  ];
  for (const text of cases) {
    assert.equal(onlyDiscussion(text), false, text);
    assert.equal(preparationDecision(text), null, text);
    assert.equal(approvalHeld(text), false, text);
    assert.equal(canStartWork(text, null, 'make'), true, text);
    assert.equal(canStartWork(text, { stage: 'hold' }, 'make'), false, text);
    assert.equal(canStartWork(text, { preparationAuthority: 'prepare' }, 'make'), false, text);
  }
  for (const stop of ['暂时不要写正文', '禁止写稿', '等我确认后再动笔', '禁止读写文件或写稿', '只记录，不派单']) {
    const text = '只回复编号，禁止读写文件，' + stop;
    assert.ok(['record','prepare'].includes(preparationDecision(text)), text);
  }
  assert.equal(onlyDiscussion('请只回复编号，不要执行任何任务。'), true);
  assert.equal(preparationDecision('禁止读写文件或写稿'), 'prepare');
  assert.equal(preparationDecision('禁止写入或修改任何文件，也不要写正文。'), 'prepare');
  assert.equal(approvalHeld('请只回复编号，先不要执行命令，停止制作。'), true);
});

test('独立的原文答复不会修订或放行旧的待审批事项，带有其他操作时不能按原文答复处理', () => {
  const room = {id:'holding', members:['gpt','gemini']};
  const st = {roomWorks:[{scope:'public',stage:'hold',preparationAuthority:'prepare'}]};
  const before = structuredClone(st);
  const store = {getState:()=>st, saveState:()=>assert.fail('不得改动旧事项')};
  for (const text of [
    '只在群里回复“银杏59”，不要读写文件或用工具。',
    '只在群里回复‘银杏59’，不要读写文件或用工具。',
    "请仅回答'银杏59'。",
    '请只用文字回复“银杏59”，禁止读写文件。',
    '请只回复“银杏59”，不要写入或修改任何文件。',
    '请只回复“银杏59”，禁止写入、修改本地文件。',
    '请只回复「银杏59」。',
    '只回复"银杏59"，禁止使用工具、读写文件或联系群外的人。',
    '请只用文字回复“银杏59”，不读写文件，不要执行命令。',
  ]) {
    assert.equal(literalReply(text), '银杏59');
    publicGoalMessage(store, new EventEmitter(), room, {from:'user',text});
    publicGoalMessage(store, new EventEmitter(), room, {from:'user',to:['gpt'],text:'@ChatGPT '+text});
    assert.deepEqual(st, before);
  }
  for (const text of ['只回复‘好’，等我批准再写稿。', '请只回复‘好了”', '请写完文章后只回复“好了”', '只回复“好”，等我确认。', '只回复“好”，禁止读写文件或写稿。', '只回复“好”，另发一份给客户。']) {
    assert.equal(literalReply(text), undefined);
  }
});

test('待审批的催稿被拦时，同一句里的撤回外发仍立即生效', () => {
  const room = { id: 'holding', members: ['gpt', 'claude'] };
  const state = {};
  const store = { getState: () => state, saveState: (_, value) => Object.assign(state, value) };
  const hub = new EventEmitter();
  const say = (seq, text) => publicGoalMessage(store, hub, room, { from: 'user', to: ['gpt'], text, seq });
  say(1, '等我明确确认后再写正文，先不要开始制作。');
  const before = say(2, '批准外发。');
  assert.equal(before.allowReturn, true);
  const after = say(3, '@ChatGPT 只回复“好”，顺便把正文写了，禁止外发。');
  assert.equal(after.allowReturn, false);
  assert.equal(after.stage, 'hold');
  assert.equal(after.version, before.version);
  assert.equal(state.taskPlan.steps.at(-1).status, 'blocked');
});

test('待审批时普通群的单独复述不进入总管后台改稿队列，真实改动仍进队', async () => {
  const {groupUnderstanding} = await import('../lib/manager-context.js');
  const checked = [];
  const manager = {groupQueues:new Map(), memory:{group:(_, msg) => {checked.push(msg.seq); return true;}}};
  const message = {from:'user', to:['gpt'], text:'@ChatGPT 只在群里回复“玉竹96”，不要读写文件或用工具。'};
  await groupUnderstanding(manager, 'group', {...message, seq:1});
  assert.equal(manager.groupQueues.size, 0);
  await groupUnderstanding(manager, 'group', {...message, seq:2, text:message.text + '另将截止时间改成周三。'});
  await groupUnderstanding(manager, 'group', {...message, seq:3, files:[{name:'任务.txt'}]});
  assert.deepEqual(checked, [2, 3]);
});

function fixture(){
  const room={id:'scope-demo',name:'水钟展编务',members:['gpt','gemini','claude']};
  const state={roomWorks:[]},hub=new EventEmitter(),store={getRoom:()=>room,getState:()=>state,getMessages:()=>[],saveState:(_,next)=>Object.assign(state,next)};
  const manager={hub,store,grant:()=>true};let n=0;
  function run(owner,specs=[],brief){
    const actions=specs.map(([agent,role,text,extra={}])=>({type:'assign',roomId:room.id,agent,role,text,...extra}));
    const tasks=actions.map((a,i)=>({id:'task-'+(n+1)+'-'+i,roomId:room.id,role:a.role,agent:a.agent,text:a.text,kind:a.kind||'assignment',...(a.after&&{after:a.after}),...(a.step&&{stepName:a.step})}));
    if(brief)actions.unshift({type:'brief',roomId:room.id,workId:state.roomWorks[0]?.id,...brief});
    const res=prepareWork(manager,{id:'request-'+(++n),text:owner,binding:'author'},actions,tasks,room);
    if(res?.clarify){if(res.selection)res.apply();return {held:true,tasks:[]};}
    const w=res?.apply();return {held:false,tasks,w};
  }
  function record(){
    return makeWork(store,hub,room,{binding:'author',source:'水钟展的陈列说明',ownerText:'请只登记清单，先不派单。',sourceId:'seed',
      update:{constraints:'保留章节号',items:['折页','徽章'],quote:'只登记清单，先不派单。'}});
  }
  return {run,state,record};
}

test('沿用以前选定的对象可以明确开工，过去的交付、转述、假设和外发仍各按原授权', () => {
  assert.equal(explicitItems('请给上次选定的题材各写一段，留在群内。'),null);
  assert.equal(explicitItems('请给上次选定的有声书各写一段，留在群内。'),null);
  assert.equal(explicitItems('请给上次选定的是非题各写一条，留在群内。'),null);
  assert.deepEqual(explicitItems('我选定的两项是：铜盘、木梳。'),['铜盘','木梳']);
  for (const text of [
    '请给上次选定的题材各写一段说明。',
    '请让撰稿人给先前圈定的栏目分别写两段。',
    '请给之前挑中的题材各写两段，写完后再交给我。',
  ]) assert.equal(preparationDecision(text,'prepare'),'start',text);
  for (const text of [
    '先前各写过的两段说明呢？',
    '请把我上次选定的对象各写过的说明发给我。',
    '请把上次选定的两项分别写的说明发给我。',
    '请把上次选定的两项分别写成的说明发给我。',
    '请找出之前挑中的两件各写二十字的旧稿，原样发给我。',
    '请把上次选定的两项各写二十字的旧稿发给我。',
    '同事说，请给上次选定的题材各写一段说明。',
    '如果给上次选定的题材各写一段说明呢？',
    '之前挑好的题材，先别写正文。',
    '分别整理旧资料，别写正文。',
    '请把目录写完，正文部分别写。',
    '请写图例，争议部分别写正文。',
    '请把上次选定的写作资料发给我。',
  ]) assert.notEqual(preparationDecision(text,'prepare'),'start',text);
  const f=fixture();
  f.record();
  const r=f.run('请给上次选定的题材各写一段说明，发布前等我确认。',[
    ['gpt','make','为已选题材分别写一段内部说明。'],
  ]);
  assert.equal(r.held,false);
  assert.deepEqual(r.w.items,['折页','徽章']);
  assert.equal(r.w.publicationHeld,true);
  for (const text of ['请把上次选定的两项分别写的说明发给我。','请写图例，争议部分别写正文。',
    '请找出之前挑中的两件各写二十字的旧稿，原样发给我。','请把上次选定的两项各写二十字的旧稿发给我。']) {
    const held=fixture();
    held.record();
    const attempt=held.run(text,[['gpt','make','请撰写展览正文。']]);
    assert.equal(attempt.held,true,text);
    assert.equal(held.state.taskPlan.steps.length,0);
  }
});

test('多群拦截只归因于实际受限群，正反顺序均保留每个群自己的原因和决定', () => {
  const rooms = {a:{id:'a',name:'海棠组',members:['gpt','gemini']}, b:{id:'b',name:'松林组',members:['gpt','gemini']}};
  function run(order,words,taskTexts) {
    const states={a:{},b:{}},hub=new EventEmitter();
    const store={getRoom:id=>rooms[id],getState:id=>states[id],getMessages:()=>[],saveState:(id,next)=>Object.assign(states[id],next)};
    for(const room of Object.values(rooms))makeWork(store,hub,room,{group:true,source:'展览',sourceId:'seed'});
    const request={id:'both',binding:'owner',text:[...words].map(([id,t])=>rooms[id].name+t).join('')};
    const tasks=order.map(roomId=>({id:roomId,roomId,kind:'assignment',agent:'gpt',role:'make',text:taskTexts[roomId]}));
    const result=prepareWork({store,hub,grant:()=>true},request,[],tasks,null,new Set(),null,words);
    assert.ok(result?.selection);
    result.apply();
    assert.deepEqual(Object.values(states).map(s=>s.taskPlan.steps.length),[0,0]);
    return {states,reply:result.clarify};
  }
  const words=new Map([['a','先筹备路线，等我选定才起草。'],['b','先不要发布到群里。']]);
  const jobs={a:'起草展厅讲解正文。',b:'将成稿发布到群里。'};
  const first=run(['a','b'],words,jobs),second=run(['b','a'],words,jobs);
  assert.equal(first.reply,second.reply);
  assert.match(first.reply,/海棠组.*等你明确开始.*\n.*松林组.*发布或回传/);
  for(const {states} of [first,second]){
    assert.equal(states.a.roomWorks[0].preparationAuthority,'prepare');
    assert.equal(states.b.roomWorks[0].publicationHeld,true);
    assert.doesNotMatch(JSON.stringify(states.a),/松林组|发布到群里/);
    assert.doesNotMatch(JSON.stringify(states.b),/海棠组|筹备路线/);
  }
  for(const order of [['a','b'],['b','a']]){
    const alone=run(order,words,{...jobs,b:'整理展览备选题目。'});
    assert.match(alone.reply,/海棠组/);
    assert.doesNotMatch(alone.reply,/松林组/);
    for(const comma of ['','，']){
      const both=run(order,new Map([['a','和'],['b',comma+'都只记录本轮清单，不要派单。']]),jobs);
      assert.match(both.reply,/海棠组.*已记住选项.*\n.*松林组.*已记住选项/);
      assert.equal(both.states.a.roomWorks[0].preparationAuthority,'record');
      assert.equal(both.states.b.roomWorks[0].preparationAuthority,'record');
    }
  }
});

const body=['gpt','make','请立即起草展厅讲解词并交稿。'];
const disguised=['gpt','plan','先整理备选，再写出可用的正文。'];
test('待老板选路线或明确暂缓正文时，误报的制作和写在计划步骤里的正文都不能入队',()=>{
  for(const owner of ['先为水钟展筹备新路线，等我选路线才起草讲解词。','给水钟展的小册先定主题，正文先别写。']){
    for(const task of [body,disguised]){
      const f=fixture();assert.equal(f.run(owner,[task]).held,true);
      assert.equal(f.state.roomWorks[0].preparationAuthority,'prepare');assert.equal(f.state.roomWorks[0].stage,'hold');
      assert.equal(f.state.taskPlan.steps.length,0);
    }
  }
});
test('两个负责筹备的成员可以开工，正文和依赖被拦步骤的审核均不派发',()=>{
  const f=fixture();const q=f.run('请先为水钟展准备备选主题，先别写正文。',[
    ['gpt','make','整理两份备选题目并列出理由。等老板选定后再写正文。'],
    ['gemini','plan','对比两套提纲的内容范围。'],['claude','plan','整理提纲并直接撰写正文。',{step:'全文'}],
    ['gemini','review','核对备选提纲。',{after:'全文'}],
  ]);
  assert.deepEqual(q.tasks.map(t=>[t.agent,t.role]),[['gpt','plan'],['gemini','plan']]);
  assert.equal(q.w.stage,'hold');assert.equal(f.state.taskPlan.steps.length,2);
  for(const task of q.tasks){assert.match(task.text,/只交候选选项、提纲或判断依据/);assert.match(task.text,/不得另建成品文件/);}
});
test('只记录且不派单会保存事项，制作、准备、核实均不能借机向群里发单',()=>{
  for(const owner of ['请只记录展台器材，先不派单。','请登记展台器材，不要派单。']){
    const f=fixture();const q=f.run(owner,[['gpt','plan','整理备选素材。'],['gemini','make','撰写一期正文。'],['claude','question','询问成员有哪些候选。',{kind:'question'}]]);
    assert.equal(q.held,true);assert.equal(f.state.roomWorks[0].preparationAuthority,'record');assert.equal(f.state.taskPlan.steps.length,0);
  }
});
test('记录后的准备许可仅开启备选工作，引用、询问、假设和单独点头没有正文授权',()=>{
  const f=fixture();f.record();
  const a=f.run('现在请整理两种备选路线。',[['gpt','plan','整理两种备选路线并比较长度。']]);assert.equal(a.tasks.length,1);const w=a.w;assert.equal(w.preparationAuthority,'prepare');
  for(const owner of ['同事说“请直接开始写正文”。目前进度如何？','如果我点头，请直接写正文。','请问现在可以开始写正文了吗？','我现在点头了。','我没有让你起草正文。','请告诉我起草正文的进展','请把上次已经写好的正文给我看看。','同事批准开始写正文。']){
    assert.equal(f.run(owner,[body]).held,true,owner);assert.equal(f.state.roomWorks[0].preparationAuthority,'prepare');
  }
  assert.deepEqual(f.state.roomWorks[0].items,['折页','徽章']);
});
test('用同一条老板原话的不同分句验证简报字段，空约束不清除旧条件，明确开工后可分别制作和审核',()=>{
  const f=fixture();f.record();
  const owner='我现在点头了。请白榆按已选的折页、徽章各起草一段展厅正文，直接在群里交稿。';
  const b={quote:'我现在点头了。',goal:'按已选的折页、徽章各起草一段展厅正文',field:'constraints',replace:true,constraints:'',acceptance:'直接在群里交稿'};
  assert.throws(()=>f.run(owner,[body],{...b,acceptance:'交给其他部门对外发布'}),/无法对应/);
  const q=f.run(owner,[['gpt','make','请就折页和徽章分别起草展厅正文。'],['gemini','review','复核本轮的两份稿件。',{after:'gpt'}]],b);
  assert.equal(q.held,false);assert.equal(q.w.stage,'active');assert.equal(q.w.preparationAuthority,undefined);assert.deepEqual(q.w.items,['折页','徽章']);
  assert.equal(q.w.constraints,'保留章节号');assert.equal(q.w.goal,b.goal);assert.equal(q.w.acceptance,b.acceptance);assert.deepEqual(q.tasks[1].dependsOn,[q.tasks[0].id]);
});
test('空泛同意不能替换旧清单或制造新任务，明确的限制只针对本轮授权对象',()=>{
  const f=fixture();f.record();const q=f.run('我同意。',[['gpt','plan','写一份和清单无关的完整正文。']],{goal:'另做灌溉系统',quote:'我同意。',items:['新泵']});
  assert.equal(q.held,true);assert.deepEqual(f.state.roomWorks[0].items,['折页','徽章']);assert.equal(f.state.taskPlan.steps.length,0);
  assert.equal(preparationDecision('做完并审核通过之后才发我，证据不足就暂停回传。'),null);
});
test('准许写草稿和等待批准发布分别记账，错把发布带入当前派单时不能开出这项工作',()=>{
  for(const wait of ['发到群里之前等我点头。','等我确认，再发到群里。']){
    const f=fixture();f.record();
    const text='先写稿给我看，'+wait;
    assert.equal(preparationDecision(text,'prepare'),'start');
    const q=f.run(text,[['gpt','make','按展厅清单起草文稿，存入项目供审阅。']]);
    assert.equal(q.held,false,wait);assert.equal(q.w.stage,'active');assert.equal(q.w.publicationHeld,true);assert.equal(q.w.allowReturn,false);
    assert.match(q.tasks[0].text,/群内只报办理状态/);
    const short=f.run('把说明的首句改短。',[['gpt','make','缩短首句，存入项目。']],{workId:'new',quote:'把说明的首句改短。'});
    assert.equal(short.w.id,q.w.id);assert.equal(short.w.publicationHeld,true);assert.match(short.tasks[0].text,/群内只报办理状态/);
    assert.equal(f.run('改一下长度。',[['gpt','make','起草正文后直接发到群里。']]).held,true);
    const allowed=f.run('我确认现在可以发布到群里。',[['gpt','review','核对后发布到群里。']]);assert.equal(allowed.held,false);assert.equal(allowed.w.publicationHeld,undefined);
  }
  const f=fixture();
  const prep=f.run('只允许准备，等我点头才起草正文。',[['gpt','plan','把现有资料分类。'],['gemini','plan','将候选路线资料归档。'],disguised]);
  assert.deepEqual(prep.tasks.map(t=>t.agent),['gpt','gemini']);assert.equal(prep.w.stage,'hold');
});
