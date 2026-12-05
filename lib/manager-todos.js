// 待办只投影已有台账、恢复记录和步骤。浏览、稍后提醒和知悉均不进入调度器。
import { createHash, randomUUID } from 'node:crypto';
import { tr } from './i18n.js';
import { isGroupStep, visibleWorks } from './room-work.js';
import { currentDecision, displayAction, withAuthority } from './manager-authority.js';
import { conflict, assertVersion } from './work-version.js';

export const publicBinding = Symbol('公开群');
export const coordinationScope = binding =>
  binding === publicBinding
    ? 'public'
    : createHash('sha256')
        .update('coordination:' + (binding || 'desktop'))
        .digest('hex');

const error = (status, message) => Object.assign(new Error(message), { status });
const order = (a, b) => b.at - a.at || a.id.localeCompare(b.id);
const cardId = (roomId, workId, kind, key) =>
  createHash('sha256').update(JSON.stringify([roomId, workId, kind, key])).digest('hex');
const halfHour = 30 * 60 * 1000;
const actions = {
  needs_you: ['resolve', 'snooze'],
  recovery: ['jump', 'prefill', 'acknowledge'],
  step: ['jump', 'prefill', 'snooze', 'dismiss'],
};

// 2B 对同一动作只建一张待拍板卡。私聊先问、群里再问时，以这次未决期间的群来源展示。
export function openGroupAsks(authority) {
  const asks = new Map();
  for (const entry of authority?.entries || []) {
    if (entry.historical) continue;
    if (entry.effect !== 'ask') asks.delete(entry.action);
    else if (entry.source?.kind === 'group') asks.set(entry.action, entry.source);
  }
  return asks;
}

export function groupGoal(work, messages) {
  if (!work) return '';
  let previous, title = '';
  // 旧快照的 source 可能只是最近一次拍板。改名须能在对应的公开老板原话中核实。
  for (const version of [...(work.history || []), work]) {
    if (!version.goal || version.goal === previous) continue;
    previous = version.goal;
    const source = version.changedBy || version.source || version.lastSource;
    const seq = source?.kind === 'group' ? source.seq : /^group:(\d+)$/u.exec(source)?.[1];
    const msg = messages[seq];
    const initial = version.version === 1 && work.scope === 'public' && work.origin !== 'manager' &&
      work.source?.kind !== 'manager' && (!source || seq != null);
    if (initial || (msg?.from === 'user' && !msg.dm && !msg.pm && !msg.managerTaskId && msg.text?.includes(version.goal)))
      title = version.goal;
  }
  return title;
}

function records(
  manager,
  roomId,
  binding,
  { publicOnly = false, includeSnoozed = false, now = Date.now() } = {}
) {
  // publicOnly 只由群主的群内入口指定；总管聊天、跨群汇总始终按当前授权读取。
  const managerRead = manager.grant(roomId, 'read');
  if (!publicOnly && !managerRead) return [];
  const room = manager.store.getRoom(roomId),
    state = manager.store.getState(roomId);
  const works = visibleWorks(state, binding, publicOnly || binding === publicBinding);
  const byId = new Map(works.map(w => [w.id, w]));
  const scope = coordinationScope(binding);
  const marks = new Map(
    (state.coordinationTodoMarks || []).filter(m => m.scope === scope).map(m => [m.key, m])
  );
  const oldDismissals = new Set(
    (state.dismissedCoordination || []).filter(m => m.scope === scope).map(m => m.key)
  );
  const rows = [];
  function add(work, kind, key, fields, decision = null) {
    const id = cardId(roomId, work?.id, kind, key);
    const workVersion = work?.version ?? null,
      authorityRevision = work?.authorityRevision || 0;
    const mark = marks.get(id);
    const current = mark && mark.workVersion === workVersion && mark.authorityRevision === authorityRevision;
    if (current && (mark.dismissed || mark.acknowledged)) return;
    const snoozedUntil = current && mark.snoozedUntil > now ? mark.snoozedUntil : null;
    if (snoozedUntil && !includeSnoozed) return;
    const allowedActions = actions[kind].filter(a => {
      if (room.archivedAt || room.archivedJoint) return a === 'jump' || a === 'prefill';
      return a !== 'resolve' || publicOnly || manager.grant(roomId, 'assign');
    });
    const card = {
      id,
      kind,
      roomId,
      roomName: room.name,
      workId: work?.id ?? null,
      workVersion,
      authorityRevision,
      options: [],
      recommended: null,
      snoozedUntil,
      allowedActions,
      ...fields,
    };
    rows.push({ card, work, decision });
  }
  const requests = managerRead ? manager.state.requests : [];
  const messages = managerRead ? null : manager.store.getMessages(roomId);
  const requestTimes = new Map(requests.map(r => [r.id, r.at]));
  for (const w of works) {
    const groupAsks = !managerRead && openGroupAsks(w.authority);
    for (const d of w.authority?.decisions || []) {
      if (d.type !== 'needs_you' || d.status !== 'open') continue;
      const opened = d.opened?.source;
      const source = managerRead || opened?.kind === 'group' ? opened : groupAsks.get(d.action);
      if (!managerRead && source?.kind !== 'group') continue;
      const action = displayAction(d.action);
      const question = tr('是否批准本事项的「{action}」？', { action });
      const openedAt = source === opened ? d.opened?.at : null;
      const origin =
        openedAt == null && source?.kind === 'group' && manager.store.getMessages(roomId)[source.seq];
      const at =
        openedAt ?? (origin && !origin.dm && !origin.pm ? origin.ts : requestTimes.get(source?.id));
      add(
        w,
        'needs_you',
        d.id,
        {
          title: managerRead ? w.goal : groupGoal(w, messages) || question,
          why: question,
          suggestedReply: tr('请先保留「{action}」的限制。', { action }),
          options: ['allow', 'deny'],
          recommended: d.recommended || 'deny',
          at: at || 0,
        },
        d
      );
    }
  }
  function recoveryCard(r, task, recovery, w) {
    const reasons = [];
    if (recovery.process === 'lost') reasons.push(tr('执行进程失联。'));
    if (recovery.artifacts === 'unverifiable') reasons.push(tr('本版原件尚无法核验。'));
    if (recovery.delivery === 'unknown') reasons.push(tr('送达结果未知。'));
    if (recovery.delivery === 'partial') reasons.push(tr('仅有部分送达回执。'));
    if (reasons.length)
      add(
        w,
        'recovery',
        [r.id, task?.id, recovery.attempt, recovery.process, recovery.artifacts, recovery.delivery],
        {
          title: w?.goal || tr('核对中断任务'),
          why: reasons.join(' '),
          suggestedReply: tr('请核对现有原件和送达回执，仅说明已确认和待核实的部分。'),
          at: task?.finishedAt || task?.startedAt || r.at || 0,
        }
      );
  }
  for (const r of requests) {
    const ownRequest = !publicOnly && binding !== publicBinding && (r.binding || '') === (binding || '');
    if (r.state === 'interrupted' && !r.tasks.length && r.recovery && ownRequest) {
      const rooms = new Set(
        [r.outboundRoomId, r.imageBatch?.roomId, ...(r.deliveryJournal || []).map(x => x.roomId)].filter(
          Boolean
        )
      );
      if (rooms.size === 1 && rooms.has(roomId)) recoveryCard(r, null, r.recovery, null);
    }
    for (const task of r.tasks) {
      if (task.roomId !== roomId || !task.recovery || task.state !== 'interrupted') continue;
      const w = byId.get(task.workId);
      if (task.workId ? !w || w.version !== task.workVersion : !ownRequest) continue;
      recoveryCard(r, task, task.recovery, w);
    }
  }
  for (const s of state.taskPlan?.steps || []) {
    if (!managerRead && !isGroupStep(s)) continue;
    const w = byId.get(s.workId);
    if (s.superseded || (s.workId && (!w || w.version !== s.workVersion))) continue;
    const at = s.finishedAt || s.startedAt || s.createdAt || 0;
    const late = ['draft', 'queued', 'running', 'executed'].includes(s.status) && at && now - at > halfHour;
    if (!late && !['blocked', 'partial'].includes(s.status)) continue;
    const legacyKey = [s.workId, s.workVersion, s.id, s.status].join('/');
    if (!w?.authorityRevision && oldDismissals.has(legacyKey)) continue;
    const why =
      s.status === 'partial' && s.manifest?.missing?.length
        ? tr('缺少本版原件：{items}', { items: s.manifest.missing.join('、') })
        : s.reason ||
          (late
            ? tr('超过半小时尚无完成记录。')
            : s.status === 'partial'
              ? tr('本版交付仍不齐。')
              : tr('前置步骤尚未完成。'));
    const title = s.title || (managerRead ? w?.goal : groupGoal(w, messages)) || tr('步骤卡点');
    add(w, 'step', [s.id, s.status, s.attempt, at, s.reason, s.manifest?.missing], {
      title,
      why,
      at,
      suggestedReply: tr('请说明「{step}」还缺什么，以及现有的核对依据。', {
        step: title,
      }),
    });
  }
  return rows.sort((a, b) => order(a.card, b.card));
}

export function roomTodos(manager, roomId, binding = '', options) {
  return records(manager, roomId, binding, options).map(r => r.card);
}

export function allTodos(manager, { includeSnoozed, now } = {}) {
  const options = { includeSnoozed, now };
  return manager.state.settings.grants.flatMap(g => roomTodos(manager, g.roomId, '', options)).sort(order);
}

export function actOnTodo(manager, roomId, id, input, binding = '', publicOnly = false) {
  if (!publicOnly && !manager.grant(roomId, 'read')) throw error(403, tr('该群未授权总管 Bot 查看公开消息。'));
  const room = manager.store.getRoom(roomId);
  if (room?.archivedJoint || room?.archivedAt) throw error(409, tr('聊天已归档'));
  const { action, expectedVersion, authorityRevision, snoozedUntil, decision } = input || {};
  if (
    !(expectedVersion === null || (Number.isSafeInteger(expectedVersion) && expectedVersion >= 0)) ||
    !Number.isSafeInteger(authorityRevision) ||
    authorityRevision < 0
  )
    throw error(400, tr('请提供事项版本和授权修订号。'));
  const now = Date.now();
  const row = records(manager, roomId, binding, { publicOnly, includeSnoozed: true, now }).find(
    r => r.card.id === id
  );
  if (!row || expectedVersion !== row.card.workVersion || authorityRevision !== row.card.authorityRevision)
    throw conflict();
  if (!actions[row.card.kind].includes(action) || ['jump', 'prefill'].includes(action))
    throw error(400, tr('此待办不支持该操作。'));
  const state = manager.store.getState(roomId);
  if (row.work) assertVersion(state, { id: row.work.id, version: expectedVersion, authorityRevision });
  let patch;
  if (action === 'resolve') {
    if (!publicOnly && !manager.grant(roomId, 'assign')) throw error(403, tr('本群尚未授权修改事项许可。'));
    if (!['allow', 'deny'].includes(decision)) throw error(400, tr('请明确选择批准或拒绝。'));
    const op = row.decision.action;
    const quote =
      decision === 'allow'
        ? tr('批准「{action}」。', { action: displayAction(op) })
        : tr('拒绝「{action}」。', { action: displayAction(op) });
    const next = withAuthority(row.work, [{ action: op, effect: decision, quote }], {
      kind: 'inbox',
      id: randomUUID(),
      seq: null,
      at: now,
    });
    patch = { roomWorks: state.roomWorks.map(w => (w.id === next.id ? next : w)) };
  } else {
    if (action === 'snooze' && (!Number.isSafeInteger(snoozedUntil) || snoozedUntil <= now))
      throw error(400, tr('稍后提醒时间必须是未来的毫秒时间戳。'));
    const scope = coordinationScope(binding);
    const marks = (state.coordinationTodoMarks || []).filter(
      m =>
        !(m.key === id && m.scope === scope) &&
        !(m.snoozedUntil && m.snoozedUntil <= now) &&
        !(
          row.work &&
          m.workId === row.work.id &&
          (m.workVersion !== expectedVersion || m.authorityRevision !== authorityRevision)
        )
    );
    marks.push({
      scope,
      key: id,
      workId: row.card.workId,
      workVersion: expectedVersion,
      authorityRevision,
      ...(action === 'snooze'
        ? { snoozedUntil }
        : action === 'dismiss'
          ? { dismissed: true }
          : { acknowledged: true }),
    });
    patch = { coordinationTodoMarks: marks };
  }
  manager.store.saveState(roomId, { ...state, ...patch });
  Object.assign(state, patch);
  if (action === 'resolve' && manager.mediaTransfer && !manager.mediaTransfer.canSend())
    manager.mediaTransfer.controller.abort();
  manager.refreshSuggestions(true);
  if (action === 'resolve')
    manager.hub.emit('event', { type: 'task-plan', roomId, revision: state.taskPlan?.revision || null });
  return {
    ok: true,
    workVersion: expectedVersion,
    authorityRevision: authorityRevision + Number(action === 'resolve'),
  };
}

// 只读承接。已决卡不再出现在待办列表；在点击预填时按原卡和两个版本重新校验。
// 只把群公开事项的文字带进群草稿，永不从总管私聊复制事项或直接送达。
export function approvedSendDraft(manager, roomId, id, version, revision, publicOnly) {
  const read = manager.grant(roomId, 'read');
  if (!publicOnly && (!read || !manager.grant(roomId, 'assign')))
    throw error(403, tr('本群尚未授权修改事项许可。'));
  const room = manager.store.getRoom(roomId);
  if (!room || room.archivedAt || room.archivedJoint) throw conflict();
  const works = visibleWorks(manager.store.getState(roomId), '', true);
  for (const w of works) {
    if (w.version !== version || w.authorityRevision !== revision) continue;
    const latest = currentDecision(w, 'send');
    if (latest?.version !== version || latest.effect !== 'allow' || latest.source?.kind !== 'inbox') continue;
    for (const d of w.authority?.decisions || []) {
      if (d.type !== 'needs_you' || d.action !== 'send' || d.status !== 'resolved' ||
          d.resolution?.source?.id !== latest.source.id || d.resolution.effect !== 'allow' ||
          cardId(roomId, w.id, 'needs_you', d.id) !== id) continue;
      // 私聊先问、群里随后也问过同一轮时，仍能看到自己的承接。
      const i = w.authority.entries.indexOf(latest);
      if (!read && d.opened?.source?.kind !== 'group' &&
          !openGroupAsks({ entries: w.authority.entries.slice(0, i) }).has('send')) continue;
      const title = read ? w.goal : groupGoal(w, manager.store.getMessages(roomId));
      return { draft: title ? tr('请将「{title}」第 {version} 版的已核验成品发给我。', { title, version }) :
        tr('请将本事项第 {version} 版的已核验成品发给我。', { version }) };
    }
  }
  return { draft: null };
}
