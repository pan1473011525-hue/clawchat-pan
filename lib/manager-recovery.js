// 进程是否退出、是否有成品、接收端是否确认，是三条独立事实。恢复入口没有派单或发送能力。
import { originalHash } from './manager-receipt.js';
import { tr } from './i18n.js';
import { updateWorkStep, imageWork } from './room-work.js';
import { orderedDeliverables, projectMedia, mediaGroup } from './manager-media.js';
import { inspectManifest, inspectArtifactProof } from './manager-close-guard.js';
import { dispatchOf, stepOf, resultMessage } from './manager-work-revisions.js';

export function transferState(rows = [], intentions = null) {
  if (!rows.length) return 'unverified';
  if (rows.some(x => x.status === 'pending' || x.status === 'unknown')) return 'unknown';
  if (
    intentions &&
    rows.some(
      row =>
        row.status === 'sent' &&
        !intentions.some(
          item =>
            item.attempt === row.attempt &&
            item.roomId === row.roomId &&
            item.workVersion === row.workVersion &&
            item.index === row.index &&
            item.total === row.total &&
            item.sha256 === row.sha256
        )
    )
  )
    return 'unknown';
  const total = rows[0].total;
  return Number.isInteger(total) &&
    total > 0 &&
    rows.every(x => x.total === total) &&
    rows.length === total &&
    new Set(rows.map(x => x.index)).size === total &&
    rows.every(x => Number.isInteger(x.index) && x.index >= 0 && x.index < total && x.status === 'sent')
    ? 'sent'
    : rows.some(x => x.status === 'sent')
      ? 'partial'
      : 'not_sent';
}
export function transferRecord(manager, requestId, row) {
  manager.changeRequest(requestId, r => {
    const journal = r.deliveryJournal || [];
    const previous = journal.find(
      x =>
        x.key === row.key || (x.attempt === row.attempt && x.roomId === row.roomId && x.index === row.index)
    );
    if (previous?.status === 'sent' && row.status !== 'pending') return r;
    if (row.status === 'pending' && previous && ['sent', 'pending', 'unknown'].includes(previous.status))
      throw Object.assign(new Error(tr('上次传输已经发出或结果不明，未重复发送。')), { status: 409 });
    return {
      ...r,
      ...(row.status === 'pending' && {
        deliveryIntent: [
          ...(r.deliveryIntent || []).filter(
            x => x.attempt !== row.attempt || x.roomId !== row.roomId || x.index !== row.index
          ),
          {
            roomId: row.roomId,
            attempt: row.attempt,
            workVersion: row.workVersion,
            index: row.index,
            total: row.total,
            sha256: row.sha256,
          },
        ],
      }),
      deliveryJournal: [...journal.filter(x => x.key !== row.key), { ...row, at: Date.now() }],
    };
  });
}
export function recoveryFacts(manager, request, task) {
  const st = manager.store.getState(task.roomId),
    attempt = dispatchOf(task);
  const outcome = [st.managerOutcome, ...(st.managerExits || [])].find(
    x => x?.id === attempt && ['done', 'failed', 'stopped'].includes(x.state)
  );
  const step = st.taskPlan?.steps.find(
    s => s.id === stepOf(task) && s.workId === task.workId && s.workVersion === task.workVersion
  );
  const readable = manager.grant(task.roomId, 'read');
  const msg = readable && resultMessage(manager, task);
  const room = manager.store.getRoom(task.roomId);
  let proof = step?.manifest;
  if (!proof && readable && msg && task.imageItems?.length && room)
    proof = orderedDeliverables(
      room,
      msg.text,
      task.imageItems,
      msg,
      manager.store.uploadsDir(room.id),
      task.startedAt,
      task.reuseProof
    );
  const images = !!(
    task.imageItems?.length ||
    proof ||
    task.mediaDelivery?.images ||
    (task.role === 'make' &&
      (imageWork(task.baseText || task.text || '') ||
        /^(?:png|jpe?g|webp|图片|原图|image)$/iu.test(task.mediaDelivery?.hint || '')))
  );
  const original = step?.artifactProof;
  const verifiedFile = !!(
    original?.files?.some(f => mediaGroup(f.name) === 'image') &&
    !task.imageItems?.length &&
    readable &&
    inspectArtifactProof(manager.store, task.roomId, original)
  );
  const verified =
    verifiedFile ||
    (readable && proof && inspectManifest(manager.store, task.roomId, proof, task.imageItems || []));
  let observed = 0;
  if (images && readable && !verified && room)
    for (const name of (task.imageItems || []).slice(0, 50))
      if (
        typeof name === 'string' &&
        !/[/\\]/u.test(name) &&
        ['png', 'jpg', 'webp', 'gif'].some(x => projectMedia([room], name + '.' + x).length)
      )
        observed++;
  const rows = (request.deliveryJournal || []).filter(
    x => x.attempt === attempt && x.roomId === task.roomId && x.workVersion === (task.workVersion ?? null)
  );
  let delivery = task.mediaDelivery ? transferState(rows, request.deliveryIntent) : 'not_requested';
  if (delivery === 'sent') {
    // 接收端确认的字节还须与本版原件一致。完整但属于其他文件的回执不能结算这份交付。
    const ordered = verified && proof?.sources?.map(s => s.receiptSha256 || originalHash(s.file));
    const declared = task.memberReceipt?.files?.map(s => s.sha256) || original?.files?.map(s => s.sha256);
    if (ordered && (rows.length !== ordered.length || rows.some(row => row.sha256 !== ordered[row.index])))
      delivery = 'unknown';
    else if (declared?.length && rows.some(row => !declared.includes(row.sha256))) delivery = 'unknown';
    else if (!ordered && !declared?.length && !request.deliveryIntent?.length) delivery = 'unverified';
  }
  return {
    outcome,
    fields: {
      process: outcome ? 'exited' : 'lost',
      attempt,
      artifacts: images ? (verified ? 'verified' : 'unverifiable') : 'not_requested',
      observed,
      delivery,
      reason: !outcome
        ? tr('执行进程状态不可证实，未重新制作或外发。')
        : task.mediaDelivery && delivery !== 'sent'
          ? tr('进程已退出，外发结果未获完整确认。未重发。')
          : tr('执行进程已退出，已核对现存回执。'),
    },
  };
}
export async function restoreOne(manager, request, task) {
  const { outcome, fields } = recoveryFacts(manager, request, task);
  if (!manager.grant(task.roomId, 'assign') || manager.closed) return;
  const latest = manager.state.requests.find(x => x.id === request.id)?.tasks.find(t => t.id === task.id);
  if (latest?.state !== 'interrupted' || dispatchOf(latest) !== fields.attempt) return;
  if (JSON.stringify(latest.recovery) !== JSON.stringify(fields))
    manager.updateTask(request.id, task.id, { recovery: fields, reason: fields.reason });
  if (
    !outcome ||
    (task.mediaDelivery && fields.delivery !== 'sent') ||
    (fields.artifacts === 'unverifiable' && outcome.state === 'done')
  )
    return;
  if (task.mediaDelivery) {
    if (task.workId)
      updateWorkStep(
        manager.store,
        manager.hub,
        task.roomId,
        stepOf(task),
        { transport: 'sent' },
        { id: task.workId, version: task.workVersion }
      );
    manager.updateTask(request.id, task.id, { mediaFinished: true });
  }
  const msg = manager.grant(task.roomId, 'read') && resultMessage(manager, task);
  await manager.completeMember(request.id, task, { ...outcome, text: msg?.text || '' }, true);
}

export function reportRestoreError(error) {
  console.error('[clawchat] 总管恢复核对未完成，保留中断状态，不自动重试', error?.message || error);
}
export function scheduleRestore(manager, roomId) {
  return Promise.resolve()
    .then(() => manager.restoreTaskResults(roomId))
    .catch(reportRestoreError);
}
