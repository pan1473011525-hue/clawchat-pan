import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/stage-release-icons.mjs', import.meta.url));

test('安装包缺少原图或头像被替换时停止构建', (t) => {
  const working = mkdtempSync(path.join(tmpdir(), 'clawchat-release-icons-'));
  t.after(() => rmSync(working, { recursive: true, force: true }));
  const source = path.join(working, 'source');
  const destination = path.join(working, 'icons');
  mkdirSync(source);
  const run = () => spawnSync(process.execPath, [script, destination], {
    env: { ...process.env, CLAWCHAT_LOCAL_ICON_DIR: source }, encoding: 'utf8',
  });

  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /缺少打包头像 .*cursor\.png/);
  assert.equal(existsSync(destination), false);

  writeFileSync(path.join(source, 'cursor.png'), '替代文件');
  const changed = run();
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /打包头像校验失败：.*cursor\.png/);
  assert.equal(existsSync(destination), false);
});
