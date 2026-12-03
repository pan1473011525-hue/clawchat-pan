import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureAcp, runAcp } from './acp.js';
import { tr } from './i18n.js';

export const DOUBAO_AGENT = {
  id: 'doubao',
  name: '豆包',
  label: '豆包',
  fullName: '豆包（本机 Doubao CLI）',
  engine: 'doubao',
};

const versionParts = text => /\b(\d+)\.(\d+)\.(\d+)(?:-[\w.-]+)?\b/.exec(text);
const modelId = id => typeof id === 'string' && /^[\w.:@/-]{1,80}$/.test(id);

export async function detectDoubao({ which, run }) {
  const bin = which('doubao');
  const empty = { path: bin, ok: false, models: [] };
  if (!bin) return empty;
  const result = await run(bin, ['--version'], 6000);
  const version = result.ok && versionParts(result.stdout);
  if (!version) return { ...empty, error: tr('已找到豆包 CLI，但未能启动') };
  const checked = { ...empty, version: version[0] };
  const [, major, minor] = version;
  if (+major < 2 || (+major === 2 && +minor < 38)) {
    return { ...checked, needsUpdate: true, error: tr('豆包 CLI 版本太旧，请更新到 2.38 或更新版本') };
  }

  const auth = await run(bin, ['auth', 'status'], 10000);
  if (!auth.ok) {
    if (auth.error?.code === 4 || /login_required|not logged in|请先登录/i.test(auth.stdout + auth.stderr)) {
      return { ...checked, loggedIn: false };
    }
    return { ...checked, error: tr('暂时读不到豆包 CLI 状态，请检查网络后重试') };
  }

  const catalog = await run(bin, ['model', 'list', '--output-format', 'json'], 12000);
  const models = [];
  let preferred;
  if (catalog.ok) {
    try {
      const listed = JSON.parse(catalog.stdout)?.result?.models;
      const ids = new Set();
      for (const row of Array.isArray(listed) ? listed : []) {
        if (!modelId(row?.id) || ids.has(row.id)) continue;
        ids.add(row.id);
        const efforts = Array.isArray(row.efforts) ? [...new Set(row.efforts.filter(modelId))] : [];
        const model = {
          id: row.id, name: String(row.name || row.id).slice(0, 120),
          efforts, effortsKnown: Array.isArray(row.efforts),
          defaultEffort: efforts.includes(row.default_effort) ? row.default_effort : '',
        };
        models.push(model);
        if (row.is_default === true && !preferred) preferred = model;
      }
    } catch {}
  }
  return {
    ...checked, ok: true, loggedIn: true, models,
    defaultModel: preferred?.id || '', defaultLabel: preferred?.name || '', defaultEffort: preferred?.defaultEffort || '',
  };
}

function loginDataRoots() {
  if (process.platform === 'darwin') return [path.join(os.homedir(), 'Library', 'Application Support')];
  if (process.platform === 'win32') return [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean);
  return [process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')];
}

// 官方非交互登录通过 QR_IMAGE 报出本次生成的 PNG。
export function doubaoLoginQr(output, directory, startedAt = 0, dataRoots = loginDataRoots(), platform = process.platform) {
  const file = /^QR_IMAGE=([^\r\n]+[/\\]qrcode\.png)\r?$/m.exec(output)?.[1];
  if (!file || !path.isAbsolute(file)) return '';
  try {
    const root = fs.realpathSync(directory);
    const target = fs.realpathSync(file);
    const relative = path.relative(root, target);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      // Mac 的 CLI 也会在系统临时目录中用 Chromium 创建扫码目录，不采用子进程的 TMPDIR。
      const parent = path.dirname(target);
      const chromium = platform === 'darwin' && path.dirname(parent) === path.dirname(root)
        && /^org\.chromium\.Chromium\.scoped_dir\.[\da-z]+$/i.test(path.basename(parent))
        && path.basename(target) === 'qrcode.png' && fs.statSync(parent).uid === process.getuid?.();
      // 独立扫码可能由 CLI 自己的应用数据目录生成。
      const official = chromium || dataRoots.some(dir => {
        try {
          return target === path.join(fs.realpathSync(dir), 'doubao_cli', 'doubao-cli-pc-login-display', 'qrcode.png');
        } catch { return false; }
      });
      if (!official) return '';
    }
    const info = fs.statSync(target);
    if (!info.isFile() || info.size < 24 || info.size > 1024 * 1024 || info.mtimeMs + 2_000 < startedAt) return '';
    const png = fs.readFileSync(target);
    if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      || png.toString('ascii', 12, 16) !== 'IHDR' || png.length < 24) return '';
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
    if (width < 21 || width !== height || width > 2048) return '';
    return 'data:image/png;base64,' + png.toString('base64');
  } catch { return ''; }
}

export function runDoubao(opts, { which, spawnJsonl }) {
  const bin = which('doubao');
  if (!bin) return {
    done: Promise.resolve({ ok: false, missing: 'doubao', error: tr('找不到豆包 CLI，请在「设置 → 程序与模型」安装') }),
    kill() {},
  };
  const { room, side } = opts;
  const readonly = side || room.permission === 'readonly';
  const mode = readonly ? 'plan' : room.permission === 'full' ? 'bypass_permissions' : 'default';
  const name = DOUBAO_AGENT.name;
  return runAcp({ ...opts, session: side ? null : opts.session, ...(readonly && { onApproval: undefined }) }, {
    bin, args: ['acp', 'serve'], spawnJsonl, prefix: 'doubao:', name,
    resumeMethod: 'session/load',
    configure: async (state, call) => {
      const modeError = () => new Error(tr('豆包 CLI 未能应用当前聊天的权限模式'));
      if (state?.modes?.currentModeId !== mode) {
        const modes = state?.modes?.availableModes;
        if (Array.isArray(modes) && !modes.some(option => option.id === mode)) throw modeError();
        const answer = await call('session/set_mode', { modeId: mode });
        const applied = answer?.modes?.currentModeId || answer?.currentModeId;
        if (applied && applied !== mode) throw modeError();
      }
      return configureAcp(state, params => call('session/set_config_option', params), {
        name, model: room.models?.doubao, effort: room.efforts?.doubao,
        requireConfig: true, effortConfigId: 'effort',
      });
    },
  });
}
