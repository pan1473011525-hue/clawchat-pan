import { isDeepStrictEqual } from 'node:util';
import { tr } from './i18n.js';

// 一条群聊会话订阅一个 app-server。回合结束时摘掉本轮的事件监听，保留进程和写锁。
export class CodexConnection {
  #entry = null;

  #start(signature, launch) {
    const entry = { signature, session: null, completedTurns: new Set(), nextId: 0, initialized: false };
    entry.process = launch((event) => {
      const turn = event.params?.turnId || event.params?.turn?.id;
      if (entry.round && !entry.completedTurns.has(turn)) {
        entry.round.receive(event);
      } else if (event.id !== undefined && event.method) {
        // 本轮已结束或请求属于上一轮，不能交给下一轮的审批逻辑。
        entry.process?.write(JSON.stringify({ id: event.id, error: { code: -32601, message: 'ClawChat 当前没有对应的回合' } }) + '\n');
      }
    });
    entry.closed = entry.process.done.then((result) => {
      entry.exited = true;
      if (this.#entry === entry) this.#entry = null;
      entry.round?.finish(result);
      entry.round = null;
    });
    this.#entry = entry;
    return entry;
  }

  #close(entry, force = false) {
    if (!entry.closing) {
      entry.closing = new Promise((resolve) => {
        const killTimer = setTimeout(() => entry.process.kill(), 3000).unref();
        const limit = setTimeout(() => resolve(false), 12000).unref();
        entry.closed.then(() => {
          clearTimeout(killTimer);
          clearTimeout(limit);
          resolve(true);
        });
      });
      entry.process.end();
    }
    if (force) entry.process.kill();
    return entry.closing;
  }

  connect(session, signature, launch, receive) {
    const token = Symbol();
    let entry;
    let cancelled = false;
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    const round = { token, receive, finish };
    const ready = (async () => {
      while (!cancelled) {
        const current = this.#entry;
        if (current?.round && !current.closing) throw new Error(tr('这条 Codex 会话还有一轮正在运行'));
        if (!current) {
          entry = this.#start(signature, launch);
        } else if (current.closing || !session || current.session !== session || !isDeepStrictEqual(signature, current.signature)) {
          if (!await this.#close(current)) throw new Error(tr('上一条 Codex 连接还在关闭，请稍后重试'));
          continue;
        } else {
          entry = current;
        }
        entry.heldBy = null;
        entry.round = round;
        return true;
      }
      return false;
    })().catch((err) => {
      finish({ code: -1, stderr: err.message });
      return false;
    });
    const end = async () => {
      if (entry?.round !== round) return;
      if (!await this.#close(entry)) finish({ code: -1, stderr: tr('上一条 Codex 连接还在关闭，请稍后重试') });
    };
    return {
      ready, done, end,
      get initialized() { return !!entry?.initialized; },
      markInitialized() { if (entry) entry.initialized = true; },
      nextRequestId() { return ++entry.nextId; },
      write(data) { return entry?.round === round && entry.process.write(data); },
      hold(id, turn) {
        if (!id || entry?.round !== round || entry.closing) return false;
        entry.session = id;
        if (turn) entry.completedTurns.add(turn);
        entry.round = null;
        entry.heldBy = token;
        finish({ code: 0, stderr: '' });
        return true;
      },
      kill: async () => {
        cancelled = true;
        if (!entry) { finish({ code: -1, stderr: '' }); return; }
        if (entry.exited) return entry.process.kill();
        // 已完成的旧回合不能结束后来接上同一进程的新回合。
        if (entry.round !== round && entry.heldBy !== token) return;
        if (!await this.#close(entry, true)) finish({ code: -1, stderr: tr('上一条 Codex 连接还在关闭，请稍后重试') });
      },
    };
  }

  holds(session) {
    return !!session && this.#entry?.session === session;
  }

  release() {
    return this.#entry ? this.#close(this.#entry) : Promise.resolve(true);
  }
}
