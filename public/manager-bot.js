'use strict';

const managerUI = { dirty: false, saving: false, version: 0, view: null };

function managerPanelOpen() {
  return $('#dlg-settings').open && !$('#manager-bot-panel').hidden && isLocalHost();
}

function renderManagerBot(view) {
  managerUI.view = view;
  if (!managerUI.dirty) {
    const grants = new Map(view.settings.grants.map((grant) => [grant.roomId, grant]));
    $('#manager-enabled').checked = view.settings.enabled;
    $('#manager-agent').value = view.settings.agent;
    $('#manager-grants').innerHTML = view.rooms.map(({ id, name, archived }) => {
      const grant = grants.get(id);
      const columns = ['read', 'assign', 'stop'].map((key) =>
        `<td><input type="checkbox" data-grant="${key}" aria-labelledby="manager-room-${esc(id)} manager-col-${key}"${grant?.[key] ? ' checked' : ''}></td>`).join('');
      const label = archived ? `${name} · ${tr('已归档')}` : name;
      return `<tr data-room="${esc(id)}"><th scope="row" id="manager-room-${esc(id)}">${esc(label)}</th>${columns}</tr>`;
    }).join('');
    $('#manager-grants-table').hidden = !view.rooms.length;
    $('#manager-no-rooms').hidden = !!view.rooms.length;
  }
  $('#manager-submit').disabled = !view.settings.enabled;
  $('#manager-fields').disabled = managerUI.saving;
  $('#manager-save').disabled = managerUI.saving || !managerUI.dirty;
  const history = $('#manager-history');
  const previous = new Map([...history.querySelectorAll('details')].map((el) => [el.dataset.request, el.open]));
  history.innerHTML = view.requests.map((request, i) => {
    const tasks = request.tasks.map((task) => `<li>
      <span>${esc(task.roomName)} · ${esc(task.agentName)}</span>
      <span class="manager-task-state">${esc(task.label)} <code>${esc(task.id)}</code>
        ${task.canStop ? `<button type="button" class="secondary" data-stop-task="${esc(task.id)}">${esc(tr('停止'))}</button>` : ''}</span>
    </li>`).join('');
    return `<details class="manager-request" data-request="${esc(request.id)}"${(previous.get(request.id) ?? i === 0) ? ' open' : ''}>
      <summary><span>${esc(request.text)}</span><small>${esc(request.label)}</small></summary>
      <div class="manager-request-body">
        <small>${esc(new Date(request.at).toLocaleString())} · <code>${esc(request.id)}</code></small>
        ${request.reply ? `<p>${esc(request.reply)}</p>` : ''}
        ${tasks ? `<ul>${tasks}</ul>` : ''}
        ${request.result ? `<p>${esc(request.result)}</p>` : ''}
      </div>
    </details>`;
  }).join('');
  $('#manager-no-requests').hidden = !!view.requests.length;
}

async function refreshManagerBot() {
  if (!managerPanelOpen()) return;
  const version = ++managerUI.version;
  try {
    const view = await api('GET', '/api/manager-bot');
    if (version === managerUI.version && managerPanelOpen()) renderManagerBot(view);
  } catch (err) {
    if (managerPanelOpen()) $('#manager-status').textContent = err.message;
  }
}

function queueManagerBotRefresh() {
  if (!managerPanelOpen()) return;
  clearTimeout(managerUI.refreshTimer);
  managerUI.refreshTimer = setTimeout(refreshManagerBot, 100);
}

function initManagerBot() {
  $('[data-tab="manager"]').hidden = !isLocalHost();
  const settings = $('#manager-settings');
  settings.addEventListener('change', () => {
    managerUI.dirty = true;
    $('#manager-save').disabled = managerUI.saving;
  });
  settings.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (managerUI.saving || !managerUI.dirty) return;
    const grants = [...$('#manager-grants').rows].map((row) => ({
      roomId: row.dataset.room,
      ...Object.fromEntries([...row.querySelectorAll('[data-grant]')].map((field) => [field.dataset.grant, field.checked])),
    }));
    managerUI.saving = true;
    $('#manager-fields').disabled = true;
    $('#manager-save').disabled = true;
    try {
      const view = await api('POST', '/api/manager-bot', {
        action: 'settings', enabled: $('#manager-enabled').checked, agent: $('#manager-agent').value, grants,
      });
      managerUI.dirty = false;
      managerUI.version++;
      renderManagerBot(view);
      $('#manager-status').textContent = tr('总管 Bot 设置已保存。');
      refreshWeChatSettings();
    } catch (err) {
      $('#manager-status').textContent = err.message;
    } finally {
      managerUI.saving = false;
      $('#manager-fields').disabled = false;
      $('#manager-save').disabled = !managerUI.dirty;
    }
  });
  $('#manager-message').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#manager-input');
    const button = $('#manager-submit');
    const text = input.value.trim();
    if (!text || button.disabled) return;
    button.disabled = true;
    try {
      await api('POST', '/api/manager-bot', { action: 'message', text });
      if (input.value.trim() === text) input.value = '';
      await refreshManagerBot();
    } catch (err) {
      $('#manager-status').textContent = err.message;
    } finally {
      button.disabled = !managerUI.view?.settings.enabled;
    }
  });
  $('#manager-history').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-stop-task]');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      const { reply } = await api('POST', '/api/manager-bot', { action: 'stop', id: button.dataset.stopTask });
      $('#manager-status').textContent = reply;
      await refreshManagerBot();
    } catch (err) {
      button.disabled = false;
      $('#manager-status').textContent = err.message;
    }
  });
  $('#manager-wechat').onclick = async () => {
    await openSettings('general');
    await refreshWeChatSettings();
    $('#wechat-section').scrollIntoView({ block: 'nearest' });
    $('#wechat-room').focus({ preventScroll: true });
  };
}
