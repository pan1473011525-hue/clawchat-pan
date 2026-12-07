import fs from 'node:fs';
import path from 'node:path';
import { runAcp } from './acp.js';
import { DATA_DIR } from './store.js';
import { tr } from './i18n.js';
import { recordWorkBuddyTurnCredits } from './usage.js';
import { workspaceRoots } from './workspaces.js';

export const WORKBUDDY_AGENT = {
  id: 'workbuddy',
  name: 'WorkBuddy',
  label: 'WorkBuddy',
  fullName: 'WorkBuddy（腾讯 WorkBuddy Code）',
  engine: 'workbuddy',
  note: '通过腾讯 WorkBuddy Code CLI 工作。按 ClawChat 给出的当前成员名汇报，实际模型以本轮配置和客户端显示为准。' +
    '你收到的群聊消息、私聊和附件由 ClawChat 转交。需要同事接力时按下方的群聊规则点名，涉及目录或工具授权时使用本轮的权限请求。',
};

const name = WORKBUDDY_AGENT.name;
const env = { CODEBUDDY_DISABLE_CRON: '1', CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS: '1' };
const creditKey = 'codebuddy.ai/requestCredits';
const requestKey = 'codebuddy.ai/requestId';
const responseModelKey = 'codebuddy.ai/responseModelId';
const effortValue = (id) => id === 'disabled' ? 'none' : id;
const cliEffort = (id) => id === 'none' ? 'disabled' : id;
const validId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9_.:/-]{0,79}$/i.test(id);
const option = (state, category) => state?.configOptions?.find((item) => item?.category === category || item?.id === category);
const choices = (setting) => setting?.options?.flatMap((item) => item?.options || [item]) || [];

function effortChoices(thinking) {
  return [...new Set(thinking.filter((item) => validId(item?.value)).map((item) => effortValue(item.value)))];
}

// 默认值和模型能力都以当前 CLI 目录为准，模型 ID 与界面显示名称分开保存。
export function workBuddyModels(state) {
  const picker = option(state, 'model');
  const current = picker?.currentValue || state?.models?.currentModelId || '';
  const metadata = new Map((state?.models?.availableModels || []).map((item) => [item.modelId, item]));
  const listed = choices(picker);
  const thinking = option(state, 'thought_level');
  const models = (listed.length ? listed : [...metadata.values()].map((item) => ({ ...item, value: item.modelId })))
    .filter((item) => validId(item?.value))
    .map((item) => {
      const id = item.value;
      const info = metadata.get(id)?._meta;
      const efforts = id === current && thinking ? effortChoices(choices(thinking)) : effortChoices(info?.effortOptions || []);
      if (info?.supportsReasoning === false) efforts.length = 0;
      return {
        id, name: String(item.name || id).slice(0, 120), description: String(item.description || '').slice(0, 300),
        efforts,
        ...(info?.supportsReasoning === false || Array.isArray(info?.effortOptions) || id === current && thinking ? { effortsKnown: true } : {}),
        ...(id === current && efforts.includes(effortValue(thinking?.currentValue)) && { defaultEffort: effortValue(thinking.currentValue) }),
        ...(typeof info?.supportsImages === 'boolean' && { vision: info.supportsImages }),
      };
    });
  const defaultModel = validId(current) ? current : '';
  const model = models.find((item) => item.id === defaultModel);
  return { models, defaultModel, defaultLabel: model?.name || defaultModel, defaultEffort: model?.defaultEffort || '' };
}

function workBuddyArgs(room, side, inspect) {
  const readOnly = inspect || side || room.permission === 'readonly';
  const full = !readOnly && room.permission === 'full';
  const mode = readOnly ? 'dontAsk' : full ? 'bypassPermissions' : 'acceptEdits';
  const args = ['--acp', '--permission-mode', mode];
  if (!full) {
    const additionalDirectories = !readOnly ? workspaceRoots(room).filter((dir) => dir !== room.cwd) : [];
    args.push('--strict-mcp-config', '--setting-sources', inspect ? 'user' : '', '--settings', JSON.stringify({
      disableAllHooks: true,
      permissions: { disableBypassPermissionsMode: 'disable', additionalDirectories },
      ...(!readOnly && { sandbox: { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false } }),
    }));
  }
  if (readOnly) args.push('--tools', inspect || room.literalOnly ? '' : 'Read,Glob,Grep');
  if (inspect || side) args.push('--no-session-persistence');
  return { args, mode };
}

let cachedCatalog;
export async function detectWorkBuddy({ which, run, spawnJsonl }) {
  const bin = which('codebuddy');
  const empty = { path: bin, ok: false, models: [] };
  if (!bin) { cachedCatalog = null; return empty; }
  const checked = await run(bin, ['--version'], 5000);
  const version = checked.ok ? checked.stdout.trim().split(/\r?\n/, 1)[0] : '';
  if (!version) { cachedCatalog = null; return empty; }
  const cwd = path.join(DATA_DIR, 'workbuddy', 'probe');
  try {
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const room = { cwd, permission: 'readonly' };
    const { args } = workBuddyArgs(room, false, true);
    const result = await runAcp({ room }, { bin, args, spawnJsonl, name, env, inspect: true, openTimeout: 10000 }).done;
    if (result.ok) {
      cachedCatalog = { path: bin, version, ok: true, loggedIn: true, ...workBuddyModels(result.open) };
      return cachedCatalog;
    }
    if (result.errorCode === -32000 || /authentication required|not logged in|login required|请登录/i.test(result.error || '')) {
      cachedCatalog = null;
      return { ...empty, version, loggedIn: false };
    }
  } catch {}
  // 短暂离线时保留同版本上一次可用的目录，显式登出会清除。
  if (cachedCatalog?.path === bin && cachedCatalog.version === version) return cachedCatalog;
  cachedCatalog = null;
  return { ...empty, version, loggedIn: null, error: tr('暂时读不到 WorkBuddy 模型，请确认网络后重试。') };
}

// 只接收官方认证通知中的 HTTPS 跳转；登录结果和凭据交给 CLI 自己保存。
const loginDomains = ['codebuddy.cn', 'workbuddy.cn', 'codebuddy.ai', 'workbuddy.ai', 'copilot.tencent.com'];
function workBuddyLoginUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 8192) return '';
  try {
    const url = new URL(raw);
    const official = loginDomains.some((domain) => url.hostname === domain || url.hostname.endsWith('.' + domain));
    return url.protocol === 'https:' && official && !url.port && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function beginWorkBuddyLogin({ bin, spawnJsonl, startTimeout = 25000, authTimeout = 5 * 60 * 1000 }) {
  const cwd = path.join(DATA_DIR, 'workbuddy', 'probe');
  try {
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
  } catch {
    const done = Promise.resolve({ ok: false, done: true, error: tr('无法准备 WorkBuddy 登录，请检查 ClawChat 数据目录') });
    return { ready: done, done, kill: () => true };
  }
  const room = { cwd, permission: 'readonly' };
  const { args } = workBuddyArgs(room, false, true);
  const { promise: ready, resolve: announce } = Promise.withResolvers();
  let authorizing = false;
  let link = '';
  let stopped = false;
  let error = '';
  const client = runAcp({ room }, {
    bin, args, spawnJsonl, name, env,
    async authenticate(initialized, call) {
      // 直接调用 authenticate 会先退出原账号。检查登录状态，只处理尚未登录的情况。
      const account = await call('_codebuddy.ai/getUserInfo', {}, 10000);
      if (!account || typeof account !== 'object' || Array.isArray(account)) throw new Error('invalid WorkBuddy login status');
      if (account.userInfo) return;
      if (!initialized.authMethods?.some((method) => method.id === 'internal')) {
        error = tr('此版本不支持在 ClawChat 登录 WorkBuddy，请先更新 WorkBuddy Code CLI');
        throw new Error('WorkBuddy authentication method unavailable');
      }
      authorizing = true;
      await call('authenticate', { methodId: 'internal' }, authTimeout);
    },
    onNotification(event) {
      if (stopped || !authorizing || link || event.method !== '_codebuddy.ai/authUrl') return;
      link = workBuddyLoginUrl(event.params?.authUrl);
      if (!link) {
        error = tr('WorkBuddy 未返回有效的官方登录地址');
        client.kill();
        return;
      }
      clearTimeout(deadline);
      announce({ ok: true, url: link });
    },
  });
  const deadline = setTimeout(() => {
    error = tr('WorkBuddy 登录页未就绪，请检查网络后重试');
    stopped = true;
    announce({ ok: false, done: true, error });
    client.kill();
  }, startTimeout);
  deadline.unref();
  const done = client.done.then((result) => {
    clearTimeout(deadline);
    const ok = result.ok && !stopped;
    const final = { ok, done: true, ...(ok ? {} : { error: error || tr('WorkBuddy 登录未完成，请重新点击登录') }) };
    announce(final);
    return final;
  });
  return { ready, done, kill() {
    stopped = true;
    clearTimeout(deadline);
    return client.kill();
  } };
}

async function configureWorkBuddy(state, call, { mode, model, effort, catalog, resumed }) {
  let options = state?.configOptions || [];
  const find = (category) => option({ configOptions: options }, category);
  async function select(setting, value, error) {
    if (setting?.currentValue === value) return;
    if (!choices(setting).some((item) => item?.value === value)) throw new Error(error);
    const updated = await call('session/set_config_option', { configId: setting.id, value });
    options = updated?.configOptions || options;
    if (options.find((item) => item.id === setting.id)?.currentValue !== value) throw new Error(error);
  }

  const permissions = find('mode');
  if (permissions) await select(permissions, mode, tr('WorkBuddy 未能应用当前聊天的权限模式'));
  else if (state?.modes?.currentModeId && state.modes.currentModeId !== mode) {
    await call('session/set_mode', { modeId: mode });
  } else if (!state?.modes?.currentModeId && resumed) {
    throw new Error(tr('WorkBuddy 未能应用当前聊天的权限模式'));
  }

  const modelError = tr('WorkBuddy 未能应用所选模型或思考强度');
  const target = model || ((mode !== 'bypassPermissions' || resumed) ? catalog?.defaultModel : '');
  if (target) {
    const picker = find('model');
    if (picker) await select(picker, target, modelError);
    else if (state?.models?.currentModelId !== target) {
      if (!state?.models?.availableModels?.some((item) => item.modelId === target)) throw new Error(modelError);
      await call('session/set_model', { modelId: target });
    }
  }
  const modelId = find('model')?.currentValue || target || state?.models?.currentModelId;
  const modelInfo = state?.models?.availableModels?.find((item) => item.modelId === modelId)?._meta;
  const thinking = find('thought_level');
  const isCatalogDefault = modelId === catalog?.defaultModel;
  const defaultEffort = (isCatalogDefault && catalog?.defaultEffort) || (resumed ? 'enabled' : '');
  const useDefaultEffort = resumed || (mode !== 'bypassPermissions' && isCatalogDefault);
  const targetEffort = effort || (useDefaultEffort && choices(thinking).some((item) => item?.value === cliEffort(defaultEffort)) ? defaultEffort : '');
  if (targetEffort && modelInfo?.supportsReasoning !== false) await select(thinking, cliEffort(targetEffort), modelError);
  else if (effort) throw new Error(modelError);
  return { requested: { model: target, effort: targetEffort }, reportedModel: find('model')?.currentValue || (!target || target === state?.models?.currentModelId ? state?.models?.currentModelId : null),
    reportedEffort: effortValue(find('thought_level')?.currentValue), model: modelId, effort: modelInfo?.supportsReasoning === false ? '' : effortValue(find('thought_level')?.currentValue || effort), vision: modelInfo?.supportsImages };
}

function observeWorkBuddyTurn() {
  let responseModel;
  const cumulative = new Map();
  let unassigned = null;
  return {
    update(update) {
      const modelId = update._meta?.[responseModelKey];
      if (update.sessionUpdate === 'agent_message_chunk' && validId(modelId)) responseModel = modelId;
      if (update.sessionUpdate !== 'usage_update' || update.cost?.currency !== '') return;
      const amount = update.cost.amount;
      if (!Number.isFinite(amount) || amount < 0) return;
      const request = update._meta?.[requestKey];
      if (typeof request !== 'string' || !request) {
        unassigned = (unassigned ?? 0) + amount;
        return;
      }
      const total = update._meta?.[creditKey]?.[request];
      cumulative.set(request, Number.isFinite(total) && total >= 0 ? total : (cumulative.get(request) || 0) + amount);
    },
    finish(result) {
      if (cumulative.size || unassigned !== null) {
        recordWorkBuddyTurnCredits([...cumulative.values()].reduce((sum, n) => sum + n, unassigned ?? 0));
      }
      const modelId = result?._meta?.[responseModelKey];
      return validId(modelId) ? modelId : responseModel;
    },
  };
}

export function runWorkBuddy(opts, { which, spawnJsonl }) {
  const bin = which('codebuddy');
  if (!bin) return {
    done: Promise.resolve({ ok: false, error: tr('找不到 WorkBuddy Code CLI，请在「设置 → 程序与模型」安装'), missing: 'workbuddy' }),
    kill() {},
  };
  const { room, side } = opts;
  const { args, mode } = workBuddyArgs(room, side, false);
  return runAcp({ ...opts, ...(mode === 'dontAsk' && { onApproval: undefined }) }, {
    bin, args, spawnJsonl, name, env, prefix: 'workbuddy:',
    configure: (state, call) => configureWorkBuddy(state, call, {
      mode, model: room.models?.workbuddy, effort: room.efforts?.workbuddy,
      catalog: cachedCatalog?.path === bin ? cachedCatalog : null, resumed: !!opts.session && !side,
    }),
    observeTurn: observeWorkBuddyTurn,
  });
}
