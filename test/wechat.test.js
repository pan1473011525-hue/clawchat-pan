import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ILINK_BASE, ilinkBase } from '../integrations/wechat/ilink.js';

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
