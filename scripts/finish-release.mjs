import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const plan = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const run = promisify(execFile);
const failureFile = path.join(plan.dataDir, 'release-install-failed.json');
let keepBackup = false;
let windowsOpened = false;

function live(pid) {
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code !== 'ESRCH'; }
}

async function waitForExit(...pids) {
  const until = Date.now() + 60000;
  while (pids.some(live)) {
    if (Date.now() > until) throw new Error('旧版 ClawChat 未退出，更新已停止');
    await sleep(250);
  }
}

async function openMac() {
  await run('/usr/bin/open', ['-n', '--env', 'CLAWCHAT_HOME=' + plan.dataDir, '--env', 'CLAWCHAT_PORT=' + plan.port, plan.target], { timeout: 15000 });
}

async function installMac() {
  const backup = path.join(plan.staging, 'previous.app');
  fs.renameSync(plan.target, backup);
  try {
    fs.renameSync(plan.replacement, plan.target);
  } catch (err) {
    keepBackup = true;
    fs.renameSync(backup, plan.target);
    keepBackup = false;
    throw err;
  }

  // 只有本次新应用的服务通过健康检查后才删除旧应用。
  keepBackup = true;
  try { await openMac(); }
  catch (err) {
    fs.renameSync(plan.target, plan.replacement);
    fs.renameSync(backup, plan.target);
    keepBackup = false;
    throw err;
  }
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch('http://127.0.0.1:' + plan.port + '/api/health', { signal: AbortSignal.timeout(1000) });
      if (response.ok && (await response.json()).bundledBuild === plan.build) {
        keepBackup = false;
        return;
      }
    } catch {}
    await sleep(500);
  }
  throw new Error('新版 ClawChat 未响应。旧应用备份：' + backup);
}

async function openWindows() {
  const child = spawn(plan.target, [], { cwd: path.dirname(plan.target), detached: true, windowsHide: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
}

try {
  if (plan.platform === 'darwin') {
    await waitForExit(plan.serverPid, plan.appPid);
    await installMac();
  } else {
    await waitForExit(plan.serverPid);
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(plan.file)) hash.update(chunk);
    if (hash.digest('hex') !== plan.sha256) throw new Error('安装包完整性校验失败');
    await run(plan.file, ['/S'], { timeout: 300000, windowsHide: true });
    await openWindows();
    windowsOpened = true;
    let started = false;
    for (let i = 0; i < 60 && !started; i++) {
      try {
        const response = await fetch('http://127.0.0.1:' + plan.port + '/api/app', { signal: AbortSignal.timeout(1000) });
        const app = await response.json();
        started = response.ok && app.bundled === true && app.version === plan.version;
      } catch {}
      if (!started) await sleep(500);
    }
    if (!started) throw new Error('新版 ClawChat 未响应');
  }
  try { fs.rmSync(failureFile, { force: true }); } catch {}
  console.log('[clawchat] 安装包更新完成');
} catch (err) {
  console.error('[clawchat] 安装包更新失败', err.message);
  try { fs.writeFileSync(failureFile, JSON.stringify({ at: Date.now() }), { mode: 0o600 }); } catch {}
  if (plan.platform === 'win32' && !windowsOpened && !live(plan.serverPid) && fs.existsSync(plan.target)) {
    await openWindows().catch(() => {});
  } else if (plan.platform === 'darwin' && !keepBackup && !live(plan.appPid) && fs.existsSync(plan.target)) {
    await openMac().catch(() => {});
  }
  process.exitCode = 1;
} finally {
  if (plan.staging && !keepBackup) fs.rmSync(plan.staging, { force: true, recursive: true });
  try { fs.rmSync(plan.dir, { force: true, recursive: true }); } catch {}
}
