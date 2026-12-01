import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_DIR } from './store.js';

// 交给 Harness 桌面进程按原 ID 登记，由桌面进程自己写工作区。
export function queueHarnessWorkspace(session, cwd) {
  const sessionId = /^dsh:([0-9a-f-]{36})$/i.exec(session)?.[1];
  if (!sessionId) return;
  const directory = path.join(DATA_DIR, 'desktop-harness');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dest = path.join(directory, `${sessionId}.json`);
  const tmp = path.join(directory, `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify({ sessionId, cwd: fs.realpathSync(cwd) }), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
