import { randomUUID } from 'node:crypto';

// 图位在开始事件到达时分配，成品按自己的工具项回填。
export function imageGroupRun(messages, base, action) {
  const origin = base?.imageGroup;
  const id = origin?.id || randomUUID();
  const earlier = origin ? messages.filter((m) => m.imageGroup?.id === id) : [];
  let size = earlier.reduce((max, m) => Math.max(max, m.imageGroup.slot), 0);
  const revising = action === 'revise' && !!origin;
  let latestVersion = revising ? earlier.reduce((max, m) => (
    m.imageGroup.slot === origin.slot ? Math.max(max, m.imageGroup.version) : max
  ), origin.version) : 0;
  let anchorSeq = origin?.anchorSeq;
  let updateSeq;
  const assigned = new Map();
  const reserve = (itemId) => {
    if (!assigned.has(itemId)) {
      assigned.set(itemId, revising ? { slot: origin.slot, version: ++latestVersion }
        : { slot: ++size, version: 1 });
    }
    return assigned.get(itemId);
  };
  return {
    id,
    get size() { return size; },
    reserve,
    result(itemId, seq) {
      const position = reserve(itemId);
      anchorSeq ??= seq;
      updateSeq ??= seq;
      return { id, anchorSeq, updateSeq, ...position, ...(revising ? { parentSeq: base.seq } : {}) };
    },
  };
}

// 即使对应的成品分散在多页里，返回本页所见图组的全部版本。
export function imageGroupRecords(messages, page) {
  const ids = new Set(page.map((m) => m.imageGroup?.id || m.replyTo?.imageGroupId).filter(Boolean));
  return ids.size ? messages.filter((m) => m.imageGroup && ids.has(m.imageGroup.id)) : [];
}
