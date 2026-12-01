import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { downloadRelease } from './release-updates.js';
import { tr } from './i18n.js';

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const finish = path.join(root, 'scripts', 'finish-release.mjs');

async function plist(bundle, key) {
  const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, path.join(bundle, 'Contents', 'Info.plist')], { timeout: 10000 });
  return stdout.trim();
}

async function prepareMac(update, version, staging) {
  const mount = fs.mkdtempSync(path.join(update.dir, 'volume-'));
  const app = path.join(mount, 'ClawChat.app');
  const replacement = path.join(staging, 'ClawChat.app');
  await run('/usr/bin/hdiutil', ['attach', update.file, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount], { timeout: 120000 });
  try {
    const id = await plist(app, 'CFBundleIdentifier');
    const bundleVersion = await plist(app, 'CFBundleShortVersionString');
    const build = await plist(app, 'ClawChatBundledBuild');
    const { stdout } = await run('/usr/bin/lipo', ['-archs', path.join(app, 'Contents', 'MacOS', 'ClawChat')], { timeout: 10000 });
    if (id !== 'local.clawchat.app' || bundleVersion !== version || !build || !stdout.trim().split(/\s+/).includes(process.arch)) {
      throw new Error(tr('DMG 内的应用版本或架构与更新信息不一致'));
    }
    await run('/usr/bin/ditto', [app, replacement], { timeout: 120000 });
    return { replacement, build };
  } finally {
    await run('/usr/bin/hdiutil', ['detach', mount], { timeout: 30000 })
      .catch(() => run('/usr/bin/hdiutil', ['detach', '-force', mount], { timeout: 30000 }));
  }
}

function checkDataDirectory(dataDir, installDir) {
  const relative = path.relative(fs.realpathSync(installDir), fs.realpathSync(dataDir));
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
    throw new Error(tr('数据目录位于程序安装目录内，请先将它移到独立目录'));
  }
}

export async function prepareInstaller(release, { dataDir, port }) {
  let update;
  let staging;
  try {
    const plan = { dataDir, port, version: release.version, platform: process.platform, serverPid: process.pid };
    if (process.platform === 'darwin') {
      const target = process.env.CLAWCHAT_MAC_BUNDLE && fs.realpathSync(process.env.CLAWCHAT_MAC_BUNDLE);
      const appPid = Number(process.env.CLAWCHAT_MAC_PID);
      if (!target || !Number.isSafeInteger(appPid) || appPid <= 1 || target !== fs.realpathSync(path.resolve(root, '../../..'))
        || (await plist(target, 'CFBundleIdentifier')) !== 'local.clawchat.app') {
        throw new Error(tr('请从已安装的 ClawChat 应用中更新'));
      }
      checkDataDirectory(dataDir, target);
      try { staging = fs.mkdtempSync(path.join(path.dirname(target), '.clawchat-update-')); }
      catch { throw new Error(tr('当前应用所在目录无法写入，请下载安装包覆盖升级')); }
      plan.target = target;
      plan.appPid = appPid;
      plan.staging = staging;
    } else {
      plan.target = path.join(root, 'ClawChat.exe');
      if (!fs.existsSync(plan.target)) throw new Error(tr('请从已安装的 ClawChat 应用中更新'));
      checkDataDirectory(dataDir, path.dirname(root));
    }
    update = await downloadRelease(release);
    Object.assign(plan, update, { sha256: release.sha256 });
    if (process.platform === 'darwin') {
      Object.assign(plan, await prepareMac(update, release.version, staging));
    }

    // 更新进程独立于旧应用。Windows 需要一份临时 Node，安装器才能替换旧的 node.exe。
    const node = process.platform === 'win32' ? path.join(update.dir, 'node.exe') : process.execPath;
    if (process.platform === 'win32') fs.copyFileSync(process.execPath, node);
    const script = path.join(update.dir, 'finish-release.mjs');
    const instruction = path.join(update.dir, 'update.json');
    fs.copyFileSync(finish, script);
    fs.writeFileSync(instruction, JSON.stringify(plan), { mode: 0o600 });
    return { ...plan, node, script, instruction };
  } catch (err) {
    discardInstaller({ dir: update?.dir, staging });
    throw err;
  }
}

export function discardInstaller(plan) {
  for (const dir of [plan?.staging, plan?.dir]) {
    if (dir) try { fs.rmSync(dir, { force: true, recursive: true }); } catch {}
  }
}

export async function launchInstaller(plan) {
  const log = fs.openSync(path.join(plan.dataDir, 'update.log'), 'a');
  try {
    const child = spawn(plan.node, [plan.script, plan.instruction], {
      cwd: plan.dir, stdio: ['ignore', log, log], detached: true, windowsHide: true,
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
  } finally {
    fs.closeSync(log);
  }
}
