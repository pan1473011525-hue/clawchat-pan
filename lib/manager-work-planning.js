import { proposalChoice, selectedProposalOrder } from './manager-context.js';
import { tr } from './i18n.js';
import { ownerActions, deniedAction, displayAction } from './manager-authority.js';
import { readTaskBrief, taskBriefPrompt } from './task-brief.js';
import { publicPart } from './private-reply.js';
import { existingDeliveryRequest } from './chat-delivery.js';
import { assignmentIntent } from './assignment.js';
import { AGENTS } from './agents.js';
import {
  workIn,
  ownerUpdate,
  validatePatch,
  makeWork,
  workInstructions,
  selectionOnly,
  wantedCount,
  canStartWork,
  approvalHeld,
  freshWork,
  onlyDiscussion,
  statusQuestion,
  wantsPrivate,
  publicRoom,
  executionRole,
  preparationDecision,
  preparationTaskAllowed,
  publicationDecision,
  publishesNow,
} from './room-work.js';

const error = text => Object.assign(new Error(text), { status: 400 });
const badDependency = () => error(tr('步骤依赖不明确，本次尚未派出。'));
// “生图后发到群里”可以是新制作的交接。只有本轮原话确实在取旧件时才走只读回传。
export function existingWorkRequest(text) {
  if (!existingDeliveryRequest(text)) return false;
  for (const clause of String(text).split(/[，,。；;！？!?\n]/u)) {
    for (const verb of clause.matchAll(/生图|出图|作图|画图|制图|绘图|审核|复核|审图|审稿|把关|校对/gu)) {
      const before = clause.slice(0, verb.index),
        after = clause.slice(verb.index + verb[0].length);
      if (
        /^(?:之?后|以后|之前|前|时|的|过|了|完(?:成|毕)?的|好的|成功后|通过的|意见|结论|记录|结果)/u.test(
          after
        ) ||
        /(?:不要|不用|不必|无需|不能|禁止|别|没让|不再|之前|先前|上次|上回|刚刚|已经|曾经)(?:再|重新|继续|开始|直接|去|来|实际|进行|的|\s)*$/u.test(
          before
        )
      )
        continue;
      if (
        !before.trim() ||
        /(?:开始|继续|重新|着手|开工|负责)[^，,。；;\n]{0,80}$/u.test(before) ||
        /(?:让|叫|请|安排|交给|麻烦|帮我)(?:\s*[@＠]?[\p{L}\p{N}_ -]{0,24})?\s*$/u.test(before)
      )
        return false;
    }
  }
  return true;
}
// 两位成员各有单独的指令时，前一位取旧件的授权不能变成后一位的工作模式。
export function memberWorkSource(text, agent, multiple) {
  const parts = [];
  let prefix = '';
  if (multiple)
    for (const clause of text.split(/[，,。；;\n]/u)) {
      const who = assignmentIntent(clause, AGENTS).named;
      if (who.length) parts.push({ who, text: clause });
      else if (parts.length) parts.at(-1).text += '，' + clause;
      else prefix += '，' + clause;
    }
  const separate =
    parts.length > 1 && parts.some(p => p.who.includes(agent)) && parts.some(p => !p.who.includes(agent));
  return {
    source: separate
      ? prefix +
        '，' +
        parts
          .filter(p => p.who.includes(agent))
          .map(p => p.text)
          .join('，')
      : text,
    separate,
  };
}

export function prepareWork(
  manager,
  request,
  actions,
  tasks,
  focus,
  certified = new Set(),
  verifiedProposal = null,
  roomWords = new Map()
) {
  for (const task of tasks)
    for (const key of ['after', 'stepName'])
      if (Object.hasOwn(task, key)) {
        const value = task[key];
        if (
          task.retrieval ||
          task.kind === 'question' ||
          typeof value !== 'string' ||
          !value.trim() ||
          value.length > 100 ||
          /[\x00-\x1f]/u.test(value)
        )
          throw badDependency();
        task[key] = value.trim();
      }
  if (verifiedProposal) {
    const current = selectedProposalOrder(
      manager,
      manager.store.getRoom(focus?.id),
      request.binding,
      request.text
    );
    const previous = verifiedProposal;
    if (
      !current ||
      current.workId !== previous.workId ||
      current.version !== previous.version ||
      current.worker !== previous.worker ||
      current.chosen.seq !== previous.chosen.seq ||
      current.chosen.from !== previous.chosen.from ||
      current.chosen.text !== previous.chosen.text
    ) {
      return { clarify: tr('事项或提案来源已变化，请重新确认提案人和选中的那一项。') };
    }
  }
  const declarations = actions.filter(a => a.type === 'brief');
  if (declarations.length > 1) throw error(tr('同一条补充涉及多个事项，请指出要更新哪一个。'));
  const t = publicPart(request.text, { strict: true }),
    proposedRooms = [...new Set(tasks.map(s => s.roomId))],
    denied = new Set();
  const restrictions = [];
  const multipleRooms = proposedRooms.length > 1;
  const scopeWords = new Map(roomWords);
  if (multipleRooms) {
    // “甲组和乙组都先只记录”共用后一段限制。各群已经写明的分句仍分别处理。
    let following = '';
    for (const [id, words] of [...roomWords].reverse()) {
      if (
        /^[\s、，,和与及跟]*$/u.test(words) &&
        /^[\s、，,]*(?:两(?:个)?群|双方|都|均|一律|各自)/u.test(following)
      )
        scopeWords.set(id, following);
      else following = words;
    }
  }
  const firstNamed = multipleRooms
    ? Math.min(...proposedRooms.map(id => t.indexOf(manager.store.getRoom(id)?.name)).filter(i => i >= 0))
    : 0;
  const sharedText = Number.isFinite(firstNamed) ? t.slice(0, firstNamed) : '';

  for (const roomId of proposedRooms) {
    const r = manager.store.getRoom(roomId);
    if (!publicRoom(r) || !manager.grant(roomId, 'assign')) continue;
    const declared = declarations.find(d => d.roomId === roomId)?.workId;
    // 只有点名该群的分句能更新该群事项。公共前缀（如先不要发布）同样约束后续分工。
    const localText = multipleRooms ? scopeWords.get(roomId) : t;
    const words = localText === undefined ? t : [sharedText, localText].filter(Boolean).join('。');
    const prior =
      !freshWork(words) && manager.grant(roomId, 'read')
        ? workIn(manager.store.getState(roomId), request.binding, declared === 'new' ? undefined : declared)
        : null;
    const decision = preparationDecision(words, prior?.preparationAuthority),
      mode = decision === 'start' ? null : decision || prior?.preparationAuthority;
    const pub = publicationDecision(words),
      blockPublishing = pub === 'hold' || (pub !== 'release' && prior?.publicationHeld);
    const choices=ownerActions(words,decision);
    if (!mode && !blockPublishing && !prior?.authority && !choices.length && !tasks.some(s=>deniedAction(null,s))) continue;
    const reasons = new Set();
    for (const task of tasks.filter(s => s.roomId === roomId)) {
      const preparationBlocked = !preparationTaskAllowed(mode, task);
      const publicationBlocked = blockPublishing && (task.mediaDelivery || publishesNow(task.text));
      if (preparationBlocked) reasons.add(mode);
      if (publicationBlocked) reasons.add('publish');
      const effectiveTask=mode && !preparationBlocked && task.kind!=='question' && task.role!=='review'?{...task,role:'plan'}:task;
      const blocked=deniedAction(prior,effectiveTask,choices);
      if (blocked && !preparationBlocked && !publicationBlocked) reasons.add('action/'+blocked);
      if (preparationBlocked || publicationBlocked || blocked) denied.add(task);
      else if (mode && task.kind !== 'question' && task.role !== 'review') task.role = 'plan';
    }
    if (reasons.size) restrictions.push({ r, prior, decision, words, localText, reasons });
  }
  if (denied.size) {
    // 不把另一位的合法筹备吞掉。依赖被搁置步骤的动作也不能提前执行。
    let more = true;
    while (more) {
      more = false;
      for (const s of tasks)
        if (
          !denied.has(s) &&
          s.after &&
          [...denied].some(
            d =>
              s.roomId === d.roomId &&
              [d.id, d.stepName, d.agent, d.agentName, ...(AGENTS[d.agent]?.aliases || [])].includes(s.after)
          )
        ) {
          denied.add(s);
          more = true;
        }
    }
    if (denied.size === tasks.length || proposedRooms.length !== 1) {
      restrictions.sort((a, b) => (a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0));
      const reasonText = {
        record: tr('已记住选项，尚未开始制作。'),
        prepare: tr('已保留当前方案，等你明确开始后再制作。'),
        publish: multipleRooms
          ? tr('本群的发布或回传尚未获准。')
          : tr('制作后回传尚未安排，未发送已有文件。'),
      };
      const clarify = restrictions
        .map(({ r, reasons }) => {
          const messages = ['record', 'prepare', 'publish']
            .filter(reason => reasons.has(reason))
            .map(reason => reasonText[reason]);
          for (const reason of reasons) if(reason.startsWith('action/')) messages.push(tr('本事项的「{action}」尚未获准。',{action:displayAction(reason.slice(7))}));
          return multipleRooms
            ? tr('「{room}」{reason}', { room: r.name, reason: messages.join(' ') })
            : messages[0];
        })
        .join('\n');
      return {
        clarify,
        selection: true,
        apply: () => {
          const reasonsForApproval=id=>restrictions.find(x=>x.r.id===id)?.reasons.has('action/replace_asset');
          for (const { r, prior, decision, words, localText } of restrictions) {
            if (!localText || !manager.grant(r.id, 'read') || !manager.grant(r.id, 'assign')) continue;
            const update = ownerUpdate(words, prior);
            if (
              update ||
              decision === 'record' ||
              decision === 'prepare' ||
              publicationDecision(words) === 'hold' || ownerActions(words).length || reasonsForApproval(r.id)
            )
              makeWork(manager.store, manager.hub, r, {
                binding: request.binding,
                prior,
                update: { ...(update || {quote:words}), ...(reasonsForApproval(r.id) && {requestedDecision:'replace_asset'}) },
                source: words,
                ownerText: words,
                sourceId: request.id, ownerSeq: request.ownerSeq,
              });
          }
        },
      };
    }
    for (let i = tasks.length - 1; i >= 0; i--) if (denied.has(tasks[i])) tasks.splice(i, 1);
  }
  if (tasks.length && tasks.every(s => s.kind === 'question')) return null;
  const declaration = declarations[0],
    ids = [...new Set(tasks.filter(t => !t.retrieval && t.kind !== 'question').map(t => t.roomId))];
  if (
    declaration &&
    (typeof declaration.roomId !== 'string' ||
      (focus && declaration.roomId !== focus.id) ||
      (ids.length && !ids.includes(declaration.roomId)))
  )
    throw error(tr('指定的群或成员无法接收这项任务，请核对总管 Bot 的授权。'));
  const target = declaration?.roomId || (ids.length === 1 ? ids[0] : focus?.id);
  const room = target && manager.store.getRoom(target),
    list = tasks.filter(t => !t.retrieval && t.kind !== 'question');
  if(ids.length>1 && !declaration && !tasks.some(t=>t.after) && ids.every(rid=>scopeWords.has(rid))) {
    const plans=[];
    for(const rid of ids) {
      const r=manager.store.getRoom(rid), wording=[sharedText,scopeWords.get(rid)].filter(Boolean).join('。');
      if(!wording || !publicRoom(r) || !manager.grant(rid,'assign')) continue;
      const subTasks=tasks.filter(task=>task.roomId===rid);
      const plan=prepareWork(manager,{...request,text:wording},actions.filter(a=>a.roomId===rid),subTasks,r,certified);
      if (plan?.clarify) return plan;
      if (plan) plans.push(plan);
    }
    return {apply:()=>{for(const p of plans)p.apply();}};
  }
  if (!publicRoom(room) || !manager.grant(room.id, 'assign') || ids.length > 1) {
    if (tasks.some(t => t.after)) throw badDependency();
    if (declaration) throw error(tr('指定的群或成员无法接收这项任务，请核对总管 Bot 的授权。'));
    return null;
  }
  const id = declaration?.workId;
  if (wantsPrivate(t) || onlyDiscussion(t)) {
    if (list.length) throw error(tr('本轮只讨论，未派任务。'));
    return null;
  }
  const readable = manager.grant(room.id, 'read');
  let prior = readable
    ? workIn(manager.store.getState(room.id), request.binding, id === 'new' ? undefined : id)
    : null;
  if (id && id !== 'new' && !prior) throw error(tr('当前事项已变化，请再说明本轮要求。'));
  if (
    freshWork(t) ||
    (id === 'new' &&
      !prior?.preparationAuthority &&
      !prior?.publicationHeld &&
      !/这(?:一)?轮|这[一二三四五六七八九十\d]+项|之前(?:确认|选定|确定)|上个方案|沿用(?:原|上)|上面选/.test(
        t
      ))
  )
    prior = null;
  const defaultBrief = readable && id !== 'new' && !freshWork(t) && readTaskBrief(manager.store, room.id);
  // 多群混合原话不会被复制进某个群。查询、取件、附件阅读均不改变任务说明。
  if (
    actions.some(a => ['clarify', 'attachments', 'stop', 'status', 'read', 'send_media'].includes(a.type)) &&
    !list.length &&
    !declaration
  )
    return null;
  if (
    !list.length &&
    ((statusQuestion(t) && !ownerUpdate(t, prior)?.items) ||
      actions.some(a => ['status', 'stop', 'attachments', 'clarify', 'read', 'send_media'].includes(a.type)))
  )
    return null;
  const inferred = ownerUpdate(t, prior);
  if (!list.length && !declaration && !inferred) return null;
  if (
    !list.length &&
    !declaration &&
    !prior &&
    !inferred?.items &&
    !['prepare', 'record'].includes(preparationDecision(t))
  )
    return null;
  let patch;
  try {
    patch = validatePatch(declaration || null, t, prior, certified);
  } catch (e) {
    if (e.message === 'unconfirmed list change')
      return { clarify: tr('我还不能确认要撤下哪些项，现有清单保持不变。你要移除的是哪一项？') };
    throw error(tr('补充内容无法对应到老板本轮原话，尚未修改任务。'));
  }
  const update = { ...(inferred || {}), ...patch };
  if (inferred?.items) update.items = inferred.items;
  if (
    verifiedProposal &&
    (prior?.id !== verifiedProposal.workId || prior.version !== verifiedProposal.version)
  )
    throw error(tr('当前事项已变化，请再说明本轮要求。'));
  const chosen = proposalChoice(manager, room, request.binding, t, prior, verifiedProposal?.chosen.from);
  if (
    verifiedProposal &&
    (chosen?.from !== verifiedProposal.chosen.from ||
      chosen.seq !== verifiedProposal.chosen.seq ||
      chosen.text !== verifiedProposal.chosen.text)
  )
    throw error(tr('当前事项已变化，请再说明本轮要求。'));
  if (chosen?.missing)
    return { clarify: tr('我没能从这项工作的公开记录核实所选方案。请指出方案名称或回复原提案。') };
  if (chosen && !chosen.missing) {
    update.chosen = chosen;
    update.adopt = true;
  }
  // 没有实质字段的普通 reply 不记入群；规划器通过原话摘录表达自然语言的改动。
  if (!list.length && !Object.keys(update).length) return null;
  if (
    declaration &&
    !list.length &&
    !inferred &&
    !update.quote &&
    !update.goal &&
    !update.constraints &&
    !update.items &&
    !update.acceptance &&
    !update.adopt
  )
    return null;
  if (list.length && selectionOnly(t))
    return {
      clarify: tr('已记住选项，尚未开始制作。'),
      selection: true,
      apply: () =>
        makeWork(manager.store, manager.hub, room, {
          binding: request.binding,
          prior,
          update,
          source: t,
          sourceId: request.id, ownerSeq: request.ownerSeq,
        }),
    };
  const selected = update.items || prior?.items || [];
  const count = wantedCount(t);
  if (
    (list.length || inferred) &&
    prior?.items.length &&
    !update.items &&
    count &&
    count !== prior.items.length &&
    /这轮|这一轮|这[一二两三四五六七八九十\d]+(?:个|项|张)|重做/.test(t) &&
    !/其中|先做|先出|只改|仅改|只重做|只做/.test(t)
  ) {
    return {
      clarify: tr('之前选了 {before} 项，这次提到 {now} 项。是只改其中几项，还是沿用原清单？', {
        before: prior.items.length,
        now: count,
      }),
    };
  }
  for (const task of list) {
    task.role ||= executionRole(task.text);
    if (
      task.role === 'make' &&
      (!canStartWork(t, prior, task.role) ||
        !canStartWork(
          t,
          { stage: update.quote && /等.{0,12}确认|先不.{0,2}生图/.test(update.quote) ? 'hold' : 'active' },
          task.role
        ))
    )
      return {
        clarify: tr('已保留当前方案，等你明确开始后再制作。'),
        selection: approvalHeld(t),
        apply: () =>
          makeWork(manager.store, manager.hub, room, {
            binding: request.binding,
            prior,
            update,
            source: t,
            sourceId: request.id, ownerSeq: request.ownerSeq,
          }),
      };
  }
  // 此处只有同一请求、同房、即将写入同一事项版本的步骤。成员名和步骤名撞名也不能靠顺序猜。
  for (const task of list) {
    if (task.after) {
      const memberRef = task.after.normalize('NFC').toLowerCase();
      const pre = list.filter(
        s =>
          s.stepName === task.after ||
          [s.agent, s.agentName, ...(AGENTS[s.agent]?.aliases || [])].some(
            name => typeof name === 'string' && name.normalize('NFC').toLowerCase() === memberRef
          )
      );
      if (pre.length !== 1 || pre[0] === task) throw badDependency();
      task.dependsOn = [pre[0].id];
    } else if (task.role === 'review')
      task.dependsOn = list.filter(s => s !== task && s.role !== 'review').map(s => s.id);
  }
  const visited = new Set();
  function visit(task, seen = new Set()) {
    if (visited.has(task.id)) return;
    if (seen.has(task.id)) throw badDependency();
    for (const dep of task.dependsOn || [])
      visit(
        list.find(s => s.id === dep),
        new Set([...seen, task.id])
      );
    visited.add(task.id);
  }
  list.forEach(task => visit(task));
  return {
    selected,
    prior,
    apply: () => {
      const w = makeWork(manager.store, manager.hub, room, {
        binding: request.binding,
        prior,
        update,
        ownerText: t,
        source: patch.goal || inferred?.quote || list[0]?.text || t,
        tasks: list,
        sourceId: request.id, ownerSeq: request.ownerSeq,
        open: list.some(x => x.role === 'make'),
      });
      for (const task of list) {
        task.baseText = task.text;
        if (defaultBrief && !defaultBrief.automatic)
          task.text += '\n\n' + taskBriefPrompt({ ...defaultBrief, automaticUpdate: null }, id => id);
        // 正文保留规划器的角色分工，已确认的内容由程序填入，不能依赖模型再次复述。
        if (
          w.authority || w.items.length ||
          w.notes.length ||
          w.constraints ||
          w.acceptance ||
          w.stage === 'hold' ||
          w.publicationHeld ||
          prior
        )
          task.text += '\n\n' + workInstructions(w);
      }
      return w;
    },
  };
}
