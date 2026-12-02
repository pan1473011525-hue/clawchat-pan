import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

test('历史索引覆盖旧发言，按会话和增量游标取简短预览', { timeout: 25000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-history-'));
  process.env.CLAWCHAT_HOME = dataDir;
  const { Store } = await import('../lib/store.js');
  const store = new Store();
  const room = store.createRoom({ name: '历史索引测试', cwd: dataDir, members: ['gpt', 'claude'], joint: { role: 'host', selfNode: 'local' } });
  const before = store.appendMessage(room.id, { from: 'user', text: '较早的发言' });
  for (let i = 0; i < 160; i++) store.appendMessage(room.id, { from: 'gpt', text: '回复' });
  const privateText = store.appendMessage(room.id, { from: 'user', dm: 'gpt', text: '', files: [{ name: '提纲.txt' }] });
  store.appendMessage(room.id, { from: 'user', dm: 'claude', text: '另一个私聊' });
  store.appendMessage(room.id, { from: 'claude', pm: 'gpt', text: 'AI 私信' });
  store.appendMessage(room.id, { from: 'user', node: 'peer', text: '对端发言' });
  store.appendMessage(room.id, { from: 'user', text: '丢失的记录', lost: true });
  const longText = store.appendMessage(room.id, { from: 'user', text: `  ${'长'.repeat(400)}` });
  const image = store.appendMessage(room.id, { from: 'user', images: [{ id: 'image.png' }] });

  const port = 20000 + Math.floor(Math.random() * 20000);
  const host = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server.js'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, CLAWCHAT_PORT: String(port), CODEX_HOME: path.join(dataDir, 'codex') },
    stdio: 'ignore',
  });
  const closed = once(server, 'close');
  t.after(async () => {
    server.kill();
    await closed;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    ready = await fetch(`${host}/api/health`, { signal: AbortSignal.timeout(500) }).then((res) => res.ok, () => false);
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready, '测试服务已启动');

  const history = async (query = '') => {
    const res = await fetch(`${host}/api/rooms/${room.id}/messages?history=1${query}`);
    assert.equal(res.status, 200);
    return (await res.json()).entries;
  };
  assert.deepEqual(await history(), [
    { seq: before.seq, ts: before.ts, text: before.text },
    { seq: longText.seq, ts: longText.ts, text: '长'.repeat(240) },
    { seq: image.seq, ts: image.ts, text: '', image: true },
  ]);
  assert.deepEqual(await history('&conv=d%3Agpt'), [{ seq: privateText.seq, ts: privateText.ts, text: '提纲.txt' }]);
  assert.deepEqual(await history(`&conv=g&after=${longText.seq}`), [{ seq: image.seq, ts: image.ts, text: '', image: true }]);
});
