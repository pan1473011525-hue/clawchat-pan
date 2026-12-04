'use strict';

const MANAGER_CHAT_KEY = 'm:manager-bot';
const MANAGER_API = '/api/manager-bot';
const MANAGER_COMPANION_KEY = 'clawchat.managerCompanionStyle';
const managerUI = { saving: false, switchingAgent: false, sending: false, working: false, version: 0, enabled: null, agent: 'gpt', name: '', avatarV: '', last: null, chat: null, attachments: [] };

function managerChatActive() {
  return isLocalHost() && S.current === MANAGER_CHAT_KEY;
}

function managerIsWorking() {
  return managerUI.sending || managerUI.working;
}

function managerPanelOpen() {
  return isLocalHost() && $('#dlg-settings').open && !$('#manager-bot-panel').hidden;
}

function managerName() {
  return managerUI.name || tr('总管 Bot');
}

function managerAvatarUrl(version) {
  return version ? `/api/manager-bot/avatar?v=${encodeURIComponent(version)}` : '';
}

function managerCompanionKind() {
  const selected = storeGet(MANAGER_COMPANION_KEY);
  if (CompanionSprites.isManager(selected)) return selected;
  return managerUI.agent === 'claude' ? 'manager-claude' : 'manager-gpt';
}

function managerCompanion(inOwnChat) {
  if (!isLocalHost() || managerUI.enabled !== true) return null;
  let pose = 'resting';
  if (inOwnChat) {
    const requests = managerUI.chat?.requests || [];
    const active = requests.filter(request => request.state === 'working')
      .flatMap(request => request.tasks).filter(task => task.state === 'running');
    if (managerUI.sending || requests.some(request => request.state === 'planning')) pose = 'thinking';
    else if (active.length && active.every(waitingForPermission)) pose = 'waiting';
    else if (active.length || managerUI.working) pose = 'working';
  }
  return { id: MANAGER_CHAT_KEY, kind: managerCompanionKind(), name: managerName(), pose };
}

function managerAvatar(kind = 'avatar', src = managerAvatarUrl(managerUI.avatarV)) {
  return src
    ? `<img class="${kind} manager-avatar" src="${esc(src)}" alt="" decoding="async">`
    : `<span class="${kind} manager-avatar">${CompanionSprites.portrait(managerCompanionKind())}</span>`;
}

function managerPreview() {
  return managerUI.last ? plainSnippet(managerUI.last.text, 100)
    : managerUI.enabled === false ? tr('总管 Bot 当前未启用。') : tr('还没有消息');
}

function managerSidebarRow() {
  const active = managerChatActive();
  return `<li class="conv-item${active ? ' active' : ''}" data-key="${MANAGER_CHAT_KEY}">
    <button type="button" class="conv-open"${active ? ' aria-current="true"' : ''}>
      <span class="conv-avatar">${managerAvatar('room-avatar-mark')}</span>
      <span class="conv-meta">
        <span class="conv-line"><span class="name">${esc(managerName())}</span>${conversationPinHtml()}<span class="time">${managerUI.last ? fmtShort(managerUI.last.at) : ''}</span></span>
        <span class="conv-line"><span class="conv-preview">${esc(managerPreview())}</span></span>
      </span>
    </button>
  </li>`;
}

function updateManagerSidebar() {
  const row = $('#conv-list').querySelector(`[data-key="${MANAGER_CHAT_KEY}"]`);
  if (!row) return;
  row.querySelector('.name').textContent = managerName();
  setHtml(row.querySelector('.conv-avatar'), managerAvatar('room-avatar-mark'));
  row.querySelector('.conv-preview').textContent = managerPreview();
  row.querySelector('.time').textContent = managerUI.last ? fmtShort(managerUI.last.at) : '';
}

function managerGrantDraft() {
  return [...$('#manager-grants').rows].map((row) => ({
    roomId: row.dataset.room,
    ...Object.fromEntries([...row.querySelectorAll('[data-grant]')].map((field) => [field.dataset.grant, field.checked])),
  }));
}

function renderManagerGptEffort(model, effort) {
  const select = effortSelectHtml('gpt', model, effort, 'id="manager-gpt-effort" aria-labelledby="manager-gpt-effort-label"');
  setHtml($('#manager-gpt-effort-row'), `<span id="manager-gpt-effort-label">${esc(tr('思考强度'))}</span>${select}`);
}

function renderManagerGptOptions() {
  const { model, effort } = managerUI.gptDraft || managerUI.gptOptions || {};
  const modelRow = $('#manager-gpt-model-row');
  const select = modelSelectHtml('gpt', model, 'id="manager-gpt-model" aria-labelledby="manager-gpt-model-label"');
  setHtml(modelRow, `<span id="manager-gpt-model-label">${esc(tr('ChatGPT 模型'))}</span>${select}`);
  renderManagerGptEffort(model, effort);
  modelRow.hidden = managerUI.agent !== 'gpt';
  $('#manager-gpt-effort-row').hidden = modelRow.hidden;
}

function renderManagerEditor() {
  const { avatarDraft, avatarV, nameDirty, routingDirty, saving, uploading, switchingAgent } = managerUI;
  const src = avatarDraft === undefined ? managerAvatarUrl(avatarV) : avatarDraft;
  const avatar = $('#manager-avatar-upload');
  setHtml($('#manager-avatar-preview'), managerAvatar('avatar', src));
  avatar.title = src ? tr('更换头像（右键可恢复默认）') : tr('更换头像…');
  if (src) avatar.setAttribute('aria-keyshortcuts', 'Shift+F10');
  else avatar.removeAttribute('aria-keyshortcuts');
  fillCompanionPicker($('#manager-companion-style'), CompanionSprites.managerStyles, managerCompanionKind(), (kind) => {
    storeSet(MANAGER_COMPANION_KEY, kind);
    renderManagerIdentity(true);
    renderManagerEditor();
    if (managerChatActive() && managerUI.chat) renderManagerConversation(managerUI.chat);
    syncChatEffects();
  }, true);
  const busy = saving || switchingAgent || managerUI.enabled === null;
  avatar.disabled = !!uploading;
  for (const button of $('#manager-agent').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.managerAgent === managerUI.agent));
    button.disabled = !!uploading;
  }
  $('#manager-fields').disabled = busy;
  $('#manager-save').disabled = busy || !!uploading || !(routingDirty || nameDirty || managerUI.gptDraft || avatarDraft !== undefined);
}

function renderManagerSettings(view) {
  const grants = new Map(view.settings.grants.map((grant) => [grant.roomId, grant]));
  if (managerUI.routingDirty) {
    for (const grant of managerGrantDraft()) grants.set(grant.roomId, grant);
  } else {
    $('#manager-enabled').checked = view.settings.enabled;
  }
  if (!managerUI.nameDirty) $('#manager-name').value = view.settings.name;
  setHtml($('#manager-grants'), view.rooms.map(({ id, name, archived }) => {
    const grant = grants.get(id);
    const columns = ['read', 'assign', 'stop'].map((key) =>
      `<td><input type="checkbox" data-grant="${key}" aria-labelledby="manager-room-${esc(id)} manager-col-${key}"${grant?.[key] ? ' checked' : ''}></td>`).join('');
    const label = archived ? `${name} · ${tr('已归档')}` : name;
    return `<tr data-room="${esc(id)}"><th scope="row" id="manager-room-${esc(id)}">${esc(label)}</th>${columns}</tr>`;
  }).join(''));
  $('#manager-grants-table').hidden = !view.rooms.length;
  $('#manager-no-rooms').hidden = !!view.rooms.length;
  renderManagerGptOptions();
  renderManagerEditor();
}

async function switchManagerAgent(button) {
  const { agent: from, enabled, routingVersion } = managerUI;
  const agent = button.dataset.managerAgent;
  if (agent === from || enabled === null || managerUI.saving || managerUI.switchingAgent || managerUI.uploading) return;
  const control = $('#manager-agent');
  const current = control.querySelector('[aria-pressed="true"]');
  const status = $('#manager-status');
  managerUI.switchingAgent = true;
  renderManagerEditor();
  try {
    if (enabled) {
      const confirmed = askConfirm({
        title: tr('切换总管 Agent？'),
        text: tr('将总管使用的 Agent 从 {from} 切换为 {to}。', { from: current.textContent, to: button.textContent }),
        ok: tr('确认切换'),
      });
      $('#btn-confirm-cancel').focus({ preventScroll: true });
      if (await confirmed !== true) return;
    }
    const view = await api('POST', MANAGER_API, { action: 'switch-agent', from, enabled, agent, routingVersion });
    managerUI.version++;
    applyManagerSummary(view);
    if (managerPanelOpen()) {
      renderManagerSettings(view);
      status.textContent = tr('总管已切换为 {name}。', { name: button.textContent });
    }
    refreshManagerBot();
  } catch (err) {
    if (err.status === 409) await refreshManagerBot();
    status.textContent = err.message;
  } finally {
    managerUI.switchingAgent = false;
    renderManagerEditor();
    if (managerPanelOpen()) control.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  }
}

function managerTaskList(request, open) {
  const tasks = request.tasks.map((task) => `<li>
    <span>${esc(task.roomName)} · ${esc(task.agentName)}</span>
    <span class="manager-task-state">${esc(task.label)}
      ${task.canStop ? `<button type="button" class="secondary" data-stop-task="${esc(task.id)}">${esc(tr('停止'))}</button>` : ''}</span>
  </li>`).join('');
  return tasks ? `<details class="manager-task-list" data-request="${esc(request.id)}"${open ? ' open' : ''}>
    <summary>${esc(tr('任务详情'))}</summary><ul>${tasks}</ul></details>` : '';
}

function renderManagerConversation(view, toEnd = false) {
  const history = $('#manager-history');
  const scroller = $('#manager-scroller');
  const atEnd = toEnd || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 90;
  const open = new Set([...history.querySelectorAll('details[open]')].map((detail) => detail.dataset.request));
  const timeline = [];
  for (const request of view.requests.slice().reverse()) {
    timeline.push({ id: request.id, text: request.text, at: request.at, user: true, viaWeChat: request.viaWeChat, images: request.images, files: request.files });
    if (request.receipt) timeline.push({ text: request.receipt, at: request.at });
    if (request.reply || !request.receipt || request.state === 'interrupted') {
      timeline.push({ text: request.reply || request.label, at: request.replyAt || request.at, request });
    }
    if (request.result) timeline.push({ text: request.result, at: request.resultAt || request.replyAt || request.at });
  }
  timeline.sort((a, b) => a.at - b.at);
  const entries = [];
  const html = timeline.map((message, index) => {
    if (message.user) {
      const text = (message.text?.trimStart() || message.files?.[0]?.name || '').slice(0, 240);
      entries.push({ id: message.id, seq: index, ts: message.at, text, image: !!message.images?.length });
    }
    const time = !index || message.at - timeline[index - 1].at > 5 * 60 * 1000 ? `<div class="time-sep">${esc(fmtTime(message.at))}</div>` : '';
    const avatar = message.user ? userAvatarHtml() : managerAvatar();
    const caption = message.user
      ? (message.viaWeChat ? `<span class="manager-chat-caption">${esc(tr('微信'))}</span>` : '')
      : `<div class="msg-name">${esc(managerName())}</div>`;
    const tasks = message.request ? managerTaskList(message.request, open.has(message.request.id)) : '';
    const fenced = !message.user && /^\s*```/m.test(message.text || '');
    const text = fenced ? `<div class="bubble has-output-block">${mdCached(message.text)}</div>`
      : message.text ? `<div class="bubble">${esc(message.text)}</div>` : '';
    const anchor = message.user ? ` data-manager-request="${esc(message.id)}"` : '';
    return `${time}<article class="msg manager-message ${message.user ? 'user' : 'agent'}" data-seq="${index}"${anchor} title="${esc(fmtTime(message.at))}">${avatar}
      <div class="msg-body">${caption}${imagesHtml(MANAGER_API, message.images)}${filesHtml(MANAGER_API, message.files)}${text}${tasks}</div>
    </article>`;
  }).join('');
  const suggestions=(view.suggestions||[]).map(s=>'<li>'+esc(s.room)+' · '+esc(s.goal)+' — '+esc(s.text)+'</li>').join('');
  setHtml(history, html+(suggestions?'<details class="manager-task-list"><summary>'+esc(tr('总管的只读建议'))+'</summary><ul>'+suggestions+'</ul></details>':''));
  $('#manager-no-requests').hidden = !!timeline.length||!!suggestions;
  if (atEnd) scroller.scrollTop = scroller.scrollHeight;
  managerMessageHistory.setEntries(entries);
}

function jumpToManagerMessage({ id }) {
  const message = $('#manager-history').querySelector(`[data-manager-request="${CSS.escape(id)}"]`);
  if (!message) return toast(tr('原消息不在这个会话里了'));
  const request = ++messageJump;
  return revealMessage(message, () => managerChatActive() && request === messageJump);
}

function updateManagerComposer() {
  const input = $('#manager-input');
  const attachments = managerUI.attachments;
  input.disabled = managerUI.enabled !== true;
  $('#manager-attach').disabled = input.disabled || managerUI.sending;
  $('#manager-submit').disabled = input.disabled || managerUI.sending || attachments.some((file) => file.status !== 'done')
    || (!input.value.trim() && !attachments.length);
  $('#manager-chat-disabled').hidden = managerUI.enabled !== false;
  if (managerChatActive()) syncChatEffects();
}

function renderManagerIdentity(profileChanged) {
  updateManagerSidebar();
  $('#manager-title').textContent = managerName();
  setHtml($('#manager-icon'), managerAvatar('room-avatar-mark'));
  const conv = currentConv();
  if (profileChanged && conv && convMessages(conv).some((message) => message.managerTaskId)) keepBottom(renderMessages);
}

function applyManagerSummary(view) {
  const { enabled, agent, name, avatarV, gptModel, gptEffort } = view.settings;
  const rosterChanged = enabled !== managerUI.enabled || name !== managerUI.name || agent !== managerUI.agent;
  const profileChanged = name !== managerUI.name || avatarV !== managerUI.avatarV || agent !== managerUI.agent;
  Object.assign(managerUI, {
    enabled, agent, name, avatarV, gptOptions: { model: gptModel || '', effort: gptEffort || '' },
    routingVersion: view.routingVersion, last: view.last, working: !!view.working,
  });
  renderManagerIdentity(profileChanged);
  updateManagerComposer();
  if (rosterChanged && !managerChatActive()) syncChatEffects();
}

async function refreshManagerBot({ toEnd = false } = {}) {
  if (!isLocalHost()) return;
  const mode = managerChatActive() ? 'chat' : managerPanelOpen() ? 'settings' : 'preview';
  const version = ++managerUI.version;
  const previousJump = messageJump;
  try {
    const view = await api('GET', MANAGER_API + '?view=' + mode);
    if (version !== managerUI.version) return;
    if (mode === 'chat') managerUI.chat = view;
    applyManagerSummary(view);
    if (managerPanelOpen() && view.rooms) renderManagerSettings(view);
    if (mode === 'chat' && managerChatActive()) renderManagerConversation(view, toEnd && previousJump === messageJump);
  } catch (err) {
    if (version !== managerUI.version) return;
    if (managerPanelOpen()) $('#manager-status').textContent = err.message;
    else if (managerChatActive()) toast(err.message);
  }
}

function queueManagerBotRefresh() {
  if (!isLocalHost()) return;
  clearTimeout(managerUI.refreshTimer);
  managerUI.refreshTimer = setTimeout(refreshManagerBot, 90);
}

async function openManagerConversation({ keepFocus, stayList }) {
  if (managerUI.chat) renderManagerConversation(managerUI.chat, true);
  await refreshManagerBot({ toEnd: !managerUI.chat });
  const input = $('#manager-input');
  if (managerChatActive() && !keepFocus && !stayList && !isNarrow() && !input.disabled) input.focus();
}

function renderManagerAttachments() {
  const files = managerUI.attachments;
  renderAttachmentTiles($('#manager-attachments'), files);
  storeSet('clawchat.managerAttachments', JSON.stringify(files.filter((file) => file.status === 'done')
    .map(({ id, kind, name }) => ({ id, kind, name }))));
  updateManagerComposer();
}

function initManagerAttachments(input) {
  const box = $('#manager-attachments');
  const picker = $('#manager-file-input');
  const button = $('#manager-attach');
  const chat = $('#manager-chat');
  const overlay = $('#manager-drop-overlay');
  try {
    const saved = JSON.parse(storeGet('clawchat.managerAttachments') || '[]');
    managerUI.attachments = saved.filter((file) => file?.kind === 'file'
      ? /^[a-f0-9]{24}$/.test(file.id) && typeof file.name === 'string'
      : /^[a-f0-9]{16}s?\.(png|jpg|gif|webp)$/.test(file?.id))
      .slice(0, 20)
      .map((file) => ({ ...file, url: file.kind === 'file' ? '' : `${MANAGER_API}/uploads/${file.id}`, status: 'done' }));
  } catch {}
  renderManagerAttachments();
  const add = (files) => {
    if (!managerChatActive() || button.disabled) return;
    const incoming = [...files];
    if (incoming.length + managerUI.attachments.length > 20) toast(tr('一条消息最多可以添加 20 个附件。'));
    uploadChatAttachments(incoming, managerUI.attachments, MANAGER_API, renderManagerAttachments);
    input.focus();
  };
  button.onclick = () => picker.click();
  picker.onchange = () => {
    add(picker.files);
    picker.value = '';
  };
  box.addEventListener('click', (event) => {
    const image = event.target.closest('.att img');
    if (image) return openLightbox(image.src);
    const remove = event.target.closest('.att-remove');
    if (!remove || managerUI.sending) return;
    const [file] = managerUI.attachments.splice(Number(remove.dataset.i), 1);
    if (file?.url) URL.revokeObjectURL(file.url);
    renderManagerAttachments();
  });
  ClawChatClipboard.bind(input,{
    scope:()=>managerChatActive()&&!button.disabled&&!input.disabled?{chat:conversationOpen,draft:managerUI.attachments}:null,
    add,read:IS_WIN && window.isSecureContext && navigator.clipboard?.read ? ()=>navigator.clipboard.read() : null,
    unavailable:()=>toast(tr('没有读到可粘贴的图片，请重新复制或用附件按钮选择文件。')),
  });
  let dragDepth = 0;
  chat.addEventListener('dragenter', (event) => {
    if (button.disabled || ![...(event.dataTransfer?.types || [])].includes('Files')) return;
    dragDepth++;
    overlay.hidden = false;
  });
  chat.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) overlay.hidden = true;
  });
  chat.addEventListener('drop', (event) => {
    dragDepth = 0;
    overlay.hidden = true;
    if (event.dataTransfer?.files.length) add(event.dataTransfer.files);
  });
}

function initManagerBot() {
  $('[data-tab="manager"]').hidden = !isLocalHost();
  const scroller = $('#manager-scroller');
  const latest = $('#manager-to-bottom');
  const updateLatest = () => {
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const far = distance > Math.max(240, scroller.clientHeight * 0.5);
    latest.classList.toggle('show', far);
    latest.tabIndex = far ? 0 : -1;
  };
  scroller.addEventListener('scroll', updateLatest, { passive: true });
  const resize = new ResizeObserver(() => requestAnimationFrame(() => {
    // 系统滚动条占宽时补偿右边留白，让消息和输入框仍在一条线上。
    scroller.style.setProperty('--manager-scrollbar-width', `${scroller.offsetWidth - scroller.clientWidth}px`);
    updateLatest();
  }));
  resize.observe(scroller);
  resize.observe($('#manager-history'));
  latest.onclick = () => {
    messageJump++;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: reduceMotion() ? 'auto' : 'smooth' });
  };
  const settings = $('#manager-settings');
  const name = $('#manager-name');
  const fileInput = $('#manager-avatar-file');
  const avatar = $('#manager-avatar-upload');
  name.addEventListener('input', () => {
    managerUI.nameDirty = true;
    renderManagerEditor();
  });
  settings.addEventListener('change', (event) => {
    if (event.target.matches('#manager-gpt-model, #manager-gpt-effort')) {
      const model = $('#manager-gpt-model').value;
      const selected = $('#manager-gpt-effort').value;
      const effort = effortsFor('gpt', model).includes(selected) ? selected : '';
      managerUI.gptDraft = { model, effort };
      if (event.target.id === 'manager-gpt-model') renderManagerGptEffort(model, effort);
    } else if (event.target.matches('#manager-enabled, #manager-grants [data-grant]')) {
      managerUI.routingDirty = true;
    } else return;
    renderManagerEditor();
  });
  avatar.onclick = () => fileInput.click();
  const restoreAvatar = async (event) => {
    const uploaded = managerUI.avatarDraft === undefined ? managerUI.avatarV : managerUI.avatarDraft;
    if (!uploaded || avatar.matches(':disabled')) return;
    event.preventDefault();
    const confirmed = await askConfirm({
      title: tr('恢复默认头像？'),
      text: tr('保存设置后，总管将使用所选的像素头像。'),
      ok: tr('恢复默认头像'),
    });
    if (confirmed !== true) return;
    managerUI.avatarDraft = managerUI.avatarV ? null : undefined;
    renderManagerEditor();
  };
  avatar.addEventListener('contextmenu', restoreAvatar);
  avatar.addEventListener('keydown', (event) => {
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) restoreAvatar(event);
  });
  for (const button of $('#manager-agent').querySelectorAll('button')) button.onclick = () => switchManagerAgent(button);
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file || avatar.matches(':disabled')) return;
    managerUI.uploading = true;
    renderManagerEditor();
    try {
      managerUI.avatarDraft = await squareImage(file, 160);
      $('#manager-status').textContent = '';
    } catch {
      $('#manager-status').textContent = tr('这张图片打不开，换一张试试');
    } finally {
      managerUI.uploading = false;
      renderManagerEditor();
    }
  });
  settings.addEventListener('submit', async (event) => {
    event.preventDefault();
    if ($('#manager-save').disabled) return;
    const patch = { action: 'settings', avatar: managerUI.avatarDraft };
    if (managerUI.nameDirty) patch.name = name.value;
    if (managerUI.gptDraft) Object.assign(patch, { gptModel: managerUI.gptDraft.model, gptEffort: managerUI.gptDraft.effort });
    if (managerUI.routingDirty) {
      Object.assign(patch, { enabled: $('#manager-enabled').checked, grants: managerGrantDraft() });
    }
    managerUI.saving = true;
    renderManagerEditor();
    try {
      const view = await api('POST', MANAGER_API, patch);
      Object.assign(managerUI, { nameDirty: false, routingDirty: false, gptDraft: undefined, avatarDraft: undefined });
      applyManagerSummary(view);
      renderManagerSettings(view);
      $('#manager-status').textContent = tr('总管 Bot 设置已保存。');
      refreshManagerBot();
      refreshWeChatSettings();
    } catch (err) {
      $('#manager-status').textContent = err.message;
    } finally {
      managerUI.saving = false;
      renderManagerEditor();
    }
  });

  const input = $('#manager-input');
  const composer = $('#manager-message');
  input.value = storeGet('clawchat.managerDraft') || '';
  if (isLocalHost()) initManagerAttachments(input);
  input.addEventListener('input', () => {
    storeSet('clawchat.managerDraft', input.value);
    updateManagerComposer();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 || isNarrow()) return;
    event.preventDefault();
    composer.requestSubmit();
  });
  composer.addEventListener('submit', async (event) => {
    event.preventDefault();
    const draft = input.value;
    const text = draft.trim();
    if (!managerChatActive() || $('#manager-submit').disabled) return;
    const attachments = managerUI.attachments;
    const images = attachments.filter((file) => file.kind === 'image').map((file) => file.id);
    const files = attachments.filter((file) => file.kind === 'file').map((file) => file.id);
    managerUI.sending = true;
    updateManagerComposer();
    try {
      await api('POST', MANAGER_API, { action: 'message', text, images, files });
      if (input.value === draft) {
        input.value = '';
        storeSet('clawchat.managerDraft', '');
      }
      for (const file of attachments) if (file.url) URL.revokeObjectURL(file.url);
      managerUI.attachments = [];
      renderManagerAttachments();
      await refreshManagerBot({ toEnd: true });
    } catch (err) {
      toast(err.message);
    } finally {
      managerUI.sending = false;
      updateManagerComposer();
    }
  });

  $('#manager-history').addEventListener('click', async (event) => {
    const image = event.target.closest('img.zoomable');
    if (image) return openLightbox(image.src);
    const button = event.target.closest('button[data-stop-task]');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      const { reply } = await api('POST', MANAGER_API, { action: 'stop', id: button.dataset.stopTask });
      toast(reply);
      await refreshManagerBot();
    } catch (err) {
      button.disabled = false;
      toast(err.message);
    }
  });
  $('#manager-chat-settings').onclick = () => openSettings('manager');
  $('#manager-wechat').onclick = async () => {
    await openSettings('general');
    await refreshWeChatSettings();
    $('#wechat-section').scrollIntoView({ block: 'nearest' });
    $('#wechat-room').focus({ preventScroll: true });
  };
}
