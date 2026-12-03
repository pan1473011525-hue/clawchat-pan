import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWindowsDoubaoRuntime, windowsDoubaoCommand, windowsHarnessCommand, windowsHarnessLaunch } from '../lib/windows-cli.js';

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-windows-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function create(file, contents = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
  return file;
}

function harness(root) {
  create(path.join(root, 'DeepSeek Harness.exe'));
  create(path.join(root, 'resources', 'app.asar'));
  return create(path.join(root, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'));
}

test('Windows 直装版 Harness 跟随登记的自定义目录，用安装包自己的 Electron 启动 dsh', t => {
  const root = temporary(t);
  const registered = path.join(root, '自定义路径（带空格）', 'DeepSeek Harness');
  const local = path.join(root, 'AppData', 'Local');
  harness(path.join(local, 'Programs', 'DeepSeek Harness'));
  const command = harness(registered);
  assert.equal(windowsHarnessCommand(['relative', path.join(root, 'uninstalled'), '"' + registered + '"'], { LOCALAPPDATA: local }), command);
  assert.deepEqual(windowsHarnessLaunch(command), {
    cmd: path.join(registered, 'DeepSeek Harness.exe'),
    pre: ['--expose-internals', path.join(registered, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  });
  assert.equal(windowsHarnessLaunch(create(path.join(root, 'npm', 'dsh.cmd'))), null);
});

test('Windows 没有 PATH 或安装登记时能找到默认安装，跳过残缺的旧目录', t => {
  const root = temporary(t);
  const local = path.join(root, 'AppData', 'Local');
  const defaultRoot = path.join(local, 'Programs', 'DeepSeek Harness');
  const oldRoot = path.join(root, 'old', 'DeepSeek Harness');
  create(path.join(oldRoot, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'));
  const command = harness(defaultRoot);
  assert.equal(windowsHarnessCommand([oldRoot], { LOCALAPPDATA: local }), command);
  fs.unlinkSync(path.join(defaultRoot, 'resources', 'app.asar'));
  assert.equal(windowsHarnessCommand([oldRoot], { LOCALAPPDATA: local }), null);
});

test('Windows 豆包能从官方 npm 的本地运行目录发现 CLI，并辨别同名桌面客户端', t => {
  const local = temporary(t);
  const desktop = create(path.join(local, 'Programs', 'Doubao', 'doubao.exe'));
  assert.equal(isWindowsDoubaoRuntime(desktop), false);
  assert.equal(windowsDoubaoCommand({ LOCALAPPDATA: local }), null);
  const runtime = path.join(local, 'doubao_cli', 'app', 'current');
  const command = create(path.join(runtime, 'doubao.exe'));
  const manifest = { schema_version: 1, target: 'win-x64', entrypoint: 'doubao.exe', version: '2.38.4' };
  create(path.join(runtime, 'manifest.json'), JSON.stringify(manifest));
  assert.equal(windowsDoubaoCommand({ LOCALAPPDATA: local }), null);
  create(path.join(runtime, 'resources', 'js_app', 'cli-manifest.json'), '{}');
  assert.equal(windowsDoubaoCommand({ LOCALAPPDATA: local }), command);
  create(path.join(runtime, 'manifest.json'), JSON.stringify({ ...manifest, target: 'darwin-arm64' }));
  assert.equal(windowsDoubaoCommand({ LOCALAPPDATA: local }), null);
});
