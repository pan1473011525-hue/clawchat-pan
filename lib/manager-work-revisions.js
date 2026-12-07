// 总管只续办仍在执行且已经授权的分工。修订使用新的执行编号，迟到的旧回执不会结算新版。
import { revokedDuring } from './manager-authority.js';
import { makeWork, workInstructions } from './room-work.js';
import { expectsDraft, mayRetryDraft } from './manager-draft.js';

export const dispatchOf = t => t.attemptId || t.id;
export const stepOf = t => t.followStep || t.draftRetry?.stepId || dispatchOf(t);

// 同通道、早于回复的实际派单是关联依据。普通公开回复也可以补交原件。
export function receiptAttempt(messages, reply) {
  if (!reply || reply.dm || reply.pm) return null;
  if (typeof reply.managerResultId === 'string') return reply.managerResultId;
  const parentSeq = reply.replyTo?.seq;
  if (!Number.isInteger(parentSeq) || parentSeq >= reply.seq) return null;
  return (
    messages.find(m => m.seq === parentSeq && m.from === 'user' && !m.dm && !m.pm)?.managerTaskId || null
  );
}

export function resultMessage(manager, task) {
  const st = manager.store.getState(task.roomId);
  const messages = manager.store.getMessages(task.roomId);
  const seq = task.followStep && st.taskPlan?.steps.find(s => s.id === task.followStep)?.resultSeq;
  if (Number.isInteger(task.verifiedSeq)) {
    const reply = messages.find(m => m.seq === task.verifiedSeq && !m.dm && !m.pm && m.from === task.agent);
    const dispatch = dispatchOf(task),
      attempt = receiptAttempt(messages, reply);
    return reply &&
      (attempt === dispatch || attempt === dispatch + ':verify' || (task.followStep && seq === reply.seq))
      ? reply
      : undefined;
  }
  return messages.findLast(
    m =>
      !m.pm &&
      !m.dm &&
      m.from === task.agent &&
      (task.followStep ? Number.isInteger(seq) && m.seq === seq : m.managerResultId === dispatchOf(task))
  );
}

export function syncWorkVersions(manager, request) {
  if (request.state !== 'working') return false;
  const changed = new Map();
  for (const task of request.tasks) {
    if (
      !task.workId ||
      task.state === 'stopping' ||
      !manager.grant(task.roomId, 'read') ||
      !manager.grant(task.roomId, 'assign')
    )
      continue;
    const st = manager.store.getState(task.roomId),
      w = st.roomWorks?.find(x => x.id === task.workId);
    if (
      task.state === 'running' &&
      task.role === 'make' &&
      ((w && revokedDuring(w, task)) ||
        ((w?.stage === 'hold' || task.draftRequired) && w?.version !== task.workVersion) ||
        (task.draftRetry && !mayRetryDraft(manager, request, task)))
    )
      manager.hub.stopManagerTask(task.roomId, task.agent, dispatchOf(task));
    if (
      !w ||
      w.version === task.workVersion ||
      w.stage !== 'active' ||
      w.changeKind === 'assign' ||
      changed.has(w.id)
    )
      continue;
    const group = request.tasks.filter(t => t.workId === w.id);
    if (
      group.some(
        t =>
          revokedDuring(w, t) ||
          t.draftRequired ||
          t.mediaFinished ||
          ['sending', 'stopping', 'stopped', 'failed', 'revoked', 'archived'].includes(t.state)
      ) ||
      !group.some(t => ['running', 'queued'].includes(t.state))
    )
      continue;
    const room = manager.store.getRoom(task.roomId);
    if (room.archivedAt || !group.every(t => room.members.includes(t.agent))) continue;
    const refreshed = group.map(old => {
      const attemptId = old.id + '@v' + w.version;
      const before = w.history?.find(h => h.version === old.workVersion);
      const changedOutput = w.outputKind && before && Object.hasOwn(before, 'outputKind') && before.outputKind !== w.outputKind;
      // 群消息已实际叫到同一位时，直接收该公开回执。需要依赖的审稿仍按顺序派发。
      const follow =
        w.changeKind === 'group' && !old.dependsOn?.length && old.role !== 'review'
          ? st.taskPlan.steps.find(
              s =>
                s.workId === w.id &&
                s.workVersion === w.version &&
                s.origin === 'group' &&
                s.sourceSeq === w.lastSeq &&
                s.agent === old.agent &&
                s.role === old.role
            )
          : null;
      const duty =
        old.role === 'review'
          ? '负责复核本版交付，逐项核对生效清单与验收要求。'
          : old.role === 'plan'
            ? '负责提出符合本版要求的方案。'
            : '负责按最新目标准备本版交付。';
      const next = {
        ...old,
        attemptId,
        workVersion: w.version,
        followStep: follow?.id || null,
        text: duty + '\n\n' + workInstructions(w),
        state: 'queued',
        executed: false,
        result: '',
        reason: '',
        verdict: null,
        partial: false,
        verification: null,
        verifiedSeq: null,
        reuseProof: null,
        reviewInput: null,
        memberReceipt: null,
        previousFiles: null,
        ...(old.role === 'make' && changedOutput
          ? { receiptOutput: w.outputKind }
          : !old.receiptOutput && expectsDraft(old) ? { receiptOutput: 'text' } : {}),
        ...(old.imageItems && { imageItems: w.outputKind === 'text' ? [] : [...w.items] }),
        ...(w.allowReturn === false
          ? { mediaDelivery: null }
          : old.mediaDelivery?.items && {
              mediaDelivery: {
                ...old.mediaDelivery,
                items: [...w.items],
                images: { ...old.mediaDelivery.images, count: w.items.length },
              },
            }),
      };
      return next;
    });
    changed.set(w.id, refreshed);
    const copies = refreshed
      .filter(t => !t.followStep)
      .map(t => ({
        id: dispatchOf(t),
        text: t.baseText,
        role: t.role,
        agent: t.agent,
        dependsOn: (t.dependsOn || []).map(id => stepOf(refreshed.find(x => x.id === id))),
      }));
    if (copies.length)
      makeWork(manager.store, manager.hub, room, {
        prior: w,
        tasks: copies,
        sourceId: w.lastSource,
        sourceSeq: w.lastSeq,
      });
  }
  if (!changed.size) return false;
  const next = [...changed.values()].flat();
  manager.changeRequest(request.id, r => ({
    ...r,
    tasks: r.tasks.map(t => next.find(n => n.id === t.id) || t),
  }));
  return true;
}
