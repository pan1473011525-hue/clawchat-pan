'use strict';

const MANAGER_CHAT_KEY = 'm:manager-bot';
const MANAGER_API = '/api/manager-bot';
const managerUI = { saving: false, sending: false, working: false, version: 0, enabled: null, name: '', avatarV: '', last: null, chat: null, attachments: [] };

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

function managerAvatar(size, kind = 'avatar', src = managerAvatarUrl(managerUI.avatarV)) {
  return src
    ? `<img class="${kind} manager-avatar" src="${esc(src)}" alt="" decoding="async">`
    : `<span class="${kind} manager-avatar" aria-hidden="true">${uiIcon('manager', size)}</span>`;
}

function managerPreview() {
  return managerUI.last ? plainSnippet(managerUI.last.text, 100)
    : managerUI.enabled === false ? tr('总管 Bot 当前未启用。') : tr('还没有消息');
}

function managerSidebarRow() {
  const active = managerChatActive();
  return `<li class="conv-item${active ? ' active' : ''}" data-key="${MANAGER_CHAT_KEY}">
    <button type="button" class="conv-open"${active ? ' aria-current="true"' : ''}>
      <span class="conv-avatar">${managerAvatar(22, 'room-avatar-mark')}</span>
      <span class="conv-meta">
        <span class="conv-line"><span class="name">${esc(managerName())}</span><span class="time">${managerUI.last ? fmtShort(managerUI.last.at) : ''}</span></span>
        <span class="conv-line"><span class="conv-preview">${esc(managerPreview())}</span></span>
      </span>
    </button>
  </li>`;
}

function updateManagerSidebar() {
  const row = $('#conv-list').querySelector(`[data-key="${MANAGER_CHAT_KEY}"]`);
  if (!row) return;
  row.querySelector('.name').textContent = managerName();
  setHtml(row.querySelector('.conv-avatar'), managerAvatar(22, 'room-avatar-mark'));
  row.querySelector('.conv-preview').textContent = managerPreview();
  row.querySelector('.time').textContent = managerUI.last ? fmtShort(managerUI.last.at) : '';
}

function managerGrantDraft() {
  return [...$('#manager-grants').rows].map((row) => ({
    roomId: row.dataset.room,
    ...Object.fromEntries([...row.querySelectorAll('[data-grant]')].map((field) => [field.dataset.grant, field.checked])),
  }));
}

function renderManagerEditor() {
  const { avatarDraft, avatarV, nameDirty, routingDirty, saving, uploading } = managerUI;
  const src = avatarDraft === undefined ? managerAvatarUrl(avatarV) : avatarDraft;
  setHtml($('#manager-avatar-preview'), managerAvatar(20, 'avatar', src));
  $('#manager-avatar-upload').disabled = !!uploading;
  $('#manager-avatar-remove').hidden = !src;
  $('#manager-avatar-remove').disabled = !!uploading;
  $('#manager-fields').disabled = saving;
  $('#manager-save').disabled = saving || !!uploading || !(routingDirty || nameDirty || avatarDraft !== undefined);
}

function renderManagerSettings(view) {
  const grants = new Map(view.settings.grants.map((grant) => [grant.roomId, grant]));
  if (managerUI.routingDirty) {
    for (const grant of managerGrantDraft()) grants.set(grant.roomId, grant);
  } else {
    $('#manager-enabled').checked = view.settings.enabled;
    $('#manager-agent').value = view.settings.agent;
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
  renderManagerEditor();
}

function managerTaskList(request, open) {
  const tasks = request.tasks.map((task) => `<li>
    <span>${esc(task.roomName)} · ${esc(task.agentName)}</span>
    <span class="manager-task-state">${esc(task.label)} <code>${esc(task.id)}</code>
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
    timeline.push({ text: request.text, at: request.at, user: true, viaWeChat: request.viaWeChat, images: request.images, files: request.files });
    if (request.receipt) timeline.push({ text: request.receipt, at: request.at });
    if (request.reply || !request.receipt || request.state === 'interrupted') {
      timeline.push({ text: request.reply || request.label, at: request.replyAt || request.at, request });
    }
    if (request.result) timeline.push({ text: request.result, at: request.resultAt || request.replyAt || request.at });
  }
  timeline.sort((a, b) => a.at - b.at);
  const html = timeline.map((message, index) => {
    const time = !index || message.at - timeline[index - 1].at > 5 * 60 * 1000 ? `<div class="time-sep">${esc(fmtTime(message.at))}</div>` : '';
    const avatar = message.user ? userAvatarHtml() : managerAvatar(16);
    const caption = message.user
      ? (message.viaWeChat ? `<span class="manager-chat-caption">${esc(tr('微信'))}</span>` : '')
      : `<div class="msg-name">${esc(managerName())}</div>`;
    const tasks = message.request ? managerTaskList(message.request, open.has(message.request.id)) : '';
    const text = message.text ? `<div class="bubble">${esc(message.text)}</div>` : '';
    return `${time}<article class="msg manager-message ${message.user ? 'user' : 'agent'}" title="${esc(fmtTime(message.at))}">${avatar}
      <div class="msg-body">${caption}${imagesHtml(MANAGER_API, message.images)}${filesHtml(MANAGER_API, message.files)}${text}${tasks}</div>
    </article>`;
  }).join('');
  setHtml(history, html);
  $('#manager-no-requests').hidden = !!timeline.length;
  if (atEnd) scroller.scrollTop = scroller.scrollHeight;
}

function updateManagerComposer() {
  const input = $('#manager-input');
  const attachments = managerUI.attachments;
  input.disabled = managerUI.enabled !== true;
  $('#manager-attach').disabled = input.disabled || managerUI.sending;
  $('#manager-submit').disabled = input.disabled || managerUI.sending || attachments.some((file) => file.status !== 'done')
    || (!input.value.trim() && !attachments.length);
  $('#manager-chat-disabled').hidden = managerUI.enabled !== false;
  if (managerChatActive()) ChatBackground.setWorking(managerIsWorking());
}

function applyManagerSummary(view) {
  const { enabled, name, avatarV } = view.settings;
  const profileChanged = name !== managerUI.name || avatarV !== managerUI.avatarV;
  Object.assign(managerUI, { enabled, name, avatarV, last: view.last, working: !!view.working });
  updateManagerSidebar();
  updateManagerComposer();
  $('#manager-title').textContent = managerName();
  setHtml($('#manager-icon'), managerAvatar(20, 'room-avatar-mark'));
  const conv = currentConv();
  if (profileChanged && conv && convMessages(conv).some((message) => message.managerTaskId)) keepBottom(renderMessages);
}

async function refreshManagerBot({ toEnd = false } = {}) {
  if (!isLocalHost()) return;
  const mode = managerChatActive() ? 'chat' : managerPanelOpen() ? 'settings' : 'preview';
  const version = ++managerUI.version;
  try {
    const view = await api('GET', MANAGER_API + '?view=' + mode);
    if (version !== managerUI.version) return;
    applyManagerSummary(view);
    if (managerPanelOpen() && view.rooms) renderManagerSettings(view);
    if (mode === 'chat') {
      managerUI.chat = view;
      if (managerChatActive()) renderManagerConversation(view, toEnd);
    }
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
  await refreshManagerBot({ toEnd: true });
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
  input.addEventListener('paste', (event) => {
    if (!event.clipboardData?.files.length) return;
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    add(event.clipboardData.files);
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
  const settings = $('#manager-settings');
  const name = $('#manager-name');
  const fileInput = $('#manager-avatar-file');
  name.addEventListener('input', () => {
    managerUI.nameDirty = true;
    renderManagerEditor();
  });
  settings.addEventListener('change', (event) => {
    if (event.target === fileInput || event.target === name) return;
    managerUI.routingDirty = true;
    renderManagerEditor();
  });
  $('#manager-avatar-upload').onclick = () => fileInput.click();
  $('#manager-avatar-remove').onclick = () => {
    managerUI.avatarDraft = null;
    renderManagerEditor();
  };
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file || managerUI.saving || managerUI.uploading) return;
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
    if (managerUI.routingDirty) {
      Object.assign(patch, { enabled: $('#manager-enabled').checked, agent: $('#manager-agent').value, grants: managerGrantDraft() });
    }
    managerUI.saving = true;
    renderManagerEditor();
    try {
      const view = await api('POST', MANAGER_API, patch);
      Object.assign(managerUI, { nameDirty: false, routingDirty: false, avatarDraft: undefined });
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
