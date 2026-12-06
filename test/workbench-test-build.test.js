import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('Mac 测试包只使用自己的更新通道', { skip: process.platform === 'win32' }, async (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-workbench-package-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'lib'), path.join(temp, 'lib'), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ ...manifest, clawchatChannel: 'workbench-test' }));
  process.env.CLAWCHAT_HOME = temp;
  process.env.CLAWCHAT_BUNDLED_BUILD = 'mac-test';
  const fromPackage = (name) => import(pathToFileURL(path.join(temp, 'lib', name)));
  const { appInfo, checkUpdate, pullUpdate } = await fromPackage('updater.js');
  assert.equal((await appInfo()).workbenchTest, true);
  assert.equal((await checkUpdate()).manualOnly, true);
  assert.equal((await pullUpdate()).ok, false);
});

test('Agent 隔离版的普通群和总管分别保存会话，仅使用当前登录，禁用正式版更新', async (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-agent-lab-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'lib'), path.join(temp, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ type: 'module', clawchatChannel: 'agent-lab' }));
  process.env.CLAWCHAT_HOME = temp;
  process.env.CLAWCHAT_BUNDLED_BUILD = 'mac-test';
  const fromPackage = name => import(pathToFileURL(path.join(temp, 'lib', name)));
  const { agentLab, workbenchTest, managerWorkTest } = await fromPackage('build-profile.js');
  assert.ok(agentLab && workbenchTest && !managerWorkTest);
  const { checkUpdate, pullUpdate } = await fromPackage('updater.js');
  assert.equal((await checkUpdate()).manualOnly, true);
  assert.equal((await pullUpdate()).ok, false);
  const source = path.join(temp, 'test-account');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'auth.json'), '{"test":1,"OPENAI_API_KEY":"not-for-lab"}');
  fs.writeFileSync(path.join(source, 'config.toml'), 'unrelated = true');
  const { plannerCodexEnv } = await fromPackage('manager-planner.js');
  const env = { CODEX_HOME: source, CODEX_API_KEY: 'ignore', OPENAI_API_KEY: 'ignore', OPENAI_BASE_URL: 'ignore' };
  const workerEnv = plannerCodexEnv({}, env);
  const worker = workerEnv.CODEX_HOME;
  assert.deepEqual(Object.keys(workerEnv), ['CODEX_HOME']);
  const manager = plannerCodexEnv({ managerPlanner: true }, env).CODEX_HOME;
  assert.notEqual(worker, manager);
  for (const home of [worker, manager]) {
    assert.ok(home.startsWith(fs.realpathSync(temp) + path.sep));
    assert.deepEqual(fs.readdirSync(home), ['auth.json']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'auth.json'))), { test: 1 });
  }
});
