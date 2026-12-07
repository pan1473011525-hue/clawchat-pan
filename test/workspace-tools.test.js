import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import video from '../public/local-video.cjs';
import { antigravityProjectMetadata } from '../lib/desktop-antigravity.js';
import { codexDesktopThreadUrl, findCodexDesktopProject, linkCodexDesktopThread } from '../lib/desktop-codex.js';

const executionRoot = new URL('../', import.meta.url);

test('Codex 侧栏只登记目录与本机项目匹配且没有既有归属的会话', async (t) => {
  const driver = await import('node:sqlite').catch(() => null);
  if (!driver) return t.skip('node:sqlite 不可用');
  const { DatabaseSync } = driver;
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-codex-desktop-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = fs.mkdtempSync(path.join(home, 'project-'));
  const differentRoot = fs.mkdtempSync(path.join(home, 'different-'));
  const desktopIndex = path.join(home, '.codex-global-state.sqlite');
  const project = '8cb28809-ead5-4e33-aaf7-69f72db33042';
  const serverProject = '4edc77d4-804b-4420-8f5b-e7158f70038e';
  const first = 'af495bcc-377f-4ab5-b38d-a8849866d55b';
  const moved = 'cf1152f9-d3c3-46be-bdb1-9a192711bb33';
  const elsewhere = '8ef3f39f-b5d2-4aa4-85ce-d5674f2ac714';
  const otherProject = '3ee5f902-0c5f-42a4-8f4a-989694589de4';
  const previous = { [moved]: { projectKind: 'local', projectId: otherProject } };
  const index = new DatabaseSync(desktopIndex);
  index.exec('CREATE TABLE settings(scope TEXT, key TEXT, value TEXT, PRIMARY KEY(scope,key));');
  const put = index.prepare("INSERT INTO settings VALUES ('global',?,?)");
  put.run('local-projects', JSON.stringify({ [project]: { id: project, rootPaths: [root] } }));
  put.run('app-server-project-id-by-legacy-project-id-by-host', JSON.stringify({ [`local:${home}`]: { [project]: serverProject } }));
  put.run('thread-project-assignments', JSON.stringify(previous));
  index.close();
  const backend = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  backend.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,project_id TEXT,archived INTEGER);');
  const insert = backend.prepare('INSERT INTO threads VALUES (?,?,?,0)');
  insert.run(first, root, serverProject);
  insert.run(moved, root, serverProject);
  insert.run(elsewhere, differentRoot, serverProject);
  backend.close();

  const match = await findCodexDesktopProject(root, home);
  assert.equal(codexDesktopThreadUrl(first), `codex://threads/${first}`);
  assert.equal(codexDesktopThreadUrl('file:///tmp/something'), null);
  assert.equal(match?.serverId, serverProject);
  assert.equal(await findCodexDesktopProject(differentRoot, home), null);
  assert.equal(await linkCodexDesktopThread(match, elsewhere), false);
  assert.equal(await linkCodexDesktopThread(match, first), true);
  assert.equal(await linkCodexDesktopThread(match, first), false);
  assert.equal(await linkCodexDesktopThread(match, moved), false);
  const checked = new DatabaseSync(desktopIndex, { readOnly: true });
  try {
    const row = checked.prepare("SELECT value FROM settings WHERE scope='global' AND key='thread-project-assignments'").get();
    assert.deepEqual(JSON.parse(row.value), { ...previous, [first]: { projectKind: 'local', projectId: project } });
  } finally { checked.close(); }
});

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('隔离实例：附件、成员工作区、原生续会话和手动／自动审批', { timeout: 45000, skip: process.platform === 'win32' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-workspaces-'));
  const home = path.join(root, 'data');
  const directories = ['primary', 'harness', 'gemini'].map((name) => path.join(fs.realpathSync(root), name));
  for (const dir of directories) fs.mkdirSync(dir);
  const [primary, harness, gemini] = directories;
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const rpcLog = path.join(root, 'codex.log');
  let active, output = '';
  const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
  const stop = async () => {
    if (!active) return;
    const { child, exited } = active;
    active = null;
    child.kill();
    await exited;
  };
  t.after(async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const request = (url, method = 'GET', body, headers = {}) => fetch(base + url, {
    method,
    headers: { ...(method !== 'GET' && { 'x-clawchat': '1' }), ...headers },
    body: body === undefined ? undefined : headers['content-type'] ? body : JSON.stringify(body),
  });
  const json = async (url, method, body) => {
    const response = await request(url, method, body);
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  };
  const until = async (name, check) => {
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      const result = await check();
      if (result) return result;
      await pause();
    }
    assert.fail(`${name}\n${output.slice(-2500)}`);
  };
  const start = async () => {
    const child = spawn('bash', ['scripts/run-fake.sh', String(port)], {
      cwd: executionRoot,
      env: { ...process.env, CLAWCHAT_FAKE_HOME: home, FAKE_SECS: '0.2', FAKE_CODEX_RPC_LOG: rpcLog, FAKE_CODEX_RPC_SCENARIO: 'slow-eof' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    active = { child, exited: once(child, 'exit') };
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data; });
    await until('假程序检测完成', async () => {
      const state = await json('/api/state').catch(() => null);
      return state?.engines?.dsh?.ok && state.engines.gemini?.ok && state.engines.codex?.ok;
    });
  };
  await start();
  const { engines, approvalMode } = await json('/api/state');
  const approvalModeUrl = '/api/app/approval-mode';
  assert.equal(approvalMode, 'manual');
  assert.equal((await request(approvalModeUrl, 'POST', { mode: 'unknown' })).status, 400);
  assert.deepEqual(engines.dsh.models.map((m) => [m.id, m.vision, m.efforts]), [['deepseek-flash', true, ['low', 'high', 'max']]]);
  const group = (await json('/api/rooms', 'POST', {
    name: '工作区联调', members: ['gpt', 'gemini', 'dsh'], cwd: primary, extraDirs: [harness, gemini],
    agentWorkspaces: { dsh: harness, gemini }, permission: 'project', models: { dsh: 'deepseek-flash' }, efforts: { dsh: 'low' },
  })).room;
  const url = `/api/rooms/${group.id}`;
  const another = (await json('/api/rooms', 'POST', { name: '另一个群', members: ['gpt'] })).room;
  assert.deepEqual(group.extraDirs, [harness, gemini]);
  assert.equal(group.agentWorkspaces.dsh, harness);
  assert.equal((await request(url, 'PATCH', { models: { dsh: 'deepseek-v4-pro' }, custom: ['dsh'] })).status, 400);
  assert.equal((await request(url, 'PATCH', { dmSettings: { dsh: { model: 'deepseek-v4-pro' } }, custom: ['dsh'] })).status, 400);
  assert.equal((await request(url, 'PATCH', { efforts: { dsh: 'medium' } })).status, 400);
  const bytes = Buffer.from('名称,数量\n附件测试,3\n');
  const upload = await request(`${url}/attachments`, 'POST', bytes, { 'content-type': 'text/csv', 'x-clawchat-filename': encodeURIComponent('项目报价.csv') });
  assert.equal(upload.status, 201);
  const file = await upload.json();
  assert.equal(file.name, '项目报价.csv');
  const download = await request(`${url}/attachments/${file.id}`);
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
  assert.equal((await request(`/api/rooms/${another.id}/attachments/${file.id}`)).status, 404);

  // 走真实回环路由和假引擎。只读原件，不把本机引用暴露给普通附件下载。
  const movieName = '项目 样片.MP4';
  const movie = path.join(primary, movieName);
  const sampleBytes = Buffer.from('offline-video');
  fs.writeFileSync(movie, sampleBytes);
  const selected = new File([sampleBytes], movieName, { lastModified: Math.trunc(fs.statSync(movie).mtimeMs) });
  const summary = await video.describe(selected);
  const ref = await json(url + '/video-references', 'POST', summary);
  assert.ok(ref.localVideo);
  assert.equal(JSON.stringify(ref).includes(primary), false);
  assert.equal((await request(url + '/attachments/' + ref.id)).status, 404);
  assert.equal((await request('/api/rooms/' + another.id + '/messages', 'POST', { files: [ref.id] })).status, 400);
  assert.equal((await request('/api/rooms/' + another.id + '/video-references', 'POST', { ...summary, path: movie })).status, 400);
  fs.renameSync(movie, movie + '.bak');
  const bad = await request(url + '/messages', 'POST', { text: '不应发送', files: [ref.id] });
  assert.equal(bad.status, 400);
  const error = await bad.json();
  assert.equal(error.invalidVideoId, ref.id);
  assert.match(error.error, /项目文件夹.*重新拖入/);
  assert.ok(!(await json(url + '/messages')).messages.some(m => m.text === '不应发送'));
  fs.renameSync(movie + '.bak', movie);
  const valid = await json(url + '/video-references', 'POST', summary);

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7WsAAAAASUVORK5CYII=', 'base64');
  assert.deepEqual((await json(url, 'PATCH', { avatar: { preset: 'film' } })).room.avatar, { preset: 'film' });
  assert.equal((await request(url, 'PATCH', { avatar: { preset: 'invalid' } })).status, 400);
  const { room: withAvatar } = await json(url, 'PATCH', { avatar: { image: `data:image/png;base64,${png.toString('base64')}` } });
  const avatarUrl = `${url}/avatar?v=${withAvatar.avatar.imageV}`;
  const avatarResponse = await request(avatarUrl);
  assert.equal(avatarResponse.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await avatarResponse.arrayBuffer()), png);
  assert.equal((await request(`/api/rooms/${another.id}/avatar?v=${withAvatar.avatar.imageV}`)).status, 404);
  const imageUpload = await request(`${url}/uploads`, 'POST', png, { 'content-type': 'image/png' });
  assert.equal(imageUpload.status, 201);
  const image = await imageUpload.json();
  await json(`${url}/messages`, 'POST', { text: '@ChatGPT @Gemini @DeepSeek Harness 审批测试', files: [file.id, valid.id], images: [image.id] });
  const approvals = await until('三个审批请求', async () => {
    const { permissions } = await json('/api/state');
    return permissions.length === 3 && permissions;
  });
  assert.deepEqual(approvals.map((p) => p.agent).sort(), ['dsh', 'gemini', 'gpt']);
  assert.equal((await request(`${url}/release-codex`, 'POST', { agent: 'gpt' })).status, 409);
  assert.equal((await request(`${url}/release-codex`, 'POST', { agent: 'gemini' })).status, 400);
  assert.deepEqual(await json(approvalModeUrl, 'POST', { mode: 'auto' }), { mode: 'auto' });
  assert.deepEqual((await json('/api/state')).permissions, approvals);
  for (const ask of approvals) {
    assert.equal(ask.roomId, group.id);
    assert.equal(ask.command, 'echo test');
    assert.equal((await request(`/api/rooms/${another.id}/permissions/${ask.id}`, 'POST', { approve: true })).status, 409);
    await json(`${url}/permissions/${ask.id}`, 'POST', { approve: ask.agent !== 'gemini' });
    assert.equal((await request(`${url}/permissions/${ask.id}`, 'POST', { approve: false })).status, 409);
  }
  await until('批准和拒绝已回到各个进程', async () => {
    const { messages } = await json(`${url}/messages`);
    return messages.filter((m) => m.text.includes('已允许本次')).length === 2 && messages.some((m) => m.from === 'gemini' && m.text.includes('已拒绝'));
  });
  const stateFile = path.join(home, 'rooms', group.id, 'state.json');
  const saved = JSON.parse(fs.readFileSync(stateFile));
  const dshLog = path.join(home, 'fake-acp', 'dsh', `${saved.sessions.dsh.slice(4)}.json`);
  const agyLog = path.join(home, 'fake-acp', 'agy', `${saved.sessions.gemini.slice(4)}.json`);
  const dsh = JSON.parse(fs.readFileSync(dshLog));
  assert.equal(dsh.cwd, harness);
  assert.equal(dsh.model, '["deepseek-official","deepseek-flash"]');
  assert.match(dsh.config, /additionalWritableRoots/);
  assert.ok(dsh.turns[0].includes(file.name));
  assert.ok(dsh.turns[0].includes(movie));
  assert.equal(dsh.effort, 'low');
  assert.equal(dsh.images, 1);
  assert.equal(JSON.parse(fs.readFileSync(agyLog)).cwd, gemini);
  assert.ok(JSON.parse(fs.readFileSync(agyLog)).args.includes(harness));
  const calls = fs.readFileSync(rpcLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const firstTurn = calls.find((m) => m.method === 'turn/start');
  assert.ok(JSON.stringify(firstTurn.params.input).includes(movie));
  assert.deepEqual(firstTurn.params.sandboxPolicy.writableRoots, directories);
  assert.deepEqual(calls.find((m) => m.method === 'project/create').params.roots, [{ path: primary }]);
  assert.ok(calls.find((m) => m.method === 'thread/start').params.projectId);
  const harnessRequest = JSON.parse(fs.readFileSync(path.join(home, 'desktop-harness', `${saved.sessions.dsh.slice(4)}.json`), 'utf8'));
  assert.deepEqual(harnessRequest, { sessionId: saved.sessions.dsh.slice(4), cwd: harness });
  await json(`${url}/messages`, 'POST', { text: '不会进工作区归档的私聊', dm: 'gpt' });
  await until('私聊完成', async () => (await json('/api/state')).runs.length === 0);
  assert.equal((await json(`${url}/sessions`)).sessions.gpt.codexWriterHeld, true);
  assert.deepEqual(await json(`${url}/release-codex`, 'POST', { agent: 'gpt' }), { ok: true });
  assert.equal((await json(`${url}/sessions`)).sessions.gpt.codexWriterHeld, undefined);
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).sessions.gpt, saved.sessions.gpt);
  for (const cwd of directories) {
    const archive = fs.readFileSync(path.join(cwd, '.clawchat', 'chats', `${group.id}.md`), 'utf8');
    assert.match(archive, /项目报价\.csv/);
    assert.match(archive, /DeepSeek Harness/);
    assert.doesNotMatch(archive, /不会进工作区归档的私聊/);
  }

  const { room: autoRoom } = await json('/api/rooms', 'POST', {
    name: '自动放权联调', members: ['gpt', 'gemini', 'dsh'], permission: 'project',
  });
  const autoMessagesUrl = `/api/rooms/${autoRoom.id}/messages`;
  const autoReplies = (messages) => messages.filter((m) => m.autoApproved === true);
  const { messages: initialMessages } = await json(autoMessagesUrl);
  await json(autoMessagesUrl, 'POST', { text: '@ChatGPT @Gemini @DeepSeek Harness 审批测试' });
  const autoMessages = await until('三位 Agent 收到自动授权', async () => {
    const { messages } = await json(autoMessagesUrl);
    return messages.filter((m) => m.text.includes('已允许本次')).length === 3 && messages;
  });
  const marked = autoReplies(autoMessages);
  assert.deepEqual(marked.map((m) => m.from).sort(), ['dsh', 'gemini', 'gpt']);
  assert.ok(marked.every((m) => m.text.includes('已允许本次')));
  assert.deepEqual(autoMessages.filter((m) => m.from === 'system'), initialMessages.filter((m) => m.from === 'system'));
  assert.ok(autoMessages.every((m) => !m.text.includes('本次对话使用了自动授权')));
  assert.equal((await json('/api/state')).permissions.length, 0);
  await json(autoMessagesUrl, 'POST', { text: '@ChatGPT 这轮不需要工具权限' });
  const ordinary = await until('无需授权的下一轮已回复', async () => {
    const { messages } = await json(autoMessagesUrl);
    return messages.find((m) => m.from === 'gpt' && m.seq > autoMessages.at(-1).seq);
  });
  assert.equal(ordinary.autoApproved, undefined);

  const autoState = JSON.parse(fs.readFileSync(path.join(home, 'rooms', autoRoom.id, 'state.json')));
  assert.equal((await json(`/api/rooms/${autoRoom.id}/sessions`)).sessions.gpt.codexWriterHeld, true);
  const lateBody = JSON.stringify({ text: '@ChatGPT 退出时才发完的消息' });
  const late = httpRequest(base + `/api/rooms/${another.id}/messages`, {
    method: 'POST',
    headers: { 'x-clawchat': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(lateBody) },
  });
  t.after(() => late.destroy());
  const response = once(late, 'response').then(([res]) => { res.resume(); return res.statusCode; });
  await once(late, 'socket');
  late.write(lateBody.slice(0, 1));
  await pause();
  const exiting = stop();
  await pause();
  late.end(lateBody.slice(1));
  assert.equal(await response, 503);
  await exiting;
  const shutdownCalls = fs.readFileSync(rpcLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(shutdownCalls.some((m) => m.method === 'fake/closed' && m.params.threadId === autoState.sessions.gpt), '退出之前要等仍持锁的后台关闭');
  fs.writeFileSync(dshLog, JSON.stringify({ ...dsh, model: '["deepseek-official","deepseek-v4-flash"]', effort: 'high' }));
  const configFile = path.join(home, 'config.json');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  fs.writeFileSync(configFile, JSON.stringify({ ...config, deepseekKey: 'fake-clawchat-api-key' }));
  const dshHome = path.join(home, 'dsh');
  fs.mkdirSync(dshHome, { recursive: true });
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), [
    'version: 1',
    'records:',
    '  "deepseek-account-platform/default":',
    '    kind: grant',
    '    payload: { version: 1, issuer: "https://platform.deepseek.com", token: fake-grant }',
  ].join('\n'), { mode: 0o600 });
  await start();
  const restarted = await json('/api/state');
  assert.equal(restarted.engines.deepseek.hasKey, true);
  assert.equal(restarted.approvalMode, 'auto');
  assert.deepEqual(autoReplies((await json(autoMessagesUrl)).messages), marked);
  assert.deepEqual(await json(approvalModeUrl, 'POST', { mode: 'manual' }), { mode: 'manual' });
  await json(autoMessagesUrl, 'POST', { text: '@ChatGPT 切回手动的审批测试' });
  const manualAgain = await until('切回手动后等待授权', async () => (await json('/api/state')).permissions.find((p) => p.roomId === autoRoom.id));
  await json(`/api/rooms/${autoRoom.id}/permissions/${manualAgain.id}`, 'POST', { approve: false });
  assert.equal(restarted.rooms.find(({ id }) => id === group.id).avatar.imageV, withAvatar.avatar.imageV);
  assert.equal((await json(url, 'PATCH', { avatar: null })).room.avatar, null);
  assert.equal((await request(avatarUrl)).status, 404);
  await json(url, 'PATCH', { efforts: { dsh: 'max' } });
  await json(`${url}/messages`, 'POST', { text: '@DeepSeek Harness 重开应用后的追问' });
  await until('恢复原生 Harness 会话', async () => JSON.parse(fs.readFileSync(dshLog)).turns.some((turn) => turn.includes('重开应用后的追问')));
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).sessions.dsh, saved.sessions.dsh);

  const managerUrl = '/api/manager-bot';
  await json(managerUrl, 'POST', { action: 'settings', enabled: true, agent: 'gpt', grants: [] });
  assert.equal((await request(managerUrl, 'POST', { action: 'message', files: [file.id] })).status, 400);
  const managerFile = await (await request(`${managerUrl}/attachments`, 'POST', bytes, {
    'content-type': 'text/csv', 'x-clawchat-filename': encodeURIComponent('总管报价.csv'),
  })).json();
  const managerImage = await (await request(`${managerUrl}/uploads`, 'POST', png, { 'content-type': 'image/png' })).json();
  const storedImage = await request(`${managerUrl}/uploads/${managerImage.id}`);
  assert.equal(storedImage.status, 200);
  assert.equal(storedImage.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await storedImage.arrayBuffer()), png);
  const storedFile = await request(`${managerUrl}/attachments/${managerFile.id}`);
  assert.match(storedFile.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await storedFile.arrayBuffer()), bytes);
  const sent = await json(managerUrl, 'POST', { action: 'message', files: [managerFile.id], images: [managerImage.id] });
  await until('总管处理了单独发送的附件', async () => {
    const { requests } = await json(`${managerUrl}?view=chat`);
    return requests.find((entry) => entry.id === sent.id && entry.state === 'done');
  });
  const turns = fs.readFileSync(rpcLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const attachmentTurn = turns.find((call) => call.method === 'turn/start' && call.params.input.some((item) =>
    item.type === 'localImage' && item.path.endsWith(managerImage.id)));
  assert.ok(attachmentTurn?.params.input.some((item) => item.type === 'text' && item.text.includes('附件测试,3')));
  const resumed = JSON.parse(fs.readFileSync(dshLog));
  assert.equal(resumed.model, '["deepseek-account","deepseek-flash"]');
  assert.equal(resumed.effort, 'max');

  const { room: busyRoom } = await json('/api/rooms', 'POST', {
    name: 'Harness 写锁联调', members: ['gpt', 'dsh'], cwd: primary, extraDirs: [harness],
    agentWorkspaces: { dsh: harness }, permission: 'readonly', defaultTarget: 'last',
  });
  const busyMessages = `/api/rooms/${busyRoom.id}/messages`;
  const busyState = path.join(home, 'rooms', busyRoom.id, 'state.json');
  const sessionFile = (id) => path.join(home, 'fake-acp', 'dsh', `${id.slice(4)}.json`);
  await json(busyMessages, 'POST', { text: '@DeepSeek Harness 会话标记' });
  await until('原会话完成', async () => (await json(busyMessages)).messages.some((m) => m.from === 'dsh'));
  const original = JSON.parse(fs.readFileSync(busyState)).sessions.dsh;
  const originalLog = fs.readFileSync(sessionFile(original), 'utf8');
  fs.writeFileSync(sessionFile(original) + '.busy', '');
  await json(busyMessages, 'POST', { text: '写锁冲突后的追问' });
  const recovered = await until('写锁冲突后接着回复', async () => {
    const { messages } = await json(busyMessages);
    return messages.filter((m) => m.from === 'dsh').length === 2 && messages;
  });
  assert.ok(recovered.some((m) => m.from === 'system' && m.text.includes('原会话正在另一处打开')));
  const replacement = JSON.parse(fs.readFileSync(busyState)).sessions.dsh;
  assert.notEqual(replacement, original);
  assert.equal(fs.readFileSync(sessionFile(original), 'utf8'), originalLog);
  const record = JSON.parse(fs.readFileSync(sessionFile(replacement)));
  assert.equal(record.cwd, harness);
  assert.equal(record.turns.length, 1);
  assert.match(record.turns[0], /会话标记[\s\S]+写锁冲突后的追问/);
  const queued = JSON.parse(fs.readFileSync(path.join(home, 'desktop-harness', `${replacement.slice(4)}.json`)));
  assert.deepEqual(queued, { sessionId: replacement.slice(4), cwd: harness });
});

test('Antigravity 桌面登记只改已核对工作目录的轨迹项目字段', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-agy-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const uri = Buffer.from(pathToFileURL(root).href);
  const id = '2749d484-cb03-41ad-b5c2-be35cd660be9';
  const declared = Buffer.from('default-cli-project');
  const cwd = Buffer.concat([Buffer.from([0x3a, uri.length]), uri]);
  const other = Buffer.from([0x40, 0x10, 0x12, 0x01, 0x71]);
  const meta = Buffer.concat([cwd, Buffer.from([0x92, 0x01, declared.length]), declared, other]);
  const linked = antigravityProjectMetadata(meta, root, id);
  assert.equal(linked.current, declared.toString());
  assert.deepEqual(linked.bytes, Buffer.concat([cwd, Buffer.from([0x92, 0x01, id.length]), Buffer.from(id), other]));
  assert.equal(antigravityProjectMetadata(linked.bytes, root).current, id);
  assert.throws(() => antigravityProjectMetadata(meta, path.dirname(root), id), /工作目录/);
  assert.throws(() => antigravityProjectMetadata(meta.subarray(0, -1), root, id), /不完整/);
});
