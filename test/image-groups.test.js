import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { imageGroupRecords, imageGroupRun } from '../lib/image-groups.js';

test('图位按开始顺序，迟到的成品仍回原位，新版和追加图各自编号', () => {
  const group = imageGroupRun([]);
  group.reserve('first');
  group.reserve('second');
  const second = { seq: 5, imageGroup: group.result('second', 5) };
  const first = { seq: 6, imageGroup: group.result('first', 6) };
  assert.deepEqual([first.imageGroup.slot, second.imageGroup.slot], [1, 2]);
  assert.equal(first.imageGroup.anchorSeq, second.seq);
  assert.equal(first.imageGroup.updateSeq, second.seq);
  const history = [second, first];
  const v2 = { seq: 7, imageGroup: imageGroupRun(history, second, 'revise').result('edit-1', 7) };
  history.push(v2);
  const v3 = { seq: 8, imageGroup: imageGroupRun(history, second, 'revise').result('edit-from-v1', 8) };
  history.push(v3);
  assert.deepEqual([v2, v3].map((m) => [m.imageGroup.slot, m.imageGroup.version, m.imageGroup.parentSeq]), [[2, 2, 5], [2, 3, 5]]);
  const extra = imageGroupRun(history, second, 'extend').result('append', 9);
  assert.deepEqual([extra.id, extra.anchorSeq, extra.updateSeq, extra.slot, extra.version], [group.id, 5, 9, 3, 1]);
  assert.deepEqual(imageGroupRecords([{}, ...history], [v3]), history);
  assert.deepEqual(imageGroupRecords(history, [{ replyTo: { imageGroupId: group.id } }]), history);
});

test('排队修图绑定各自的原图，失败后保留未读进度并结束派发', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-image-group-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  process.env.CLAWCHAT_HOME = path.join(root, 'data');
  const { Store } = await import('../lib/store.js');
  const { Hub } = await import('../lib/hub.js');
  const store = new Store();
  const room = store.createRoom({ name: '图片队列', cwd: root, members: ['gpt'], defaultTarget: 'gpt', collab: false });
  const group = imageGroupRun([]);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lKgAAAAASUVORK5CYII=';
  const uploads = store.uploadsDir(room.id);
  fs.mkdirSync(uploads, { recursive: true });
  const makeSource = (itemId) => {
    const id = `${itemId}.png`;
    fs.writeFileSync(path.join(uploads, id), Buffer.from(png, 'base64'));
    const location = group.result(itemId, store.getMessages(room.id).length);
    return store.appendMessage(room.id, { from: 'gpt', text: '', generatedImage: true, images: [{ id, type: 'image/png' }], imageGroup: location });
  };
  const a = makeSource('a');
  const b = makeSource('b');
  const calls = [];
  const hub = new Hub(store, { run(_agent, options) {
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    calls.push({ options, finish });
    return { done, kill() {}, steer: () => assert.fail('修图请求应由本体单独处理') };
  } });
  const revise = (target) => hub.postUserMessage(room.id, '修改这张图片', [], null,
    { seq: target.seq, from: 'gpt', text: '[图片]' }, null, null, [], '', 'revise');
  revise(a);
  revise(b);
  revise(a);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.images[0].path, path.join(uploads, a.images[0].id));
  calls[0].options.onCodexImage({ itemId: 'edit-a', starting: true });
  assert.equal(calls[0].options.onCodexImage({ itemId: 'edit-a', result: png }), true);
  assert.equal(store.getMessages(room.id).at(-1).imageGroup.parentSeq, a.seq);
  calls[0].finish({ ok: true, text: '完成', steps: [], session: 's-album' });
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.images[0].path, path.join(uploads, b.images[0].id));
  calls[1].finish({ ok: false, error: '模拟失败', steps: [] });
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert.equal(hub.status().length, 0);
  assert.equal(store.getState(room.id).cursors.gpt, a.seq + 2);
});
