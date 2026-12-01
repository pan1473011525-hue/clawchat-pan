import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DATA_DIR = 'antigravity';
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function storage(session) {
  const id = /^agy:(.*)$/.exec(session)?.[1] || '';
  if (process.platform !== 'darwin' || !ID.test(id)) return null;
  const home = os.homedir();
  if (!['/Applications', path.join(home, 'Applications')].some((dir) =>
    fs.existsSync(path.join(dir, 'Antigravity.app', 'Contents', 'Resources', 'bin', 'language_server')))) return null;
  const gemini = path.join(home, '.gemini');
  const desktop = path.join(gemini, APP_DATA_DIR);
  if (!fs.existsSync(path.join(desktop, 'conversations'))) return null;
  return { id, cli: path.join(gemini, 'antigravity-cli'), desktop, projects: path.join(gemini, 'config', 'projects') };
}

export function antigravityDesktopArgs(session) {
  const dirs = storage(session);
  return dirs && fs.existsSync(path.join(dirs.desktop, 'conversations', `${dirs.id}.db`))
    ? ['--app-data-dir', APP_DATA_DIR] : [];
}

function readVarint(bytes, state) {
  let value = 0n;
  for (let shift = 0n; shift < 70n && state.offset < bytes.length; shift += 7n) {
    const byte = bytes[state.offset++];
    value |= BigInt(byte & 127) << shift;
    if (byte < 128) return value;
  }
  throw new Error('Antigravity 会话元数据不完整');
}

function encodeVarint(value) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value & 127) | 128);
    value = Math.floor(value / 128);
  }
  return Buffer.from([...bytes, value]);
}

// Antigravity 的 SQLite 轨迹元数据是 Protobuf。保留字段的原始字节，只替换已验证的项目字段。
export function antigravityProjectMetadata(metadata, cwd, projectId) {
  const bytes = Buffer.from(metadata);
  const state = { offset: 0 };
  let workspace = false;
  let project;
  while (state.offset < bytes.length) {
    const start = state.offset;
    const tag = Number(readVarint(bytes, state));
    const field = tag >> 3;
    const type = tag & 7;
    if (!field) throw new Error('无法识别 Antigravity 会话元数据');
    if (type === 0) readVarint(bytes, state);
    else if (type === 1 || type === 5) state.offset += type === 1 ? 8 : 4;
    else if (type === 2) {
      const size = Number(readVarint(bytes, state));
      const value = bytes.subarray(state.offset, state.offset + size);
      state.offset += size;
      if (field === 7 && !workspace) {
        try { workspace = fs.realpathSync(fileURLToPath(value.toString())) === cwd; } catch {}
      }
      if (field === 18) {
        const id = value.toString();
        if (project || (id !== 'default-cli-project' && !ID.test(id))) throw new Error('无法识别 Antigravity 会话的原项目');
        project = { id, start, end: state.offset };
      }
    } else throw new Error('Antigravity 轨迹使用了未知字段格式');
    if (state.offset > bytes.length) throw new Error('Antigravity 会话元数据不完整');
  }
  if (!workspace || !project) throw new Error('Antigravity 会话的工作目录或项目无法验证');
  if (!projectId || project.id === projectId) return { current: project.id, bytes };
  const replacement = Buffer.from(projectId);
  return { current: project.id, bytes: Buffer.concat([
    bytes.subarray(0, project.start), encodeVarint((18 << 3) | 2), encodeVarint(replacement.length), replacement,
    bytes.subarray(project.end),
  ]) };
}

function desktopProject(directory, root, previousId) {
  const projects = [];
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith('.json')) continue;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
      if (!ID.test(record.id) || name !== `${record.id}.json` || record.isWorkspaceOnly
        || !record.projectResources?.resources?.length) continue;
      const roots = record.projectResources.resources.map((resource) => {
        try { return fs.realpathSync(fileURLToPath(resource.folderUri)); } catch { return null; }
      });
      if (roots.includes(root)) projects.push({ id: record.id, exact: roots.length === 1 });
    } catch {}
  }
  const existing = projects.find((item) => item.id === previousId) || projects.find((item) => item.exact) || projects[0];
  if (existing) return existing.id;
  const hex = createHash('sha256').update(root).digest('hex').slice(0, 32);
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify({
      id, name: path.basename(root) || root,
      projectResources: { resources: [{ folderUri: pathToFileURL(root).href }] },
      permissionGrants: { v2Migrated: true }, settings: {}, isWorkspaceOnly: false,
    }), { flag: 'wx', mode: 0o600 });
    fs.linkSync(temporary, path.join(directory, `${id}.json`));
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return id;
}

// 发布该会话的 SQLite 快照。CLI 的原文件留在原处，后续群聊和桌面共用桌面副本。
export async function publishAntigravityWorkspace(session, cwd) {
  const dirs = storage(session);
  if (!dirs) return;
  const filename = `${dirs.id}.db`;
  const original = path.join(dirs.cli, 'conversations', filename);
  const target = path.join(dirs.desktop, 'conversations', filename);
  if (!fs.existsSync(original) || fs.existsSync(target)) return;
  const { DatabaseSync, backup } = await import('node:sqlite');
  const root = fs.realpathSync(cwd);
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`);
  const source = new DatabaseSync(original, { readOnly: true });
  try {
    await backup(source, temporary);
    const copy = new DatabaseSync(temporary);
    try {
      copy.exec('PRAGMA journal_mode=DELETE');
      const row = copy.prepare('SELECT cascade_id FROM trajectory_meta').get();
      const metadata = copy.prepare("SELECT data FROM trajectory_metadata_blob WHERE id='main'").get()?.data;
      if (row?.cascade_id !== dirs.id || !metadata) throw new Error('Antigravity 会话原编号无法验证');
      const previous = antigravityProjectMetadata(metadata, root).current;
      const project = desktopProject(dirs.projects, root, previous);
      const result = antigravityProjectMetadata(metadata, root, project);
      copy.prepare("UPDATE trajectory_metadata_blob SET data=? WHERE id='main'").run(result.bytes);
    } finally { copy.close(); }
    fs.chmodSync(temporary, 0o600);
    const annotation = `${dirs.id}.pbtxt`;
    try {
      fs.copyFileSync(path.join(dirs.cli, 'annotations', annotation), path.join(dirs.desktop, 'annotations', annotation), fs.constants.COPYFILE_EXCL);
    } catch (err) {
      if (!['ENOENT', 'EEXIST'].includes(err.code)) throw err;
    }
    fs.linkSync(temporary, target);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  } finally {
    source.close();
    fs.rmSync(temporary, { force: true });
  }
}
