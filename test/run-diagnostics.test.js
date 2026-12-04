import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyDiagnostic, anthropicEvidence, RunDiagnostics } from '../lib/run-diagnostics.js';
import { engineCapabilities } from '../lib/engine-capabilities.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-diag-'));
process.env.CLAWCHAT_HOME = root;
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');
after(() => fs.rmSync(root, { recursive: true, force: true }));
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('等待假回合超时');
}

test('能力表逐种覆盖实际运行方式', () => {
  const ids = new Set(engineCapabilities.map(e => e.mode));
  assert.equal(ids.size, 15);
  for (const id of ['codex', 'claude', 'glm', 'deepseek', 'api', 'dsh', 'workbuddy', 'doubao', 'kimi', 'cursor', 'grok-acp', 'grok-stream', 'gemini-stream', 'gemini-api', 'gemini-acp']) assert.ok(ids.has(id));
  assert.ok(engineCapabilities.every(e => e.approval && e.attachments && e.usage && e.steer && e.session));
});

test('主流事件保留真实零，子代理、猜测值与敏感字段不进入摘要', () => {
  const row = {};
  const report = event => applyDiagnostic(row, event);
  anthropicEvidence({ type: 'assistant', parent_tool_use_id: 'other', message: { model: 'other', usage: { cache_read_input_tokens: 99 } } }, report);
  assert.deepEqual(row, {});
  anthropicEvidence({ type: 'assistant', message: { model: 'real-model', content: 'secret', usage: { cache_read_input_tokens: 0, cache_creation_input_tokens: 12 } } }, report);
  assert.deepEqual([row.model, row.cacheRead, row.cacheWrite, row.cacheScope], ['real-model', 0, 12, 'last-call']);
  anthropicEvidence({ type: 'result', usage: { cache_read_input_tokens: 10 } }, report);
  assert.deepEqual([row.cacheRead, row.cacheWrite, row.cacheScope], [10, null, 'cli-result']);
  report({ source: 'cli-init', model: 'sk-secret', effort: {}, cacheScope: 'last-call', cacheRead: -2, cacheWrite: '0' });
  assert.equal(row.model, 'real-model'); assert.equal(row.cacheRead, 10); assert.ok(!JSON.stringify(row).includes('secret'));
});

test('经过 Hub 持久化相邻两轮，私聊单列，旧会话、错误和中断可读，清空不会复活旧数据', async () => {
  const store = new Store();
  const room = store.createRoom({ name: '工作', cwd: root, members: ['claude', 'gpt'], collab: false });
  const callbacks = [];
  const run = (agent, opts) => {
    const { promise, resolve } = Promise.withResolvers();
    callbacks.push({ opts, finish: resolve });
    return { done: promise, kill() { resolve({ ok: false, error: 'do-not-save-this-error', steps: [] }); } };
  };
  const hub = new Hub(store, { run, imageBytes: async () => 0 });
  assert.deepEqual(hub.diagnostics.list(room.id, null), []);
  hub.postUserMessage(room.id, '@Claude 第一轮');
  await until(() => callbacks.length === 1);
  callbacks[0].opts.onDiagnostic({ mode: 'claude', requestModel: 'wanted', source: 'provider', model: 'returned', session: 'new', cacheRead: 0, cacheScope: 'last-call' });
  callbacks[0].finish({ ok: true, text: '已完成', steps: [], session: 'private-session-secret' });
  await until(() => !hub.runs.size);
  hub.postUserMessage(room.id, '@Claude 第二轮');
  await until(() => callbacks.length === 2);
  assert.equal(callbacks[1].opts.session, 'private-session-secret');
  callbacks[1].opts.onDiagnostic({ session: 'resumed' });
  callbacks[1].finish({ ok: true, text: '完成', steps: [], model: '来自旧消息的回退', session: 'private-session-secret' });
  await until(() => !hub.runs.size);
  const disk = new RunDiagnostics(new Store());
  const [next, first] = disk.list(room.id, null);
  assert.equal(first.cacheRead, 0); assert.equal(first.model, 'returned'); assert.equal(next.model, null);
  assert.deepEqual([next.status, next.requestedResume, next.session], ['ok', true, 'resumed']);
  hub.postUserMessage(room.id, '只在私聊出现', [], 'gpt');
  await until(() => callbacks.length === 3);
  callbacks[2].finish({ ok: false, error: 'do-not-save-this-error', steps: [], session: null });
  await until(() => !hub.runs.size);
  assert.equal(disk.list(room.id, 'gpt')[0].status, 'failed');
  assert.equal(disk.list(room.id, null).length, 2);
  assert.deepEqual(disk.list(room.id, 'claude'), []);
  assert.doesNotMatch(fs.readFileSync(disk.file(room.id), 'utf8'), /private-session-secret|只在私聊出现|do-not-save-this-error|旧消息的回退/);

  hub.postUserMessage(room.id, '@Claude 第三轮');
  await until(() => callbacks.length === 4);
  disk.recover(room.id);
  assert.equal(disk.list(room.id, null)[0].status, 'interrupted');
  hub.clearRoom(room.id, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(disk.list(room.id, null), []);
  assert.deepEqual(disk.list(room.id, 'gpt'), []);
});

test('分身、用户停止与程序退出独立记录；不完整的回报不推断会话结果', async () => {
  const store = new Store();
  const room = store.createRoom({ name: '工作', cwd: root, members: ['claude', 'gpt'] });
  const db = new RunDiagnostics(store);
  for (const stopped of [false, true]) {
    const run = { roomId: room.id, agent: 'claude', peer: 'gpt', threads: { gpt: 'gpt' }, startedAt: Date.now(), stopped };
    const handle = db.run('claude', run, { side: true, session: 'not-stored' },
      () => ({ done: Promise.resolve({ ok: false }), kill() {} }), () => !stopped);
    await handle.done;
  }
  const rows = db.list(room.id, 'gpt');
  assert.deepEqual(rows.map(r => [r.status, r.side, r.session]), [['stopped', true, null], ['interrupted', true, null]]);
  assert.deepEqual(db.list(room.id, null), []);
});
