import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

test('HTTP 群审批条、总管收件箱、消息分页与增量历史的 CAS、撤权和私聊隔离', { timeout: 25000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-event-api-'));
  process.env.CLAWCHAT_HOME = home;
  const { Store, saveManagerBotState } = await import('../lib/store.js');
  const { publicGoalMessage } = await import('../lib/room-work.js');
  const store = new Store();
  const ordinary = store.createRoom({ name: '普通编辑群', members: ['claude', 'gpt'], cwd: home });
  const nativeMessage = store.appendMessage(ordinary.id, { from: 'user', text: '外发前必须先给我确认。' });
  const nativeWork = publicGoalMessage(store, { emit() {} }, ordinary, nativeMessage);
  const room = store.createRoom({ name: '画册样本', members: ['claude', 'gpt'], cwd: home });
  const add = m => store.appendMessage(room.id, m);
  const m0 = add({ from: 'user', text: '群里决定制作封面' });
  const m1 = add({ from: 'user', text: '一般群讨论' });
  const dm = add({ from: 'user', text: '单独给校对的文字', dm: 'gpt' });
  add({ from: 'claude', pm: 'gpt', pmIn: 'gpt', text: '成员私下沟通' });
  add({ from: 'gpt', generatedImage: true, sourceWork: { id: 'public-book', version: 1 }, text: '旧图' });
  add({ from: 'gpt', generatedImage: true, imageRequestSeq: m0.seq });
  add({ from: 'user', text: '公开操作', managerKind: 'make', managerTaskId: 'public-order' });
  const managedResult = add({ from: 'gpt', text: '群内原话可以保留', managerResultId: 'public-order',
    memberReceipt: { status: 'needs_input', reason: '仅随总管授权展示的回执', attempt: 'public-order' } });
  add({
    from: 'gpt',
    text: '普通记录',
    managerWork: { id: 'hidden-work', version: 16 },
    sourceWork: { id: 'hidden-work', version: 16 },
  });
  const state = store.getState(room.id);
  const work = (id, scope, goal) => ({
    id,
    scope,
    version: 2,
    authorityRevision: 1,
    goal,
    notes: [],
    requirements: [],
    authority: {
      entries: [
        {
          action: 'send',
          effect: 'ask',
          version: 2,
          source: { kind: 'manager', id: 'private-request', seq: m1.seq },
        },
      ],
      decisions: [
        {
          id: 'ask-send',
          type: 'needs_you',
          action: 'send',
          status: 'open',
          opened: { version: 2, source: { kind: 'group', seq: m0.seq } },
        },
      ],
    },
  });
  const desktopScope = createHash('sha256').update('manager:desktop').digest('hex');
  const pub = work('public-book', 'public', '群公开事项');
  pub.authority.decisions.push({ id: 'private-publish', type: 'needs_you', status: 'open', action: 'publish',
    opened: { source: { kind: 'manager', id: 'manager-question' }, version: 2 } });
  pub.authority.entries.push({
    action: 'make',
    effect: 'allow',
    source: { kind: 'group', id: 'group:0', seq: m0.seq },
    version: 1,
  });
  state.roomWorks = [
    work('hidden-work', desktopScope, '只在总管私聊出现的事项'),
    pub,
    work('other-owner', 'other-binding', '另一个绑定的私有事项'),
  ];
  state.taskPlan = {
    revision: 'seed',
    steps: [
      {
        id: 'partial',
        workId: pub.id,
        workVersion: 2,
        status: 'partial',
        title: '补齐封面',
        files: [],
        createdAt: 11,
      },
      {
        id: 'secret-step',
        workId: 'hidden-work',
        workVersion: 2,
        status: 'blocked',
        resultSeq: m1.seq,
        title: '私有步骤细节',
        reason: '隐藏文件名.pdf',
        files: [],
      },
    ],
  };
  store.saveState(room.id);
  const grants = [{ roomId: room.id, read: true, assign: true, stop: false }];
  saveManagerBotState({
    version: 1,
    settings: { enabled: true, agent: 'gpt', grants },
    receipts: [],
    requests: [
      {
        id: 'req',
        state: 'done',
        at: 6,
        text: '我自己的指令',
        scopeRoomId: room.id,
        deliveryIntent: [{ roomId: room.id, sha256: 'internal-ledger-hash' }],
        tasks: [
          {
            id: 't',
            roomId: room.id,
            workId: 'public-book',
            workVersion: 2,
            agent: 'gpt',
            state: 'done',
            error: '撤权后隐藏的回执名.pdf',
          },
        ],
      },
    ],
  });
  const root = fileURLToPath(new URL('../', import.meta.url)),
    fake = path.join(root, 'scripts/fake');
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    stdio: 'ignore',
    env: {
      ...process.env,
      PATH: [fake, process.env.PATH].join(path.delimiter),
      SHELL: path.join(fake, 'fakeshell'),
      HOME: home,
      USERPROFILE: home,
      CLAWCHAT_PORT: String(port),
      CLAWCHAT_PROJECTS: home,
      CODEX_HOME: path.join(home, 'codex'),
      DSH_HOME: path.join(home, 'dsh'),
      GEMINI_CLI_HOME: path.join(home, 'gemini'),
    },
  });
  const closed = once(server, 'close');
  t.after(async () => {
    server.kill();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + port + '/api';
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(base + '/health').then(
        r => r.ok,
        () => false
      )
    )
      break;
    await delay(60);
  }
  const get = async url => {
    const r = await fetch(base + url);
    assert.equal(r.status, 200, url);
    return r.json();
  };
  const post = (url, body, header = true) =>
    fetch(base + url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(header && { 'X-ClawChat': '1' }),
      },
      body: JSON.stringify(body),
    });
  const group = '/rooms/' + room.id,
    messages = group + '/messages',
    inbox = '/manager-bot/todos';
  const ordinaryGroup = '/rooms/' + ordinary.id;
  assert.equal((await fetch(base + inbox + '?roomId=' + ordinary.id)).status, 403);
  const nativeCard = (await get(ordinaryGroup + '/todos')).todos[0];
  assert.equal(nativeCard.workId, nativeWork.id);
  assert.ok(nativeCard.allowedActions.includes('resolve'));
  const localEvents = await get(ordinaryGroup + '/messages?conv=g&history=1');
  assert.equal(localEvents.keyNodes[0].event.kind, 'owner_decision');
  const visible = await get(group + '/todos');
  assert.doesNotMatch(JSON.stringify(visible), /hidden-work|other-owner|只在总管|隐藏文件名/);
  const all = await get(inbox);
  assert.doesNotMatch(JSON.stringify(await get(group + '/task-plan')), /hidden-work|secret-step|隐藏文件名/);
  assert.ok(all.todos.some(c => c.workId === 'hidden-work'));
  assert.doesNotMatch(JSON.stringify(all), /other-owner/);
  const choice = visible.todos.find(c => c.kind === 'needs_you'),
    step = visible.todos.find(c => c.kind === 'step');
  const managerChoice = visible.todos.find(c => c.why.includes('发布成品'));
  const privateChoice = all.todos.find(c => c.workId === 'hidden-work' && c.kind === 'needs_you');
  const fields = [
    'id',
    'kind',
    'roomId',
    'roomName',
    'workId',
    'workVersion',
    'authorityRevision',
    'title',
    'why',
    'suggestedReply',
    'allowedActions',
    'options',
    'recommended',
    'snoozedUntil',
    'at',
  ].sort();
  assert.deepEqual(Object.keys(choice).sort(), fields);
  assert.equal(choice.at, m0.ts);
  const cas = { roomId: room.id, expectedVersion: 2, authorityRevision: 1 };
  assert.equal(
    (await post(group + '/todos/' + privateChoice.id + '/resolve', { ...cas, decision: 'allow' })).status,
    409
  );
  const prefix = inbox + '/' + choice.id + '/';
  assert.equal((await post(prefix + 'resolve', { ...cas, decision: 'allow' }, false)).status, 403);
  assert.equal(
    (await post(prefix + 'resolve', { roomId: room.id, expectedVersion: 2, decision: 'allow' })).status,
    400
  );
  assert.equal((await post(prefix + 'dismiss', cas)).status, 400);
  const until = Date.now() + 100000;
  assert.equal((await post(prefix + 'snooze', { ...cas, snoozedUntil: until })).status, 200);
  assert.ok(!(await get(group + '/todos')).todos.some(c => c.id === choice.id));
  assert.equal(
    (await get(group + '/todos?includeSnoozed=1')).todos.find(c => c.id === choice.id).snoozedUntil,
    until
  );
  assert.equal((await post(group + '/todos/' + step.id + '/dismiss', cas)).status, 200);
  const list = await get(messages + '?conv=g');
  assert.equal(list.messages.find(m => m.seq === managedResult.seq).event.kind, 'needs_input');
  assert.doesNotMatch(
    JSON.stringify(list),
    /单独给校对|成员私下|hidden-work|other-owner|私有步骤|隐藏文件名/
  );
  const plan = await get(group + '/task-plan');
  assert.deepEqual(
    plan.steps.map(s => s.id),
    ['partial']
  );
  assert.equal((await post(group + '/task-plan', { action: 'remove', id: 'secret-step' })).status, 404);
  assert.equal(list.messages.find(m => m.seq === m1.seq).event.kind, 'discussion');
  assert.equal(list.messages.find(m => m.text === '旧图').event.superseded, true);
  assert.equal(list.messages.find(m => m.imageRequestSeq === m0.seq).event.superseded, true);
  const ext = await get(messages + '?conv=g&history=1&eventIndex=1');
  assert.equal(ext.visibleCount, list.messages.length);
  const changes = await get(messages + '?conv=g&history=1&eventIndex=1&after=' + ext.through + '&eventRevision=' + ext.eventRevision);
  assert.equal(changes.visibleCount, 0);
  assert.deepEqual(changes.extraEvents, []);
  const batch = await get(messages + '?conv=g&eventSeqs=' + [dm.seq, managedResult.seq, managedResult.seq].join(','));
  assert.deepEqual(batch.messages.map(m=>m.seq), [managedResult.seq]);
  assert.equal(batch.messages[0].event.kind,'needs_input');
  assert.equal((await fetch(base+messages+'?eventSeqs=1')).status,400);
  assert.equal((await fetch(base+messages+'?conv=g&eventSeqs='+Array(81).fill(0).join(','))).status,400);
  const page = await get(messages + '?conv=g&limit=2');
  assert.equal(page.messages.length, 2);
  assert.ok(page.messages.every(m => m.event));
  const privateChat = await get(messages + '?conv=d%3Agpt');
  assert.equal(privateChat.messages.length, 2);
  assert.ok(privateChat.messages.every(m => m.event.workId === null));
  const history = await get(messages + '?history=1');
  assert.deepEqual(
    history.entries.map(e => e.seq),
    [0, 1, 6]
  );
  assert.ok(history.keyNodes.some(e => e.event.kind === 'delivery'));
  assert.deepEqual(
    (await get(messages + '?history=1&conv=d%3Agpt')).entries.map(e => e.seq),
    [dm.seq]
  );
  const incremental =
    messages + '?history=1&after=' + history.through + '&eventRevision=' + history.eventRevision;
  assert.deepEqual((await get(incremental)).keyNodes, []);
  // 两个入口同时答同一版，只有第一笔可以写进台账。
  const replies = await Promise.all([
    post(prefix + 'resolve', { ...cas, decision: 'deny' }),
    post(group + '/todos/' + choice.id + '/resolve', { ...cas, decision: 'deny' }),
  ]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  const disk = new Store().getState(room.id).roomWorks.find(w => w.id === pub.id);
  assert.equal(disk.version, 2);
  assert.equal(disk.authorityRevision, 2);
  assert.equal(disk.allowReturn, false);
  assert.equal(disk.authority.entries.filter(e => e.source.kind === 'inbox').length, 1);
  const reset = await get(incremental);
  assert.equal(reset.resetKeyNodes, true);
  assert.deepEqual(reset.entries, []);
  assert.deepEqual(reset.keyNodes, history.keyNodes);
  assert.equal(
    (
      await post('/manager-bot', {
        action: 'settings',
        enabled: true,
        agent: 'gpt',
        grants: [{ ...grants[0], read: false }],
      })
    ).status,
    200
  );
  assert.deepEqual((await get(inbox)).todos, []);
  const revokedBatch = await get(messages+'?conv=g&eventSeqs='+managedResult.seq);
  assert.equal(revokedBatch.messages[0].event.kind,'discussion');
  assert.doesNotMatch(JSON.stringify(revokedBatch),/仅随总管授权展示的回执|memberReceipt|managerResultId/);
  assert.equal((await fetch(base + inbox + '?roomId=' + room.id)).status, 403);
  assert.ok(!(await get(group + '/todos')).todos.some(c => c.id === managerChoice.id));
  assert.equal((await post(group + '/todos/' + managerChoice.id + '/resolve',
    { ...cas, authorityRevision: disk.authorityRevision, decision: 'allow' })).status, 409);
  assert.equal((await post(prefix + 'snooze', { ...cas, snoozedUntil: until })).status, 403);
  const chat = await get('/manager-bot?view=chat');
  assert.doesNotMatch(JSON.stringify(chat), /hidden-work|public-book|隐藏的回执名|internal-ledger-hash/);
  const masked = await get(messages + '?conv=g');
  assert.doesNotMatch(JSON.stringify(masked), /hidden-work|public-order|仅随总管授权展示的回执/);
  assert.equal(masked.messages.find(m => m.seq === m0.seq).event.workId, pub.id);
  const maskedResult = masked.messages.find(m => m.seq === managedResult.seq);
  assert.equal(maskedResult.event.kind, 'discussion');
  assert.equal(maskedResult.text, '群内原话可以保留');
  const revoked = await get(incremental);
  assert.equal(revoked.resetKeyNodes, true);
  assert.ok(revoked.keyNodes.some(n => n.seq === m0.seq && n.event.kind === 'owner_decision' && n.event.workId === pub.id));
  assert.ok(!revoked.keyNodes.some(n => n.seq === managedResult.seq));
  await post('/manager-bot', { action: 'settings', enabled: false, agent: 'gpt', grants: [] });
  const localCas = { expectedVersion: nativeCard.workVersion, authorityRevision: nativeCard.authorityRevision,
    decision: 'allow' };
  const resolveNative = ordinaryGroup + '/todos/' + nativeCard.id + '/resolve';
  assert.equal((await post(resolveNative, localCas, false)).status, 403);
  assert.equal((await post(inbox + '/' + nativeCard.id + '/resolve', { roomId: ordinary.id, ...localCas })).status, 403);
  assert.equal((await post(resolveNative, localCas)).status, 200);
  assert.deepEqual((await get(ordinaryGroup + '/todos')).todos, []);
  assert.equal((await post(resolveNative, localCas)).status, 409);
  assert.equal((await post(group + '/clear', { forget: false })).status, 200);
  const cleared = await get(incremental);
  assert.equal(cleared.resetHistory, true);
  assert.equal(cleared.through, 0); // 新记录 0 是 Hub 的清空提示。
  assert.deepEqual(cleared.entries, []);
  assert.deepEqual(cleared.keyNodes, []);
  const localDraft = ordinaryGroup + '/todos/' + nativeCard.id + '/draft?expectedVersion=' + nativeCard.workVersion + '&authorityRevision=';
  assert.equal((await get(localDraft + nativeCard.authorityRevision)).draft, null);
  const updatedRevision = nativeCard.authorityRevision + 1;
  assert.match((await get(localDraft + updatedRevision)).draft, /已核验成品/);
  assert.equal((await get(localDraft + nativeCard.authorityRevision)).draft, null);
  assert.equal((await fetch(base + inbox + '/' + nativeCard.id + '/draft?roomId=' + ordinary.id +
    '&expectedVersion=' + nativeCard.workVersion + '&authorityRevision=' + updatedRevision)).status, 403);

});
