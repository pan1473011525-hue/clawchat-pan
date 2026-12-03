import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-user-profile-'));
process.env.CLAWCHAT_HOME = home;
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');

test('普通群插话使用本机设置的用户称呼', async (t) => {
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new Store();
  store.setUserProfile({ name: '小林' });
  const room = store.createRoom({ name: '测试群', cwd: home, members: ['gpt'] });
  store.appendMessage(room.id, { from: 'user', text: '本机插话', to: ['gpt'] });
  const hub = new Hub(store);
  let prompt = '';
  const run = { steps: [], steer(input) { prompt = input; return true; } };
  hub.runs.set(hub.key(room.id, 'gpt'), run);

  assert.equal(hub.steer(room.id, 'gpt'), true);
  await run.steerChain;
  assert.match(prompt, /请用 "小林"/);
  assert.match(prompt, /小林又发来了新消息/);
  assert.match(run.steps[0].text, /收到小林的新消息/);
});
