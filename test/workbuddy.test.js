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
const { runAgent, which, AGENTS } = await import('../lib/agents.js');
const { buildIntro, parseMentions } = await import('../lib/hub.js');
const { getUsage } = await import('../lib/usage.js');
const { workBuddyModels } = await import('../lib/workbuddy.js');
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
