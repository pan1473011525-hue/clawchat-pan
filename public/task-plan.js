// 普通群的步骤清单。接口请求始终绑定打开清单时的群，人工验收以用户看到的那一版为准。
(() => {
  let roomId = null, plan = null, sequence = 0, sheet, editor;
  const editable = (s) => ['draft', 'blocked', 'partial', 'executed', 'delivered'].includes(s.status);
  const reviewable = (s) => s.execution === 'success' && ['partial', 'executed', 'delivered'].includes(s.status);
  const url = (id) => '/api/rooms/' + encodeURIComponent(id) + '/task-plan';
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function button(label, click, cls = 'secondary') {
    const btn = el('button', label, cls);
    btn.type = 'button';
    btn.onclick = click;
    return btn;
  }
  function status(s) {
    if (s.superseded) return tr('目标已更新');
    if (s.auto && s.status === 'queued') return tr('已安排');
    if (s.auto && s.verdict === 'changes') return tr('需要修改');
    if (s.auto && s.verdict === 'pass') return s.status === 'verified' ? tr('已验收') : tr('成员复核通过');
    switch (s.status) {
      case 'draft': return tr('待安排');
      case 'queued': return s.dependsOn.some((id) => plan.steps.find((d) => d.id === id)?.status !== 'verified') ? tr('等待前置验收') : tr('排队中');
      case 'running': return tr('执行中');
      case 'blocked': return tr('受阻');
      case 'partial': return tr('部分交付');
      case 'executed': return tr('已执行，待补交');
      case 'delivered': return tr('已交付，待验收');
      case 'verified': return tr('已验收');
      default: return s.status;
    }
  }
  function fileState(f) {
    if (f.state === 'present') return f.existing ? tr('沿用已有文件') : tr('已找到');
    if (f.state === 'missing') return tr('未找到');
    if (f.state === 'outside') return tr('指向项目之外');
    if (f.state === 'notFile') return tr('不是普通文件');
    return tr('无法读取');
  }
  function makeDialog(id, title) {
    const dlg = el('dialog', undefined, 'sheet wide task-plan-sheet');
    dlg.id = id;
    const form = el('form'), head = el('header', undefined, 'sheet-head'), heading = el('h2', title);
    heading.id = id + '-title';
    dlg.setAttribute('aria-labelledby', heading.id);
    head.append(heading);
    const body = el('section', undefined, 'sheet-body'), foot = el('footer', undefined, 'sheet-foot'), actions = el('div', undefined, 'dlg-actions');
    foot.append(actions);
    form.append(head, body, foot);
    dlg.append(form);
    document.body.append(dlg);
    return { dlg, heading, body, actions, form };
  }
  async function refresh(id) {
    const token = ++sequence;
    try {
      const data = await api('GET', url(id));
      if (id === roomId && token === sequence && sheet.dlg.open) { plan = data; render(); }
    } catch (err) { if (roomId === id && token === sequence) toast(err.message); }
  }
  async function change(action, fields, id, revision) {
    try {
      const data = await api('POST', url(id), { ...fields, action, revision });
      if (id === roomId && sheet.dlg.open) {
        ++sequence; plan = data; render();
        await refresh(id);
      }
      return true;
    } catch (err) {
      if (id === roomId && sheet.dlg.open) { toast(err.message); await refresh(id); }
      return false;
    }
  }
  function detail(title, value) {
    const row = el('div', undefined, 'step-detail');
    row.append(el('strong', title), el('span', value));
    return row;
  }
  function card(step, expanded) {
    const box = el('details', undefined, 'task-step');
    box.dataset.step = step.id;
    box.open = expanded;
    const header = el('summary');
    header.append(el('span', step.title, 'step-title'), el('span', agentName(step.agent), 'step-owner'), el('span', status(step), 'step-status'));
    const content = el('div', undefined, 'step-content');
    if (step.dependsOn.length) content.append(detail(tr('前置步骤'), step.dependsOn.map((id) => {
      const dep = plan.steps.find((s) => s.id === id);
      return dep ? dep.title + ' · ' + status(dep) : '—';
    }).join('\n')));
    content.append(detail(tr('验收标准'), step.criteria));
    if (step.outputs.length) {
      const artifacts = el('div', undefined, 'step-detail');
      artifacts.append(el('strong', tr('交付文件')));
      for (const name of step.outputs) {
        const file = step.files.find((f) => f.name === name);
        const row = el('div', undefined, 'step-artifact');
        if (file?.state === 'present') {
          const id = roomId;
          row.append(button(name, () => api('POST', '/api/rooms/' + encodeURIComponent(id) + '/reveal', { path: step.workspace + '/' + name }).catch((err) => toast(err.message)), 'step-link'));
        } else row.append(el('code', name));
        if (file) row.append(el('small', fileState(file) + (file.state === 'present' ? ' · ' + tr('{bytes} 字节', { bytes: file.bytes }) : '')));
        artifacts.append(row);
      }
      content.append(artifacts);
    }
    if (step.resultText) content.append(detail(tr('本轮公开回复'), step.resultText));
    if (step.reason) content.append(detail(tr('当前情况'), step.reason));
    if (step.review && (step.status === 'verified' || step.auto)) content.append(detail(tr('验收记录'), step.review.note + '\n' + new Date(step.review.at).toLocaleString()));
    if (step.auto) { content.append(detail(tr('自动更新'),tr('第 {n} 版 · 可在聊天中直接修改要求',{n:step.workVersion}))); box.append(header, content); return box; }
    const actions = el('div', undefined, 'step-actions');
    const actionsFor = (action, label, cls) => actions.append(button(label, () => act(action, step), cls));
    if (editable(step)) actionsFor('run', step.tries ? tr('继续执行') : tr('加入执行队列'));
    if (step.status === 'running' || step.status === 'queued') actionsFor('stop', step.status === 'queued' ? tr('取消排队') : tr('停止执行'));
    if (step.workspace && !['queued', 'running'].includes(step.status)) actionsFor('inspect', tr('重新核对文件'));
    if (reviewable(step)) actionsFor('verify', tr('人工验收'), 'primary');
    if (editable(step)) actionsFor('edit', tr('编辑步骤'));
    if (editable(step) || step.status === 'queued') actionsFor('block', tr('标记受阻'));
    if (!['queued', 'running'].includes(step.status) && !plan.steps.some((s) => s.dependsOn.includes(step.id))) actionsFor('remove', tr('移除步骤'));
    content.append(actions);
    box.append(header, content);
    return box;
  }
  function render() {
    const opened = new Set([...sheet.body.querySelectorAll('details[open]')].map((d) => d.dataset.step));
    const focus = document.activeElement?.closest('[data-step]')?.dataset.step;
    const offset = sheet.body.scrollTop;
    const cards = plan.steps.map((s) => card(s, opened.has(s.id)));
    sheet.body.replaceChildren(...(cards.length ? cards : [el('p', tr('暂无任务步骤'), 'hint')]));
    sheet.actions.firstChild.disabled = false;
    if (focus) [...sheet.body.querySelectorAll('details')].find((d) => d.dataset.step === focus)?.firstChild.focus({ preventScroll: true });
    sheet.body.scrollTop = offset;
  }
  async function act(action, step) {
    const id = roomId, revision = plan.revision, fields = { id: step.id };
    if (action === 'edit') return edit(step);
    if (action === 'verify' || action === 'block') {
      if (action === 'verify' && step.files.some((f) => f.state === 'present' && f.existing)) {
        const ok = await askConfirm({ title: tr('沿用已有文件？'), text: tr('请打开对应文件并核对内容，确认可以作为这一步的交付物。'), ok: tr('确认沿用') });
        if (!ok) return;
        fields.acceptExisting = true;
      }
      fields.note = await askText({ title: action === 'verify' ? tr('人工验收') : tr('标记受阻'), label: action === 'verify' ? tr('核对了哪些文件或回复？它们怎样满足验收标准？') : tr('受阻原因'), ok: action === 'verify' ? tr('确认验收') : tr('保存') });
      if (!fields.note) return;
    }
    if (action === 'remove' && !await askConfirm({ title: tr('移除步骤？'), text: step.title, ok: tr('移除步骤') })) return;
    await change(action, fields, id, revision);
  }
  function labeled(label, control) {
    const row = el('label', undefined, 'step-field');
    row.append(el('strong', label), control);
    return row;
  }
  function edit(step = null) {
    if (!plan || editor?.dlg.open) return;
    const id = roomId, room = roomById(id);
    let revision = plan.revision;
    if (!room) return;
    if (!editor) editor = makeDialog('dlg-task-step', '');
    const { dlg, heading, body, actions, form } = editor;
    heading.textContent = step ? tr('编辑步骤') : tr('新增步骤');
    const title = el('input'), owner = el('select'), criteria = el('textarea'), outputs = el('textarea');
    title.required = criteria.required = true;
    title.maxLength = 200; criteria.maxLength = 2000;
    title.value = step?.title || ''; criteria.value = step?.criteria || ''; outputs.value = (step?.outputs || []).join('\n');
    owner.replaceChildren(...room.members.map((a) => new Option(agentName(a), a)));
    if (step && room.members.includes(step.agent)) owner.value = step.agent;
    const deps = el('fieldset', undefined, 'step-deps'), options = [];
    deps.append(el('legend', tr('前置步骤')));
    for (const other of plan.steps.filter((s) => s.id !== step?.id)) {
      const row = el('label'), input = el('input');
      input.type = 'checkbox'; input.value = other.id; input.checked = step?.dependsOn.includes(other.id) || false;
      options.push(input); row.append(input, document.createTextNode(other.title)); deps.append(row);
    }
    body.replaceChildren(labeled(tr('步骤名称'), title), labeled(tr('负责人'), owner), labeled(tr('验收标准'), criteria),
      labeled(tr('交付文件（项目内相对路径，每行一个；文字成果可留空）'), outputs));
    if (options.length) body.append(deps);
    const save = button(tr('保存'), null, 'primary');
    save.type = 'submit';
    actions.replaceChildren(el('span', undefined, 'spacer'), button(tr('取消'), () => dlg.close()), save);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      const fields = { title: title.value, agent: owner.value, criteria: criteria.value, outputs: outputs.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean), dependsOn: options.filter((e) => e.checked).map((e) => e.value) };
      if (step) fields.id = step.id;
      const ok = await change(step ? 'edit' : 'add', fields, id, revision);
      if (ok) { dlg.close(); const last = step?.id || plan?.steps.at(-1)?.id; const target = [...sheet.body.querySelectorAll('details')].find((d) => d.dataset.step === last); if (target) { target.open = true; target.scrollIntoView({ block: 'nearest' }); } }
      if (!ok && roomId === id && (!step || JSON.stringify(plan.steps.find((s) => s.id === step.id)) === JSON.stringify(step))) revision = plan.revision;
      save.disabled = false;
    };
    dlg.showModal(); title.focus();
  }
  window.openRoomTaskPlan = (id) => {
    const room = roomById(id);
    if (!room || room.archivedAt || room.archivedJoint || room.members.length < 2) return;
    if (!sheet) {
      sheet = makeDialog('dlg-task-plan', tr('任务步骤与验收'));
      sheet.actions.append(button(tr('新增步骤'), () => edit(), 'primary'), el('span', undefined, 'spacer'), button(tr('完成'), () => sheet.dlg.close()));
      sheet.form.onsubmit = (e) => e.preventDefault();
      sheet.dlg.addEventListener('close', () => { roomId = null; plan = null; ++sequence; });
    }
    roomId = id; plan = null;
    sheet.heading.textContent = tr('任务步骤与验收');
    sheet.actions.firstChild.textContent = tr('新增步骤'); sheet.actions.lastChild.textContent = tr('完成');
    sheet.body.replaceChildren(); sheet.actions.firstChild.disabled = true;
    if (!sheet.dlg.open) sheet.dlg.showModal();
    refresh(id);
  };
  window.roomTaskPlanChanged = (id) => { if (roomId === id && sheet?.dlg.open) refresh(id); };
})();
