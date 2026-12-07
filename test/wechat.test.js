import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createDecipheriv, createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ILINK_BASE, createILink, ilinkBase } from '../integrations/wechat/ilink.js';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-wechat-'));
process.env.CLAWCHAT_HOME = data;
const { Store, DATA_DIR, readConfig } = await import('../lib/store.js');
assert.equal(DATA_DIR, data);
const { Hub, parseMentions } = await import('../lib/hub.js');
const { AGENTS, setMemberName, syncExtraMembers } = await import('../lib/agents.js');
const { WeChatBridge } = await import('../lib/wechat.js');
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

test('微信服务地址使用受信任的 iLink HTTPS 源', () => {
  assert.equal(ilinkBase(), ILINK_BASE);
  assert.equal(ilinkBase('https://ilinkai-hk.weixin.qq.com/'), 'https://ilinkai-hk.weixin.qq.com');
  for (const base of ['http://ilinkai.weixin.qq.com', 'https://ilinkai.weixin.qq.com.evil.net', 'https://ilinkai.weixin.qq.com@evil.net', 'https://ilinkai.weixin.qq.com/path']) {
    assert.throws(() => ilinkBase(base), /服务地址无效/);
  }
});

test('归档绑定聊天会暂停收件，恢复时先存好新的收件时间', async (t) => {
  const store = new Store();
  const room = store.createRoom({ name: '微信归档', members: ['gpt'], cwd: data, permission: 'readonly' });
  const hub = new Hub(store);
  let saved;
  const events = [];
  const bridge = new WeChatBridge({
    hub, store, saveAccount: (account) => { saved = account; events.push('保存'); },
    api: { updates: (_account, signal) => {
      events.push('收件');
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve({}), { once: true }));
    } },
  });
  t.after(() => bridge.close());
  hub.on('event', (event) => bridge.onHubEvent(event));
  bridge.start({ botId: 'bot', userId: 'user', token: 'fixture', roomId: room.id });
  store.setRoomSidebarMark(room.id, 'archivedAt', true);
  hub.emitRooms();
  assert.equal(bridge.view().enabled, false);
  assert.equal(bridge.view().status, 'needs-room');
  assert.deepEqual(events, ['收件']);
  const beforeRestore = Date.now();
  store.setRoomSidebarMark(room.id, 'archivedAt', false);
  hub.emitRooms();
  assert.deepEqual(events, ['收件', '保存', '收件']);
  assert.ok(saved.receiveAfter >= beforeRestore);
  assert.equal(bridge.view().enabled, true);
});

test('微信扫码、验证码、按自定义称呼点名、公开消息收发和授权失效', { timeout: 6000 }, async (t) => {
  const store = new Store();
  setMemberName('gpt', '剪辑助手');
  t.after(() => setMemberName('gpt', ''));
  assert.deepEqual(readConfig().memberNames, { gpt: '剪辑助手' });
  syncExtraMembers();
  assert.deepEqual(parseMentions('@CodeBot 和 @剪辑助手看看 @Codex'), ['gpt']);
  assert.throws(() => setMemberName('dsh', '剪辑助手'), /称呼已经在用/);
  assert.throws(() => setMemberName('gpt', 'Gemini2'), /称呼已经在用/);
  assert.throws(() => setMemberName('gpt', '所有人'), /称呼已经在用/);
  const room = store.createRoom({ name: '微信扫码验收', members: ['gpt', 'dsh'], cwd: data, permission: 'readonly', collab: false });
  const other = store.createRoom({ name: '第二个聊天', members: ['gpt'], cwd: data, permission: 'readonly' });
  const hub = new Hub(store, {
    run: () => ({ done: Promise.resolve({ ok: true, text: '公开回答\n<私聊老板>私聊内容</私聊老板>', session: 'test-session', steps: [] }), kill() {} }),
  });
  const saved = [];
  const sent = [];
  const statusRequests = [];
  let updates = 0;
  const event = {
    message_type: 1, message_id: '9468500345552137096', from_user_id: 'linked-user@im.wechat', context_token: 'context-from-wechat',
    item_list: [{ type: 1, text_item: { text: '＠剪辑助手看看' } }],
  };
  const token = 'fixture-iLink-token';
  const api = {
    qr: async () => ({ qrcode: 'fixture-code', qrcode_img_content: 'https://weixin.qq.com/q/test' }),
    status: async (base, code, pin) => {
      statusRequests.push([base, code, pin]);
      await delay(8);
      return pin !== '123456' ? { status: 'need_verifycode' }
        : { status: 'confirmed', ilink_bot_id: 'bot@im.bot', ilink_user_id: event.from_user_id, bot_token: token, baseurl: ILINK_BASE };
    },
    updates: async (account, signal) => {
      assert.equal(account.token, token);
      if (account.roomId === other.id) return { ret: -14 };
      if (updates++ === 0) return { get_updates_buf: 'cursor-1', msgs: [
        { ...event, from_user_id: 'another@im.wechat' }, { ...event, group_id: 'group' }, event, event,
      ] };
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve({}), { once: true }));
    },
    send: async (account, context, text) => {
      sent.push([account.userId, context, text]);
      return { ret: 0 };
    },
  };
  const bridge = new WeChatBridge({ hub, store, api, agentName: (id) => AGENTS[id].name, saveAccount: (state) => saved.push(state && { ...state }) });
  hub.on('event', (ev) => bridge.onHubEvent(ev));
  t.after(() => { bridge.close(); hub.shutdown(); });
  const until = async (condition) => {
    for (let i = 0; i < 100 && !condition(); i++) await delay(15);
    assert.ok(condition());
  };

  const initial = await bridge.beginLogin(room.id);
  assert.match(initial.image, /^data:image\/gif;base64,/);
  await until(() => bridge.view().status === 'pin');
  bridge.submitPin('000000');
  await until(() => bridge.view().error === 'wrong-pin');
  bridge.submitPin('123456');
  await until(() => sent.length === 1);
  assert.deepEqual(statusRequests.at(-1), [ILINK_BASE, 'fixture-code', '123456']);
  assert.deepEqual(sent, [[event.from_user_id, event.context_token, '剪辑助手：公开回答']]);
  assert.deepEqual(store.getMessages(room.id)[0].to, ['gpt']);
  assert.equal(store.getMessages(room.id).filter((m) => m.from === 'user').length, 1);
  assert.deepEqual(store.getMessages(other.id), []);
  assert.equal(saved.at(-1).cursor, 'cursor-1');
  assert.equal(bridge.view().bound, true);
  assert.ok(!JSON.stringify(bridge.view()).includes(token));
  assert.equal(bridge.view().image, '');
  const origin = store.getMessages(room.id)[0].wechatOrigin;
  hub.post(room.id, { from: 'gpt', text: '不转发私聊', dm: 'gpt', wechatOrigin: origin });
  hub.post(room.id, { from: 'gpt', text: '不转发桌面聊天' });
  assert.equal(sent.length, 1);

  bridge.setEnabled(false);
  assert.equal(bridge.view().status, 'paused');
  assert.equal(bridge.view().enabled, false);
  bridge.start(saved.at(-1));
  assert.equal(bridge.view().status, 'paused');
  assert.equal(bridge.view().bound, true);
  bridge.setEnabled(true);
  assert.equal(bridge.view().enabled, true);
  assert.ok(saved.at(-1).receiveAfter > 0);
  bridge.setRoom(other.id);
  await until(() => bridge.view().status === 'reauthorize');
  assert.equal(saved.at(-1).expired, true);
  bridge.unlink();
  assert.equal(saved.at(-1), null);
  assert.equal(bridge.view().bound, false);
});

test('取消扫码后，迟到的二维码响应不会恢复绑定流程', async () => {
  const room = { id: 'room' };
  const { promise, resolve } = Promise.withResolvers();
  let polled = false;
  const bridge = new WeChatBridge({
    hub: { emit() {} }, store: { getRoom: () => room },
    api: { qr: () => promise, status: () => { polled = true; } },
  });
  const scanning = bridge.beginLogin(room.id);
  bridge.cancelLogin();
  resolve({ qrcode: 'fixture', qrcode_img_content: 'https://weixin.qq.com/q/test' });
  await scanning;
  assert.equal(bridge.view().status, 'unbound');
  assert.equal(bridge.view().image, '');
  assert.equal(polled, false);
});

test('Harness 写锁重试保留微信来源，只在成功后切换会话', async (t) => {
  const store = new Store();
  const original = 'dsh:original';
  const replacement = 'dsh:replacement';
  const wechatOrigin = 'fixture-origin';
  for (const reply of [
    { ok: false, error: '发送失败', session: replacement, steps: [] },
    { ok: true, text: '收到微信消息', session: replacement, steps: [] },
  ]) {
    const room = store.createRoom({ name: '微信续聊验收', members: ['gpt', 'dsh'], cwd: data, permission: 'readonly' });
    const state = store.getState(room.id);
    state.sessions.dsh = original;
    state.cursors.dsh = 0;
    const requests = [];
    const hub = new Hub(store, {
      run: (_agent, opts) => {
        requests.push([opts.session, state.sessions.dsh]);
        const result = requests.length === 1 ? { ok: false, session: original, sessionBusy: true } : reply;
        return { done: Promise.resolve(result), kill() {} };
      },
    });
    t.after(() => hub.shutdown());
    hub.post(room.id, { from: 'dsh', text: '已有回复' });
    hub.post(room.id, { from: 'user', text: '微信续聊', to: ['dsh'], wechatOrigin });
    await hub.startTurn(room.id, 'dsh', []);
    assert.deepEqual(requests, [[original, original], [null, original]]);
    assert.equal(state.sessions.dsh, reply.ok ? replacement : original);
    const replies = store.getMessages(room.id).filter((m) => m.from === 'dsh').slice(1);
    if (reply.ok) assert.deepEqual(replies.map((m) => [m.text, m.wechatOrigin]), [[reply.text, wechatOrigin]]);
    else {
      assert.deepEqual(replies, []);
      assert.equal(state.cursors.dsh, 0);
    }
  }
});

test('iLink 图片使用加密 CDN 上传和同一私聊的原生图片消息', async (t) => {
  const account = { userId: 'linked-user', token: 'fixture-iLink-token' };
  const image = Buffer.from('89504e470d0a1a0a012345', 'hex');
  const cdn = 'https://novac2c.cdn.weixin.qq.com/c2c/upload';
  const calls = [];
  let retries = 0;
  let upload;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url.pathname);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    if (url.pathname === '/ilink/bot/getuploadurl') {
      assert.equal(options.headers.Authorization, 'Bearer ' + account.token);
      upload = JSON.parse(options.body);
      assert.deepEqual({
        media: upload.media_type, to: upload.to_user_id, size: upload.rawsize, md5: upload.rawfilemd5,
        thumbnail: upload.no_need_thumb, encrypted: upload.filesize,
      }, {
        media: 1, to: account.userId, size: image.length, md5: createHash('md5').update(image).digest('hex'),
        thumbnail: true, encrypted: 16,
      });
      return Response.json({ upload_full_url: cdn + '?test=full', upload_param: 'unused' });
    }
    if (url.pathname === '/c2c/upload') {
      assert.equal(String(url), cdn + '?test=full');
      assert.deepEqual(options.headers, { 'Content-Type': 'application/octet-stream' });
      const decipher = createDecipheriv('aes-128-ecb', Buffer.from(upload.aeskey, 'hex'), null);
      assert.deepEqual(Buffer.concat([decipher.update(options.body), decipher.final()]), image);
      return ++retries === 1 ? new Response(null, { status: 503 })
        : new Response(null, { headers: { 'x-encrypted-param': 'cdn-download' } });
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + account.token);
    const { msg } = JSON.parse(options.body);
    assert.equal(msg.to_user_id, account.userId);
    assert.equal(msg.context_token, 'owner-private-context');
    assert.deepEqual(msg.item_list, [{ type: 2, image_item: {
      media: { encrypt_query_param: 'cdn-download', aes_key: Buffer.from(upload.aeskey).toString('base64'), encrypt_type: 1 },
      mid_size: 16,
    } }]);
    return Response.json({ ret: 0 });
  });
  const result = await createILink().sendMedia(account, 'owner-private-context', { kind: 'image', bytes: image }, new AbortController().signal, () => true);
  assert.deepEqual(result, { ret: 0 });
  assert.deepEqual(calls, ['/ilink/bot/getuploadurl', '/c2c/upload', '/c2c/upload', '/ilink/bot/sendmessage']);
});

test('iLink 旧版上传参数兼容，授权撤销后不发消息，也不访问外部上传地址', async (t) => {
  const account = { userId: 'user', token: 'fixture' };
  let uploadResponse = { upload_param: '星 /+=' };
  let allowed = true;
  const destinations = [];
  let fileKey;
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    destinations.push(url.pathname);
    if (url.pathname === '/ilink/bot/getuploadurl') {
      fileKey = JSON.parse(body).filekey;
      return Response.json(uploadResponse);
    }
    assert.equal(url.hostname, 'novac2c.cdn.weixin.qq.com');
    assert.equal(url.searchParams.get('encrypted_query_param'), uploadResponse.upload_param);
    assert.equal(url.searchParams.get('filekey'), fileKey);
    allowed = false;
    return new Response(null, { headers: { 'x-encrypted-param': 'download' } });
  });
  const send = () => createILink().sendMedia(account, 'context', { kind: 'image', bytes: Buffer.from('image bytes') },
    new AbortController().signal, () => allowed);
  assert.equal(await send(), null);
  assert.deepEqual(destinations, ['/ilink/bot/getuploadurl', '/c2c/upload']);
  destinations.length = 0;
  allowed = true;
  uploadResponse = { upload_full_url: 'https://novac2c.cdn.weixin.qq.com.evil.example/upload' };
  await assert.rejects(send, /媒体上传地址无效/);
  assert.deepEqual(destinations, ['/ilink/bot/getuploadurl']);
});

test('iLink 发送原生视频，文档和音频按普通附件发送并保留原文件名', async (t) => {
  let items = [];
  let encryptedSize;
  let upload;
  let raw;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/ilink/bot/getuploadurl') {
      upload = JSON.parse(options.body);
      assert.equal(upload.rawsize, raw.length);
      assert.equal(upload.rawfilemd5, createHash('md5').update(raw).digest('hex'));
      assert.equal(upload.to_user_id, 'owner');
      assert.equal(upload.no_need_thumb, true);
      return Response.json({ upload_param: 'upload-token' });
    }
    if (url.pathname === '/c2c/upload') {
      const decipher = createDecipheriv('aes-128-ecb', Buffer.from(upload.aeskey, 'hex'), null);
      assert.deepEqual(Buffer.concat([decipher.update(options.body), decipher.final()]), raw);
      encryptedSize = options.body.length;
      assert.equal(upload.filesize, encryptedSize);
      return new Response(null, { headers: { 'x-encrypted-param': 'download-token' } });
    }
    assert.equal(url.pathname, '/ilink/bot/sendmessage');
    const { msg } = JSON.parse(options.body);
    assert.equal(msg.to_user_id, 'owner');
    assert.equal(msg.context_token, 'reply-context');
    items = msg.item_list;
    return Response.json({ ret: 0 });
  });
  const account = { userId: 'owner', token: 'fixture' };
  const signal = new AbortController().signal;
  const api = createILink();
  for (const [kind, name, expectedUploadType] of [
    ['video', '成片 预览.mp4', 2], ['file', '合同 定稿.pdf', 3],
    ['file', '交付包.zip', 3], ['file', '旁白 定稿.wav', 3],
  ]) {
    raw = Buffer.from('要原样上传的字节 ' + name);
    assert.deepEqual(await api.sendMedia(account, 'reply-context', { kind, name, bytes: raw }, signal, () => true), { ret: 0 });
    assert.equal(upload.media_type, expectedUploadType);
    const media = { encrypt_query_param: 'download-token', aes_key: Buffer.from(upload.aeskey).toString('base64'), encrypt_type: 1 };
    assert.deepEqual(items, kind === 'video'
      ? [{ type: 5, video_item: { media, video_size: encryptedSize } }]
      : [{ type: 4, file_item: { media, file_name: name, len: String(raw.length) } }]);
  }
  const calls = globalThis.fetch.mock.callCount();
  await assert.rejects(api.sendMedia(account, 'reply-context', { kind: 'voice', name: 'voice.silk', bytes: raw }, signal, () => true), /媒体类型无效/);
  assert.equal(globalThis.fetch.mock.callCount(), calls);
});

test('同群桌面私聊不清微信回传上下文，公开发言仍清空且私聊零外泄', async (t) => {
  const store = new Store();
  const room = store.createRoom({ name: '微信上下文', members: ['gpt', 'dsh'], cwd: data, permission: 'readonly', collab: false });
  const calls = [];
  const hub = new Hub(store, { run(agent, opts) {
    const { promise, resolve } = Promise.withResolvers();
    calls.push({ agent, prompt: opts.prompt, finish: resolve });
    return { done: promise, kill() { resolve({ ok: false, error: '已停止', steps: [], session: null }); } };
  } });
  const sent = [];
  const account = { botId: 'bot', userId: 'wx-owner', token: 'fixture-token', baseUrl: ILINK_BASE, roomId: room.id, cursor: '' };
  const bridge = new WeChatBridge({ hub, store, agentName: (id) => AGENTS[id].name, saveAccount() {}, api: {
    updates: (_account, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({}), { once: true })),
    send: async (_account, context, text) => { sent.push([context, text]); return { ret: 0 }; },
  } });
  hub.on('event', (event) => bridge.onHubEvent(event));
  const until = async (condition) => { for (let i = 0; i < 200 && !condition(); i++) await delay(10); assert.ok(condition(), '等待微信回传超时'); };
  t.after(() => { bridge.close(); hub.shutdown(); });
  bridge.start(account);
  const receive = (id, token, text) => {
    bridge.receive(account, { message_type: 1, message_id: id, from_user_id: account.userId, context_token: token, item_list: [{ type: 1, text_item: { text } }] });
    return store.getMessages(room.id).findLast((m) => m.from === 'user').wechatOrigin;
  };
  const firstOrigin = receive('wx-1', 'ctx-1', '@ChatGPT 帮我看下今天的排期');
  await until(() => calls.length === 1);
  // 同群本机用户的私聊、同事的私聊都不算公开发言：不能清掉这次微信回传的上下文
  hub.post(room.id, { from: 'user', dm: 'gpt', text: '桌面私聊：别发到微信' });
  hub.post(room.id, { from: 'dsh', pm: 'gpt', text: '同事私聊：也别发出去' });
  hub.post(room.id, { from: 'user', pm: 'gpt', text: '转述的私聊：同样别发' });
  await delay(20);
  calls[0].finish({ ok: true, text: '公开回答：今天的排期已经看过', steps: [], session: 'gpt-s' });
  await until(() => sent.length === 1);
  assert.deepEqual(sent, [['ctx-1', 'ChatGPT：公开回答：今天的排期已经看过']]);
  assert.ok(firstOrigin);
  assert.ok(!sent.some(([, text]) => /别发到微信|也别发出去|同样别发/.test(text)), '私聊内容零外泄');
  // 同群公开发言仍然清空上下文：迟到的回复不能再外发
  const secondOrigin = receive('wx-2', 'ctx-2', '@ChatGPT 再看下明天');
  await until(() => calls.length === 2);
  hub.post(room.id, { from: 'user', text: '桌面上的公开发言' });
  await delay(20);
  calls[1].finish({ ok: true, text: '公开回答：明天也看过了', steps: [], session: 'gpt-s' });
  await delay(80);
  assert.notEqual(secondOrigin, firstOrigin);
  assert.equal(sent.length, 1, '公开发言后原微信上下文已清空，回复不外发');
  // 新的微信消息重新建立上下文后照常回传
  receive('wx-3', 'ctx-3', '@ChatGPT 后天呢');
  await until(() => calls.length === 3);
  calls[2].finish({ ok: true, text: '公开回答：后天也排上了', steps: [], session: 'gpt-s' });
  await until(() => sent.length === 2);
  assert.deepEqual(sent.at(-1), ['ctx-3', 'ChatGPT：公开回答：后天也排上了']);
});
