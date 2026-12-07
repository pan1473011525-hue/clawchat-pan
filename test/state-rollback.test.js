import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// 往返验收：0.8.5 与工作树（0.8.6 修复版）轮流打开同一个数据目录。
// 旧端用 `git archive` 按完整基线 SHA 导出真实 0.8.5 代码，不能手写旧数据冒充旧端；四个阶段各起一个独立
// Node 进程，全部使用真实的 Store / Hub（假 AI 只在进程内注入，不连真模型），逐步核对落盘结果。
const BASE = 'ba250248a202e5e8ea3c77e98f8eb056c45af0ea';
const ROOT = path.resolve(import.meta.dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-086-roundtrip-'));
const data = path.join(work, 'data');
const oldRoot = path.join(work, 'old-0.8.5');
const reportsDir = path.join(work, 'reports');
const phaseScript = path.join(work, 'phase.mjs');
test.after(() => fs.rmSync(work, { recursive: true, force: true }));

fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(reportsDir, { recursive: true });
const tarFile = path.join(work, 'old-0.8.5.tar');
execFileSync('git', ['-C', ROOT, 'archive', '--format=tar', '-o', tarFile, BASE], { stdio: 'pipe' });
fs.mkdirSync(oldRoot, { recursive: true });
execFileSync('tar', ['-xf', tarFile, '-C', oldRoot], { stdio: 'pipe' });

// 先证明确实导出的是旧代码、新端确实是工作树，不是同一份代码换了个参数。
assert.equal(JSON.parse(fs.readFileSync(path.join(oldRoot, 'package.json'), 'utf8')).version, '0.8.5');
assert.equal(fs.existsSync(path.join(oldRoot, 'test', 'state-rollback.test.js')), false, '旧端没有本次新增的测试');
// 版本身份按「实际加载目录」核对：旧端是测试内 git archive 按基线 SHA 导出的目录，新端是当前工作树。
// 不再用私有变量名识别版本，免得正确实现改名后跨版本测试失效。
assert.notEqual(fs.realpathSync(oldRoot), fs.realpathSync(ROOT));
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
assert.notEqual(sha256(path.join(oldRoot, 'lib', 'hub.js')), sha256(path.join(ROOT, 'lib', 'hub.js')), '旧端与工作树的代码必须不同');

// 每个阶段：在指定端打开真实 Store / Hub，按剧本发言，落盘后写回执。假 AI 的会话编号带阶段名，方便核对落盘。
fs.writeFileSync(phaseScript, String.raw`
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, action, home, reportPath] = process.argv.slice(2);
process.env.CLAWCHAT_HOME = home;
const { Store } = await import(pathToFileURL(path.join(root, 'lib', 'store.js')).href);
const { Hub } = await import(pathToFileURL(path.join(root, 'lib', 'hub.js')).href);
const calls = [];
const runner = (agent, opts) => {
  const n = calls.length + 1;
  const fail = action === 'old-create' && agent === 'claude' && String(opts.prompt).includes('制作一份文字副本');
  const session = fail ? null : 'sess-' + action + '-' + agent + '-' + n;
  calls.push({ agent, session: opts.session || null, returned: session, prompt: String(opts.prompt || '') });
  return {
    done: Promise.resolve(fail
      ? { ok: false, error: '假磁盘满了', steps: [], session: null }
      : { ok: true, text: '[' + action + '] ' + agent + ' 的假回执', steps: [], session }),
    kill() {},
  };
};
const store = new Store();
let room;
if (action === 'old-create') {
  room = store.createRoom({ name: '往返验收', cwd: path.join(home, 'work'), members: ['claude', 'gpt', 'gemini'], collab: false, permission: 'project' });
} else {
  room = store.listRooms().find((r) => !r.archivedJoint);
  if (!room) throw new Error('找不到旧端建的群');
}
const hub = new Hub(store, { run: runner });
const idle = async () => {
  for (let i = 0; i < 600; i++) {
    if (!hub.runs.size && !hub.wanted.size && !hub.sideRuns.size) {
      await new Promise((r) => setTimeout(r, 40));
      if (!hub.runs.size && !hub.wanted.size && !hub.sideRuns.size) return;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('假回合没有跑完：' + action);
};
if (action === 'old-create') {
  hub.postUserMessage(room.id, '@Claude 请制作一份文字副本，代号 A1，保留水印。');
  await idle();
  hub.postUserMessage(room.id, '只给 Gemini 的私聊：代号 P1', [], 'gemini');
  await idle();
} else if (action === 'new-speak') {
  hub.postUserMessage(room.id, '@Claude 新端接手：请把校对结果贴出来，代号 B2。');
  await idle();
} else if (action === 'old-change') {
  hub.postUserMessage(room.id, '@GPT 旧端继续发言：改由 ChatGPT 接手，代号 C3。');
  await idle();
} else if (action === 'new-followup') {
  hub.postUserMessage(room.id, '追问：按最近点名的那位继续处理，代号 D4。');
  await idle();
} else throw new Error('未知阶段：' + action);
const report = {
  action,
  roomId: room.id,
  code: { root: fs.realpathSync(root) },
  calls,
  messages: store.getMessages(room.id).map((m) => ({ seq: m.seq, from: m.from, text: m.text, dm: m.dm || '', pm: m.pm || '', ts: m.ts })),
  state: JSON.parse(JSON.stringify(store.getState(room.id))),
  room: JSON.parse(JSON.stringify({ lastMention: room.lastMention, mentionCursor: room.mentionCursor, last: room.last, members: room.members, defaultTarget: room.defaultTarget })),
};
fs.writeFileSync(reportPath, JSON.stringify(report));
await hub.shutdown();
process.exit(0);
`);

function runPhase(side, action) {
  const report = path.join(reportsDir, action + '.json');
  const result = spawnSync(process.execPath, [phaseScript, side === 'old' ? oldRoot : ROOT, action, data, report], {
    encoding: 'utf8',
    timeout: 180000,
    env: {
      ...process.env,
      CLAWCHAT_HOME: data,
      HOME: work,
      TMPDIR: work,
      CODEX_HOME: path.join(work, 'codex-home'),
      CLAWCHAT_FAKE_HOME: path.join(work, 'fake'),
    },
  });
  assert.equal(result.status, 0, `${side === 'old' ? '旧端' : '新端'}阶段 ${action} 进程失败：\n${result.stdout || ''}\n${result.stderr || ''}`);
  return JSON.parse(fs.readFileSync(report, 'utf8'));
}
const readRooms = () => JSON.parse(fs.readFileSync(path.join(data, 'rooms.json'), 'utf8'));
const readState = (id) => JSON.parse(fs.readFileSync(path.join(data, 'rooms', id, 'state.json'), 'utf8'));
const readMessages = (id) => fs.readFileSync(path.join(data, 'rooms', id, 'messages.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map((line) => JSON.parse(line));
const lastPublic = (messages) => messages.filter((m) => m.from !== 'system' && !m.dm && !m.pm).at(-1);
const seqOf = (messages, needle) => messages.find((m) => String(m.text || '').includes(needle))?.seq;
const assertSeq = (messages) => assert.deepEqual(messages.map((m) => m.seq), messages.map((_, i) => i), '消息序号必须连续、每个位置只写一条');
const assertCursor = (rooms, messages) => {
  const last = lastPublic(messages);
  assert.deepEqual(rooms[0].mentionCursor, { seq: last.seq, ts: last.ts }, 'mentionCursor 跟最后一条公开消息对齐');
  assert.equal(rooms[0].last.seq, last.seq, '侧栏最后一条跟最后一条公开消息对齐');
};

test('0.8.5 与 0.8.6 往返：点名、会话、丢失回执和私聊在四个独立进程间不丢不乱', { timeout: 240000 }, () => {
  // 1. 旧端建群点名落盘：制作任务失败留下一条「丢失」，再留一条只给 Gemini 的私聊。
  const p1 = runPhase('old', 'old-create');
  assert.equal(p1.code.root, fs.realpathSync(oldRoot), '旧端进程从导出的 0.8.5 目录加载真实代码');
  const roomId = p1.roomId;
  let rooms = readRooms();
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].lastMention, 'claude', '旧端把单点名的成员落盘');
  assert.equal(rooms[0].defaultTarget, 'last');
  let messages = readMessages(roomId);
  assertSeq(messages);
  assert.deepEqual(messages.map((m) => m.seq), p1.messages.map((m) => m.seq));
  const effectSeq = seqOf(messages, '制作一份文字副本');
  const dmSeq = seqOf(messages, '只给 Gemini 的私聊');
  assert.equal(effectSeq, 0);
  assert.ok(dmSeq > effectSeq);
  assert.equal(messages[dmSeq].dm, 'gemini', '私聊只记在 Gemini 名下');
  assert.equal(messages[dmSeq].pm, undefined);
  assertCursor(rooms, messages);
  let state = readState(roomId);
  assert.equal(state.effectRuns?.claude?.status, 'lost', '旧制作任务回执丢失');
  assert.equal(state.effectRuns.claude.through, effectSeq, '丢失水位就是那条旧制作任务');
  assert.equal(state.sessions.claude, undefined, '失败的第一轮不保存会话');
  assert.equal(state.sessions.gemini, 'sess-old-create-gemini-2', '旧端落盘了 Gemini 私聊的会话');
  assert.equal(state.cursors.claude, -1, '失败回合的读取进度退回');
  assert.equal(state.cursors.gemini, dmSeq);
  assert.deepEqual(p1.calls.map((c) => c.agent), ['claude', 'gemini']);
  assert.ok(p1.calls.filter((c) => c.agent !== 'gemini').every((c) => !c.prompt.includes('只给 Gemini 的私聊')), '私聊不混进别的成员');
  assert.ok(p1.calls[1].prompt.includes('只给 Gemini 的私聊'));

  // 2. 新端发言：给 Claude 一条新的非制作指令，成功以后只解除那条旧制作丢失，旧任务原文不重放。
  const p2 = runPhase('new', 'new-speak');
  assert.equal(p2.code.root, fs.realpathSync(ROOT), '新端进程从当前工作树加载代码');
  assert.equal(p2.roomId, roomId);
  messages = readMessages(roomId);
  assertSeq(messages);
  assert.ok(messages.length > p1.messages.length);
  const b2 = seqOf(messages, '新端接手');
  assert.ok(b2 > p1.messages.at(-1).seq, '新端发言接在旧消息后面');
  state = readState(roomId);
  assert.equal(state.effectRuns?.claude, undefined, '新指令成功后才解除旧制作丢失');
  assert.equal(state.sessions.claude, 'sess-new-speak-claude-1', '成功以后才换会话绑定');
  assert.equal(state.cursors.claude, b2, '读取进度越过旧 lost 到新指令');
  rooms = readRooms();
  assertCursor(rooms, messages);
  assert.equal(rooms[0].lastMention, 'claude');
  assert.equal(messages.filter((m) => String(m.text || '').includes('制作一份文字副本')).length, 1, '旧制作任务没有被重放成新消息');
  assert.equal(p2.calls.length, 1);
  assert.equal(p2.calls[0].agent, 'claude');
  assert.equal(p2.calls[0].session, null, 'Claude 本来没有会话');
  assert.ok(p2.calls[0].prompt.includes('新端接手'));
  assert.doesNotMatch(p2.calls[0].prompt, /【本轮用户原话】[^\n]*制作一份文字副本/, '旧制作不再作为新指令派发');
  assert.equal((p2.calls[0].prompt.match(/【本轮用户原话】/g) || []).length, 1, '本轮只执行这一条新指令');
  assert.ok(!p2.calls[0].prompt.includes('只给 Gemini 的私聊'), '别的私聊不混入');

  // 3. 旧端继续发言并改点名：读到新端清掉的丢失和新会话，不回滚；再把最近点名改成 ChatGPT。
  const p3 = runPhase('old', 'old-change');
  assert.equal(p3.code.root, fs.realpathSync(oldRoot));
  assert.equal(p3.roomId, roomId);
  state = readState(roomId);
  assert.equal(state.effectRuns?.claude, undefined, '旧端读到新端清掉的 lost，不回滚');
  assert.equal(state.sessions.claude, 'sess-new-speak-claude-1', '旧端不覆盖新端存的会话');
  rooms = readRooms();
  assert.equal(rooms[0].lastMention, 'gpt', '旧端继续发言并改点名');
  messages = readMessages(roomId);
  assertSeq(messages);
  const c3 = seqOf(messages, '改由 ChatGPT 接手');
  assert.ok(c3 > b2);
  state = readState(roomId);
  assert.equal(state.sessions.gpt, 'sess-old-change-gpt-1');
  assert.equal(state.cursors.gpt, c3);
  assert.equal(state.cursors.claude, b2, '没叫 Claude 时它的读取进度不动');
  assertCursor(rooms, messages);
  assert.equal(p3.calls.length, 1);
  assert.equal(p3.calls[0].agent, 'gpt');
  assert.equal(p3.calls[0].session, null, 'ChatGPT 本来没有会话');
  assert.ok(p3.calls[0].prompt.includes('改由 ChatGPT 接手'));
  assert.ok(!p3.calls[0].prompt.includes('只给 Gemini 的私聊'));

  // 4. 新端无 @ 追问：由最近公开单点名的 ChatGPT 接话，并且接着旧端存下的会话继续。
  const p4 = runPhase('new', 'new-followup');
  assert.equal(p4.code.root, fs.realpathSync(ROOT));
  assert.equal(p4.roomId, roomId);
  messages = readMessages(roomId);
  assertSeq(messages);
  const d4 = seqOf(messages, '按最近点名的那位继续处理');
  rooms = readRooms();
  assert.equal(rooms[0].lastMention, 'gpt', '无 @ 追问仍由最近公开单点名的成员接话');
  assert.equal(p4.calls.length, 1, '无 @ 追问只叫醒一位成员');
  assert.equal(p4.calls[0].agent, 'gpt');
  assert.equal(p4.calls[0].session, 'sess-old-change-gpt-1', '新端接着旧端存的会话');
  assert.ok(p4.calls[0].prompt.includes('按最近点名的那位继续处理'));
  assert.ok(p4.calls[0].prompt.includes('改由 ChatGPT 接手'), '续聊带上了上一轮公开上下文');
  assert.ok(!p4.calls[0].prompt.includes('只给 Gemini 的私聊'));
  state = readState(roomId);
  assert.equal(state.sessions.gpt, 'sess-new-followup-gpt-1');
  assert.equal(state.sessions.claude, 'sess-new-speak-claude-1', 'Claude 的会话没被别的成员顶掉');
  assert.equal(state.effectRuns?.claude, undefined);
  assert.equal(state.cursors.gpt, d4);
  assert.equal(state.cursors.claude, b2);
  assertCursor(rooms, messages);

  // 四个进程的私聊隔离：那段私聊只出现在被找的那一位的提示词里。
  const allCalls = [...p1.calls, ...p2.calls, ...p3.calls, ...p4.calls];
  for (const call of allCalls) {
    if (call.prompt.includes('只给 Gemini 的私聊')) assert.equal(call.agent, 'gemini', '私聊只给被找的那一位看');
  }
  assert.equal(allCalls.filter((c) => c.prompt.includes('只给 Gemini 的私聊')).length, 1, '私聊只送一次，且只送 Gemini');
});
