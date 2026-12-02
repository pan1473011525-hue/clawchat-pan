import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from './store.js';

// 微信总管只根据应用提供的文本和图片作判断。运行器不得替它读取项目、调用工具或复用群会话。
export const isManagerPlanner = (room) => room?.managerPlanner === true;
function plannerDir(leaf) {
  let dir = fs.realpathSync(DATA_DIR);
  for (const part of ['manager-bot', 'planner', leaf]) {
    dir = path.join(dir, part);
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('总管专用目录无效');
  }
  return dir;
}

export function preparePlannerRoom(room) {
  const cwd = plannerDir('workspace');
  return { ...room, cwd, permission: 'readonly', fast: { gpt: false } };
}

export const PLANNER_CODEX_CONFIG = {
  'features.shell_tool': false, 'features.view_image': false, 'features.multi_agent': false,
  'features.apps': false, 'features.plugins': false, 'features.remote_plugin': false,
  'features.memories': false, 'features.hooks': false, 'features.goals': false,
  'features.browser_use': false, 'features.browser_use_external': false, 'features.computer_use': false,
  'features.code_mode': false, 'features.code_mode_host': false, 'features.code_mode_only': false,
  'features.request_permissions_tool': false, 'features.skill_search': false,
  'web_search': 'disabled', 'project_doc_max_bytes': 0,
  'skills.bundled.enabled': false, 'skills.include_instructions': false,
};
// -c 接受 TOML 值；嵌套对象不能用 JSON 的冒号，否则 CLI 会把它当字符串而不是权限表。
export function codexConfigLiteral(value) {
  if (Array.isArray(value)) return `[${value.map(codexConfigLiteral).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}=${codexConfigLiteral(v)}`).join(',')}}`;
  return JSON.stringify(value);
}

// Codex 的空 MCP 表与现有配置合并。总管使用独立目录，只导入订阅认证。
export function plannerCodexEnv(room, env) {
  if (!isManagerPlanner(room)) return env;
  const home = plannerDir('codex');
  fs.rmSync(path.join(home, 'config.toml'), { force: true });
  const source = path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json');
  const target = path.join(home, 'auth.json');
  if (!fs.existsSync(target) && fs.existsSync(source)) {
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(target, 0o600);
  }
  return { ...env, CODEX_HOME: home };
}

export function plannerFeaturesSupported(output) {
  const known = new Set(String(output).split('\n').map((line) => line.trim().split(/\s+/)[0]));
  return Object.keys(PLANNER_CODEX_CONFIG).filter((key) => key.startsWith('features.')).every((key) => known.has(key.slice(9)));
}
