import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHarnessBalanceReader } from '../lib/dsh-balance.js';
import { readHarnessAccount } from '../lib/dsh-account.js';

const apiBalance = (amount, available = true) => Response.json({
  is_available: available,
  balance_infos: [{ currency: 'CNY', total_balance: String(amount) }],
});

function saveCredentials(dir, contents) {
  return fs.writeFile(path.join(dir, '.credentials.yaml'), contents, { mode: 0o600 });
}

async function harness(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clawchat-dsh-balance-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Harness 用自己的 API Key 查官方余额，保留零与币种，短时刷新共用读数', async t => {
  const dir = await harness(t);
  await fs.writeFile(path.join(dir, 'settings.yaml'), 'llm-deepseek: { baseURL: "https://api.deepseek.com/v1", apiKeyEnv: DSH_TEST_REF }\n');
  await saveCredentials(dir, 'version: 1\nrefs:\n  DSH_TEST_REF: harness-test-key\n');
  let reads = 0;
  const refresh = createHarnessBalanceReader({
    env: { DSH_HOME: dir, DSH_TEST_REF: 'unrelated-env-key' }, publish() {},
    request: async (url, options) => {
      reads++;
      assert.equal(url, 'https://api.deepseek.com/user/balance');
      assert.equal(options.headers.Authorization, 'Bearer harness-test-key');
      assert.equal(options.redirect, 'error');
      return apiBalance(0, false);
    },
  });
  const readings = await Promise.all([refresh(true), refresh(true), refresh(true)]);
  assert.equal(reads, 1);
  for (const reading of readings) {
    assert.equal(reading.status, 'ok');
    assert.equal(reading.available, false);
    assert.deepEqual(reading.balances, [{ currency: 'CNY', amount: 0, kind: 'total' }]);
    assert.doesNotMatch(JSON.stringify(reading), /harness-test-key|unrelated-env-key/);
  }
});

test('Harness 平台登录读取钱包，凭据只发往官方主机，登录失效清除旧金额', async t => {
  const dir = await harness(t);
  await saveCredentials(dir, [
    'version: 1',
    'records:',
    '  "deepseek-account-platform/default":',
    '    kind: grant',
    '    payload: { version: 1, issuer: "https://platform.deepseek.com", token: fake-grant }',
  ].join('\n'));
  let clock = 1_000, expires = false;
  const refresh = createHarnessBalanceReader({
    env: { DSH_HOME: dir }, publish() {}, now: () => clock,
    request: async (url, options) => {
      assert.equal(url, 'https://platform.deepseek.com/api/v0/users/get_user_summary');
      assert.equal(options.headers['x-dsh-auth-token'], 'fake-grant');
      if (expires) return Response.json({ code: 40003 });
      return Response.json({ code: 0, data: { biz_code: 0, biz_data: {
        normal_wallets: [{ currency: 'USD', balance: '1.25e1' }],
        bonus_wallets: [{ currency: 'USD', balance: '0' }, { currency: 'CNY', balance: '2' }],
      } } });
    },
  });
  assert.deepEqual((await refresh(true)).balances, [
    { currency: 'USD', amount: 12.5, kind: 'topped-up' },
    { currency: 'CNY', amount: 2, kind: 'granted' },
  ]);
  clock += 60_001;
  expires = true;
  assert.deepEqual(await refresh(true), { status: 'login' });
});

test('Harness 聊天沿用已配置的 API Key，没有 Key 时选账号登录', async t => {
  const dir = await harness(t);
  const cwd = path.join(dir, 'project');
  await fs.mkdir(cwd);
  const env = { DSH_HOME: dir };
  const grant = 'records: { "deepseek-account-platform/default": {kind: grant, payload: {version: 1, issuer: "https://platform.deepseek.com", token: fake-grant}} }';
  const read = () => readHarnessAccount(env, undefined, cwd);
  await saveCredentials(dir, 'version: 1\n' + grant);
  assert.equal((await read()).mode, 'platform');
  await fs.writeFile(path.join(dir, '.env'), 'DEEPSEEK_API_KEY=home-key\n');
  await fs.writeFile(path.join(cwd, '.env'), 'DEEPSEEK_API_KEY="project-key"\n');
  assert.equal((await read()).secret, 'project-key');
  env.DEEPSEEK_API_KEY = '';
  assert.equal((await read()).secret, 'project-key');
  delete env.DEEPSEEK_API_KEY;
  await fs.writeFile(path.join(cwd, '.env'), 'DEEPSEEK_API_KEY=\n');
  assert.equal((await read()).mode, 'platform');
  await fs.unlink(path.join(cwd, '.env'));
  assert.equal((await read()).secret, 'home-key');
  const refresh = createHarnessBalanceReader({
    env, publish() {},
    request: async (url, options) => {
      assert.equal(url, 'https://api.deepseek.com/user/balance');
      assert.equal(options.headers.Authorization, 'Bearer home-key');
      return apiBalance(12);
    },
  });
  assert.equal((await refresh(true)).balances[0].amount, 12);
  env.DEEPSEEK_API_KEY = 'launch-key';
  assert.equal((await read()).secret, 'launch-key');
  await saveCredentials(dir, 'version: 1\nrefs: { DEEPSEEK_API_KEY: saved-key }\n' + grant);
  assert.equal((await read()).secret, 'saved-key');
  await fs.writeFile(path.join(dir, '.env'), 'DEEPSEEK_BASE_URL=https://custom.example.test\n');
  assert.deepEqual(await read(), { status: 'custom' });
  env.DEEPSEEK_BASE_URL = '';
  assert.deepEqual(await read(), { status: 'custom' });
});

test('Harness 断网标记上次读数，切换账号和自定义端点不会沿用旧余额', async t => {
  const dir = await harness(t);
  const env = { DSH_HOME: dir, DEEPSEEK_API_KEY: 'test-key-a' };
  let clock = 1_000, offline = false, count = 0;
  const refresh = createHarnessBalanceReader({
    env, publish() {}, now: () => clock,
    request: async () => {
      count++;
      if (offline) throw new Error('offline');
      return apiBalance(12);
    },
  });
  assert.equal((await refresh(true)).updatedAt, 1_000);
  offline = true;
  clock += 60_001;
  assert.deepEqual(await refresh(true), {
    status: 'stale', balances: [{ currency: 'CNY', amount: 12, kind: 'total' }], available: true, updatedAt: 1_000,
  });
  env.DEEPSEEK_API_KEY = 'test-key-b';
  assert.deepEqual(await refresh(true), { status: 'unavailable' });
  env.DEEPSEEK_BASE_URL = 'https://api.deepseek.com.example.com';
  assert.deepEqual(await refresh(true), { status: 'custom' });
  assert.deepEqual(await refresh(false), { status: 'missing' });
  assert.equal(count, 3);
});

test('Harness 跟随 ACP 配置和已保存的 Key，共享补丁的自定义端点优先', async t => {
  const dir = await harness(t);
  const profile = path.join(dir, 'profiles', 'acp');
  await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, 'cordis.patch.yml'), '- id: llm-deepseek\n  config: { baseURL: "https://api.deepseek.com/v1" }\n');
  await saveCredentials(dir, 'version: 1\nrefs: { DEEPSEEK_API_KEY: saved-key }\n');
  let reads = 0;
  const refresh = createHarnessBalanceReader({
    env: { DSH_HOME: dir, DEEPSEEK_API_KEY: 'another-account' }, publish() {},
    request: async (_url, options) => {
      reads++;
      assert.equal(options.headers.Authorization, 'Bearer saved-key');
      return apiBalance(11);
    },
  });
  assert.equal((await refresh(true)).balances[0].amount, 11);
  await fs.writeFile(path.join(dir, 'cordis.patch.yml'), '- id: llm-deepseek\n  config: { baseURL: "https://custom.example.test" }\n');
  assert.deepEqual(await refresh(true), { status: 'custom' });
  assert.equal(reads, 1);
});

test('Harness 配置块按最后一层整体替换，关闭提供方或自定义凭据路径时停查', async t => {
  const dir = await harness(t);
  const profile = path.join(dir, 'profiles', 'acp');
  const shared = path.join(dir, 'cordis.patch.yml');
  await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, 'cordis.patch.yml'), '- id: llm-deepseek\n  config: { apiKeyEnv: OTHER }\n');
  await fs.writeFile(shared, '- id: llm-deepseek\n  config: { baseURL: "https://api.deepseek.com" }\n');
  await saveCredentials(dir, 'version: 1\nrefs: { DEEPSEEK_API_KEY: saved-default, OTHER: another-account }\n');
  const refresh = createHarnessBalanceReader({
    env: { DSH_HOME: dir }, publish() {},
    request: async (_url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer saved-default');
      return apiBalance(9);
    },
  });
  assert.equal((await refresh(true)).balances[0].amount, 9);
  await fs.writeFile(shared, '- id: llm-deepseek\n  disabled: true\n');
  assert.deepEqual(await refresh(true), { status: 'custom' });
  await fs.writeFile(shared, '- id: credentials\n  config: { path: custom-credentials.yaml }\n');
  assert.deepEqual(await refresh(true), { status: 'custom' });
});

test('Harness 不读取仅限所有者权限之外的凭据文件', { skip: process.platform === 'win32' }, async t => {
  const dir = await harness(t);
  await saveCredentials(dir, 'version: 1\\nrefs: { DEEPSEEK_API_KEY: test-key }\\n');
  await fs.chmod(path.join(dir, '.credentials.yaml'), 0o644);
  let contacted = false;
  const refresh = createHarnessBalanceReader({
    env: { DSH_HOME: dir }, publish() {},
    request: async () => { contacted = true; return apiBalance(1); },
  });
  assert.deepEqual(await refresh(true), { status: 'unavailable' });
  assert.equal(contacted, false);
});
