// 假 app-server：只读写测试目录，不连接 OpenAI；模拟回执、续聊和收尾竞态。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const home = process.env.CLAWCHAT_HOME;
if (!home) throw new Error('假 Codex 必须指定 CLAWCHAT_HOME');
const dir = path.join(home, 'fake-codex');
fs.mkdirSync(dir, { recursive: true });
if (process.argv[2] === '--fake-detached-child') {
  const file = path.join(dir, 'child.pid');
  fs.writeFileSync(file + '.tmp', String(process.pid));
  fs.renameSync(file + '.tmp', file);
  await new Promise(resolve => setTimeout(resolve, 60000));
  process.exit(1);
}
const scenario = process.env.FAKE_CODEX_RPC_SCENARIO || '';
const log = process.env.FAKE_CODEX_RPC_LOG;
const send = (data) => process.stdout.write(`${JSON.stringify(data)}\n`);
const reply = (id, result) => send({ id, result });
const reject = (id, message) => send({ id, error: { code: -32602, message } });
let sid, turn, timer, approval, text = '', extras = [];
let imagesEnabled = true;
const finishedTurns = [];
const event = (method, data) => {
  if (process.env.FAKE_CODEX_EVENT_LOG) fs.appendFileSync(process.env.FAKE_CODEX_EVENT_LOG,
    JSON.stringify({ method, threadId: sid, turnId: turn, type: data.item?.type }) + '\n');
  send({ method, params: { threadId: sid, turnId: turn, ...data } });
};
const finish = (status = 'completed') => {
  if (!turn) return;
  const extra = extras.length ? `\n（中途收到 ${extras.length} 条新消息，最后一条：${extras.at(-1).slice(0, 3000)}）` : '';
  if (scenario === 'diagnostics') {
    event('thread/tokenUsage/updated', { tokenUsage: { last: { cachedInputTokens: 0 }, total: { cachedInputTokens: 719 } } });
    event('thread/tokenUsage/updated', { turnId: '上一轮', tokenUsage: { last: { cachedInputTokens: 512 } } });
    event('model/rerouted', { toModel: 'fixture-reported' });
  }
  if (imagesEnabled && scenario === 'native-grid' && status === 'completed') {
    const item = { type: 'imageGeneration', id: 'native-grid-image' };
    event('item/started', { item });
    event('item/completed', { item: { ...item, status: 'completed', result: 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAN0lEQVR4nAXBMREAQAgEsZWAAoaSEgGIoEbJKUHJC/wEwPCgi4V0y47cSsG0zcao5kBrUuhK7wPE9Arh5+nICgAAAABJRU5ErkJggg==' } });
  }
  if (['usage', 'compact'].includes(scenario)) event('thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens: 42 }, total: { totalTokens: 100 }, modelContextWindow: 65536 } });
  if (status === 'completed' && scenario !== 'no-final') event('item/completed', { item: { type: 'agentMessage', id: 'final', phase: 'final_answer', text: text + extra } });
  const error = scenario === 'context-exceeded' ? { message: '发生错误', codexErrorInfo: 'contextWindowExceeded' } : { message: '假 Codex 这一轮失败' };
  event('turn/completed', { turn: { id: turn, status, items: [], error: status === 'failed' ? error : null } });
  if (scenario === 'late-old-turn' && status === 'completed') finishedTurns.push({ threadId: sid, turnId: turn });
  turn = null;
};
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (log) fs.appendFileSync(log, `${JSON.stringify(m)}\n`);
  const p = m.params || {};
  if (!m.method) {
    if (approval && m.id === approval) {
      approval = null;
      text = `（假的 ChatGPT）${m.result?.decision === 'accept' ? '已允许本次' : '已拒绝'}`;
      finish();
    }
    return;
  }
  if (m.method === 'initialize') reply(m.id, { userAgent: 'clawchat-fake' });
  else if (m.method === 'initialized') return;
  else if (m.method === 'project/list' || m.method === 'project/create') {
    const file = path.join(dir, 'projects.json');
    const projects = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    if (m.method === 'project/list') return reply(m.id, { data: Object.values(projects), nextCursor: null });
    const project = projects[p.idempotencyKey] || { ...p, id: crypto.randomUUID() };
    projects[p.idempotencyKey] = project;
    fs.writeFileSync(file, JSON.stringify(projects));
    reply(m.id, { project });
  } else if (['thread/read', 'thread/name/set', 'thread/metadata/update'].includes(m.method)) {
    const file = path.join(dir, `${p.threadId}.json`);
    if (!fs.existsSync(file)) return reject(m.id, 'session not found');
    const thread = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (m.method === 'thread/read') return reply(m.id, { thread: { ...thread, id: p.threadId } });
    if (m.method === 'thread/name/set' && scenario === 'name-unavailable') {
      return send({ id: m.id, error: { code: -32601, message: 'unknown method' } });
    }
    if (m.method === 'thread/name/set') thread.name = p.name;
    else thread.projectId = p.projectId;
    fs.writeFileSync(file, JSON.stringify(thread));
    reply(m.id, m.method === 'thread/name/set' ? {} : { thread: { ...thread, id: p.threadId } });
  }
  // 回传已有文件时，按测试账户实际配置的服务名生成这一轮的覆盖。
  else if (m.method === 'config/read') {
    const fixture = path.join(dir, 'mcp-servers.json');
    const mcp = fs.existsSync(fixture) ? JSON.parse(fs.readFileSync(fixture, 'utf8'))
      : scenario === 'mcp-still-on' ? { leftover: { command: 'x', enabled: true } } : {};
    reply(m.id, { config: { mcp_servers: mcp } });
  }
  else if (['thread/start', 'thread/resume', 'thread/fork'].includes(m.method)) {
    imagesEnabled = p.config?.['features.image_generation'] !== false && !process.argv.includes('features.image_generation=false');
    if ('historyMode' in p) return reject(m.id, 'historyMode is not a ThreadStartParams field');
    if (p.threadId && (!fs.existsSync(path.join(dir, `${p.threadId}.json`)) || scenario === 'missing-session')) return reject(m.id, 'session not found');
    sid = m.method === 'thread/resume' ? p.threadId : `fake-codex-${crypto.randomUUID()}`;
    if (scenario === 'wrong-session') sid = `fake-codex-${crypto.randomUUID()}`;
    if (scenario === 'fork-reuses-parent' && m.method === 'thread/fork') sid = p.threadId;
    if (!p.ephemeral && m.method === 'thread/start') fs.writeFileSync(path.join(dir, `${sid}.json`), JSON.stringify(p));
    const saved = m.method === 'thread/resume' ? JSON.parse(fs.readFileSync(path.join(dir, `${p.threadId}.json`), 'utf8')) : p;
    if (m.method === 'thread/resume' && finishedTurns.length === 2) {
      const stale = finishedTurns[0];
      send({ method: 'item/completed', params: { ...stale, item: { id: 'stale', type: 'agentMessage', phase: 'final_answer', text: '迟到的第一轮回复' } } });
      send({ method: 'turn/completed', params: { threadId: stale.threadId, turn: { id: stale.turnId, status: 'completed' } } });
    }
    reply(m.id, { thread: { id: sid, projectId: saved.projectId, name: saved.name, historyMode: 'paginated' }, model: p.model || 'gpt-fake', reasoningEffort: 'medium' });
  } else if (m.method === 'thread/inject_items') {
    if (scenario === 'no-inject') return send({ id: m.id, error: { code: -32601, message: 'unknown method' } });
    if (p.threadId !== sid) return reject(m.id, 'wrong session');
    reply(m.id, {});
  } else if (m.method === 'turn/start') {
    if (scenario === 'reject-after-inject') return reject(m.id, 'turn refused');
    turn = crypto.randomUUID();
    extras = [];
    const file = path.join(home, 'fake-replies', 'codex.txt');
    // 提示词里出现「分身答应要做的事现在去做」（分身已经替它回过话）时照做；群聊每轮结尾那句「没有要说的就只回 [PASS]」不在此列，照常回「做完了」；fake-replies 指定了内容的话优先
    const firstText = (p.input || []).find((x) => x?.type === 'text' && typeof x.text === 'string')?.text || '';
    text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8')
      : /分身答应要做的事现在去做/.test(firstText) ? '[PASS]' : '（假的 ChatGPT）做完了';
    fs.rmSync(file, { force: true });
    reply(m.id, { turn: { id: turn, status: 'inProgress', items: [] } });
    event('turn/started', { turn: { id: turn, status: 'inProgress', items: [] } });
    event('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'echo 假的 ChatGPT 在干活' } });
    if (p.approvalPolicy === 'on-request' && /审批测试/.test(firstText)) {
      approval = 903;
      send({ method: 'item/commandExecution/requestApproval', id: approval, params: { threadId: sid, turnId: turn, itemId: 'cmd', command: 'echo test', cwd: p.cwd, reason: '测试权限请求', availableDecisions: ['accept', 'decline'] } });
      return;
    }
    if (scenario === 'usage') {
      const img = p.input.find((x) => x.type === 'localImage');
      // 模拟工具主动重看同图，随后同一事件重发；后者只按 item.id 去重，前者必须计入新图片。
      if (img) for (let i = 0; i < 2; i++) event('item/completed', { item: { id: 'view', type: 'imageView', path: img.path } });
    }
    if (scenario === 'compact') event('item/completed', { item: { id: 'compact', type: 'contextCompaction' } });
    if (scenario === 'events') {
      event('item/completed', { item: { id: 'thinking', type: 'reasoning', summary: ['正在检查要求'] } });
      event('item/completed', { item: { id: 'edit', type: 'fileChange', changes: [{ path: path.join(p.cwd, 'a.js') }] } });
      event('item/started', { item: { id: 'mcp', type: 'mcpToolCall', server: 'fake', tool: 'test' } });
      event('item/completed', { item: { id: 'web', type: 'webSearch', query: '假搜索' } });
      event('item/completed', { item: { id: 'compact', type: 'contextCompaction' } });
      event('turn/plan/updated', { plan: [{ step: '检查', status: 'completed' }] });
      event('item/completed', { item: { id: 'comment', type: 'agentMessage', text: '我先看一下', phase: 'commentary' } });
      send({ method: 'item/commandExecution/requestApproval', id: 900, params: { threadId: sid, turnId: turn } });
      send({ method: 'item/permissions/requestApproval', id: 901, params: { threadId: sid, turnId: turn } });
      send({ method: 'item/tool/requestUserInput', id: 902, params: { threadId: sid, turnId: turn } });
    }
    if (scenario === 'crash') return process.exit(2);
    if (scenario === 'stop-tree') {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--fake-detached-child'], { detached: true, stdio: 'ignore' });
      child.unref();
      return;
    }
    timer = setTimeout(() => finish(['fail-turn', 'context-exceeded'].includes(scenario) ? 'failed' : 'completed'), Number(process.env.FAKE_CODEX_SECS || process.env.FAKE_SECS || 6) * 1000);
  } else if (m.method === 'turn/steer') {
    if (!turn || p.expectedTurnId !== turn) return reject(m.id, 'no active turn');
    if (scenario === 'reject-steer') return reject(m.id, 'no active turn');
    const accepted = turn;
    if (scenario === 'usage') {
      const img = p.input.find((x) => x.type === 'localImage');
      if (img) event('item/completed', { item: { id: `steer-view-${m.id}`, type: 'imageView', path: img.path } });
    }
    if (scenario === 'reject-after-complete') {
      clearTimeout(timer);
      finish();
      return setTimeout(() => reject(m.id, 'no active turn'), 40);
    }
    const raw = (p.input || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
    const summary = raw.match(/^\[[^\]\n]*\] .*$/m)?.[0] || raw;
    // 只报告收到什么，不把提示词里的私聊标签、@ 原样回显成真的私聊或接力。
    extras.push(summary.replace(/@/g, '＠').replace(/</g, '＜').replace(/>/g, '＞'));
    if (scenario === 'complete-before-steer-reply') {
      clearTimeout(timer);
      finish();
      setTimeout(() => reply(m.id, { turnId: accepted }), 40);
    } else reply(m.id, { turnId: accepted });
  } else if (m.method === 'turn/interrupt') {
    clearTimeout(timer);
    reply(m.id, {});
    finish('interrupted');
  } else if (m.id !== undefined) reject(m.id, 'unknown method');
});
rl.on('close', () => {
  clearTimeout(timer);
  if (scenario === 'slow-eof' && sid && log) {
    setTimeout(() => {
      fs.appendFileSync(log, JSON.stringify({ method: 'fake/closed', params: { threadId: sid } }) + '\n');
    }, 650);
  }
});
