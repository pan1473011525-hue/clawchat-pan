// 每个普通群保留一份由用户指定的说明，来源始终可以回到原消息。
import { randomUUID } from 'node:crypto';
import { tr } from './i18n.js';
import { briefOf, publicWork } from './room-work.js';

const FIELDS = ['correction', 'constraints', 'acceptance', 'progress', 'artifacts'];
export const isBriefSource = (m) => m?.from === 'user' && !m.dm && !m.pm && !m.node && !m.managerTaskId && !!m.text?.trim();

export function readTaskBrief(store, roomId) {
  const brief = store.getState(roomId).taskBrief;
  if (!brief) return briefOf(publicWork(store.getState(roomId)));
  const messages = store.getMessages(roomId);
  const source = messages[brief.sourceSeq];
  if (!isBriefSource(source)) return null;
  // 修改原文会生成新消息，也可能再次修改其中一版；只有同范围的用户修改才可替代原文。
  let latest = source;
  const revisions = new Set([source.seq]);
  for (let i = source.seq + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m.editOf && revisions.has(m.editOf.seq) && isBriefSource(m)) {
      revisions.add(m.seq);
      latest = m;
    }
  }
  const automaticUpdate=briefOf(publicWork(store.getState(roomId)));
  return { ...brief, sourceText: latest.text, latestSeq: latest.seq, ...(automaticUpdate && {automaticUpdate}) };
}

export function updateTaskBrief(store, room, input) {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (room.archivedAt || room.archivedJoint) fail(409, tr('只能修改当前普通聊天的任务说明'));
  if (!input || typeof input !== 'object') fail(400, tr('任务说明格式不正确'));
  const state = store.getState(room.id);
  const previous = state.taskBrief;
  if ((previous?.revision ?? null) !== input.revision) fail(409, tr('任务说明已更新，请重新打开后编辑'));
  if (input.clear === true) {
    delete state.taskBrief;
  } else {
    if (!Number.isInteger(input.sourceSeq) || !isBriefSource(store.getMessages(room.id)[input.sourceSeq])) fail(400, tr('请选择自己在当前聊天里公开发送的文字消息'));
    const fields = {};
    for (const key of FIELDS) {
      const value = input[key] ?? '';
      if (typeof value !== 'string' || value.length > 1200) fail(400, tr('任务说明每项最多 1200 字'));
      fields[key] = value.trim();
    }
    if (input.nextAgent && !room.members.includes(input.nextAgent)) fail(400, tr('群里没有这位'));
    state.taskBrief = { ...fields, sourceSeq: input.sourceSeq, nextAgent: input.nextAgent || '', revision: randomUUID() };
  }
  try { store.saveState(room.id); }
  catch (err) {
    if (previous) state.taskBrief = previous;
    else delete state.taskBrief;
    throw err;
  }
  return readTaskBrief(store, room.id);
}

export function taskBriefPrompt(brief, nameOf) {
  if (!brief) return '';
  const fields = [[brief.automatic ? '原始目标（历史）' : '用户原话', brief.sourceText], [brief.automatic ? '本版生效清单与要求' : '最新补充', brief.correction], ['约束', brief.constraints],
    ['验收条件', brief.acceptance], ['已完成与待办', brief.progress], ['产物或文件位置', brief.artifacts],
    ['下一位', brief.nextAgent && nameOf(brief.nextAgent)]];
  return (brief.automatic ? '【已确认的任务背景 · 按本轮原话及最新授权执行】\n' : '【当前任务说明 · 用户指定，来自群消息 #' + brief.latestSeq + '】\n') +
    (brief.automatic && brief.stage==='hold'?'制作仍待审批，可以讨论、复述或记录修订。\n':'') +
    fields.filter(([, value]) => value).map(([label, value]) => label + '：' + value).join('\n') +
    '\n如与用户后来发出的要求冲突，按较新的要求。下一位仅供交接参考。\n\n' +
    (brief.automaticUpdate ? taskBriefPrompt(brief.automaticUpdate,nameOf) : '');
}
