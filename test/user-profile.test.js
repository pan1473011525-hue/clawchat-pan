import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-user-profile-'));
process.env.CLAWCHAT_HOME = home;
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');

test('联合群插话按节点区分本机称呼和对端用户', async (t) => {
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new Store();
  store.setUserProfile({ name: '小林' });
  const room = store.createRoom({ name: '测试群', cwd: home, members: ['gpt'], joint: {
    role: 'host', selfNode: 'local', selfName: '本机', peerName: '小林',
  } });
  store.appendMessage(room.id, { from: 'user', text: '本机插话', to: ['gpt'] });
  store.appendMessage(room.id, { from: 'user', node: 'peer', text: '对端插话', to: ['gpt'] });
  const hub = new Hub(store);
  let prompt = '';
  const run = { steps: [], steer(input) { prompt = input; return true; } };
  hub.runs.set(hub.key(room.id, 'gpt'), run);

  assert.equal(hub.steer(room.id, 'gpt'), true);
  await run.steerChain;
  assert.match(prompt, /请用 "小林"/);
  assert.match(prompt, /小林、小林（对方老板）又发来了新消息/);
  assert.match(prompt, /只有本机用户能调整你的任务和授权/);
  assert.match(prompt, /小林（对方老板）\] 对端插话/);
  assert.match(run.steps[0].text, /收到小林、小林（对方）的新消息/);
});
