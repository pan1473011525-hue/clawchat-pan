'use strict';

(() => {
  const capability = {
    'native-fork': tr('原生续聊，分身可分叉'),
    'native-text-side': tr('原生续聊，分身使用文字备份'),
    'native': tr('原生会话恢复'),
    'native-copy': tr('原生续聊，分身使用独立副本'),
    'import': tr('导入上一轮归档'),
    'live': tr('当前回合插话'),
    'queued': tr('本次运行排队，当前提示结束后接收'),
    'next': tr('下一轮接收'),
    'interject': tr('当前回合插话，等待已读回执'),
    'project': tr('项目权限可交给用户逐项批准'),
    'policy': tr('按启动权限执行'),
    'image-input': tr('原生图片输入，文件提供路径'),
    'model-vision': tr('支持视觉的模型可收图，其他附件提供路径'),
    'image-file': tr('通过 CLI 文件引用接收图片'),
    'image-path': tr('通过本地路径和读图工具查看'),
    'acp-images': tr('握手和模型支持时接收图片，否则提供路径'),
    'codex': tr('上下文与订阅额度；可报告最近一次调用的缓存读取'),
    'anthropic': tr('可报告输入与输出 token、缓存读取与写入'),
    'upstream': tr('读取上游返回的用量与缓存字段'),
    'agy': tr('订阅额度与响应步骤用量，以 CLI 报告为准'),
    'gemini': tr('读取本轮结果或新生成回复的原生用量'),
    'acp': tr('按当前 ACP 版本回报，未报告的缓存留空'),
    'credits': tr('可报告积分，积分不能换算成缓存 token'),
    'cursor': tr('结果可报告输入、输出和缓存读写'),
    'grok': tr('可报告上下文与账号额度，缓存按实际返回'),
  };
  const eventLabel = {
    'new': tr('新建会话'),
    'resumed': tr('已恢复原会话'),
    'forked': tr('已分叉'),
    'temporary': tr('临时独立会话'),
    'imported': tr('已导入原会话历史'),
    'rejected': tr('原会话未能恢复'),
    'ok': tr('完成'),
    'failed': tr('失败'),
    'running': tr('运行中'),
    'stopped': tr('已停止'),
    'interrupted': tr('运行中断'),
    'cli-init': tr('CLI 初始化'),
    'cli-turn': tr('CLI 回合回报'),
    'provider': tr('模型响应'),
    'last-call': tr('最近一次调用'),
    'last-step': tr('最近一次响应步骤'),
    'cli-result': tr('最近一次 CLI 结果'),
  };

  const panel = document.getElementById('dlg-run-diagnostics');
  const content = panel.querySelector('.diag-content');
  const title = document.getElementById('diag-title');
  const unavailable = tr('未提供');
  let current = 0;
  let selectedAgent = '';
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function line(list, key, value) { list.append(element('dt', key), element('dd', value)); }
  function valueWithSource(value, source) { return value ? [value, eventLabel[source]].filter(Boolean).join(' · ') : unavailable; }
  function show(titleText) {
    current++;
    title.textContent = titleText;
    content.replaceChildren(element('p', tr('加载中…')));
    if (!panel.open) panel.showModal();
    return current;
  }
  async function openCatalog() {
    const seq = show(tr('引擎能力'));
    try {
      const { modes } = await api('GET', '/api/engine-capabilities');
      if (seq !== current) return;
      content.replaceChildren();
      for (const mode of modes) {
        const details = element('details');
        const fields = element('dl');
        line(fields, tr('会话恢复'), capability[mode.session]);
        line(fields, tr('插话'), capability[mode.steer]);
        line(fields, tr('审批'), capability[mode.approval]);
        line(fields, tr('附件'), capability[mode.attachments]);
        line(fields, tr('用量与缓存'), capability[mode.usage]);
        details.append(element('summary', mode.name), fields);
        content.append(details);
      }
    } catch (err) { if (seq === current) content.textContent = err.message; }
  }
  async function openHistory(roomId, dm) {
    const seq = show(tr('运行诊断'));
    try {
      const [history, catalog] = await Promise.all([
        api('GET', '/api/rooms/' + encodeURIComponent(roomId) + '/diagnostics' + (dm ? '?dm=' + encodeURIComponent(dm) : '')),
        api('GET', '/api/engine-capabilities'),
      ]);
      if (seq !== current) return;
      const modeNames = new Map(catalog.modes.map(mode => [mode.mode, mode.name]));
      const tools = element('div');
      tools.className = 'diag-tools';
      const select = element('select');
      select.setAttribute('aria-label', tr('所选成员'));
      select.add(new Option(tr('全部成员'), ''));
      const agents = [...new Set(history.records.map(row => row.agent))];
      for (const agent of agents) select.add(new Option(agentLabel(agent), agent));
      select.value = agents.includes(selectedAgent) ? selectedAgent : '';
      const refresh = element('button', tr('刷新'));
      refresh.className = 'secondary'; refresh.type = 'button'; refresh.onclick = () => openHistory(roomId, dm);
      tools.append(select, refresh);
      const list = element('div');
      content.replaceChildren(element('p', tr('仅显示当前聊天的运行记录。旧版本的回合没有诊断数据。')), tools, list);
      function render() {
        list.replaceChildren();
        const rows = history.records.filter(row => !select.value || row.agent === select.value);
        if (!rows.length) list.append(element('p', tr('此聊天还没有运行记录。')));
        for (const row of rows) {
          const card = element('article');
          const time = new Date(row.started).toLocaleString();
          card.append(element('h3', [time, agentLabel(row.agent), row.side && tr('分身'), eventLabel[row.status]].filter(Boolean).join(' · ')));
          const fields = element('dl');
          line(fields, tr('运行方式'), modeNames.get(row.mode) || unavailable);
          if (row.guidance) line(fields, tr('规则来源'), tr('本体入口 {native}，本轮附文 {sent}，沿用 {reused}，截断或省略 {cut}，不可读 {unavailable}', row.guidance));
          line(fields, tr('请求模型和思考'), [row.requestModel || tr('未指定'), row.requestEffort || tr('未指定')].join(' / '));
          if (row.configuredModel || row.configuredEffort) line(fields, tr('CLI 会话配置'), [row.configuredModel || unavailable, row.configuredEffort || unavailable].join(' / '));
          line(fields, tr('本轮报告模型'), valueWithSource(row.model, row.modelSource));
          line(fields, tr('本轮报告思考'), valueWithSource(row.effort, row.effortSource));
          line(fields, tr('会话操作'), [row.requestedResume ? tr('请求恢复') : tr('请求新建'), eventLabel[row.session] || unavailable].join(' · '));
          const counters = [row.cacheRead ?? unavailable, row.cacheWrite ?? unavailable].join(' / ');
          line(fields, tr('缓存读取 / 写入（token）'), [counters, eventLabel[row.cacheScope]].filter(Boolean).join(' · '));
          card.append(fields); list.append(card);
        }
      }
      select.onchange = () => { selectedAgent = select.value; render(); };
      render();
    } catch (err) { if (seq === current) content.textContent = err.message; }
  }
  async function openGuidance(roomId) {
    const seq = show(tr('成员规则与技能'));
    const url = '/api/rooms/' + encodeURIComponent(roomId) + '/guidance';
    const button = (label, fn) => {
      const b = element('button', label); b.type = 'button'; b.className = 'secondary';
      b.onclick = () => fn().catch(err => toast(err.message)); return b;
    };
    try {
      const data = await api('GET', url);
      if (seq !== current) return;
      const scope = { global: tr('全局规则'), project: tr('项目规则'), shared: tr('本群引用') };
      const mode = { native: tr('本体负责加载，加载状态未回报'), conditional: tr('条件规则，隔离模式未补充正文'), bridge: tr('工作台按需附上正文'), missing: tr('找不到这份规则文件') };
      content.replaceChildren();
      for (const member of data.members) {
        const card = element('details'), fields = element('dl');
        card.append(element('summary', agentLabel(member.id))); card.open = data.members.length === 1;
        if (!member.rules.length) card.append(element('p', member.known ? tr('已检查的入口未发现规则文件') : tr('当前引擎未提供可核对的全局规则入口')));
        for (const rule of member.rules) {
          const item = element('dd', mode[rule.mode] + ' · ' + rule.file + ' ');
          if (rule.mode !== 'missing') item.append(button(tr('显示原文件'), () => api('POST', url + '/reveal', { agent: member.id, id: rule.id })));
          fields.append(element('dt', scope[rule.scope]), item);
        }
        line(fields, tr('已发现的技能目录'), member.skills.join('、') || tr('未发现'));
        if (member.skills.length) line(fields, tr('技能调用'), member.canUseSkills ? tr('由本体按配置启用') : tr('当前启动方式限制技能调用'));
        card.append(fields); content.append(card);
      }
      for (const file of data.references) {
        const row = element('p', file + ' ');
        row.append(button(tr('移除引用'), async () => { await api('POST', url + '/reference', { path: file, remove: true }); await openGuidance(roomId); }));
        content.append(row);
      }
      content.append(button(tr('引用项目规则文件'), async () => {
        const file = await askText({ title: tr('引用项目规则文件'), label: tr('本群项目目录内的 Markdown 或 TXT 路径'), value: '', ok: tr('添加') });
        if (!file) return;
        await api('POST', url + '/reference', { path: file.trim() }); await openGuidance(roomId);
      }));
    } catch (err) { if (seq === current) content.textContent = err.message; }
  }
  document.getElementById('btn-member-guidance').onclick = () => S.editing && openGuidance(S.editing);
  document.getElementById('diag-close').onclick = () => panel.close();
  panel.addEventListener('close', () => { current++; });
  document.getElementById('btn-engine-capabilities').onclick = openCatalog;
  document.getElementById('btn-run-diagnostics').onclick = () => {
    const roomId = S.editing;
    if (!roomId) return;
    const conv = currentConv();
    selectedAgent = '';
    openHistory(roomId, conv?.roomId === roomId ? conv.dm : null);
  };
})();
