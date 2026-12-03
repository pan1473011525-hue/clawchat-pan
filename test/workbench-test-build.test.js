import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('Mac 测试包只使用自己的更新通道', { skip: process.platform === 'win32' }, async (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-workbench-package-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'lib'), path.join(temp, 'lib'), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ ...manifest, clawchatChannel: 'workbench-test' }));
  process.env.CLAWCHAT_HOME = temp;
  process.env.CLAWCHAT_BUNDLED_BUILD = 'mac-test';
  const fromPackage = (name) => import(pathToFileURL(path.join(temp, 'lib', name)));
  const { appInfo, checkUpdate, pullUpdate } = await fromPackage('updater.js');
  assert.equal((await appInfo()).workbenchTest, true);
  assert.equal((await checkUpdate()).manualOnly, true);
  assert.equal((await pullUpdate()).ok, false);
});
