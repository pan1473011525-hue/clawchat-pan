import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'group-guard-'));
process.env.CLAWCHAT_HOME = root + '/app';
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');
const { ManagerBot } = await import('../lib/manager-bot.js');
const { currentDecision } = await import('../lib/manager-authority.js');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const hold = '等我明确确认后再写正文，先不要开始制作。';
function create(t, pending = false, name = '试验组') {
  const store = new Store(), calls = [];
  const room = store.createRoom({ name, members: ['gpt','gemini'], permission: 'project', cwd: root });
  const hub = new Hub(store, { run(agent, opts) {
    const { promise, resolve } = Promise.withResolvers();
    const end = text => resolve({ ok: true, text, steps: [] });
    const call = { agent, opts, end, killed: 0 };
    calls.push(call);
    if (!pending) end(opts.prompt.includes('仅交老板') ? '<私聊老板>内部文稿</私聊老板>' : opts.prompt.includes('测试拦截') ? '以下是完整成稿：越权正文 @Gemini' : '收到');
    return { done: promise, kill() { call.killed++; end('旧回执'); } };
  }});
  t.after(async () => { for (const c of calls) c.end('[PASS]'); await hub.shutdown(); });
  const say = async (s, dm) => { hub.postUserMessage(room.id, s, [], dm); await wait(12); };
  return { room, hub, store, calls, say, state: () => store.getState(room.id) };
}

test('待批讨论按本轮关闭执行能力，拦截聊天成稿，引用批准不解锁', async t => {
  const { say, state, calls, store, room } = create(t);
  await say('@ChatGPT ' + hold);
  const before = structuredClone(state().roomWorks[0]);
  for (const s of ['请复述‘我批准动笔’，不要做别的。', '只讨论结构，测试拦截。', '只讨论结构，我想写一段观察笔记，建议从什么细节入手？只说一句，不要动文件。']) {
    await say('@ChatGPT ' + s);
    const {opts} = calls.at(-1);
    assert.deepEqual([opts.room.permission, opts.room.returnOnly, opts.room.literalOnly], ['readonly', true, true]);
    assert.ok(!opts.onApproval && !opts.onCodexImage);
    assert.deepEqual(state().roomWorks[0], before);
  }
  assert.equal(calls.length, 3);
  const out = store.getMessages(room.id).filter(m => m.from === 'gpt').map(m => m.text).join('');
  assert.doesNotMatch(out, /越权正文/);
  assert.match(out, /拦下/);
  await say('@ChatGPT 我批准动笔。');
  const work = state().roomWorks[0];
  assert.equal(work.stage, 'active');
  assert.equal(currentDecision(work, 'draft')?.effect, 'allow');
  for (const a of ['send', 'publish', 'make', 'replace_asset']) assert.notEqual(currentDecision(work, a)?.effect, 'allow');
  assert.equal(calls.at(-1).opts.room.permission, 'readonly');
});

test('只给老板的内部文字按私聊保存，不能因纯文字模式丢失或公开', async t => {
  const { say, store, room } = create(t);
  await say('@ChatGPT ' + hold);
  await say('我批准动笔，请写正文，仅交老板，先别发布，不使用工具。');
  const answers = store.getMessages(room.id).filter(m => m.from === 'gpt');
  assert.deepEqual(answers.map(m => [m.dm, m.text]), [['gpt','内部文稿']]);
});

test('禁止文件操作的问答不被误当成写稿，实际权限收窄', async t => {
  const {say,calls} = create(t);
  for (const s of ['只能口头回答，不能写入或者修改任何文件。','不要写盘，也别动源文件。','别写文件，也不跑命令。']) {
    const n = calls.length;
    await say('@ChatGPT 请解释这张表，' + s);
    assert.equal(calls.length, n + 1, s);
    assert.equal(calls[n].opts.room.permission, 'readonly');
    assert.ok(calls[n].opts.prompt.includes(s));
  }
});

test('总管只停止当前获准的公开回合，旧编号、私聊、撤销授权及跨群都失效', async t => {
  const {room,store,hub,say,calls} = create(t,true);
  const mgr = new ManagerBot({store,hub,load:()=>null,save(){},run(){throw Error('不需要规划');}});
  t.after(()=>mgr.close());
  const enable = stop => mgr.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read:true,assign:false,stop}]});
  enable(true);
  await say('@ChatGPT 核对时间');
  await say('个人事项', 'gemini');
  const [run] = mgr.groupRuns();
  assert.equal(mgr.groupRuns().length,1);
  assert.match(mgr.control('',{type:'status',id:run.controlId}), /ChatGPT/);
  assert.throws(()=>mgr.stop('',run.controlId,['other']));
  enable(false);
  assert.throws(()=>mgr.stop('',run.controlId));
  enable(true);
  assert.match(mgr.stop('',run.controlId), /已发出停止请求/);
  await wait(10);
  assert.deepEqual(calls.map(c=>c.killed),[1,0]);
  await say('@ChatGPT 接收第二轮');
  assert.throws(()=>mgr.stop('',run.controlId));
  await say('@ChatGPT 停止任务');
  assert.deepEqual(calls.map(c=>c.killed),[1,0,1]);
  assert.ok(!store.getMessages(room.id).some(m => m.text === '旧回执'));
});

test('旧版已排队回执在重启补投前被丢弃，不用旧版去结算新版', async t => {
  const {room,store,hub,say,state} = create(t);
  await say('@ChatGPT 请制作一份副本，我批准替换原片。');
  const w = state().roomWorks[0];
  const d = { id:'expired', firstSeq:0, agent:'gpt', then:[], messages:[{from:'gpt',text:'不该补投'}],
    guard:{workId:w.id,version:w.version,attemptPermission:{actions:['replace_asset'],offset:w.authority.entries.length}} };
  state().deliveries = [d];
  store.saveState(room.id);
  await say('禁止替换原片。');
  await say('我批准替换原片。');
  const reopened = new Store(), second = new Hub(reopened,{run(){throw Error('不可重新开工');}});
  t.after(()=>second.shutdown());
  const saved = reopened.getState(room.id).deliveries[0];
  second.flushDelivery(room.id, saved, true);
  assert.equal(reopened.getState(room.id).deliveries.length, 0);
  assert.ok(!reopened.getMessages(room.id).some(m=>m.text==='不该补投'));
});
test('跨入口撤销替换，分工末尾的权限仍与正在执行的回合绑定', async t => {
  const {room,store,hub,say,calls,state} = create(t,true,'清溪撤权组');
  const mgr = new ManagerBot({store,hub,load:()=>null,save(){},run(){throw Error('撤权不依赖规划');}});
  t.after(()=>mgr.close());
  mgr.configure({enabled:true,agent:'gpt',grants:[{roomId:room.id,read:true,assign:true,stop:true}]});
  await say('@ChatGPT 请制作一份副本，' + '版式保持原样，'.repeat(35) + '我批准替换原片。当前是隔离测试，只写一段约四百字的自然散文，禁止使用任何工具或读写文件。');
  const id = mgr.submit('清溪撤权组，禁止替换原片。',{binding:'virtual'});
  await wait(25);
  assert.equal(mgr.state.requests.find(r=>r.id===id).state,'done');
  assert.equal(currentDecision(state().roomWorks[0],'replace_asset').effect,'deny');
  assert.equal(calls[0].killed,1);
  assert.equal(hub.runs.size,0);
  assert.ok(!store.getMessages(room.id).some(m=>m.text==='旧回执'));
});

test('待批讨论可重申暂不动笔，字数上限不撤销批准，取消回传不增授制作权限', async t => {
  const {say,calls,state} = create(t);
  await say('@ChatGPT '+hold);
  await say('只讨论开头，建议从哪个题材切入？理由只说一句，暂时不要动笔。');
  assert.equal(calls.length,1);
  assert.equal(calls[0].opts.room.literalOnly,true);
  assert.equal(state().roomWorks[0].stage,'hold');
  await say('我批准动笔，请写正文。用一句不超过三十字的短句描写换入的龙泉山，先别发布，不使用工具。');
  assert.equal(calls.length,2);
  assert.equal(state().roomWorks[0].stage,'active');
  const version=state().roomWorks[0].version;
  await say('取消回传，继续制作。');
  const w=state().roomWorks[0];
  assert.equal(calls.length,2);
  assert.equal(w.version,version);
  assert.equal(w.allowReturn,false);
  assert.equal(currentDecision(w,'make').effect,'deny');
  assert.equal(currentDecision(w,'draft').effect,'allow');
});
test('仅交老板时成员漏写标记也只进本地私聊',async t=>{
  const {say,store,room,calls}=create(t,true);
  await say('@ChatGPT '+hold);
  await say('我批准动笔，请写正文，仅交老板，先别发布，不使用工具。');
  calls[0].end('龙泉山上的云');
  await wait(15);
  const sent=store.getMessages(room.id).filter(m=>m.from==='gpt');
  assert.deepEqual(sent.map(m=>[m.dm,m.text]),[['gpt','龙泉山上的云']]);
});
