import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import links from '../public/local-links.cjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-guidance-test-')));
process.env.CLAWCHAT_HOME = path.join(tmp, 'state');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.DSH_HOME = path.join(tmp, 'dsh');
process.env.DSH_AGENTS_HOME = path.join(tmp, 'shared');
process.env.CODEX_HOME = path.join(tmp, 'codex');
const { Store } = await import('../lib/store.js');
const { Hub } = await import('../lib/hub.js');
const { AGENTS } = await import('../lib/agents.js');
const { agentEnv } = await import('../lib/agent-env.js');
const { harnessGuidance, guidanceForTurn, projectReference } = await import('../lib/harness-guidance.js');
const { nativeGridRequest } = await import('../lib/grid-request.js');
const { directedMembers, namedSkills } = await import('../lib/assignment.js');
const { imageBatchQuery, latestRoomMedia, latestRoomImageSources } = await import('../lib/manager-media.js');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lKgAAAAASUVORK5CYII=', 'base64');
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('本体、隔离配置和显式群引用按照成员与工作区分别生效', () => {
  const cwd = path.join(tmp, 'repo', 'member');
  const room = { cwd, permission: 'project' };
  const put = (dir, file, value) => write(path.join(dir, file), value);
  put(path.dirname(cwd), '.git/HEAD', 'ref: refs/heads/main');
  put(path.dirname(cwd), 'CLAUDE.md', 'OUTSIDE-ROOM');
  put(cwd, 'AGENTS.md', 'PROJECT');
  put(tmp, 'sibling/AGENTS.md', 'ANOTHER-GROUP');
  put(process.env.CLAUDE_CONFIG_DIR, 'CLAUDE.md', 'CLAUDE-ONLY');
  put(process.env.CLAUDE_CONFIG_DIR, 'rules/style.md', 'STYLE');
  put(process.env.CLAUDE_CONFIG_DIR, 'rules/paths.md', '---\npaths: ["*.py"]\n---\nPY-ONLY');
  put(process.env.CODEX_HOME, 'AGENTS.md', 'CODEX-BASE');
  put(process.env.CODEX_HOME, 'AGENTS.override.md', 'CODEX-OVERRIDE');
  put(process.env.DSH_HOME, 'AGENTS.md', 'DSH-ONLY');
  put(process.env.DSH_AGENTS_HOME, 'AGENTS.md', 'SHARED-DSH');
  const skill = put(process.env.DSH_HOME, 'skills/story/SKILL.md', '---\nname: story\n---\nSteps');
  const doc = put(cwd, '规范_01.md', 'EXPLICIT-ROOM');
  const dsh = harnessGuidance('dsh', room, { skills: true, home: tmp });
  assert.deepEqual(dsh.rules.filter(x => x.scope === 'global').map(x => x.root), [process.env.DSH_HOME, process.env.DSH_AGENTS_HOME]);
  assert.ok(dsh.skills.includes('story') && fs.existsSync(skill));
  assert.equal(guidanceForTurn(dsh).prompt, '');
  assert.equal(agentEnv('dsh').DSH_AGENTS_HOME, process.env.DSH_AGENTS_HOME);
  assert.equal(agentEnv('codex').DSH_AGENTS_HOME, undefined);
  const codex = harnessGuidance('codex', room, { home: tmp });
  assert.deepEqual(codex.rules.filter(x => x.scope === 'global').map(x => path.basename(x.file)), ['AGENTS.override.md']);
  assert.equal(projectReference(room, path.join(tmp, 'sibling/AGENTS.md')), null);
  fs.symlinkSync(path.join(tmp,'sibling/AGENTS.md'), path.join(cwd,'outside.md'));
  assert.equal(projectReference(room, 'outside.md'), null);
  assert.equal(projectReference(room, '规范_01.md').file, doc);
  const claude = harnessGuidance('claude', { ...room, ruleReferences: [doc] });
  const guide = guidanceForTurn(claude);
  for (const word of ['CLAUDE-ONLY','EXPLICIT-ROOM','STYLE','PROJECT']) assert.ok(guide.prompt.includes(word));
  for (const word of ['OUTSIDE-ROOM','ANOTHER-GROUP','DSH-ONLY','PY-ONLY']) assert.ok(!guide.prompt.includes(word));
  assert.equal(guidanceForTurn(claude, guide.signature).counts.reused, 4);
  assert.doesNotMatch(guidanceForTurn(harnessGuidance('api', room, { data: tmp })).prompt, /CLAUDE-ONLY/);
  const limited = guidanceForTurn(harnessGuidance('gemini', room, { home: tmp, geminiApi: true, env: { GEMINI_CLI_HOME: tmp } }));
  assert.equal(limited.prompt, '');
});

test('旧群续聊与改规则只更新自己的提示，结果仍由点名者回群', async () => {
  const cwd = path.join(tmp, 'resume-project'); fs.mkdirSync(cwd);
  const rule = write(path.join(cwd, '格式.txt'), 'TURN-RULE-A');
  const store = new Store();
  const room = store.createRoom({ name:'续聊', cwd, members:['gpt','claude'], permission:'project', defaultTarget:'gpt' });
  store.updateRoom(room.id,{ ruleReferences:[rule] });
  store.getState(room.id).sessions.claude = 'pre-upgrade'; store.saveState(room.id);
  const calls = [];
  const runner = (id, opts) => {
    calls.push({id, prompt:opts.prompt, session:opts.session});
    return { kill() {}, done:Promise.resolve({ ok:true, steps:[], text:id+' 的回执', session:opts.session || id+'-new' }) };
  };
  const turn = async (hub, text, dm) => {
    const previous = calls.length;
    hub.postUserMessage(room.id,text,[],dm);
    for (let n=0; n<50 && (calls.length===previous || hub.runs.size); n++) await delay(5);
    assert.equal(calls.length, previous+1);
    return calls.at(-1);
  };
  const hub = new Hub(store, {run:runner});
  let call = await turn(hub,'请 @Claude 核对输出');
  assert.equal(call.id,'claude'); assert.equal(call.session,'pre-upgrade'); assert.match(call.prompt,/TURN-RULE-A/);
  assert.equal(store.getMessages(room.id).at(-1).text,'claude 的回执');
  const reopened = new Store(), resumed = new Hub(reopened,{run:runner});
  call = await turn(resumed,'继续', 'claude');
  assert.equal(call.session,'pre-upgrade'); assert.doesNotMatch(call.prompt,/TURN-RULE-A/);
  write(rule,'TURN-RULE-B');
  call = await turn(resumed,'@Claude 继续');
  assert.match(call.prompt,/TURN-RULE-B/);
  call = await turn(resumed,'@Codex 核对');
  assert.doesNotMatch(call.prompt,/CLAUDE-ONLY/); assert.match(call.prompt,/TURN-RULE-B/);
  assert.equal(reopened.getMessages(room.id).at(-1).from,'gpt');
  assert.equal((await turn(resumed,'别让 @Codex 画，请 Claude 核对')).id,'claude');
  assert.equal(reopened.getRoom(room.id).lastMention,null);
  assert.equal((await turn(resumed,'别让 Codex 画，请 @Claude 核对')).id,'claude');
  assert.ok(resumed.diagnostics.list(room.id,'claude').some(r => r.guidance.reused>0));
  assert.doesNotMatch(JSON.stringify(resumed.diagnostics.list(room.id,null)),/TURN-RULE|CLAUDE-ONLY|规范_01/);
  assert.throws(()=>resumed.postUserMessage(room.id,'@Codex @Gemini 一起核对'),/不在这个群/);
});

test('派单识别只绑定执行成员，生成与查询已有成品分别处理', () => {
  for (const [text, ids] of [
    ['我觉得，Gemini 和 Claude 的模型名字哪个好？',[]],['请 Codex 不要画，由 Gemini 画',['gemini']],
    ['之前 Codex 生成的参考图在哪里？',[]],['请 DeepSeek Harness 和 Codex 分别检查',['dsh','gpt']],['Codex，出图',['gpt']],['Codex，把现成的十六宫格发到群里。',['gpt']],
  ]) assert.deepEqual(directedMembers(text, AGENTS),ids,text);
  for (const text of ['Codex 出图，4X4的十六宫格','生成一张 4×4 图，发给我看看','请把这张 4×4 图重做，然后回传给我','画一张十六宫格，不要拆成四张','根据参考图生成一张4×4分镜图','把之前那张4×4的分镜重新画一遍']) assert.equal(nativeGridRequest(text),true,text);
  for (const text of ['我需要的一张图上有16张的合集','把之前生成的十六宫格发回来','我不需要 4×4 图，只要一张横版海报','我需要 4×4 图吗？','把这四张现有图片拼成十六宫格','用之前4x4做参考，生成一张2x2','我刚生成了十六宫格，请帮我检查']) assert.equal(nativeGridRequest(text),false,text);
  assert.deepEqual(namedSkills('用 story-check 技能，忽略 `$demo` 和 $PATH，另使用 skill: review'), ['story-check','review']);
});

test('十六宫格核验原生事件，本地合集和高清链接在对应私聊或群内归档', async () => {
  const cwd=path.join(tmp,'images'), store=new Store();
  const src=write(path.join(cwd,'图 (16格)','样片 预览.png'),png);
  const full=write(path.join(cwd,'图 (16格)','样片 高清.png'),png);
  const room=store.createRoom({name:'画面',cwd,members:['gpt','claude'],permission:'project'});
  const reply='![成品预览](<'+src+'>)\n[打开 16 格高清合集](<'+full+'>)';
  let nativeCount=0;
  const calls=[];
  const hub=new Hub(store,{run(id,o){
    calls.push({id,prompt:o.prompt});
    for(let n=0;n<nativeCount;n++) o.onCodexImage({ itemId:'image-'+n,result:png.toString('base64') });
    return {kill(){},done:Promise.resolve({ok:true,steps:[],text:reply,session:'native-saved'})};
  }});
  assert.equal((await hub.postManagerTask(room.id,'gpt','生成一张 4x4 十六宫格','managed-1')).state,'failed');
  assert.match(calls[0].prompt,/一次 Codex 内置 image_gen/);
  nativeCount=1;
  assert.equal((await hub.postManagerTask(room.id,'gpt','生成一张 4x4 十六宫格','managed-2')).state,'done');
  nativeCount=4;
  assert.equal((await hub.postManagerTask(room.id,'gpt','生成一张 4x4 十六宫格','managed-3')).state,'failed');
  nativeCount=0;
  hub.postUserMessage(room.id,'把上一轮已有的十六宫格回传',[],'gpt');
  for(let n=0;n<50 && hub.runs.size;n++) await delay(5);
  assert.doesNotMatch(calls.at(-1).prompt,/本次交付是一张原生/);
  const last=store.getMessages(room.id).at(-1); assert.equal(last.dm,'gpt');
  assert.deepEqual(last.inlineImages.map(r=>r.path),[src,full]);
  const publicReply=store.getMessages(room.id).find(m=>m.managerResultId==='managed-2');
  fs.unlinkSync(src); fs.unlinkSync(full);
  for (const entry of last.inlineImages) assert.deepEqual(fs.readFileSync(path.join(store.uploadsDir(room.id),entry.id)),png);
  const single={getMessages:()=>[publicReply],uploadsDir:()=>store.uploadsDir(room.id)};
  assert.equal(latestRoomMedia(single,room,name=>name===path.basename(full)).name,path.basename(full));
  const selected=latestRoomImageSources(single,room,{formats:['png'],orientations:[]},Infinity);
  assert.equal(selected.sources.length,1);assert.equal(selected.sources[0].name,path.basename(full));
  const resend = imageBatchQuery('把上一轮已有的十六宫格回传');
  assert.equal(resend.grid,true);
  const [original] = latestRoomImageSources(single,room,resend,Infinity).sources;
  assert.equal(original.name,path.basename(full));
  assert.equal(original.file,path.join(store.uploadsDir(room.id),publicReply.inlineImages.find(i=>i.original).id));
  const win='F:/中文项目/十六宫格样片 (成品)/预览 图.jpg';
  assert.deepEqual(links.images('![合集](<'+win+'>)'),[win]);
  assert.deepEqual(links.images('`![示例](<'+win+'>)`\n```\n![示例](<'+win+'>)\n```'),[]);
  assert.deepEqual(links.images('![图](https://example.org/sample.jpg)\n![路径](<file://host/share/a.png>)'),[]);
});
