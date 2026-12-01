import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const data = process.argv[2] || process.env.CLAWCHAT_HOME;
if (!data) throw new Error('请传入当前 ClawChat 的绝对数据目录');
const dataDir = fs.realpathSync(data);
const queue = path.join(dataDir, 'desktop-harness');
const code = fs.readFileSync(fileURLToPath(new URL('../integrations/harness/workspace-sync.mjs', import.meta.url)));
const version = createHash('sha256').update(code).digest('hex').slice(0, 16);
const plugins = path.join(dataDir, 'desktop-harness-plugins');
const plugin = path.join(plugins, `workspace-sync-${version}.mjs`);
const profile = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'profiles', 'desktop', 'cordis.patch.yml');
const info = fs.lstatSync(profile);
if (!info.isFile() || info.nlink !== 1) throw new Error('Harness 桌面配置不是独立文件');
const original = fs.readFileSync(profile, 'utf8');
const instance = createHash('sha256').update(dataDir).digest('hex').slice(0, 16);
const legacyStart = '# BEGIN ClawChat workspace sync';
const legacyEnd = '# END ClawChat workspace sync';
const start = `${legacyStart} ${instance}`;
const end = `${legacyEnd} ${instance}`;
const stanza = [
  start,
  '- insert:',
  `    - id: clawchat-workspace-sync-${instance}`,
  `      name: ${JSON.stringify(plugin)}`,
  '      config:',
  `        queueDir: ${JSON.stringify(queue)}`,
  end,
].join('\n');
let from = original.indexOf(start + '\n');
let until = original.indexOf(end + '\n');
let endLength = end.length;
if (from < 0 && until < 0) {
  const oldFrom = original.indexOf(legacyStart + '\n');
  const oldUntil = original.indexOf(legacyEnd + '\n');
  if (oldFrom >= 0 && oldUntil < oldFrom) throw new Error('旧的 ClawChat 同步配置缺少结束标记');
  if (oldFrom >= 0 && original.slice(oldFrom, oldUntil).includes(`\n        queueDir: ${JSON.stringify(queue)}\n`)) {
    from = oldFrom;
    until = oldUntil;
    endLength = legacyEnd.length;
  }
}
let updated;
if (from >= 0 || until >= 0) {
  if (from < 0 || until <= from) throw new Error('旧的 ClawChat 同步配置缺少结束标记');
  updated = original.slice(0, from) + stanza + original.slice(until + endLength);
} else {
  const lines = original.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#'));
  const empty = lines.length === 1 && lines[0].trim() === '[]';
  if (lines.length && !empty && !lines[0].startsWith('- ')) throw new Error('Harness 桌面配置不是可追加的 YAML 列表');
  const body = empty ? original.replace(/^\s*\[\]\s*$/m, '') : original;
  updated = `${body.trimEnd()}\n\n${stanza}\n`;
}
if (updated !== original) {
  fs.mkdirSync(plugins, { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(plugin, code, { flag: 'wx', mode: 0o600 }); }
  catch (err) {
    if (err.code !== 'EEXIST' || !fs.readFileSync(plugin).equals(code)) throw err;
  }
  const tmp = path.join(path.dirname(profile), `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, updated, { flag: 'wx', mode: info.mode & 0o777 });
    if (fs.readFileSync(profile, 'utf8') !== original) throw new Error('Harness 桌面配置已被其他程序更新，请重试');
    fs.renameSync(tmp, profile);
  } finally { fs.rmSync(tmp, { force: true }); }
}
console.log(queue);
