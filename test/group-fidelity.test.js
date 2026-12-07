import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import address from '../public/chat-assignment.cjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fidelity-'));
process.env.CLAWCHAT_HOME = path.join(root, 'test');
const { Hub, buildTurn } = await import('../lib/hub.js');
const { Store } = await import('../lib/store.js');
const { saveAttachment } = await import('../lib/attachments.js');
const { annotationContext, annotationSource, checkedAnnotations } = await import('../lib/room-reading.js');
test.after(() => fs.rmSync(root, {recursive:true, force:true}));

function fixture(t) {
  const store = new Store(), calls = [];
  const room = store.createRoom({name:'投递测试', members:['gpt','claude','gemini'], cwd:root, collab:false});
  const hub = new Hub(store, { run(agent, opts) {
    calls.push({agent, ...opts});
    return {kill(){}, done:Promise.resolve({ok:true, text:'[PASS]', session:'test-'+agent, steps:[]})};
  }});
  const manager = {store, grant:()=>false};
  hub.annotationContext = (id,a,m) => annotationContext(manager,id,a,m);
  t.after(()=>hub.shutdown());
  async function send(...args) {
    calls.length=0;
    hub.postUserMessage(room.id,...args);
    await wait(20);
    for (let i=0; i<300 && (hub.runs.size || hub.wanted.size); i++) await wait(5);
    assert.equal(hub.runs.size + hub.wanted.size, 0);
    return calls.map(c=>c.agent);
  }
  return {store,room,calls,manager,hub,send};
}

test('发送时记单点名，旧回执、代派、私聊、重复包、换群和重启不抢接话',async t=>{
  const {store,room,hub,send} = fixture(t);
  const args = ['@Claude 接收',[],null,null,null,null,[],'',null,'a'.repeat(32)];
  assert.deepEqual(await send(...args),['claude']);
  assert.equal(new Store().getRoom(room.id).lastMention,'claude');
  hub.post(room.id,{from:'gemini',text:'迟到的结果'});
  hub.post(room.id,{from:'user',managerTaskId:'other',to:['gpt'],text:'@ChatGPT 核对'});
  assert.deepEqual(await send('看看 Gemini 刚才的看法，“@Gemini 回答”是什么意思？'),['claude']);
  assert.deepEqual(await send('问一下',[],'gpt'),['gpt']);
  assert.deepEqual(await send('接着说'),['claude']);
  assert.deepEqual(await send('@Gemini 收到'),['gemini']);
  assert.deepEqual(await send(...args),[]);
  assert.equal(room.lastMention,'gemini');
  const other=store.createRoom({name:'另一群',members:room.members,cwd:root});
  assert.deepEqual(hub.defaultTargets(other.id),[]);
  store.updateRoom(room.id,{members:['claude','gpt']});
  store.updateRoom(room.id,{members:['claude','gpt','gemini']});
  assert.deepEqual(await send('先看看'),[]);
  store.updateRoom(room.id,{defaultTarget:'claude'});
  assert.deepEqual(await send('@所有人 看看'),['claude','gpt','gemini']);
  assert.deepEqual(await send('继续'),['claude']);
});

test('引用按原编号恢复完整末尾和附件，跨人批注不叫醒原作者',async t=>{
  const {store,room,hub,send,manager,calls}=fixture(t);
  const body='这是前面谈过的方案内容。'.repeat(9)+'只许内部讨论，禁止对外发送。';
  const dir=store.uploadsDir(room.id);
  const file=await saveAttachment(dir,'细则.txt','text/plain',Buffer.from(body+'附件独有代号 PL-512'));
  const ref=hub.post(room.id,{from:'claude',text:body,files:[file]});
  await send('@Gemini 确认');
  const quote={seq:ref.seq,from:ref.from,text:'被截断的摘要'};
  assert.deepEqual(await send('说说限制',[],null,quote),['claude']);
  assert.ok(calls[0].prompt.includes(body));
  assert.ok(calls[0].prompt.includes('细则.txt'));
  assert.equal(room.lastMention,'gemini');
  assert.deepEqual(await send('@Gemini 概括所引附件，不使用工具。',[],null,quote),['gemini']);
  assert.ok(calls[0].prompt.includes('附件独有代号 PL-512'));
  const src=annotationSource(manager,room,'g',ref.seq);
  const refs=checkedAnnotations(manager,room,'g',[{...src,block:0,start:0,end:4,quote:body.slice(0,4),instruction:'改成春天'}]);
  assert.deepEqual(await send('@Gemini 请按批注改',[],null,null,null,['claude'],[],'',null,null,refs),['gemini']);
  assert.ok(calls[0].prompt.includes('改成春天'));
  const hidden=hub.post(room.id,{from:'claude',dm:'claude',text:'秘密编号'});
  await send('@Gemini 确认',[],null,{seq:hidden.seq,from:'claude',text:'秘密编号'});
  assert.doesNotMatch(calls[0].prompt,/秘密编号/);
  assert.match(calls[0].prompt,/原引用已不可见/);
  assert.ok(store.getMessages(room.id).some(m=>m.from==='system' && m.text.includes('未将引用内容交给成员')));
});

test('屏蔽代码、引述、邮件和链接，图片超过直附上限时保留路径',()=>{
  const book=address.directory({gpt:{name:'ChatGPT'},claude:{name:'Claude'}});
  const text='@ChatGPT 请解释\n> @Claude\n\n`@Claude` “@Claude” 〈示例〉 a@claude.com [链接](https://a/@Claude)\n~~~\n@Claude\n~~~';
  assert.deepEqual(address.explicit(text,book).named,['gpt']);
  const turn=buildTurn({members:['gpt','claude']},'gpt',[{from:'user',text,ts:0,images:Array.from({length:11},(_,i)=>({id:i+'.png'}))}],false,'/up');
  assert.equal(turn.images.length,8);
  assert.ok(turn.prompt.includes(text));
  assert.match(turn.prompt,/最多直附 8 张图/);
  assert.ok(turn.prompt.includes('/up/0.png'));
});
