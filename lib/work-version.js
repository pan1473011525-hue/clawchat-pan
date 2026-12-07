// 所有自动事项写入共用同一版本凭据。版本内的授权变化也会让旧的规划失效。
import { tr } from './i18n.js';

export function versionOf(work) {
  return work ? { id: work.id, version: work.version, authorityRevision: work.authorityRevision || 0 } : null;
}
export function sameVersion(actual, expected) {
  return (
    !!actual &&
    !!expected &&
    actual.id === expected.id &&
    actual.version === expected.version &&
    (expected.authorityRevision === undefined ||
      (actual.authorityRevision || 0) === expected.authorityRevision)
  );
}
export function conflict() {
  return Object.assign(new Error(tr('当前事项已变化，请再说明本轮要求。')), {
    status: 409,
    code: 'WORK_VERSION_CHANGED',
  });
}
export function assertVersion(state, expected) {
  if (!expected) return;
  if (
    !sameVersion(
      state.roomWorks?.find(w => w.id === expected.id),
      expected
    )
  )
    throw conflict();
}
// 规划有外部等待。记录当时可见事项集合，包含当时还没有事项的情况。
export function workSnapshot(manager, rooms, binding, visible) {
  return rooms
    .filter(id => manager.grant(id, 'read'))
    .map(id => [
      id,
      JSON.stringify(
        visible(manager.store.getState(id), binding, Infinity).map(w =>
          versionOf(manager.store.getState(id).roomWorks.find(s => s.id === w.id))
        )
      ),
    ]);
}
export function assertSnapshot(manager, snapshot, binding, visible, affected) {
  const ids = affected && new Set(affected);
  for (const [id, original] of snapshot) {
    if (ids && !ids.has(id)) continue;
    if (workSnapshot(manager, [id], binding, visible)[0]?.[1] !== original) throw conflict();
  }
}
export function commitWork(store, hub, roomId, expected, patch, planRevision) {
  const state = store.getState(roomId);
  assertVersion(state, expected);
  if (planRevision !== undefined && (state.taskPlan?.revision ?? null) !== planRevision) throw conflict();
  store.saveState(roomId, { ...state, ...patch });
  Object.assign(state, patch);
  if (patch.roomWorks) hub.reconcileWork?.(roomId, state);
  hub.emit('event', { type: 'task-plan', roomId, revision: state.taskPlan?.revision || null });
}
