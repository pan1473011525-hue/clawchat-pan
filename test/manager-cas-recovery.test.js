import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-orca-control-')));
process.env.CLAWCHAT_HOME = path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { Store } = await import('../lib/store.js'),
  { Hub } = await import('../lib/hub.js'),
  { ManagerBot } = await import('../lib/manager-bot.js');
const { makeWork, workContext, updateWorkStep, workInstructions, publicGoalMessage } =
  await import('../lib/room-work.js');
const { versionOf, commitWork, workSnapshot, assertSnapshot } = await import('../lib/work-version.js');
const {
  ownerActions,
  reviewedForDelivery,
  currentDecision,
  recordActions,
  attemptPermission,
  revokedDuring,
  deniedAction,
} = await import('../lib/manager-authority.js');
const { inspectManifest, closeGuard } = await import('../lib/manager-close-guard.js');
const { mediaIdentity } = await import('../lib/manager-media.js');
const { recoveryFacts, transferState, transferRecord, scheduleRestore } =
  await import('../lib/manager-recovery.js');
const { originalHash } = await import('../lib/manager-receipt.js');
function env(t) {
  const store = new Store(),
    project = fs.mkdtempSync(path.join(root, 'project-'));
  const room = store.createRoom({ name: '合成测试群', cwd: project, members: ['gpt', 'gemini'] });
  const counters = { run: 0, send: 0 };
  const noRun = () => {
    counters.run++;
    throw Error('不允许派单');
  };
  const hub = new Hub(store, { run: noRun }),
    manager = new ManagerBot({ store, hub, run: noRun, load: () => null, save() {} });
  manager.configure({
    enabled: true,
    agent: 'gpt',
    grants: [{ roomId: room.id, read: true, assign: true, stop: true }],
  });
  const say = (text, prior, extra = {}) => {
    const m = store.appendMessage(room.id, { from: 'user', text, to: [] });
    return makeWork(store, hub, room, {
      prior,
      group: true,
      source: text,
      sourceId: 'group:' + m.seq,
      sourceSeq: m.seq,
      authorityOnly: !!prior,
      ...extra,
    });
  };
  t.after(() => {
    manager.close();
    return hub.shutdown();
  });
  return { store, room, manager, hub, say, project, counters, state: () => store.getState(room.id) };
}
test('批准与限制按动作独立，结案、进度、引文及同事建议不能放行外发', t => {
  const f = env(t),
    draft = f.say('可以写初稿，发布前给我看。');
  assert.equal(currentDecision(draft, 'draft').effect, 'allow');
  for (const a of ['publish', 'send']) assert.equal(currentDecision(draft, a).effect, 'ask');
  const done = f.say('I approve publishing.', draft);
  assert.equal(done.version, draft.version);
  assert.ok(done.authorityRevision > draft.authorityRevision);
  const decision = done.authority.decisions.find(d => d.action === 'publish');
  assert.equal(decision.status, 'resolved');
  assert.deepEqual(decision.resolution.source, { kind: 'group', id: 'group:1', seq: 1 });
  assert.equal(decision.resolution.version, done.version);
  assert.equal(currentDecision(done, 'send').effect, 'ask');
  assert.match(workInstructions(done), /已答复的决定：发布/);
  for (const text of [
    '他说“批准外发”。',
    '如果我同意替换原片呢？',
    '上次老板说可以外发。',
    'If I authorize sending, would that work?',
  ])
    assert.deepEqual(ownerActions(text), [], text);
});
test('倒序回来的同通道旧决定保留来源，只填自己尚无新决定的字段，重复 seq 不重复记账', () => {
  const w = { id: 'one', version: 3 };
  const record = (seq, text) => {
    w.authority = recordActions(w, ownerActions(text), { kind: 'group', id: 'group:' + seq, seq });
  };
  record(9, '禁止外发');
  record(4, '允许外发，可以审校');
  record(4, '允许外发，可以审校');
  assert.equal(currentDecision(w, 'send').source.seq, 9);
  assert.equal(currentDecision(w, 'review').source.seq, 4);
  assert.equal(w.authority.entries.filter(e => e.action === 'send').length, 2);
  assert.equal(w.authority.entries.find(e => e.action === 'send' && e.source.seq === 4).historical, true);
});
test('用户明确启动逐项写作；新增许可没有扩大到生图或替换原片', () => {
  const w = { id: 'demo', version: 1 };
  w.authority = recordActions(w, ownerActions('先记下来，等我确认后再写。', 'record'), {
    kind: 'manager',
    seq: 1,
    id: 'r1',
  });
  const choices = ownerActions('就按我选的栏目，让同事开始写各一段导语。', 'start');
  w.authority = recordActions(w, choices, { kind: 'manager', seq: 2, id: 'r2' });
  assert.equal(currentDecision(w, 'draft').effect, 'allow');
  assert.notEqual(currentDecision(w, 'make')?.effect, 'allow');
  assert.equal(currentDecision(w, 'replace_asset'), undefined);
});
test('通过后才回传，未通过则暂停；后来无条件暂停可覆盖该许可', () => {
  const effective = s => ownerActions(s).find(a => a.action === 'send');
  const s = '仅在成员审核通过后，才把原图发给我。证据不足或没通过时暂停回传。';
  assert.equal(effective(s)?.condition, 'review_pass');
  assert.equal(effective(s)?.effect, 'conditional');
  assert.equal(effective(s + '现在禁止外发。').effect, 'deny');
});
test('在同一事项版本内并发改许可，旧 expectedVersion 在写入前失败；重读后可合并独立动作', t => {
  const f = env(t),
    w = f.say('可以制作'),
    older = versionOf(w),
    newer = f.say('禁止替换原片', w);
  assert.equal(w.version, newer.version);
  assert.throws(() => f.say('允许替换原片', w, { expectedVersion: older }), {
    code: 'WORK_VERSION_CHANGED',
    status: 409,
  });
  const corrected = f.say('我批准审校', f.state().roomWorks[0]);
  assert.equal(currentDecision(corrected, 'replace_asset').effect, 'deny');
  assert.equal(currentDecision(corrected, 'review').effect, 'allow');
  const plan = f.state().taskPlan;
  assert.throws(
    () => commitWork(f.store, f.hub, f.room.id, versionOf(corrected), { taskPlan: { steps: [] } }, '旧计划'),
    { code: 'WORK_VERSION_CHANGED' }
  );
  assert.deepEqual(f.state().taskPlan, plan);
});
test('等待规划期间从无到有的事项或授权变化需重读，其他群或其他绑定的私有决定不造成冲突', t => {
  const f = env(t),
    other = f.store.createRoom({ name: '另一群', members: ['gpt', 'gemini'], cwd: f.project });
  f.manager.configure({
    enabled: true,
    agent: 'gpt',
    grants: [f.room, other].map(r => ({ roomId: r.id, read: true, assign: true, stop: true })),
  });
  const snapshot = () => workSnapshot(f.manager, [f.room.id, other.id], 'mine', workContext);
  const assertFor = (s, ids) => assertSnapshot(f.manager, s, 'mine', workContext, ids);
  const empty = snapshot();
  makeWork(f.store, f.hub, f.room, { binding: 'someone-else', source: '私有', sourceId: 'foreign' });
  assert.doesNotThrow(() => assertFor(empty, [f.room.id]));
  const w = f.say('可以制作');
  assert.throws(() => assertFor(empty, [f.room.id]), { status: 409 });
  assert.doesNotThrow(() => assertFor(empty, [other.id]));
  const after = snapshot();
  f.say('禁止外发', w);
  assert.throws(() => assertFor(after, [f.room.id]), { status: 409 });
});
test('撤回又批准，两次之间正在执行的同一批尝试不能被旧回执结算；无关动作更新不影响起草', t => {
  const f = env(t),
    initial = f.say('可以起草，可以制作。'),
    maker = { role: 'make', text: '制作样品' },
    writer = { role: 'make', text: '起草一份文稿' };
  for (const task of [maker, writer]) task.attemptPermission = attemptPermission(initial, task);
  const denied = f.say('禁止制作', initial),
    again = f.say('批准制作', denied);
  assert.equal(revokedDuring(again, maker), 'make');
  assert.equal(revokedDuring(again, writer), undefined);
  assert.equal(
    revokedDuring(again, { ...maker, attemptPermission: attemptPermission(again, maker) }),
    undefined
  );
});
test('旧版步骤更新无权覆盖新版，操作限定于原事项', t => {
  const f = env(t),
    task = { id: 'old', text: '制作海报', role: 'make', agent: 'gpt' };
  const w = f.say('请制作海报', null, { tasks: [task] });
  const latest = f.say('画幅改为 3:4', w, {
    authorityOnly: false,
    update: { quote: '画幅改为 3:4', constraints: '3:4' },
  });
  assert.ok(latest.version > w.version);
  assert.equal(updateWorkStep(f.store, f.hub, f.room.id, 'old', { resultText: '旧件' }, versionOf(w)), false);
  assert.notEqual(f.state().roomWorks[0].progress, '旧件');
});
test('结案检查独立报告活跃步骤、待老板决定、缺件、未获通过以及没有送达确认', t => {
  const f = env(t),
    w = f.say('可以起草，发布前给我看');
  const step = (id, props = {}) => ({
    id,
    workId: w.id,
    workVersion: w.version,
    resultText: '可查正文',
    role: 'make',
    status: 'delivered',
    ...props,
  });
  const steps = [
    step('active', { status: 'running' }),
    step('none', { resultText: '' }),
    step('review', { role: 'review', verdict: 'changes' }),
    step('send', { transport: 'pending' }),
    step('draft'),
  ];
  const all = closeGuard(f.store, f.room.id, w, steps);
  assert.equal(all.ok, false);
  for (const code of [
    'needs_you',
    'active_step',
    'missing_evidence',
    'review_unconfirmed',
    'delivery_unconfirmed',
  ])
    assert.ok(
      all.reasons.some(r => r.code === code),
      code
    );
  assert.equal(closeGuard(f.store, f.room.id, w, steps, { whole: false, requiredIds: ['draft'] }).ok, true);
  assert.equal(closeGuard(f.store, f.room.id, w, steps, { whole: false, requiredIds: ['absent'] }).ok, false);
});
function recoveryFixture(t) {
  const f = env(t),
    q = {
      id: 'a0d2010001-1',
      role: 'make',
      roomId: f.room.id,
      agent: 'gpt',
      kind: 'assignment',
      state: 'interrupted',
      text: '制作原图',
      imageItems: ['竹影'],
      mediaDelivery: { hint: 'PNG' },
      startedAt: 1,
    };
  const w = f.say('允许制作，允许外发。', null, { tasks: [q], update: { items: ['竹影'] } });
  const target = path.join(f.project, '竹影.png');
  fs.writeFileSync(
    target,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJ4kAAAAASUVORK5CYII=',
      'base64'
    )
  );
  const hash = originalHash(target),
    source = {
      item: '竹影',
      file: target,
      name: '竹影.png',
      roomId: f.room.id,
      stamp: mediaIdentity(fs.statSync(target)),
      receiptSha256: hash,
    };
  const req = { id: 'a0d2010001', binding: 'test', text: '这次原图', state: 'interrupted', tasks: [q] };
  f.manager.state.requests.push(req);
  f.manager.replyTo.set(req.id, async (_m, _g, file) => {
    if (file) f.counters.send++;
    return true;
  });
  const row = (index, status = 'sent', total = 1) => ({
    key: req.id + '/' + index,
    attempt: q.id,
    roomId: f.room.id,
    workVersion: w.version,
    sha256: hash,
    index,
    total,
    status,
  });
  return { ...f, req, q, w, target, source, row };
}
test('状态不可证实：目录有同名文件也不算本次已生成，恢复多次不启动成员、不外发', async t => {
  const f = recoveryFixture(t);
  const facts = recoveryFacts(f.manager, f.req, f.q).fields;
  assert.equal(facts.process, 'lost');
  assert.equal(facts.artifacts, 'unverifiable');
  assert.equal(facts.observed, 1);
  await Promise.all([scheduleRestore(f.manager), scheduleRestore(f.manager)]);
  await scheduleRestore(f.manager);
  const q = f.manager.state.requests.find(r => r.id === f.req.id).tasks[0];
  assert.equal(q.state, 'interrupted');
  assert.equal(q.recovery.process, 'lost');
  assert.deepEqual(f.counters, { run: 0, send: 0 });
});
test('退出凭据须匹配尝试，图片清单须核对实际文件，接收端缺确认不能推断送达', async t => {
  const f = recoveryFixture(t);
  f.state().managerOutcome = { id: '别的尝试', state: 'done' };
  f.state().managerExits = [{ id: f.q.id, state: 'done' }];
  const proof = { sources: [f.source], missing: [] };
  assert.equal(inspectManifest(f.store, f.room.id, proof, ['竹影']), true);
  updateWorkStep(f.store, f.hub, f.room.id, f.q.id, { manifest: proof }, versionOf(f.w));
  f.req.deliveryJournal = [f.row(0, 'pending')];
  const facts = recoveryFacts(f.manager, f.req, f.q).fields;
  assert.equal(facts.process, 'exited');
  assert.equal(facts.artifacts, 'verified');
  assert.equal(facts.delivery, 'unknown');
  await scheduleRestore(f.manager);
  assert.equal(f.manager.state.requests[0].state, 'interrupted');
  assert.deepEqual(f.counters, { run: 0, send: 0 });
  fs.writeFileSync(f.target, '这张不是原文件');
  assert.equal(recoveryFacts(f.manager, f.req, f.q).fields.artifacts, 'unverifiable');
  assert.equal(inspectManifest(f.store, f.room.id, proof, ['竹影']), false);
});
for (const [name, rows, expected] of [
  ['空记录', [], 'unverified'],
  ['接收方未确认', [[0, 'unknown', 1]], 'unknown'],
  ['提交时断线', [[0, 'pending', 1]], 'unknown'],
  ['明确拒收', [[0, 'rejected', 1]], 'not_sent'],
  ['两份只确认一份', [[0, 'sent', 2]], 'partial'],
  [
    '两份均已确认',
    [
      [1, 'sent', 2],
      [0, 'sent', 2],
    ],
    'sent',
  ],
  [
    '重复序号不能冒充齐件',
    [
      [0, 'sent', 2],
      [0, 'sent', 2],
    ],
    'partial',
  ],
  ['超范围编号', [[1, 'sent', 1]], 'partial'],
]) {
  test('传输核对：' + name, () =>
    assert.equal(transferState(rows.map(([index, status, total]) => ({ index, status, total }))), expected)
  );
}
test('重入传输不能覆盖不确定或已送达的记录；直接取件恢复只报告实际送达', async t => {
  const f = env(t);
  f.manager.state.requests.push({
    id: 'abcd123456',
    state: 'interrupted',
    tasks: [],
    text: '取件',
    outboundRoomId: f.room.id,
  });
  const r = { key: 'file', index: 0, total: 1, sha256: 'a'.repeat(64), roomId: f.room.id };
  transferRecord(f.manager, 'abcd123456', { ...r, status: 'pending' });
  assert.throws(() => transferRecord(f.manager, 'abcd123456', { ...r, status: 'pending' }), { status: 409 });
  await scheduleRestore(f.manager);
  assert.equal(f.manager.state.requests[0].state, 'interrupted');
  transferRecord(f.manager, 'abcd123456', { ...r, status: 'sent' });
  await scheduleRestore(f.manager);
  assert.equal(f.manager.state.requests[0].state, 'done');
  assert.equal(f.manager.state.requests[0].recovery.delivery, 'sent');
  assert.throws(() => transferRecord(f.manager, 'abcd123456', { ...r, status: 'pending' }), { status: 409 });
  assert.equal(f.counters.run, 0);
});
test('恢复入口同时兜住同步抛错与异步拒绝；一个损坏的任务不影响另一任务核对', async t => {
  const seen = [];
  t.mock.method(console, 'error', (...parts) => seen.push(parts.join(' ')));
  for (const fn of [
    () => {
      throw Error('同步损坏');
    },
    async () => {
      throw Error('异步损坏');
    },
  ])
    await scheduleRestore({ restoreTaskResults: fn });
  const f = recoveryFixture(t),
    normal = f.store.getState.bind(f.store);
  const bad = { ...f.q, id: 'bad', roomId: f.room.id + '-damaged' };
  f.manager.grant = () => true;
  f.req.tasks = [bad, f.q];
  f.store.getState = id => {
    if (id === bad.roomId) throw Error('房间记录损坏');
    return normal(id);
  };
  await f.manager.restoreTaskResults();
  const recovered = f.manager.state.requests[0].tasks[1];
  assert.equal(recovered.recovery.process, 'lost');
  for (const text of ['同步损坏', '异步损坏', '房间记录损坏']) assert.ok(seen.some(x => x.includes(text)));
  assert.deepEqual(f.counters, { run: 0, send: 0 });
});

test('标为筹备或审校的分工中，夹带制作、起草和覆盖原件仍需对应许可', t => {
  const f = env(t),
    w = f.say('禁止制作，禁止起草，禁止替换原片。');
  for (const role of ['plan', 'review']) {
    assert.equal(deniedAction(w, { role, text: '请制作一张样片。' }), 'make');
    assert.equal(deniedAction(w, { role, text: '请整理素材，并且请撰写初稿。' }), 'draft');
    assert.equal(deniedAction(w, { role, text: '列出样品', criteria: '请覆盖原片。' }), 'replace_asset');
  }
  assert.equal(deniedAction(w, { role: 'plan', text: '请准备制作方案。' }), null);
});
test('旧传输没有日志也明确记为不可核实；不同文件不能顶替已开始传输的序号', async t => {
  const f = env(t),
    id = 'aabbaabbcc';
  f.manager.state.requests.push({
    id,
    state: 'interrupted',
    tasks: [],
    text: '取件',
    outboundRoomId: f.room.id,
  });
  await scheduleRestore(f.manager, f.room.id);
  assert.equal(f.manager.state.requests[0].recovery.delivery, 'unverified');
  const row = { index: 0, total: 1, attempt: id, roomId: f.room.id, status: 'pending' };
  transferRecord(f.manager, id, { ...row, key: '原件', sha256: 'a'.repeat(64) });
  assert.throws(() => transferRecord(f.manager, id, { ...row, key: '替换件', sha256: 'b'.repeat(64) }), {
    status: 409,
  });
  assert.equal(f.manager.state.requests[0].deliveryJournal.length, 1);
});
test('未点名题材的生图也必须有原件证据；持久化退出、文字承诺都不能充当原图', async t => {
  const f = recoveryFixture(t);
  f.q.imageItems = [];
  f.q.text = '制作一张海报';
  f.state().managerOutcome = { id: f.q.id, state: 'done' };
  f.req.deliveryJournal = [f.row(0)];
  f.store.appendMessage(f.room.id, { from: 'gpt', managerResultId: f.q.id, text: '已画完海报。' });
  assert.equal(recoveryFacts(f.manager, f.req, f.q).fields.artifacts, 'unverifiable');
  await scheduleRestore(f.manager);
  assert.equal(f.manager.state.requests[0].state, 'interrupted');
  assert.deepEqual(f.counters, { run: 0, send: 0 });
});
test('规划器在途时新增禁止制作，模型返还的旧分工不能预先写入或叫醒成员', async t => {
  const f = env(t);
  f.manager.rememberRoom('mine', f.room.id);
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  f.manager.ask = async () => {
    started.resolve();
    return release.promise;
  };
  const id = f.manager.submit('请让 ChatGPT 制作一个展台样品', { binding: 'mine' });
  await started.promise;
  const w = f.say('禁止制作。');
  release.resolve(
    JSON.stringify({
      actions: [{ type: 'assign', roomId: f.room.id, agent: 'gpt', role: 'make', text: '制作展台样品' }],
    })
  );
  for (
    let i = 0;
    i < 150 &&
    ['queued', 'planning', 'working'].includes(f.manager.state.requests.find(x => x.id === id)?.state);
    i++
  )
    await new Promise(r => setTimeout(r, 5));
  const r = f.manager.state.requests.find(x => x.id === id);
  assert.match(r.reply || r.result, /变化|重新|再说明/);
  assert.equal(r.tasks.length, 0);
  assert.equal(f.counters.run, 0);
  assert.equal(
    currentDecision(
      f.state().roomWorks.find(x => x.id === w.id),
      'make'
    ).effect,
    'deny'
  );
});

test('群内单一待办可用裸批准解决；较早核实操作不能写入已经撤销的制作', t => {
  const f = env(t),
    task = { id: 'verify-work', role: 'make', text: '制作成品样件', agent: 'gpt', roomId: f.room.id };
  const w = f.say('允许制作，外发要等我批准。', null, { tasks: [task] });
  task.attemptPermission = attemptPermission(w, task);
  const m = f.store.appendMessage(f.room.id, { from: 'user', text: '同意', to: [] });
  const updated = publicGoalMessage(f.store, f.hub, f.room, m);
  assert.equal(currentDecision(updated, 'send').effect, 'allow');
  f.say('禁止制作', updated);
  assert.equal(f.manager.saveVerifiedManifest(task, { seq: 22, text: '旧尝试' }, { sources: [] }), false);
  assert.equal(f.state().taskPlan.steps.find(s => s.id === task.id).manifest, undefined);
});
test('单步已完成、整单状态尚未写回，仅在原尝试、文件与完整接收确认均可证实时结算', async t => {
  const f = recoveryFixture(t);
  const msg = f.store.appendMessage(f.room.id, { from: 'gpt', text: '本版已交付', managerResultId: f.q.id });
  f.state().managerOutcome = { id: f.q.id, state: 'done' };
  Object.assign(f.q, { state: 'done', executed: true, mediaFinished: true });
  updateWorkStep(
    f.store,
    f.hub,
    f.room.id,
    f.q.id,
    {
      status: 'delivered',
      resultSeq: msg.seq,
      resultText: msg.text,
      transport: 'sent',
      manifest: { sources: [f.source] },
    },
    versionOf(f.w)
  );
  f.req.deliveryJournal = [f.row(0, 'pending')];
  await f.manager.restoreTaskResults();
  assert.equal(f.manager.state.requests[0].state, 'interrupted');
  f.req.deliveryJournal = [f.row(0, 'sent')];
  await f.manager.restoreTaskResults();
  assert.equal(f.manager.state.requests[0].state, 'done');
  assert.deepEqual(f.counters, { run: 0, send: 0 });
});

test('条件外发只认本份交付的全部审校人，单人通过、他项通过或少一人均不能解锁', () => {
  const work = { id: 'w', version: 3 },
    file = '/synthetic/a.png';
  const step = (id, role, agent, rest = {}) => ({
    id,
    role,
    agent,
    workId: 'w',
    workVersion: 3,
    status: 'delivered',
    ...rest,
  });
  const a = step('a', 'make', 'gpt', { manifest: { sources: [{ file }] } }),
    b = step('b', 'make', 'gpt');
  const r1 = step('1', 'review', 'gemini', { dependsOn: ['a'], verdict: 'pass' });
  const r2 = step('2', 'review', 'claude', { dependsOn: ['a'], verdict: 'changes' });
  const foreign = step('3', 'review', 'dsh', { dependsOn: ['b'], verdict: 'pass' });
  const d = { condition: 'review_pass', quote: '两位审校人审核通过后才发' };
  const permitted = (steps, opt = d, required = []) =>
    reviewedForDelivery(work, [a, b, ...steps], { file }, null, opt, required);
  assert.equal(permitted([r1, r2, foreign]), false);
  assert.equal(permitted([foreign, r2, r1]), false);
  assert.equal(permitted([r1, foreign]), false);
  assert.equal(permitted([r1, { ...r2, verdict: 'pass' }, foreign], d, ['gemini', 'claude']), true);
  assert.equal(permitted([r1, { ...r2, verdict: 'pass' }], d, ['dsh']), false);
  assert.equal(permitted([r1, r2], { ...d, condition: 'review_finished' }), true);
  assert.equal(permitted([r1, { ...r2, verdict: 'pass', status: 'running' }]), false);
});

test('已确认的传输必须对应本版原件的字节和顺序，即使尝试和序号匹配也不能结错件', async t => {
  const f = recoveryFixture(t),
    msg = f.store.appendMessage(f.room.id, { from: 'gpt', text: '本次原图', managerResultId: f.q.id });
  f.state().managerOutcome = { id: f.q.id, state: 'done' };
  updateWorkStep(
    f.store,
    f.hub,
    f.room.id,
    f.q.id,
    { status: 'delivered', resultSeq: msg.seq, resultText: msg.text, manifest: { sources: [f.source] } },
    versionOf(f.w)
  );
  const other = 'b'.repeat(64);
  f.req.deliveryJournal = [{ ...f.row(0), key: 'other/' + other, sha256: other }];
  assert.equal(recoveryFacts(f.manager, f.req, f.q).fields.delivery, 'unknown');
  await scheduleRestore(f.manager);
  assert.equal(f.manager.state.requests[0].state, 'interrupted');
  assert.deepEqual(f.counters, { run: 0, send: 0 });
});

test('启动恢复只接纳本版仍授权的核实答复，旧核实原话留在历史里', t => {
  const f = recoveryFixture(t);
  f.q.attemptPermission = attemptPermission(f.w, f.q);
  f.q.verification = { status: 'asking', key: f.q.id + ':verify', items: ['竹影'] };
  f.req.result = '原结论';
  f.say('禁止制作。', f.w);
  f.store.appendMessage(f.room.id, {
    from: 'gpt',
    managerResultId: f.q.id + ':verify',
    text: '这是旧尝试的核实答复',
  });
  f.manager.verification.restore();
  const r = f.manager.state.requests[0];
  assert.equal(r.tasks[0].verification.status, 'revoked');
  assert.equal(r.result, '原结论');
  assert.ok(f.store.getMessages(f.room.id).some(m => m.text === '这是旧尝试的核实答复'));
});
