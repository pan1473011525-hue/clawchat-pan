import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { videoTickets, windowsVideos, openWindowsWindow } from '../lib/windows-video-window.js';

const key1 = '01'.repeat(16);
const key2 = 'b3'.repeat(16);
const one = 'D:\\外部 素材\\0001.MP4';
const two = 'F:\\另一个目录\\0001.MP4';

test('同名不同盘符分别匹配，允许 HTTP 和管道任意先后，拒绝同一编号的并发领取与重复领取', async () => {
  const keys = videoTickets({ wait: 10 });
  const pending = keys.take(key1);
  assert.equal(await keys.take(key1), null);
  keys.accept('VIDEO ' + key2 + ' ' + two);
  keys.accept('VIDEO ' + key1 + ' ' + one);
  assert.equal(await pending, one);
  assert.equal(await keys.take(key2), two);
  const [a, b] = await Promise.all([keys.take(key1), keys.take(key2), delay(20)]);
  assert.equal(a, null);
  assert.equal(b, null);
});

test('拒绝陈旧选择、网页提供的路径、相对路径、设备名和非法管道行', async () => {
  const keys = videoTickets({ ttl: 5, wait: 5 });
  assert.equal(await keys.take(one), null);
  assert.equal(await keys.take({ ticket: key1, source: one }), null);
  keys.accept('VIDEO ' + key1 + ' ' + one);
  await delay(12);
  for (const bad of ['..\\1.mp4', 'D:relative.mp4', '\\\\?\\D:\\1.mp4', 'C:\\a\nD:\\2.mp4']) {
    keys.accept('VIDEO ' + key2 + ' ' + bad);
  }
  const [a, b] = await Promise.all([keys.take(key1), keys.take(key2), delay(15)]);
  assert.equal(a, null);
  assert.equal(b, null);
});

function fakeChild() {
  return Object.assign(new EventEmitter(), { stdout: new PassThrough(), unref() {} });
}
test('Windows 窗口在 READY 之后从专属管道取得原路径，分块传输中文不截断', async () => {
  const child = fakeChild();
  const opened = openWindowsWindow('/install', '/data', 7317, (exe, args, opts) => {
    assert.match(exe, /ClawChatWindow\.exe$/);
    assert.equal(args[0], '7317');
    assert.equal(args[2], String(process.pid));
    assert.deepEqual(opts.stdio, ['ignore', 'pipe', 'ignore']);
    return child;
  });
  child.stdout.write('VIDEO ' + key1 + ' ' + two + '\nREADY\n');
  assert.equal(await opened, true);
  const buf = Buffer.from('VIDEO ' + key1 + ' ' + one + '\n');
  for (const byte of buf) child.stdout.write(Buffer.of(byte));
  child.stdout.end();
  assert.equal(await windowsVideos.take(key1), one);
});
test('没有 WebView2 或宿主启动失败时允许启动器转回浏览器', async () => {
  for (const event of ['error', 'exit']) {
    const child = fakeChild();
    const opened = openWindowsWindow('/install', '/data', 7317, () => child);
    child.emit(event, 1);
    child.stdout.end();
    assert.equal(await opened, false);
  }
});
