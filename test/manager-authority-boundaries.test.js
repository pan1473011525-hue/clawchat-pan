import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'claw-review-contract-')));
process.env.CLAWCHAT_HOME = path.join(temp, 'home');
process.env.CODEX_HOME = path.join(temp, 'synthetic-codex');
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
const mod = name => import(pathToFileURL(path.join(root, 'lib', name + '.js')).href);
const { Store } = await mod('store');
const { Hub } = await mod('hub');
const { ManagerBot } = await mod('manager-bot');
const { makeWork, ownerUpdate, publicGoalMessage } = await mod('room-work');
const { RoomTaskPlans, planAfterDelivery } = await mod('task-plan');
const { permissionAnswer, recordActions, currentDecision } = await mod('manager-authority');
const { closeGuard } = await mod('manager-close-guard');
const { saveAttachment, attachmentPath } = await mod('attachments');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(temp, 'room-')));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function settle(check) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await pause(5);
  }
  assert.ok(check(), '异步执行未在预期时间内结束');
}
function mem() {
  const room = { id: 'review-room', name: '隔离展陈', cwd: tmp(), members: ['gpt', 'gemini'] };
  const st = {},
    hub = new EventEmitter(),
    messages = [];
  const store = {
    getState: () => st,
    getRoom: () => room,
    getMessages: () => messages,
    listRooms: () => [room],
    saveState: (_id, s) => Object.assign(st, s),
    uploadsDir: () => path.join(room.cwd, 'uploads'),
  };
  let sourceSeq = 0;
  const owner = (words, prior) =>
    makeWork(store, hub, room, {
      source: words,
      ownerText: words,
      group: true,
      sourceId: 'group:' + ++sourceSeq,
      sourceSeq,
      prior,
      update: ownerUpdate(words, prior) || { quote: words },
    });
  return { room, st, hub, store, messages, owner };
}
for (const [name, legacy, criteriaOnly, allowed] of [
  ['手工步骤的验收标准提到禁止覆盖的原片', false, true, false],
  ['先建手工步骤后出现禁止覆盖原片的唯一事项', true, false, false],
  ['未绑定的合法手工整理任务不会一起被禁', true, false, true],
])
  test(name, () => {
    const { room, hub, store, owner } = mem(),
      calls = [];
    hub.managerTaskReady = () => true;
    hub.postManagerTask = (_id, _agent, text) => {
      calls.push(text);
      return new Promise(() => {});
    };
    const p = new RoomTaskPlans(store, hub);
    let w = legacy ? null : owner('禁止覆盖原片。');
    const added = p.change(room, {
      revision: p.read(room.id).revision,
      action: 'add',
      ...(w && { workId: w.id, expectedVersion: w.version }),
      title: allowed || criteriaOnly ? '整理现场素材' : '请覆盖原片',
      criteria: criteriaOnly ? '请覆盖原片' : '交付素材编号清单',
      agent: 'gpt',
      outputs: [],
      dependsOn: [],
    });
    const id = added.steps.at(-1).id;
    if (legacy) w = owner('禁止覆盖原片。');
    assert.equal(currentDecision(w, 'replace_asset')?.effect, 'deny');
    let blocked;
    try {
      p.change(room, { revision: p.read(room.id).revision, action: 'run', id });
      p.dispatch();
    } catch (e) {
      blocked = e.status;
    }
    if (allowed) {
      assert.equal(blocked, undefined);
      assert.equal(calls.length, 1);
    } else {
      assert.equal(calls.length, 0, '受限指令不能到达执行成员');
      assert.ok(blocked === 409 || p.read(room.id).steps.find(s => s.id === id).status === 'blocked');
    }
  });
for (const denied of [true, false])
  test(denied ? '首次事项在最终传输前改为禁止外发' : '未改变权限时普通文件仍可发一次', async () => {
    const { room, st, store, owner } = mem(),
      file = path.join(room.cwd, '公开稿.txt');
    fs.writeFileSync(file, '仅用于本次传输测试的展厅公开稿。');
    const req = { id: 'face000010', binding: 'one', tasks: [] },
      m = {
        store,
        state: { requests: [req] },
        revision: 0,
        grant: () => true,
        observing: () => false,
        changeRequest: (_id, fn) => Object.assign(req, fn(req)),
        replyTo: new Map(),
      };
    let sideEffects = 0,
      enter = 0;
    m.replyTo.set(req.id, (_text, canSend) => {
      enter++;
      if (denied) {
        const w = owner('禁止外发。');
        assert.equal(currentDecision(w, 'send')?.effect, 'deny');
      }
      if (!canSend()) return false;
      sideEffects++;
      return true;
    });
    let error;
    try {
      await ManagerBot.prototype.sendMediaSource.call(
        m,
        req.id,
        { file, name: path.basename(file), roomId: room.id },
        0,
        { verifyType: false }
      );
    } catch (e) {
      error = e;
    }
    assert.equal(enter, 1);
    assert.equal(sideEffects, denied ? 0 : 1);
    assert.equal(!!error, denied);
  });
for (const [name, text, effects] of [
  ['成员私聊自然语言生图在会话丢失后不自动重做', '请生成一张展厅海报。', 1],
  ['私聊普通问候仍保留会话丢失后重开能力', '你好，今天过得如何？', 2],
])
  test(name, async () => {
    const store = new Store(),
      room = store.createRoom({ name: '隔离私聊', cwd: tmp(), members: ['claude', 'gpt'] }),
      st = store.getState(room.id);
    st.sessions.claude = 'synthetic-old-session';
    store.saveState(room.id);
    let calls = 0;
    const h = new Hub(store, {
      run() {
        calls++;
        fs.writeFileSync(path.join(room.cwd, '调用-' + calls + '.txt'), '假成员调用');
        return {
          kill() {},
          done: Promise.resolve(
            calls === 1
              ? { ok: false, steps: [], sessionMismatch: true, error: 'session not found' }
              : { ok: true, steps: [], text: '已处理', session: 'synthetic-new' }
          ),
        };
      },
    });
    try {
      h.postUserMessage(room.id, text, [], 'claude');
      await settle(() => calls > 0 && !h.runs.size);
      await pause(15);
      assert.equal(calls, effects);
      assert.equal(fs.readdirSync(room.cwd).filter(f => f.startsWith('调用-')).length, effects);
      if (effects === 1) assert.equal(store.getState(room.id).effectRuns?.claude?.status, 'lost');
    } finally {
      await h.shutdown();
    }
  });
function real(t) {
  const store = new Store(),
    room = store.createRoom({ name: '独立审查群', members: ['gpt', 'gemini'], cwd: tmp() });
  const hub = new Hub(store, {
      run() {
        throw Error('不可调用真实引擎');
      },
    }),
    manager = new ManagerBot({
      store,
      hub,
      save() {},
      load: () => null,
      run() {
        throw Error('不可调用真实引擎');
      },
    });
  manager.schedule = () => {};
  manager.deliver = async () => {};
  manager.configure({
    enabled: true,
    agent: 'gpt',
    grants: [{ roomId: room.id, read: true, assign: true, stop: true }],
  });
  manager.ask = async (_prompt, data) => JSON.stringify({ status: 'delivered', quote: data.publicReply });
  t.after(async () => {
    manager.close();
    await hub.shutdown();
  });
  return { store, room, hub, manager };
}
const actualText =
  '沿着展厅的木地板向前，门侧陈列着手工样品。抬头顺着橱窗看去，展签列出了各个零件在组装时的先后顺序。';
for (const [name, role, directives, expectDone] of [
  ['制作途中撤回相关许可，迟到回执不能计入当前进度', 'make', ['禁止制作。'], false],
  ['撤回后重新授权，原制作尝试仍不能算作新授权的交付', 'make', ['禁止制作。', '批准制作。'], false],
  ['起草时只禁止外发，已获准的正文仍能交付', 'draft', ['禁止外发。'], true],
])
  test(name, async t => {
    const { store, room, hub, manager } = real(t),
      id = 'face000020',
      words = role === 'draft' ? '请起草展厅导览词。' : '请制作展厅样品。';
    const task = {
      id: id + '-1',
      agent: 'gpt',
      roomId: room.id,
      roomName: room.name,
      state: 'queued',
      kind: 'assignment',
      role: 'make',
      dependsOn: [],
      text: words,
      baseText: words,
      ...(role === 'draft' && { receiptOutput: 'text' }),
    };
    const w = makeWork(store, hub, room, {
      source: words,
      ownerText: words,
      sourceId: id,
      open: true,
      tasks: [task],
    });
    manager.state.requests.push({ id, binding: 'one', state: 'working', text: words, tasks: [task] });
    const done = Promise.withResolvers();
    let launches = 0;
    hub.postManagerTask = () => {
      launches++;
      return done.promise;
    };
    manager.launch(id, task);
    assert.equal(launches, 1);
    for (const text of directives) {
      const msg = store.appendMessage(room.id, { from: 'user', text });
      const now = publicGoalMessage(store, hub, room, msg);
      assert.equal(now.id, w.id);
      assert.equal(now.version, w.version);
    }
    const reply = store.appendMessage(room.id, { from: 'gpt', managerResultId: task.id, text: actualText });
    done.resolve({ state: 'done', text: reply.text });
    await settle(() => !manager.activeRooms.has(room.id));
    const result = manager.state.requests.find(r => r.id === id).tasks[0],
      step = store.getState(room.id).taskPlan.steps.find(s => s.id === task.id);
    assert.equal(result.state === 'done', expectDone);
    assert.equal(step.status === 'delivered', expectDone);
    if (!expectDone) assert.notEqual(store.getState(room.id).roomWorks[0].progress, actualText);
  });
for (const outcome of ['unchanged', 'deleted', 'rewritten'])
  test('手动普通文件在整项结案前复核 ' + outcome, () => {
    const { room, store, hub, st, owner } = mem(),
      w = owner('请制作展厅样品。');
    const file = path.join(room.cwd, '展签.txt');
    fs.writeFileSync(file, '当时交出的正文');
    const attempt = 'step:synthetic',
      step = {
        id: 's1',
        workId: w.id,
        workVersion: w.version,
        role: 'make',
        status: 'running',
        execution: 'running',
        attempt,
        agent: 'gpt',
        outputs: ['展签.txt'],
        workspace: room.cwd,
        baseline: { '展签.txt': '' },
        dependsOn: [],
      };
    const delivered = planAfterDelivery(
      room,
      { steps: [step] },
      { state: 'done', id: attempt },
      [{ seq: 1, text: '公开交付。', from: 'gpt', managerResultId: attempt }],
      s => s
    );
    assert.equal(delivered.steps[0].status, 'delivered');
    st.taskPlan = delivered;
    if (outcome === 'deleted') fs.unlinkSync(file);
    if (outcome === 'rewritten') fs.writeFileSync(file, '签字后换了另一版');
    const ok = outcome === 'unchanged';
    assert.equal(closeGuard(store, room.id, w, delivered.steps).ok, ok);
    const accepted = makeWork(store, hub, room, {
      prior: w,
      group: true,
      sourceId: 'group:99',
      sourceSeq: 99,
      source: '我确认本版交付',
      update: ownerUpdate('我确认本版交付', w),
    });
    assert.equal(accepted.stage === 'accepted', ok);
  });
for (const [name, text, effect] of [
  ['英文按出版动作批准', 'I approve publication.', 'allow'],
  ['英文以动名词明确批准发布', 'I approve publishing.', 'allow'],
  ['英文只答批准', 'approve', 'allow'],
  ['英文只答拒绝', 'deny', 'deny'],
])
  test(name, () => {
    const w = { id: 'w', version: 1 };
    w.authority = recordActions(w, [{ action: 'publish', effect: 'ask', quote: '请确认能否发布。' }], {
      kind: 'group',
      id: 'group:1',
      seq: 1,
    });
    const ans = permissionAnswer(text, w);
    assert.deepEqual(
      ans?.actions?.map(a => [a.action, a.effect]),
      [['publish', effect]]
    );
    const applied = recordActions(w, ans.actions, { kind: 'group', id: 'group:2', seq: 2 });
    assert.equal(applied.decisions[0].status, 'resolved');
    assert.equal(applied.decisions[0].resolution.effect, effect);
  });
test('存在两个未决动作时，英文只答批准不自动挑选', () => {
  const w = { id: 'w', version: 1 };
  w.authority = recordActions(
    w,
    ['publish', 'send'].map(action => ({ action, effect: 'ask', quote: '等我确认。' })),
    { kind: 'group', id: 'group:1', seq: 1 }
  );
  assert.deepEqual(permissionAnswer('approve', w), { ambiguous: true });
});

for (const type of ['file', 'attachment'])
  for (const status of ['unchanged', 'rewritten', 'deleted'])
    test('公开结构化 ' + type + ' 回执的原件在确认结案前 ' + status, async t => {
      const { store, room, hub, manager } = real(t),
        id = 'face000040',
        words = '整理本轮展厅资料并交一份样件文件。';
      const task = {
        id: id + '-1',
        agent: 'gpt',
        roomId: room.id,
        roomName: room.name,
        state: 'queued',
        kind: 'assignment',
        role: 'make',
        dependsOn: [],
        text: words,
        baseText: words,
      };
      const w = makeWork(store, hub, room, {
        source: words,
        ownerText: words,
        sourceId: id,
        open: true,
        tasks: [task],
      });
      manager.state.requests.push({ id, binding: 'one', state: 'working', text: words, tasks: [task] });
      const done = Promise.withResolvers();
      hub.postManagerTask = () => done.promise;
      manager.launch(id, task);
      let file, ref, body, files;
      if (type === 'file') {
        file = path.join(room.cwd, '展陈样件.txt');
        fs.writeFileSync(file, '审定时所见的原件');
        ref = { type, name: path.basename(file) };
        body = '交付文件：' + file;
      } else {
        const dir = store.uploadsDir(room.id),
          a = await saveAttachment(dir, '展陈样件.txt', 'text/plain', Buffer.from('审定时所见的原件'));
        file = attachmentPath(dir, a);
        ref = { type, id: a.id };
        body = '已附本轮整理的展陈样件文件。';
        files = [a];
      }
      const receipt = { v: 1, status: 'delivered', attempt: task.id, version: w.version, evidence: [ref] };
      store.appendMessage(room.id, {
        from: 'gpt',
        managerResultId: task.id,
        text: body,
        memberReceipt: receipt,
        ...(files && { files }),
      });
      done.resolve({ state: 'done', text: body, receiptReported: true });
      await settle(() => !manager.activeRooms.has(room.id));
      const state = store.getState(room.id),
        steps = state.taskPlan.steps,
        step = steps.find(s => s.id === task.id);
      assert.equal(step.status, 'delivered');
      assert.ok(
        step.artifactProof?.files?.some(x => x.type === type),
        '须持久化与该回执关联的原件证明'
      );
      assert.equal(closeGuard(store, room.id, w, steps).ok, true);
      if (status === 'rewritten') fs.writeFileSync(file, '结案前被替换的不同内容');
      if (status === 'deleted') fs.unlinkSync(file);
      const changed = status !== 'unchanged';
      const gate = closeGuard(store, room.id, w, steps);
      assert.equal(gate.ok, !changed);
      if (changed) assert.ok(gate.reasons.some(r => r.code === 'missing_artifact'));
      const accepted = makeWork(store, hub, room, {
        prior: w,
        group: true,
        sourceId: 'group:99',
        sourceSeq: 99,
        source: '我确认本版交付',
        update: ownerUpdate('我确认本版交付', w),
      });
      assert.equal(accepted.stage === 'accepted', !changed);
    });
