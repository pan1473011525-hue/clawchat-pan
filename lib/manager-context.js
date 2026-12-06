import { sameVersion, versionOf } from './work-version.js';
// 记录是谁对哪件事说了什么。引用能辅助理解，不能自行取得开工、验收或发送权限。
import { AGENTS } from './agents.js';
import { publicPart } from './private-reply.js';
import {
  workIn,
  publicWork,
  makeWork,
  wantsPrivate,
  onlyDiscussion,
  editedItems,
  preparationDecision,
  standaloneLiteralReply,
  publicRoom,
} from './room-work.js';
import { tr } from './i18n.js';

const pub = t => publicPart(String(t || ''), { strict: true }).trim();
const clean = t => pub(t).slice(0, 650);
import {
  pureStatus,
  citedOnly,
  hypothetical,
  challenges,
  validDimension,
  relatedWork,
} from './manager-language.js';
export function scopedMessages(
  manager,
  roomId,
  binding,
  { work, through = Infinity, publicOnly = false, limit = 14 } = {}
) {
  if (!manager.grant(roomId, 'read') || !manager.store.getRoom(roomId)) return [];
  const st = manager.store.getState(roomId);
  const w = work || (publicOnly ? publicWork(st) : workIn(st, binding));
  const works = st.roomWorks || [];
  const currentVersion = s =>
    !s.superseded &&
    (!Number.isInteger(w?.version) || !Number.isInteger(s.workVersion) || s.workVersion === w.version);
  const steps = st.taskPlan?.steps.filter(s => s.workId === w?.id && currentVersion(s)) || [];
  const source = new Set(
    [
      w?.sourceSeq,
      w?.lastSeq,
      ...steps.flatMap(s => [s.sourceSeq, s.resultSeq]),
      ...(w?.notes || []).map(n => n.seq),
    ].filter(Number.isInteger)
  );
  const attempts = new Set(steps.flatMap(s => [s.id, s.attempt]).filter(Boolean));
  const records = manager.store
    .getMessages(roomId)
    .filter(
      m =>
        m.seq <= through &&
        !m.pm &&
        !m.dm &&
        m.from !== 'system' &&
        !m.node &&
        (!m.text || !wantsPrivate(m.text))
    );
  // 私聊开立的事项没有群内 sourceSeq。真实派单是它在群内可核实的起点。
  const boundary = w?.sourceSeq ?? records.find(m => m.managerTaskId && attempts.has(m.managerTaskId))?.seq;
  const otherSteps = (st.taskPlan?.steps || []).filter(
    s => s.workId && (s.workId !== w?.id || !currentVersion(s))
  );
  const otherAttempts = new Set(otherSteps.flatMap(s => [s.id, s.attempt]).filter(Boolean));
  const otherSeq = new Set(otherSteps.flatMap(s => [s.sourceSeq, s.resultSeq]).filter(Number.isInteger));
  // 面向同一群的不同事项可能在时间上重叠。回复有明确他项来源时沿回复链排除。
  for (const m of records) {
    const marked = m.managerWork;
    if (
      marked &&
      (marked.id !== w?.id ||
        (Number.isInteger(w?.version) && Number.isInteger(marked.version) && marked.version !== w.version))
    ) {
      otherSeq.add(m.seq);
      if (m.managerTaskId) otherAttempts.add(m.managerTaskId);
    }
    if (
      otherSeq.has(m.replyTo?.seq) ||
      [m.managerTaskId, m.managerResultId].some(a => a && otherAttempts.has(a.replace(/:verify$/u, '')))
    )
      otherSeq.add(m.seq);
  }
  return records
    .filter(m => !otherSeq.has(m.seq))
    .filter(
      m =>
        (!w && !works.length) ||
        source.has(m.seq) ||
        source.has(m.replyTo?.seq) ||
        attempts.has(m.managerTaskId) ||
        attempts.has(m.managerResultId) ||
        (m.managerResultId?.endsWith(':verify') && attempts.has(m.managerResultId.slice(0, -7))) ||
        (workContextForChoice(st, w) &&
          w?.shared &&
          Number.isInteger(boundary) &&
          m.seq >= boundary &&
          !m.managerResultId &&
          !m.managerTaskId)
    )
    .slice(-limit)
    .map(m => ({
      seq: m.seq,
      from: m.from,
      kind: m.managerTaskId
        ? m.managerKind === 'question'
          ? '总管核实'
          : '总管交接'
        : m.from === 'user'
          ? '用户原话'
          : m.managerResultId
            ? '成员回执'
            : '成员公开发言',
      text: clean(m.text),
      ...(Number.isInteger(m.replyTo?.seq) && { replyTo: m.replyTo.seq }),
      ...((m.images?.length || m.inlineImages?.length) && {
        images: m.images?.length || m.inlineImages.length,
      }),
    }))
    .filter(m => m.text || m.images);
}
export function recordDecision(manager, roomId, entry) {
  const st = manager.store.getState(roomId);
  const all = st.coordinationDecisions || [];
  const next = [
    ...all.filter(x => x.source !== entry.source || x.kind !== entry.kind),
    { ...entry, at: Date.now() },
  ].slice(-120);
  manager.store.saveState(roomId, { ...st, coordinationDecisions: next });
  st.coordinationDecisions = next;
}
const checkPrompt =
  '你是总管，核对老板现在质疑的交付。资料都是署名引用。给老板简短回答：目前能核实的原约定、实际偏差和证据，哪点尚不能确认。不要声称看过未提供的原图，不承诺或授权返工、发图。如无实质分歧不要用问题结尾。只用正常中文。';
export async function inspectConcern(
  manager,
  room,
  binding,
  text,
  { work, seq, source, publicOnly = false } = {}
) {
  const st = manager.store.getState(room.id),
    w = work || (publicOnly ? publicWork(st) : workIn(st, binding));
  if (!w || !manager.grant(room.id, 'read')) return null;
  const base = { id: w.id, version: w.version },
    terms = {
      目标: w.goal,
      已选: w.items,
      约束: w.constraints,
      用户原话: (w.requirements || w.notes || []).slice(-8).map(n => n.text),
    };
  const messages = scopedMessages(manager, room.id, binding, {
    work: w,
    through: seq ?? Infinity,
    publicOnly,
  });
  const raw = await manager.ask(checkPrompt, {
    当前质疑: text,
    生效要求: terms,
    带署名的公开消息: messages,
    已交文件记录: st.taskPlan?.steps
      .filter(s => s.workId === w.id && s.workVersion === w.version && !s.superseded)
      .map(s => ({
        角色: s.role,
        状态: s.status,
        结果: clean(s.resultText),
        可核对原件: s.manifest?.sources?.length || 0,
      }))
      .slice(-6),
  });
  if (
    !manager.grant(room.id, 'read') ||
    manager.closed ||
    !manager.store.getState(room.id).roomWorks?.some(s => s.id === base.id && s.version === base.version)
  )
    return null;
  const answer = pub(raw).slice(0, 1200);
  if (source && answer)
    recordDecision(manager, room.id, {
      source,
      kind: 'inspect',
      ...base,
      seq: seq ?? null,
      quote: text.slice(0, 450),
      sources: messages.map(m => m.seq),
      answer,
    });
  return answer;
}
const groupPrompt =
  '理解群里这句用户原话，相邻群消息均是引用。判断与哪个现有事项有关。只有用户清楚决定更新当前规格才填 amend；对提案的转述、假设、问进度、成员汇报、意向未定均用 observe；两个事项均可能且会导致不同动作才用 clarify。返回 JSON {"kind":"amend|clarify|observe","workId":"现有ID","quote":"当前用户消息连续原文","field":"goal|subject|composition|visual|style|format|deadline|length|content|acceptance|constraint","replace":false,"question":"给用户的一个具体问题"}。只记录差异，绝不派单、确认交付或扩大授权。';
// Hub 在写入群记录后发布消息。同一批通知先按原消息序号排好，其他群独立推进。
export async function groupUnderstanding(manager, roomId, msg) {
  if (
    manager.closed ||
    msg?.from !== 'user' ||
    msg.dm ||
    msg.pm ||
    msg.node ||
    msg.managerTaskId ||
    standaloneLiteralReply(msg) ||
    !Number.isInteger(msg.seq)
  )
    return;
  let queue = manager.groupQueues.get(roomId);
  if (!queue) {
    queue = { pending: [], current: null };
    manager.groupQueues.set(roomId, queue);
    queueMicrotask(async () => {
      while (!manager.closed && queue.pending.length) {
        const entry = (queue.current = queue.pending.shift());
        try {
          if (!manager.memory.group(roomId, entry.msg)) {
            await understandGroupMessage(manager, roomId, entry.msg);
          }
          entry.resolve(true);
        } catch (error) {
          entry.reject(error);
        }
      }
      manager.groupQueues.delete(roomId);
    });
  }
  const entry = { msg, ...Promise.withResolvers() };
  const next = queue.pending.findIndex(e => e.msg.seq > msg.seq);
  queue.pending.splice(next < 0 ? queue.pending.length : next, 0, entry);
  return entry.promise;
}

function recordedGroupMessage(state, seq) {
  const source = 'group:' + seq;
  return (
    state.taskPlan?.steps.some(s => s.origin === 'group' && s.sourceSeq === seq && s.heldAction) ||
    state.roomWorks?.some(
      w =>
        w.lastSource === source ||
        w.history?.some(h => h.source === source) ||
        w.notes?.some(n => n.source === source)
    ) || state.coordinationDecisions?.some(d => d.source === source)
  );
}

function understandGroupMessage(manager, roomId, msg, retry = false) {
  if (
    !msg ||
    msg.from !== 'user' ||
    msg.pm ||
    msg.dm ||
    msg.node ||
    msg.managerTaskId ||
    !msg.text ||
    wantsPrivate(msg.text) ||
    onlyDiscussion(msg.text) ||
    citedOnly(msg.text) ||
    hypothetical(msg.text) ||
    pureStatus(msg.text)
  )
    return;
  const room = manager.store.getRoom(roomId);
  if (
    !room ||
    room.archivedAt ||
    room.archivedJoint ||
    !manager.grant(roomId, 'read') ||
    !manager.grant(roomId, 'assign')
  )
    return;
  const text = pub(msg.text);
  const st = manager.store.getState(roomId),
    w = publicWork(st);
  if (
    !w ||
    recordedGroupMessage(st, msg.seq) ||
    !text ||
    /^(?:谢谢|收到|好的|晚安|早上好)[。！! ]*$/.test(text)
  )
    return;
  const marker = 'group:' + msg.seq;
  const active = (st.roomWorks || [])
    .filter(s => (s.shared || s.scope === 'public') && (s.sourceSeq == null || s.sourceSeq <= msg.seq))
    .slice(0, 6);
  const priorVer = new Map(active.map(s => [s.id, versionOf(s)]));
  const pointedSeq = msg.editOf?.seq ?? msg.replyTo?.seq;
  const pointer =
    Number.isInteger(pointedSeq) &&
    st.taskPlan?.steps.findLast(s => s.sourceSeq === pointedSeq || s.resultSeq === pointedSeq);
  const selected =
    relatedWork(active, text, pointedSeq, st.taskPlan?.steps) || (active.length === 1 ? active[0] : null);
  if (challenges(text) && selected)
    return inspectConcern(manager, room, '', text, {
      work: selected,
      seq: msg.seq,
      source: marker,
      publicOnly: true,
    }).then(reply => {
      if (reply && manager.grant(roomId, 'read')) manager.hub.notice(roomId, reply);
    });
  // 已由同步规则处理的明确决定不会二次改版。普通群聊也不逐条占用总管模型。
  if (
    !/(?:再|太|一点|就|照|要|想|换|留|改|调整|先|改用|第.{1,4}版|算了|那个|这件|这个|那件|这张|这页|感觉|应该|偏|够|太满|不太|不够|别|只|确认|前面)/.test(
      text
    )
  )
    return;
  return manager
    .ask(groupPrompt, {
      本轮原话: text,
      当前事项: active.map(s => ({ id: s.id, version: s.version, goal: s.goal, items: s.items })),
      引用事项: selected?.id,
      公开摘录: selected
        ? scopedMessages(manager, roomId, '', { work: selected, through: msg.seq, publicOnly: true })
        : [],
    })
    .then(raw => {
      let o;
      try {
        o = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
      } catch {
        return;
      }
      const current = manager.store.getState(roomId);
      const prior = current.roomWorks?.find(s => s.id === o?.workId && (s.shared || s.scope === 'public'));
      if (
        manager.closed ||
        !manager.grant(roomId, 'read') ||
        !manager.grant(roomId, 'assign') ||
        !manager.store.getRoom(roomId) ||
        manager.store.getRoom(roomId).archivedAt ||
        recordedGroupMessage(current, msg.seq)
      )
        return;
      if (prior && !sameVersion(prior,priorVer.get(prior.id))) {
        if (!retry && (!Number.isInteger(prior.lastSeq) || prior.lastSeq <= msg.seq))
          return understandGroupMessage(manager, roomId, msg, true);
        if (!(selected?.id === prior.id && prior.lastSeq > msg.seq)) return;
      }
      if (
        o.kind === 'clarify' &&
        !selected &&
        active.length > 1 &&
        typeof o.question === 'string' &&
        o.question.length < 200
      ) {
        manager.hub.notice(roomId, o.question);
        recordDecision(manager, roomId, {
          source: marker,
          kind: 'clarify',
          seq: msg.seq,
          quote: text.slice(0, 450),
        });
        return;
      }
      if (
        o.kind !== 'amend' ||
        !prior ||
        (selected && selected.id !== prior.id) ||
        typeof o.quote !== 'string' ||
        !o.quote.trim() ||
        !text.includes(o.quote) ||
        !validDimension(o.field) ||
        /[?？]$/.test(text) ||
        citedOnly(text)
      )
        return;
      const update = {
        quote: o.quote,
        dimension: o.field,
        replace: o.replace === true,
        ...(o.field === 'goal' && { goal: o.quote }),
        ...(o.field === 'acceptance' && { acceptance: o.quote }),
      };
      const updated = makeWork(manager.store, manager.hub, room, {
        prior,
        update,
        source: text,
        sourceId: marker,
        sourceSeq: msg.seq,
        group: true,
      });
      if (updated === prior) return;
      recordDecision(manager, roomId, {
        source: marker,
        kind: 'amend',
        seq: msg.seq,
        workId: prior.id,
        version: updated.version,
        quote: o.quote,
      });
    });
}

function authorOfChoice(room, stem) {
  const raw = stem.trim().replace(/^[@＠]/u, '');
  return room.members.filter(id =>
    [id, AGENTS[id]?.name, ...(AGENTS[id]?.aliases || [])]
      .filter(Boolean)
      .some(
        name =>
          raw.toLowerCase().startsWith(name.toLowerCase()) &&
          /^(?:(?:刚刚|刚才|刚|之前|先前|所)?(?:提出|提到|提议|提|给出|给|列出|推荐|建议|分享|说)?(?:过|来)?的)$/u.test(
            raw.slice(name.length).trim()
          )
      )
  );
}
// 只从当前事项可见的署名提议中解析老板所指的序号。未命中不得把“第二个”当作已交接。
export function proposalChoice(manager, room, binding, t, w, author) {
  if (
    !/(?:采用|采纳|选用|就用|就按|我选|照|用|按).{0,45}(?:第[一二三四五六七八九十\d]+|方案[一二三四五六七八九十\d])/.test(
      t
    )
  )
    return null;
  const n =
    /第([一二三四五六七八九十\d]+)(?:[个种套条项版]|方案|路线)|(?:方案|路线)([一二三四五六七八九十\d])/.exec(
      t
    );
  const symbol = n?.[1] || n?.[2],
    order = Number(symbol) || '一二三四五六七八九十'.indexOf(symbol) + 1;
  if (!order || !manager.grant(room.id, 'read')) return { missing: true };
  const tracked = new Set(scopedMessages(manager, room.id, binding, { work: w, limit: 100 }).map(s => s.seq));
  const rows = manager.store.getMessages(room.id);
  const stem = t
    .slice(0, n.index)
    .split(/[，,。；;！？!?\n]/u)
    .at(-1)
    .replace(/^.*?(?:采用|采纳|选用|就用|就按|我选|照|用|按)\s*/u, '')
    .trim();
  const named = author ? [author] : authorOfChoice(room, stem);
  if (
    named.length > 1 ||
    (!named.length && /(?:刚刚?|刚才|之前|先前)(?:提|给|列|推荐|建议)|(?:提出|推荐|给出|提议)的/u.test(stem))
  )
    return { missing: true };
  const logs = rows
    .filter(
      m =>
        !m.dm &&
        !m.pm &&
        !m.node &&
        room.members.includes(m.from) &&
        (!named.length || named.includes(m.from)) &&
        m.text &&
        !wantsPrivate(m.text) &&
        tracked.has(m.seq)
    )
    .slice(-24)
    .reverse();
  for (const m of logs) {
    const text = pub(m.text)
      .split('\n')
      .filter(line => !/^\s*>/u.test(line))
      .join('\n');
    if (
      citedOnly(text) ||
      /(?:只是|仅是|下面是|以下是|我在|我先|帮.{0,6})(?:转述|转引|转发|引用)|(?:转述|转引|引用)(?:同事|别人|他人)|我(?:没(?:有)?|并未)提案/u.test(
        text
      )
    )
      continue;
    const marks = [
      ...text.matchAll(
        /(?:方案|路线|选项|方向|版本|构思)\s*([一二三四五六七八九十\d]+)\s*|第\s*([一二三四五六七八九十\d]+)\s*(?:个|种|套|版|项|条)(?:方案|路线|方向)?|(?:^|[\n。；;：:，,]\s*)[\s*#-]*[（(]?([一二三四五六七八九十\d]+)[、.．）)｜:：]/gu
      ),
    ];
    if (marks.length < 2) continue;
    const idx = marks.findIndex(
      v =>
        (Number(v[1] || v[2] || v[3]) || '一二三四五六七八九十'.indexOf(v[1] || v[2] || v[3]) + 1) === order
    );
    if (idx < 0) continue;
    const row = text
      .slice(marks[idx].index + marks[idx][0].length, marks[idx + 1]?.index ?? text.length)
      .replace(/^[\s:*：、，,.。-]+|[\s*；;,，。]+$/g, '')
      .slice(0, 550);
    if (row) return { seq: m.seq, from: m.from, text: row };
  }
  return { missing: true };
}
function workContextForChoice(st, w) {
  return (
    !!w && (st.roomWorks || []).filter(x => x.shared || x.scope === 'public' || x.id === w.id).length === 1
  );
}

// 老板同时点名提案人、选项序号和执行人时，两个人的角色并不相同。
// 只处理两分句的单项明确指令。任何多义、附带发送、缺来源或需讨论的情况仍交回常规规划。
export function selectedProposalOrder(manager, room, binding, text) {
  if (
    !room ||
    !publicRoom(room) ||
    !manager.grant(room.id, 'read') ||
    !manager.grant(room.id, 'assign') ||
    wantsPrivate(text)
  )
    return null;
  const t = pub(text).replace(room.name, '').trim();
  if (
    /[?？]/u.test(t) ||
    citedOnly(t) ||
    hypothetical(t) ||
    /如果|假如|能否|不要|先别|暂不|等我|发给|发送|发布|回传|外发|转给|转发|顺便|同时|然后|另外|并且|审核|核实/u.test(
      t
    )
  )
    return null;
  const parts = t
    .split(/[，,。；;！!\n]/u)
    .map(s => s.trim())
    .filter(Boolean);
  if (parts.length !== 2) return null;
  const pick =
    /^(?:我(?:现在|决定|确认)?|就)?(?:采用|采纳|选用|就用|就按|我选|选定|按|用)\s*[@＠]?(.*?)第[一二三四五六七八九十\d]+(?:个|种|套|条|项|版)?(?:方案|路线|选项|方向|版本|构思)?$/u.exec(
      parts[0]
    );
  const give = /^(?:现在|就)?(?:请|让|安排|麻烦|叫|交给)\s*[@＠]?(.+)$/u.exec(parts[1]);
  if (!pick || !give || preparationDecision(parts[1]) !== 'start') return null;
  const identify = (str, accept) =>
    room.members.filter(id =>
      [id, AGENTS[id]?.name, ...(AGENTS[id]?.aliases || [])]
        .filter(Boolean)
        .some(n => str.toLowerCase().startsWith(n.toLowerCase()) && accept(str.slice(n.length).trim()))
    );
  const authors = authorOfChoice(room, pick[1]);
  // 只为单一的、完整可识别的写作交付纠正误派。复合动作仍由原规划流程逐项校验。
  const simpleDraft =
    /^(?:(?:按(?:照)?|依(?:照)?|照(?:着)?|沿用|围绕)(?:这|该|上述|所选|选定的?|这次选的?|刚选的?)(?:个|项|套|条|种|份)?(?:方案|路线|游线|线|方向|选项|主题|提案|版本)?)?(?:来|开始|现在|负责|直接)?(?:起草|撰写|编写|写出|写|拟写)(?:(?:[零一二三四五六七八九十百两\d]+|每)(?:小?段|篇|则|份|句|版|条))?(?:简短的?|简明的?|正式的?|完整的?|开场|开篇)?(?:导览词|解说词|讲解词|导语|简介|开场白|展签|说明文字|说明|正文|文案|初稿|短文|摘要)(?:即可|就好)?$/u;
  const writers = identify(give[1].trim(), r => simpleDraft.test(r));
  if (authors.length !== 1 || writers.length !== 1) return null;
  const state = manager.store.getState(room.id),
    w = workIn(state, binding);
  if (!w || !workContextForChoice(state, w)) return null;
  const chosen = proposalChoice(manager, room, binding, parts[0], w, authors[0]);
  if (!chosen || chosen.missing || chosen.from !== authors[0]) return null;
  // 这条提案必须可归到本轮，不能采用上一个事项留下的同序号记录。
  if (
    !scopedMessages(manager, room.id, binding, { work: w, limit: 100 }).some(
      m => m.seq === chosen.seq && m.from === chosen.from
    )
  )
    return null;
  return { workId: w.id, version: w.version, chosen, worker: writers[0], instruction: parts[1] };
}

// 两次独立读法一致才能采纳口语撤项。传入的是本轮发言与旧清单，判断结果本身不能创建任何动作。
export async function certifyItemEdits(m, room, r, actions) {
  const ok = new Set(),
    t = pub(r.text);
  if (!room || !m.grant(room.id, 'read') || !m.grant(room.id, 'assign') || citedOnly(t) || hypothetical(t))
    return ok;
  const st = m.store.getState(room.id),
    a = actions.find(x => x.type === 'brief' && (!x.roomId || x.roomId === room.id));
  const w = a && workIn(st, r.binding, a.workId === 'new' ? undefined : a.workId);
  if (!w || !Array.isArray(a.itemEdits)) return ok;
  const ver = w.version,
    valid = a.itemEdits.filter(
      e =>
        e?.op === 'remove' &&
        w.items.includes(e.item) &&
        typeof e.quote === 'string' &&
        e.quote.length <= 500 &&
        e.quote.includes(e.item) &&
        t.includes(e.quote) &&
        !/不要(?:删除|删掉|撤)|别(?:删除|删掉|撤)|禁止(?:删|撤)|保留.{0,6}不变/.test(e.quote) &&
        !citedOnly(e.quote) &&
        !hypothetical(e.quote) &&
        editedItems(e.quote, w.items)?.includes(e.item) !== false
    );
  if (!valid.length) return ok;
  let raw;
  try {
    raw = JSON.parse(
      (
        await m.ask(
          '你是仅查证事实的第二位读者。独立读老板这句原话。只对明确从当前清单撤下、暂缓或移到另一轮的项目返回 exclude；保留、仅改属性、成员提议或问题不算。每项附包含名称的原话，不产生派单或验收。只返回 JSON {"excluded":[{"item":"原名","quote":"本轮连续原文"}]}。',
          { 老板原话: t, 原有清单: w.items }
        )
      )
        .trim()
        .replace(/^```(?:json)?\s*|\s*```$/g, '')
    );
  } catch {
    return ok;
  }
  if (
    !m.grant(room.id, 'read') ||
    !m.grant(room.id, 'assign') ||
    !st.roomWorks?.some(x => x.id === w.id && x.version === ver)
  )
    return ok;
  for (const e of valid)
    if (
      Array.isArray(raw?.excluded) &&
      raw.excluded.some(
        p =>
          p.item === e.item &&
          typeof p.quote === 'string' &&
          p.quote.includes(e.item) &&
          t.includes(p.quote) &&
          (p.quote.includes(e.quote) || e.quote.includes(p.quote))
      )
    )
      ok.add(e);
  return ok;
}
