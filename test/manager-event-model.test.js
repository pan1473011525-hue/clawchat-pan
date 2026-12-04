import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-event-model-'));
process.env.CLAWCHAT_HOME = path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');
const { ManagerBot } = await import('../lib/manager-bot.js');
const { makeWork, updateWorkStep, publicGoalMessage } = await import('../lib/room-work.js');
const { currentDecision } = await import('../lib/manager-authority.js');
const { closeGuard } = await import('../lib/manager-close-guard.js');
const { roomTodos, allTodos, actOnTodo } = await import('../lib/manager-todos.js');
const { messageEvents } = await import('../lib/message-events.js');
const { setLang } = await import('../lib/i18n.js');

function fixture(t, worker) {
  const store = new Store();
  const room = store.createRoom({ name: '样本编辑室', members: ['gpt', 'claude'], cwd: root });
  const calls = [];
  const hub = new Hub(store, {
    run: (agent, opts) => {
      calls.push(opts);
      assert.ok(worker, '只读操作意外唤醒成员');
      return { done: Promise.resolve(worker(opts)), kill() {} };
    },
  });
  const manager = new ManagerBot({
    store,
    hub,
    load: () => null,
    save() {},
    run() {
      throw Error('意外调用总管模型');
    },
  });
  const grant = (read, assign = true) =>
    manager.configure({
      enabled: true,
      agent: 'gpt',
      grants: [{ roomId: room.id, read, assign, stop: false }],
    });
  grant(true);
  t.after(async () => {
    manager.close();
    await hub.shutdown();
  });
  const state = store.getState(room.id);
  const work = (fields = {}) =>
    makeWork(store, hub, room, {
      group: true,
      source: '排版样稿',
      sourceId: 'group:0',
      sourceSeq: 0,
      ...fields,
    });
  const act = (card, action, extra = {}) =>
    actOnTodo(manager, room.id, card.id, {
      expectedVersion: card.workVersion,
      authorityRevision: card.authorityRevision,
      action,
      ...extra,
    });
  return { store, room, hub, manager, state, work, grant, calls, act };
}

test('偏好按内容和角色筛选，未知规则、署名和本人的职责默认保留', t => {
  const { manager: m, room } = fixture(t);
  const save = text => m.memory.handle(room, { binding: '', text, id: text });
  for (const text of [
    '以后画幅用4:3',
    '以后字数限三百字',
    '以后命名保留日期',
    '以后先核对地名',
    '以后仅在审核时列出依据',
    '以后 Claude 负责校对',
    '以后 ChatGPT 负责排版',
    '以后背景音乐用钢琴',
    '以后帧率固定30',
  ])
    save(text);
  const turn = (role, receiptOutput) =>
    m.memory.forTurn({ roomId: room.id, agent: 'gpt', role, receiptOutput }, '', null)?.text;
  const writing = turn('plan', 'text'),
    drawing = turn('make', 'image'),
    review = turn('review', 'file');
  for (const prompt of [writing, drawing, review]) {
    assert.match(prompt, /保留日期/);
    assert.match(prompt, /核对地名/);
    assert.match(prompt, /ChatGPT 负责排版/);
    assert.doesNotMatch(prompt, /Claude 负责校对/);
    assert.match(prompt, /本轮老板指令优先.*不构成执行或外发授权/);
  }
  assert.doesNotMatch(writing, /画幅|列出依据/);
  assert.match(writing, /三百字/);
  assert.match(drawing, /4:3/);
  assert.doesNotMatch(drawing, /三百字|列出依据/);
  assert.match(review, /列出依据/);
  const archive = m.memory.forTurn(
    { roomId: room.id, agent: 'gpt', role: 'make', text: '把电子表格打包 ZIP' },
    '',
    null
  ).text;
  assert.doesNotMatch(archive, /钢琴|帧率|4:3/);
});

test('真实审校派单按待核对的原图注入画幅，即使审校结论以文字交付', t => {
  const { manager, hub, room } = fixture(t);
  manager.memory.handle(room, { binding: '', text: '以后画幅用4:3', id: 'aspect' });
  const task = {
    id: 'review-1',
    roomId: room.id,
    agent: 'gpt',
    role: 'review',
    receiptOutput: 'text',
    state: 'queued',
    text: '请目视复核画面，并以文字给出审核结论。',
  };
  manager.state.requests.push({
    id: 'visual-review',
    text: task.text,
    binding: '',
    state: 'working',
    tasks: [task],
  });
  let prompt;
  hub.postManagerTask = (_room, _agent, _text, _attempt, _source, _retrieval, _role, handoff) => {
    prompt = handoff.preferences(null)?.text;
    return new Promise(() => {});
  };
  manager.launch('visual-review', task);
  assert.equal(manager.state.requests.at(-1).tasks[0].reviewInput.required, true);
  assert.match(prompt, /画幅用4:3/);
});

test('Hub 成功续聊按成员、会话、键和修改时间去重，重置、隔离问询、失败和重启均可恢复', async t => {
  let next = 's1',
    ok = true;
  const f = fixture(t, o => ({
    ok,
    session: o.session || next,
    steps: [],
    text: ok ? '已收到本轮指令。' : '',
    error: ok ? '' : '模拟失败',
  }));
  const { manager: m, room, hub, calls } = f;
  const save = text => m.memory.handle(room, { binding: '', id: text, text });
  save('以后默认署名风铃');
  let count = 0;
  const send = (agent = 'gpt', kind = 'make') => {
    const task = { roomId: room.id, agent, role: kind, text: '写说明', receiptOutput: 'text' };
    return hub.postManagerTask(room.id, agent, task.text, 'r-' + ++count, null, false, kind, {
      preferences: s => m.memory.forTurn(task, '', s),
    });
  };
  await send();
  assert.match(calls.at(-1).prompt, /默认署名风铃/);
  await send();
  assert.doesNotMatch(calls.at(-1).prompt, /默认署名风铃/);
  await send('claude');
  assert.match(calls.at(-1).prompt, /默认署名风铃/);
  save('以后默认署名风铃二组');
  ok = false;
  await send();
  assert.match(calls.at(-1).prompt, /风铃二组/);
  ok = true;
  await send();
  assert.match(calls.at(-1).prompt, /风铃二组/);
  for (const kind of ['question', 'draft-retry', 'question']) {
    await send('gpt', kind);
    assert.equal(calls.at(-1).session, null);
    assert.match(calls.at(-1).prompt, /风铃二组/);
  }
  await send();
  assert.doesNotMatch(calls.at(-1).prompt, /风铃二组/);
  assert.equal(hub.resetAgent(room.id, 'gpt', 'self'), 'reset');
  next = 's2';
  await send();
  assert.equal(calls.at(-1).session, null);
  assert.match(calls.at(-1).prompt, /风铃二组/);
  const disk = new Store().getState(room.id).coordinationInjections;
  assert.equal(disk.gpt.sessionId, 's2');
  assert.equal(disk.claude.sessionId, 's1');
  assert.doesNotMatch(JSON.stringify(f.store.getMessages(room.id)), /风铃二组/);
});

test('拍板双版本 CAS，稍后提醒跨重启、到期及授权修订重现，仍在跑的步骤继续写入本版', t => {
  const f = fixture(t),
    { state, manager: m, room } = f;
  const w = f.work({
    update: { requestedDecision: 'send' },
    tasks: [{ id: 'make', text: '写稿', agent: 'gpt', role: 'make' }],
  });
  const get = (options = {}) => roomTodos(m, room.id, '', options);
  const card = get()[0];
  assert.equal(card.kind, 'needs_you');
  assert.deepEqual(card.options, ['allow', 'deny']);
  assert.deepEqual(card.allowedActions, ['resolve', 'snooze']);
  const version = w.version,
    revision = state.taskPlan.revision,
    until = Date.now() + 100000;
  f.act(card, 'snooze', { snoozedUntil: until });
  assert.equal(state.taskPlan.revision, revision);
  assert.equal(state.roomWorks[0].version, version);
  assert.deepEqual(get(), []);
  assert.equal(get({ includeSnoozed: true })[0].snoozedUntil, until);
  assert.equal(get({ now: until })[0].snoozedUntil, null);
  assert.equal(new Store().getState(room.id).coordinationTodoMarks[0].snoozedUntil, until);
  assert.equal(
    updateWorkStep(
      f.store,
      f.hub,
      room.id,
      'make',
      { status: 'running', startedAt: Date.now() },
      { id: w.id, version, authorityRevision: card.authorityRevision }
    ),
    true
  );
  assert.equal(
    closeGuard(f.store, room.id, state.roomWorks[0], state.taskPlan.steps).reasons.some(
      r => r.code === 'needs_you'
    ),
    true
  );
  f.work({
    prior: state.roomWorks[0],
    group: false,
    sourceId: 'extra',
    authorityOnly: true,
    resolvedActions: [{ action: 'publish', effect: 'deny', quote: '不发布' }],
  });
  const current = get()[0];
  assert.equal(current.workVersion, version);
  assert.ok(current.authorityRevision > card.authorityRevision);
  assert.throws(() => f.act(card, 'resolve', { decision: 'allow' }), { status: 409 });
  assert.throws(() => f.act(current, 'dismiss'), { status: 400 });
  f.grant(true, false);
  assert.ok(!get()[0].allowedActions.includes('resolve'));
  assert.throws(() => f.act(current, 'resolve', { decision: 'allow' }), { status: 403 });
  f.grant(true);
  f.act(current, 'resolve', { decision: 'allow' });
  assert.equal(currentDecision(state.roomWorks[0], 'send').effect, 'allow');
  assert.equal(state.roomWorks[0].authority.decisions[0].resolution.source.kind, 'inbox');
  assert.deepEqual(get(), []);
  assert.throws(() => f.act(current, 'resolve', { decision: 'deny' }), { status: 409 });
  assert.equal(
    closeGuard(f.store, room.id, state.roomWorks[0], state.taskPlan.steps).reasons.some(
      r => r.code === 'needs_you'
    ),
    false
  );
  assert.deepEqual(f.calls, []);
});

test('普通群主按实际来源看待办，同一未决期间的群内追问可以直接拍板', t => {
  const { manager, room, store, state, work, grant, hub } = fixture(t);
  const say = text => store.appendMessage(room.id, { from: 'user', text });
  const first = say('先确定公开画册。');
  let w = work({ source: first.text, update: { goal: '公开画册', requestedDecision: 'send' } });
  const amend = fields => w = work({ prior: state.roomWorks[0], ...fields });
  amend({ group: false, sourceId: 'request-1', sourceSeq: null, source: '',
    update: { goal: '仅总管私聊的新标题', requestedDecision: 'publish' } });
  const approve = say('允许筹备。');
  amend({ sourceId: 'group:' + approve.seq, sourceSeq: approve.seq, authorityOnly: true,
    resolvedActions: [{ action: 'prepare', effect: 'allow', quote: approve.text }] });
  const pages = say('这次只做两页。');
  amend({ sourceId: 'group:' + pages.seq, sourceSeq: pages.seq, update: { detail: pages.text } });
  grant(false, false);
  const local = () => roomTodos(manager, room.id, '', { publicOnly: true });
  const post = (c, action, extra) => actOnTodo(manager, room.id, c.id, {
    expectedVersion: c.workVersion, authorityRevision: c.authorityRevision, action, ...extra,
  }, '', true);
  assert.deepEqual(allTodos(manager), []);
  assert.deepEqual(allTodos(manager, { publicOnly: true }), []);
  assert.equal(local().length, 1);
  assert.equal(local()[0].title, '公开画册');
  assert.ok(local()[0].allowedActions.includes('resolve'));
  const again = say('发布前也给我确认。');
  amend({ sourceId: 'group:' + again.seq, sourceSeq: again.seq, authorityOnly: true,
    resolvedActions: [{ action: 'publish', effect: 'ask', quote: again.text }] });
  const card = local().find(x => x.why.includes('发布成品'));
  assert.equal(card.at, again.ts);
  assert.doesNotMatch(JSON.stringify(local()), /仅总管私聊|request-1/);
  const events = [];
  hub.on('event', ev => {
    if (ev.type !== 'task-plan') return;
    const disk = new Store().getState(room.id).roomWorks[0];
    events.push({ ev, effect: currentDecision(disk, 'publish').effect, revision: disk.authorityRevision });
  });
  assert.throws(() => post(card, 'resolve', { expectedVersion: card.workVersion - 1, decision: 'deny' }), { status: 409 });
  post(card, 'snooze', { snoozedUntil: Date.now() + 100000 });
  assert.deepEqual(events, []);
  const receipt = post(card, 'resolve', { decision: 'deny' });
  assert.deepEqual(events, [{ ev: { type: 'task-plan', roomId: room.id, revision: state.taskPlan.revision },
    effect: 'deny', revision: receipt.authorityRevision }]);
  assert.equal(receipt.workVersion, w.version);
  assert.throws(() => post(card, 'resolve', { decision: 'allow' }), { status: 409 });
  assert.equal(events.length, 1);
  amend({ group: false, sourceId: 'request-2', sourceSeq: null, authorityOnly: true,
    resolvedActions: [{ action: 'publish', effect: 'ask', quote: '' }] });
  assert.ok(!local().some(x => x.why.includes('发布成品')), '先前已解决的群内提问不可公开新私聊待办');
});

test('撤权时保留群步骤和手工派单的真实回执，隔离同事项的总管步骤、恢复及其派生图', t => {
  const { state, manager, room, grant } = fixture(t);
  const m = (seq, from, fields) => ({ seq, from, text: '公开记录', ...fields });
  const messages = [
    m(0, 'user', {}), m(1, 'user', { managerTaskId: 'auto-run', managerKind: 'review' }),
    m(2, 'gpt', { managerResultId: 'auto-run', memberReceipt: { status: 'changes', reason: '总管回执' } }),
    m(3, 'user', { taskStepId: 'manual', managerTaskId: 'step:old' }),
    m(4, 'gpt', { managerResultId: 'step:old', memberReceipt: { status: 'delivered' } }),
    m(5, 'gpt', { imageRequestSeq: 1, generatedImage: true }), m(6, 'gpt', { generatedImage: true, imageRequestSeq: 3 }),
    m(7, 'user', {}), m(8, 'gpt', {}), m(9, 'user', {}),
  ];
  state.roomWorks = [{ id: 'book', scope: 'public', version: 1, authority: { entries: [
    { version: 1, source: { kind: 'group', seq: 0 } }, { version: 1, source: { kind: 'manager', seq: 9 } },
  ] } }];
  const base = { workId: 'book', workVersion: 1, status: 'partial', files: [] };
  state.taskPlan = { steps: [
    { ...base, id: 'manual', attempt: 'step:new', title: '手工步骤', resultSeq: 4, status: 'blocked' },
    { ...base, id: 'group-step', auto: true, origin: 'group', title: '群内校审', role: 'review', sourceSeq: 7,
      resultSeq: 8, verdict: 'changes' },
    { ...base, id: 'auto-run', auto: true, origin: 'manager', title: '总管步骤', role: 'review',
      sourceSeq: 1, resultSeq: 2, verdict: 'pass' },
  ] };
  manager.state.requests.push({ id: 'r', state: 'interrupted', tasks: [
    { ...base, id: 'recover', roomId: room.id, state: 'interrupted', recovery: { delivery: 'unknown' } },
  ] });
  const local = () => roomTodos(manager, room.id, '', { publicOnly: true });
  assert.ok(local().some(c => c.kind === 'recovery'));
  grant(false, false);
  assert.deepEqual(local().map(c => c.title).sort(), ['手工步骤','群内校审'].sort());
  const { annotate } = messageEvents(state, messages, { read: false });
  const archived = messageEvents(state, messages, { read: false, archivedJoint: true });
  assert.notEqual(archived.eventRevision, messageEvents(state, messages, { read: false }).eventRevision);
  assert.equal(archived.event({ ...messages[0], node: 'peer' }).kind, 'owner_decision');
  const marked = messages.map(annotate);
  assert.deepEqual(marked.map(r => r.event.kind), ['owner_decision', 'discussion', 'discussion',
    'dispatch_make', 'delivery', 'discussion', 'delivery', 'dispatch_review', 'review_changes', 'discussion']);
  for (const i of [1,2,5]) {
    assert.equal(marked[i].event.workId, null);
    assert.equal(marked[i].event.keyNode, false);
    assert.doesNotMatch(JSON.stringify(marked[i]), /总管回执|auto-run/);
  }
  for (const i of [0,3,4,6,7,8]) assert.equal(marked[i].event.workId, 'book');
  assert.equal(marked[4].memberReceipt.status, 'delivered');
});

test('恢复的三种证据独立聚合，只能跳转、预填和知悉；步骤可以忽略，版本更新后重现', t => {
  const f = fixture(t),
    { manager: m, room, state } = f;
  const w = f.work(),
    now = Date.now();
  const step = {
    id: 'p',
    title: '校对',
    status: 'partial',
    workId: w.id,
    workVersion: w.version,
    createdAt: now,
  };
  state.taskPlan.steps = [
    step,
    { ...step, id: 'b', status: 'blocked' },
    { ...step, id: 'late', status: 'running', startedAt: now - 1800001 },
    { ...step, id: 'new', status: 'running' },
    { ...step, id: 'old', superseded: true },
  ];
  const task = {
    id: 'job',
    roomId: room.id,
    workId: w.id,
    workVersion: w.version,
    state: 'interrupted',
    recovery: { attempt: 'job', process: 'lost', artifacts: 'unverifiable', delivery: 'unknown' },
  };
  m.state.requests.push({ id: 'req', binding: '', state: 'interrupted', at: now, tasks: [task] });
  const cards = allTodos(m);
  assert.equal(cards.filter(x => x.kind === 'step').length, 3);
  const rec = cards.find(x => x.kind === 'recovery');
  assert.match(rec.why, /失联.*无法核验.*未知/);
  assert.deepEqual(rec.allowedActions, ['jump', 'prefill', 'acknowledge']);
  for (const action of ['resolve', 'dismiss', 'snooze', 'retry', 'resend'])
    assert.throws(() => f.act(rec, action), { status: 400 });
  const facts = structuredClone(task);
  f.act(rec, 'acknowledge');
  assert.deepEqual(task, facts);
  assert.ok(!allTodos(m).some(c => c.kind === 'recovery'));
  task.recovery.delivery = 'partial';
  assert.match(allTodos(m).find(c => c.kind === 'recovery').why, /部分送达/);
  const chosen = cards.find(c => c.kind === 'step');
  f.act(chosen, 'dismiss');
  assert.ok(!allTodos(m).some(c => c.id === chosen.id));
  state.roomWorks[0] = { ...w, version: w.version + 1 };
  for (const s of state.taskPlan.steps) s.workVersion = w.version + 1;
  assert.ok(allTodos(m).some(c => c.id === chosen.id));
  assert.throws(() => f.act(chosen, 'dismiss'), { status: 409 });
  f.grant(false);
  assert.deepEqual(allTodos(m), []);
  assert.deepEqual(m.view('chat').todos, []);
  assert.throws(() => f.act(rec, 'acknowledge'), { status: 403 });
  assert.deepEqual(f.calls, []);
});

test('事件覆盖全部主类型，两个布尔修饰独立，普通探讨不从措辞猜测', () => {
  const w = {
    id: 'w',
    scope: 'public',
    version: 3,
    authority: {
      entries: [
        { source: { kind: 'group', seq: 4 }, version: 2 },
        { source: { kind: 'manager', seq: 5 }, version: 3 },
      ],
    },
  };
  const state = {
    roomWorks: [w],
    taskPlan: { steps: [{ id: 's', role: 'review', workId: 'w', workVersion: 2, superseded: true }] },
  };
  const order = {
    seq: 1,
    from: 'user',
    managerTaskId: 's',
    managerKind: 'review',
    managerWork: { id: 'w', version: 2 },
  };
  const { event } = messageEvents(state, [order]);
  const flags = event({ ...order, statusOnly: true });
  assert.equal(flags.kind, 'dispatch_review');
  assert.equal(flags.superseded, true);
  assert.equal(flags.statusOnly, true);
  assert.equal(flags.keyNode, false);
  for (const [tag, kind] of Object.entries({
    plan: 'dispatch_plan',
    make: 'dispatch_make',
    review: 'dispatch_review',
    question: 'verify',
    'draft-retry': 'draft_retry',
  }))
    assert.equal(event({ from: 'user', managerKind: tag }).kind, kind);
  for (const [tag, kind] of Object.entries({
    delivered: 'delivery',
    pass: 'review_pass',
    changes: 'review_changes',
    insufficient: 'review_insufficient',
    needs_input: 'needs_input',
    failed: 'failed',
  })) {
    const settled = messageEvents(
      {
        ...state,
        taskPlan: {
          steps: [
            {
              ...state.taskPlan.steps[0],
              resultSeq: 10,
              verdict: ['pass', 'changes', 'insufficient'].includes(tag) ? tag : null,
            },
          ],
        },
      },
      [order]
    ).event;
    const e = settled({
      from: 'gpt',
      seq: 10,
      managerResultId: 's',
      memberReceipt: { status: tag },
      text: '已记录',
    });
    assert.equal(e.kind, kind);
    assert.equal(e.superseded, true);
    assert.equal(e.keyNode, true);
    assert.ok(e.label && e.tone);
    assert.equal(e.summary, null);
  }
  assert.equal(event({ from: 'user', seq: 4 }).kind, 'owner_decision');
  assert.equal(event({ from: 'user', seq: 5 }).kind, 'discussion');
  assert.equal(event({ from: 'gpt', text: '审核通过，已经交付。' }).kind, 'discussion');
  assert.equal(event({ from: 'gpt', files: [{ name: '附件.txt' }] }).kind, 'delivery');
  assert.equal(event({ from: 'gpt', generatedImage: true, imageRequestSeq: 1 }).workVersion, 2);
  assert.equal(event({ from: 'user', taskStepId: 's' }).kind, 'dispatch_review');
  assert.equal(event({ from: 'gpt', pm: 'claude', seq: 4, managerResultId: 's' }).workId, null);
  const claim = { from: 'gpt', managerResultId: 's', memberReceipt: { status: 'pass', evidence: [] } };
  assert.equal(event(claim).kind, 'review_insufficient');
  assert.equal(messageEvents(state, [order], { read: false }).event(claim).kind, 'discussion');
  assert.equal(event({ from: 'system', failedOrder: { agent: 'gpt', seq: 1 } }).kind, 'failed');
  assert.equal(event({ from: 'gpt', sourceWork: { id: 'w', version: 2 } }).superseded, true);
});

test('较旧 2B 无步骤的取件恢复按绑定和来源群隔离，知悉不改变传输事实', t => {
  const f = fixture(t),
    { manager: m, room } = f;
  const direct = {
    id: 'get',
    state: 'interrupted',
    outboundRoomId: room.id,
    at: 4,
    tasks: [],
    recovery: { delivery: 'partial' },
    deliveryJournal: [{ roomId: room.id, status: 'sent' }],
  };
  m.state.requests.push(direct, { ...direct, id: 'other', binding: 'other' });
  const [card] = allTodos(m);
  assert.equal(allTodos(m).length, 1);
  assert.equal(card.workVersion, null);
  assert.equal(card.kind, 'recovery');
  assert.deepEqual(roomTodos(m, room.id, '', { publicOnly: true }), []);
  f.act(card, 'acknowledge');
  assert.deepEqual(allTodos(m), []);
  assert.equal(direct.recovery.delivery, 'partial');
  direct.recovery = { delivery: 'unknown' };
  assert.equal(allTodos(m).length, 1);
  f.grant(false);
  assert.deepEqual(allTodos(m), []);
  assert.ok(m.view('chat').requests.every(r => !r.recovery && !r.deliveryJournal));
  assert.deepEqual(f.calls, []);
});

test('自然语言按展示顺序忽略，稍后提醒到期时即使没有新消息也能唤醒只读刷新', t => {
  const f = fixture(t),
    { manager: m, room, state } = f;
  const w = f.work({ update: { requestedDecision: 'generate' } });
  state.taskPlan.steps.push({
    id: 'b',
    title: '再审一页',
    workId: w.id,
    workVersion: w.version,
    status: 'blocked',
    createdAt: 1,
  });
  assert.equal(m.memory.cards(room.id, '')[0].kind, 'needs_you');
  assert.match(m.memory.handle(room, { binding: '', id: 'q', text: '忽略第一条建议' }), /不支持/);
  assert.equal(allTodos(m).length, 2);
  let refreshes = 0;
  f.hub.on('event', e => {
    if (e.type === 'manager-bot') refreshes++;
  });
  const card = allTodos(m)[0],
    now = Date.now();
  t.mock.method(Date, 'now', () => now);
  f.act(card, 'snooze', { snoozedUntil: now + 10 });
  const count = refreshes;
  Date.now.mock.mockImplementation(() => now + 11);
  m.refreshSuggestions();
  assert.equal(refreshes, count + 1);
  assert.equal(allTodos(m)[0].id, card.id);
  f.act(card, 'snooze', { snoozedUntil: now + 500 });
  state.roomWorks[0] = { ...w, version: w.version + 1 };
  assert.equal(allTodos(m)[0].snoozedUntil, null);
  assert.throws(() => f.act(card, 'resolve', { decision: 'deny' }), { status: 409 });
});

test('长回执摘要优先级、已核验文件、结论行与实际公开老板改口的历史版本', t => {
  const f = fixture(t),
    msg = (text, seq) => ({ from: 'user', text, seq, ts: 200 + seq });
  for (const m of [msg('先定事项，清单是：白帆、木桥。', 0), msg('把木桥换成石桥，白帆保留。', 1)])
    publicGoalMessage(f.store, f.hub, f.room, m);
  const msgs = [msg('决定', 0), msg('改口', 1)];
  const active = messageEvents(f.state, msgs);
  assert.equal(active.event(msgs[0]).kind, 'owner_decision');
  assert.equal(active.event(msgs[0]).superseded, true);
  assert.equal(active.event(msgs[1]).superseded, false);
  const text = '文'.repeat(160) + '\n结论：已核对两页。';
  const message = {
    from: 'gpt',
    seq: 8,
    text,
    memberReceipt: { status: 'delivered', reason: '缺最后\n一页' },
  };
  const step = {
    id: 's',
    resultSeq: 8,
    role: 'make',
    status: 'delivered',
    artifactProof: {
      seq: 8,
      files: [
        { name: '/private/project/样张.pdf', sha256: createHash('sha256').update('sample').digest('hex') },
        { name: '未核验.pdf' },
      ],
    },
  };
  const { event } = messageEvents({ taskPlan: { steps: [step] } }, []);
  assert.equal(event(message).summary, '缺最后 一页');
  assert.equal(event({ ...message, memberReceipt: null }).summary, '交付文件：样张.pdf');
  assert.equal(event({ ...message, seq: 9, memberReceipt: null }).summary, '已核对两页。');
  assert.equal(event({ ...message, text: '文'.repeat(159) }).summary, null);
  assert.equal(
    event({ ...message, seq: 9, memberReceipt: { status: 'pass', reason: '已经通过。' } }).summary,
    '审校依据不足，未确认本版通过。'
  );
  assert.equal(event({ ...message, memberReceipt: null, seq: 9, text: '文'.repeat(160) }).summary, null);
  setLang('en');
  try {
    assert.equal(event({ from: 'gpt', text: '' }).label, 'Discussion');
  } finally {
    setLang('zh');
  }
});
