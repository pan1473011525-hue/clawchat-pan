import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Paths arrive only on the native child's pipe. A page can redeem a random
// ticket once, never nominate a filesystem path. HTTP and pipe order can vary.
const ticketPattern = /^[a-f0-9]{32}$/;
export function videoTickets({ ttl = 60_000, wait = 1500 } = {}) {
  const items = new Map();
  function discard(key) {
    const item = items.get(key);
    if (!item) return;
    clearTimeout(item.timer);
    items.delete(key);
    return item;
  }
  function keep(key, item, timeout) {
    if (items.size >= 128) return false;
    item.timer = setTimeout(() => discard(key)?.resolve?.(null), timeout);
    item.timer.unref();
    items.set(key, item);
    return true;
  }
  return {
    accept(line) {
      const match = /^VIDEO ([a-f0-9]{32}) ([A-Za-z]:[\\/][^\x00-\x1f\x7f]+)$/.exec(line);
      if (!match) return;
      const [, key, source] = match;
      const item = items.get(key);
      if (item?.resolve) discard(key).resolve(source);
      else if (!item) keep(key, { source }, ttl);
    },
    async take(key) {
      if (typeof key !== 'string' || !ticketPattern.test(key)) return null;
      const item = items.get(key);
      if (item) return item.source ? discard(key).source : null;
      return new Promise(resolve => {
        if (!keep(key, { resolve }, wait)) resolve(null);
      });
    },
  };
}

export const windowsVideos = videoTickets();

export function openWindowsWindow(root, data, port, launch = spawn) {
  return new Promise(resolve => {
    const child = launch(path.join(root, 'windows', 'ClawChatWindow.exe'),
      [String(port), path.join(data, 'window-webview2'), String(process.pid)],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: false });
    // The service continues after the user closes the window. In the other
    // direction the GUI watches the service process handle and exits with it.
    child.unref();
    child.stdout.unref?.();
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, 15_000);
    let ready = false;
    const failed = () => {
      clearTimeout(timer);
      if (!ready) resolve(false);
    };
    child.once('error', failed);
    child.once('exit', failed);
    lines.on('error', failed);
    lines.on('line', line => {
      if (line === 'READY') {
        clearTimeout(timer);
        ready = true;
        resolve(true);
      } else if (ready) windowsVideos.accept(line);
    });
  }).catch(() => false);
}
