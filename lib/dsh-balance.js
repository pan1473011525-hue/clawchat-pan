import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse } from './vendor/yaml.mjs';
import { recordHarnessBalance } from './usage.js';

const API = 'https://api.deepseek.com';
const PLATFORM = 'https://platform.deepseek.com';
const PLATFORM_GRANT = 'deepseek-account-platform/default';
const MAX_YAML = 1024 * 1024;
const badFormat = () => new Error('Invalid Harness account data');
const isMap = data => !!data && typeof data === 'object' && !Array.isArray(data);
const authValue = value => typeof value === 'string' && /^[\x21-\x7e]{1,8192}$/.test(value);

async function readYaml(file, ownerOnly = false) {
  let handle;
  try { handle = await open(file, 'r'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_YAML
      || (ownerOnly && process.platform !== 'win32' && (info.mode & 0o077))) throw badFormat();
    const bytes = await handle.readFile();
    if (bytes.length > MAX_YAML) throw badFormat();
    return parse(bytes.toString('utf8'), { maxAliasCount: 0, logLevel: 'silent' });
  } finally { await handle.close(); }
}

function harnessHome(env, home) {
  const configured = env.DSH_HOME?.trim();
  if (!configured) return path.join(home, '.dsh');
  if (configured === '~') return home;
  if (/^~[/\\]/.test(configured)) return path.join(home, configured.slice(2));
  return path.resolve(configured);
}

// Harness 先导入旧设置，再应用 ACP profile、共享补丁；ClawChat 的启动补丁只设置模型和权限。
function applyHarnessPatch(rows, settings) {
  if (rows == null) return;
  if (!Array.isArray(rows)) throw badFormat();
  const tracked = ['llm-deepseek', 'credentials'];
  for (const row of rows) {
    if (!isMap(row)) throw badFormat();
    if (['remove', 'delete', 'replace'].some(op => tracked.some(id => {
      return (row.id === id && Object.hasOwn(row, op)) || JSON.stringify(row[op] ?? '').includes(id);
    }))) throw badFormat();
    if (tracked.includes(row.id)) {
      const target = settings[row.id];
      for (const field of ['name', 'config', 'disabled']) {
        if (Object.hasOwn(row, field)) target[field] = row[field];
      }
    }
    if (Array.isArray(row.insert)) applyHarnessPatch(row.insert, settings);
  }
}

async function harnessAccount(env, home) {
  const dir = harnessHome(env, home);
  const [settings, profile, shared] = await Promise.all([
    readYaml(path.join(dir, 'settings.yaml')),
    readYaml(path.join(dir, 'profiles', 'acp', 'cordis.patch.yml')),
    readYaml(path.join(dir, 'cordis.patch.yml')),
  ]);
  if (settings != null && !isMap(settings)) throw badFormat();
  const legacy = settings?.['llm-deepseek'];
  if (legacy != null && !isMap(legacy)) throw badFormat();
  const effective = { 'llm-deepseek': { config: legacy }, credentials: {} };
  applyHarnessPatch(profile, effective);
  applyHarnessPatch(shared, effective);
  const provider = effective['llm-deepseek'];
  const credentialsConfig = effective.credentials;
  if (provider.disabled || (provider.name && provider.name !== '@deepseek-ai/dsh-llm-deepseek-api-key')
    || credentialsConfig.disabled || (credentialsConfig.name && credentialsConfig.name !== '@deepseek-ai/dsh-credentials-local')
    || credentialsConfig.config?.path) return { status: 'custom' };
  const config = provider.config;
  if (config != null && !isMap(config)) throw badFormat();
  const base = config?.baseURL ?? (env.DEEPSEEK_BASE_URL || API);
  if (typeof base !== 'string') throw badFormat();
  let url;
  try { url = new URL(base); } catch { return { status: 'custom' }; }
  if (url.origin !== API || url.username || url.password) return { status: 'custom' };

  const name = config?.apiKeyEnv ?? 'DEEPSEEK_API_KEY';
  if (typeof name !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(name)) throw badFormat();
  const credentials = await readYaml(path.join(dir, '.credentials.yaml'), true);
  if (credentials != null && (!isMap(credentials) || credentials.version !== 1
    || (credentials.refs != null && !isMap(credentials.refs))
    || (credentials.records != null && !isMap(credentials.records)))) throw badFormat();
  const key = Object.hasOwn(credentials?.refs || {}, name) ? credentials.refs[name] : undefined;
  if (key !== undefined) {
    if (!authValue(key)) throw badFormat();
    return { dir, mode: 'api', secret: key };
  }

  // Harness 保存的凭据优先；ACP 子进程也只继承这一项 DeepSeek Key。
  const inherited = (name === 'DEEPSEEK_API_KEY' || (process.platform === 'win32' && name.toUpperCase() === 'DEEPSEEK_API_KEY')) && env.DEEPSEEK_API_KEY;
  if (inherited) {
    if (!authValue(inherited)) throw badFormat();
    return { dir, mode: 'api', secret: inherited };
  }

  const grant = credentials?.records?.[PLATFORM_GRANT];
  if (!grant) return { status: 'login' };
  const login = grant.payload;
  if (grant.kind !== 'grant' || login?.version !== 1 || login.issuer !== PLATFORM || !authValue(login.token)) {
    throw badFormat();
  }
  return { dir, mode: 'platform', secret: login.token };
}

function money(currency, amount, kind, allowExponent = false) {
  const decimal = allowExponent ? /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i : /^-?\d+(?:\.\d+)?$/;
  if (!['CNY', 'USD'].includes(currency) || typeof amount !== 'string' || !decimal.test(amount)
    || !Number.isFinite(Number(amount))) throw badFormat();
  return { currency, amount: Number(amount), kind };
}

async function requestBalance(account, request) {
  const platform = account.mode === 'platform';
  const url = platform ? PLATFORM + '/api/v0/users/get_user_summary' : API + '/user/balance';
  const headers = platform ? {
    'x-dsh-auth-token': account.secret,
    'x-client-platform': process.platform === 'win32' ? 'desktop-win' : process.platform === 'darwin' ? 'desktop-mac' : 'web',
  } : { Authorization: 'Bearer ' + account.secret };
  const response = await request(url, { headers, redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (response.status === 401 || response.status === 403) return { status: 'login' };
  if (!response.ok) throw badFormat();
  const data = await response.json();
  if (!platform) {
    if (typeof data?.is_available !== 'boolean' || !Array.isArray(data.balance_infos)) throw badFormat();
    const balances = data.balance_infos.map(row => money(row.currency, row.total_balance, 'total'));
    return { status: 'ok', balances, available: data.is_available };
  }

  if (data?.code === 40003) return { status: 'login' };
  if (data?.code !== 0 || data.data?.biz_code !== 0) throw badFormat();
  const summary = data.data.biz_data;
  if (!Array.isArray(summary?.normal_wallets) || !Array.isArray(summary.bonus_wallets)) throw badFormat();
  const normal = summary.normal_wallets.map(row => money(row.currency, row.balance, 'topped-up', true));
  const bonus = summary.bonus_wallets.map(row => money(row.currency, row.balance, 'granted', true));
  return { status: 'ok', balances: [...normal, ...bonus.filter(row => row.amount > 0)] };
}

// 余额放内存，换账号时先清读数。接口只收到币种、金额及状态。
export function createHarnessBalanceReader({
  env = process.env, home = os.homedir(), request = globalThis.fetch,
  publish = recordHarnessBalance, now = Date.now,
} = {}) {
  let active, started = 0, selected = 0;
  const update = (reading) => {
    publish(reading);
    return reading;
  };
  return async function refresh(installed) {
    const attempt = ++started;
    let account;
    try { account = installed ? await harnessAccount(env, home) : { status: 'missing' }; }
    catch { account = { status: 'unavailable' }; }
    if (attempt < selected) return active?.pending || active?.reading || null;
    selected = attempt;
    if (account.status) {
      active = null;
      return update({ status: account.status });
    }

    const identity = createHash('sha256').update(JSON.stringify([account.dir, account.mode, account.secret])).digest('hex');
    if (active?.identity !== identity) {
      active = { identity };
      update({ status: 'loading' });
    }
    const current = active;
    if (current.pending) return current.pending;
    if (current.until > now()) return current.reading;

    current.pending = (async () => {
      let reading;
      try {
        reading = await requestBalance(account, request);
        if (reading.status === 'ok') reading.updatedAt = now();
      } catch {
        reading = current.reading?.updatedAt === undefined ? { status: 'unavailable' } : { ...current.reading, status: 'stale' };
      }
      if (active !== current) return null;
      current.reading = reading;
      current.until = now() + (reading.status === 'ok' ? 60_000 : 15_000);
      return update(reading);
    })().finally(() => { current.pending = null; });
    return current.pending;
  };
}

export const refreshHarnessBalance = createHarnessBalanceReader();
