import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-kimi-')));
const bin = path.join(fixture, 'bin');
const data = path.join(fixture, 'data');
fs.mkdirSync(bin);
fs.mkdirSync(data);
process.env.CLAWCHAT_HOME = data;
process.env.PATH = bin + path.delimiter + process.env.PATH;
for (const name of ['acp.mjs', 'kimi']) fs.copyFileSync(new URL('../scripts/fake/' + name, import.meta.url), path.join(bin, name));
fs.chmodSync(path.join(bin, 'kimi'), 0o755);
fs.copyFileSync(path.join(bin, 'kimi'), path.join(bin, 'kimi.mjs'));
fs.writeFileSync(path.join(bin, 'kimi.cmd'), '@echo off\r\n"node" "%~dp0\\kimi.mjs" %*\r\n');

const { runAgent, loginEngine, updateEngine, AGENTS, windowsAgentPath, which } = await import('../lib/agents.js');
const { parseMentions } = await import('../lib/hub.js');
const { kimiDeviceLogin } = await import('../lib/kimi.js');
const room = { id: 'kimi-test', name: 'Kimi 测试', cwd: fixture, permission: 'project', members: ['kimi', 'claude'] };
after(() => fs.rmSync(fixture, { recursive: true, force: true }));

test('Kimi 原生堆栈报告缺少 Git Bash 时显示依赖提示', async () => {
  const noGit = path.join(data, 'fake-kimi-no-git-bash');
  fs.writeFileSync(noGit, '');
  try {
    const result = await runAgent('kimi', { room, prompt: '检查 Windows 依赖' }).done;
    assert.equal(result.ok, false);
    assert.match(result.error, /需要 Git for Windows/);
  } finally { fs.rmSync(noGit, { force: true }); }
});

test('Windows 的 Kimi 查找跳过已卸载的 npm 入口和无法解析的包装脚本', { skip: process.platform !== 'win32' }, () => {
  const stale = path.join(fixture, '旧 npm 入口');
  const broken = path.join(fixture, '失效的包装脚本');
  fs.mkdirSync(stale);
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(stale, 'kimi.cmd'), '@echo off\r\n"node" "%~dp0\\node_modules\\@moonshot-ai\\kimi-code\\dist\\main.mjs" %*\r\n');
  fs.writeFileSync(path.join(broken, 'kimi.cmd'), '@echo off\r\nobsolete.exe %*\r\n');
  const previousPath = process.env.PATH;
  try {
    process.env.PATH = [stale, broken, bin].join(path.delimiter);
    assert.equal(which('kimi'), path.join(bin, 'kimi.cmd'));
    process.env.PATH = [stale, broken].join(path.delimiter);
    assert.equal(which('kimi'), null);
  } finally { process.env.PATH = previousPath; }
});

test('Kimi 设备配对只接收官方 CLI 的 HTTPS 登录链接和验证码', async () => {
  const loginLine = 'Opening browser for Kimi device login: ';
  assert.deepEqual(kimiDeviceLogin(loginLine + 'https://www.kimi.ai/code/activate?user_code=TEST-KIMI'), {
    url: 'https://www.kimi.ai/code/activate?user_code=TEST-KIMI', code: 'TEST-KIMI',
  });
  for (const url of ['https://www.kimi.com.example/code', 'https://www.kimi.com@elsewhere.example/code', 'https://www.kimi.com:1234/code']) {
    assert.equal(kimiDeviceLogin(loginLine + url + '\nEnter code: TEST-KIMI'), null);
  }
  assert.equal(kimiDeviceLogin('help: https://www.kimi.com/code/activate?user_code=TEST-KIMI'), null);

  const loggedOut = path.join(data, 'fake-kimi-logged-out');
  fs.writeFileSync(loggedOut, '');
  try {
    const pending = await runAgent('kimi', { room, prompt: '未登录测试' }).done;
    assert.equal(pending.ok, false);
    assert.match(pending.error, /登录 Kimi 账号/);
    const { promise: finished, resolve } = Promise.withResolvers();
    const signin = await loginEngine('kimi', { onDone: (_, receipt) => resolve(receipt) });
    assert.equal(signin.ok, true, signin.error);
    assert.equal(signin.code, 'TEST-KIMI');
    assert.equal(new URL(signin.url).hostname, 'www.kimi.com');
    assert.equal(fs.existsSync(loggedOut), true);
    fs.unlinkSync(loggedOut);
    assert.deepEqual(await finished, { ok: true, done: true, attemptId: signin.attemptId, error: '' });
  } finally { fs.rmSync(loggedOut, { force: true }); }
});

test('Kimi 支持点名、原生续聊、思考档和当前聊天的权限', async () => {
  assert.equal(AGENTS.kimi.engine, 'kimi');
  assert.deepEqual(parseMentions('@Kimi @月之暗面 @Kimi Code 看看'), ['kimi']);
  const expectedPath = 'C:\\Users\\Tester\\.kimi-code\\bin';
  assert.ok(windowsAgentPath({}, 'C:\\Users\\Tester', '').split(';').includes(expectedPath));
  assert.equal((await updateEngine('kimi')).ok, true);

  const groups = { ...room, models: { kimi: 'kimi-code-test' }, efforts: { kimi: 'max' } };
  const approvals = [];
  const onApproval = info => { approvals.push(info); return true; };
  const first = await runAgent('kimi', { room: groups, prompt: '审批测试', onApproval }).done;
  assert.equal(first.ok, true, first.error);
  assert.equal(first.model, 'kimi-code-test');
  assert.equal(first.effort, 'max');
  assert.match(first.text, /已允许本次/);
  assert.equal(approvals[0]?.command, 'echo test');

  const next = await runAgent('kimi', {
    room: { ...groups, permission: 'readonly' }, session: first.session, prompt: '只读审批测试', onApproval,
  }).done;
  assert.equal(next.ok, true, next.error);
  assert.equal(next.session, first.session);
  assert.match(next.text, /已拒绝/);
  assert.equal(approvals.length, 1);
  const terminal = await runAgent('kimi', {
    room: { ...groups, permission: 'readonly' }, session: first.session, prompt: '终端只读测试',
  }).done;
  assert.equal(terminal.ok, true, terminal.error);
  assert.match(terminal.text, /已拒绝运行命令/);
  const sessions = path.join(data, 'fake-acp', 'kimi');
  const saved = JSON.parse(fs.readFileSync(path.join(sessions, first.session.slice('kimi:'.length) + '.json'), 'utf8'));
  assert.deepEqual(saved.args, ['acp']);
  assert.equal(saved.mode, 'plan');
  assert.deepEqual(saved.turns, ['审批测试', '只读审批测试', '终端只读测试']);

  const legacy = path.join(data, 'fake-kimi-legacy');
  fs.writeFileSync(legacy, '');
  try {
    const old = await runAgent('kimi', { room: { ...room, permission: 'readonly' }, prompt: '旧版只读测试' }).done;
    assert.equal(old.ok, false);
    assert.match(old.error, /0\.32/);
    assert.deepEqual(fs.readdirSync(sessions), [first.session.slice('kimi:'.length) + '.json']);
  } finally { fs.rmSync(legacy, { force: true }); }
});
