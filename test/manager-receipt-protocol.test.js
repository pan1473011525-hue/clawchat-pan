import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-receipt-test-')));
process.env.CLAWCHAT_HOME = path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { Store } = await import('../lib/store.js'),
  { Hub } = await import('../lib/hub.js'),
  { ManagerBot } = await import('../lib/manager-bot.js');
const { saveAttachment, attachmentPath, attachmentTextPath } = await import('../lib/attachments.js');
const { splitMemberReceipt, receiptPrompt, receiptEvidence, contentHash, receiptSources } =
  await import('../lib/manager-receipt.js');
const code = String.fromCharCode(96).repeat(3);
const wire = (r, body = '') => [body, code + 'clawchat-receipt', JSON.stringify(r), code].join('\n');
const form = (status, evidence = [], attempt = 'work', version = null) => ({
  v: 1,
  attempt,
  version,
  status,
  evidence,
});
function fixture(t, opts = {}) {
  const store = new Store(),
    room = store.createRoom({ name: '虚构展陈', cwd: root, members: ['gpt', 'gemini'] });
  const hub = new Hub(store, {
    run: () => {
      throw Error('不应派新单');
    },
  });
  const manager = new ManagerBot({
    store,
    hub,
    save() {},
    load: () => null,
    run: () => {
      throw Error('测试使用独立的语义回执');
    },
  });
  const configure = (read, assign = true) =>
    manager.configure({
      enabled: true,
      agent: 'gpt',
      grants: [{ roomId: room.id, read, assign, stop: true }],
    });
  configure(true);
  const task = {
    id: 'work',
    agent: 'gpt',
    roomId: room.id,
    role: 'make',
    kind: 'assignment',
    text: '撰写标签',
    state: 'running',
    startedAt: Date.now(),
    ...opts,
  };
  const r = { id: 'face000001', state: 'working', binding: 'one', tasks: [task], text: '这份标签' };
  manager.state.requests.push(r);
  const post = (receipt, text, options = {}) =>
    store.appendMessage(room.id, {
      from: task.agent,
      managerResultId: task.attemptId || task.id,
      text,
      ...(receipt && { memberReceipt: receipt }),
      ...options,
    });
  const end = (o = {}) =>
    manager.completeMember(r.id, task, { state: 'done', text: '不能当成交付的回调自述', ...o });
  const result = () => manager.state.requests.find(x => x.id === r.id).tasks.find(x => x.id === task.id);
  t.after(() => {
    manager.close();
    hub.shutdown();
  });
  return { room, manager, store, hub, task, r, post, end, result, configure };
}

test('只按老板本轮指定的原文核对当前成员的公开答复，短句无需语义推测，错字和多字都失败', async t => {
  for (const receiptOutput of [undefined, 'text']) for (const structured of [true, false]) {
    for (const reply of ['小溪26', '小溪25', '小溪26。']) {
      const f = fixture(t, {
        roomName: '虚构展陈', agentName: 'ChatGPT', baseText: '立即在群里回复指定内容。',
        text: '立即在群里回复指定内容。\n\n上次要求回复“小溪25”。', receiptOutput,
      });
      f.r.text = '请立即在虚构展陈派单给 ChatGPT，让它在群里只回复“小溪26”，不要读写文件、执行命令或调用工具。';
      let calls = 0;
      f.manager.ask = async () => { calls++; return '{}'; };
      f.post(structured ? form('delivered', [{ type: 'body' }]) : null, reply);
      await f.end();
      assert.equal(calls, 0);
      assert.equal(f.result().state, reply === '小溪26' ? 'done' : 'failed', reply);
    }
  }
});

test('单独要求原文时，带图回复或分句限制下的错字不算交付', async t => {
  for (const [reply, extra] of [['小溪25', {}], ['小溪26', {inlineImages:[{id:'extra.png'}]}]]) {
    const f = fixture(t,{ roomName:'虚构展陈', agentName:'ChatGPT', text:'在群中报告当前版本号' });
    f.r.text = '请立即在虚构展陈派单给 ChatGPT，让它在群里只回复“小溪26”，不读写文件，不要执行命令。';
    f.post(null, reply, extra);
    await f.end();
    assert.equal(f.result().state, 'failed');
  }
});

test('历史里的写稿分工不会把当前问答当成草稿，已修订的要求和明确交稿格式照常核对', async () => {
  const {expectsDraft} = await import('../lib/manager-draft.js');
  const baseText = '在群中报告当前版本号';
  const task = {kind:'assignment',role:'make',baseText,text:baseText+'\n\n上次要求撰写导览词正文。'};
  assert.equal(expectsDraft(task), false);
  assert.equal(expectsDraft({...task,receiptOutput:'text'}), true);
  assert.equal(expectsDraft({...task,attemptId:'revision'}), true);
});

test('先做事再报口令仍需核实交付，核对员区分当前分工与历史要求', async t => {
  const duty = '先交付审阅意见再回复“完成”。';
  const f = fixture(t, {
    roomName: '虚构展陈', agentName: 'ChatGPT', baseText: duty, text: duty + '\n\n上次要求交付三张图。',
  });
  f.r.text = '请立即在虚构展陈派单给 ChatGPT，让它写出审阅意见后只回复“完成”。';
  let input;
  f.manager.ask = async (_prompt, data) => {
    input = data;
    return JSON.stringify({ status: 'needs_input', quote: '完成' });
  };
  f.post(form('delivered', [{type:'body'}]), '完成');
  await f.end();
  assert.equal(input.task, duty);
  assert.equal(input.context, '上次要求交付三张图。');
  assert.equal(f.result().state, 'failed');
});

test('专用末尾块才算协议，坏块不得退回正文推断，普通聊天保留代码示例', t => {
  const r = form('delivered', [{ type: 'body' }]),
    encoded = wire(r, '已公开的正文。');
  assert.deepEqual(splitMemberReceipt(encoded), { text: '已公开的正文。', receipt: r });
  for (const value of [
    encoded + '\n别的解释',
    encoded + '\n' + encoded,
    encoded.slice(0, -3),
    wire({ ...r, v: 2 }),
    wire({ ...r, version: '1' }),
    wire({ ...r, evidence: [{ type: ['body'] }] }),
    wire({ ...r, evidence: [{ type: 'file', name: '../上版.pdf' }] }),
    wire({ ...r, send: true }),
  ])
    assert.deepEqual(splitMemberReceipt(value).receipt, { invalid: true });
  assert.equal(splitMemberReceipt('~~~~markdown\n' + encoded + '\n~~~~').receipt, null);
  assert.equal(splitMemberReceipt('<私聊老板>' + encoded + '</私聊老板>').receipt, null);
  const f = fixture(t);
  f.store.appendMessage(f.room.id, { from: 'user', to: ['gpt'], managerTaskId: 'work', managerKind: 'make' });
  const managed = f.hub.planReply(f.room.id, 'gpt', encoded, false, {}, null, {}, {}, { managed: 'work' });
  assert.deepEqual(managed.messages[0].memberReceipt, r);
  assert.equal(managed.messages[0].text, '已公开的正文。');
  assert.equal(f.hub.planReply(f.room.id, 'gpt', encoded, false, {}).messages[0].memberReceipt, undefined);
  assert.equal(receiptPrompt({ managerTaskId: 'work', managerKind: 'question' }), '');
});

test('改版沿用同名文件时，先验旧版指纹，再验本次确实修改了内容', async t => {
  const { previousReceiptFiles, declaredNewFiles } = await import('../lib/manager-receipt.js');
  const f = fixture(t, { attemptId: 'work@v2', workVersion: 2 }),
    dir = fs.mkdtempSync(path.join(root, 'rewrite-'));
  const file = path.join(dir, '展签.txt'),
    line = '交付文件：' + file;
  fs.writeFileSync(file, '第一版内容');
  f.post(form('delivered', [{ type: 'file', name: '展签.txt' }], 'work', 1), line, {
    managerResultId: 'work',
  });
  const earlier = previousReceiptFiles(f.manager, f.task);
  assert.equal(earlier.length, 1);
  await new Promise(r => setTimeout(r, 15));
  const start = Date.now();
  fs.utimesSync(file, new Date(), new Date());
  assert.deepEqual(declaredNewFiles(f.room, line, start, earlier), []);
  fs.writeFileSync(file, '本次真正改过的公开文字');
  assert.deepEqual(
    declaredNewFiles(f.room, line, start, earlier).map(f => f.file),
    [file]
  );
  assert.deepEqual(declaredNewFiles(f.room, line, start, []), []);
  const swap = path.join(dir, '临时保存.txt');
  fs.writeFileSync(swap, '第一版内容');
  fs.renameSync(swap, file);
  assert.deepEqual(declaredNewFiles(f.room, line, start, earlier), []);
  fs.writeFileSync(swap, '原子保存确有新正文');
  fs.renameSync(swap, file);
  assert.equal(declaredNewFiles(f.room, line, start, earlier)[0]?.file, file);
});
test('任务、作者、版本和逐字引用分别核对；无依据的成功与越界状态都不成立', t => {
  const f = fixture(t),
    r = form('delivered', [{ type: 'body', quote: '风穿过竹林。' }]);
  const msg = f.post(r, '风穿过竹林。');
  const check = (patch = {}, change = {}) =>
    receiptEvidence(f.manager, { ...f.task, ...change }, { ...msg, ...patch }).status;
  assert.equal(check(), 'delivered');
  for (const patch of [
    { dm: 'gpt' },
    { from: 'gemini' },
    { managerResultId: 'other' },
    { memberReceipt: { ...r, version: 3 } },
    { memberReceipt: { ...r, attempt: 'old' } },
    { memberReceipt: { ...r, evidence: [] } },
    { text: '别的内容' },
    { memberReceipt: { ...r, status: 'pass' } },
  ])
    assert.equal(check(patch), 'invalid');
});

test('图片任务改版为只交导览词，旧成员的英文延期不能算作新版正文', async t => {
  const { makeWork, ownerUpdate } = await import('../lib/room-work.js');
  const { syncWorkVersions } = await import('../lib/manager-work-revisions.js');
  const f = fixture(t, {
    text: '制作展厅海报',
    baseText: '制作展厅海报',
    dependsOn: [],
    imageItems: ['展厅'],
  });
  f.hub.managerTaskReady = () => false;
  const w = makeWork(f.store, f.hub, f.room, {
    group: true,
    sourceId: 'start',
    source: f.task.text,
    open: true,
    tasks: [f.task],
  });
  const change = '改成只写文案，请写一段展厅导览词，不要生成图片。';
  makeWork(f.store, f.hub, f.room, {
    prior: w,
    group: true,
    source: change,
    sourceId: 'group:1',
    sourceSeq: 1,
    update: ownerUpdate(change, w),
  });
  assert.equal(syncWorkVersions(f.manager, f.r), true);
  const revised = f.result();
  assert.equal(revised.receiptOutput, 'text');
  assert.deepEqual(revised.imageItems, []);
  revised.state = 'running';
  const note = 'I will send the full draft next week.';
  f.store.appendMessage(f.room.id, { from: 'gpt', managerResultId: revised.attemptId, text: note });
  f.manager.ask = async (_p, data) => {
    assert.equal(data.task, revised.text);
    return JSON.stringify({ status: 'needs_input', quote: note });
  };
  await f.manager.completeMember(f.r.id, revised, { state: 'done', text: note });
  assert.equal(f.result().executed, false);
});

test('同一事项多人分工只改日期，写手的正文验收不会被画手的交付格式覆盖', async t => {
  const { makeWork, ownerUpdate } = await import('../lib/room-work.js');
  const { syncWorkVersions } = await import('../lib/manager-work-revisions.js');
  const f = fixture(t, { text: '撰写导览词', baseText: '撰写导览词', receiptOutput: 'text', dependsOn: [] });
  f.hub.managerTaskReady = () => false;
  const art = {
    ...f.task,
    id: 'art',
    agent: 'gemini',
    text: '制作海报',
    baseText: '制作海报',
    receiptOutput: 'image',
    imageItems: ['展厅'],
  };
  f.r.tasks.push(art);
  const w = makeWork(f.store, f.hub, f.room, {
    group: true,
    sourceId: 'start',
    source: '一人撰写导览词，一人制作展厅海报',
    open: true,
    tasks: [f.task, art],
  });
  w.outputKind = 'image';
  const change = '只把交稿时间改成周五。';
  makeWork(f.store, f.hub, f.room, {
    prior: w,
    group: true,
    source: change,
    sourceId: 'group:1',
    sourceSeq: 1,
    update: ownerUpdate(change, w),
  });
  assert.equal(syncWorkVersions(f.manager, f.r), true);
  assert.deepEqual(
    f.manager.state.requests[0].tasks.map(t => t.receiptOutput),
    ['text', 'image']
  );
  const revised = f.result();
  revised.state = 'running';
  const text = 'I will write it next week.';
  f.store.appendMessage(f.room.id, { from: 'gpt', managerResultId: revised.attemptId, text });
  f.manager.ask = async (_p, d) => {
    assert.equal(d.kind, 'draft');
    return JSON.stringify({ status: 'needs_input', quote: text });
  };
  await f.manager.completeMember(f.r.id, revised, { state: 'done', text });
  assert.equal(f.result().executed, false);
});
test('审校须能定位同版本的公开前置任务，自己的声明或外群序号无效', t => {
  const f = fixture(t, { role: 'review', agent: 'gemini', dependsOn: ['make'] });
  f.r.tasks.unshift({ ...f.task, id: 'make', agent: 'gpt', role: 'make', state: 'done' });
  const source = f.store.appendMessage(f.room.id, {
    from: 'gpt',
    managerResultId: 'make',
    text: '实际展签正文。',
  });
  const ref = { type: 'message', seq: source.seq, quote: '实际展签正文。' };
  const msg = f.post(form('pass', [ref]), '我已核对展签，可以交付。');
  const check = r => receiptEvidence(f.manager, f.task, { ...msg, memberReceipt: r }).status;
  assert.equal(check(form('pass', [ref])), 'pass');
  assert.equal(check(form('changes', [ref])), 'changes');
  assert.equal(check(form('pass', [{ type: 'body' }])), 'insufficient');
  assert.equal(check(form('pass', [{ ...ref, quote: '另一版' }])), 'insufficient');
  f.r.tasks[0].workVersion = 4;
  assert.equal(check(form('pass', [ref])), 'insufficient');
});
test('审图要有该版全部实际输入，换原件或没传给成员都不能过', t => {
  const f = fixture(t, { role: 'review', agent: 'gemini' }),
    dir = f.store.uploadsDir(f.room.id);
  fs.mkdirSync(dir, { recursive: true });
  const ids = ['0123456789abcdef.png', 'abcdef0123456789.png'];
  const images = ids.map((id, i) => {
    const data = Buffer.from('合成样本' + i);
    fs.writeFileSync(path.join(dir, id), data);
    return { id, item: '样本' + i, sha256: contentHash(data) };
  });
  f.task.reviewInput = { allowed: true, required: true, evidence: images, expected: images.map(v => v.item) };
  const msg = f.post(
    form(
      'pass',
      ids.map(id => ({ type: 'image', id }))
    ),
    '这两个样本的构图都符合要求。'
  );
  const check = (msg, seen) => receiptEvidence(f.manager, f.task, msg, { reviewImageIds: seen }).status;
  assert.equal(check(msg, ids), 'pass');
  assert.equal(check(msg, ids.slice(0, 1)), 'insufficient');
  assert.equal(
    check({ ...msg, memberReceipt: form('pass', [{ type: 'image', id: ids[0] }]) }, ids),
    'insufficient'
  );
  fs.writeFileSync(path.join(dir, ids[0]), '新内容');
  assert.equal(check(msg, ids), 'insufficient');
});
test('附件核对真实字节与本次公开引用，附带的样图不能进入回传清单', async t => {
  const f = fixture(t, { draftRequired: true }),
    dir = f.store.uploadsDir(f.room.id);
  const a = await saveAttachment(
    dir,
    '成品.txt',
    'text/plain',
    Buffer.from('Turn the card over and listen to the bamboo leaves.')
  );
  const b = await saveAttachment(dir, '样件.txt', 'text/plain', Buffer.from('筹备笔记'));
  const msg = f.post(form('delivered', [{ type: 'attachment', id: a.id }]), '见附件。', { files: [a, b] });
  const check = () => receiptEvidence(f.manager, f.task, msg);
  const original = check();
  assert.equal(original.status, 'delivered');
  assert.match(original.text, /bamboo/);
  const sources = [a, b].map(f => ({ file: attachmentPath(dir, f), name: f.name }));
  assert.deepEqual(receiptSources(sources, original.proof, { receipt: true }), sources.slice(0, 1));
  msg.memberReceipt.evidence[0].sha256 = original.proof[0].sha256;
  fs.writeFileSync(attachmentPath(dir, a), '替换过的内容');
  assert.equal(check().status, 'invalid');
  msg.files = [b];
  assert.equal(check().status, 'invalid');
});
test('实际文稿原件与抽取文字各自核对哈希', async t => {
  const f = fixture(t, { draftRequired: true }),
    dir = f.store.uploadsDir(f.room.id);
  const bytes = Buffer.from(
    'UEsDBBQAAAAAAACbhF2KAbUUXwAAAF8AAAALAAAAY29udGVudC54bWw8b2ZmaWNlOnRleHQ+PHRleHQ6cD7msr/nnYDnn7PpmLbotbDov5vnq7nmnpfvvIzlsL3lpLTmmK/kuIDluqflsI/moaXjgII8L3RleHQ6cD48L29mZmljZTp0ZXh0PlBLAQIUAxQAAAAAAACbhF2KAbUUXwAAAF8AAAALAAAAAAAAAAAAAACAAQAAAABjb250ZW50LnhtbFBLBQYAAAAAAQABADkAAACIAAAAAAA=',
    'base64'
  );
  const a = await saveAttachment(dir, '展签.odt', 'application/vnd.oasis.opendocument.text', bytes);
  const msg = f.post(
    form('delivered', [{ type: 'attachment', id: a.id, sha256: contentHash(bytes) }]),
    '附件是展签。',
    { files: [a] }
  );
  const check = () => receiptEvidence(f.manager, f.task, msg);
  if (!a.extracted) {
    assert.equal(check().text, '');
    return;
  }
  assert.match(check().text, /一座小桥/);
  fs.writeFileSync(attachmentTextPath(dir, a), '另一个项目的文字');
  assert.equal(check().status, 'invalid');
});
test('只读核对期间停单或撤权，迟到的结果不能写回', async t => {
  for (const cause of ['stop', 'read', 'assign'])
    await t.test(cause, async t => {
      const f = fixture(t, { draftRequired: true }),
        gate = Promise.withResolvers();
      f.manager.ask = () => gate.promise;
      f.post(form('delivered', [{ type: 'body' }]), '欢迎沿石阶走入竹林。');
      const done = f.end({ receiptReported: true });
      if (cause === 'stop') f.manager.stop('one', f.r.id);
      else f.configure(cause !== 'read', cause !== 'assign');
      gate.resolve(JSON.stringify({ status: 'delivered', quote: '欢迎沿石阶走入竹林。' }));
      await done;
      assert.equal(f.result().executed, false);
      assert.equal(f.result().state, cause === 'stop' ? 'stopped' : 'revoked');
    });
});
test('中断恢复只复核落盘的本次回执，同一结果不会重派或外发', async t => {
  const f = fixture(t, { state: 'interrupted', draftRequired: true });
  f.r.state = 'interrupted';
  const text = 'A brass bell rings above the quiet courtyard.';
  f.post(form('delivered', [{ type: 'body' }]), text);
  const st = f.store.getState(f.room.id);
  st.managerOutcome = { id: 'work', state: 'done', receiptReported: true };
  let calls = 0;
  f.manager.ask = async () => {
    calls++;
    return JSON.stringify({ status: 'delivered', quote: text });
  };
  await Promise.all([f.manager.restoreTaskResults(), f.manager.restoreTaskResults()]);
  assert.equal(calls, 1);
  assert.equal(f.result().executed, true);
  assert.equal(f.result().result, text);
  assert.equal(f.store.getMessages(f.room.id).filter(m => m.managerTaskId).length, 0);
});
test('正文与 pass 不一致时不能放行，即使用户只要求审完再发', async t => {
  const f = fixture(t, { role: 'review', agent: 'gemini', dependsOn: ['make'] });
  const parent = {
    id: 'make',
    roomId: f.room.id,
    agent: 'gpt',
    state: 'done',
    executed: true,
    role: 'make',
    mediaDelivery: { receipt: true },
    waitForReview: true,
    reviewCondition: 'finished',
  };
  f.r.tasks.unshift(parent);
  const msg = f.store.appendMessage(f.room.id, { from: 'gpt', managerResultId: 'make', text: '样件' });
  const words = 'I have not reviewed this version yet.';
  f.post(form('pass', [{ type: 'message', seq: msg.seq, quote: '样件' }]), words);
  f.manager.ask = async () => JSON.stringify({ status: 'insufficient', quote: words });
  let sends = 0;
  f.manager.queueMedia = () => {
    sends++;
  };
  await f.end();
  assert.equal(f.result().verdict, 'insufficient');
  assert.equal(sends, 0);
  assert.equal(f.manager.state.requests[0].tasks[0].state, 'failed');
});

test('英文和自由中文交稿、空承诺、退改逐项进入相应状态；旧普通写作派单不擅自补稿', async t => {
  const { examples } = await import('../scripts/manager-acceptance/receipt-language.mjs');
  for (const [name, kind, words, expected] of examples)
    await t.test(name, async t => {
      const f = fixture(t, {
        role: kind === 'review' ? 'review' : 'make',
        text: kind === 'draft' ? '请写星图展的讲稿正文。' : '复核本版',
      });
      f.post(null, words);
      f.manager.ask = async (_prompt, data) => {
        assert.equal(data.publicReply, words);
        return JSON.stringify({ status: expected, quote: words });
      };
      await f.end({ text: words });
      if (kind === 'review') assert.equal(f.result().verdict, expected);
      else assert.equal(f.result().executed, expected === 'delivered');
      assert.equal(f.result().draftRetry, undefined);
    });
});

test('真实回传入口只送明确引用的附件，核准后换过字节则一份也不送', async t => {
  for (const swap of [false, true])
    await t.test(swap ? '换件拦截' : '只送成品', async t => {
      const f = fixture(t, { mediaDelivery: { receipt: true } }),
        dir = f.store.uploadsDir(f.room.id);
      const bytes = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
      const a = await saveAttachment(dir, '交付.gif', 'image/gif', bytes),
        b = await saveAttachment(dir, '样图.gif', 'image/gif', Buffer.concat([bytes, Buffer.from('b')]));
      f.post(form('delivered', [{ type: 'attachment', id: a.id }]), '成品和一个供辨认的样图。', {
        files: [a, b],
      });
      const sent = [];
      f.manager.replyTo.set(f.r.id, async (_text, guard, file) => {
        if (!guard()) return false;
        if (file) sent.push([file.name, contentHash(file.bytes)]);
        return true;
      });
      let operation;
      f.manager.queueMedia = (_id, _rev, send) => {
        operation = send;
      };
      await f.end({ receiptReported: true });
      assert.ok(operation);
      assert.deepEqual(
        f.result().memberReceipt.files.map(x => x.name),
        [a.name]
      );
      if (swap) {
        fs.writeFileSync(attachmentPath(dir, a), Buffer.concat([bytes, Buffer.from('x')]));
        await assert.rejects(operation, /不一致/);
        assert.deepEqual(sent, []);
      } else {
        await operation();
        assert.deepEqual(sent, [[a.name, contentHash(bytes)]]);
      }
    });
});

test('只引用部分原图时，持久清单、即时回传和稍后索取全部均保留同一范围', async t => {
  const { imageBatchQuery } = await import('../lib/manager-media.js');
  for (const mode of ['先制作', '立即回传', '两项齐备'])
    await t.test(mode, async t => {
      const items = ['星盘', '日晷'],
        f = fixture(t, {
          workId: 'w',
          workVersion: 1,
          imageItems: items,
          ...(mode === '立即回传' && { mediaDelivery: { items } }),
        });
      const st = f.store.getState(f.room.id);
      st.roomWorks = [
        {
          id: 'w',
          version: 1,
          items,
          notes: [],
          shared: true,
          scope: 'public',
          allowReturn: true,
          stage: 'active',
        },
      ];
      st.taskPlan = {
        steps: [
          {
            id: f.task.id,
            auto: true,
            workId: 'w',
            workVersion: 1,
            role: 'make',
            status: 'running',
            agent: 'gpt',
          },
        ],
      };
      const base = fs.mkdtempSync(path.join(root, 'current-')),
        imgs = items.map((n, i) => {
          const file = path.join(base, n + '.gif');
          fs.writeFileSync(
            file,
            Buffer.concat([
              Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
              Buffer.from([i]),
            ])
          );
          return file;
        });
      const refs = imgs
        .slice(0, mode === '两项齐备' ? 2 : 1)
        .map(file => ({ type: 'file', name: path.basename(file) }));
      f.post(
        form('delivered', refs, 'work', 1),
        imgs.map((p, i) => '交付文件：' + items[i] + '｜' + p).join('\n')
      );
      let sends = 0;
      f.manager.queueMedia = () => {
        sends++;
      };
      await f.end();
      const manifest = f.store.getState(f.room.id).taskPlan.steps[0].manifest;
      assert.deepEqual(
        manifest.sources.map(s => s.item),
        items.slice(0, refs.length)
      );
      const request = { id: 'face000002', binding: 'one', text: '把这轮的全部发给我', tasks: [] };
      f.manager.state.requests.push(request);
      f.manager.sendImages = async (_id, sources) => {
        sends += sources.length;
      };
      const read = () =>
        f.manager.returnImages(
          request,
          { room: f.room, query: imageBatchQuery('这轮所有图片发给我') },
          f.manager.revision
        );
      if (refs.length === 1) {
        assert.deepEqual(manifest.missing, ['日晷']);
        assert.equal(f.result().executed, false);
        await assert.rejects(read, /日晷/);
        assert.equal(sends, 0);
      } else {
        assert.deepEqual(manifest.missing, []);
        await read();
        assert.equal(sends, 2);
      }
    });
});
