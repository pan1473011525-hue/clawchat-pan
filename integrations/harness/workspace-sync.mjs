import fs from 'node:fs/promises';
import path from 'node:path';

export const name = 'clawchat-workspace-sync';
export const inject = ['workspaceRegistry', 'sessionController'];

export function apply(ctx, { queueDir }) {
  if (!path.isAbsolute(queueDir || '')) return;
  const registry = ctx.workspaceRegistry;
  const handledErrors = new Map();
  let busy = false;
  let disposed = false;

  async function sync() {
    if (busy || disposed) return;
    busy = true;
    try {
      const entries = await fs.readdir(queueDir, { withFileTypes: true });
      for (const entry of entries) {
        if (disposed) break;
        if (!entry.isFile() || !/^[0-9a-f-]{36}\.json$/i.test(entry.name)) continue;
        const file = path.join(queueDir, entry.name);
        try {
          const { sessionId, cwd } = JSON.parse(await fs.readFile(file, 'utf8'));
          if (`${sessionId}.json` !== entry.name || !path.isAbsolute(cwd || '')) continue;
          const header = await registry.readSessionHeader(sessionId);
          const root = await fs.realpath(cwd);
          if (!header.cwd || await fs.realpath(header.cwd) !== root) continue;
          const workspace = await registry.create(root, path.basename(root) || root);
          if (!workspace.sessionIds.includes(sessionId)) await workspace.attachSession(sessionId);
          const summary = ctx.sessionController.listState?.summarizeCold({ header, formatStatus: 'current' });
          if (summary) ctx.emit('api-session/added', summary);
          // 如果 ClawChat 刚重写了同一条请求，新的收尾也会再次检查这份会话。
          await fs.unlink(file);
          handledErrors.delete(entry.name);
        } catch (err) {
          if (err.code !== 'ENOENT' && handledErrors.get(entry.name) !== err.message) {
            handledErrors.set(entry.name, err.message);
            ctx.logger.warn(`ClawChat 工作区登记失败：${err.message}`);
          }
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') ctx.logger.warn(`ClawChat 工作区登记目录无法读取：${err.message}`);
    } finally {
      busy = false;
    }
  }

  ctx.effect(() => {
    void sync();
    const timer = setInterval(sync, 2500);
    timer.unref();
    return () => { disposed = true; clearInterval(timer); };
  }, 'clawchat.workspaceSync');
}
