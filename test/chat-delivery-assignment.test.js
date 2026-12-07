import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import address from '../public/chat-assignment.cjs';
import format from '../public/message-format.cjs';
import links from '../public/local-links.cjs';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-delivery-')));
process.env.CLAWCHAT_HOME = path.join(root, 'data');
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');
const { AGENTS, setMemberName } = await import('../lib/agents.js');
const { existingDeliveryRequest, retrieveChatDelivery } = await import('../lib/chat-delivery.js');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lKgAAAAASUVORK5CYII=', 'base64');
after(() => fs.rmSync(root, { recursive: true, force: true }));

function group(options = {}) {
  const store = new Store();
  const cwd = fs.mkdtempSync(path.join(root, 'project-'));
  const room = store.createRoom({ name:'验收', cwd, members:['claude', 'gpt'], defaultTarget:'last', ...options });
  return { store, room };
}
async function idle(hub) {
  for (let i = 0; i < 250 && (hub.runs.size || hub.sideRuns.size || hub.wanted.size); i++) await delay(5);
  assert.equal(hub.runs.size + hub.sideRuns.size + hub.wanted.size, 0);
}

test('输入和派单使用同一成员表，保留多开、昵称、改派和引用边界', () => {
  const book = address.directory({ ...AGENTS, gpt: { ...AGENTS.gpt, name:'小码' }, gpt2:{name:'小码二号',aliases:['Codex2']} });
  const targets = text => address.recipients(address.inspect(text,book), ['claude','gpt','gpt2'], { defaults:() => ['claude'] });
  for (const text of ['Codex，把现成的十六宫格发到群里','＠小码 查一下','请小码检查 @Claude 的参考图',
    '@Claude 别发，Codex，你来','Claude 不用做，Codex 你来','例如 "@Claude 发图"，请 Codex 回传',
    '~~~text\n@Claude 示例\n~~~\n请小码核对']) assert.deepEqual(targets(text), ['gpt'], text);
  assert.deepEqual(targets('＠所有人 都来，Claude 先等候'), ['gpt','gpt2']);
  assert.deepEqual(targets('小码二号、Claude 一起复核'), ['gpt2','claude']);
  assert.deepEqual(targets('参考 Codex 的说明'), ['claude']);
  assert.equal(address.tokens('我的邮件 a@codex.com',book).length, 0);
});

test('单独的现有文件回传和制作、分析、普通问题有各自的意图', () => {
  for (const text of ['把已有的发回来','Codex，把现成的十六宫格发到群里','请把上次做好的 PDF 发给我','重发原图','把原图和路径发给我','把已有的文件名.png发给我']) assert.equal(existingDeliveryRequest(text),true,text);
  for (const text of ['Codex，把原图路径发给我','原图路径发我','把原图文件名发给我']) assert.equal(existingDeliveryRequest(text),false,text);
  for (const text of ['给我分析一下之前的图片','把现有图片重新画一张发给我','重新生成后把文件发回来','不用发原图','怎么把现成的发回来','只把原图的路径发给我','麻烦 ChatGPT 把这些素材收成一个包，做完把成品发给我']) assert.equal(existingDeliveryRequest(text),false,text);
});

test('Markdown 保留所选块的实际内容，较短的内层围栏不会结束外层', () => {
  const text = '````text\n  第一行\n```js\nx\n```\n````\n~~~\n第二块\n~~~';
  assert.deepEqual(format.blocks(text).map(p=>p.text), ['  第一行\n```js\nx\n```','第二块']);
  assert.deepEqual(links.artifacts('~~~~\n```\n![示范](x.png)\n~~~~\n[高清原图](<F:/图片 (成品)/原 图.png>)').outputs, ['F:/图片 (成品)/原 图.png']);
  const media = links.presentation('/r', {from:'gpt',text:'![预览](a.png)\n[高清原图](b.png)',inlineImages:[{path:'a.png',id:'a'},{path:'b.png',id:'b'}]});
  assert.deepEqual(media.link('a.png',true),{preview:'/r/uploads/a',open:'/r/uploads/b',archived:true});
  assert.deepEqual(links.artifacts('这是成品，[查看图片](photo.png)').outputs,['photo.png']);
  assert.deepEqual(links.artifacts('交付完成。\n[点这里](<第一稿 (全图).png>)').outputs,['第一稿 (全图).png']);
  assert.deepEqual(links.artifacts('参考图：[点这里](ref.png)').outputs,[]);
  const pair=links.presentation('/r',{from:'gpt',text:'[预览](a.png)\n[点这里](b.png)'});
  assert.equal(pair.link('a.png',false).open,pair.link('b.png',false).open);
  const refs = links.presentation('/r',{from:'gpt',text:'![参考图](ref.png)\n[最终原图](full.png)'});
  assert.equal(refs.link('ref.png',true).open,refs.link('ref.png',true).preview);
});

test('旧群重开，重复同一投递只进一次原会话，预览及原文件复用旧归档', async () => {
  const { store,room } = group(), dir = store.uploadsDir(room.id);
  fs.mkdirSync(dir,{recursive:true});
  const saved = ['预览.png','十六宫格原图.png'].map((name,i) => {
    const id = String(i).padStart(16,'0')+'.png';
    fs.writeFileSync(path.join(dir,id),png);
    return {id, type:'image/png', path:path.join(room.cwd,name), ...(i && {original:true})};
  });
  store.appendMessage(room.id,{from:'gpt',text:'![预览](<'+saved[0].path+'>)\n[高清原图](<'+saved[1].path+'>)',inlineImages:saved});
  store.appendMessage(room.id,{from:'claude',text:'收到进度。'});
  store.getState(room.id).sessions.gpt = 'old-codex-session'; store.saveState(room.id);
  const opened = new Store(), calls = [];
  const hub = new Hub(opened,{run(id,opts) {
    calls.push({ id,session:opts.session, readonly:opts.room.permission, returnOnly:opts.room.returnOnly });
    assert.equal(opts.onCodexImage,undefined);
    return { kill(){},done:Promise.resolve({ok:true,session:opts.session,text:'收到。',steps:[]}) };
  }});
  const submit = () => hub.postUserMessage(room.id,'@Codex，把现成的十六宫格发到群里',[],null,null,null,null,[],'',null,'1'.repeat(32));
  submit(); submit(); await idle(hub); submit();
  assert.deepEqual(calls,[{id:'gpt',session:'old-codex-session',readonly:'readonly',returnOnly:true}]);
  const last = opened.getMessages(room.id).at(-1);
  assert.equal(last.from,'gpt'); assert.equal(last.dm,undefined);
  assert.deepEqual(last.inlineImages.map(x=>x.id),saved.map(x=>x.id));
  assert.equal(new Store().getMessages(room.id).filter(m=>m.deliveryId===last.deliveryId).length,1);
  hub.shutdown();
});

test('旧群中英文配置报错后改昵称重发只续一次原会话，成功后仍可主动再取', async t => {
  const {store,room}=group(), ask='@Codex，把现成的十六宫格发到群里', member=AGENTS.gpt.defaultName;
  const previousName=AGENTS.gpt.customName || '';
  setMemberName('gpt','小码');t.after(()=>setMemberName('gpt',previousName));
  const dir=store.uploadsDir(room.id), id='a'.repeat(16)+'.png';
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,id),png);
  store.appendMessage(room.id,{from:'gpt',text:'十六宫格已完成。[原图](十六宫格.png)',inlineImages:[{path:'十六宫格.png',id,type:'image/png',original:true}]});
  store.getState(room.id).sessions.gpt='old-thread';store.saveState(room.id);
  for (const [i,prefix] of [member+' 出错了：',AGENTS.gpt.name+' ran into an error: '].entries()) {
    store.appendMessage(room.id,{from:'user',to:['gpt'],text:ask});
    store.appendMessage(room.id,{from:'system',text:prefix+'failed to load configuration: invalid transport\nin `mcp_servers."service'+i+'"`\n'});
  }
  const reopened=new Store(), calls=[];
  const hub=new Hub(reopened,{run(agent,opts){
    calls.push([agent,opts.session,opts.room.returnOnly,opts.onCodexImage]);
    const result=calls.length===1 ? {ok:false,error:'模拟启动失败'} : {ok:true,session:opts.session,text:'收到。'};
    return {kill(){},done:Promise.resolve({...result,steps:[]})};
  }});
  try {
    const send=async()=>{hub.postUserMessage(room.id,ask);await idle(hub);};
    await send();
    const rows=reopened.getMessages(room.id);
    assert.equal(calls.length,1);
    assert.deepEqual(rows.at(-1).failedOrder,{agent:'gpt',seq:rows.at(-2).seq,retrieval:true});
    await send();
    assert.equal(calls.length,2);
    assert.deepEqual(rows.at(-1).inlineImages.map(x=>x.id),[id]);
    assert.equal(rows.at(-1).dm,undefined);
    await send();
    assert.deepEqual(calls,Array(3).fill(['gpt','old-thread',true,undefined]));
    assert.equal(rows.filter(m=>m.deliveryId && m.inlineImages?.[0].id===id).length,2);
  } finally {hub.shutdown();}
});

test('老板与本人的私聊和单成员旧会话没有 to，失败后重发均只回一次', async () => {
  for (const single of [false,true]) {
    const {store,room}=group(single?{members:['gpt']}:{});
    const dm=single?null:'gpt',calls=[],ask='把现成的十六宫格发给我';
    store.getState(room.id).sessions.gpt='saved-codex';store.saveState(room.id);
    for (let i=0;i<2;i++) {
      const failed=store.appendMessage(room.id,{from:'user',text:ask,...(dm&&{dm})});
      store.appendMessage(room.id,{from:'system',text:'模拟原单启动失败',failedOrder:{agent:'gpt',seq:failed.seq,retrieval:true},...(dm&&{dm})});
    }
    const hub=new Hub(store,{run(agent,opts){calls.push([agent,opts.session,opts.room.returnOnly]);return {kill(){},done:Promise.resolve({ok:true,session:opts.session,text:'收到',steps:[]})};}});
    try {
      hub.postUserMessage(room.id,ask,[],dm);await idle(hub);
      const rows=store.getMessages(room.id);
      assert.deepEqual(calls,[['gpt','saved-codex',true]]);
      assert.equal(rows.at(-2).to,undefined);
      assert.equal(rows.at(-1).from,'gpt');
      assert.equal(rows.at(-1).dm ?? null,dm);
    } finally {hub.shutdown();}
  }
});

test('没有本单失败回执、改了附件引用、换了私聊或中间有其他任务时，取件依旧分别处理', async () => {
  const ask='@Codex，把现成的十六宫格发到群里';
  for (const kind of ['未失败','他人的报错','另一单失败','换了引用','换了私聊','带附件','中间有其他任务']) {
    const {store,room}=group(), calls=[];
    const append=m=>store.appendMessage(room.id,m);
    const ref=append({from:'claude',text:'参考'});append({from:'user',text:ask,to:['gpt']});
    if (kind!=='未失败') append({from:'system',text:(kind==='他人的报错'?AGENTS.claude.name:AGENTS.gpt.name)+' 出错了：failed to load configuration: invalid transport\nin `mcp_servers."tapnow"`',
      ...(kind==='另一单失败' && {failedOrder:{agent:'gpt',seq:ref.seq,retrieval:true}})});
    if (kind==='中间有其他任务') append({from:'user',text:'Codex，收到请回话',to:['gpt']});
    const hub=new Hub(store,{run(agent,opts){calls.push([agent,!!opts.room.returnOnly]);return {kill(){},done:Promise.resolve({ok:true,text:'收到',steps:[]})};}});
    try {
      hub.postUserMessage(room.id,ask,[],kind==='换了私聊'?'gpt':null,kind==='换了引用'?{seq:ref.seq,from:ref.from,text:ref.text}:null,null,null,kind==='带附件'?[{name:'文档.txt',id:'a'.repeat(16)+'.txt',type:'text/plain'}]:[]);
      await idle(hub);
      assert.deepEqual(calls.filter(([,ret])=>ret),[['gpt',true],['gpt',true]],kind);
      if (kind==='中间有其他任务') assert.ok(calls.some(([,ret])=>!ret));
      if (kind==='换了私聊') assert.equal(store.getMessages(room.id).at(-1).dm,'gpt');
    } finally {hub.shutdown();}
  }
});

test('总管取件失败时已经排队的普通取件没有失败，旧版和新版重开均保留两单', async () => {
  const ask='@Codex，把现成的十六宫格发到群里', {store,room}=group();
  let finish;
  const held=new Hub(store,{run(){return {kill(){},done:new Promise(resolve=>{finish=resolve;})};}});
  held.on('event',e=>{if(e.type==='message' && e.message.from==='system' && e.message.text.includes('invalid transport')) held.shutdown();});
  const manager=held.postManagerTask(room.id,'gpt',ask,'manager-1',null,true);
  held.postUserMessage(room.id,ask);
  finish({ok:false,error:'failed to load configuration: invalid transport\nin `mcp_servers."tapnow"`',steps:[]});
  await manager;
  const history=new Store().getMessages(room.id);
  assert.deepEqual(history.map(m=>m.from),['user','user','system']);
  assert.deepEqual(history.at(-1).failedOrder,{agent:'gpt',seq:history[0].seq,retrieval:true});
  for (const legacy of [false,true]) {
    const copy=group(), calls=[];
    for (const old of history) {
      const row={...old};if (legacy) delete row.failedOrder;
      copy.store.appendMessage(copy.room.id,row);
    }
    const hub=new Hub(new Store(),{run(agent,opts){calls.push([agent,opts.room.returnOnly]);return {kill(){},done:Promise.resolve({ok:true,text:'收到',steps:[]})};}});
    try {
      hub.postUserMessage(copy.room.id,ask);await idle(hub);
      assert.deepEqual(calls,[['gpt',true],['gpt',true]],legacy?'旧回执':'新回执');
    } finally {hub.shutdown();}
  }
});

test('旧回执分两条送到时，只算一单完成，排队中其他文件的错误不能抵消新请求', async () => {
  const {store,room}=group(), calls=[],ask='@Codex，把现成的十六宫格发到群里';
  const user=text=>store.appendMessage(room.id,{from:'user',text,to:['gpt']});
  const first=user('Codex，汇报进度');user('Codex，把现成的海报发到群里');
  for (const n of [0,1]) store.appendMessage(room.id,{from:'gpt',text:'汇报进度的答复',deliveryId:'prior/'+n});
  user(ask);
  store.appendMessage(room.id,{from:'system',text:AGENTS.gpt.name+' 出错了：failed to load configuration: invalid transport\nin `mcp_servers."tapnow"`'});
  store.getState(room.id).cursors.gpt=first.seq;store.saveState(room.id);
  const hub=new Hub(new Store(),{run(agent,opts){calls.push([agent,opts.room.returnOnly]);return {kill(){},done:Promise.resolve({ok:true,text:'收到',steps:[]})};}});
  try {
    hub.postUserMessage(room.id,ask);await idle(hub);
    assert.deepEqual(calls,Array(3).fill(['gpt',true]));
  } finally {hub.shutdown();}
});

test('回传原生十六宫格兼容无来源编号的老记录，直接取已有附件并区分同名路径', async () => {
  const { store,room }=group(), dir=store.uploadsDir(room.id);
  fs.mkdirSync(dir,{recursive:true});
  const id='a'.repeat(16)+'.png'; fs.writeFileSync(path.join(dir,id),png);
  const rows=[{seq:0,from:'user',to:['gpt'],text:'生成一张原生 4×4 十六宫格'},
    {seq:1,from:'gpt',text:'',generatedImage:true,images:[{id,type:'image/png'}]},
    {seq:2,from:'gpt',text:'交付完成。'}];
  const fetch = text => retrieveChatDelivery(room,dir,rows,{seq:rows.length,from:'user',text},'', 'gpt');
  for (const text of ['把已有的发回来','Codex，把现成的十六宫格发到群里']) assert.equal((await fetch(text)).inlineImages[0].id,id);
  const file = path.join(room.cwd,'方案.txt'); fs.writeFileSync(file,'已验收版本');
  rows.push({seq:3,from:'gpt',text:'[成品文档](<'+file+'>)'});
  assert.equal((await fetch('回传已有的「/另一项目/方案.txt」')).issue,true);
  const receipt=await fetch('把现成的「'+file+'」发给我');
  assert.equal(receipt.files[0].name,'方案.txt');
  fs.unlinkSync(file);
  rows.push({seq:4,from:'gpt',...receipt});
  const repeated=await fetch('把已有的发回来');
  assert.equal(repeated.files[0].id,receipt.files[0].id);
});

test('私聊里的具名工单只给接单者，回原私聊，原私聊的其他内容不进入该成员输入', async () => {
  const { store,room }=group(), calls=[];
  store.appendMessage(room.id,{from:'user',dm:'claude',text:'私聊保留内容'});
  store.getState(room.id).sessions.gpt='codex-in-room';store.saveState(room.id);
  const hub=new Hub(store,{run(id,opts){calls.push([id,opts]);return {kill(){},done:Promise.resolve({ok:true,text:'核对完毕',session:opts.session,steps:[]})};}});
  hub.postUserMessage(room.id,'Codex，核对这个任务',[],'claude',{seq:0,from:'user',text:'私聊保留内容'});
  await idle(hub);
  assert.deepEqual(calls.map(([id,o])=>[id,o.session]),[['gpt','codex-in-room']]);
  assert.doesNotMatch(calls[0][1].prompt,/私聊保留内容/);
  assert.equal(store.getMessages(room.id).at(-1).dm,'claude');
  assert.equal(store.getMessages(room.id).at(-1).from,'gpt');
  hub.shutdown();
});

test('按所选成品的描述取图，参考图、代码示例、用户素材及另一场合的较新图片均不抢单', async () => {
  const {store,room}=group(), dir=store.uploadsDir(room.id);
  fs.mkdirSync(dir,{recursive:true});
  const image=(n,name,original=true)=>{
    const id=String(n).padStart(16,'0')+'.png';fs.writeFileSync(path.join(dir,id),png);
    return {path:name,id,type:'image/png',original};
  };
  const grid=image(1,'旧图.png'), newCover=image(2,'封面.png'), ref=image(3,'ref.png',false), privateGrid=image(4,'私聊原图.png');
  const rows=[
    {from:'gpt',text:'十六宫格已交付。\n[高清原图](旧图.png)',inlineImages:[grid]},
    {from:'gpt',text:'![十六宫格参考](ref.png)\n[最终封面](封面.png)\n~~~\n十六宫格例子\n~~~',inlineImages:[ref,newCover]},
    {from:'user',text:'这是十六宫格的参考素材',images:[ref]},
    {from:'gpt',dm:'gpt',text:'十六宫格已完成。\n[原图](私聊原图.png)',inlineImages:[privateGrid]},
    {from:'gpt',text:'又一份十六宫格。\n[原图](旧图.png)',inlineImages:[grid]},
    {from:'user',dm:'claude',to:['gpt'],text:'这是给 Codex 的十六宫格附件',images:[ref]},
  ].map((m,seq)=>({...m,seq}));
  const fetch=(end,text,extras={})=>retrieveChatDelivery(room,dir,rows,{seq:end,text,...extras},'','gpt');
  assert.equal((await fetch(3,'回传之前的十六宫格')).inlineImages[0].id,grid.id);
  assert.equal((await fetch(6,'把已有的发回来',{dm:'gpt'})).inlineImages[0].id,privateGrid.id);
  assert.equal((await fetch(6,'回传十六宫格图片',{dm:'claude',replyTo:{seq:5}})).inlineImages[0].id,ref.id);
  assert.ok((await fetch(6,'重发原图',{replyTo:{seq:5}})).issue);
  const solo=group({members:['claude']});const hub=new Hub(solo.store);
  assert.throws(()=>hub.postUserMessage(solo.room.id,'Codex，把现成的十六宫格发到群里'),{status:400});
  assert.throws(()=>hub.postUserMessage(solo.room.id,'只在私聊发送',[],'gpt'),{status:400});
  hub.shutdown();
});

test('只在授权项目找现成文件，能够处理无历史的子目录和没有空格的中文点名文件',async()=>{
  const {store,room}=group(), dir=store.uploadsDir(room.id);
  const nested=path.join(room.cwd,'交付 (已选)');fs.mkdirSync(nested);
  const target=path.join(nested,'最终方案.txt');fs.writeFileSync(target,'定稿');
  const fetch=text=>retrieveChatDelivery(room,dir,[],{seq:0,text},'','gpt');
  assert.equal((await fetch('把现成的最终方案.txt发回来')).files[0].name,'最终方案.txt');
  assert.ok((await fetch('把不存在ABC.png发回来')).issue);
  const alternate=path.join(room.cwd,'归档');fs.mkdirSync(alternate);fs.writeFileSync(path.join(alternate,'最终方案.txt'),'旧稿');
  assert.ok((await fetch('把最终方案.txt发回来')).issue);
  const full=await fetch('把已有的「'+target+'」发给我');assert.ok(full.files[0].id);
  const priv={seq:0,dm:'claude',from:'claude',text:'[成品文件](<'+target+'>)'};
  const leaked=await retrieveChatDelivery(room,dir,[priv],{seq:1,text:'把已有的「'+target+'」发给我'},priv.text,'gpt');
  assert.ok(leaked.issue);
});

test('取件结果保存后中断，重新打开只补发同一份文件；私聊转发也保留归档编号',async()=>{
  const {store,room}=group(), dir=store.uploadsDir(room.id);
  const {saveAttachment}=await import('../lib/attachments.js');
  const attachment=await saveAttachment(dir,'成品.txt','text/plain',Buffer.from('原件'));
  store.appendMessage(room.id,{from:'gpt',dm:'gpt',text:'已交付。',files:[attachment]});
  const state=store.getState(room.id);state.sessions.gpt='same-id';store.saveState(room.id);
  const calls=[];
  const run=(id,opts)=>{calls.push([id,opts.session]);return {kill(){},done:Promise.resolve({ok:true,text:'收到',steps:[],session:opts.session})};};
  const hub=new Hub(store,{run});
  const post=hub.post.bind(hub);
  hub.post=(roomId,msg)=>{
    if (msg.deliveryId) throw new Error('模拟结果已落盘，消息尚未写入');
    return post(roomId,msg);
  };
  hub.postUserMessage(room.id,'把现成的成品.txt发回来',[],'gpt');
  await idle(hub);assert.equal(state.deliveries.length,1);hub.shutdown();
  const reopened=new Store(), recovered=new Hub(reopened,{run});
  recovered.noticeInterrupted();recovered.noticeInterrupted();await idle(recovered);
  const rows=reopened.getMessages(room.id);
  const receipts=rows.filter(m=>m.from==='gpt'&&m.deliveryId);
  assert.equal(receipts.length,1);assert.equal(receipts[0].dm,'gpt');
  assert.equal(receipts[0].files[0].id,attachment.id);assert.deepEqual(calls,[['gpt','same-id']]);
  assert.ok(recovered.forwardToGroup(room.id,receipts[0].seq));assert.ok(recovered.forwardToGroup(room.id,receipts[0].seq));
  const forwarded=rows.filter(m=>m.forwardOf===receipts[0].seq);
  assert.equal(forwarded.length,1);assert.equal(forwarded[0].files[0].id,attachment.id);
  recovered.shutdown();
});

test('委派不会夹带另一私聊中已停止的原话，第三人的私聊备注只留在它的场合',async()=>{
  const {store,room}=group({members:['claude','gpt','gemini']});
  store.appendMessage(room.id,{from:'user',dm:'gpt',text:'不公开的停止任务'});
  const state=store.getState(room.id);state.sessions.gpt='same';state.cursors.gpt=0;state.stopped={gpt:{from:0,to:0}};store.saveState(room.id);
  const calls=[];
  const hub=new Hub(store,{run(id,opts){calls.push(opts.prompt);return {kill(){},done:Promise.resolve({ok:true,text:'已核对。<私聊 Gemini>第三人备注</私聊 Gemini>',session:opts.session,steps:[]})};}});
  hub.postUserMessage(room.id,'Codex，把这段检查一遍',[],'claude');await idle(hub);
  assert.doesNotMatch(calls[0],/不公开的停止任务/);assert.ok(state.stopped.gpt);
  assert.equal(store.getMessages(room.id).at(-1).text,'已核对。');
  assert.equal(store.getMessages(room.id).at(-1).dm,'claude');
  hub.shutdown();
});
