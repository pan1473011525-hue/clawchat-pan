// 事件是消息的只读投影。每次读取先为可见事项、步骤、公开来源建表，再按编号关联消息。
import { createHash } from 'node:crypto';
import { tr, getLang } from './i18n.js';
import { isPublicWork } from './room-work.js';
import { publicPart } from './private-reply.js';

export const conversationOf = m => (m.dm ? 'd:' + m.dm : m.pm ? 'd:' + (m.pmIn || m.pm) : 'g');
const dispatch = new Map([
  ['plan', 'dispatch_plan'],
  ['make', 'dispatch_make'],
  ['review', 'dispatch_review'],
  ['draft-retry', 'draft_retry'],
  ['question', 'verify'],
]);
const receipts = new Map([
  ['delivered', 'delivery'],
  ['pass', 'review_pass'],
  ['changes', 'review_changes'],
  ['insufficient', 'review_insufficient'],
  ['needs_input', 'needs_input'],
  ['failed', 'failed'],
]);
const labels = {
  dispatch_plan: [() => tr('派单·筹备'), 'dispatch'],
  dispatch_make: [() => tr('派单·制作'), 'dispatch'],
  dispatch_review: [() => tr('派单·审校'), 'dispatch'],
  verify: [() => tr('核实事实'), 'info'],
  draft_retry: [() => tr('补交正文'), 'info'],
  owner_decision: [() => tr('老板拍板'), 'decision'],
  discussion: [() => tr('探讨'), 'muted'],
  delivery: [() => tr('交付结果'), 'delivery'],
  review_pass: [() => tr('审核通过'), 'success'],
  review_changes: [() => tr('驳回修改'), 'warning'],
  review_insufficient: [() => tr('审校证据不足'), 'warning'],
  needs_input: [() => tr('缺材料'), 'warning'],
  failed: [() => tr('执行失败'), 'danger'],
};
const oneLine = value =>
  publicPart(value, { strict: true }).replace(/\s+/gu, ' ').trim().slice(0, 140) || null;
const groupSeq = source => (/^group:(\d+)$/u.test(source) ? Number(source.slice(6)) : null);
const verifiedNames = files =>
  (files || [])
    .filter(f => /^[0-9a-f]{64}$/iu.test(f.sha256 || f.receiptSha256))
    .map(f =>
      String(f.name || '')
        .split(/[\\/]/u)
        .pop()
    )
    .filter(Boolean);

// Store 的消息数组只追加，清空、重新读盘都会换数组。缓存只记录公开派单来源，不缓存权限或事项。
const orderCache = new WeakMap();
function publicOrders(messages) {
  let index = orderCache.get(messages);
  if (!index) {
    index = { length: 0, attempts: new Map(), seqs: new Map() };
    orderCache.set(messages, index);
  }
  for (; index.length < messages.length; index.length++) {
    const m = messages[index.length];
    if (!m || m.lost || m.dm || m.pm || !m.managerTaskId || m.from !== 'user') continue;
    index.attempts.set(m.managerTaskId, m);
    index.seqs.set(m.seq, m);
  }
  return index;
}

function summary(message, receipt, result, kind) {
  const text = publicPart(message.text, { strict: true });
  if ([...text.slice(0, 320)].length < 160) return null;
  if (
    kind === 'review_insufficient' &&
    !result?.step.verdict &&
    ['pass', 'changes'].includes(receipt?.status)
  )
    return tr('审校依据不足，未确认本版通过。');
  const reason = oneLine(result?.reason || receipt?.reason);
  if (reason) return reason;
  if (result?.files.length) return oneLine(tr('交付文件：{files}', { files: result.files.join('、') }));
  for (const line of text.split(/\r?\n/u)) {
    const match =
      /^\s*(?:#{1,6}\s+|\*{1,2})?(?:审核结论|审校结论|结论|结论摘要|结语|verdict|conclusion)\s*[：:]\s*(.+)/iu.exec(
        line
      );
    if (match) return oneLine(match[1].replace(/\*+$/u, ''));
  }
  return null;
}

export function messageEvents(state, messages, { read = true, conv = 'g' } = {}) {
  const works = new Map(),
    steps = new Map(),
    sources = new Map(),
    results = new Map(),
    owners = new Map();
  const indexGroup = read && (!conv || conv === 'g');
  const orders = indexGroup ? publicOrders(messages) : null;
  const revision = createHash('sha256');
  const track = data => revision.update(JSON.stringify(data) + '\n');
  track([getLang(), conv, read]);
  function owner(seq, w, version) {
    if (Number.isSafeInteger(seq) && !owners.has(seq)) owners.set(seq, { work: w, version });
  }
  if (indexGroup) {
    for (const w of state.roomWorks || []) {
      if (!isPublicWork(w)) continue;
      works.set(w.id, w);
      track([w.id, w.version, w.authorityRevision || 0]);
      for (const entry of w.authority?.entries || []) {
        if (entry.source?.kind === 'group') owner(entry.source.seq, w, entry.version);
      }
      // publicGoalMessage 的真实群来源。私聊老板序号属于另一条时间线。
      for (const v of [...(w.history || []), w]) {
        owner(groupSeq(v.source ?? v.lastSource), w, v.version);
        for (const n of v.notes || []) if (groupSeq(n.source) === n.seq) owner(n.seq, w, v.version);
      }
      owner(w.sourceSeq, w, w.history?.[0]?.version ?? w.version);
      if (!w.lastSource) owner(w.lastSeq, w, w.version);
    }
    for (const d of state.coordinationDecisions || []) {
      const w = works.get(d.workId);
      if (w && d.kind === 'amend' && groupSeq(d.source) === d.seq) owner(d.seq, w, d.version);
    }
    for (const [seq, ref] of owners) track([seq, ref.work.id, ref.version]);
    for (const step of state.taskPlan?.steps || []) {
      if (step.workId && !works.has(step.workId)) continue;
      const work = works.get(step.workId);
      const ref = { work, version: step.workVersion ?? null, step };
      for (const key of [step.id, step.attempt]) if (key) steps.set(key, ref);
      if (Number.isInteger(step.sourceSeq)) sources.set(step.sourceSeq, ref);
      if (Number.isInteger(step.resultSeq)) {
        const files = verifiedNames([
          ...(step.artifactProof?.seq === step.resultSeq ? step.artifactProof.files || [] : []),
          ...(step.manifest?.sources || []),
        ]);
        results.set(step.resultSeq, { ...ref, files, reason: step.reason });
        track([step.resultSeq, step.verdict, step.execution, step.status, step.reason, files]);
      }
      track([
        step.id,
        step.attempt,
        step.role,
        step.workId,
        step.workVersion,
        step.superseded,
        step.sourceSeq,
      ]);
    }
  }
  const epoch = state.historyEpoch || '0';
  const eventRevision = epoch + '.' + revision.digest('base64url');
  function refFor(m) {
    if (!m || m.lost || m.dm || m.pm) return null;
    const marked = m.managerWork || m.sourceWork;
    if (marked && !works.has(marked.id)) return null;
    const step = steps.get(m.taskStepId) || steps.get(m.managerTaskId);
    if (marked) return { work: works.get(marked.id), version: marked.version, step: step?.step };
    return step || sources.get(m.seq) || owners.get(m.seq);
  }
  function event(m) {
    const indexed =
      indexGroup &&
      !m.dm &&
      !m.pm &&
      (!m.managerWork || works.has(m.managerWork.id)) &&
      (!m.sourceWork || works.has(m.sourceWork.id));
    const result = indexed ? results.get(m.seq) : null;
    const decision = indexed && m.from === 'user' && !m.node && owners.get(m.seq);
    const step = indexed && (steps.get(m.taskStepId) || sources.get(m.seq));
    const originSeq = m.failedOrder?.seq ?? m.imageRequestSeq;
    const ref =
      indexed &&
      (refFor(orders.attempts.get(m.managerTaskId || m.managerResultId)) ||
        result ||
        refFor(m) ||
        refFor(orders.seqs.get(originSeq) || messages[originSeq]));
    const version = ref?.version ?? null;
    const receipt =
      indexed &&
      m.from !== 'user' &&
      !m.memberReceipt?.invalid &&
      (!m.memberReceipt?.attempt || m.memberReceipt.attempt === m.managerResultId) &&
      (version == null || m.memberReceipt?.version == null || m.memberReceipt.version === version) &&
      m.memberReceipt;
    const statusOnly =
      m.statusOnly === true || m.managerKind === 'status_only' || m.pm?.kind === 'status_only';
    let kind = 'discussion';
    if (!m.pm) {
      if (m.from === 'system' && m.failedOrder) kind = 'failed';
      else if (m.from === 'user') {
        kind =
          dispatch.get(m.managerKind) ||
          ((m.taskStepId || m.managerTaskId) && (dispatch.get(ref?.step?.role) || 'dispatch_make')) ||
          (decision && 'owner_decision') ||
          (step && dispatch.get(step.step.role)) ||
          'discussion';
      } else if (result?.step.verdict && result.step.role === 'review') {
        kind = receipts.get(result.step.verdict) || 'review_insufficient';
      } else if (receipt?.status === 'needs_input' || result?.step.status === 'partial') kind = 'needs_input';
      else if (result?.step.execution === 'failed' || m.memberReceipt?.invalid) kind = 'failed';
      // 声明通过在核对证据前不能成为绿色审校结论；旧回执也不能代替本版步骤的判定。
      else if (receipt?.status === 'pass' || (receipt?.status === 'changes' && !receipt.evidence?.length))
        kind = 'review_insufficient';
      else
        kind =
          receipts.get(receipt?.status) ||
          (m.generatedImage ||
          m.files?.length ||
          (result && ['delivered', 'verified'].includes(result.step.status))
            ? 'delivery'
            : 'discussion');
    }
    const [label, tone] = labels[kind];
    return {
      kind,
      label: label(),
      tone,
      summary: summary(m, receipt, result, kind),
      workId: ref?.work?.id ?? null,
      workVersion: ref?.work ? version : null,
      superseded: !!(ref?.step?.superseded || (ref?.work && version != null && version < ref.work.version)),
      statusOnly,
      keyNode: kind !== 'discussion' && !statusOnly,
    };
  }
  function annotate(m) {
    const record = { ...m, event: event(m) };
    for (const key of ['sourceWork', 'managerWork'])
      if (m[key] && (m.dm || m.pm || !works.has(m[key].id))) delete record[key];
    return record;
  }
  return { event, annotate, eventRevision, epoch };
}
