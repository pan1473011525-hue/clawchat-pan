import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-workbench-'));
process.env.CLAWCHAT_HOME = root;
process.env.CODEX_HOME = path.join(root, 'codex');
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');
const { updateTaskBrief, readTaskBrief } = await import('../lib/task-brief.js');
after(() => fs.rmSync(root, { recursive: true, force: true }));

const tick = () => new Promise((resolve) => setImmediate(resolve));
function setup(t, options = {}) {
  const store = new Store();
  const room = store.createRoom({ name: '工作台', cwd: root, members: ['claude', 'gpt', 'gemini'], ...options });
  const calls = [];
  const run = (agent, opts) => {
    let finish;
    const done = new Promise((resolve) => { finish = (text, extra = {}) => resolve({ ok: true, text, session: agent + '-new', steps: [], ...extra }); });
    calls.push({ agent, ...opts, finish });
    return { done, kill: () => finish('', { ok: false }) };
  };
  const hub = new Hub(store, { run, imageBytes: async () => 0 });
  t.after(() => { hub.closing = true; for (const timer of hub.deliveryRetries.values()) clearTimeout(timer); store.deleteRoom(room.id); });
  return { store, room, calls, hub, run };
}

test('旧自动档只迁走机器选的部分，群/私聊手动档和会话保留，旧指令不会发起第二轮', async (t) => {
  const { store, room, calls, run } = setup(t, { models: { gpt: 'manual' }, efforts: { gpt: 'xhigh' }, fast: { gpt: true },
    dmSettings: { gpt: { model: 'direct', effort: 'low', fast: false } } });
  store.updateRoom(room.id, { autoSwitch: { mode: 'auto', briefEffort: 'low' }, aiTiers: { gpt: { model: 'obsolete' } } });
  store.appendMessage(room.id, { from: 'system', text: '历史申请', action: { type: 'switch', agent: 'gpt' } });
  Object.assign(store.getState(room.id), { sessions: { gpt: 'native-before' }, cursors: { gpt: 0 } });
  store.saveState(room.id);
  const disk = new Store();
  const hub = new Hub(disk, { run, imageBytes: async () => 0 });
  const migrated = disk.getRoom(room.id);
  assert.equal('autoSwitch' in migrated || 'aiTiers' in migrated, false);
  assert.equal(disk.getMessages(room.id)[0].text, '历史申请');
  assert.equal(disk.getState(room.id).cursors.gpt, 0);
  hub.postUserMessage(room.id, '@ChatGPT 写报告');
  assert.equal(calls[0].session, 'native-before');
  assert.equal(calls[0].room.models.gpt, 'manual');
  assert.equal(calls[0].room.efforts.gpt, 'xhigh');
  assert.ok(calls[0].room.fast.gpt);
  assert.doesNotMatch(calls[0].prompt + calls[0].systemPrompt, /\[换档/);
  calls[0].finish('[换档 other high]');
  await tick();
  assert.equal(calls.length, 1);
  hub.postUserMessage(room.id, '再看一眼', [], 'gpt');
  assert.equal(calls[1].room.models.gpt, 'direct');
  assert.equal(calls[1].room.efforts.gpt, 'low');
  assert.equal(calls[1].room.fast.gpt, false);
  calls[1].finish('完成');
  await tick();
});

for (const cut of [0, 1, 2]) {
  test('第 ' + cut + ' 条投递后退出，重开只补缺项并沿用成功会话', async (t) => {
    const { store, room, hub, calls, run } = setup(t, { collab: false });
    hub.postUserMessage(room.id, '@Claude 检查');
    const append = store.appendMessage.bind(store);
    let count = 0;
    store.appendMessage = (id, msg) => {
      if (msg.deliveryId && count++ === cut) throw new Error('模拟投递中断');
      return append(id, msg);
    };
    calls[0].finish('群内结果<私聊老板>只给用户</私聊老板><私聊 ChatGPT>交给同事</私聊>', { session: 'native-complete', warning: '已保存' });
    await tick();
    const disk = new Store();
    const before = disk.getState(room.id);
    assert.equal(before.sessions.claude, 'native-complete');
    assert.equal(before.running.claude, undefined);
    assert.equal(before.deliveries.length, 1);
    assert.equal(disk.getMessages(room.id).filter((m) => m.deliveryId).length, cut);
    for (const timer of hub.deliveryRetries.values()) clearTimeout(timer);
    const replay = new Hub(disk, { run });
    replay.noticeInterrupted();
    new Hub(new Store(), { run }).noticeInterrupted();
    const final = new Store();
    const parts = final.getMessages(room.id).filter((m) => m.deliveryId);
    assert.equal(new Set(parts.map((m) => m.deliveryId)).size, 4);
    assert.deepEqual(parts.map((m) => [m.dm || '', m.pm || '', m.text]), [
      ['claude', '', '只给用户'], ['', '', '群内结果'], ['', 'gpt', '交给同事'], ['', '', 'Claude：已保存'],
    ]);
    assert.equal(calls.length, 1);
    assert.equal(final.getState(room.id).deliveries.length, 0);
  });
}

test('末行写完但追加报错时重新读回磁盘，补投转发按钮仍引用原私聊', async (t) => {
  const { store, room, hub, calls, run } = setup(t, { collab: false });
  hub.postUserMessage(room.id, '帮我看看', [], 'claude');
  const original = fs.appendFileSync;
  const mock = t.mock.method(fs, 'appendFileSync', (...args) => {
    original(...args);
    if (args[1].includes('deliveryId')) throw new Error('模拟写盘确认中断');
  });
  calls[0].finish('请 @ChatGPT 和 @Gemini 看看');
  await tick();
  mock.mock.restore();
  for (const timer of hub.deliveryRetries.values()) clearTimeout(timer);
  assert.equal(store.getMessages(room.id).filter((m) => m.deliveryId).length, 1);
  const disk = new Store();
  new Hub(disk, { run }).noticeInterrupted();
  const parts = disk.getMessages(room.id).filter((m) => m.deliveryId);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[1].action, { type: 'forward', seq: parts[0].seq });
  assert.ok(parts.every((m) => m.dm === 'claude'));
});

test('任务说明取自用户的公开原话，跟随公开修订，拒绝冲突覆盖和私聊来源', async (t) => {
  const { store, room, hub, calls } = setup(t);
  const post = (msg) => store.appendMessage(room.id, msg);
  const source = post({ from: 'user', text: '目标初稿' });
  const brief = updateTaskBrief(store, room, { revision: null, sourceSeq: source.seq, constraints: '保持原比例', acceptance: '交付两份', nextAgent: 'gpt' });
  const revised = post({ from: 'user', text: '正式目标', editOf: { seq: source.seq } });
  post({ from: 'user', text: '仅用户私聊可见', dm: 'claude', editOf: { seq: revised.seq } });
  const secret = post({ from: 'gpt', text: '成员密谈', pm: 'claude' });
  const managed = post({ from: 'user', text: '总管的指令', managerTaskId: 'm1' });
  for (const seq of [revised.seq + 1, secret.seq, managed.seq]) {
    assert.throws(() => updateTaskBrief(store, room, { revision: brief.revision, sourceSeq: seq }), { status: 400 });
  }
  assert.throws(() => updateTaskBrief(store, room, { revision: null, sourceSeq: source.seq }), { status: 409 });
  const final = post({ from: 'user', text: '最终目标', editOf: { seq: revised.seq } });
  for (let i = 0; i < 45; i++) post({ from: 'gemini', text: '普通背景' });
  const reloaded = readTaskBrief(new Store(), room.id);
  assert.equal(reloaded.latestSeq, final.seq);
  assert.equal(reloaded.sourceText, '最终目标');
  hub.postUserMessage(room.id, '@ChatGPT 开始');
  assert.match(calls[0].prompt, /最终目标[\s\S]*保持原比例[\s\S]*交付两份/);
  calls[0].finish('做好了'); await tick();
  hub.postUserMessage(room.id, '私聊接着说', [], 'gpt');
  assert.doesNotMatch(calls[1].prompt, /【当前任务说明/);
  calls[1].finish('收到'); await tick();
  hub.clearRoom(room.id);
  assert.equal(readTaskBrief(new Store(), room.id), null);
});

test('一位交代人连续收到两份请求，逐项接手，群档和主会话保持，私聊没有进入交接', async (t) => {
  const { store, room, hub, calls } = setup(t, { efforts: { claude: 'high' }, dmSettings: { claude: { effort: 'low' } } });
  store.appendMessage(room.id, { from: 'user', text: '不能进入交接', dm: 'claude' });
  const source = store.appendMessage(room.id, { from: 'user', text: '公开目标' });
  updateTaskBrief(store, room, { revision: null, sourceSeq: source.seq, artifacts: 'output/定稿.pdf' });
  Object.assign(store.getState(room.id).sessions, { gpt: 'g1', gemini: 'm1' });
  hub.postUserMessage(room.id, '@Claude 先做当前工作');
  hub.resetAgent(room.id, 'gpt', 'claude'); hub.resetAgent(room.id, 'gemini', 'claude');
  assert.deepEqual(new Store().getState(room.id).handoffs.map((h) => h.to), ['gpt', 'gemini']);
  hub.postUserMessage(room.id, '@GPT 补充');
  assert.equal(calls.length, 1);
  calls[0].finish('先前工作完成', { session: 'claude-native' }); await tick();
  const presenters = () => calls.filter((c) => c.agent === 'claude' && c.side);
  assert.equal(presenters().length, 1);
  const first = presenters()[0];
  assert.equal(first.session, null);
  assert.equal(first.room.efforts.claude, 'high');
  assert.equal(first.room.permission, 'readonly');
  assert.doesNotMatch(first.prompt, /不能进入交接/);
  assert.match(first.prompt, /@ChatGPT[\s\S]*output\/定稿.pdf/);
  first.finish('@ChatGPT 第一份交代'); await tick();
  assert.equal(calls.filter((c) => c.agent === 'gpt').length, 1);
  assert.equal(presenters().length, 2);
  assert.match(presenters()[1].prompt, /老板给 Gemini 换/);
  presenters()[1].finish('第二份交代'); await tick();
  assert.equal(calls.filter((c) => c.agent === 'gemini').length, 1);
  for (const c of calls.filter((c) => c.agent !== 'claude')) c.finish('完成');
  await tick();
  assert.equal(store.getState(room.id).sessions.claude, 'claude-native');
  assert.deepEqual(store.getState(room.id).handoffs, []);
});

test('交接失败只暂停这一项，重启后可重试；停止接手者可取消对应项', async (t) => {
  const { store, room, hub, calls, run } = setup(t);
  const state = store.getState(room.id);
  Object.assign(state.sessions, { gpt: 'old', gemini: 'old2' });
  hub.resetAgent(room.id, 'gpt', 'claude');
  hub.resetAgent(room.id, 'gemini', 'claude');
  calls[0].finish('', { ok: false, error: '失败' }); await tick();
  assert.equal(state.handoffs[0].paused, true);
  assert.ok(store.getMessages(room.id).some((m) => m.action?.type === 'retry-handoff'));
  hub.stop(room.id, 'gemini'); await tick();
  assert.equal(calls.some((c) => c.agent === 'gemini'), false);
  const disk = new Store();
  const resumed = new Hub(disk, { run });
  resumed.noticeInterrupted();
  const before = calls.length;
  assert.ok(resumed.retryHandoff(room.id, state.handoffs[0].id));
  assert.equal(calls.length, before + 1);
  calls.at(-1).finish('补齐交接'); await tick();
  assert.equal(calls.at(-1).agent, 'gpt');
  calls.at(-1).finish('已接手'); await tick();
  assert.equal(disk.getState(room.id).handoffs.length, 0);
});

test('消息已写入而侧栏失败时重补公开事件，工作区归档与联合群事件分别只出现一次', async (t) => {
  const { store, room, hub, calls, run } = setup(t);
  const { archiveGroupMessage } = await import('../lib/workspaces.js');
  const { JointHost } = await import('../lib/joint.js');
  const directory = fs.mkdtempSync(path.join(root, 'archive-'));
  const jointRoom = { ...room, joint: { role: 'host' } };
  const archiveRoom = { ...room, cwd: directory };
  const host = new JointHost({ listRooms: () => [], getRoom: () => jointRoom }, hub);
  const received = [];
  const observe = (event) => {
    if (event.type !== 'message' || !event.message.deliveryId) return;
    received.push(event);
    host.onMessage(room.id, event.message);
    assert.deepEqual(archiveGroupMessage(archiveRoom, event.message, {}, {}, event.recovered), []);
  };
  hub.on('event', observe);
  hub.postUserMessage(room.id, '@Claude 公开记录');
  const save = store.saveRooms.bind(store);
  store.saveRooms = () => { throw new Error('模拟侧栏写入失败'); };
  calls[0].finish('原始公开结果'); await tick();
  store.saveRooms = save;
  for (const timer of hub.deliveryRetries.values()) clearTimeout(timer);
  assert.equal(received.length, 0);
  const disk = new Store();
  const replay = new Hub(disk, { run });
  replay.on('event', observe);
  replay.noticeInterrupted();
  assert.equal(received.length, 1);
  assert.ok(received[0].recovered);
  assert.equal(disk.getRoom(room.id).last.text, '原始公开结果');
  observe(received[0]);
  assert.equal(host.eventLog(room.id).list.filter((e) => e.msg?.text === '原始公开结果').length, 1);
  const archive = fs.readFileSync(path.join(directory, '.clawchat/chats', room.id + '.md'), 'utf8');
  assert.equal(archive.split('原始公开结果').length - 1, 1);
});

test('清除已投回执写盘失败后保留待投项，已经接手的成员不会再开一轮', async (t) => {
  const { store, room, hub, calls } = setup(t);
  hub.postUserMessage(room.id, '@Claude 给 ChatGPT 交代');
  const save = store.saveState.bind(store);
  let fail = true;
  store.saveState = (id, next) => {
    if (fail && next?.deliveries?.length === 0) { fail = false; throw new Error('模拟最后一次保存失败'); }
    save(id, next);
  };
  calls[0].finish('@ChatGPT 只做一次'); await tick();
  const pending = store.getState(room.id).deliveries;
  assert.equal(pending.length, 1);
  assert.equal(new Store().getState(room.id).deliveries.length, 1);
  assert.equal(calls[1].agent, 'gpt');
  hub.flushDelivery(room.id, pending[0], true);
  assert.equal(store.getState(room.id).deliveries.length, 0);
  calls[1].finish('接手完成'); await tick();
  assert.deepEqual(calls.map((c) => c.agent), ['claude', 'gpt']);
  assert.equal(store.getMessages(room.id).filter((m) => m.text === '@ChatGPT 只做一次').length, 1);
});

test('引擎已交回结果，等待插话回执时退出，重开只处理未确认的补充', async (t) => {
  const { store, room, run, calls } = setup(t);
  let ack;
  const hub = new Hub(store, { run: (...args) => ({ ...run(...args), steer: () => new Promise((resolve) => { ack = resolve; }) }) });
  hub.postUserMessage(room.id, '@Claude 原始任务只做一次');
  hub.postUserMessage(room.id, '@Claude 后续补充');
  await tick();
  calls[0].finish('原始任务已经交付', { session: '原始会话' });
  await tick();
  let disk = new Store();
  assert.equal(disk.getState(room.id).deliveries[0].messages[0].text, '原始任务已经交付');
  await hub.shutdown();
  ack(false); await tick();
  disk = new Store();
  const restored = new Hub(disk, { run });
  restored.noticeInterrupted();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].session, '原始会话');
  assert.match(calls[1].prompt, /后续补充/);
  assert.doesNotMatch(calls[1].prompt, /原始任务只做一次/);
  assert.equal(disk.getMessages(room.id).filter((m) => m.text === '原始任务已经交付').length, 1);
  calls[1].finish('补充已完成'); await tick();
});

test('交接程序启动抛错时只暂停一次，另一位接手者继续排队', async (t) => {
  const { store, room, calls, run } = setup(t);
  let attempts = 0;
  const hub = new Hub(store, { run: (...args) => {
    if (attempts++ === 0) throw new Error('交接引擎未就绪');
    return run(...args);
  } });
  Object.assign(store.getState(room.id).sessions, { gpt: 's', gemini: 'm' });
  hub.resetAgent(room.id, 'gpt', 'claude');
  hub.resetAgent(room.id, 'gemini', 'claude');
  await tick();
  assert.equal(store.getState(room.id).handoffs.filter((h) => h.paused).length, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /老板给 Gemini 换/);
  calls[0].finish('交代好了'); await tick();
  assert.equal(calls[1].agent, 'gemini');
  calls[1].finish('收到'); await tick();
});

test('总管只在结果和公开回复均落盘后收到完成，恢复只读取已确认的公开结果', async (t) => {
  const { store, room, hub, calls } = setup(t);
  const taskId = 'task-confirm';
  const result = hub.postManagerTask(room.id, 'claude', '交付文件', taskId);
  const save = store.saveState.bind(store);
  let blocked = true;
  store.saveState = (...args) => { if (blocked) throw new Error('首次保存失败'); return save(...args); };
  let outcome;
  result.then((value) => { outcome = value; });
  calls[0].finish('可交付结果<私聊老板>私下细节</私聊老板>');
  await tick();
  assert.equal(outcome, undefined);
  assert.equal(new Store().getState(room.id).sessions.claude, undefined);
  blocked = false;
  hub.flushDelivery(room.id, store.getState(room.id).deliveries[0], true);
  await result;
  assert.deepEqual(outcome, { state: 'done', text: '可交付结果' });
  const disk = new Store();
  assert.deepEqual(disk.getState(room.id).managerOutcome, { id: taskId, state: 'done' });
  const { ManagerBot } = await import('../lib/manager-bot.js');
  const request = { id: 'r', state: 'working', tasks: [{ id: taskId, roomId: room.id, roomName: room.name, agent: 'claude', state: 'running' }] };
  const manager = new ManagerBot({ store: disk, hub, save() {}, load: () => ({
    version: 1, receipts: [], requests: [request], settings: { enabled: true, agent: 'gpt', grants: [{ roomId: room.id, assign: true, read: true }] },
  }) });
  manager.restoreTaskResults();
  assert.equal(manager.state.requests[0].state, 'done');
  assert.equal(manager.state.requests[0].tasks[0].result, '可交付结果');
  assert.doesNotMatch(manager.state.requests[0].result, /私下细节/);
  assert.equal(calls.length, 1);
});

test('等待插话时第一次存结果失败，自动重试后无需重启即可完成投递', async (t) => {
  const { store, room, calls, run } = setup(t);
  let ack;
  const hub = new Hub(store, { run: (...args) => ({ ...run(...args), steer: () => new Promise((resolve) => { ack = resolve; }) }) });
  hub.postUserMessage(room.id, '@Claude 初稿');
  hub.postUserMessage(room.id, '@Claude 最终订正');
  await tick();
  const save = store.saveState.bind(store);
  let failed = false;
  store.saveState = (...args) => {
    if (!failed && store.getState(room.id).deliveries?.length) { failed = true; throw new Error('首次写入失败'); }
    return save(...args);
  };
  calls[0].finish('已经交回的成品');
  await tick();
  ack(true);
  const deadline = Date.now() + 5000;
  while (hub.runs.size && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(hub.runs.size, 0);
  assert.equal(calls.length, 1);
  assert.equal(store.getMessages(room.id).filter((m) => m.text === '已经交回的成品').length, 1);
  assert.deepEqual(new Store().getState(room.id).deliveries, []);
});

test('交接中主动重启，按原队列先后继续，两位接手者各工作一次', async (t) => {
  const { store, room, hub, calls, run } = setup(t);
  Object.assign(store.getState(room.id).sessions, { gpt: 'g0', gemini: 'm0', claude: 'c0' });
  hub.resetAgent(room.id, 'gpt', 'claude');
  hub.resetAgent(room.id, 'gemini', 'claude');
  assert.deepEqual(hub.handoffQueue(room.id).map((h) => h.status), ['running', 'queued']);
  hub.restarting = true;
  await hub.shutdown(); await tick();
  const disk = new Store();
  const replay = new Hub(disk, { run });
  replay.noticeInterrupted();
  const first = calls.at(-1);
  assert.match(first.prompt, /老板给 ChatGPT 换/);
  assert.equal(first.room.efforts.claude, '');
  first.finish('这是给 ChatGPT 的工作'); await tick();
  const second = calls.filter((c) => c.side).at(-1);
  assert.match(second.prompt, /老板给 Gemini 换/);
  second.finish('这是给 Gemini 的工作'); await tick();
  for (const c of calls.filter((c) => c.agent !== 'claude')) c.finish('交接完成');
  await tick();
  assert.deepEqual(calls.filter((c) => c.agent !== 'claude').map((c) => c.agent), ['gpt', 'gemini']);
  assert.equal(disk.getState(room.id).sessions.claude, 'c0');
  assert.deepEqual(replay.handoffQueue(room.id), []);
});

test('运行中插入的依次接手顺序在强制退出后也能继续', async (t) => {
  const { store, room, calls, run } = setup(t, { defaultTarget: 'sequential' });
  const hub = new Hub(store, { run: (...args) => ({ ...run(...args), steer: () => true }) });
  hub.postUserMessage(room.id, '@Claude 先开始');
  hub.postUserMessage(room.id, '@Claude @ChatGPT @Gemini 按顺序各看一次');
  await tick();
  const disk = new Store();
  assert.deepEqual(disk.getState(room.id).runningThen.claude, ['gpt', 'gemini']);
  hub.closing = true;
  const replay = new Hub(disk, { run });
  replay.noticeInterrupted();
  const after = disk.getState(room.id).resumeThen.claude;
  replay.wake(room.id, 'claude', after);
  calls.at(-1).finish('第一位完成'); await tick();
  calls.at(-1).finish('第二位完成'); await tick();
  calls.at(-1).finish('第三位完成'); await tick();
  assert.deepEqual(calls.slice(1).map((c) => c.agent), ['claude', 'gpt', 'gemini']);
});
