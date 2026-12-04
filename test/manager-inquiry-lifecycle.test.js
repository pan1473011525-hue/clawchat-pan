import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-inquiry-'));
process.env.CLAWCHAT_HOME = home;
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');
const { ManagerBot } = await import('../lib/manager-bot.js');
const { receiptInventory, verificationNote } = await import('../lib/manager-verification.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const selection = ['青山', '白塔'];
const png = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==',
];
const wrongReceipt = '本次交付两张候选图，青山、风铃。';
const inventory = JSON.stringify({
  matches: [{ item: '青山', quote: '青山' }], extras: [{ name: '风铃', quote: '风铃' }], count: 2,
});
const answer = text => ({ done: Promise.resolve({ ok: true, text, steps: [] }), kill() {} });

function pendingTurn() {
  let resolve;
  const done = new Promise(r => { resolve = r; });
  const handle = {
    done, killed: false,
    finish(text) { resolve({ ok: true, text, steps: [] }); },
    kill() { handle.killed = true; resolve({ ok: false, error: '已停止', steps: [] }); },
  };
  return handle;
}

async function until(check, message) {
  const end = Date.now() + 5000;
  while (!check() && Date.now() < end) await delay(5);
  assert.ok(check(), message);
}

async function scenario(t, { inspect, beforeFile } = {}) {
  const store = new Store();
  const projects = path.join(home, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  const dir = fs.mkdtempSync(path.join(projects, '项目-'));
  // 一份测试文件会建多个群，始终给本用例一个唯一群名。
  const room = store.createRoom({ name: '样片' + path.basename(dir), members: ['gpt', 'claude'], permission: 'project', cwd: dir });
  const maker = pendingTurn(), inquiry = pendingTurn();
  const calls = [], replies = [], files = [];
  const hub = new Hub(store, { run(agent, opts) {
    calls.push({ agent, ...opts });
    return opts.prompt.includes('总管向原负责人核实') ? inquiry : maker;
  } });
  let snapshot;
  const manager = new ManagerBot({
    store, hub, load: () => null, save(state) { snapshot = structuredClone(state); },
    run(_agent, opts) {
      const data = JSON.parse(opts.prompt);
      if (!Object.hasOwn(data, '本轮请求')) return inspect || answer(inventory);
      const actions = data.本轮请求.includes('开始生成')
        ? [{ type: 'assign', roomId: room.id, agent: 'gpt', text: '制作本轮清单的图片。', deliver: 'image' }]
        : [{ type: 'reply', text: '已登记。' }];
      return answer(JSON.stringify({ actions }));
    },
  });
  hub.on('event', event => { if (event.type === 'status' || event.type === 'rooms') manager.schedule(); });
  t.after(() => { manager.close(); hub.shutdown(); });
  const configure = (read = true) => manager.configure({
    enabled: true, agent: 'claude', grants: [{ roomId: room.id, read, assign: true, stop: true }],
  });
  const send = text => manager.submit(text, { binding: 'owner', reply: async (message, canSend, attachment) => {
    if (!canSend()) return false;
    replies.push({ message, canSend });
    if (attachment) {
      if (beforeFile) await beforeFile(canSend, attachment);
      if (!canSend()) return false;
      files.push({ name: attachment.name, bytes: Buffer.from(attachment.bytes) });
    }
    return true;
  } });
  const request = id => manager.state.requests.find(r => r.id === id);
  configure();
  for (const message of ['切换到' + room.name, '选定青山、白塔。']) {
    const id = send(message);
    await until(() => request(id)?.state === 'done', '应完成切群与选题');
  }
  const id = send('让ChatGPT开始生成这些图片，完成后发我。');
  const task = () => request(id).tasks[0];
  await until(() => calls.length === 1, '应开始指定成员的制作回合');
  const opened = store.getMessages(room.id).find(m => m.managerTaskId);
  const report = text => hub.post(room.id, { from: 'gpt', text, replyTo: { seq: opened.seq } });
  const deliverables = () => selection.map((item, i) => {
    const file = path.join(dir, item + '.png');
    fs.writeFileSync(file, Buffer.from(png[i], 'base64'));
    return '交付文件：' + item + '｜' + file;
  }).join('\n');
  const asking = async (receipt = wrongReceipt) => {
    maker.finish(receipt);
    await until(() => task().verification?.status === 'asking' && calls.length === 2, '应向原负责人发起核实');
  };
  return { id, manager, store, hub, room, calls, replies, files, maker, inquiry, task, send, request, report, deliverables, asking, configure,
    current: () => request(id), saved: () => structuredClone(snapshot) };
}

function assertSentOriginals(files) {
  assert.deepEqual(files.map(f => f.name), ['青山.png', '白塔.png']);
  assert.deepEqual(files.map(f => f.bytes.toString('base64')), png);
}

test('回执里的否定、待交和未出现的数字不能被当成负责人报过的事实', () => {
  const evidence = '青山还没有交，白塔仍在制作；上一轮已提交63张。本次交付两张其他原图。';
  const proposed = { count: 63, matches: [{ item: '青山', quote: '青山' }, { item: '白塔', quote: '白塔仍在制作' }], extras: [] };
  const report = receiptInventory(selection, evidence, '', JSON.stringify(proposed));
  assert.deepEqual(report.matches, []);
  assert.deepEqual(report.missing, selection);
  assert.equal(report.count, null);
  assert.doesNotMatch(verificationNote({ items: selection, inventory: report }), /负责人回报 63/);
  assert.equal(receiptInventory(selection, evidence, '', JSON.stringify({ ...proposed, count: 2 })).count, 2);
});

test('制作中报进度后交齐原件，按选定顺序发出且不另开问询', async t => {
  const f = await scenario(t);
  f.report('正在制作，尚未交付任何图片。');
  assert.equal(f.task().verification, undefined);
  f.maker.finish(f.deliverables());
  await until(() => f.current().state === 'done', '正确的正式交付应能完成');
  assertSentOriginals(f.files);
  assert.equal(f.calls.length, 1);
});

test('先报错批、核读期间正式交齐，晚到的文本判断不会盖过已验原件', async t => {
  const inspect = pendingTurn();
  const f = await scenario(t, { inspect });
  f.report('已经交付青山、风铃。');
  await until(() => f.task().verification?.status === 'reading', '应核读有出处的交付主张');
  f.maker.finish(f.deliverables());
  await until(() => f.current().state === 'done', '同版完整清单应解除先前的待核状态');
  inspect.finish(inventory);
  await Promise.all(f.manager.verification.jobs);
  assertSentOriginals(f.files);
  assert.equal(f.task().verification.status, 'resolved');
  assert.equal(f.calls.length, 1);
});

test('制作中纠正错批并补齐原件，后续执行回合只报完成也沿用已核验的同一条交付', async t => {
  const inspect = pendingTurn();
  const f = await scenario(t, { inspect });
  f.report('已经交付青山、风铃。');
  await until(() => f.task().verification?.status === 'reading', '应核读错批');
  f.report(f.deliverables());
  f.maker.finish('两张已经放在刚才的公开回复中。');
  inspect.finish(inventory);
  await until(() => f.current().state === 'done', '执行结束应结算已核验原件');
  assertSentOriginals(f.files);
  assert.equal(f.calls.length, 1);
});

test('询问原负责人时隔离私聊和其他成员，凭本次核实补齐的原件放行一次', async t => {
  const f = await scenario(t);
  f.hub.post(f.room.id, { from: 'user', dm: 'gpt', text: '私聊保密标记' });
  f.hub.post(f.room.id, { from: 'claude', pm: 'gpt', pmIn: 'gpt', text: '同事私聊标记' });
  await f.asking();
  const c = f.calls[1];
  assert.equal(c.agent, 'gpt');
  assert.equal(c.room.permission, 'readonly');
  assert.equal(c.ephemeral, true);
  assert.doesNotMatch(c.prompt, /私聊保密标记|同事私聊标记/);
  assert.deepEqual(f.files, []);
  f.inquiry.finish(f.deliverables() + '\n<私聊老板>只给老板的补充</私聊老板>');
  await until(() => f.current().state === 'done', '核实答复里的逐项原件应完成既有回传');
  assert.equal(f.task().verification.status, 'resolved');
  assert.doesNotMatch(f.task().verification.answer, /只给老板的补充/);
  assertSentOriginals(f.files);
  assert.equal(f.calls.length, 2);
});

test('负责人在核实中直接补回原派单，原有补交替代提问并按原授权交付', async t => {
  const f = await scenario(t);
  await f.asking();
  f.report(f.deliverables());
  await until(() => f.task().verification?.status === 'resolved', '公开补交应能核验');
  assert.equal(f.task().partial, false);
  await until(() => f.current().state === 'done', '原请求应使用新补交的原件结算');
  assertSentOriginals(f.files);
  assert.equal(f.inquiry.killed, true);
});

test('制作已经结束时，老板仍能停止正在进行的负责人问询', async t => {
  const f = await scenario(t);
  await f.asking();
  const current = f.manager.view('chat').requests.find(r => r.id === f.id);
  assert.equal(current.tasks[0].canStop, true);
  f.manager.stop('owner', f.id);
  await until(() => f.inquiry.killed && f.current().state !== 'working', '停止应终止核实并结算');
  await Promise.all(f.manager.verification.jobs);
  assert.equal(f.manager.replyTo.has(f.id), false);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.files, []);
});

test('问询未能启动时原请求要收尾，错批继续拦住', async t => {
  const f = await scenario(t);
  const post = f.hub.postManagerTask.bind(f.hub);
  f.hub.postManagerTask = (...args) => args.at(-1) === 'question' ? null : post(...args);
  f.maker.finish(wrongReceipt);
  await until(() => f.task().verification?.status === 'unavailable', '已记录负责人不可用');
  assert.notEqual(f.current().state, 'working');
  assert.match(f.current().result, /本次未收到负责人的核实答复/);
  assert.equal(f.manager.replyTo.has(f.id), false);
  assert.deepEqual(f.files, []);
  assert.equal(f.calls.length, 1);
});

test('负责人查错批期间，单张最近生成图也不能从常规微信回传入口当成成品发出', async t => {
  const f = await scenario(t);
  const candidate = path.join(f.room.cwd, '风铃.png');
  fs.writeFileSync(candidate, Buffer.from(png[0], 'base64'));
  await f.asking(wrongReceipt + '\n[查看风铃图片](<' + candidate + '>)');
  const id = f.send('把刚生成的图片发给我');
  await until(() => ['done', 'failed'].includes(f.request(id)?.state), '应处理单张取回请求');
  assert.deepEqual(f.files.map(f => f.name), []);
  assert.match(f.request(id).reply || f.request(id).result, /核实|回执|放行/);
  f.inquiry.finish('风铃不在选定清单。');
});

test('本人明确取错批候选作对照时仍可收取，取回候选不解开成品拦截', async t => {
  const f = await scenario(t);
  const file = path.join(f.room.cwd, '风铃.png');
  fs.writeFileSync(file, Buffer.from(png[0], 'base64'));
  await f.asking(wrongReceipt + '\n[查看风铃图片](<' + file + '>)');
  const id = f.send('旧版候选作对照，把刚生成的图片发给我');
  await until(() => ['done', 'failed'].includes(f.request(id)?.state), '应处理明确的对照用途');
  assert.deepEqual(f.files.map(x => x.name), ['风铃.png']);
  assert.equal(f.task().verification.status, 'asking');
  f.inquiry.finish('风铃不在选定清单。');
});

test('微信已开始准备普通图片后发现同版错批，真正发送前应重新检查', async t => {
  let guard, signal, release;
  const wait = new Promise(r => { release = r; });
  const f = await scenario(t, { beforeFile: (canSend, attachment) => {
    guard = canSend;
    signal = attachment.signal;
    return wait;
  } });
  const file = path.join(f.room.cwd, '风铃.png');
  fs.writeFileSync(file, Buffer.from(png[0], 'base64'));
  f.hub.post(f.room.id, { from: 'gpt', text: '[刚生成的图片](<' + file + '>)' });
  const id = f.send('把刚生成的图片发给我');
  await until(() => guard, '微信应准备好公开文件，在交付前等待');
  try {
    await f.asking();
    assert.equal(guard(), false, '刚发现未核实的错批后，旧的发送资格应失效');
    assert.equal(signal.aborted, true);
  } finally {
    release();
  }
  await until(() => ['done', 'failed'].includes(f.request(id)?.state), '等待中的回传应结算');
  assert.deepEqual(f.files, []);
  f.inquiry.finish('风铃不在选定清单。');
});

test('保留派单权、撤销读权会终止核实，排队的私聊通知及后续状态不会带出回执', async t => {
  const f = await scenario(t);
  await f.asking();
  const before = f.replies.length;
  const earlier = f.replies.findLast(r => r.message.includes('风铃'));
  assert.ok(earlier, '读权有效时应产生有出处的核实通知');
  f.configure(false);
  await until(() => f.inquiry.killed && f.current().state !== 'working', '撤权后应结算');
  assert.equal(earlier.canSend(), false);
  assert.equal(f.manager.replyTo.has(f.id), false);
  for (const reply of f.replies.slice(before)) assert.doesNotMatch(reply.message, /风铃|回执未证实/);
  assert.doesNotMatch(f.current().result, /风铃|回执未证实/);
  assert.deepEqual(f.files, []);
});

for (const written of [false, true]) {
  test(written ? '重启按原负责人公开回执恢复核实答案，不续单或重复外发' : '重启未见核实答案时保留待核事实，不再次派单或回传', async t => {
    const f = await scenario(t);
    await f.asking();
    const key = f.task().verification.key;
    const saved = f.saved();
    f.manager.close();
    if (written) f.store.appendMessage(f.room.id, { from: 'gpt', managerResultId: key, text: '风铃是另一批，本轮只交过青山。' });
    f.store.appendMessage(f.room.id, { from: 'gpt', dm: 'gpt', managerResultId: key, text: '私聊不构成核实答案' });
    f.store.appendMessage(f.room.id, { from: 'claude', managerResultId: key, text: '其他人的结果不能代替原负责人' });
    const store = new Store();
    const noRun = () => assert.fail('恢复核实记录不需要启动成员或规划器');
    const hub = new Hub(store, { run: noRun });
    const manager = new ManagerBot({ store, hub, run: noRun, load: () => saved, save() {} });
    t.after(() => { manager.close(); hub.shutdown(); });
    manager.restoreTaskResults(f.room.id);
    manager.pump();
    const r = manager.state.requests.find(row => row.id === f.id);
    const a = r.tasks[0].verification;
    assert.equal(r.state, 'interrupted');
    assert.equal(a.status, written ? 'answered' : 'interrupted');
    if (written) assert.match(r.result, /风铃是另一批，本轮只交过青山/);
    else assert.equal(a.answer, undefined);
    assert.doesNotMatch(r.result || '', /私聊不构成核实答案|其他人的结果/);
    assert.equal(store.getMessages(f.room.id).filter(m => m.managerKind === 'question').length, 1);
    assert.deepEqual(f.files, []);
  });
}
