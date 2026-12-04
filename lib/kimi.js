import fs from 'node:fs';
import path from 'node:path';
import { configureAcp, runAcp } from './acp.js';
import { tr } from './i18n.js';
import { DATA_DIR } from './store.js';

export const KIMI_AGENT = {
  id: 'kimi', name: 'Kimi', label: 'Kimi', fullName: 'Kimi（本机 Kimi Code CLI）', engine: 'kimi',
};

const name = KIMI_AGENT.name;
const args = ['acp'];
const acpEnv = { KIMI_DISABLE_CRON: '1' };
const loginError = () => tr('请在「设置 → 程序与模型」登录 Kimi 账号');
const gitBashError = () => tr('Kimi Code CLI 需要 Git for Windows，请安装后再刷新');
const versionOf = text => /\b\d+\.\d+\.\d+(?:-[\w.-]+)?\b/.exec(text || '')?.[0];
const modelId = value => typeof value === 'string' && /^[\w.:@/-]{1,80}$/.test(value);
const setting = (state, category, id = category) => state?.configOptions?.find(option => option.category === category || option.id === id);
const choices = option => option?.options?.flatMap(item => item.options || [item]) || [];
let catalog;

function runKimiAcp(opts, { spawnJsonl, ...settings }) {
  let gitBashMissing = false;
  const handle = runAcp(opts, {
    ...settings,
    spawnJsonl: (bin, argv, processOptions) => spawnJsonl(bin, argv, {
      ...processOptions,
      onStderr(output) {
        // 原生 CLI 会在异常堆栈开头报告缺少 Git Bash，最后一行通常只有 Node 版本。
        gitBashMissing ||= /shell\.git_bash_not_found|Git Bash (?:was )?not found/i.test(output);
      },
    }),
  });
  const done = handle.done.then(result => !result.ok && gitBashMissing && result.error !== tr('已停止')
    ? { ...result, error: gitBashError(), gitBashMissing: true } : result);
  return { ...handle, done };
}

export function kimiDeviceLogin(output) {
  const clean = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  const link = /^Opening browser for Kimi device login:\s+(https:\/\/[^\s<>]+)[ \t]*\r?$/m.exec(clean)?.[1];
  if (!link) return null;
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !['kimi.com', 'www.kimi.com', 'auth.kimi.com', 'kimi.ai', 'www.kimi.ai', 'auth.kimi.ai'].includes(url.hostname)) return null;
    const code = /\benter code:[ \t]+([A-Z0-9]+(?:-[A-Z0-9]+)*)[ \t]*\r?$/mi.exec(clean)?.[1] || url.searchParams.get('user_code');
    if (!code || !/^[A-Z0-9-]{4,20}$/i.test(code)) return null;
    return { url: url.href, code };
  } catch { return null; }
}

function kimiModels(open, fresh) {
  const model = setting(open, 'model');
  const thinking = setting(open, 'thought_level', 'thinking');
  const current = modelId(model?.currentValue) ? model.currentValue : '';
  const efforts = [...new Set(choices(thinking).map(item => item.value).filter(modelId))];
  const defaultEffort = efforts.includes(thinking?.currentValue) ? thinking.currentValue : '';
  const models = choices(model).filter(item => modelId(item.value)).map(item => ({
    id: item.value, name: String(item.name || item.value).slice(0, 120), description: String(item.description || '').slice(0, 300),
    ...(item.value === current && { efforts, effortsKnown: true, defaultEffort }),
  }));
  return fresh ? { models, defaultModel: current, defaultLabel: models.find(item => item.id === current)?.name || current, defaultEffort } : { models };
}

export async function detectKimi({ which, run, spawnJsonl }) {
  const bin = which('kimi');
  const empty = { path: bin, ok: false, models: [] };
  if (!bin) return empty;
  const checked = await run(bin, ['--version'], 8000);
  const version = checked.ok && versionOf(checked.stdout);
  if (!version) return { ...empty, error: tr('已找到 Kimi Code CLI，但未能启动') };
  const found = { ...empty, version };
  const cwd = path.join(DATA_DIR, 'kimi', 'probe');
  try { fs.mkdirSync(cwd, { recursive: true, mode: 0o700 }); }
  catch { return { ...found, error: tr('无法准备 Kimi Code CLI，请检查 ClawChat 数据目录') }; }

  let incompatible = false;
  const result = await runKimiAcp({ room: { cwd } }, {
    bin, args, spawnJsonl, name, inspect: true, env: acpEnv,
    async authenticate(initialized, call) {
      incompatible = !initialized.authMethods?.some(method => method.id === 'login' && method.type === 'terminal');
      if (incompatible) throw new Error(tr('请更新 Kimi Code CLI 后再连接'));
      // 只查认证。新建或关闭探测会话会触发用户在 CLI 中配置的会话钩子。
      await call('authenticate', { methodId: 'login' }, 8000);
    },
  }).done;
  const listed = catalog?.bin === bin && catalog.version === version ? catalog.models : null;
  if (result.ok) return { ...found, ...listed, ok: true, loggedIn: true };
  if (result.gitBashMissing) return { ...found, error: result.error };
  if (result.errorCode === -32000) {
    if (catalog?.bin === bin) catalog = undefined;
    return { ...found, loggedIn: false };
  }
  if (incompatible || result.acpUnavailable) return { ...found, needsUpdate: true, error: tr('请更新 Kimi Code CLI 后再连接') };
  if (/git bash|git for windows|KIMI_SHELL_PATH/i.test(result.error || '')) {
    return { ...found, error: gitBashError() };
  }
  return { ...found, loggedIn: null, error: tr('暂时读不到 Kimi Code CLI 状态，请检查网络后重试') };
}

export function runKimi(opts, { which, spawnJsonl }) {
  const bin = which('kimi');
  if (!bin) return {
    done: Promise.resolve({ ok: false, missing: 'kimi', error: tr('找不到 Kimi Code CLI，请在「设置 → 程序与模型」安装') }),
    kill() {},
  };
  const { room, side } = opts;
  const readonly = side || room.permission === 'readonly';
  const mode = readonly ? 'plan' : room.permission === 'full' ? 'auto' : 'default';
  let version;
  return runKimiAcp({ ...opts, session: side ? null : opts.session, ...(readonly && { onApproval: undefined }) }, {
    bin, args, spawnJsonl, prefix: 'kimi:', name, authRequiredMessage: loginError(),
    denyTerminal: readonly, env: acpEnv,
    onInitialize(initialized) {
      version = versionOf(initialized.agentInfo?.version);
      if (!readonly) return;
      // 0.32 起 Bash 才交给 ACP 客户端执行，ClawChat 才能在只读时直接拒绝。
      const [major, minor] = (version || '0.0.0').split('.').map(Number);
      if (major === 0 && minor < 32) throw new Error(tr('Kimi 需要 0.32 或更新的 CLI 才能在只读聊天中使用'));
    },
    async configure(state, call) {
      if (!side && (!opts.session || catalog?.bin !== bin || catalog.version !== version)) {
        const models = kimiModels(state, !opts.session);
        if (models.models.length) catalog = { bin, version, models };
      }
      const config = setting(state, 'mode');
      const modeError = () => new Error(tr('Kimi Code CLI 未能应用当前聊天的权限模式'));
      if ((config?.currentValue || state?.modes?.currentModeId) !== mode) {
        if (config) {
          if (!choices(config).some(item => item.value === mode)) throw modeError();
          state = await call('session/set_config_option', { configId: config.id, value: mode });
          if (setting(state, 'mode')?.currentValue !== mode) throw modeError();
        } else {
          if (!state?.modes?.availableModes?.some(item => item.id === mode)) throw modeError();
          await call('session/set_mode', { modeId: mode });
        }
      }
      return configureAcp(state, params => call('session/set_config_option', params), {
        name, model: room.models?.kimi, effort: room.efforts?.kimi, requireConfig: true, effortConfigId: 'thinking',
      });
    },
  });
}
