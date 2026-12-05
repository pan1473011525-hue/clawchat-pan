import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-reading-')));
process.env.CLAWCHAT_HOME = path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { Store } = await import('../lib/store.js');
const { buildTurn } = await import('../lib/hub.js');
const { WeChatBridge } = await import('../lib/wechat.js');
const { withAuthority, currentDecision } = await import('../lib/manager-authority.js');
const { orderedDeliverables } = await import('../lib/manager-media.js');
const { sealManifest } = await import('../lib/manager-close-guard.js');
const { annotationSource, annotationContext, checkedAnnotations, searchReading } =
  await import('../lib/room-reading.js');
const { roomDrawer, drawerPreview, sendDrawerArtifact } = await import('../lib/room-drawer.js');

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64'
);
const q = o => new URLSearchParams(o);
const digest = x => createHash('sha256').update(x).digest('hex');
function setup() {
  const store = new Store(),
    grants = new Set(),
    hub = new EventEmitter(),
    manager = { store, hub, revision: 0, state: { requests: [] }, grant: id => grants.has(id) };
  const room = store.createRoom({
    name: '山海编辑室',
    members: ['gpt', 'claude'],
    cwd: fs.mkdtempSync(path.join(root, 'work-')),
  });
  const msg = (from, text, extra = {}) => store.appendMessage(room.id, { from, text, ...extra });
  return { room, manager, store, grants, msg, state: store.getState(room.id) };
}
function fixtures() {
  const x = setup(),
    { room, msg, state } = x;
  msg('user', '沿岸地图');
  const w = withAuthority(
    {
      id: 'map',
      origin: 'group',
      scope: 'public',
      goal: '沿岸地图',
      sourceSeq: 0,
      version: 1,
      authorityRevision: 0,
      items: [],
      stage: 'active',
    },
    [{ action: 'send', effect: 'allow', quote: '允许本版外发' }],
    { kind: 'group', id: 'group:0', seq: 0 }
  );
  state.roomWorks = [w];
  const task = msg('gpt', '沿岸原件'),
    review = msg('claude', '本版审核通过'),
    file = path.join(room.cwd, 'map.txt'),
    bytes = Buffer.from('沿岸路线\n本次交付\n');
  fs.writeFileSync(file, bytes);
  const maker = {
    id: 'mk',
    agent: 'gpt',
    role: 'make',
    origin: 'group',
    status: 'delivered',
    workId: w.id,
    workVersion: 1,
    resultSeq: task.seq,
    artifactProof: {
      agent: 'gpt',
      seq: task.seq,
      attempt: 'mk',
      files: [{ name: 'map.txt', type: 'file', file, sha256: digest(bytes) }],
    },
  };
  const audit = {
    id: 'rv',
    agent: 'claude',
    role: 'review',
    origin: 'group',
    workId: w.id,
    workVersion: 1,
    status: 'delivered',
    verdict: 'pass',
    resultSeq: review.seq,
    dependsOn: ['mk'],
  };
  state.taskPlan = { steps: [maker, audit] };
  let sends = 0;
  const channel = {
    binding: 'binding',
    send: async (media, permit) => {
      assert.ok(permit());
      assert.deepEqual(media.bytes, bytes);
      sends++;
      return true;
    },
  };
  const bridge = { artifactChannel: () => channel },
    list = () => roomDrawer(x.manager, bridge, room),
    row = () => list().artifacts[0];
  const send = (
    id = row().id,
    body = { expectedVersion: w.version, authorityRevision: w.authorityRevision }
  ) => sendDrawerArtifact(x.manager, bridge, room, id, body);
  return {
    ...x,
    w,
    task,
    review,
    maker,
    audit,
    bytes,
    file,
    channel,
    bridge,
    list,
    row,
    send,
    sends: () => sends,
  };
}
test('跨群三个范围在计算正文、群名和命中数以前排除私聊、联合归档、单聊和未授权总管来源', () => {
  const { manager, store, room, msg, state, grants } = setup(),
    needle = '港湾参照',
    find = (args = {}, local = null) => searchReading(manager, q({ q: needle, ...args }), local);
  msg('gpt', needle);
  msg('gpt', needle, { dm: 'gpt' });
  msg('claude', needle, { pm: 'gpt', pmIn: 'gpt' });
  msg('gpt', '公开句。<私聊老板>' + needle + '</私聊老板>', { files: [{ name: needle + '.txt' }] });
  state.roomWorks = [
    { id: 'shared', origin: 'manager', scope: 'public', version: 1 },
    { id: 'private', scope: 'private', version: 1 },
  ];
  msg('user', needle, { managerTaskId: 'mgr', managerWork: { id: 'shared', version: 1 } });
  const privateOrder = msg('user', needle, {
    managerTaskId: 'secret',
    managerWork: { id: 'private', version: 1 },
  });
  msg('system', needle, { failedOrder: { seq: privateOrder.seq, agent: 'gpt' } });
  msg('gpt', needle, { imageRequestSeq: privateOrder.seq });
  for (const extra of [
    { members: ['gpt'] },
    { members: ['claude', 'gpt'], archivedJoint: true },
    { members: ['claude', 'gpt'], archivedAt: 1 },
  ]) {
    const r = store.createRoom({ name: needle, members: extra.members, cwd: root });
    Object.assign(r, extra);
    store.appendMessage(r.id, { from: 'gpt', text: needle });
  }
  assert.equal(find({ scope: 'current', room: room.id }).total, 1);
  assert.equal(find().total, 1);
  assert.equal(find().hits[0].seq, 0);
  assert.deepEqual(find().roomMatches, []);
  assert.equal(find({ scope: 'granted' }).total, 0);
  grants.add(room.id);
  assert.equal(find({ scope: 'granted' }).total, 2);
  assert.equal(find({ event: 'failed' }).total, 0);
  assert.equal(find({ scope: 'current', room: 'missing' }).total, 0);
  grants.clear();
  assert.deepEqual({ ...find().facets.from }, { gpt: 1 });
  assert.equal(find({ conv: 'd:gpt' }, room).total, 2);
  assert.throws(() => find({ conv: 'd:gpt' }), { status: 400 });
});
test('多个重复选段按原作者分发，私聊、改版、清空和撤权后绝不复用原文', () => {
  const { manager, room, msg, state, grants, store } = setup(),
    a = msg('gpt', '第一处。第一处。\n\n尾段'),
    b = msg('claude', '复核原句'),
    dm = msg('gpt', '内部片段', { dm: 'gpt' });
  const ref = (m, block, start, end, conv = 'g') => {
    const s = annotationSource(manager, room, conv, m.seq);
    return {
      roomId: room.id,
      conv,
      seq: m.seq,
      revision: s.revision,
      block,
      start,
      end,
      quote: s.blocks[block].slice(start, end),
      instruction: m.from + '的意见',
    };
  };
  const refs = [ref(a, 0, 4, 8), ref(b, 0, 0, 4)],
    anchors = checkedAnnotations(manager, room, 'g', refs).map(({ quote, ...r }) => r);
  const message = { text: '修改选段', from: 'user', annotations: anchors },
    context = (agent, m = message) => annotationContext(manager, room.id, agent, m);
  assert.match(context('gpt'), /第一处/);
  assert.doesNotMatch(context('gpt'), /复核原句/);
  assert.match(context('claude'), /复核原句/);
  assert.equal(context('gemini'), '');
  const turn = buildTurn(
    room,
    'gpt',
    [message],
    false,
    store.uploadsDir(room.id),
    false,
    [],
    null,
    (id, agent, m) => context(agent, m)
  );
  assert.match(JSON.stringify(turn), /其余段落保持原样/);
  assert.throws(() => checkedAnnotations(manager, room, 'g', [{ ...refs[0], start: 1 }]), { status: 409 });
  assert.throws(() => annotationSource(manager, room, 'g', dm.seq), { status: 409 });
  assert.throws(() => checkedAnnotations(manager, room, 'g', [ref(dm, 0, 0, 4, 'd:gpt')]), { status: 409 });
  a.text = '改后的正文';
  assert.throws(() => checkedAnnotations(manager, room, 'g', refs), { status: 409 });
  assert.doesNotMatch(context('gpt'), /第一处/);
  state.roomWorks = [{ id: 'm', origin: 'manager', scope: 'public', version: 1 }];
  const managed = msg('gpt', '授权前原文', {
    sourceWork: { id: 'm', version: 1 },
    managerResultId: 'manager',
  });
  grants.add(room.id);
  const old = ref(managed, 0, 0, 4);
  grants.clear();
  assert.throws(() => checkedAnnotations(manager, room, 'g', [old]), { status: 409 });
  store.clearMessages(room.id);
  msg('gpt', '第一处。第一处。\n\n尾段', { ts: a.ts });
  assert.throws(() => checkedAnnotations(manager, room, 'g', [refs[0]]), { status: 409 });
});
test('终稿、过程稿与旧版按真实本版制作、独立审校和原件区分', async () => {
  const x = fixtures();
  assert.equal(x.row().kind, 'final');
  assert.deepEqual((await drawerPreview(x.manager, x.bridge, x.room, x.row().id)).bytes, x.bytes);
  const { id } = x.row();
  assert.ok(!JSON.stringify(x.list()).includes(x.room.cwd));
  x.audit.verdict = 'changes';
  assert.equal(x.row().kind, 'process');
  assert.equal(x.row().canSend, false);
  x.audit.verdict = 'pass';
  x.review.memberReceipt = { status: 'pass', version: 0, attempt: 'rv' };
  assert.equal(x.row().kind, 'process');
  delete x.review.memberReceipt;
  x.review.memberReceipt = { status: 'changes', version: 1, attempt: 'rv' };
  assert.equal(x.row().kind, 'process');
  delete x.review.memberReceipt;
  x.maker.superseded = true;
  assert.equal(x.row().kind, 'old');
  delete x.maker.superseded;
  x.w.version = 2;
  assert.equal(x.row().kind, 'old');
  x.w.version = 1;
  fs.writeFileSync(x.file, '替换后的文件');
  assert.equal(x.row().verified, false);
  await assert.rejects(drawerPreview(x.manager, x.bridge, x.room, id), { status: 404 });
});
test('真实群图清单与结构化单件回执并存时整套验真；缺件、核实挂起均不允许发出', async () => {
  const x = fixtures(),
    items = ['港湾', '山脊'];
  x.w.items = items;
  const names = items.map(n => path.join(x.room.cwd, n + '.png'));
  names.forEach(f => fs.writeFileSync(f, png));
  const txt = items.map((n, i) => '交付文件：' + n + '｜' + names[i]).join('\n');
  const manifest = orderedDeliverables(x.room, txt, items, x.task, x.store.uploadsDir(x.room.id), 0);
  assert.equal(manifest.sources.length, 2);
  x.maker.manifest = sealManifest(manifest);
  assert.ok(x.maker.manifest.sources.every(f => f.receiptSha256 === digest(png)));
  assert.deepEqual(
    x.list().artifacts.map(a => a.name),
    ['港湾.png', '山脊.png']
  );
  assert.ok(x.list().artifacts.every(a => a.kind === 'final'));
  x.manager.verification = {
    hold: (binding, room, work) => binding === 'binding' && room === x.room.id && work === x.w.id,
  };
  assert.equal(x.row().canSend, false);
  await assert.rejects(x.send(), { status: 409 });
  delete x.manager.verification;
  const id = x.row().id;
  fs.unlinkSync(names[1]);
  assert.ok(x.list().artifacts.every(a => !a.verified && !a.canSend));
  await assert.rejects(x.send(id), { status: 404 });
  assert.equal(x.sends(), 0);
});
test('群内审批条落盘的 inbox 许可可用；更晚的私聊决定不能把已失效的公开允许留在抽屉', () => {
  const x = fixtures(),
    ask = { kind: 'group', id: 'group:3', seq: 0 },
    yes = { kind: 'inbox', id: 'inbox:1' };
  let w = withAuthority(x.w, [{ action: 'send', effect: 'ask', quote: '先问' }], ask);
  w = withAuthority(w, [{ action: 'send', effect: 'allow', quote: '批准' }], yes);
  x.state.roomWorks = [w];
  assert.equal(x.row().canSend, true);
  assert.equal(x.list().works[0].permissions.find(d => d.action === 'send').effect, 'allow');
  w = withAuthority(w, [{ action: 'send', effect: 'deny', quote: '私聊决定' }], {
    kind: 'manager',
    id: 'private/2',
  });
  x.state.roomWorks = [w];
  assert.equal(currentDecision(w, 'send').effect, 'deny');
  assert.equal(x.row().canSend, false);
  assert.ok(!x.list().works[0].permissions.some(a => a.action === 'send'));
  assert.ok(!JSON.stringify(x.list()).includes('私聊决定'));
});
test('微信发送校验 CAS 并在传输前落盘占位；并发与重启后均不重发', async () => {
  const x = fixtures();
  await assert.rejects(x.send(x.row().id, { expectedVersion: 0, authorityRevision: 0 }), { status: 409 });
  const first = x.send();
  await assert.rejects(x.send(), { status: 409 });
  assert.deepEqual(await first, { sent: true });
  assert.equal(x.sends(), 1);
  assert.equal(x.w.version, 1);
  assert.equal(x.state.drawerTransfers[0].status, 'sent');
  x.store.states.clear();
  await assert.rejects(x.send(), { status: 409 });
  assert.equal(x.sends(), 1);
});
test('微信传输中撤权或送达不明时禁重发；删除群后异步回执不能重建群目录', async () => {
  for (const mode of ['revoke', 'delete']) {
    const x = fixtures();
    let entered, release;
    const start = new Promise(r => {
      entered = r;
    });
    const gate = new Promise(r => {
      release = r;
    });
    x.channel.send = async (_media, permit) => {
      entered();
      await gate;
      return permit();
    };
    const sent = x.send();
    await start;
    if (mode === 'delete') x.store.deleteRoom(x.room.id);
    else x.manager.revision++;
    release();
    await assert.rejects(sent);
    if (mode === 'delete') assert.equal(fs.existsSync(x.store.roomDir(x.room.id)), false);
    else {
      assert.equal(x.state.drawerTransfers[0].status, 'unknown');
      await assert.rejects(x.send(), { status: 409 });
    }
  }
});
test('微信仅在当前绑定用户提供入站上下文后开放，换绑或停用立即失效', async () => {
  const x = fixtures(),
    bridge = new WeChatBridge({
      store: x.store,
      hub: { status: () => [{ roomId: x.room.id }], queued: () => [] },
      agentName: x => x,
      saveAccount() {},
      api: { send: async () => ({}) },
    });
  const account = { botId: 'fake', userId: 'local-test', roomId: x.room.id };
  bridge.account = account;
  bridge.polling = new AbortController();
  assert.equal(bridge.artifactChannel(x.room.id), null);
  const m = {
    message_type: 1,
    message_id: '1',
    context_token: 'test-only',
    item_list: [{ type: 1, text_item: { text: '你好' } }],
  };
  bridge.receive(account, { ...m, from_user_id: 'other' });
  assert.equal(bridge.artifactChannel(x.room.id), null);
  bridge.receive(account, { ...m, from_user_id: account.userId });
  assert.ok(bridge.artifactChannel(x.room.id));
  assert.equal(bridge.artifactChannel('other'), null);
  bridge.polling.abort();
  assert.equal(bridge.artifactChannel(x.room.id), null);
});

test('富文本选段按屏幕所见文字定位，嵌套代码、重复文字与原样下划线均能匹配', () => {
  const x = setup(),
    source =
      '请见 **\x60draft.md\x60** 后面的文字。__保留下划线__。[路线](https://example.org/map) 与 \x60**原样**\x60。';
  const m = x.msg('gpt', source),
    s = annotationSource(x.manager, x.room, 'g', m.seq);
  assert.equal(s.blocks[0], '请见 draft.md 后面的文字。__保留下划线__。路线 与 **原样**。');
  const quote = '后面的文字',
    start = s.blocks[0].indexOf(quote);
  assert.equal(
    checkedAnnotations(x.manager, x.room, 'g', [
      {
        roomId: x.room.id,
        seq: m.seq,
        conv: 'g',
        block: 0,
        revision: s.revision,
        start,
        end: start + quote.length,
        quote,
        instruction: '缩短',
      },
    ])[0].start,
    start
  );
});
test('旧绑定的其他事项发送过相同文件，不得透露旧记录或阻挡当前收件人', () => {
  const x = fixtures();
  x.manager.state.requests = [
    {
      binding: 'old-binding',
      tasks: [{ id: 'other', roomId: x.room.id, workId: 'private', workVersion: 1 }],
      deliveryJournal: [
        { attempt: 'other', roomId: x.room.id, workVersion: 1, sha256: digest(x.bytes), status: 'sent' },
      ],
    },
  ];
  assert.equal(x.row().canSend, true);
  x.manager.state.requests[0].binding = 'binding';
  assert.equal(x.row().canSend, true);
  x.manager.state.requests[0].tasks[0].workId = x.w.id;
  assert.equal(x.row().canSend, false);
});

test('确定性假成员收到本段后实际局部改稿，原始消息和其他段落保持完整', async t => {
  const { Hub } = await import('../lib/hub.js'),
    x = setup(),
    original = '开头保留。\n\n西侧入口。\n\n结尾保留。',
    changed = '开头保留。\n\n旧港入口。\n\n结尾保留。';
  const m = x.msg('gpt', original),
    src = annotationSource(x.manager, x.room, 'g', m.seq);
  const refs = checkedAnnotations(x.manager, x.room, 'g', [
    {
      roomId: x.room.id,
      conv: 'g',
      seq: m.seq,
      revision: src.revision,
      block: 1,
      start: 0,
      end: 5,
      quote: '西侧入口。',
      instruction: '改为旧港入口。',
    },
  ]);
  const calls = [],
    hub = new Hub(x.store, {
      run: (agent, o) => {
        calls.push({ agent, prompt: o.prompt });
        return {
          done: Promise.resolve({
            ok: true,
            session: 'test-session',
            steps: [],
            text: o.prompt.includes('"原文":"西侧入口。","修改意见":"改为旧港入口。"') ? changed : '[PASS]',
          }),
          kill() {},
        };
      },
    });
  t.after(() => hub.shutdown());
  hub.annotationContext = (id, agent, m) => annotationContext(x.manager, id, agent, m);
  const result = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('未收到假成员局部修改')), 3000);
    hub.on('event', e => {
      if (e.type === 'message' && e.message?.text === changed) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  hub.postUserMessage(
    x.room.id,
    '请按批注仅修改选段。',
    [],
    null,
    null,
    null,
    ['gpt'],
    [],
    '',
    null,
    null,
    refs.map(({ quote, ...r }) => r)
  );
  await result;
  assert.deepEqual(
    calls.map(c => c.agent),
    ['gpt']
  );
  assert.equal(x.store.getMessages(x.room.id)[m.seq].text, original);
  const owner = x.store.getMessages(x.room.id).findLast(m => m.from === 'user');
  assert.equal(owner.annotations[0].quote, undefined);
  assert.equal(owner.annotations[0].block, 1);
});
