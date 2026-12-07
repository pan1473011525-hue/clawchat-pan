import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { setImmediate as tick } from 'node:timers/promises';
import video from '../public/local-video.cjs';
import { readAttachment } from '../lib/attachments.js';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-video-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
process.env.CLAWCHAT_HOME = path.join(tmp, 'home');
process.env.CODEX_HOME = path.join(tmp, 'codex');
process.env.CLAWCHAT_VIDEO_SELECTION = tmp;
const { referenceVideo, readVideo } = await import('../lib/local-video.js');
const { buildTurn } = await import('../lib/hub.js');
const { retrieveChatDelivery } = await import('../lib/chat-delivery.js');
const { ManagerBot } = await import('../lib/manager-bot.js');
const room = { members: ['gpt'], cwd: tmp };
const dir = path.join(tmp, 'room', 'uploads');
function create(name, size, folder = tmp) {
  const source = path.join(folder, name);
  fs.writeFileSync(source, 'video fixture');
  fs.truncateSync(source, size);
  const stat = fs.statSync(source);
  let bytes = 0;
  const file = {
    name, size, lastModified: Math.trunc(stat.mtimeMs), type: 'video/mp4',
    slice(start, end) {
      bytes += end - start;
      assert.ok(bytes <= 48 * 1024);
      const buffer = Buffer.alloc(end - start);
      const fd = fs.openSync(source, 'r');
      try { assert.equal(fs.readSync(fd, buffer, 0, buffer.length, start), buffer.length); }
      finally { fs.closeSync(fd); }
      return new Blob([buffer]);
    },
  };
  return { source, file };
}
const prompt = message => buildTurn(room, 'gpt', [{ from: 'user', ts: Date.now(), text: '分析', ...message }], true, dir).prompt;

test('大视频仅保存引用，普通附件下载不可见，成员直接读取原文件，删除后历史和引用不暴露旧路径', async () => {
  const { source, file } = create('样片 01.MOV', 31 * 1024 * 1024);
  const info = await video.describe(file);
  const ref = referenceVideo(dir, info, [tmp]);
  assert.equal(ref.size, file.size);
  assert.equal(ref.type, 'video/quicktime');
  assert.equal(ref.localVideo, true);
  assert.equal(JSON.stringify(ref).includes(tmp), false);
  assert.equal(readAttachment(dir, ref.id), null);
  assert.equal(readVideo(path.join(tmp, 'other'), ref.id), undefined);
  const saved = path.join(dir, ref.id);
  assert.deepEqual(fs.readdirSync(saved), ['video-reference.json']);
  assert.ok(fs.statSync(path.join(saved, 'video-reference.json')).size < 4096);
  assert.equal(fs.statSync(source).nlink, 1);
  assert.ok(prompt({ files: [ref] }).includes(source));
  assert.ok(prompt({ referenceFiles: [ref] }).includes(source));
  const original = { seq: 0, from: 'user', text: '样片', files: [ref] };
  const order = { seq: 1, from: 'user', text: '把「样片 01.MOV」发给我', replyTo: { seq: 0 } };
  const retrieve = () => retrieveChatDelivery(room, dir, [original, order], order, '', 'gpt');
  assert.deepEqual((await retrieve()).files, [ref], '引用取回仍使用同一个编号');
  assert.deepEqual(fs.readdirSync(dir), [ref.id]);
  const answer = await ManagerBot.prototype.readRequestAttachments.call({ store: { managerUploadsDir: () => dir } }, original);
  assert.match(answer, /仅保留本机视频引用/);
  assert.ok(!answer.includes(source));
  fs.renameSync(source, source + '.saved');
  assert.equal(readVideo(dir, ref.id), null);
  assert.equal((await retrieve()).issue, true);
  fs.copyFileSync(source + '.saved', source);
  assert.equal(readVideo(dir, ref.id), null, '原位置的另一个文件不能冒充原件');
  fs.unlinkSync(source);
  const gone = prompt({ files: [ref], referenceFiles: [ref] });
  assert.ok(!gone.includes(source));
  assert.match(gone, /已不可用/);
  fs.rmSync(saved, { recursive: true });
  assert.equal(fs.statSync(source + '.saved').size, file.size);
});

test('网页不能自报路径；原生选择限当次使用，不接受陈旧、同名歧义、错内容或跨目录引用', async () => {
  const folder = fs.mkdtempSync(path.join(tmp, 'outside-'));
  const { source, file } = create('素材.mp4', 65537, folder);
  const info = await video.describe(file);
  assert.equal(referenceVideo(dir, { ...info, path: source, selected: [source] }, [tmp]), null);
  for (const name of ['../素材.mp4', '..\\素材.mp4', 'C:\\素材.mp4', '素材.pdf', '素材.mp4:副本', 'nul.mp4']) {
    assert.equal(referenceVideo(dir, { ...info, name }, [folder]), null);
  }
  for (const change of [{ size: 0 }, { lastModified: info.lastModified + 5000 }, { fingerprint: '0'.repeat(64) }]) {
    assert.equal(referenceVideo(dir, { ...info, ...change }, [folder]), null);
  }
  const ticket = path.join(tmp, 'selection.json');
  fs.writeFileSync(ticket, JSON.stringify({ nonce: 'one', paths: [source] }));
  fs.utimesSync(ticket, 1, 1);
  assert.equal(referenceVideo(dir, info, []), null);
  fs.writeFileSync(ticket, JSON.stringify({ nonce: 'two', paths: [source] }));
  const ref = referenceVideo(dir, { ...info, lastModified: Math.floor(info.lastModified / 1000) * 1000 }, []);
  assert.equal(readVideo(dir, ref.id).source, source);
  assert.equal(referenceVideo(dir, info, []), null);
  const duplicate = path.join(tmp, file.name);
  fs.copyFileSync(source, duplicate);
  fs.utimesSync(duplicate, new Date(), new Date(info.lastModified));
  assert.equal(referenceVideo(dir, info, [folder, tmp]), null);
  assert.equal(readVideo(dir, '../' + ref.id), undefined);
  assert.equal(readVideo(dir, '0'.repeat(24)), undefined);
  fs.writeFileSync(source, 'modified');
  assert.equal(readVideo(dir, ref.id), null);
});

test('软链接、目录和被替换的引用都不能作为普通文件读取', { skip: process.platform === 'win32' }, async () => {
  const main = fs.mkdtempSync(path.join(tmp, 'source-'));
  const { source, file } = create('核对.MKV', 8, main);
  const info = await video.describe(file);
  const link = path.join(tmp, file.name);
  fs.symlinkSync(source, link);
  assert.equal(referenceVideo(dir, info, [tmp]), null);
  fs.unlinkSync(link);
  fs.mkdirSync(link);
  assert.equal(referenceVideo(dir, info, [tmp]), null);
  const ref = referenceVideo(dir, info, [], [source]);
  const marker = path.join(dir, ref.id, 'video-reference.json');
  fs.renameSync(marker, marker + '.saved');
  fs.symlinkSync(marker + '.saved', marker);
  assert.equal(readVideo(dir, ref.id), null);
});

const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function composer(api, windows = false) {
  const ctx = {
    ClawChatLocalVideo: video, IS_WIN: windows, isLocalHost: () => true, imageType: () => '',
    S: { attachments: [] }, reading: { ready: () => false }, button: {}, tr: text => text, api, errors: [],
    fetch() { throw new Error('不得上传视频'); },
  };
  ctx.toast = message => ctx.errors.push(message);
  ctx.$ = id => id === '#input' ? { value: '文字草稿' } : ctx.button;
  vm.runInNewContext(app.slice(app.indexOf('function videoTileState('), app.indexOf('function addFiles(')) +
    app.match(/function updateSendButton\(\) \{[\s\S]*?\n\}/)[0], ctx);
  ctx.drop = file => ctx.uploadChatAttachments([file], ctx.S.attachments, '/api/rooms/test', ctx.updateSendButton, 'test');
  return ctx;
}

test('Windows 原生拖入项目外的大视频只传 File 给宿主，HTTP 传一次性编号和摘要，文件仍在原位', async () => {
  const outside = fs.mkdtempSync(path.join(tmp, 'win-external-'));
  const { source, file } = create('项目外 测试 01.MOV', 3 * 1024 ** 3 + 17, outside);
  const key = 'f1'.repeat(16);
  let selected;
  const requests = [];
  const ui = composer(async (verb, url, data) => {
    requests.push({ verb, url, data });
    assert.equal(selected, file);
    assert.equal(data.ticket, key);
    assert.equal(referenceVideo(dir, data, [tmp], []), null);
    return referenceVideo(dir, data, [tmp], [source]);
  }, true);
  ui.requestKey = () => key;
  ui.window = { chrome: { webview: { postMessageWithAdditionalObjects(ticket, objects) {
    assert.equal(ticket, key);
    assert.equal(objects.length, 1);
    selected = objects[0];
  } } } };
  ui.drop(file);
  const [tile] = ui.S.attachments;
  for (let i = 0; i < 100 && tile.status === 'uploading'; i++) await new Promise(r => setTimeout(r, 3));
  assert.equal(tile.status, 'done');
  assert.equal(requests.length, 1);
  assert.deepEqual(Object.keys(requests[0].data).sort(), ['fingerprint', 'lastModified', 'name', 'pick', 'size', 'ticket']);
  assert.equal(requests[0].data.pick, false);
  assert.equal(readVideo(dir, tile.id).source, source);
  assert.deepEqual(fs.readdirSync(path.join(dir, tile.id)), ['video-reference.json']);
  fs.renameSync(source, source + '.moved');
  assert.equal(readVideo(dir, tile.id), null);
});

test('Windows 路径不可用时保留草稿并提醒，只有用户主动选择才弹系统面板，传输仅含摘要', async () => {
  const calls = [];
  const ui = composer(async (verb, url, data) => {
    calls.push({ verb, url, data });
    if (!data.pick) throw new Error('missing');
    return { id: 'a'.repeat(24), name: data.name };
  }, true);
  const file = new File(['sample'], '测试.MP4');
  ui.drop(file);
  const [tile] = ui.S.attachments;
  for (let i = 0; i < 100 && tile.status === 'uploading'; i++) await new Promise(r => setTimeout(r, 3));
  assert.equal(tile.status, 'error');
  assert.equal(ui.button.disabled, true);
  assert.match(ui.errors[0], /重新选择原视频.*无需移入项目文件夹/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/rooms/test/video-references');
  assert.deepEqual(Object.keys(calls[0].data).sort(), ['fingerprint', 'lastModified', 'name', 'pick', 'size']);
  assert.equal(calls[0].data.pick, false);
  tile.retry();
  await tick();
  assert.equal(calls[1].data.pick, true);
  assert.equal(tile.status, 'done');
  assert.equal(ui.button.disabled, false);
  ui.markInvalidVideo(ui.S.attachments, { invalidVideoId: tile.id, message: '路径失效' });
  ui.updateSendButton();
  assert.equal(ui.button.disabled, true);
  ui.drop(file);
  assert.equal(ui.S.attachments.length, 1);
  assert.notEqual(ui.S.attachments[0], tile);
});

test('读不到选中的文件时给出换位置提示，禁止发空附件或回退复制，普通文档仍是普通文件', async () => {
  const win = composer(() => assert.fail('不能读取原件时不得上传'), true);
  win.drop({ name: '外部.mp4', size: 90, slice() { throw new Error('denied'); } });
  await tick();
  assert.match(win.errors[0], /本机可读取的文件夹.*重新拖入/);
  assert.doesNotMatch(win.errors[0], /项目文件夹/);
  const ui = composer(() => assert.fail('读取失败时不得发请求'));
  ui.drop({ name: '原件.mov', size: 90, slice() { throw new Error('denied'); } });
  await tick();
  assert.match(ui.errors[0], /项目文件夹.*重新拖入/);
  assert.equal(ui.button.disabled, true);
  for (const name of ['配音.wav', '字幕.srt', '代码.ts', '计划.pdf', '电影.mp4.txt']) assert.ok(!video.videoName(name));
  for (const name of ['录像.MOV', '片段.webm', '相机.MP4', '剪辑.m4v', '实拍.MXF']) assert.ok(video.videoName(name));
});
