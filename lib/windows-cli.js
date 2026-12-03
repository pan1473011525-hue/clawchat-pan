import fs from 'node:fs';
import path from 'node:path';

const harnessShim = path.join('resources', 'runtime', 'cli', 'bin', 'dsh.cmd');

export function isCliFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

// 直装版 dsh.cmd 通过 Electron 读取 ASAR 内的入口。保留参数数组，避免经 cmd.exe 转义。
export function windowsHarnessLaunch(shim) {
  if (typeof shim !== 'string' || !shim.toLowerCase().endsWith(path.sep + harnessShim.toLowerCase())) return null;
  const root = path.resolve(path.dirname(shim), '..', '..', '..', '..');
  const cmd = path.join(root, 'DeepSeek Harness.exe');
  const archive = path.join(root, 'resources', 'app.asar');
  if (![shim, cmd, archive].every(isCliFile)) return null;
  return {
    cmd,
    pre: ['--expose-internals', path.join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

export function windowsHarnessCommand(registered, env = process.env) {
  const local = env.LOCALAPPDATA;
  const roots = [
    ...registered,
    local && path.join(local, 'Programs', 'DeepSeek Harness'),
    local && path.join(local, 'Programs', 'DeepSeekHarness'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'DeepSeek Harness'),
  ];
  for (const root of roots) {
    const dir = typeof root === 'string' ? root.trim().replace(/^"([^"]+)"$/, '$1') : '';
    if (!path.isAbsolute(dir)) continue;
    const shim = path.join(dir, harnessShim);
    if (windowsHarnessLaunch(shim)) return shim;
  }
  return null;
}

// 桌面版也可能叫 doubao.exe，CLI 的安装清单和资源必须与可执行文件在同一目录。
export function isWindowsDoubaoRuntime(cmd) {
  if (!path.isAbsolute(cmd) || path.basename(cmd).toLowerCase() !== 'doubao.exe') return false;
  const runtime = path.dirname(cmd);
  try {
    if (!fs.lstatSync(runtime).isDirectory()) return false;
    const manifest = JSON.parse(fs.readFileSync(path.join(runtime, 'manifest.json'), 'utf8'));
    if (manifest.schema_version !== 1 || manifest.target !== 'win-x64' || manifest.entrypoint !== 'doubao.exe'
      || typeof manifest.version !== 'string' || !manifest.version) return false;
    return isCliFile(cmd) && isCliFile(path.join(runtime, 'resources', 'js_app', 'cli-manifest.json'));
  } catch { return false; }
}

export function windowsDoubaoCommand({ LOCALAPPDATA: local } = process.env) {
  if (!local || !path.isAbsolute(local)) return null;
  const cmd = path.join(local, 'doubao_cli', 'app', 'current', 'doubao.exe');
  return isWindowsDoubaoRuntime(cmd) ? cmd : null;
}
