import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const INDEX = '.codex-global-state.sqlite';
const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function codexDesktopThreadUrl(session) {
  return THREAD_ID.test(session || '') ? `codex://threads/${session}` : null;
}

function directoryMatches(candidate, root) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) return false;
  try { return fs.realpathSync(candidate) === root; } catch { return false; }
}

function readProject(db, home, root) {
  const setting = db.prepare("SELECT value FROM settings WHERE scope='global' AND key=?");
  const projects = JSON.parse(setting.get('local-projects')?.value || '{}');
  const mapping = JSON.parse(setting.get('app-server-project-id-by-legacy-project-id-by-host')?.value || '{}');
  const localIds = mapping[`local:${home}`] || {};
  const matches = Object.entries(projects).filter(([id, project]) =>
    project?.id === id && project.rootPaths?.length === 1 && directoryMatches(project.rootPaths[0], root));
  if (matches.length !== 1) return null;
  const [id] = matches[0];
  return THREAD_ID.test(localIds[id] || '') ? { home, root, id, serverId: localIds[id] } : null;
}

export async function findCodexDesktopProject(directory, codexHome = path.join(os.homedir(), '.codex')) {
  const root = fs.realpathSync(directory);
  const home = fs.realpathSync(codexHome);
  const filename = path.join(home, INDEX);
  if (!fs.existsSync(filename)) return null;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(filename, { readOnly: true });
  try { return readProject(db, home, root); }
  finally { db.close(); }
}

// Codex 的部分桌面版本仍有单独的项目归属。仅在已绑定的本机项目中补齐缺失的一条。
export async function linkCodexDesktopThread(binding, session) {
  if (!THREAD_ID.test(session || '')) return false;
  const { home, root, id, serverId } = binding;
  const filename = path.join(home, INDEX);
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.nlink !== 1) return false;
  const { DatabaseSync } = await import('node:sqlite');
  const sessions = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true });
  try {
    const thread = sessions.prepare('SELECT cwd, project_id, archived FROM threads WHERE id=?').get(session);
    if (thread?.archived !== 0 || thread.project_id !== serverId || !directoryMatches(thread.cwd, root)) return false;
  } finally { sessions.close(); }

  const index = new DatabaseSync(filename);
  try {
    index.exec('PRAGMA busy_timeout=300; BEGIN IMMEDIATE;');
    try {
      const current = readProject(index, home, root);
      if (current?.id !== id || current?.serverId !== serverId) {
        index.exec('ROLLBACK');
        return false;
      }
      const projectPath = `$."${session}"`;
      const entry = JSON.stringify({ projectKind: 'local', projectId: id });
      const changed = index.prepare(`UPDATE settings SET value=json_set(value,?,json(?))
        WHERE scope='global' AND key='thread-project-assignments'
        AND json_type(value)='object' AND json_type(value,?) IS NULL`).run(projectPath, entry, projectPath);
      index.exec('COMMIT');
      return changed.changes === 1;
    } catch (err) {
      index.exec('ROLLBACK');
      throw err;
    }
  } finally { index.close(); }
}
