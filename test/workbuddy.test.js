import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-workbuddy-')));
const bin = path.join(scratch, 'bin');
const workspace = path.join(scratch, 'project');
const extra = path.join(scratch, 'extra');
for (const dir of [bin, workspace, extra]) fs.mkdirSync(dir);
process.env.CLAWCHAT_HOME = path.join(scratch, 'data');
process.env.PATH = bin + path.delimiter + process.env.PATH;
const fake = (name) => new URL('../scripts/fake/' + name, import.meta.url);
fs.copyFileSync(fake('acp.mjs'), path.join(bin, 'acp.mjs'));
fs.copyFileSync(fake('codebuddy'), path.join(bin, 'codebuddy'));
fs.chmodSync(path.join(bin, 'codebuddy'), 0o755);
fs.copyFileSync(fake('codebuddy'), path.join(bin, 'codebuddy.mjs'));
fs.writeFileSync(path.join(bin, 'codebuddy.cmd'), '@echo off\r\n"node" "%~dp0codebuddy.mjs" %*\r\n');
const { runAgent, which, AGENTS, loginEngine } = await import('../lib/agents.js');
const { buildIntro, parseMentions, Hub } = await import('../lib/hub.js');
const { Store } = await import('../lib/store.js');
const { makeWork } = await import('../lib/room-work.js');
const { setLang } = await import('../lib/i18n.js');
const { getUsage } = await import('../lib/usage.js');
const { workBuddyModels, beginWorkBuddyLogin } = await import('../lib/workbuddy.js');
const { agentEnv } = await import('../lib/agent-env.js');
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('WorkBuddy 模型目录按 CLI 的默认模型、能力、各模型思考强度生成', () => {
  const catalog = workBuddyModels({
    models: {
      currentModelId: 'model-vision',
      availableModels: [
        { modelId: 'model-vision', _meta: { supportsImages: true, effortOptions: [{ value: 'low' }] } },
        { modelId: 'model-text', _meta: { supportsImages: false, supportsReasoning: false } },
      ],
    },
    configOptions: [
      { id: 'model', category: 'model', currentValue: 'model-vision', options: [{ options: [
        { value: 'model-vision', name: 'Vision' }, { value: 'model-text', name: 'Text' },
      ] }] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'disabled' }, { value: 'high' }] },
    ],
  });
  assert.equal(catalog.defaultModel, 'model-vision');
  assert.equal(catalog.defaultLabel, 'Vision');
  assert.equal(catalog.defaultEffort, 'high');
  assert.deepEqual(catalog.models.map(({ id, vision, efforts }) => ({ id, vision, efforts })), [
    { id: 'model-vision', vision: true, efforts: ['none', 'high'] },
    { id: 'model-text', vision: false, efforts: [] },
  ]);
  assert.deepEqual(agentEnv('codebuddy', {
    CODEBUDDY_CONFIG_DIR: scratch, CODEBUDDY_API_KEY: 'fake-env-key', CODEBUDDY_AUTH_TOKEN: 'fake-env-token',
  }), { CODEBUDDY_CONFIG_DIR: scratch });
});

test('WorkBuddy 点名、群规、ACP 续聊、模型图片能力、审批及单轮积分', async () => {
  assert.equal(which('codebuddy'), path.join(bin, process.platform === 'win32' ? 'codebuddy.cmd' : 'codebuddy'));
  assert.deepEqual(parseMentions('@WorkBuddy @CodeBuddy 一起看'), ['workbuddy']);
  assert.equal(AGENTS.workbuddy.name, 'WorkBuddy');
  const room = {
    id: 'workbuddy-test', name: '群聊测试', cwd: workspace, extraDirs: [extra],
    members: ['workbuddy', 'claude'], permission: 'project',
    models: { workbuddy: 'deepseek-v4-pro' }, efforts: { workbuddy: 'max' },
  };
  const intro = buildIntro(room, 'workbuddy');
  assert.match(intro, /腾讯 WorkBuddy Code/);
  assert.match(intro, /@Claude/);
  assert.match(intro, /<私聊老板>/);
  assert.match(intro, /\[PASS\]/);
  const image = path.join(workspace, 'attachment.png');
  fs.writeFileSync(image, Buffer.from('fake attachment'));
  const images = [{ path: image, type: 'image/png' }];
  const approvals = [];
  const approval = (details) => { approvals.push(details); return true; };
  const first = await runAgent('workbuddy', {
    room, systemPrompt: intro, prompt: '审批测试', images, onApproval: approval,
  }).done;
  assert.equal(first.ok, true, first.error);
  assert.equal(first.model, 'deepseek-v4-pro');
  assert.equal(first.effort, 'max');
  assert.match(first.session, /^workbuddy:/);
  assert.match(first.text, /已允许本次/);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].path, workspace);
  const transcript = path.join(process.env.CLAWCHAT_HOME, 'fake-acp', 'workbuddy', first.session.slice('workbuddy:'.length) + '.json');
  const saved = () => JSON.parse(fs.readFileSync(transcript, 'utf8'));
  assert.match(saved().turns[0], /群聊规则/);
  assert.ok(saved().turns[0].includes(image));
  assert.equal(saved().images, 0);
  const launch = saved().args;
  const settings = JSON.parse(launch[launch.indexOf('--settings') + 1]);
  assert.deepEqual(settings.permissions.additionalDirectories, [extra]);
  assert.equal(settings.sandbox.autoAllowBashIfSandboxed, false);
  assert.equal(settings.sandbox.allowUnsandboxedCommands, false);

  const next = await runAgent('workbuddy', {
    room: { ...room, permission: 'readonly', models: { workbuddy: 'hunyuan-fast' }, efforts: {} },
    session: first.session, systemPrompt: intro, prompt: '继续审批测试', images, onApproval: approval,
  }).done;
  assert.equal(next.ok, true, next.error);
  assert.equal(next.session, first.session);
  assert.equal(next.model, 'hunyuan-fast');
  assert.equal(next.effort, '');
  assert.match(next.text, /已拒绝/);
  assert.equal(approvals.length, 1);
  assert.equal(saved().mode, 'dontAsk');
  assert.equal(saved().turns[1], '继续审批测试');
  assert.equal(saved().images, 1);
  assert.equal(getUsage().workbuddy.lastTurnCredits, 1.75);
  assert.equal(getUsage().workbuddy.credits, undefined);
});


const project = { cwd: workspace, members: ['workbuddy','gpt'], permission: 'project', collab: false };
const approvalPrompt = '审批测试 拒绝后结束';

test('WorkBuddy 拒权后取消才标明原因，拒绝后正常作答保留正文', async () => {
  for (const [prompt, allowed, success, denied] of [
    [approvalPrompt, false, false, true],
    [approvalPrompt, true, true, false],
    ['审批测试', false, true, false],
    ['直接取消测试', false, false, false],
    [approvalPrompt + ' 缺少拒绝选项', false, false, false],
  ]) {
    const r = await runAgent('workbuddy',{room:project, prompt, onApproval:()=>allowed}).done;
    assert.equal(r.ok, success, prompt);
    assert.equal(!!r.cancelledAfterDenial, denied, prompt);
    if (denied) assert.match(r.error, /工具权限被拒绝，WorkBuddy 已结束本轮/);
    else if (!success) assert.equal(r.error, '已停止');
    else assert.match(r.text, allowed ? /已允许本次/ : /已拒绝/);
  }
});

test('WorkBuddy 拒权后取消不覆盖用户主动停止', async () => {
  const ready = Promise.withResolvers();
  const run = runAgent('workbuddy',{room:project,prompt:approvalPrompt,onApproval:()=>{ready.resolve();return false;}});
  await ready.promise;
  run.kill();
  const r = await run.done;
  assert.equal(r.ok,false);
  assert.equal(r.error,'已停止');
  assert.ok(!r.cancelledAfterDenial);
});

test('WorkBuddy 拒权后取消的记录不跨到下一个插话', async () => {
  const ready = Promise.withResolvers(), answer = Promise.withResolvers();
  const run = runAgent('workbuddy',{room:project,prompt:'审批测试',onApproval:()=>{ready.resolve();return answer.promise;}});
  await ready.promise;
  const next = run.steer('直接取消测试');
  answer.resolve(false);
  assert.equal(await next,false);
  const r = await run.done;
  assert.equal(r.ok,true);
  assert.match(r.text,/已拒绝/);
  assert.equal(r.warning,'已停止');
  assert.ok(!r.cancelledAfterDenial);
});

for (const [lang, revision] of [['zh',true],['en',true],['zh',false]]) {
  test('WorkBuddy 拒权后取消的群提示仅对未登记修订说明状态 ' + lang + ' ' + revision, async t => {
    setLang(lang);
    t.after(()=>setLang('zh'));
    const store = new Store(), room = store.createRoom({...project,name:'拒权提示'});
    let calls=0, asks=0;
    const hub = new Hub(store,{run(a,o){
      calls++;
      assert.equal(a,'workbuddy');
      // 仅让临时假 CLI 生成指定的协议序列，不改原群消息。
      return runAgent(a,{...o,prompt:o.prompt+'\n'+approvalPrompt});
    }});
    t.after(()=>hub.shutdown());
    hub.on('event',e=>{
      if(e.type!=='permission-request') return;
      asks++;
      assert.equal(hub.resolvePermission(room.id,e.id,false),true);
    });
    const seed=makeWork(store,hub,room,{group:true,source:'仅讨论邀请函排版',sourceId:'seed'});
    const w=makeWork(store,hub,room,{prior:seed,update:{quote:'居中构图。保留水印'},sourceId:'layout'});
    const before=JSON.stringify(w);
    hub.postUserMessage(room.id,revision?'@WorkBuddy 再靠左一点':'@WorkBuddy 你好吗？');
    for(let i=0;i<500 && (!calls || hub.runs.size || hub.wanted.size);i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(asks,1);assert.equal(calls,1);
    const msgs=store.getMessages(room.id), notices=msgs.filter(m=>m.from==='system');
    assert.equal(notices.length,1);
    const note=notices[0];
    assert.match(note.text,lang==='zh'?/工具权限被拒绝，WorkBuddy 已结束本轮/:/Tool permission was denied.*WorkBuddy ended this turn/);
    assert.equal(/修订尚未登记|revision was not recorded/.test(note.text),revision);
    assert.doesNotMatch(note.text,/已停止|出错了|ran into an error|echo test/);
    assert.equal(note.failedOrder.agent,'workbuddy');
    assert.equal(msgs.filter(m=>m.from==='workbuddy').length,0);
    assert.equal(JSON.stringify(store.getState(room.id).roomWorks[0]),before);
    assert.equal(hub.pendingPermissions(room.id).length,0);
    assert.ok(!store.getState(room.id).sessions.workbuddy);
  });
}

test('WorkBuddy 一键登录：保留已登录账号，登录链接先返回，授权后由 CLI 保存凭据', { skip: process.platform !== 'darwin' }, async () => {
  fs.copyFileSync(fake('open'), path.join(bin, 'open'));
  fs.chmodSync(path.join(bin, 'open'), 0o755);
  fs.mkdirSync(process.env.CLAWCHAT_HOME, { recursive: true });
  const browserLog = path.join(process.env.CLAWCHAT_HOME, 'fake-browser.jsonl');
  const loggedOut = path.join(process.env.CLAWCHAT_HOME, 'fake-workbuddy-logged-out');
  const openerFails = path.join(process.env.CLAWCHAT_HOME, 'fake-browser-fails');

  const already = await loginEngine('workbuddy');
  assert.deepEqual(already, { ok: true, done: true });
  assert.equal(fs.existsSync(browserLog), false);

  for (const opened of [true, false]) {
    fs.writeFileSync(loggedOut, '');
    if (!opened) fs.writeFileSync(openerFails, '');
    const { promise: finished, resolve } = Promise.withResolvers();
    const start = await loginEngine('workbuddy', { onDone: (ok, result) => resolve({ ok, ...result }) });
    assert.equal(start.ok, true, start.error);
    assert.equal(start.opened, opened);
    assert.equal(start.url, 'https://copilot.tencent.com/fake-sign-in');
    assert.equal(fs.existsSync(loggedOut), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(browserLog, 'utf8').trim().split('\n').at(-1)), [start.url]);
    fs.unlinkSync(loggedOut);
    const completion = await finished;
    assert.deepEqual(completion, { ok: true, attemptId: start.attemptId, error: '' });
    assert.doesNotMatch(JSON.stringify([start, completion]), /fake-token|fake-user/);
  }
});

test('WorkBuddy 登录拒绝第三方跳转、超时后停止应答进程', async () => {
  for (const authUrl of ['https://copilot.tencent.com.example.test/login', null]) {
    let killed = false;
    const flow = beginWorkBuddyLogin({
      bin: 'fake-codebuddy', startTimeout: 65,
      spawnJsonl(_bin, _args, { onEvent }) {
        const { promise: done, resolve } = Promise.withResolvers();
        return {
          done, end() { resolve({ code: 0 }); }, kill() { killed = true; resolve({ code: 1 }); return true; },
          write(line) {
            const req = JSON.parse(line);
            queueMicrotask(() => {
              if (req.method === 'initialize') onEvent({ id: req.id, result: { protocolVersion: 1, authMethods: [{ id: 'internal' }] } });
              if (req.method === '_codebuddy.ai/getUserInfo') onEvent({ id: req.id, result: {} });
              if (req.method === 'authenticate' && authUrl) onEvent({ method: '_codebuddy.ai/authUrl', params: { authUrl } });
            });
            return true;
          },
        };
      },
    });
    const keepAlive = setTimeout(() => {}, 1000);
    try {
      const result = await flow.ready;
      assert.equal(result.ok, false);
      assert.equal(result.url, undefined);
      assert.equal((await flow.done).ok, false);
      assert.equal(killed, true);
    } finally {
      clearTimeout(keepAlive);
    }
  }
});
