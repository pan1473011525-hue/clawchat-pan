// 两次都用隔离的假 AI、假 Tailscale。第一次从桌面走真实配对，第二次模拟带着旧版配置升级。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const endpoint = 'fake-mac.tail-fake.ts.net';
const owner = 'boss@example.com';
const guest = 'colleague@example.com';
const colleagueNode = 'abaabaabaaba';

test('主持升级后原令牌、未使用的邀请、收取任务和传文件继续工作；桌面预览与普通远程入口各有正确范围', { skip: process.platform === 'win32', timeout: 90000 }, async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-joint-http-'));
  const home = path.join(workspace, 'data');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => {
    await stop();
    fs.rmSync(workspace, { recursive: true, force: true });
  });
  async function start() {
    child = spawn('bash', ['scripts/run-fake.sh', String(port)], {
      cwd: repo, env: { ...process.env, CLAWCHAT_FAKE_HOME: home, CLAWCHAT_JOINT_TEST: '0' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let diagnostic = '';
    child.stderr.on('data', (chunk) => { diagnostic = (diagnostic + chunk).slice(-1800); });
    const until = Date.now() + 30000;
    while (Date.now() < until) {
      if (child.exitCode !== null || child.signalCode) throw new Error('假实例意外退出 ' + diagnostic);
      try {
        const snapshot = await (await fetch(`${base}/api/state`)).json();
        if (snapshot.engines?.claude?.path?.endsWith('/scripts/fake/claude') && snapshot.engines?.codex?.path?.endsWith('/scripts/fake/codex')) return;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('假实例未就绪');
  }
  const local = async (method, pathname, body) => {
    const res = await fetch(base + pathname, {
      method, headers: { 'x-clawchat': '1', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    assert.ok(res.ok, `${method} ${pathname} ${res.status} ${JSON.stringify(data)}`);
    return data;
  };
  const peer = (pathname, { login = guest, token, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path: pathname, method: body === undefined ? 'GET' : 'POST',
      headers: { host: endpoint, 'tailscale-user-login': login, 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const bytes = Buffer.concat(chunks).toString();
        resolve({ status: res.statusCode, data: res.headers['content-type']?.includes('application/json') ? JSON.parse(bytes) : bytes });
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('联合群请求超时')));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  async function pair(invitation) {
    const { host, room, secret } = JSON.parse(Buffer.from(invitation.slice('clawchat-join:'.length), 'base64url'));
    assert.equal(host, `https://${endpoint}`);
    const request = await peer('/joint/v1/pair', { body: { protocol: 1, secret, nodeId: colleagueNode, ownerName: '同事', agents: [{ id: 'gpt', name: 'ChatGPT', engine: 'codex' }] } });
    assert.equal(request.status, 202);
    const { pairId } = request.data;
    await local('POST', `/api/joint/pair/${pairId}/approve`, {});
    const result = await peer(`/joint/v1/pair/${pairId}`, { token: secret });
    assert.equal(result.status, 200);
    assert.equal(result.data.room.id, room);
    return result.data.token;
  }

  await start();
  assert.equal((await local('GET', '/api/joint/hosting')).enabled, false);
  assert.equal((await local('POST', '/api/joint/hosting', { enabled: true })).enabled, true);
  const makeRoom = async (name) => (await local('POST', '/api/joint/rooms', { name, members: ['claude'], ownerName: '主持' })).room.id;
  const pairedRoom = await makeRoom('已配对');
  const waitingRoom = await makeRoom('待加入');
  const invite = async (id) => (await local('POST', `/api/rooms/${id}/joint/invite`, {})).code;
  const originalToken = await pair(await invite(pairedRoom));
  const originalInvite = await invite(waitingRoom);
  await stop();

  const configFile = path.join(home, 'config.json');
  const config = JSON.parse(fs.readFileSync(configFile));
  delete config.jointTransport;
  config.remote = { enabled: true, host: endpoint, login: owner };
  fs.writeFileSync(configFile, JSON.stringify(config));

  await start();
  assert.equal((await local('GET', '/api/joint/hosting')).url, `https://${endpoint}`);
  assert.equal(JSON.parse(fs.readFileSync(configFile)).remote, undefined);
  const roomPath = `/joint/v1/rooms/${pairedRoom}`;
  assert.equal((await peer(`${roomPath}/events`, { token: originalToken })).status, 200);
  assert.equal((await peer(`${roomPath}/jobs`, { token: originalToken })).status, 200);
  assert.ok(await pair(originalInvite));

  // 按原配对传一份实际附件，从同事协议端读回相同的内容。
  const sample = path.join(workspace, 'fixture.txt');
  fs.writeFileSync(sample, '联合群文件');
  const snapshot = await local('POST', '/api/joint/files/snapshot', { path: sample });
  const { transferId } = await local('POST', '/api/joint/files/approve', { ...snapshot, roomId: pairedRoom, toNode: colleagueNode });
  const download = await peer(`${roomPath}/files/${transferId}/content`, { token: originalToken });
  assert.deepEqual(download, { status: 200, data: '联合群文件' });

  // 原网页、设置、桌面 SSE 和网页预览均只对本机开放。
  const html = path.join(workspace, 'fixture.html');
  fs.writeFileSync(html, '<p>desktop preview</p>');
  const { url } = await local('POST', `/api/rooms/${pairedRoom}/site`, { path: html });
  assert.equal(await (await fetch(base + url)).text(), '<p>desktop preview</p>');
  const status = await fetch(base + '/api/events');
  assert.match(status.headers.get('content-type'), /text\/event-stream/);
  await status.body.cancel();
  for (const login of [owner, guest]) {
    for (const pathname of ['/', '/api/state', '/api/events', '/api/joint/hosting', url]) {
      assert.equal((await peer(pathname, { login })).status, 403, pathname);
    }
  }
  assert.equal((await peer(`${roomPath}/events`, { login: owner, token: originalToken })).status, 403);
  for (const pathname of ['/api/android', '/api/android/apk', '/api/remote']) assert.equal((await fetch(base + pathname)).status, 404, pathname);
  assert.equal((await local('POST', '/api/joint/hosting', { enabled: false })).enabled, false);
  assert.equal((await peer(`${roomPath}/events`, { token: originalToken })).status, 403);
  await local('POST', '/api/joint/hosting', { enabled: true });
  assert.equal((await peer(`${roomPath}/events`, { token: originalToken })).status, 200);
});
