import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function underViewRoot(file, root) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

export function samePath(a, b) {
  if (process.platform === 'win32') return path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();
  return a === b;
}

// 在大小写不敏感的 Mac 卷上也要识别受保护目录，同时检查请求路径和实际路径。
export function underProtectedRoot(file, root) {
  if (process.platform === 'darwin') return underViewRoot(file.normalize('NFD').toLowerCase(), root.normalize('NFD').toLowerCase());
  return underViewRoot(file, root);
}

const protectedDirs = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config', '.claude', '.codex', '.grok', '.cursor', '.gemini', '.codebuddy', '.workbuddy', 'Library/Keychains', 'Library/Cookies'];
export function isProtectedMediaPath(file, real) {
  const denied = protectedDirs.map(p => path.join(os.homedir(), p)).concat(['/Library/Keychains', '/private/etc', '/private/var/db']);
  return denied.some(dir => {
    if (underProtectedRoot(file, dir)) return true;
    try { return underProtectedRoot(real, fs.realpathSync(dir)); }
    catch (error) { return error.code !== 'ENOENT' && error.code !== 'ENOTDIR'; }
  });
}
