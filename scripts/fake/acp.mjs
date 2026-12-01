// 本地 ACP 假程序，用来测试会话重开、附件路径和权限回执。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';

export function fakeAcp(engine) {
  const dataDir = process.env.CLAWCHAT_HOME;
  if (!dataDir) throw new Error('假 ACP 必须指定 CLAWCHAT_HOME');
  const dir = path.join(dataDir, 'fake-acp', engine);
  fs.mkdirSync(dir, { recursive: true });
  const label = engine === 'dsh' ? 'DeepSeek Harness' : 'Gemini';
  const patchAt = process.argv.indexOf('--patch');
  const config = patchAt < 0 ? null : fs.readFileSync(process.argv[patchAt + 1], 'utf8');
  const flash = '["deepseek-official","deepseek-flash"]';
  const legacyFlash = '["deepseek-official","deepseek-v4-flash"]';
  const hasVision = /^\s+model: deepseek-flash$/m.test(config || '');
  let session;
  let ask;
  const send = (data) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...data })}\n`);
  const reply = (id, result) => send({ id, result });
  const update = (data) => send({ method: 'session/update', params: { sessionId: session.id, update: data } });
  const persist = () => fs.writeFileSync(path.join(dir, `${session.id}.json`), JSON.stringify(session));
  const configOptions = () => engine !== 'dsh' ? [] : [
    {
      id: 'model', category: 'model', type: 'select', currentValue: session.model,
      options: [{ group: 'deepseek-official', name: 'DeepSeek', options: [{ value: flash, name: 'DeepSeek-V4.1-Flash' }] }],
    },
    {
      id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: session.effort,
      options: (session.model === flash ? ['off', 'low', 'high', 'max'] : ['high']).map((value) => ({ value, name: value })),
    },
  ];
  function finish(req, decision) {
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `（假的 ${label}）${decision || '做完了'}` } });
    reply(req.id, { stopReason: 'end_turn' });
  }
  const input = readline.createInterface({ input: process.stdin });
  input.on('line', (line) => {
    const req = JSON.parse(line);
    const p = req.params || {};
    if (req.id === ask?.id && !req.method) {
      const pending = ask;
      ask = null;
      const approved = req.result?.outcome?.optionId === 'allow';
      session.decisions.push(approved);
      persist();
      finish(pending.turn, approved ? '已允许本次' : '已拒绝');
      return;
    }
    switch (req.method) {
      case 'initialize':
        reply(req.id, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: engine === 'agy' || hasVision }, sessionCapabilities: { close: {}, resume: {} } } });
        break;
      case 'session/new':
        session = { id: randomUUID(), cwd: p.cwd, turns: [], decisions: [], config, args: process.argv.slice(2),
          ...(engine === 'dsh' && { model: hasVision ? flash : legacyFlash, effort: 'high' }) };
        persist();
        reply(req.id, { sessionId: session.id, configOptions: configOptions() });
        break;
      case 'session/resume': {
        const file = path.join(dir, `${p.sessionId}.json`);
        if (!fs.existsSync(file)) { send({ id: req.id, error: { code: -32602, message: 'session not found' } }); break; }
        if (engine === 'dsh' && fs.existsSync(file + '.busy')) {
          send({ id: req.id, error: { code: -32603, message: 'Internal error', data: { details: `session "${p.sessionId}" is already owned by an active write handle` } } });
          break;
        }
        session = JSON.parse(fs.readFileSync(file, 'utf8'));
        session.args = process.argv.slice(2);
        reply(req.id, { configOptions: configOptions() });
        break;
      }
      case 'session/set_config_option':
        if (p.configId === 'model' && p.value === flash) session.model = p.value;
        else if (p.configId === 'reasoning_effort' && session.model === flash && ['low', 'high', 'max'].includes(p.value)) session.effort = p.value;
        else { send({ id: req.id, error: { code: -32602, message: 'unsupported setting' } }); break; }
        persist();
        reply(req.id, { configOptions: configOptions() });
        break;
      case 'session/prompt': {
        const body = p.prompt.filter((block) => block.type === 'text').map((block) => block.text).join('\n');
        session.turns.push(body);
        if (engine === 'dsh') session.images = (session.images || 0) + p.prompt.filter((block) => block.type === 'image').length;
        persist();
        if (!/审批测试/.test(body)) { finish(req); break; }
        const id = `approval-${randomUUID()}`;
        const toolCallId = `tool-${req.id}`;
        ask = { id, turn: req };
        const rawInput = engine === 'agy' ? { CommandLine: 'echo test' } : { command: 'echo test', cwd: session.cwd };
        update({ sessionUpdate: 'tool_call', kind: 'execute', toolCallId, title: '测试权限请求', rawInput });
        send({ id, method: 'session/request_permission', params: {
          sessionId: session.id, toolCall: { toolCallId }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }],
        } });
        break;
      }
      case 'session/close': reply(req.id, {}); break;
    }
  });
  return new Promise((resolve) => input.once('close', resolve));
}
