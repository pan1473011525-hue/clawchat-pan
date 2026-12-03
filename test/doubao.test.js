import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-doubao-')));
const bin = path.join(fixture, 'bin');
fs.mkdirSync(bin);
process.env.CLAWCHAT_HOME = path.join(fixture, 'data');
process.env.PATH = bin + path.delimiter + process.env.PATH;
for (const name of ['acp.mjs', 'doubao']) fs.copyFileSync(new URL('../scripts/fake/' + name, import.meta.url), path.join(bin, name));
fs.chmodSync(path.join(bin, 'doubao'), 0o755);
fs.copyFileSync(path.join(bin, 'doubao'), path.join(bin, 'doubao.mjs'));
fs.writeFileSync(path.join(bin, 'doubao.cmd'), '@echo off\r\n"node" "%~dp0doubao.mjs" %*\r\n');

const { runAgent, which, loginEngine, AGENTS } = await import('../lib/agents.js');
const { parseMentions, buildIntro } = await import('../lib/hub.js');
const { detectDoubao, doubaoLoginQr } = await import('../lib/doubao.js');
const testQr = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAAAAABWESUoAAAAFklEQVR4nGP4TwAwjCoYVTCqYKQqAAA/aPwuq5iY/wAAAABJRU5ErkJggg==', 'base64');
after(() => fs.rmSync(fixture, { recursive: true, force: true }));

test('豆包走官方 CLI 登录，目录只采用 CLI 返回的模型与思考档', async () => {
  const loggedOut = path.join(process.env.CLAWCHAT_HOME, 'fake-doubao-logged-out');
  fs.mkdirSync(process.env.CLAWCHAT_HOME, { recursive: true });
  fs.writeFileSync(loggedOut, '');
  const probe = (code, payload = '') => ({
    which,
    async run(_bin, args) {
      if (args[0] === '--version') return { ok: true, stdout: 'Doubao CLI 2.38.4' };
      if (args[0] === 'auth') return { ok: code === 0, stdout: '', stderr: '', error: { code } };
      return { ok: true, stdout: payload };
    },
  });
  assert.equal((await detectDoubao(probe(4))).loggedIn, false);
  assert.equal((await detectDoubao(probe(null))).loggedIn, undefined);
  const { promise: finished, resolve } = Promise.withResolvers();
  const signin = await loginEngine('doubao', { onDone: (_ok, receipt) => resolve(receipt) });
  assert.equal(signin.ok, true, signin.error);
  assert.match(signin.qr, /^data:image\/png;base64,/);
  assert.doesNotMatch(JSON.stringify(signin), /QR_IMAGE|qrcode\.png/);
  assert.equal(fs.existsSync(loggedOut), true);
  fs.unlinkSync(loggedOut);
  assert.deepEqual(await finished, { ok: true, done: true, attemptId: signin.attemptId, error: '' });
  const checked = await detectDoubao(probe(0, '{"result":{"models":[{"id":"doubao-test","name":"豆包 Test","is_default":true,"efforts":["high","max"],"default_effort":"max"}]}}'));
  assert.equal(checked.defaultModel, 'doubao-test');
  assert.equal(checked.defaultEffort, 'max');
  assert.deepEqual(checked.models[0].efforts, ['high', 'max']);
});

test('豆包支持群聊点名、ACP 模型和审批，重开后用同一会话续聊', async () => {
  assert.equal(AGENTS.doubao.engine, 'doubao');
  assert.deepEqual(parseMentions('@豆包 @Doubao 一起看'), ['doubao']);
  const room = {
    id: 'doubao-test', name: '豆包测试', cwd: fixture, permission: 'project',
    members: ['doubao', 'claude'], models: { doubao: 'doubao-pro' }, efforts: { doubao: 'max' },
  };
  const approvals = [];
  const approve = details => { approvals.push(details); return true; };
  const first = await runAgent('doubao', {
    room, systemPrompt: buildIntro(room, 'doubao'), prompt: '审批测试', onApproval: approve,
  }).done;
  assert.equal(first.ok, true, first.error);
  assert.match(first.text, /已允许本次/);
  assert.equal(first.model, 'doubao-pro');
  assert.equal(first.effort, 'max');
  assert.equal(approvals.length, 1);
  const next = await runAgent('doubao', {
    room: { ...room, permission: 'readonly' }, session: first.session, prompt: '只读审批测试', onApproval: approve,
  }).done;
  assert.equal(next.ok, true, next.error);
  assert.equal(next.session, first.session);
  assert.match(next.text, /已拒绝/);
  assert.equal(approvals.length, 1);
  const id = first.session.slice('doubao:'.length);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.CLAWCHAT_HOME, 'fake-acp', 'doubao', id + '.json'), 'utf8'));
  assert.deepEqual(saved.args, ['acp', 'serve']);
  assert.equal(saved.mode, 'plan');
  assert.equal(saved.turns.length, 2);
  assert.match(saved.turns[0], /群聊规则/);
  assert.equal(saved.turns[1], '只读审批测试');
});

test('豆包扫码只从本次临时目录或原生登录目录读取当前的 PNG', () => {
  const data = path.join(fixture, 'user-data');
  const temp = path.join(fixture, 'qr-tmp');
  const lone = path.join(data, 'doubao_cli', 'doubao-cli-pc-login-display');
  fs.mkdirSync(lone, { recursive: true });
  fs.mkdirSync(temp);
  const fallback = path.join(lone, 'qrcode.png');
  const foreign = path.join(data, 'qrcode.png');
  fs.writeFileSync(fallback, testQr);
  fs.writeFileSync(foreign, testQr);
  assert.equal(doubaoLoginQr('QR_IMAGE=' + foreign, temp, Date.now(), [data]), '');
  assert.equal(doubaoLoginQr('QR_IMAGE=' + fallback, temp, Date.now() + 60_000, [data]), '');
  assert.match(doubaoLoginQr('QR_IMAGE=' + fallback, temp, Date.now(), [data]), /^data:image\/png;base64,/);
});

test('Mac 豆包扫码识别同一个系统临时目录中新建的 Chromium 二维码', { skip: process.platform === 'win32' }, () => {
  const temp = path.join(fixture, 'mac-temp', 'clawchat-doubao-login-example');
  const chromium = 'org.chromium.Chromium.scoped_dir.Z0tzbO';
  const pngAt = dir => {
    const file = path.join(dir, 'qrcode.png');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, testQr);
    return 'QR_IMAGE=' + file;
  };
  fs.mkdirSync(temp, { recursive: true });
  const qr = pngAt(path.join(path.dirname(temp), chromium));
  const outside = pngAt(path.join(fixture, 'other-temp', chromium));
  const arbitrary = pngAt(path.join(path.dirname(temp), 'unrelated'));
  assert.match(doubaoLoginQr(qr, temp, Date.now(), [], 'darwin'), /^data:image\/png;base64,/);
  assert.equal(doubaoLoginQr(qr, temp, Date.now() + 60_000, [], 'darwin'), '');
  assert.equal(doubaoLoginQr(qr, temp, Date.now(), [], 'win32'), '');
  assert.equal(doubaoLoginQr(outside, temp, Date.now(), [], 'darwin'), '');
  assert.equal(doubaoLoginQr(arbitrary, temp, Date.now(), [], 'darwin'), '');
});
