import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { readConfig, saveConfig } from './store.js';
import { tr } from './i18n.js';
import { processGuard } from './processes.js';
import { jointHttpsPort } from './build-profile.js';

// 联合群主持方通过 Tailscale Serve 接收同事的协议请求。桌面网页和管理接口仅供本机使用。
const IS_WIN = process.platform === 'win32';
const KNOWN = IS_WIN
  ? ['C:\\Program Files\\Tailscale\\tailscale.exe']
  : ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];

let state;
let awake;
let maintenance;
let repairTimer;
let operations = Promise.resolve();

function current() {
  return state ??= readConfig().jointTransport || {};
}

function persist(next) {
  saveConfig({ jointTransport: next, remote: null });
  state = next || {};
}

function inOrder(operation) {
  const pending = operations.then(operation);
  operations = pending.catch(() => {});
  return pending;
}

function findBin() {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const file = path.join(dir, IS_WIN ? 'tailscale.exe' : 'tailscale');
    if (dir && fs.existsSync(file)) return file;
  }
  return KNOWN.find((f) => fs.existsSync(f)) || null;
}

function run(bin, args, timeout = 20000) {
  return new Promise((resolve) =>
    execFile(bin, args, { timeout, encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err?.code, out: String(stdout || '').trim(), err: String(stderr || err?.message || '').trim() }),
    ),
  );
}

// 开 Serve 专用：账号第一次用、还没开通 Serve/HTTPS 时，Tailscale 会在 stdout 打一个开通链接，然后一直等着老板去网页上点。
// 等它没意义（以前等满 60 秒被掐掉，链接也跟着丢了），一看到完整的一行链接就结束、把链接交出去。
// 清理用 processGuard 收整棵树：/usr/local/bin/tailscale 是个 sh 包装，只杀 sh 的话真正的 tailscale 会留在后台一直等
const ENABLE_LINK = /https:\/\/login\.tailscale\.com\/\S+/;
function runServe(bin, args, timeout = 60000) {
  return new Promise((resolve) => {
    const guard = processGuard();
    const bufs = { out: '', err: '' };
    let all = '';
    let done = false;
    let timer;
    const finish = async (r, cleanup) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (cleanup) await guard.kill();
      resolve({ ...r, out: all.trim() });
    };
    // 只认整行里的链接，免得输出被拆成两块时拿到半条；流结束时最后一行另外处理
    const scan = (key, final) => {
      const text = bufs[key];
      const cut = final ? text.length : text.lastIndexOf('\n') + 1;
      if (!cut) return;
      bufs[key] = text.slice(cut);
      const link = text.slice(0, cut).match(ENABLE_LINK);
      if (link) finish({ ok: false, link: link[0], err: '' }, true);
    };
    let child;
    try {
      child = spawn(bin, args, { env: { ...process.env, ...guard.env }, detached: !IS_WIN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return finish({ ok: false, err: e.message }, false);
    }
    guard.attach(child); // 失败退出时它会自己收掉整棵树
    timer = setTimeout(() => finish({ ok: false, err: tr('Tailscale 一直没有回应') }, true), timeout);
    for (const key of ['out', 'err']) {
      child[key === 'out' ? 'stdout' : 'stderr'].setEncoding('utf8').on('data', (d) => {
        bufs[key] += d;
        all += d;
        scan(key, false);
      });
    }
    child.on('error', (e) => finish({ ok: false, err: e.message }, true));
    child.on('close', (code) => {
      scan('out', true);
      scan('err', true);
      // 正常成功退出不清理（--bg 设好就走，不留进程）；失败的话等树收干净再返回
      finish({ ok: code === 0, code, err: code === 0 ? '' : all.trim() }, code !== 0);
    });
  });
}

// Tailscale 带过来的账号名：非英文的会按 MIME 的 Q 编码（=?utf-8?q?...?=），英文邮箱原样
export function decodeLogin(v) {
  const m = String(v || '').match(/^=\?utf-8\?q\?(.*)\?=$/i);
  if (!m) return String(v || '');
  const bytes = [];
  for (let i = 0; i < m[1].length; i++) {
    const c = m[1][i];
    if (c === '_') bytes.push(0x20);
    else if (c === '=' && /^[0-9a-f]{2}$/i.test(m[1].slice(i + 1, i + 3))) {
      bytes.push(parseInt(m[1].slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(c.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}

// Tailscale 现在怎么样：missing 没装；stopped 没打开或没登录；ready 能用（host 是这台电脑的 .ts.net 地址，login 是登录的账号）
export async function tailscaleStatus() {
  const bin = findBin();
  if (!bin) return { tailscale: 'missing', error: tr('这台电脑上没装 Tailscale') };
  const r = await run(bin, ['status', '--json']);
  if (r.code === 'ENOENT' || r.code === 127) return { tailscale: 'missing', error: tr('这台电脑上没装 Tailscale') };
  let d;
  try {
    d = JSON.parse(r.out);
  } catch {
    return { tailscale: 'stopped', error: tr('Tailscale 没有打开，先在电脑上打开 Tailscale 并登录') };
  }
  const host = String(d.Self?.DNSName || '').replace(/\.$/, '');
  const login = d.User?.[d.Self?.UserID]?.LoginName || '';
  if (d.BackendState === 'NeedsLogin') return { tailscale: 'stopped', error: tr('Tailscale 还没登录，先在电脑上打开 Tailscale 并登录') };
  if (d.BackendState !== 'Running' || !host || !login) return { tailscale: 'stopped', error: tr('Tailscale 没有打开，先在电脑上打开 Tailscale 并登录') };
  return { tailscale: 'ready', host, login, bin };
}

function sameIdentity(config, st) {
  return config.host === st.host && config.login === st.login;
}

function describe(st, extra = {}) {
  const cfg = current();
  const wrongAccount = (cfg.enabled || cfg.cleanupPending) && st.tailscale === 'ready' && !sameIdentity(cfg, st);
  return {
    enabled: !!cfg.enabled,
    url: publicHost() || '',
    cleanupPending: !!cfg.cleanupPending,
    tailscale: st.tailscale,
    error: wrongAccount ? tr('请切回主持联合群时使用的 Tailscale 账号和设备') : st.error || '',
    ...extra,
  };
}

export async function hostingInfo(port = current().port) {
  const cfg = current();
  if (!cfg.enabled && !cfg.cleanupPending) return describe({ tailscale: 'unchecked' });
  const st = await tailscaleStatus();
  if (!cfg.enabled || st.tailscale !== 'ready' || !sameIdentity(cfg, st)) return describe(st, { url: '' });
  const root = await rootHandler(st.bin, cfg.host);
  if (root.error) return describe(st, { url: '', error: root.error });
  if (!root.handler) return describe(st, { url: '', error: tr('主持转发尚未就绪，ClawChat 会自动重试。') });
  if (!isOurs(root.handler, targetFor(port))) return describe(st, { url: '', error: occupiedMessage(root.handler) });
  return describe(st);
}

function keepAwake(on) {
  if (process.platform !== 'darwin') return;
  if (on && !awake) {
    // -i：电脑闲着也别睡（屏幕照常可以关）；-w：ClawChat 退出时它自己跟着结束
    try {
      const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
      awake = child;
      child.unref();
      const finished = () => { if (awake === child) awake = null; };
      child.once('exit', finished);
      child.once('error', finished);
    } catch {
      awake = null;
    }
  } else if (!on && awake) {
    awake.kill();
    awake = null;
  }
}

// 查询本通道的 HTTPS 根路径。正式版和测试版可以分别主持同一台 Mac 上的联合群。
// 没有任何 Serve 设置时官方输出 null；命令失败、空输出、内容不对都算读不出来，这时不去改 Serve
async function rootHandler(bin, host) {
  const r = await run(bin, ['serve', 'status', '--json']);
  const fail = { error: tr('读不出 Tailscale 现在的 Serve 设置，没有去改它：{error}', { error: (r.err || r.out || tr('没有输出')).split('\n').slice(-2).join(' ') }) };
  if (!r.ok || !r.out) return fail;
  let sc;
  try {
    sc = JSON.parse(r.out);
  } catch {
    return fail;
  }
  if (sc === null) return { handler: null };
  if (typeof sc !== 'object' || Array.isArray(sc)) return fail;
  // 整个端口被直接转发时也算被占用。
  const tcp = sc.TCP?.[jointHttpsPort];
  if (tcp && (tcp.TCPForward || tcp.TerminateTLS)) return { handler: { TCPForward: tcp.TCPForward || tcp.TerminateTLS } };
  return { handler: sc.Web?.[`${host}:${jointHttpsPort}`]?.Handlers?.['/'] || null };
}

// 根路径上挂的是不是 ClawChat 自己：只有一项 Proxy，并且正好转到这里（静态目录 Path、固定文本 Text、跳转等都不是）
function isOurs(handler, target) {
  if (!handler) return false;
  const others = Object.entries(handler).filter(([k, v]) => k !== 'Proxy' && v !== undefined && v !== null && v !== '' && v !== false);
  return !others.length && String(handler.Proxy || '').replace(/\/$/, '') === target;
}

function occupiedMessage(handler) {
  const target = handler.Proxy || handler.Path || handler.TCPForward || (handler.Text !== undefined ? tr('一段固定文字') : tr('别的设置'));
  return tr('这台电脑的 Tailscale 已经把这个地址给了别的服务（{target}），ClawChat 不去覆盖它', { target });
}

const targetFor = (port) => `http://127.0.0.1:${port}`;
const servePortArg = `--https=${jointHttpsPort}`;
const serveArgs = (target) => ['serve', '--bg', '--yes', servePortArg, '--set-path=/', target];

// 只有记录的账号、主机、端口和当前根代理全部相符，才移除这一条。读不出状态、断网、命令失败均留待下次。
async function cleanUp(st) {
  const cfg = current();
  if (!cfg.cleanupPending || st.tailscale !== 'ready' || !sameIdentity(cfg, st)) return false;
  const root = await rootHandler(st.bin, cfg.host);
  if (root.error) return false;
  if (isOurs(root.handler, targetFor(cfg.port))) {
    const removed = await run(st.bin, ['serve', '--yes', servePortArg, '--set-path=/', 'off']);
    if (!removed.ok) return false;
  }
  persist(null);
  return true;
}

export function setHosting(enabled, port, onDisabled) {
  return inOrder(async () => {
    const cfg = current();
    if (!enabled) {
      if (cfg.enabled) persist(cfg.ownsServe ? { ...cfg, enabled: false, cleanupPending: true } : null);
      keepAwake(false);
      onDisabled?.(); // 立即结束已接入的同事请求，清理转发可以等 Tailscale 上线。
      const st = await tailscaleStatus();
      await cleanUp(st);
      return describe(st);
    }

    const st = await tailscaleStatus();
    if (st.tailscale !== 'ready') return describe(st);
    if ((cfg.enabled || cfg.cleanupPending) && !sameIdentity(cfg, st)) {
      return describe(st, { error: tr('请切回主持联合群时使用的 Tailscale 账号和设备') });
    }
    const root = await rootHandler(st.bin, st.host);
    if (root.error) return describe(st, { error: root.error });
    const target = targetFor(port);
    const alreadyServing = isOurs(root.handler, target);
    const previousTarget = cfg.ownsServe && sameIdentity(cfg, st) && isOurs(root.handler, targetFor(cfg.port));
    if (root.handler && !alreadyServing && !previousTarget) {
      return describe(st, { url: '', error: occupiedMessage(root.handler) });
    }

    const next = { host: st.host, login: st.login, port, ownsServe: !alreadyServing || !!previousTarget };
    if (!alreadyServing) {
      // 首次开启先记下待清理的目标，命令运行中退出也能在下次启动收尾。
      if (!cfg.enabled && !previousTarget) persist({ ...next, enabled: false, cleanupPending: true });
      const result = await runServe(st.bin, serveArgs(target));
      if (!result.ok) {
        if (!cfg.enabled) await cleanUp(st);
        if (result.link) return describe(st, { activationUrl: result.link, error: tr('请先为此 Tailscale 账号开通 HTTPS，然后重新开启主持。') });
        const detail = (result.err || result.out).split('\n').map((line) => line.trim()).filter(Boolean).slice(-3).join(' ');
        return describe(st, { error: tr('Tailscale 没能开启访问地址：{error}', { error: detail || tr('没有说明原因') }) });
      }
    }
    persist({ ...next, enabled: true });
    keepAwake(true);
    return describe(st);
  });
}

// 转发丢失时只重建空闲的根路径。用户改挂了其他服务后，保留该服务。
export function reconcileHosting(port) {
  if (!current().enabled && !current().cleanupPending) return Promise.resolve(false);
  maintenance ??= inOrder(async () => {
    const cfg = current();
    const st = await tailscaleStatus();
    if (cfg.cleanupPending) return cleanUp(st);
    if (!cfg.enabled || st.tailscale !== 'ready' || !sameIdentity(cfg, st)) return false;
    const root = await rootHandler(st.bin, st.host);
    const movingPort = cfg.ownsServe && cfg.port !== port && isOurs(root.handler, targetFor(cfg.port));
    if (root.error || (root.handler && !movingPort)) return false;
    const result = await runServe(st.bin, serveArgs(targetFor(port)));
    if (!result.ok) return false;
    persist({ ...cfg, port, ownsServe: true });
    return true;
  }).catch(() => false).finally(() => { maintenance = null; });
  return maintenance;
}

export function initJointTransport(port, hasHostedPeersOrInvites) {
  const config = readConfig();
  state = config.jointTransport || {};
  if (config.remote) {
    const old = config.remote;
    if (!config.jointTransport && old.enabled && old.host && old.login) {
      // 老邀请码和已配对同事使用同一地址，保留协议、地址及原有房间数据。
      const endpoint = { host: old.host, login: old.login, port, ownsServe: true };
      persist(hasHostedPeersOrInvites ? { ...endpoint, enabled: true } : { ...endpoint, enabled: false, cleanupPending: true });
    } else {
      persist(config.jointTransport || null);
    }
  }
  keepAwake(!!current().enabled);
  clearInterval(repairTimer);
  repairTimer = setInterval(() => reconcileHosting(port), 5 * 60 * 1000);
  repairTimer.unref();
  return reconcileHosting(port);
}

// 经过代理转进来的（Tailscale Serve 一定会写上 X-Forwarded-Host / X-Forwarded-For，客户端带的会被覆盖）。
// 浏览器里的网页没法给本机地址带这些头（要先过跨域预检，ClawChat 不答应），所以本机直接打开的请求不会有
const PROXY_HEADERS = ['x-forwarded-host', 'x-forwarded-for', 'x-forwarded-proto', 'forwarded', 'tailscale-user-login', 'tailscale-funnel-request', 'tailscale-headers-info'];

function peerHost(authority) {
  const suffix = `:${jointHttpsPort}`;
  const host = String(authority || '');
  return host.endsWith(suffix) ? host.slice(0, -suffix.length) : host;
}

// 本机直连才有桌面访问权限。同事经 Tailscale 接入后还须通过联合群的邀请或配对校验。
export function requestAccess(req, port) {
  const host = String(req.headers.host || '');
  const proxied = PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
  if (!proxied) return host === `127.0.0.1:${port}` || host === `localhost:${port}` ? 'local' : null;
  const cfg = current();
  if (!cfg.enabled || !cfg.host || !cfg.login) return null;
  if (peerHost(host) !== cfg.host) return null;
  if (req.headers['tailscale-funnel-request']) return null; // 从公开网络进来的
  const login = decodeLogin(req.headers['tailscale-user-login']);
  return login && login !== cfg.login ? 'peer' : null;
}

// 关闭主持后，只有仍持有原令牌的同事需要区分「暂时停用」和「已被撤权」。
export function pausedPeerLogin(req) {
  const cfg = current();
  if (cfg.enabled || req.headers['tailscale-funnel-request'] !== undefined) return null;
  const host = peerHost(req.headers.host);
  if (!/^[a-z0-9.-]+\.ts\.net$/i.test(host) || (cfg.host && host !== cfg.host)) return null;
  const login = decodeLogin(req.headers['tailscale-user-login']);
  return login && login !== cfg.login ? login : null;
}

// 邀请码保持原有 HTTPS 地址和协议版本。
export function publicHost() {
  const cfg = current();
  return cfg.enabled && cfg.host ? `https://${cfg.host}${jointHttpsPort === 443 ? '' : ':' + jointHttpsPort}` : null;
}
