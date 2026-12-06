import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_DIR } from './store.js';
import { agentLab } from './build-profile.js';

// 微信总管只根据应用提供的文本和图片作判断。运行器不得替它读取项目、调用工具或复用群会话。
export const isManagerPlanner = (room) => room?.managerPlanner === true;
function isolatedDir(...parts) {
  let dir = fs.realpathSync(DATA_DIR);
  for (const part of parts) {
    dir = path.join(dir, part);
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('总管专用目录无效');
  }
  return dir;
}

export function preparePlannerRoom(room) {
  const cwd = isolatedDir('manager-bot', 'planner', 'workspace');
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

// 每次启动都取当前登录。只有本机 Codex 可以轮换刷新凭据，副本只用来发起请求。
function syncLogin(sourceHome, home) {
  if (fs.existsSync(sourceHome) && fs.realpathSync(sourceHome) === home) throw new Error('总管专用目录无效');
  const target = path.join(home, 'auth.json');
  let auth;
  try {
    auth = JSON.parse(fs.readFileSync(path.join(sourceHome, 'auth.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    fs.rmSync(target, { force: true });
    if (err instanceof SyntaxError) throw new Error('Codex 登录文件无效');
    return;
  }
  if (auth?.tokens?.refresh_token) auth.tokens.refresh_token = '';
  if (agentLab && auth?.OPENAI_API_KEY) delete auth.OPENAI_API_KEY;
  // 同目录原子替换，避免并发读到半份文件，也不沿旧副本的软链接写入。
  const tmp = path.join(home, '.auth-' + randomUUID());
  try {
    fs.writeFileSync(tmp, JSON.stringify(auth), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// Codex 的空 MCP 表与现有配置合并。总管使用独立目录，只导入订阅认证。
export function plannerCodexEnv(room, env) {
  const planner = isManagerPlanner(room);
  if (!planner && !agentLab) return env;
  const home = planner ? isolatedDir('manager-bot', 'planner', 'codex') : isolatedDir('codex');
  syncLogin(env.CODEX_HOME || path.join(os.homedir(), '.codex'), home);
  if (planner) fs.rmSync(path.join(home, 'config.toml'), { force: true });
  const isolated = { ...env, CODEX_HOME: home };
  // 隔离实测走本机订阅，不把环境里的 API 密钥或自定义转发地址带进测试项目。
  if (agentLab) {
    for (const key of Object.keys(isolated)) {
      if (/^(?:OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL)$/i.test(key)) delete isolated[key];
    }
  }
  return isolated;
}

export function plannerFeaturesSupported(output) {
  const known = new Set(String(output).split('\n').map((line) => line.trim().split(/\s+/)[0]));
  return Object.keys(PLANNER_CODEX_CONFIG).filter((key) => key.startsWith('features.')).every((key) => known.has(key.slice(9)));
}
