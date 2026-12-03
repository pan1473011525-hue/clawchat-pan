import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { parse } from './vendor/yaml.mjs';

export const API = 'https://api.deepseek.com';
export const PLATFORM = 'https://platform.deepseek.com';
const PLATFORM_GRANT = 'deepseek-account-platform/default';
const MAX_CONFIG_BYTES = 1024 * 1024;
const badFormat = () => new Error('Invalid Harness account data');
const isMap = data => !!data && typeof data === 'object' && !Array.isArray(data);
const authValue = value => typeof value === 'string' && /^[\x21-\x7e]{1,8192}$/.test(value);

async function readText(file, ownerOnly = false) {
  let handle;
  try { handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK || 0)); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES
      || (ownerOnly && process.platform !== 'win32' && (info.mode & 0o077))) throw badFormat();
    const bytes = await handle.readFile();
    if (bytes.length > MAX_CONFIG_BYTES) throw badFormat();
    return bytes.toString('utf8');
  } finally { await handle.close(); }
}

async function readYaml(file, ownerOnly) {
  const text = await readText(file, ownerOnly);
  return text == null ? null : parse(text, { maxAliasCount: 0, logLevel: 'silent' });
}

async function readDotenv(dir) {
  return parseEnv(await readText(path.join(dir, '.env')) || '');
}

function envValue(env, name) {
  if (Object.hasOwn(env, name)) return env[name];
  if (process.platform !== 'win32') return undefined;
  const key = Object.keys(env).find(value => value.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

function harnessHome(env, home, cwd) {
  const configured = env.DSH_HOME?.trim();
  if (!configured) return path.join(home, '.dsh');
  if (configured === '~') return home;
  if (/^~[/\\]/.test(configured)) return path.join(home, configured.slice(2));
  return path.resolve(cwd || '.', configured);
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

export async function readHarnessAccount(env = process.env, home = os.homedir(), cwd) {
  const dir = harnessHome(env, home, cwd);
  const [settings, profile, shared, homeEnv] = await Promise.all([
    readYaml(path.join(dir, 'settings.yaml')),
    readYaml(path.join(dir, 'profiles', 'acp', 'cordis.patch.yml')),
    readYaml(path.join(dir, 'cordis.patch.yml')),
    readDotenv(dir),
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
  const base = config?.baseURL ?? envValue(env, 'DEEPSEEK_BASE_URL') ?? homeEnv.DEEPSEEK_BASE_URL ?? API;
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
  const inheritsKey = name === 'DEEPSEEK_API_KEY' || (process.platform === 'win32' && name.toUpperCase() === 'DEEPSEEK_API_KEY');
  const inherited = inheritsKey ? envValue(env, 'DEEPSEEK_API_KEY') : undefined;
  if (inherited) {
    if (!authValue(inherited)) throw badFormat();
    return { dir, mode: 'api', secret: inherited };
  }

  // ACP 还会读调用目录的 .env；余额显示按 Harness 全局凭据查询。
  const project = cwd && path.resolve(cwd) !== dir ? await readDotenv(cwd) : homeEnv;
  // 上层定义为空值时，Harness 也不会继续找下层的同名 Key。
  const dotenvKey = envValue(project, name) ?? envValue(homeEnv, name);
  if (authValue(dotenvKey)) return { dir, mode: 'api', secret: dotenvKey };

  const grant = credentials?.records?.[PLATFORM_GRANT];
  if (!grant) return { status: 'login' };
  const login = grant.payload;
  if (grant.kind !== 'grant' || login?.version !== 1 || login.issuer !== PLATFORM || !authValue(login.token)) throw badFormat();
  return { dir, mode: 'platform', secret: login.token };
}
