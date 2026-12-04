import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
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
  const guest = store.createRoom({ name: '旧来宾', cwd: dataDir, members: ['gpt'], jointDiscussion: true, joint: {
    role: 'guest', selfNode: '000000000002', selfName: '本机', peerName: '主持人', hostUrl: 'https://old.invalid',
    members: [{ key: '000000000001_claude', agentId: 'claude', name: '校对', owner: '主持人', node: '000000000001' }],
  } });
  store.appendMessage(guest.id, { from: '000000000001_claude', text: '来宾已有的公开记录' });
  store.appendMessage(guest.id, { from: 'user', dm: 'gpt', text: '本机的历史私聊' });
  const saved = store.getState(guest.id);
  saved.sessions.gpt = 'retained-history';
  saved.handoffs = [{ id: 'unfinished', from: 'claude', to: 'gpt' }];
  saved.interrupted = { gpt: { then: ['gpt'] } };
  store.saveState(guest.id, saved);
  const stateFile = path.join(store.roomDir(guest.id), 'state.json');
  const originalState = fs.readFileSync(stateFile, 'utf8');
  const before = store.appendMessage(room.id, { from: 'user', text: '较早的发言' });
  for (let i = 0; i < 160; i++) store.appendMessage(room.id, { from: 'gpt', text: '回复' });
  const privateText = store.appendMessage(room.id, { from: 'user', dm: 'gpt', text: '', files: [{ name: '提纲.txt' }] });
  store.appendMessage(room.id, { from: 'user', dm: 'claude', text: '另一个私聊' });
  store.appendMessage(room.id, { from: 'claude', pm: 'gpt', text: 'AI 私信' });
  const peer = store.appendMessage(room.id, { from: 'user', node: 'peer', text: '对端发言' });
  store.appendMessage(room.id, { from: 'user', text: '丢失的记录', lost: true });
  const longText = store.appendMessage(room.id, { from: 'user', text: `  ${'长'.repeat(400)}` });
  const image = store.appendMessage(room.id, { from: 'user', images: [{ id: 'image.png' }] });
  const remoteDelivery = store.appendMessage(room.id, { from: 'gpt', node: 'peer', files: [{ name: '公开附件.txt' }] });
  const groupSource = { kind: 'group', id: 'group:' + peer.seq, seq: peer.seq };
  store.getState(room.id).roomWorks = [{ id: 'archived-proof', scope: 'public', goal: '原群公开决定', version: 1,
    authority: { entries: [{ action: 'publish', effect: 'ask', source: groupSource, version: 1 }],
      decisions: [{ id: 'archive-ask', type: 'needs_you', action: 'publish', status: 'open', opened: { source: groupSource } }] } }];
  store.saveState(room.id);

  const port = 20000 + Math.floor(Math.random() * 20000);
  const host = `http://127.0.0.1:${port}`;
  const root = fileURLToPath(new URL('../', import.meta.url));
  const fake = path.join(root, 'scripts', 'fake');
  const server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PATH: [fake, process.env.PATH].join(path.delimiter), SHELL: path.join(fake, 'fakeshell'),
      CLAWCHAT_PORT: String(port), CODEX_HOME: path.join(dataDir, 'codex'), DSH_HOME: path.join(dataDir, 'dsh'),
      GEMINI_CLI_HOME: path.join(dataDir, 'gemini'), HOME: dataDir, USERPROFILE: dataDir },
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
  const nodes = await (await fetch(host + '/api/rooms/' + room.id + '/messages?history=1')).json();
  assert.ok(nodes.keyNodes.some(n => n.seq === remoteDelivery.seq && n.event.kind === 'delivery'));
  assert.ok(nodes.keyNodes.some(n => n.seq === peer.seq && n.event.kind === 'owner_decision' && n.event.workId === 'archived-proof'));
  const archiveTodos = await (await fetch(host + '/api/rooms/' + room.id + '/todos')).json();
  assert.deepEqual(archiveTodos.todos[0].allowedActions, []);
  const archiveAction = await fetch(host + '/api/rooms/' + room.id + '/todos/' + archiveTodos.todos[0].id + '/resolve',
    { method: 'POST', headers: { 'X-ClawChat': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedVersion: 1, authorityRevision: 0, decision: 'allow' }) });
  assert.equal(archiveAction.status, 409);
  assert.equal(nodes.through, remoteDelivery.seq);
  assert.deepEqual(await history(`&conv=g&after=${longText.seq}`), [{ seq: image.seq, ts: image.ts, text: '', image: true }]);

  const snapshot = await (await fetch(host + '/api/state')).json();
  for (const id of [room.id, guest.id]) {
    const archive = snapshot.rooms.find((item) => item.id === id);
    assert.ok(archive.archivedAt && archive.archivedJoint);
    assert.equal(archive.joint, undefined);
    assert.equal(archive.jointDiscussion, undefined);
    assert.equal(archive.archivedJoint.hostUrl, undefined);
    for (const [method, sub] of [['PATCH', 'archive'], ['POST', 'messages'], ['POST', 'resume'], ['POST', 'stop'],
      ['PUT', 'task-brief'], ['POST', 'permissions/old'], ['POST', 'fresh'], ['POST', 'site'], ['DELETE', '']]) {
      const res = await fetch(`${host}/api/rooms/${id}${sub ? '/' + sub : ''}`, {
        method, headers: { 'X-ClawChat': '1', 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(res.status, 409, method + ' ' + sub);
    }
  }
  assert.equal(snapshot.rooms.find((r) => r.id === guest.id).archivedJoint.names['000000000001_claude'], '校对·主持人');
  const publicHistory = await (await fetch(`${host}/api/rooms/${guest.id}/messages?conv=g`)).json();
  assert.deepEqual(publicHistory.messages.map((m) => m.text), ['来宾已有的公开记录']);
  const dmHistory = await (await fetch(`${host}/api/rooms/${guest.id}/messages?conv=d%3Agpt`)).json();
  assert.deepEqual(dmHistory.messages.map((m) => m.text), ['本机的历史私聊']);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), originalState);
  for (const url of ['/api/joint/hosting', '/joint/v1/events', '/api/joint/files/inbox']) {
    assert.equal((await fetch(host + url)).status, 404, url);
  }
  const requestStatus = (url, headers) => new Promise((resolve, reject) => {
    http.get(host + url, { headers }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  for (const url of ['/', '/events', '/api/state', '/site/old/example.html', '/joint/v1/events', '/api/joint/hosting']) {
    for (const headers of [{ Host: 'old-tail.test:8443' }, { 'Tailscale-User-Login': 'former-owner' }, { Forwarded: 'for=example' }]) {
      assert.equal(await requestStatus(url, headers), 403, url + ' ' + Object.keys(headers).join());
    }
  }
});
