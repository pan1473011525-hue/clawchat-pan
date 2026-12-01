import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { storeCodexImage } from '../lib/codex-image.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lKgAAAAASUVORK5CYII=', 'base64');

test('Codex 生图只从本会话取原图，也能保存协议内的图片字节', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-codex-image-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const uploads = path.join(root, 'uploads');
  const dir = path.join(root, 'generated_images', 'thread-a');
  const savedPath = path.join(dir, 'result.png');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(savedPath, png);

  const source = { codexHome: root, threadId: 'thread-a', savedPath };
  const local = storeCodexImage(uploads, source);
  assert.match(local.id, /^[a-f0-9]{16}\.png$/);
  assert.equal(local.type, 'image/png');
  assert.deepEqual(fs.readFileSync(path.join(uploads, local.id)), png);
  assert.equal(storeCodexImage(uploads, { ...source, threadId: 'thread-b' }), null);
  assert.equal(storeCodexImage(uploads, { ...source, result: 'bm90IGFuIGltYWdl', savedPath: '' }), null);

  fs.unlinkSync(savedPath);
  const embedded = storeCodexImage(uploads, { ...source, result: png.toString('base64') });
  assert.deepEqual(fs.readFileSync(path.join(uploads, embedded.id)), png);
  assert.equal(fs.readdirSync(uploads).length, 2);
});
