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
const { existingWorkRequest } = await import('../lib/manager-work-planning.js');
const { saveAttachment, attachmentPath } = await import('../lib/attachments.js');
const { RoomTaskPlans } = await import('../lib/task-plan.js');
const { currentDecision, withAuthority } = await import('../lib/manager-authority.js');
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

// 截图原话：“发到群里”是回复地点，“要求和之前一致”是条件，都不能单独证明在取旧文件。
const consultAll = '换一个思路呢，看看带小孩去看雪有哪些方案。 @所有人 你们都各自想想 然后发到群里。每人想五个地方，要求和之前一致。考虑到带一岁多的小孩，要考虑游玩性和性价比';
const consultFamily = '帮我想想带小孩去看雪的方案，每人想五个地方，考虑到带一岁多的小孩，要考虑游玩性和性价比。也是提供游玩的时间、费用以及此方案可以游玩的地点 @龙龙 @大肥鱼 @哈基米 @豆包';
const consultMembers = ['doubao', 'dsh', 'gpt', 'gemini'];
const consultNames = { dsh:'龙龙', gpt:'大肥鱼', gemini:'哈基米' }; // 豆包本来就是 doubao 的默认称呼
const consultReplies = Object.fromEntries(consultMembers.map((id, i) => [id, `【${id} 的看雪方案】第 ${i + 1} 组：哈尔滨、长白山、崇礼、北海道、阿尔卑斯`]));

function useConsultNames(t) {
  const previous = Object.fromEntries(Object.keys(consultNames).map(id => [id, AGENTS[id].customName || '']));
  for (const [id, name] of Object.entries(consultNames)) setMemberName(id, name);
  t.after(() => { for (const id of Object.keys(previous)) setMemberName(id, previous[id]); });
}

// 真实 Hub、Store 配四个能给出不同正文的假成员，核对收件、原话、限制、正文和事件落盘。
async function consultDelivery({ text, state, expected }) {
  const store = new Store();
  const cwd = fs.mkdtempSync(path.join(root, 'consult-'));
  const room = store.createRoom({ name:'看雪咨询', cwd, members:consultMembers, defaultTarget:'all' });
  const dir = store.uploadsDir(room.id);
  fs.mkdirSync(dir, { recursive:true });
  if (state === 'project') fs.writeFileSync(path.join(cwd, '一致性检查.md'), '旧项目文件，不应随新咨询发出');
  if (state === 'public') store.appendMessage(room.id, { from:'gpt', text:'旧附件已经公开。', files:[await saveAttachment(dir, '一致性检查.txt', 'text/plain', Buffer.from('旧公开附件'))] });
  const calls = [], events = [];
  const hub = new Hub(store, { run(agent, opts) {
    calls.push({ agent, opts });
    return { kill(){}, done: Promise.resolve({ ok:true, session:'consult-'+agent, steps:[], text:consultReplies[agent] }) };
  }});
  hub.on('event', e => { if (e.type === 'message') events.push({ seq:e.message.seq, from:e.message.from, text:e.message.text }); });
  try {
    hub.postUserMessage(room.id, text);
    await idle(hub);
    assert.deepEqual(calls.map(call => call.agent).sort(), [...expected].sort(), '收件成员');
    for (const call of calls) {
      assert.ok(!call.opts.room.returnOnly, '不能带只取件限制：' + call.agent);
      assert.ok(!call.opts.room.textOnly, '不能降成只读文字：' + call.agent);
      assert.doesNotMatch(call.opts.prompt, /本轮仅取回已有成品/);
      assert.ok(call.opts.prompt.includes(text), '要保留老板原话：' + call.agent);
    }
    const history = new Store().getMessages(room.id);
    const order = history.findLast(m => m.from === 'user' && m.text === text);
    assert.ok(order, '老板原话按原样保留');
    const recent = history.filter(m => m.seq >= order.seq);
    assert.deepEqual(recent.filter(m => m.from === 'user').map(m => m.seq), [order.seq], '本轮只有一条原话');
    const replies = recent.filter(m => m.from !== 'user');
    assert.deepEqual(replies.map(m => m.from).sort(), [...expected].sort(), '每位成员只回一条');
    for (const reply of replies) {
      assert.equal(reply.text, consultReplies[reply.from], '保留各自正文：' + reply.from);
      assert.equal(reply.files, undefined, '不能附旧文件：' + reply.from);
      assert.equal(reply.inlineImages, undefined, '不能附旧图：' + reply.from);
    }
    assert.ok(!recent.some(m => m.files?.length || m.inlineImages?.length), '不能附任何旧件');
    assert.ok(!recent.some(m => /没有找到对应的现成文件|已取回原文件|一致性检查/.test(m.text || '')), '不能走取件回执或提起近名旧件');
    assert.deepEqual(events, recent.map(m => ({ seq:m.seq, from:m.from, text:m.text })), '实时事件与重新打开的历史一致');
  } finally {
    hub.shutdown();
  }
}

test('新咨询和取旧文件的意图分开判定，条件与回复地点不单独构成取件', () => {
  const multi = consultAll.replace('@所有人', '@龙龙 @大肥鱼 @哈基米 @豆包');
  const single = consultAll.replace('@所有人', '@哈基米');
  for (const text of [consultAll, consultFamily, multi, single]) {
    assert.equal(existingDeliveryRequest(text), false, text);
    assert.equal(existingWorkRequest(text), false, text);
  }
  // 明确索取已有交付物仍走原取件流程，总管复用同一判断。
  for (const text of ['把之前交付的定稿.txt 原文件发到群里','把之前交付的「定稿.txt」原文件发到群里','把现成的「定稿.txt」发到群里','把这份原文件发到群里']) {
    assert.equal(existingDeliveryRequest(text), true, text);
    assert.equal(existingWorkRequest(text), true, text);
  }
});

test('新咨询按成员各自分发，空项目、近名旧件和旧公开附件都不误发', async t => {
  useConsultNames(t);
  const multi = consultAll.replace('@所有人', '@龙龙 @大肥鱼 @哈基米 @豆包');
  const single = consultAll.replace('@所有人', '@哈基米');
  const inputs = [
    { text:consultAll, expected:consultMembers },
    { text:multi, expected:consultMembers },
    { text:single, expected:['gemini'] },
    { text:consultFamily, expected:consultMembers },
  ];
  for (const state of ['empty', 'project', 'public'])
    for (const input of inputs) await consultDelivery({ ...input, state });
});

test('明确索取已有交付物仍走只取件流程，引用取件照常交付', async t => {
  const { store, room } = group({ members:['gpt'] });
  const dir = store.uploadsDir(room.id);
  fs.mkdirSync(dir, { recursive:true });
  const attachment = await saveAttachment(dir, '定稿.txt', 'text/plain', Buffer.from('定稿正文'));
  const delivery = store.appendMessage(room.id, { from:'gpt', text:'定稿已交付。', files:[attachment] });
  const calls = [];
  const hub = new Hub(store, { run(agent, opts) {
    calls.push({ agent, opts });
    return { kill(){}, done: Promise.resolve({ ok:true, session:'pick', steps:[], text:'成员正文不应出现在群里' }) };
  }});
  t.after(() => hub.shutdown());
  const send = async (text, quote) => {
    calls.length = 0;
    hub.postUserMessage(room.id, text, [], null, quote || null);
    await idle(hub);
    return calls;
  };
  const first = await send('把之前交付的定稿.txt 原文件发到群里');
  assert.equal(first.length, 1, '只取件也要启动这一位'); assert.equal(first[0].agent, 'gpt');
  assert.equal(first[0].opts.room.returnOnly, true, '仍按只取件跑');
  assert.match(first[0].opts.prompt, /本轮仅取回已有成品/);
  const delivered = store.getMessages(room.id).at(-1);
  assert.equal(delivered.from, 'gpt'); assert.equal(delivered.text, '已取回原文件。');
  assert.equal(delivered.files[0].id, attachment.id, '交付点名的原文件');
  assert.doesNotMatch(delivered.text, /成员正文/);
  await send('把这份原文件发到群里', { seq:delivery.seq, from:delivery.from, text:delivery.text });
  const quoted = store.getMessages(room.id).at(-1);
  assert.equal(quoted.files[0].id, attachment.id, '引用取件交付同一条原文件');
  assert.doesNotMatch(quoted.text, /成员正文/);
  await send('把现成的「不存在.txt」原文件发到群里');
  const missing = store.getMessages(room.id).at(-1);
  assert.match(missing.text, /没有找到|无法读取/, '真缺件仍给安全提示');
  assert.doesNotMatch(missing.text, /成员正文/, '缺件不放行成员正文');
});

// —— 0-C R2：文件名身份、普通回复用语、条件/参考材料、跨分句取件 ——
const fakeBody = '成员新正文不应被替换';

async function pickFixture(t, { attachments = [], project = [], body = fakeBody } = {}) {
  const store = new Store();
  const cwd = fs.mkdtempSync(path.join(root, 'pick-'));
  const room = store.createRoom({ name:'取件', cwd, members:['gpt'], defaultTarget:'last' });
  const dir = store.uploadsDir(room.id);
  fs.mkdirSync(dir, { recursive:true });
  const files = [];
  for (const item of attachments) files.push(await saveAttachment(dir, item.name, 'text/plain', Buffer.from(item.body)));
  if (files.length) store.appendMessage(room.id, { from:'gpt', text:'历史交付。', files });
  for (const item of project) fs.writeFileSync(path.join(cwd, item.name), item.body);
  const calls = [], events = [];
  const hub = new Hub(store, { run(agent, opts) {
    calls.push({ agent, opts });
    return { kill(){}, done: Promise.resolve({ ok:true, session:'pick', steps:[], text:body }) };
  }});
  hub.on('event', e => { if (e.type === 'message') events.push({ seq:e.message.seq, from:e.message.from, text:e.message.text, files:e.message.files?.length || 0 }); });
  t.after(() => hub.shutdown());
  const send = async text => {
    calls.length = 0;
    hub.postUserMessage(room.id, text);
    await idle(hub);
    return calls;
  };
  return { store, room, dir, calls, events, send };
}
function assertPicked(row, dir, expected) {
  assert.equal(row.from, 'gpt');
  assert.equal(row.text, '已取回原文件。');
  assert.equal(row.files[0].name, expected.name, '按完整原名交付');
  assert.equal(fs.readFileSync(attachmentPath(dir, row.files[0]), 'utf8'), expected.body, '交付原字节');
}
function assertMissing(row) {
  assert.equal(row.from, 'gpt');
  assert.match(row.text, /没有找到对应的现成文件|找到交付记录，但原文件已无法读取/);
  assert.equal(row.files, undefined, '缺件不能交付别的文件');
  assert.doesNotMatch(row.text, new RegExp(fakeBody));
}

test('点名文件名含“的”时按完整原名取件，短名不能替代', async t => {
  const full = { name:'小熊的旅行.txt', body:'完整原名的原字节' }, short = { name:'旅行.txt', body:'短名的原字节' };
  // 完整名与短名并存
  {
    const f = await pickFixture(t, { attachments:[full, short] });
    const calls = await f.send('把小熊的旅行.txt发到群里。');
    assert.equal(calls.length, 1); assert.equal(calls[0].agent, 'gpt');
    assert.equal(calls[0].opts.room.returnOnly, true, '按只读取件跑');
    assertPicked(f.store.getMessages(f.room.id).at(-1), f.dir, full);
  }
  // 只有完整名
  {
    const f = await pickFixture(t, { attachments:[full] });
    await f.send('把小熊的旅行.txt发到群里。');
    assertPicked(f.store.getMessages(f.room.id).at(-1), f.dir, full);
  }
  // 只有短名：安全报缺，不得用短名替代
  {
    const f = await pickFixture(t, { attachments:[short] });
    await f.send('把小熊的旅行.txt发到群里。');
    assertMissing(f.store.getMessages(f.room.id).at(-1));
  }
  // 另一个含“的”的名字，不是只认那一句
  {
    const spring = { name:'春天的约定.txt', body:'春天原字节' }, shortSpring = { name:'约定.txt', body:'约定短名' };
    const f = await pickFixture(t, { attachments:[shortSpring, spring] });
    await f.send('把春天的约定.txt发给我。');
    assertPicked(f.store.getMessages(f.room.id).at(-1), f.dir, spring);
  }
  // 授权项目里原名与短名并存：按原字节核对
  {
    const f = await pickFixture(t, { project:[{ name:'产品的报价.txt', body:'完整报价' }, { name:'报价.txt', body:'短名报价' }] });
    await f.send('把产品的报价.txt原文件发到群里。');
    assertPicked(f.store.getMessages(f.room.id).at(-1), f.dir, { name:'产品的报价.txt', body:'完整报价' });
  }
  // 授权项目里只有完整名
  {
    const f = await pickFixture(t, { project:[{ name:'产品的报价.txt', body:'完整报价' }] });
    await f.send('把产品的报价.txt发到群里。');
    assertPicked(f.store.getMessages(f.room.id).at(-1), f.dir, { name:'产品的报价.txt', body:'完整报价' });
  }
  // 授权项目里只有短名：安全报缺
  {
    const f = await pickFixture(t, { project:[{ name:'报价.txt', body:'短名报价' }] });
    await f.send('把产品的报价.txt原文件发到群里。');
    assertMissing(f.store.getMessages(f.room.id).at(-1));
  }
  // “之前交付的”这类描述前缀仍按正确原名取件
  {
    const f = await pickFixture(t, { attachments:[{ name:'定稿.txt', body:'定稿原字节' }] });
    await f.send('把之前交付的定稿.txt 原文件发到群里。');
    assertPicked(f.store.getMessages(f.room.id).at(-1), f.dir, { name:'定稿.txt', body:'定稿原字节' });
  }
});

test('明确取件遇到逗号或换行仍保持只读取件，真缺件不改发成员正文', async t => {
  const doc = { name:'定稿.txt', body:'定稿原字节' };
  for (const text of ['把「定稿.txt」，发到群里。','请把定稿.txt 原文件\n发给我。','之前那份「定稿.txt」，麻烦发给我。','把上次的原文件，发到群里。']) {
    const f = await pickFixture(t, { attachments:[doc] });
    const calls = await f.send(text);
    assert.equal(calls.length, 1, text);
    if (text === '把上次的原文件，发到群里。') {
      assert.equal(calls[0].opts.room.returnOnly, true, text + ' 仍按只读取件');
      assert.ok(!f.store.getMessages(f.room.id).at(-1).text.includes(fakeBody), '不公开成员正文');
    } else {
      assert.equal(calls[0].opts.room.returnOnly, true, text + ' 仍按只读取件');
      assertPicked(f.store.getMessages(f.room.id).at(-1), f.dir, doc);
    }
  }
  const f = await pickFixture(t, { attachments:[doc] });
  const calls = await f.send('请把「缺件.txt」，发给我。');
  assert.equal(calls[0].opts.room.returnOnly, true, '缺件也走只读取件');
  assertMissing(f.store.getMessages(f.room.id).at(-1));
});

test('回复用语、条件、参考材料和梳理结果不取旧件，旧公开附件不随新正文发出', async t => {
  const oldAttachments = [
    { name:'会议纪要.txt', body:'旧会议纪要' },
    { name:'预算.txt', body:'旧预算' },
    { name:'一致性检查.txt', body:'旧一致性检查' },
  ];
  const cases = [
    '想三条宣传文案，把结果发回群里。',
    '请分析本周客流，回传三条文字建议。',
    '想三条宣传文案，把结果发到群里。',
    '先想三条新建议，把文字结论发回来。',
    '各想五个方案发到群里 要求和之前一致。',
    '各想五个方案发到群里，要求和之前一致。',
    '请按之前的要求想五个地方发到群里。',
    '参考这份附件提三条建议发到群里。',
    '参考这份预算提三条建议，发到群里。',
    '请参考附件里的事实写三条微博发到群里。',
    '把之前讨论的优缺点梳理成三条建议发到群里。',
    '把讨论要点总结成三条建议发到群里。',
    '帮我想三条活动文案，把文案发到群里。',
    '只把原图路径发给我。',
    '不用发原件，给我三个新思路。',
    '把原图重新画一张发给我。',
  ];
  for (const text of cases) {
    const body = '成员针对此事的正文：' + text;
    const f = await pickFixture(t, { attachments:oldAttachments, body });
    const calls = await f.send(text);
    assert.equal(calls.length, 1, '要叫醒成员：' + text);
    assert.ok(!calls[0].opts.room.returnOnly, '不能只读取件：' + text);
    assert.doesNotMatch(calls[0].opts.prompt, /本轮仅取回已有成品/, text);
    const history = new Store().getMessages(f.room.id);
    const reply = history.at(-1);
    assert.equal(reply.from, 'gpt');
    assert.equal(reply.text, body, '保留成员新正文：' + text);
    assert.equal(reply.files, undefined, '新正文不能附旧文件：' + text);
    assert.equal(reply.inlineImages, undefined, '新正文不能附旧图：' + text);
    assert.ok(!history.some(m => m.from === 'gpt' && m.text !== '历史交付。' && m.files?.length), '不能取回旧附件：' + text);
    assert.deepEqual(f.events.at(-1), { seq:reply.seq, from:reply.from, text:reply.text, files:0 }, '实时事件与重读历史一致：' + text);
  }
});

test('退修四组意图各自归类：完整文件名、普通回复、条件与参考材料、跨分句取件', () => {
  const pick = [
    '把小熊的旅行.txt发到群里。','把春天的约定.txt发给我。','把「小熊的旅行.txt」发到群里。',
    '把之前交付的定稿.txt 原文件发到群里。','把「定稿.txt」发到群里。','把「定稿.txt」，发到群里。',
    '请把定稿.txt 原文件\n发给我。','之前那份「定稿.txt」，麻烦发给我。','把上次的原文件，发到群里。',
    '取回原文件。','重发原图。','回传之前的十六宫格','回传十六宫格图片','把现成的成品.txt发回来',
    '把报告再发一次','把上次的成品原图重发到群里。','把之前交付的原文件直接发到群里。',
    '把附件发给我','把这些图片发到群里','send me the previous report',
    '发我那份表格','补充一句：把之前做的报告发到群里。','把刚才那张图发给我。','把之前整理好的报告发到群里。',
  ];
  const chat = [
    '想三条宣传文案，把结果发回群里。','请分析本周客流，回传三条文字建议。',
    '各想五个方案发到群里 要求和之前一致。','各想五个方案发到群里，要求和之前一致。',
    '请按之前的要求想五个地方发到群里。','参考这份附件提三条建议发到群里。',
    '参考这份预算提三条建议，发到群里。','把之前讨论的优缺点梳理成三条建议发到群里。',
    '把讨论要点总结成三条建议发到群里。','想三条宣传文案，把结果发到群里。',
    '先想三条新建议，把文字结论发回来。','只把原图路径发给我。','不用发原件，给我三个新思路。',
    '把原图重新画一张发给我。','帮我想三条活动文案，把文案发到群里。','写五个标题，结果回传群里。',
    '按之前的口径整理三点意见发到群里。','把结果、发回群里。','请参考附件里的事实写三条微博发到群里。',
    '按上次的要求做三条发到群里。','参考之前的方案写三条发到群里。','把之前讨论的优缺点整理一下发到群里。',
    '把之前的要求都照做，然后发到群里。','回传给我三条建议','把三条建议发到群里',
  ];
  for (const text of pick) {
    assert.equal(existingDeliveryRequest(text), true, text);
    assert.equal(existingWorkRequest(text), true, text);
  }
  for (const text of chat) {
    assert.equal(existingDeliveryRequest(text), false, text);
    assert.equal(existingWorkRequest(text), false, text);
  }
});

// 取件意图与实际交付必须指向同一个对象，不能在检索时重新猜一个文件名。
async function checkOrder(t, text, options, expected) {
  const f = await pickFixture(t, options);
  const pick = expected !== 'chat';
  assert.equal(existingDeliveryRequest(text), pick, text);
  assert.equal(existingWorkRequest(text), pick, text);
  const calls = await f.send(text);
  assert.equal(calls.length, 1, text);
  const { room, prompt } = calls[0].opts;
  assert.equal(!!room.returnOnly, pick, text);
  assert.equal(prompt.includes('本轮仅取回已有成品'), pick, text);
  const row = new Store().getMessages(f.room.id).at(-1);
  assert.deepEqual(f.events.at(-1), { seq:row.seq, from:row.from, text:row.text, files:row.files?.length || 0 });
  if (!pick) {
    assert.equal(row.text, fakeBody, text);
    assert.ok(!row.files?.length && !row.inlineImages?.length, text);
    return;
  }
  assert.equal(room.permission, 'readonly', text);
  if (!expected) return assertMissing(row);
  assert.equal(row.files?.length, 1, text);
  assertPicked(row, f.dir, expected);
}

test('引用完整文件名时，交付描述也属于原名，不回退到较短的文件', async t => {
  const full = { name:'之前交付的清单.txt', body:'完整名称' };
  const short = { name:'清单.txt', body:'另一个文件' };
  const ask = '把「之前交付的清单.txt」发给我。';
  for (const source of ['attachments', 'project']) {
    await checkOrder(t, ask, { [source]:[short] }, null);
    await checkOrder(t, ask, { [source]:[full, short] }, full);
    await checkOrder(t, '把之前交付的清单.txt发给我。', { [source]:[full, short] }, full);
    await checkOrder(t, '把之前交付的清单.txt 原文件发到群里。', { [source]:[short] }, short);
  }
});

test('参考材料不随新答复发出，文件名里的动词不改变取件意图', async t => {
  const source = { name:'预算.txt', body:'参考数据' };
  const edited = { name:'版本修改说明.txt', body:'已归档的说明' };
  const options = { attachments:[source, edited] };
  for (const text of [
    '参考「预算.txt」，给我三条建议发到群里。',
    '请分析「预算.txt」，发到群里。', '看看「预算.txt」，再发给我三条建议。',
    '写一段新文案，要求和之前一样，发到群里。', '按之前的条件想五个方案发到群里。',
    '请根据预算.txt分析超支原因，把结论发给我。',
    '把「预算.txt」里的重点梳理成三条建议发到群里。',
    '先看这份附件，挑出三个风险发到群里。',
    '请把这份材料概括成三句话发给我。', '想三个新方案，再发给我。',
    '把「预算.txt」的路径发给我。', '把「预算.txt」修改后发给我。',
  ]) await checkOrder(t, text, options, 'chat');
  await checkOrder(t, '把「版本修改说明.txt」发给我。', options, edited);
});

test('完整路径里的空格不能截出同名短件，未授权路径和参考材料不回传', async t => {
  const short = { name:'预算.txt', body:'无关的历史交付' };
  const full = { name:'全年 预算.txt', body:'项目原件' };
  const f = await pickFixture(t, { attachments:[short], project:[full] });
  const outside = path.join(fs.mkdtempSync(path.join(root, 'outside-')), full.name);
  fs.writeFileSync(outside, '其他目录');
  const file = path.join(f.room.cwd, full.name);
  const ask = async (text, pick = true) => {
    assert.equal(existingDeliveryRequest(text), pick, text);
    assert.equal(existingWorkRequest(text), pick, text);
    const calls = await f.send(text);
    assert.equal(calls.length, 1, text);
    assert.equal(!!calls[0].opts.room.returnOnly, pick, text);
    return new Store().getMessages(f.room.id).at(-1);
  };
  assertMissing(await ask('把' + outside + '发给我。'));
  assertPicked(await ask('把' + file + '发给我。'), f.dir, full);
  const response = await ask('参考 ' + file + '，给三条建议发到群里。', false);
  assert.equal(response.text, fakeBody);
  assert.ok(!response.files?.length);
  const folder = fs.mkdtempSync(path.join(f.room.cwd, '第一 组-'));
  const named = { name:'资料.txt', body:'目录含空格' };
  const nested = path.join(folder, named.name);
  fs.writeFileSync(nested, named.body);
  assertPicked(await ask('把' + nested + '原文件发到群里。'), f.dir, named);
});

test('同一句里先提到参考文件时，只能取发送动作明确指定的文件', async t => {
  const ref = { name:'资料.txt', body:'仅供参考' }, target = { name:'成品.txt', body:'发出的成品' };
  const ask = '对照「资料.txt」，只把「成品.txt」原件发到群里。';
  for (const source of ['attachments', 'project']) {
    await checkOrder(t, ask, { [source]:[ref, target] }, target);
    await checkOrder(t, ask, { [source]:[ref] }, null);
  }
});

test('取件对象在发给我之后也保持只读，缺件不放行成员正文', async t => {
  const file = { name:'定稿.txt', body:'原始内容' };
  const options = { attachments:[file] };
  for (const text of ['请发给我「定稿.txt」。', '请发给我原文件。', '把原文件发给我，不要编辑。'])
    await checkOrder(t, text, options, file);
  await checkOrder(t, '请发给我「缺件.txt」。', options, null);
  await checkOrder(t, 'Please send me "定稿.txt".', options, file);
  await checkOrder(t, '把上次的原文件，发给我。', options, file);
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

async function returnWithPlan(t, instruction, revoke = false) {
  const { store, room } = group({ permission: 'project' });
  const src = await saveAttachment(store.uploadsDir(room.id), '第一稿.txt', 'text/plain', Buffer.from('原始字节'));
  store.appendMessage(room.id, { from: 'gpt', text: '旧稿', files: [src] });
  const calls = [], done = Promise.withResolvers();
  const hub = new Hub(store, { run(agent, opts) {
    calls.push([agent, opts.room.permission, !!opts.room.returnOnly]);
    return { done: done.promise, kill() { done.resolve({ ok: false, steps: [], error: '停止' }); } };
  } });
  const plans = new RoomTaskPlans(store, hub);
  plans.start();
  t.after(async () => { plans.enabled = false; await hub.shutdown(); });
  hub.postUserMessage(room.id, '@ChatGPT ' + instruction);
  const state = store.getState(room.id);
  const step = state.taskPlan.steps.at(-1);
  const work = state.roomWorks.find(w => w.id === step.workId);
  if (revoke) {
    const revoked = withAuthority(work, [{ action: 'send', effect: 'deny', quote: '取消回传' }], { kind: 'group', id: 'group:2', seq: 2 });
    state.roomWorks = state.roomWorks.map(w => w === work ? revoked : w);
    store.saveState(room.id);
  }
  done.resolve({ ok: true, steps: [], text: '假引擎正文，不是原件', session: 'offline' });
  await idle(hub);
  const disk = new Store();
  const posted = disk.getMessages(room.id).filter(m => m.seq > 1 && m.from === 'gpt');
  return { src, calls, step: disk.getState(room.id).taskPlan.steps.find(s => s.id === step.id), work, posted };
}

for (const words of ['把「第一稿.txt」发到群里，不要重新制作。', '不要重新制作，把「第一稿.txt」发到群里。']) {
  test('B18 群任务按原件交付，不解除禁制 · ' + words, async t => {
    const { src, calls, step, work, posted } = await returnWithPlan(t, words);
    assert.equal(currentDecision(work, 'make').effect, 'deny');
    assert.deepEqual(calls, [['gpt', 'readonly', true]]);
    assert.deepEqual([...step.attemptPermission.actions].sort(), ['publish', 'send']);
    assert.deepEqual(posted.map(m => m.files?.[0]?.id), [src.id]);
    assert.ok(!posted[0].text.includes('假引擎正文'));
    assert.equal(step.status, 'delivered');
    assert.equal(step.resultSeq, posted[0].seq);
  });
}
for (const held of ['禁止发送', '禁止发布', '等我批准后再发送', '审核通过后再发送']) {
  test('B18 原件同样遵守审批 · ' + held, async t => {
    const { calls, posted } = await returnWithPlan(t, '把「第一稿.txt」发到群里，不要重新制作，' + held + '。');
    assert.deepEqual(calls, []);
    assert.deepEqual(posted, []);
  });
}
test('B18 取件启动后撤销发送，交付前仍须核对', async t => {
  const { calls, posted, step } = await returnWithPlan(t, '把「第一稿.txt」发到群里，不要重新制作。', true);
  assert.deepEqual(calls, [['gpt', 'readonly', true]]);
  assert.deepEqual(posted, []);
  assert.equal(step.status, 'blocked');
});
test('B18 缺件只报缺件，不挂起步骤或记成已交付', async t => {
  const { calls, posted, step } = await returnWithPlan(t, '把「缺少的文件.txt」发到群里，不要重新制作。');
  assert.deepEqual(calls, [['gpt', 'readonly', true]]);
  assert.equal(posted.length, 1);
  assertMissing(posted[0]);
  assert.doesNotMatch(posted[0].text, /假引擎正文/);
  assert.equal(step.status, 'blocked');
});
