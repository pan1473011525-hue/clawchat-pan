import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-selection-')));
process.env.CLAWCHAT_HOME = home;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');
const { ManagerBot } = await import('../lib/manager-bot.js');
const { makeWork } = await import('../lib/room-work.js');
const { mediaFileIdentity } = await import('../lib/manager-media.js');

test('微信取本版图片逐项核对需求数量、选中题材及实际收到的原文件', async t => {
  const items = [...'甲乙丙丁戊己', '三个和尚'];
  const store = new Store();
  const cwd = path.join(home, 'projects', 'gallery');
  fs.mkdirSync(cwd, { recursive: true });
  const room = store.createRoom({ name: '甲乙图册组', members: ['gpt', 'gemini'], cwd });
  const hub = new Hub(store, { run: () => assert.fail('取件不运行成员') });
  const manager = new ManagerBot({
    store,
    hub,
    load: () => null,
    save() {},
    run: () => assert.fail('取件不需要规划'),
  });
  t.after(() => {
    manager.close();
    hub.shutdown();
  });
  manager.configure({
    enabled: true,
    agent: 'gpt',
    grants: [{ roomId: room.id, read: true, assign: true, stop: false }],
  });
  manager.rememberRoom('owner', room.id);
  const work = makeWork(store, hub, room, {
    group: true,
    source: '展品图册',
    sourceId: 'seed',
    update: { items },
  });
  const sources = [];
  const originals = new Map();
  for (const [i, item] of items.entries()) {
    // 一像素的合法 GIF，每件使用不同的调色板。
    const bytes = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
    bytes[13] = i + 1;
    const name = item + '.gif',
      file = path.join(cwd, name);
    fs.writeFileSync(file, bytes);
    originals.set(name, bytes);
    sources.push({ roomId: room.id, item, name, file, stamp: await mediaFileIdentity(file) });
  }
  const state = store.getState(room.id);
  state.taskPlan.steps.push({
    id: 'images',
    workId: work.id,
    workVersion: work.version,
    role: 'make',
    status: 'delivered',
    manifest: { sources, missing: [] },
  });
  const submit = async text => {
    const received = [];
    const id = manager.submit(text, {
      binding: 'owner',
      reply: async (_text, canSend, attachment) => {
        if (!canSend()) return false;
        if (attachment) {
          assert.deepEqual(attachment.bytes, originals.get(attachment.name));
          received.push(attachment.name);
        }
        return true;
      },
    });
    const result = () => manager.state.requests.find(r => r.id === id);
    for (let i = 0; i < 500 && !['done', 'failed'].includes(result()?.state); i++) await delay(5);
    assert.ok(['done', 'failed'].includes(result()?.state), text);
    return { result: result(), received };
  };
  for (const text of [
    '把这六项发给我',
    '把这6项发给我',
    '把这6张图片发给我',
    '把这 6 张图片发给我',
    '把这 6 项发给我',
    '把这七项中的六项发给我',
    '把这7张图片里其中6张发给我',
  ]) {
    const { result, received } = await submit(text);
    assert.equal(result.state, 'failed', text);
    assert.match(result.reply, /本版共 7 项，本次要求 6 项，当前匹配 7 项/, text);
    assert.deepEqual(received, [], text);
  }
  for (const [text, chosen] of [
    ['把甲和乙这2项发给我', items.slice(0, 2)],
    ['把这7项里的甲和乙这2项发给我', items.slice(0, 2)],
    ['把三个和尚这1项发给我', ['三个和尚']],
    ['把这7项发给我', items],
    ['把这轮的全部发给我', items],
    ['甲乙图册组，把这7项发给我', items],
  ]) {
    const { result, received } = await submit(text);
    assert.equal(result.state, 'done', result.reply);
    assert.deepEqual(
      received,
      chosen.map(item => item + '.gif'),
      text
    );
  }
  const mismatch = await submit('甲乙图册组，把这2项发给我');
  assert.match(mismatch.result.reply, /当前匹配 7 项/);
  assert.deepEqual(mismatch.received, []);
  // 六张原图的正向用例，同时证明没有去查无交付的群历史。
  state.roomWorks[0].items = items.slice(0, 6);
  state.taskPlan.steps[0].manifest.sources = sources.slice(0, 6);
  const six = await submit('把这6张图片发给我');
  assert.equal(six.result.state, 'done', six.result.reply);
  assert.deepEqual(
    six.received,
    items.slice(0, 6).map(item => item + '.gif')
  );
});
