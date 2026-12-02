import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('Mac 测试包只更新自己的通道，联合群开关不会动正式版的 HTTPS 转发', { skip: process.platform === 'win32' }, async (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-workbench-package-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'lib'), path.join(temp, 'lib'), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ ...manifest, clawchatChannel: 'workbench-test' }));
  process.env.CLAWCHAT_HOME = temp;
  process.env.CLAWCHAT_BUNDLED_BUILD = 'mac-test';
  process.env.PATH = [path.join(root, 'scripts', 'fake'), temp, process.env.PATH].join(path.delimiter);
  fs.writeFileSync(path.join(temp, 'caffeinate'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const fromPackage = (name) => import(pathToFileURL(path.join(temp, 'lib', name)));
  const { appInfo, checkUpdate, pullUpdate } = await fromPackage('updater.js');
  assert.equal((await appInfo()).workbenchTest, true);
  assert.equal((await checkUpdate()).manualOnly, true);
  assert.equal((await pullUpdate()).ok, false);

  const formal = path.join(temp, 'fake-tailscale-serve.json');
  const formalRoutes = JSON.stringify({ '/': 'http://127.0.0.1:7317', '/keep': { Text: 'keep' } });
  const beta = path.join(temp, 'fake-tailscale-serve-8443.json');
  fs.writeFileSync(formal, formalRoutes);
  const transport = await fromPackage('joint-transport.js');
  await transport.initJointTransport(17317, false);
  assert.equal(fs.existsSync(beta), false);
  const host = 'fake-mac.tail-fake.ts.net';
  const info = await transport.setHosting(true, 17317);
  assert.equal(info.url, `https://${host}:8443`);
  assert.deepEqual(JSON.parse(fs.readFileSync(beta, 'utf8')), { '/': 'http://127.0.0.1:17317' });
  assert.equal(fs.readFileSync(formal, 'utf8'), formalRoutes);
  const peer = (authority) => ({ headers: { host: authority, 'tailscale-user-login': 'guest@example.com' } });
  assert.equal(transport.requestAccess(peer(`${host}:8443`), 17317), 'peer');
  assert.equal(transport.requestAccess(peer(`${host}:443`), 17317), null);

  const { parseJointInvitation } = await fromPackage('joint-worker.js');
  const invite = (url) => 'clawchat-join:' + Buffer.from(JSON.stringify({
    v: 1, host: url, room: 'test', secret: 'x'.repeat(43), exp: Date.now() + 60000,
  })).toString('base64url');
  assert.equal(parseJointInvitation(invite(info.url)).host, info.url);
  assert.equal(parseJointInvitation(invite(`https://${host}`)).host, `https://${host}`);
  assert.throws(() => parseJointInvitation(invite(`https://${host}:9443`)));
  await transport.setHosting(false, 17317);
  assert.deepEqual(JSON.parse(fs.readFileSync(beta, 'utf8')), {});
  assert.equal(fs.readFileSync(formal, 'utf8'), formalRoutes);
});
