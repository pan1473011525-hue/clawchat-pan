import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('退役时只核对一次旧记录，只清理相同账号、设备、通道、目标和根路径', { skip: process.platform === 'win32' }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-retired-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const fake = path.join(home, 'bin');
  fs.mkdirSync(fake);
  const write = (file, data) => fs.writeFileSync(path.join(home, file), JSON.stringify(data));
  const read = (file) => JSON.parse(fs.readFileSync(path.join(home, file), 'utf8'));
  write('calls.json', []);
  fs.writeFileSync(path.join(fake, 'tailscale'), `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const file = (key) => path.join(process.env.CLAWCHAT_HOME, key);
const read = (key) => JSON.parse(fs.readFileSync(file(key), 'utf8'));
const write = (key, data) => fs.writeFileSync(file(key), JSON.stringify(data));
const args = process.argv.slice(2);
write('calls.json', [...read('calls.json'), args]);
if (args[0] === 'status') console.log(JSON.stringify(read('identity.json')));
else if (args[0] === 'serve' && args[1] === 'status') console.log(fs.readFileSync(file('rules.json'), 'utf8'));
else {
  const port = args[2]?.match(/^--https=(443|8443)$/)?.[1];
  if (!port || args.join(' ') !== ['serve', '--yes', '--https=' + port, '--set-path=/', 'off'].join(' ')) process.exit(2);
  const data = read('rules.json');
  delete data.Web['example.ts.net:' + port].Handlers['/'];
  write('rules.json', data);
}`, { mode: 0o700 });
  const source = fileURLToPath(new URL('../', import.meta.url));
  process.env.CLAWCHAT_HOME = home;
  process.env.PATH = [fake, process.env.PATH].join(path.delimiter);
  const config = (record) => write('config.json', { ...(record && { jointTransport: record }), wechat: { retained: true } });
  const id = { BackendState: 'Running', Self: { DNSName: 'example.ts.net.', UserID: 'u' }, User: { u: { LoginName: 'owner@example.test' } } };
  const owner = { enabled: true, host: 'example.ts.net', login: 'owner@example.test', port: 17317, ownsServe: true };
  const rules = () => ({ TCP: { 443: { HTTPS: true }, 8443: { HTTPS: true } }, Web: {
    'example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:7317' } } },
    'example.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:17317' }, '/keep': { Text: 'other' } } },
  } });
  const off = () => read('calls.json').filter((a) => a.at(-1) === 'off');
  async function migration(testBuild) {
    const root = path.join(home, testBuild ? 'test-build' : 'production');
    fs.mkdirSync(root);
    fs.cpSync(path.join(source, 'lib'), path.join(root, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', clawchatChannel: testBuild ? 'workbench-test' : '' }));
    return (await import(pathToFileURL(path.join(root, 'lib', 'retire-hosting.js')))).retireLegacyHosting;
  }
  const beta = await migration(true);
  write('rules.json', rules());
  write('identity.json', id);
  config(null);
  await beta();
  assert.deepEqual(read('calls.json'), []);
  for (const record of [{ jointTransport: { ...owner, ownsServe: false } }, { jointTransport: { ...owner, port: null } },
    { remote: { enabled: true, host: owner.host, login: owner.login } }]) {
    write('config.json', { ...record, wechat: { retained: true } });
    await beta();
    assert.deepEqual(read('config.json'), { wechat: { retained: true } });
    assert.deepEqual(read('calls.json'), []);
  }
  config(owner);
  for (const identity of [{ ...id, BackendState: 'Stopped' }, { ...id, User: { u: { LoginName: 'other' } } },
    { ...id, Self: { ...id.Self, DNSName: 'other.ts.net' } }]) {
    write('identity.json', identity);
    const count = read('calls.json').length;
    await beta();
    assert.equal(read('calls.json').length, count + 1);
    assert.deepEqual(read('config.json').jointTransport, owner);
    assert.equal(off().length, 0);
  }
  write('identity.json', id);
  fs.writeFileSync(path.join(home, 'rules.json'), 'broken');
  await beta();
  assert.deepEqual(read('config.json').jointTransport, owner);
  assert.equal(off().length, 0);
  for (const substituted of [{ Proxy: 'http://127.0.0.1:7317' }, { Text: 'mine' }, { Path: '/unrelated' },
    { Proxy: 'http://127.0.0.1:17317', Text: 'foreign' }]) {
    const existing = rules();
    existing.Web['example.ts.net:8443'].Handlers['/'] = substituted;
    write('rules.json', existing);
    config(owner);
    await beta();
    assert.deepEqual(read('rules.json'), existing);
    assert.equal(off().length, 0);
    assert.equal(read('config.json').jointTransport, undefined);
  }
  write('rules.json', rules());
  config(owner);
  await beta();
  assert.deepEqual(off(), [['serve', '--yes', '--https=8443', '--set-path=/', 'off']]);
  const afterBeta = read('rules.json');
  assert.deepEqual(afterBeta.Web['example.ts.net:443'], rules().Web['example.ts.net:443']);
  assert.deepEqual(afterBeta.Web['example.ts.net:8443'].Handlers, { '/keep': { Text: 'other' } });
  assert.deepEqual(read('config.json'), { wechat: { retained: true } });
  const count = read('calls.json').length;
  await beta();
  assert.equal(read('calls.json').length, count);
  const formal = await migration(false);
  config({ ...owner, port: 7317 });
  await formal();
  assert.deepEqual(off().at(-1), ['serve', '--yes', '--https=443', '--set-path=/', 'off']);
  assert.deepEqual(read('rules.json').Web['example.ts.net:8443'], afterBeta.Web['example.ts.net:8443']);
});
