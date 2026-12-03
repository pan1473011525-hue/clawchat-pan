// 本地 ACP 假程序，用来测试会话重开、附件路径和权限回执。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';

export const doubaoModels = [
  { id: 'doubao-auto', name: '豆包 Auto', is_default: true, efforts: ['low', 'high'], default_effort: 'high' },
  { id: 'doubao-pro', name: '豆包 Pro', efforts: ['high', 'max'], default_effort: 'high' },
];
const doubaoModes = ['default', 'plan', 'bypass_permissions'];

export function fakeAcp(engine) {
  const dataDir = process.env.CLAWCHAT_HOME;
  if (!dataDir) throw new Error('假 ACP 必须指定 CLAWCHAT_HOME');
  const dir = path.join(dataDir, 'fake-acp', engine);
  fs.mkdirSync(dir, { recursive: true });
  const workbuddy = engine === 'workbuddy';
  const doubao = engine === 'doubao';
  const loggedOut = () => workbuddy && fs.existsSync(path.join(dataDir, 'fake-workbuddy-logged-out'));
  let waitingForLogin;
  const label = engine === 'dsh' ? 'DeepSeek Harness' : workbuddy ? 'WorkBuddy' : doubao ? '豆包' : 'Gemini';
  const valueOf = (flag) => process.argv[process.argv.indexOf(flag) + 1];
  const transient = workbuddy && process.argv.includes('--no-session-persistence');
  const buddyModels = [
    { modelId: 'default', name: 'Auto', _meta: { supportsImages: true, effortOptions: [{ value: 'low' }, { value: 'high' }] } },
    { modelId: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', _meta: { supportsImages: false, effortOptions: [{ value: 'disabled' }, { value: 'high' }, { value: 'max' }] } },
    { modelId: 'hunyuan-fast', name: 'Hunyuan Fast', _meta: { supportsImages: true, supportsReasoning: false } },
  ];
  const patchAt = process.argv.indexOf('--patch');
  const config = patchAt < 0 ? null : fs.readFileSync(process.argv[patchAt + 1], 'utf8');
  const provider = /^\s+provider: deepseek-account$/m.test(config || '') ? 'deepseek-account' : 'deepseek-official';
  const flash = JSON.stringify([provider, 'deepseek-flash']);
  const legacyFlash = '["deepseek-official","deepseek-v4-flash"]';
  const hasVision = /^\s+model: deepseek-flash$/m.test(config || '');
  let session;
  let ask;
  const send = (data) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...data })}\n`);
  const reply = (id, result) => send({ id, result });
  const update = (data) => send({ method: 'session/update', params: { sessionId: session.id, update: data } });
  const persist = () => {
    if (transient) return;
    const file = path.join(dir, `${session.id}.json`), tmp = `${file}.${process.pid}.tmp`;
    // 测试进程会同时读取会话，只让它看见完整的一次写入。
    fs.writeFileSync(tmp, JSON.stringify(session));
    fs.renameSync(tmp, file);
  };
  const select = (id, currentValue, options) => ({ id, category: id, type: 'select', currentValue, options });
  const buddyConfig = () => [
    select('mode', session.mode, ['default', 'acceptEdits', 'dontAsk', 'bypassPermissions'].map((value) => ({ value }))),
    select('model', session.model, buddyModels.map((item) => ({ value: item.modelId, name: item.name }))),
    select('thought_level', session.effort, [
      ...(buddyModels.find((item) => item.modelId === session.model)?._meta?.effortOptions || []),
      { value: 'enabled' },
    ]),
  ];
  const buddyState = () => ({ models: { currentModelId: session.model, availableModels: buddyModels }, configOptions: buddyConfig() });
  const doubaoState = () => ({
    modes: { currentModeId: session.mode, availableModes: doubaoModes.map(id => ({ id })) },
    configOptions: [
      select('model', session.model, doubaoModels.map(item => ({ value: item.id, name: item.name }))),
      select('effort', session.effort, doubaoModels.find(item => item.id === session.model).efforts.map(value => ({ value }))),
    ],
  });
  const configOptions = () => engine !== 'dsh' ? [] : [
    {
      id: 'model', category: 'model', type: 'select', currentValue: session.model,
      options: [{ group: provider, name: 'DeepSeek', options: [{ value: flash, name: 'DeepSeek-V4.1-Flash' }] }],
    },
    {
      id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: session.effort,
      options: (session.model === flash ? ['off', 'low', 'high', 'max'] : ['high']).map((value) => ({ value, name: value })),
    },
  ];
  function finish(req, decision) {
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `（假的 ${label}）${decision || '做完了'}` },
      ...(workbuddy && { _meta: { 'codebuddy.ai/responseModelId': session.model === 'default' ? 'hunyuan-fast' : session.model } }),
    });
    if (workbuddy) {
      const credit = (amount, total) => update({ sessionUpdate: 'usage_update', cost: { amount, currency: '' }, _meta: {
        'codebuddy.ai/requestId': 'turn', 'codebuddy.ai/requestCredits': { turn: total },
      } });
      credit(1.25, 1.25);
      credit(0.5, 1.75);
      credit(0.5, 1.75);
    }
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
        reply(req.id, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: engine === 'agy' || workbuddy || hasVision }, loadSession: workbuddy || doubao, sessionCapabilities: { close: {}, resume: {} } },
          ...(workbuddy && { authMethods: [{ id: 'internal', name: 'WeChat' }] }),
        });
        break;
      case '_codebuddy.ai/getUserInfo':
        reply(req.id, loggedOut() ? {} : { userInfo: { userId: 'fake-user', token: 'fake-token' } });
        break;
      case 'authenticate':
        if (!workbuddy || p.methodId !== 'internal' || !loggedOut()) {
          send({ id: req.id, error: { code: -32602, message: 'unexpected authentication request' } });
          break;
        }
        send({ method: '_codebuddy.ai/authUrl', params: { authUrl: 'https://copilot.tencent.com/fake-sign-in' } });
        waitingForLogin = setInterval(() => {
          if (loggedOut()) return;
          clearInterval(waitingForLogin);
          reply(req.id, { _meta: { 'codebuddy.ai/userinfo': { userId: 'fake-user', token: 'fake-token' } } });
        }, 30);
        break;
      case 'session/new':
        if (loggedOut()) {
          send({ id: req.id, error: { code: -32000, message: 'Authentication required' } });
          break;
        }
        session = { id: randomUUID(), cwd: p.cwd, turns: [], decisions: [], config, args: process.argv.slice(2),
          ...(engine === 'dsh' && { model: hasVision ? flash : legacyFlash, effort: 'high' }),
          ...(workbuddy && { model: 'default', effort: 'low', mode: valueOf('--permission-mode') }),
          ...(doubao && { model: 'doubao-auto', effort: 'high', mode: 'default' }) };
        persist();
        reply(req.id, { sessionId: session.id, ...(workbuddy ? buddyState() : doubao ? doubaoState() : { configOptions: configOptions() }) });
        break;
      case 'session/load':
      case 'session/resume': {
        const file = path.join(dir, `${p.sessionId}.json`);
        if (!fs.existsSync(file)) { send({ id: req.id, error: { code: -32602, message: 'session not found' } }); break; }
        if (engine === 'dsh' && fs.existsSync(file + '.busy')) {
          send({ id: req.id, error: { code: -32603, message: 'Internal error', data: { details: `session "${p.sessionId}" is already owned by an active write handle` } } });
          break;
        }
        session = JSON.parse(fs.readFileSync(file, 'utf8'));
        session.args = process.argv.slice(2);
        if (workbuddy) update({ sessionUpdate: 'usage_update', cost: { amount: 500, currency: '' } });
        reply(req.id, workbuddy ? buddyState() : doubao ? doubaoState() : { configOptions: configOptions() });
        break;
      }
      case 'session/set_mode':
        if (doubao && doubaoModes.includes(p.modeId)) {
          session.mode = p.modeId;
          persist();
          reply(req.id, doubaoState());
        } else send({ id: req.id, error: { code: -32602, message: 'unsupported permission mode' } });
        break;
      case 'session/set_config_option':
        if (doubao) {
          const setting = doubaoState().configOptions.find(item => item.id === p.configId);
          if (!setting?.options.some(item => item.value === p.value)) {
            send({ id: req.id, error: { code: -32602, message: 'unsupported Doubao setting' } });
            break;
          }
          session[p.configId] = p.value;
          if (p.configId === 'model') session.effort = 'high';
          persist();
          reply(req.id, doubaoState());
          break;
        }
        if (workbuddy) {
          const setting = buddyConfig().find((item) => item.id === p.configId);
          if (!setting?.options.some((item) => item.value === p.value)) {
            send({ id: req.id, error: { code: -32602, message: 'unsupported WorkBuddy setting' } });
            break;
          }
          session[p.configId === 'thought_level' ? 'effort' : p.configId] = p.value;
          if (p.configId === 'model') session.effort = 'enabled';
          persist();
          reply(req.id, buddyState());
          break;
        }
        if (p.configId === 'model' && p.value === flash) session.model = p.value;
        else if (p.configId === 'reasoning_effort' && session.model === flash && ['low', 'high', 'max'].includes(p.value)) session.effort = p.value;
        else { send({ id: req.id, error: { code: -32602, message: 'unsupported setting' } }); break; }
        persist();
        reply(req.id, { configOptions: configOptions() });
        break;
      case 'session/prompt': {
        const body = p.prompt.filter((block) => block.type === 'text').map((block) => block.text).join('\n');
        session.turns.push(body);
        if (engine === 'dsh' || workbuddy) session.images = (session.images || 0) + p.prompt.filter((block) => block.type === 'image').length;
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
  return new Promise((resolve) => input.once('close', () => {
    clearInterval(waitingForLogin);
    resolve();
  }));
}
