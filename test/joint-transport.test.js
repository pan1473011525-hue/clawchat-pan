import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 用 scripts/fake 里假的 tailscale，不碰真的 Tailscale
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-joint-transport-'));
// macOS 的待机断言也运行替身，记录启动参数和进程号，便于核对关闭主持后的释放。
const awakeLog = path.join(testHome, 'awake.jsonl');
fs.writeFileSync(path.join(testHome, 'caffeinate'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(awakeLog)}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }) + '\\n');
setInterval(() => { try { process.kill(Number(process.argv.at(-1)), 0); } catch { process.exit(); } }, 250);
`, { mode: 0o755 });
process.env.CLAWCHAT_HOME = testHome;
process.env.PATH = `${testHome}${path.delimiter}${path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fake')}${path.delimiter}${process.env.PATH}`;
const { decodeLogin, requestAccess, setHosting, hostingInfo, reconcileHosting, initJointTransport, publicHost } = await import('../lib/joint-transport.js');
const { readConfig, saveConfig } = await import('../lib/store.js');
const mode = (m) => fs.writeFileSync(path.join(testHome, 'fake-tailscale'), m);
const SERVE = path.join(testHome, 'fake-tailscale-serve.json');
const served = () => (fs.existsSync(SERVE) ? JSON.parse(fs.readFileSync(SERVE, 'utf8')) : {});
const req = (host, headers = {}) => ({ headers: { host, ...headers } });
const PORT = 7317;
const HOST = 'fake-mac.tail-fake.ts.net';
const target = `http://127.0.0.1:${PORT}`;
const legacy = { enabled: true, host: HOST, login: 'boss@example.com' };

beforeEach(async () => {
  mode('running');
  fs.rmSync(SERVE, { force: true });
  saveConfig({ remote: null, jointTransport: null });
  await initJointTransport(PORT, false);
});

after(async () => {
  mode('running');
  await setHosting(false, PORT);
  fs.rmSync(testHome, { recursive: true, force: true });
});

test('Tailscale 带过来的账号名：英文原样，中文按 Q 编码解开', () => {
  assert.equal(decodeLogin('boss@example.com'), 'boss@example.com');
  assert.equal(decodeLogin('=?utf-8?q?=E8=80=81=E6=9D=BF_A?='), '老板 A');
  assert.equal(decodeLogin(undefined), '');
});

test('联合群主持默认关着：只有本机地址能进来', async () => {
  mode('running');
  assert.equal(requestAccess(req(`127.0.0.1:${PORT}`), PORT), 'local');
  assert.equal(requestAccess(req(`localhost:${PORT}`), PORT), 'local');
  assert.equal(requestAccess(req(HOST, { 'tailscale-user-login': 'boss@example.com' }), PORT), null);
  assert.equal(requestAccess(req('evil.com'), PORT), null);
  assert.equal((await hostingInfo()).enabled, false);
});

test('开启主持后只为同事识别协议身份；同账号远程设备、Funnel 和其他地址均被拒绝', async () => {
  mode('running');
  const on = await setHosting(true, PORT);
  assert.equal(on.enabled, true);
  assert.equal(on.url, `https://${HOST}`);
  assert.equal(on.tailscale, 'ready');
  assert.equal(served()['/'], 'http://127.0.0.1:7317');
  assert.equal(requestAccess(req(HOST, { 'tailscale-user-login': 'boss@example.com' }), PORT), null);
  assert.equal(requestAccess(req(`${HOST}:443`, { 'tailscale-user-login': 'boss@example.com' }), PORT), null);
  // 别的账号（同事接受了共享）：只给「对方」级别，server 只让它走联合群的 /joint/v1/，再核对令牌
  assert.equal(requestAccess(req(HOST, { 'tailscale-user-login': 'someone@else.com' }), PORT), 'peer', '别的账号');
  assert.equal(requestAccess(req(HOST), PORT), null, '没带账号');
  assert.equal(requestAccess(req(HOST, { 'tailscale-user-login': 'boss@example.com', 'tailscale-funnel-request': '?1' }), PORT), null, '公开网络');
  assert.equal(requestAccess(req('other.ts.net', { 'tailscale-user-login': 'boss@example.com' }), PORT), null, '别的地址');
  // 重启保留授权范围
  await initJointTransport(PORT, true);
  assert.equal(publicHost(), `https://${HOST}`);
  assert.equal(requestAccess(req(HOST, { 'tailscale-user-login': 'boss@example.com' }), PORT), null);
  const off = await setHosting(false, PORT);
  assert.equal(off.enabled, false);
  assert.equal(served()['/'], undefined);
  assert.equal(requestAccess(req(HOST, { 'tailscale-user-login': 'boss@example.com' }), PORT), null);
});

test('Tailscale 没装、没打开、没登录、开启失败：开关打不开，说清楚原因', async () => {
  mode('missing');
  let r = await setHosting(true, PORT);
  assert.equal(r.tailscale, 'missing');
  assert.equal(r.enabled, false);
  mode('stopped');
  r = await setHosting(true, PORT);
  assert.equal(r.tailscale, 'stopped');
  assert.match(r.error, /打开 Tailscale/);
  mode('needslogin');
  r = await setHosting(true, PORT);
  assert.match(r.error, /还没登录/);
  mode('serve-error');
  const waiting = path.join(testHome, 'fake-tailscale.waiting');
  fs.rmSync(waiting, { force: true });
  const t0 = Date.now();
  r = await setHosting(true, PORT);
  assert.equal(r.enabled, false);
  assert.equal(r.activationUrl, 'https://login.tailscale.com/f/serve?node=fake');
  assert.match(r.error, /HTTPS/);
  assert.ok(Date.now() - t0 < 10000, 'Tailscale 打出链接后会一直等，不能等到超时才告诉老板');
  // 等着开通的那个 tailscale 进程要结束掉，不能留在后台
  const pid = Number(fs.readFileSync(waiting, 'utf8'));
  await new Promise((ok) => setTimeout(ok, 300));
  assert.throws(() => process.kill(pid, 0), '还在等开通的 tailscale 进程被留在了后台');
});

test('经 Tailscale 转进来的请求把主机名写成本机地址冒充本机：一律按转发请求核对，开关关着时拒绝', async () => {
  mode('running');
  fs.rmSync(SERVE, { force: true });
  const fake = (extra) => req(`127.0.0.1:${PORT}`, { 'x-forwarded-for': '100.64.0.9', 'x-forwarded-host': `127.0.0.1:${PORT}`, ...extra });
  assert.equal(requestAccess(fake({}), PORT), null, '开关关着');
  assert.equal(requestAccess(fake({ 'tailscale-user-login': 'boss@example.com' }), PORT), null, '开关关着，账号对也不行');
  await setHosting(true, PORT);
  assert.equal(requestAccess(fake({ 'tailscale-user-login': 'someone@else.com' }), PORT), null, '别的账号');
  assert.equal(requestAccess(fake({ 'tailscale-funnel-request': '?1' }), PORT), null, '公开网络');
  assert.equal(requestAccess(fake({ 'tailscale-user-login': 'boss@example.com' }), PORT), null, '地址不是这台电脑的 .ts.net');
  assert.equal(requestAccess(req(HOST, { 'x-forwarded-for': '100.64.0.9', 'tailscale-user-login': 'boss@example.com' }), PORT), null);
  await setHosting(false, PORT);
});

test('Tailscale Serve：根路径被老板别的服务占着时不覆盖；关掉时只撤 ClawChat 自己那一条', async () => {
  mode('running');
  fs.writeFileSync(SERVE, JSON.stringify({ '/': 'http://127.0.0.1:3000' }));
  const r = await setHosting(true, PORT);
  assert.equal(r.enabled, false);
  assert.match(r.error, /别的服务/);
  assert.equal(served()['/'], 'http://127.0.0.1:3000', '别的服务还在');
  // 别的路径上挂着别的服务：打开、关掉都不影响它
  fs.writeFileSync(SERVE, JSON.stringify({ '/grafana': 'http://127.0.0.1:3000' }));
  assert.equal((await setHosting(true, PORT)).enabled, true);
  assert.equal((await setHosting(false, PORT)).enabled, false);
  assert.deepEqual(served(), { '/grafana': 'http://127.0.0.1:3000' });
  // 关的时候根路径已经被换成别的了：不去撤
  await setHosting(true, PORT);
  fs.writeFileSync(SERVE, JSON.stringify({ '/': 'http://127.0.0.1:4000' }));
  await setHosting(false, PORT);
  assert.equal(served()['/'], 'http://127.0.0.1:4000');
  fs.rmSync(SERVE, { force: true });
});

test('Tailscale Serve：根路径挂着静态目录、固定文字、443 被直接转发时也不覆盖；读不出设置（失败、损坏、空输出）就不去改', async () => {
  for (const [taken, what] of [[{ '/': { Path: '/Users/boss/site' } }, /\/Users\/boss\/site/], [{ '/': { Text: 'hi' } }, /固定文字/], [{ tcp443: true }, /127\.0\.0\.1:9000/], [{ '/': { Proxy: 'http://127.0.0.1:7317', Path: '/x' } }, /别的服务/]]) {
    mode('running');
    fs.writeFileSync(SERVE, JSON.stringify(taken));
    const r = await setHosting(true, PORT);
    assert.equal(r.enabled, false, JSON.stringify(taken));
    assert.match(r.error, what);
    assert.deepEqual(served(), taken, '原来的设置没被动');
  }
  for (const m of ['status-fail', 'status-broken', 'status-empty']) {
    mode(m);
    fs.rmSync(SERVE, { force: true });
    const r = await setHosting(true, PORT);
    assert.equal(r.enabled, false, m);
    assert.match(r.error, /读不出 Tailscale 现在的 Serve 设置/, m);
    assert.deepEqual(served(), {}, `${m}：没有写入`);
  }
  // 关的时候读不出设置：也不去撤（主持已关闭，同事无法继续连接）
  mode('running');
  fs.rmSync(SERVE, { force: true });
  assert.equal((await setHosting(true, PORT)).enabled, true);
  mode('status-broken');
  assert.equal((await setHosting(false, PORT)).enabled, false);
  assert.equal(served()['/'], 'http://127.0.0.1:7317', '读不出来时不乱撤');
  fs.rmSync(SERVE, { force: true });
  mode('running');
});

test('联合群主持开着、Tailscale 的转发设置丢了：自动挂回去；被别的服务占着、读不出来、没打开时不动', async () => {
  mode('running');
  fs.rmSync(SERVE, { force: true });
  assert.equal((await setHosting(true, PORT)).enabled, true);
  // 转发被清掉了（Tailscale 重启、更新、重新登录）
  fs.rmSync(SERVE, { force: true });
  assert.equal(await reconcileHosting(PORT), true);
  assert.equal(served()['/'], 'http://127.0.0.1:7317');
  assert.equal(await reconcileHosting(PORT), false, '还在的时候什么都不做');
  // 根路径被别的服务占着：不覆盖
  fs.writeFileSync(SERVE, JSON.stringify({ '/': 'http://127.0.0.1:3000' }));
  assert.equal(await reconcileHosting(PORT), false);
  assert.equal(served()['/'], 'http://127.0.0.1:3000');
  // 读不出现在的设置：不去改
  fs.rmSync(SERVE, { force: true });
  mode('status-broken');
  assert.equal(await reconcileHosting(PORT), false);
  assert.deepEqual(served(), {});
  // 联合群主持是关着的：不去挂
  mode('running');
  await setHosting(false, PORT);
  assert.equal(await reconcileHosting(PORT), false);
  assert.deepEqual(served(), {});
});

test('升级主持配置保留原地址及其他设置；断网期间可重启，恢复后自动接回原代理', async () => {
  saveConfig({ remote: legacy, uiLang: 'en' });
  mode('stopped');
  await initJointTransport(PORT, true);
  assert.equal(publicHost(), `https://${HOST}`);
  assert.equal(readConfig().remote, undefined);
  assert.equal(readConfig().uiLang, 'en');
  assert.equal(readConfig().jointTransport.enabled, true);
  assert.equal(requestAccess(req(HOST, { 'tailscale-user-login': legacy.login }), PORT), null);
  await initJointTransport(PORT, false);
  mode('running');
  assert.equal(await reconcileHosting(PORT), true);
  assert.deepEqual(served(), { '/': target });
});

test('旧普通访问立即退休，离线、关闭命令失败和重启都保留清理记录；成功后只移除自己的根规则', async () => {
  saveConfig({ remote: legacy });
  fs.writeFileSync(SERVE, JSON.stringify({ '/': target, '/monitor': 'http://127.0.0.1:3000' }));
  mode('stopped');
  await initJointTransport(PORT, false);
  assert.equal(publicHost(), null);
  assert.equal(readConfig().jointTransport.cleanupPending, true);
  assert.equal(requestAccess(req(HOST, { 'tailscale-user-login': 'guest@example.com' }), PORT), null);
  mode('off-error');
  await initJointTransport(PORT, false);
  assert.equal(readConfig().jointTransport.cleanupPending, true);
  assert.equal(served()['/'], target);
  mode('running');
  assert.equal(await reconcileHosting(PORT), true);
  assert.deepEqual(served(), { '/monitor': 'http://127.0.0.1:3000' });
  assert.equal(readConfig().jointTransport, undefined);
});

test('从未配置主持、账号不同，或用户在开启前自己挂了相同目标时，关闭不移除现有规则', async () => {
  fs.writeFileSync(SERVE, JSON.stringify({ '/': target }));
  await setHosting(false, PORT);
  assert.equal(served()['/'], target);
  await setHosting(true, PORT);
  assert.equal(readConfig().jointTransport.ownsServe, false);
  await setHosting(false, PORT);
  assert.equal(served()['/'], target);
  saveConfig({ remote: { ...legacy, login: 'previous@example.com' } });
  await initJointTransport(PORT, false);
  assert.equal(readConfig().jointTransport.cleanupPending, true);
  assert.equal(served()['/'], target);
});

test('开启状态与实际规则分别核对，根代理被换掉或旧版本升级时改了端口都显示冲突并保留原规则', async () => {
  await setHosting(true, PORT);
  fs.writeFileSync(SERVE, JSON.stringify({ '/': 'http://127.0.0.1:3200' }));
  let info = await hostingInfo(PORT);
  assert.equal(info.enabled, true);
  assert.equal(info.url, '');
  assert.match(info.error, /127\.0\.0\.1:3200/);
  assert.equal(await reconcileHosting(PORT), false);
  await setHosting(false, PORT);
  assert.equal(served()['/'], 'http://127.0.0.1:3200');

  // 旧 remote 没保存端口。假设新进程监听另一端口，不去认领旧地址下的服务。
  fs.writeFileSync(SERVE, JSON.stringify({ '/': target }));
  saveConfig({ remote: legacy });
  const newPort = PORT + 1;
  await initJointTransport(newPort, true);
  info = await hostingInfo(newPort);
  assert.equal(info.url, '');
  assert.match(info.error, /127\.0\.0\.1:7317/);
  mode('status-broken');
  assert.match((await hostingInfo(newPort)).error, /读不出/);
  mode('running');
  await setHosting(false, newPort);
  assert.equal(served()['/'], target);
});

test('只有现有主持群的配对或有效邀请才需要迁移，空群、过期邀请和已退出的群跳过', async () => {
  const { Store } = await import('../lib/store.js');
  const { JointHost } = await import('../lib/joint.js');
  const store = new Store();
  let now = Date.now();
  const host = new JointHost(store, {}, { now: () => now });
  const room = host.createRoom({ name: '迁移范围', members: ['claude'], ownerName: '主持', cwd: testHome });
  assert.equal(host.hasHostedPeersOrInvites(), false);
  host.invite(room.id, `https://${HOST}`);
  assert.equal(host.hasHostedPeersOrInvites(), true);
  now += 15 * 60 * 1000;
  assert.equal(host.hasHostedPeersOrInvites(), false);
  host.data.peers[room.id] = { login: 'colleague@example.com' };
  assert.equal(host.hasHostedPeersOrInvites(), true);
  store.updateRoom(room.id, { joint: null });
  assert.equal(host.hasHostedPeersOrInvites(), false);
});

test('macOS 只为主持保持唤醒，关闭开关释放待机断言', { skip: process.platform !== 'darwin' }, async () => {
  fs.writeFileSync(awakeLog, '');
  const until = async (predicate) => {
    for (let tries = 0; tries < 100; tries++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail('等待待机断言替身超时');
  };
  await setHosting(true, PORT);
  await until(() => fs.readFileSync(awakeLog, 'utf8').trim());
  const record = JSON.parse(fs.readFileSync(awakeLog, 'utf8').trim());
  assert.deepEqual(record.args, ['-i', '-w', String(process.pid)]);
  await setHosting(false, PORT);
  await until(() => {
    try { process.kill(record.pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
  });
});
