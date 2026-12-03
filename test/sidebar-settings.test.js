import test from 'node:test';
import assert from 'node:assert/strict';
import MemberSettings from '../public/member-settings.cjs';
import Sidebar from '../public/sidebar-state.cjs';
import { roomModelPatch } from '../lib/room-model-settings.js';
import { engineDiscovery } from '../lib/engine-discovery.js';

const agents = { gpt: { engine: 'codex', name: 'ChatGPT' }, gpt2: { base: 'gpt', engine: 'codex', name: 'ChatGPT2' }, claude: { engine: 'claude', name: 'Claude' }, workbuddy: { engine: 'workbuddy', name: 'WorkBuddy' } };
const codex = { defaultModel: 'pro', defaultEffort: 'high', models: [
  { id: 'pro', efforts: ['low', 'high', 'xhigh'], fast: '2x speed' },
  { id: 'mini', efforts: ['low', 'high'] },
] };
const engines = { codex, claude: { models: [{ id: 'sonnet' }] }, workbuddy: { models: [{ id: 'known', effortsKnown: true }] } };
const forMember = id => MemberSettings.catalog(agents[id].engine, engines[agents[id].engine]);
const defaults = { models: {}, efforts: {}, fast: { gpt: false } };
const apply = (room, body) => ({ ...room, ...roomModelPatch(body, room, { agents, defaults, forMember, effortLabel: id => id }) });
const view = (room, id) => MemberSettings.privateRoom(room, id, forMember(id));

test('群头提交单成员差量，两个旧窗口的修改依次保存', () => {
  const initial = { models: { gpt: 'old-manual', claude: '' }, efforts: { gpt: 'xhigh' } };
  const from = { dm: null, room: initial };
  const first = MemberSettings.patch(from, 'gpt', 'model', 'mini');
  assert.deepEqual(first, { models: { gpt: 'mini' } });
  const next = apply(apply(initial, first), MemberSettings.patch(from, 'claude', 'model', 'sonnet'));
  assert.equal(next.models.gpt, 'mini');
  assert.equal(next.efforts.gpt, '');
  assert.equal(next.models.claude, 'sonnet');
  assert.equal(initial.models.gpt, 'old-manual');
});

test('私聊继承群值时按私聊模型取兼容档位，以后可继续跟随群设置', () => {
  let room = apply({}, { models: { gpt: 'pro' }, fast: { gpt: true }, efforts: { gpt: 'xhigh' } });
  room = apply(room, { dmSettings: { gpt: { model: 'mini' } } });
  assert.deepEqual(room.dmSettings.gpt, { model: 'mini' });
  assert.equal(view(room, 'gpt').fast.gpt, false);
  assert.equal(view(room, 'gpt').efforts.gpt, '');
  assert.equal(room.fast.gpt, true);
  room = apply(room, { efforts: { gpt: 'low' } });
  assert.equal(view(room, 'gpt').efforts.gpt, 'low');
  assert.throws(() => apply(room, { dmSettings: { gpt: { fast: true } } }), { status: 400 });
  assert.throws(() => apply(room, { dmSettings: { gpt: { effort: 'xhigh' } } }), { status: 400 });
  room = apply(room, { dmSettings: { gpt: null } });
  assert.equal(view(room, 'gpt').fast.gpt, true);
});

test('群切换模型同时校验私聊已有覆盖，多开成员可独立使用快速档', () => {
  let room = apply({}, { models: { gpt: 'pro', gpt2: 'pro' }, fast: { gpt2: true }, dmSettings: { gpt: { effort: 'xhigh', fast: true } } });
  assert.equal(room.fast.gpt, false);
  assert.equal(room.fast.gpt2, true);
  room = apply(room, { models: { gpt: 'mini' }, dmSettings: { gpt2: { fast: false } } });
  assert.deepEqual(room.dmSettings.gpt, { effort: '', fast: false });
  assert.equal(view(room, 'gpt2').fast.gpt2, false);
  assert.equal(room.fast.gpt2, true);
});

test('旧手动模型在无关修改后保留，固定目录和手填校验继续按引擎执行', () => {
  const old = { models: { gpt: 'legacy/model', workbuddy: 'gone' }, efforts: { gpt: 'custom' }, fast: { gpt: true } };
  assert.equal(apply(old, { name: '改名' }).models, old.models);
  assert.equal(apply(old, { models: old.models, efforts: old.efforts, fast: old.fast }).fast.gpt, true);
  assert.throws(() => apply(old, { models: { gpt: 'new/manual' } }), { status: 400 });
  assert.equal(apply(old, { models: { gpt: 'new/manual' }, custom: ['gpt'] }).models.gpt, 'new/manual');
  assert.throws(() => apply(old, { models: { workbuddy: 'other' }, custom: ['workbuddy'] }), { status: 400 });
  assert.equal(MemberSettings.catalog('gemini', { defaultModel: 'stable', models: [{ id: 'stable' }] }).selected('auto').id, 'stable');
  assert.equal(MemberSettings.catalog('dsh', {}, { id: 'fixed' }).acceptsModel('other', true), false);
});

test('群设置表单只提交变化，保留后台刚写入的模型、权限及其他成员', () => {
  const initial = { name: '旧群', models: { gpt: 'old', claude: '' }, efforts: { gpt: 'high' }, fast: { gpt: true }, members: ['gpt', 'claude'], permission: 'project' };
  assert.deepEqual(MemberSettings.changedFields(initial, { ...initial, name: '新群', models: { ...initial.models, gpt2: '' } }), { name: '新群' });
  assert.deepEqual(MemberSettings.changedFields(initial, { ...initial, models: { ...initial.models, claude: 'sonnet' } }), { models: { claude: 'sonnet' } });
});

test('侧栏保留置顶、文件夹手动顺序、老联合群私聊和归档，清除失效未读', () => {
  const rooms = [{ id: 'pin', members: [], pinnedAt: 1 }, { id: 'b', members: ['gpt','claude'], folder: 'f', last: { ts: 9 } }, { id: 'a', members: [], folder: 'f', createdAt: 5 },
    { id: 'old', members: [], archivedJoint: true, archivedAt: 2, dmLast: { retired: { ts: 30 } } }];
  const opened = new Map([['d:b:gpt', 20], ['d:b:gone',42]]);
  const unread = new Map([['d:b:gone', 3], ['d:old:retired', 2], ['g:missing', 1]]);
  const entries = Sidebar.groups(rooms, opened);
  const items = Sidebar.layout(entries, [{ id: 'f' }], Sidebar.savedOrder('{"folders":{"f":["a","b"]}}'), false);
  assert.equal(items[0].entry.group.room.id, 'pin');
  assert.deepEqual(items[1].list.map(e => e.group.room.id), ['a','b']);
  assert.equal(items[1].ts, 20);
  assert.equal(Sidebar.groups(rooms, opened, true)[0].dms[0].dm, 'retired');
  Sidebar.prune(rooms, opened, unread);
  assert.deepEqual([...unread], [['d:old:retired', 2]]);
  assert.deepEqual([...opened.keys()], ['d:b:gpt']);
  assert.deepEqual([...Sidebar.expanded('{}')], []);
  assert.deepEqual(Sidebar.savedOrder('{"top":{},"folders":null}').top, []);
});

test('引擎刷新共享进行中的查询，配置变化后不发布旧目录，失败可重试', async () => {
  const pending = [], published = [], errors = [];
  let clock = 1000;
  const refresh = engineDiscovery({ detect: () => new Promise((resolve, reject) => pending.push({ resolve, reject })), publish: x => published.push(x), onError: e => errors.push(e.message), now: () => clock });
  const first = refresh();
  assert.equal(refresh(), first);
  assert.equal(refresh(true), first);
  assert.equal(refresh(true), first);
  pending.shift().resolve({ version: 1 });
  await new Promise(resolve => setImmediate(resolve));
  pending.shift().resolve({ version: 2 });
  await first;
  assert.deepEqual(published, [{ version: 2 }]);
  await refresh(false, 30_000);
  assert.equal(pending.length, 0);
  clock += 31_000;
  const failed = refresh(false, 30_000);
  pending.shift().reject(Error('离线'));
  await failed;
  assert.deepEqual(errors, ['离线']);
  const retry = refresh();
  pending.shift().resolve({ version: 3 });
  await retry;
  assert.equal(published.at(-1).version, 3);
});

test('Codex 工作台默认档不可用时，私聊的菜单和本轮执行共同选用该模型的有效默认', () => {
  const options = MemberSettings.catalog('codex', { defaultEffort: 'high', models: [{ id: 'small', efforts: ['low','medium'], defaultEffort: 'medium' }] });
  const group = { efforts: { gpt: 'xhigh' }, dmSettings: { gpt: { model: 'small' } } };
  assert.equal(options.defaultEffort('small'), 'medium');
  assert.equal(MemberSettings.runRoom(group, 'gpt', true, options).efforts.gpt, 'medium');
  assert.deepEqual(group.dmSettings.gpt, { model: 'small' });
});

test('私聊手动模型目录暂时不可用时，修改强度和旧版整表保存均保留原有快速档', () => {
  const previous = { model: 'old/manual', effort: 'high', fast: true };
  const room = { dmSettings: { gpt: previous } };
  assert.deepEqual(apply(room, { dmSettings: { gpt: { effort: 'low' } } }).dmSettings.gpt, { ...previous, effort: 'low' });
  assert.deepEqual(apply(room, { dmSettings: { gpt: previous } }).dmSettings.gpt, previous);
});
