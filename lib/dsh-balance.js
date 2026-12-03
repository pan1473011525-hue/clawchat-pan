import { createHash } from 'node:crypto';
import os from 'node:os';
import { API, PLATFORM, readHarnessAccount } from './dsh-account.js';
import { recordHarnessBalance } from './usage.js';

const badFormat = () => new Error('Invalid Harness account data');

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
    try { account = installed ? await readHarnessAccount(env, home) : { status: 'missing' }; }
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
