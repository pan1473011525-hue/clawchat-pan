// Windows 版的启动器（桌面上的 ClawChat 快捷方式就是运行它）：
// 后台服务没在跑就先启动它。安装版优先用 WebView2 接收原生文件，运行时不可用时保留浏览器窗口。
// 关掉窗口服务还在后台，两位可以接着干活；要彻底退出，在 设置 → 通用 里点「退出 ClawChat」。
// --restart：在线升级后用，等旧服务退出再起一个新的，不另开窗口（窗口里的页面会自己刷新）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { restartServer } from './restart.js';
import { setLang, getLang, tr } from '../lib/i18n.js';
import { processGuard } from '../lib/processes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.CLAWCHAT_HOME || path.join(os.homedir(), '.clawchat');
const PORT = Number(process.env.CLAWCHAT_PORT) || 7317;
const URL_BASE = `http://127.0.0.1:${PORT}`;
const BUNDLE_FILE = path.join(ROOT, 'windows', 'bundle-id.txt');
let bundledBuild = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function alive(timeout = 1500) {
  try {
    const res = await fetch(`${URL_BASE}/api/health`, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) return false;
    const health = await res.json();
    return health.ok === true && (!bundledBuild || health.bundledBuild === bundledBuild);
  } catch {
    return false;
  }
}

// 健康请求超时不代表进程退出；端口确实拒绝连接，才允许重启或覆盖程序文件。
function isStopped() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: PORT });
    const finish = (stopped) => { socket.destroy(); resolve(stopped); };
    socket.once('connect', () => finish(false));
    socket.once('error', (err) => finish(err.code === 'ECONNREFUSED'));
    socket.setTimeout(1500, () => finish(false));
  });
}

function startServer() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const log = fs.openSync(path.join(DATA_DIR, 'server.log'), 'a');
  const guard = processGuard();
  let child;
  try {
    child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env: { ...process.env, ...guard.env }, detached: true, windowsHide: true, stdio: ['ignore', log, log] });
  } finally { fs.closeSync(log); }
  guard.attach(child);
  const state = { failed: false, error: '' };
  const done = new Promise((resolve) => {
    child.once('error', (err) => { state.failed = true; state.error = err.message; resolve(); });
    child.once('exit', (code) => { state.failed = true; state.error ||= tr('ClawChat 服务退出了（{code}）', { code }); resolve(); });
  });
  child.unref();
  return Object.assign(state, {
    async stop() {
      // 服务先崩溃时，它下面的启动任务也要清理完，才允许覆盖程序文件。
      if (!(await guard.kill())) return false;
      return Promise.race([done.then(() => true), sleep(5000).then(() => false)]);
    },
  });
}

// 优先用 Edge（Windows 10 自带），没有就用 Chrome；都没有就用默认浏览器打开
function findBrowser() {
  const env = process.env;
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const apps = [path.join('Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join('Google', 'Chrome', 'Application', 'chrome.exe')];
  for (const app of apps) {
    for (const root of roots) {
      const p = path.join(root, app);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function openWindow() {
  const browser = findBrowser();
  if (!browser) {
    const child = spawn('explorer.exe', [URL_BASE], { detached: true, stdio: 'ignore' });
    child.on('error', (err) => showError(err.message));
    child.unref();
    return;
  }
  // 单独的浏览器资料夹：窗口大小、主题这些自己记着，也不会和平时上网的浏览器混在一起
  const profile = path.join(DATA_DIR, 'window');
  const child = spawn(browser, [`--app=${URL_BASE}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1180,780'], {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', (err) => showError(err.message));
  child.unref();
}

// 服务没起来：写一个说明页打开，里面带着日志最后几行，方便发给帮忙的人看
function showError(reason = '') {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let tail = '';
  try {
    tail = fs.readFileSync(path.join(DATA_DIR, 'server.log'), 'utf8').slice(-4000);
  } catch {}
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const file = path.join(DATA_DIR, 'start-error.html');
  // 和启动器的报错使用同一种语言，优先沿用界面设置。
  const zh = getLang() === 'zh';
  const repair = bundledBuild
    ? (zh ? '重新运行 ClawChat 的 Windows 安装程序' : 'run the ClawChat Windows installer again')
    : (zh ? '重新运行 ClawChat 文件夹里的 <b>Install-Windows.cmd</b>' : 'run <b>Install-Windows.cmd</b> in the ClawChat folder again');
  const t = zh
    ? {
        title: 'ClawChat 没能启动',
        retry: '可以再双击一次桌面上的 ClawChat 试试。还是不行的话，' + repair + '。',
        help: '如果要找人帮忙，把下面这段发给对方：',
        noLog: '（没有日志）',
      }
    : {
        title: 'ClawChat couldn’t start',
        retry: 'Try double-clicking ClawChat on your desktop again. If that doesn’t work, ' + repair + '.',
        help: 'If you’re asking someone for help, send them the text below:',
        noLog: '(No log)',
      };
  fs.writeFileSync(
    file,
    `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${t.title}</title>
<style>
:root { color-scheme: light dark; --bg:#f4f7fb; --surface:rgba(250,252,255,.82); --text:#1d2738; --muted:#51627a; --fill:rgba(52,90,151,.08); --line:rgba(83,108,151,.25); }
@media (prefers-color-scheme: dark) { :root { --bg:#0e0e11; --surface:rgba(24,24,34,.86); --text:#eeeef6; --muted:#adadbd; --fill:rgba(173,180,255,.09); --line:rgba(192,197,249,.22); } }
body { box-sizing:border-box; display:grid; justify-items:center; align-items:start; margin:0; min-height:100vh; padding:clamp(16px, 6vw, 48px) 16px; background:var(--bg); color:var(--muted); font:13px/1.6 'Microsoft YaHei UI','Segoe UI',sans-serif; }
main { box-sizing:border-box; width:min(100%, 640px); padding:16px 20px; border:.5px solid var(--line); border-radius:12px; background:var(--surface); overflow-wrap:anywhere; }
h1 { margin:0 0 8px; font-size:17px; font-weight:600; color:var(--text); }
pre { margin:0; padding:10px; border-radius:8px; background:var(--fill); color:var(--text); white-space:pre-wrap; font:12px/1.5 Consolas,monospace; }
</style><body><main><h1>${t.title}</h1>
${reason ? `<p>${esc(reason)}</p>` : ''}
<p>${t.retry}</p><p>${t.help}</p>
<pre>${esc(tail || t.noLog)}</pre></main></body></html>`,
  );
  const browser = findBrowser();
  const child = spawn(browser || 'explorer.exe', [file], { detached: true, stdio: 'ignore' });
  child.on('error', (err) => console.error('[clawchat] 无法打开启动失败说明页', err.message));
  child.unref();
}

async function main() {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'));
    setLang(config.uiLang || (/^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'zh' : 'en'));
  } catch { setLang(/^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'zh' : 'en'); }
  if (fs.existsSync(BUNDLE_FILE)) {
    bundledBuild = fs.readFileSync(BUNDLE_FILE, 'utf8').trim();
    if (!bundledBuild) throw new Error(tr('Windows 安装包不完整，请重新运行安装程序'));
    process.env.CLAWCHAT_BUNDLED_BUILD = bundledBuild;
    process.env.PATH = [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter);
  }
  const runtime = { root: ROOT, dataDir: DATA_DIR, alive, isStopped, startServer, showError, sourceUpdates: !bundledBuild };
  if (process.argv.includes('--restart')) {
    await restartServer(runtime);
    return;
  }
  if (!(await alive())) {
    if (bundledBuild && !(await isStopped())) {
      if (!(await alive())) {
        showError(tr('本机端口 {port} 已被占用。如果旧版 ClawChat 正在运行，请先在设置中退出它。', { port: PORT }));
        return;
      }
    } else if (!(await restartServer(runtime)).ok) return;
  }
  if (bundledBuild && fs.existsSync(path.join(ROOT, 'windows', 'ClawChatWindow.exe'))) {
    try {
      const response = await fetch(URL_BASE + '/api/app/windows-window', {
        method: 'POST', headers: { 'X-ClawChat': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ build: bundledBuild }), signal: AbortSignal.timeout(18_000),
      });
      if (response.ok && (await response.json()).opened) return;
    } catch { /* 旧运行时或窗口创建失败：仍可用原浏览器和手动选择视频。 */ }
  }
  openWindow();
}

main().catch((err) => {
  console.error('[clawchat] 启动器出错', err.message);
  try { showError(err.message); } catch {}
  process.exitCode = 1;
});
