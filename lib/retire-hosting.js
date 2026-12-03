import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readConfig, saveConfig } from './store.js';
import { workbenchTest } from './build-profile.js';

const exec = promisify(execFile);
const httpsPort = workbenchTest ? 8443 : 443;

function legacyCli() {
  const name = process.platform === 'win32' ? 'tailscale.exe' : 'tailscale';
  const paths = (process.env.PATH || '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, name));
  const installed = process.platform === 'win32' ? ['C:\\Program Files\\Tailscale\\tailscale.exe'] :
    ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
  return [...paths, ...installed].find((file) => fs.existsSync(file));
}

// 仅处理旧数据中有归属凭据的根转发。离线或换账号时保留记录，下次核对；无旧数据时不查系统。
export async function retireLegacyHosting() {
  const config = readConfig();
  const old = config.jointTransport;
  if (!old && !config.remote) return;
  const clear = () => saveConfig({ jointTransport: null, remote: null });
  if (old?.ownsServe !== true || !old.host || !old.login ||
      !Number.isInteger(old.port) || old.port < 1 || old.port > 65535) {
    clear();
    return;
  }
  const bin = legacyCli();
  if (!bin) return;
  const run = async (args) => (await exec(bin, args, { timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })).stdout;
  try {
    const status = JSON.parse(await run(['status', '--json']));
    if (status?.BackendState !== 'Running' || String(status.Self?.DNSName || '').replace(/\.$/, '') !== old.host ||
        status.User?.[status.Self?.UserID]?.LoginName !== old.login) return;
    const rules = JSON.parse(await run(['serve', 'status', '--json']));
    const record = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
    if (rules !== null && (!record(rules) || Object.keys(rules).length && !('TCP' in rules || 'Web' in rules))) return;
    if ((rules?.TCP != null && !record(rules.TCP)) || (rules?.Web != null && !record(rules.Web))) return;
    const tcp = rules?.TCP?.[httpsPort];
    const web = rules?.Web?.[`${old.host}:${httpsPort}`];
    if (web != null && !record(web.Handlers)) return;
    const root = web?.Handlers?.['/'];
    if (root != null && !record(root)) return;
    if (!tcp?.TCPForward && !tcp?.TerminateTLS && root && Object.keys(root).length === 1 &&
        typeof root.Proxy === 'string' && root.Proxy.replace(/\/$/, '') === `http://127.0.0.1:${old.port}`) {
      await run(['serve', '--yes', `--https=${httpsPort}`, '--set-path=/', 'off']);
    }
  } catch {
    return;
  }
  clear();
}
