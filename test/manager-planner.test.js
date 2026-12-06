import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('微信总管保持无工具、独立工作目录，Codex 登录不带入本机配置', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-planner-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  process.env.CLAWCHAT_HOME = home;
  const { preparePlannerRoom, plannerCodexEnv, PLANNER_CODEX_CONFIG, plannerFeaturesSupported } = await import('../lib/manager-planner.js');
  const { claudeArgs, codexServerArgs } = await import('../lib/agents.js');
  const room = preparePlannerRoom({ managerPlanner: true, id: 'manager', cwd: home, permission: 'full' });
  assert.equal(room.permission, 'readonly');
  assert.deepEqual(fs.readdirSync(room.cwd), []);
  const claude = claudeArgs(room, null, '假群规', undefined, true, 'fake-model');
  const value = (flag) => claude[claude.indexOf(flag) + 1];
  assert.ok(claude.includes('--restricted'));
  assert.equal(value('--tools'), '');
  assert.equal(value('--permission-mode'), 'dontAsk');
  assert.deepEqual(JSON.parse(value('--mcp-config')), { mcpServers: {} });
  assert.ok(!claude.includes('--dangerously-skip-permissions'));
  const codex = codexServerArgs(room, true);
  for (const [key, value] of Object.entries(PLANNER_CODEX_CONFIG)) assert.ok(codex.includes(key + '=' + JSON.stringify(value)));
  assert.equal(plannerFeaturesSupported(''), false);
  const account = path.join(home, 'test-account');
  fs.mkdirSync(account);
  fs.writeFileSync(path.join(account, 'auth.json'), '{"test":true}');
  fs.writeFileSync(path.join(account, 'config.toml'), 'unrelated = true');
  if (process.platform !== 'win32') {
    const unsafe = path.join(path.dirname(room.cwd), 'codex');
    fs.symlinkSync(account, unsafe);
    assert.throws(() => plannerCodexEnv(room, { CODEX_HOME: account }));
    assert.equal(fs.readFileSync(path.join(account, 'config.toml'), 'utf8'), 'unrelated = true');
    fs.unlinkSync(unsafe);
  }
  const env = plannerCodexEnv(room, { CODEX_HOME: account });
  assert.notEqual(env.CODEX_HOME, account);
  assert.equal(fs.readFileSync(path.join(env.CODEX_HOME, 'auth.json'), 'utf8'), '{"test":true}');
  assert.equal(fs.existsSync(path.join(env.CODEX_HOME, 'config.toml')), false);
  const source = path.join(account, 'auth.json');
  const snapshot = path.join(env.CODEX_HOME, 'auth.json');
  const next = { tokens: { access_token: 'new', refresh_token: 'only-at-source' } };
  fs.writeFileSync(source, JSON.stringify(next));
  fs.writeFileSync(snapshot, '{}');
  plannerCodexEnv(room, { CODEX_HOME: account });
  assert.deepEqual(JSON.parse(fs.readFileSync(snapshot)), { tokens: { access_token: 'new', refresh_token: '' } });
  assert.deepEqual(JSON.parse(fs.readFileSync(source)), next);
  assert.throws(() => plannerCodexEnv(room, env), /专用目录/);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(snapshot).mode & 0o777, 0o600);
    fs.unlinkSync(snapshot);
    fs.symlinkSync(path.join(account, 'config.toml'), snapshot);
    plannerCodexEnv(room, { CODEX_HOME: account });
    assert.ok(fs.lstatSync(snapshot).isFile());
    assert.equal(fs.readFileSync(path.join(account, 'config.toml'), 'utf8'), 'unrelated = true');
  }
  fs.writeFileSync(source, '{');
  assert.throws(() => plannerCodexEnv(room, { CODEX_HOME: account }), /登录文件无效/);
  assert.equal(fs.existsSync(snapshot), false);
  fs.writeFileSync(snapshot, '{"old":true}');
  fs.unlinkSync(source);
  plannerCodexEnv(room, { CODEX_HOME: account });
  assert.equal(fs.existsSync(snapshot), false);
  const ordinary = { CODEX_HOME: account };
  assert.equal(plannerCodexEnv({}, ordinary), ordinary);
});
