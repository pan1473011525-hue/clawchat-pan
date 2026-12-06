import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import SidebarState from '../public/sidebar-state.cjs';

const source = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const app = source('app.js');
const html = source('index.html');
const settings = html.match(/<dialog id="dlg-settings"[\s\S]*?<\/dialog>/)[0];
const fn = name => app.match(new RegExp('(?:async )?function ' + name + '\\([\\s\\S]*?\\n\\}'))[0];
const names = ['general', 'appearance', 'personalization', 'engines', 'manager', 'wechat', 'storage', 'about'];
const noop = () => {};
const tr = (s, vars) => s.replace(/\{(\w+)\}/g, (_, key) => vars[key]);

// 从实际页面拿导航、面板和控件 ID。选择器用错时返回 null，避免掩盖合并两页时的空引用。
function prefs(local = true, native = false, appInfo = {}) {
  const ids = new Map([...settings.matchAll(/\bid="([^"]+)"/g)].map(m => [m[1], {}]));
  const panels = [...settings.matchAll(/data-panel="(\w+)" id="([^"]+)"[^>]*>/g)].map(([tag, panel, id]) =>
    Object.assign(ids.get(id), { dataset: { panel }, hidden: tag.includes(' hidden') }));
  const tabs = [...settings.matchAll(/data-tab="(\w+)"[^>]*aria-controls="([^"]+)" data-title="([^"]+)"/g)].map(([, tab, target, title]) =>
    ({ dataset: { tab, title }, getAttribute: k => k === 'aria-controls' && target, setAttribute(k, v) { this[k] = v; }, scrollIntoView: noop }));
  const body = {}, about = {}, calls = [], window = {};
  const $ = s => s === '#dlg-settings .prefs-body' ? body : s === '#dlg-settings .about h3' ? about : ids.get(s.slice(1));
  $('#dlg-settings').showModal = function () { this.open = true; };
  const document = { getElementById: id => ids.get(id), querySelectorAll: s =>
    s === '#settings-tabs [data-tab]' ? tabs : s === '#dlg-settings [data-panel]' ? panels : [] };
  const api = async () => ({ version: '1.2.3', repo: 'https://example.org/repo', dataDir: '/data', projectsDir: '/projects', ...appInfo });
  const context = { $, document, window, tr, api, S: {}, IS_WIN: false, isLocalHost: () => local, hasNative: () => native,
    reportDragRegions: noop, reduceMotion: () => true, renderUserProfile: noop, renderAgentCompanionSettings: noop,
    renderUsage: noop, refreshUsage: noop, renderEngines: noop, refreshEngines: noop, setInterval: noop, clearInterval: noop,
    refreshManagerBot: () => calls.push('manager'), refreshWeChatSettings: () => calls.push('wechat'),
    checkForUpdate: show => calls.push(['update', show]), toast: message => assert.fail(message) };
  vm.runInNewContext([fn('appDisplayName'), fn('showSettingsTab'), fn('openSettings'), app.match(/window\.__clawchatOpenSettings = .*/)[0]].join('\n'), context);
  return { $, body, tabs, panels, calls, open: window.__clawchatOpenSettings };
}

test('头像探测跳过没有文件映射的成员，刷新时保留缓存参数', () => {
  const urls = [];
  class Image { set src(url) { urls.push(url); } }
  vm.runInNewContext([app.match(/const BASE_IDS = .*/)[0], app.match(/const ICON_FILE = .*/)[0],
    fn('detectIcons'), "detectIcons('?v=8')"].join('\n'), { Image });
  assert.ok(urls.includes('/icons/gpt.png?v=8'));
  assert.ok(urls.every(url => !url.includes('undefined') && url.endsWith('.png?v=8')));
});

test('独立 Agent 版明确标识隔离状态，只在普通安装包中显示连接桌面工作区', async () => {
  for (const agentLab of [true, false]) {
    const { $, open } = prefs(true, true, { bundled: true, agentLab, workbenchTest: true });
    await open('engines');
    assert.equal($('#desktop-workspaces-settings').hidden, agentLab);
    assert.equal($('#dlg-settings .about h3').textContent, agentLab ? 'ClawChat 隔离版' : 'ClawChat 测试版');
  }
});

test('设置按三组八项排列，审批置顶，主题、存储、微信和更新各归其页', () => {
  assert.deepEqual([...settings.matchAll(/class="prefs-group"[^>]*>(.*?)</g)].map(m => m[1]), ['应用', 'Agent 与连接', '数据与系统']);
  assert.deepEqual([...settings.matchAll(/data-tab="(\w+)"/g)].map(m => m[1]), names);
  const pages = Object.fromEntries([...settings.matchAll(/data-panel="(\w+)"[^>]*>([\s\S]*?)\n        <\/section>/g)].map(m => [m[1], m[2]]));
  assert.deepEqual(Object.keys(pages), names);
  assert.deepEqual([...pages.general.matchAll(/<h3>(.*?)<\/h3>/g)].map(m => m[1]), ['审批模式', '语言', '通知', '后台运行']);
  assert.equal(pages.appearance.match(/data-theme-value=/g).length, 8);
  assert.match(pages.appearance, /prism-options[\s\S]*background-effects[\s\S]*chat-font-size/);
  assert.match(pages.personalization, /user-profile[\s\S]*agent-companion-style[\s\S]*agent-names/);
  assert.match(pages.engines, /subscription-usage[\s\S]*set-engines[\s\S]*set-models/);
  assert.match(pages.manager, /manager-grants[\s\S]*manager-wechat/);
  assert.match(source('manager-bot.js'), /'#manager-wechat'\).onclick = \(\) => openSettings\('wechat'\)/);
  assert.match(pages.wechat, /id="wechat-section"/);
  assert.match(pages.storage, /set-data-dir[\s\S]*set-projects-dir/);
  assert.match(pages.about, /update-hero[\s\S]*update-changes-box[\s\S]*about-version[\s\S]*about-repo/);
  assert.match(settings, /data-tab="about"[^]*?class="update-dot"/);
  assert.doesNotMatch(settings + app, /set-repo|set-version|data-(?:tab|panel)="update"/);
});

test('逐页切换只有一个当前项，详情归顶，原生检查更新入口打开合并页并执行一次检查', async () => {
  const { $, tabs, panels, body, calls, open } = prefs();
  for (const name of names) {
    body.scrollTop = 130;
    await open(name);
    assert.equal(body.scrollTop, 0);
    assert.deepEqual(panels.filter(p => !p.hidden).map(p => p.dataset.panel), [name]);
    const selected = tabs.filter(t => t['aria-selected'] === 'true' && t.tabIndex === 0);
    assert.deepEqual(selected.map(t => t.dataset.tab), [name]);
    assert.equal($('#prefs-title').textContent, selected[0].dataset.title);
  }
  assert.deepEqual(calls, ['manager', 'wechat']);
  assert.equal($('#quit-section').hidden, false);
  body.scrollTop = 240;
  await open('update');
  assert.equal(body.scrollTop, 0);
  assert.equal($('#prefs-about').hidden, false);
  assert.equal($('#about-version').textContent, '版本 1.2.3');
  assert.equal($('#about-repo').href, 'https://example.org/repo');
  assert.deepEqual(calls, ['manager', 'wechat', ['update', true]]);
});

test('非本机隐藏总管和微信，直达也回到常规，原生窗口保留退出项显隐', async () => {
  const { $, tabs, panels, calls, open } = prefs(false);
  for (const tab of ['manager', 'wechat']) {
    await open(tab);
    assert.deepEqual(tabs.filter(t => t.hidden).map(t => t.dataset.tab), ['manager', 'wechat']);
    assert.deepEqual(panels.filter(p => !p.hidden), [$('#prefs-general')]);
  }
  assert.deepEqual(calls, []);
  const native = prefs(true, true);
  await native.open('general');
  assert.equal(native.$('#quit-section').hidden, true);
});

function archive({ fail = false } = {}) {
  const S = { rooms: [], folders: [], openedDms: new Map(), unread: new Map(), runs: [] };
  const nodes = new Map(), opened = [], writes = [];
  const $ = key => {
    if (!nodes.has(key)) nodes.set(key, {
      dataset: {}, innerHTML: '', closest: () => null, listeners: {}, addEventListener(k, f) { this.listeners[k] = f; },
      querySelector: s => $(key + ' ' + s), getAttribute(k) { return this[k]; }, setAttribute(k, v) { this[k] = v; },
      showModal() { this.open = true; }, close() { this.open = false; }, focus: noop,
    });
    return nodes.get(key);
  };
  const panel = $('#dlg-archive'), list = $('#archive-list');
  const context = { S, $, tr, document: { activeElement: null }, SidebarState, SIDE_ORDER: SidebarState.savedOrder('{}'),
    isLocalHost: () => false, reportDragRegions: noop, markSideNav: noop, updateBadge: noop, currentConv: () => null,
    LIST_SEP: '、', convAvatar: () => '<span class="avatar"></span>', agentLabel: String, fmtShort: String, toast: noop,
    roomById: id => S.rooms.find(r => r.id === id), roomItemsHtml: e => [e.group.key],
    openConv: key => opened.push([key, panel.open]), api: async (method, url, body) => {
      writes.push([method, url, body.enabled]);
      if (fail) throw new Error('恢复失败');
      return { room: { archivedAt: 0 } };
    } };
  vm.runInNewContext([source('room-inbox.js'), app.match(/const groupedConversations = .*/)[0],
    ...['renderArchive','bindArchive','renderConvs','convItemHtml','convTitle','lastLine','esc','setHtml','setRoomSidebarMark'].map(fn),
    'bindArchive();'].join('\n'), context);
  const click = (key, restore) => {
    const button = restore && $('#restore-' + restore);
    if (button) button.dataset.restoreArchive = restore;
    return list.listeners.click({ target: { closest: s => s === '[data-key]' ? { dataset: { key } } : button } });
  };
  return { S, $, list, panel, writes, opened, click, show: () => $('#btn-archive').onclick(), render: context.renderConvs };
}

test('归档从空态更新，按归档时间倒序显示，保留联合群及私聊，点进历史前关闭浮窗', async () => {
  const { S, $, list, panel, writes, opened, click, show, render } = archive();
  show();
  assert.equal($('#archive-empty').hidden, false);
  S.rooms = [{ id: 'live', name: '当前群' }, { id: 'old', name: '旧群', archivedAt: 1, last: { ts: 99, from: 'user', text: '旧摘要' } },
    { id: 'joint', name: '联合群', archivedAt: 2, archivedJoint: { names: { retired: '原成员' } }, dmLast: { retired: { ts: 5, text: '历史私聊' } } }];
  render();
  assert.equal($('#archive-empty').hidden, true);
  assert.equal($('#conv-list').innerHTML, 'g:live');
  assert.match(list.innerHTML, /联合群[^]*原成员[^]*历史私聊[^]*旧群[^]*旧摘要/);
  assert.deepEqual([...list.innerHTML.matchAll(/data-restore-archive="([^"]+)"/g)].map(m => m[1]), ['old']);
  await click('g:joint','joint');
  assert.equal(panel.open, true);
  await click('d:joint:retired');
  assert.deepEqual(opened, [['d:joint:retired', false]]);
  assert.deepEqual(writes, []);
  assert.equal($('#btn-archive')['aria-expanded'], 'false');
  assert.doesNotMatch(app + html, /archiveView|setArchiveView|side-archive-title|btn-close-archive/);
});

test('归档直接恢复只发一次 PATCH，原窗即时刷新，不打开聊天或切换侧栏', async () => {
  const { S, $, panel, opened, writes, click, show } = archive();
  S.rooms = [{ id: 'a', name: '待恢复', archivedAt: 8 }];
  show();
  await click('g:a','a');
  assert.deepEqual(writes, [['PATCH','/api/rooms/a/archive',false]]);
  assert.deepEqual(opened, []);
  assert.equal(panel.open, true);
  assert.equal($('#archive-empty').hidden, false);
  assert.equal($('#archive-list').innerHTML, '');
  assert.equal($('#conv-list').innerHTML, 'g:a');
});

test('归档恢复失败时浮窗内能看到原因，聊天仍留在归档，按钮可重试', async () => {
  const { S, $, panel, list, opened, click, show } = archive({ fail: true });
  S.rooms = [{ id: 'a', name: '待恢复', archivedAt: 8 }];
  show();
  await click('g:a', 'a');
  assert.equal(panel.open, true);
  assert.equal($('#archive-error').hidden, false);
  assert.equal($('#archive-error').textContent, '恢复失败');
  assert.equal($('#restore-a').disabled, false);
  assert.match(list.innerHTML, /待恢复/);
  assert.deepEqual(opened, []);
});
