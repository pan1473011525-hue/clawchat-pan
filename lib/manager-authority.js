// 授权来自当前老板原话。只在同一事项和通道内解析，成员回执、模型建议不能授予许可。
import { tr } from './i18n.js';
import { citedOnly, hypothetical } from './manager-language.js';

const labels = {
  prepare: '筹备',
  draft: '起草',
  make: '制作',
  generate: '生图',
  review: '审校',
  publish: '发布',
  send: '外发',
  replace_asset: '替换原片',
};
export const actionName = action => labels[action];
const verbs = {
  prepare: /筹备|准备方案|拟定方案|列出候选|列提纲|\b(?:prepar(?:e|ing|ation)|outline|brainstorm|plan)\b/iu,
  draft: /动笔|起草|撰写|(?:把|将)(?:正文|文章|文案|导语|导览词)写|写(?:一[句篇段份]|稿|初稿|草稿|正文|导览词|文案)|\b(?:draft(?:ing)?|writ(?:e|ing))\b/iu,
  generate: /生图|出图|绘制|生成(?:图像|图片|原图|海报)|\b(?:generate|render)\b/iu,
  make: /制作|拍摄|渲染|\b(?:produc(?:e|ing|tion)|render|generate|mak(?:e|ing))\b/iu,
  review: /审校|审稿|审核|审图|复核|校对|把关|\b(?:review(?:ing)?|proofread(?:ing)?|audit(?:ing)?)\b/iu,
  publish: /发布|刊发|公开发表|上线|发到(?:本|工作)?群|\b(?:publish(?:ing)?|publication|release)\b/iu,
  send: /外发|回传|发送|发回给我|发给我|发给客户|发到微信|传给我|发我|\b(?:send|sending|distribution|forward|transmit)\b/iu,
  replace_asset:
    /(?:替换|覆盖|换掉|改写|覆写)(?:掉|了|这[张份段个]|现有|已有|旧的?|原有|项目里|指定的?|\s){0,6}(?:原片|原图|原件|原文件|源文件|母版|原始(?:素材|文件|图片))|(?:原片|原图|母版)[^，。；]{0,8}(?:覆盖|替换)|\b(?:replace|overwrite)\s+(?:(?:the|my|our|existing)\s+)*(?:original|master)\b/iu,
};
const restriction =
  /(?:撤销|不同意|不批准|不得|不能|不要|不许|不准|禁止|暂缓|暂停|停止|取消|别再|先别|别|先不|暂不|不再|不外发|不发布|不可|不允许|不覆盖|不替换)|\b(?:do not|don't|never|hold off|no|must not|cannot|deny|forbid|not allowed|not authorized)\b/iu;
const ownerGate =
  /(?:前|之前).{0,12}(?:给我看|让我看|我看|先给我|经我|问我|让我确认)|(?:等我|待我|等老板|由我).{0,14}(?:看过|同意|确认|批准|点头|决定|选定)|(?:需|要|得)(?:经|等)?我(?:批准|同意|确认)|\b(?:until I|pending my|before you|before publishing|before sending|my approval|my sign.off)\b/iu;
const explicit =
  /^(?:可以|请|先|直接|立即|马上|现在|开始|允许|批准|同意|可以先|让|安排|只|仅|禁止|不|别|暂|等|发布|外发|回传|替换|制作|起草|审核|生图|发给)|(?:我(?:同意|批准|确认|允许|授权|明确放行)|可以|请|开始|让|劳驾|麻烦|交给|安排|负责|继续|按.{0,20}写)|\b(?:please|allow|authorize|approve|may|can|go ahead|have|let)\b|^(?:draft|write|send|review|publish|produce|replace|generate|prepare|make|overwrite|forward|render)\b/iu;
const reporting =
  /(?:上次|先前|以前|之前已经|据说|据称|老板说|成员说|对方说|不代表|不是让|没(?:有)?(?:说|允许|批准|让))|\b(?:said|suggested|previously|last time|not authoriz(?:e|ing)|if|suppose|whether)\b/iu;
function clauses(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```|`[^`]*`|‘[^’]*’|'[^'\n]*'|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu, ' ')
    .split(/[。；;！？?!\n]+(?=\s|$)|(?<=[。；;！？?!])|[，,]|\bbut\b|但(?:是)?/iu)
    .map(s => s.trim())
    .filter(Boolean);
}
export function ownerActions(text, mode = null) {
  const original = String(text || '').trim();
  if (
    !original ||
    citedOnly(original) ||
    hypothetical(original) ||
    /[?？]$/.test(original) ||
    /^(?:如果|假如|据说|要是|听说|suppose\b|if\b)/iu.test(original)
  )
    return [];
  const found = new Map(),
    put = (action, effect, quote, condition) =>
      found.set(action, { action, effect, quote: quote.slice(0, 480), ...(condition && { condition }) });
  const parts = clauses(original);
  for (const [index, c] of parts.entries()) {
    const beforeClause = parts[index - 1] || '';
    const reviewGate =
      /(?:审校|审核|审图|复核|审查|评审)(?:已)?(?:通过|合格|完成|结束|完)(?:之后|以后|后)?$/u.exec(
        beforeClause
      );
    const failedReview =
      /(?:证据不足|(?:没|未|不)(?:能)?通过|未获通过|不合格|insufficient evidence|review fails?)/iu;
    if (
      (reporting.test(c) &&
        !(mode === 'start' && /(?:选定|挑中|选好|圈定).{0,18}(?:各|分别)(?:写|起草|撰写)/u.test(c))) ||
      citedOnly(c) ||
      hypothetical(c)
    )
      continue;
    const gate = ownerGate.test(c),
      negative = restriction.test(c);
    for (const [action, re] of Object.entries(verbs)) {
      const hit = re.exec(c);
      if (!hit) continue;
      // 发布前给我看，只等待老板批准发布。审完再发属于既有的有条件回传，不替代审校人的结论。
      const before = c.slice(0, hit.index),
        after = c.slice(hit.index + hit[0].length);
      if (action === 'review' && /^(?:通过|合格|完|结束|后|完成)/u.test(after)) continue;
      if (/^(?:过的|好的|完成的|过了)/u.test(after)) continue;
      // 通过后回传 / 证据不足时暂停是同一条件的两面。单独的一句无条件禁发仍立即覆盖。
      if (
        action === 'send' &&
        negative &&
        failedReview.test(c) &&
        found.get(action)?.effect === 'conditional'
      )
        continue;
      if (action === 'send' && reviewGate && !negative && !gate && /^(?:才|再|把|将|请)/u.test(c)) {
        put(
          action,
          'conditional',
          beforeClause + '，' + c,
          /通过|合格/u.test(reviewGate[0]) ? 'review_pass' : 'review_finished'
        );
        continue;
      }
      if (gate) put(action, 'ask', c);
      else if (negative) put(action, 'deny', c);
      else if (
        action === 'send' &&
        /审.{0,12}(?:通过|合格|结束|完)|after.{0,24}(?:approval|review)/iu.test(c)
      )
        put(action, 'conditional', c, /通过|合格|approval/iu.test(c) ? 'review_pass' : 'review_finished');
      else if (
        explicit.test(c) ||
        /^(?:做好|做完|完成|完毕|通过|之后|通过后)/u.test(c) ||
        /^[\s，,]*$/u.test(before)
      )
        put(action, 'allow', c);
    }
  }
  if (mode === 'prepare' || mode === 'record') {
    if (!found.has('prepare')) put('prepare', mode === 'prepare' ? 'allow' : 'deny', original);
    for (const a of ['draft', 'make'])
      if (!found.has(a) || found.get(a).effect === 'allow') {
        const waiting = ownerGate.test(original);
        const writing = /写|稿|撰|导语|文案|\b(?:draft|write|writing)\b/iu.test(original);
        put(a, waiting && (a === 'draft' ? writing : !writing) ? 'ask' : 'deny', original);
      }
  }
  if (
    mode === 'start' &&
    !found.has('draft') &&
    /(?:写稿|起草|撰写|各写|分别写|(?:把|将)(?:正文|文章|文案|导语|导览词)写|(?:开始|现在|动手|继续|逐项|开工)写)/u.test(original)
  )
    put('draft', 'allow', original);
  if (found.get('publish')?.effect === 'ask' && !found.has('send'))
    put('send', 'ask', found.get('publish').quote);
  if (
    /(?:只(?:允许|能|可|准)?|仅(?:允许|能|可|准)?)(?:先)?(?:写初稿|起草|写草稿)|\bonly (?:draft|write)\b/iu.test(
      original
    )
  ) {
    for (const a of ['make', 'generate', 'replace_asset', 'publish', 'send'])
      if (!found.has(a)) put(a, 'deny', original);
  }
  return [...found.values()];
}
// 单独拍板只更新许可。需要派单、发送或检索的复合指令仍走原路。
export function permissionAnswer(text, work) {
  const s = String(text || '').trim();
  if (
    !work ||
    /[？?]|(?:请|麻烦|让|帮我|并且|顺便)|(?:发给我|制作一|起草一)|\b(?:please|then|and send)\b/iu.test(s) ||
    !/^(?:我(?:现在|已经|正式)?|现在)?(?:同意|批准|允许|授权|禁止|不批准|不同意|不允许)|^(?:I (?:now )?)?(?:approve|authorize|deny|forbid)\b/iu.test(
      s
    )
  )
    return null;
  const actions = ownerActions(s);
  if (actions.length) return { actions };
  const pending = work.authority?.decisions.filter(d => d.status === 'open') || [];
  if (
    !/^(?:我)?(?:同意|批准|允许|不同意|不批准|不允许|approve|deny)[。.!！\s]*$/iu.test(s) ||
    !pending.length
  )
    return null;
  if (pending.length !== 1) return { ambiguous: true };
  return {
    actions: [{ action: pending[0].action, effect: /不|deny/iu.test(s) ? 'deny' : 'allow', quote: s }],
  };
}
export function currentDecision(work, action) {
  return work?.authority?.entries?.findLast(e => e.action === action && !e.historical);
}
export function recordActions(work, choices, source, historical = false) {
  if (!source?.id || !choices.length) return work.authority;
  const entries = [...(work.authority?.entries || [])],
    decisions = (work.authority?.decisions || []).map(d => ({ ...d }));
  for (const choice of choices) {
    const { action, effect, quote, condition } = choice;
    if (
      !Object.hasOwn(labels, action) ||
      entries.some(e => e.action === action && e.source.id === source.id && e.source.kind === source.kind)
    )
      continue;
    const previous = entries.findLast(e => e.action === action && !e.historical);
    const comparable =
      previous?.source.kind === source.kind &&
      Number.isInteger(previous.source.seq) &&
      Number.isInteger(source.seq);
    const late = !!previous && (comparable ? previous.source.seq > source.seq : historical);
    const entry = {
      workId: work.id,
      action,
      effect,
      source: { ...source },
      version: work.version,
      quote,
      ...(condition && { condition }),
      ...(late && { historical: true }),
    };
    entries.push(entry);
    if (late) continue;
    const pending = decisions.findLast(d => d.action === action && d.status === 'open');
    if (effect === 'ask') {
      if (!pending)
        decisions.push({
          id: source.kind + '/' + source.id + '/' + action,
          type: 'needs_you',
          action,
          status: 'open',
          opened: { source: { ...source }, version: work.version, at: Date.now() },
          question: tr('是否批准本事项的「{action}」？', { action: displayAction(action) }),
          options: ['allow', 'deny'],
          recommended: 'deny',
        });
    } else if (pending) {
      pending.status = 'resolved';
      pending.resolution = { effect, source: { ...source }, version: work.version };
    }
  }
  return { entries, decisions };
}
// 台账、兼容的外发/发布开关和授权修订一起落盘。返回的新事项沿用内容版本。
export function withAuthority(work, choices, source, historical = false) {
  const authority = recordActions(work, choices, source, historical);
  if (!authority || authority.entries.length === (work.authority?.entries.length || 0)) return work;
  const next = { ...work, authority, authorityRevision: (work.authorityRevision || 0) + 1 };
  const send = currentDecision(next, 'send'), publish = currentDecision(next, 'publish');
  if (send) next.allowReturn = !['ask', 'deny'].includes(send.effect);
  if (publish && ['ask', 'deny'].includes(publish.effect)) next.publicationHeld = true;
  else if (publish?.effect === 'allow') delete next.publicationHeld;
  delete next.closeGuard;
  return next;
}
export function actionSource(sourceId, seq, ownerSeq) {
  return {
    kind: Number.isInteger(seq) ? 'group' : 'manager',
    id: sourceId,
    seq: Number.isInteger(seq) ? seq : (ownerSeq ?? null),
  };
}
export function displayAction(a) {
  return {
    prepare: tr('筹备'),
    draft: tr('起草'),
    make: tr('制作'),
    generate: tr('生图'),
    review: tr('审校'),
    publish: tr('发布成品'),
    send: tr('外发'),
    replace_asset: tr('替换原片'),
  }[a];
}
// 由 Hub 在核对原话和收件人后标记本次只读取件。与总管内部的 retrieval 分开。
const groupReturn = task => task?.origin === 'group' && task.returnOnly === true;
export function taskActions(task, work) {
  if (!task || task.kind === 'question' || task.retrieval) return [];
  const text = [task.baseText || task.title || task.text, task.criteria].filter(Boolean).join('\n');
  const role = task.role,
    restricted = ownerActions(text);
  const draftEdit =
    work?.outputKind === 'text' &&
    !verbs.make.test(text) &&
    !verbs.generate.test(text) &&
    !task.mediaDelivery;
  const actions = new Set([
    role === 'review'
      ? 'review'
      : role === 'plan'
        ? 'prepare'
        : task.receiptOutput === 'text' || task.draftRequired || verbs.draft.test(text) || draftEdit
          ? 'draft'
          : 'make',
  ]);
  for (const a of restricted)
    if (
      ['replace_asset', 'publish', 'send', 'generate'].includes(a.action) &&
      ['allow', 'conditional'].includes(a.effect)
    )
      actions.add(a.action);
  // 分工标签不足以授权在“筹备”或“审校”中夹带直接制作、写成稿的命令。
  if (role === 'plan' || role === 'review') {
    for (const c of clauses(text)) {
      if (restriction.test(c) || reporting.test(c) || ownerGate.test(c)) continue;
      if (
        /(?:^(?:请|现在|立即|开始|直接|务必)?|(?:并请|并且|同时|然后|接着)(?:请|立即|开始|直接)?)(?:制作(?!方案|计划|清单|提纲)|拍摄|渲染)|(?:^|\b(?:please|also|then)\s+)(?:produce|render|film)\b/iu.test(
          c
        )
      )
        actions.add('make');
      if (
        /(?:^(?:请|现在|立即|开始|直接)?|(?:并请|并且|同时|然后|接着)(?:请|立即|开始|直接)?)(?:起草|撰写|写出)(?!提纲|大纲|方案|计划)|(?:^|\b(?:please|also|then)\s+)(?:draft|write)\s+(?!an? (?:outline|plan)\b)/iu.test(
          c
        )
      )
        actions.add('draft');
    }
  }
  if (task.mediaDelivery) actions.add('send');
  if (groupReturn(task)) {
    // “不要重新制作”仍是制作禁令。取现成原件到群里需同时遵守外发和发布限制。
    actions.delete('make');
    actions.add('send');
    actions.add('publish');
  }
  return [...actions];
}
export function deniedAction(work, task, changes = []) {
  for (const action of taskActions(task, work)) {
    const d = changes.findLast(e => e.action === action) || currentDecision(work, action);
    if (groupReturn(task) && d?.effect === 'conditional') return action;
    if (d?.effect === 'ask' || d?.effect === 'deny' || (action === 'replace_asset' && !d)) return action;
  }
  return null;
}
// 外发有独立传输守卫。制作回执只核对执行该步所需的决定，期间撤销过也不能用旧尝试验收。
// 只使用同版且确实审了这份交付的步骤。遇到无法关联的另一份审核，不能用它放行。
export function reviewedForDelivery(work, steps, source, stepId, decision, reviewers = []) {
  const current = (steps || []).filter(
    s => s.workId === work.id && s.workVersion === work.version && !s.superseded
  );
  const makers = current.filter(s => s.role === 'make');
  const matched = stepId
    ? makers.filter(s => s.id === stepId)
    : makers.filter(
        s =>
          s.manifest?.sources?.some(f => f.file === source.file) ||
          s.artifactProof?.files?.some(f => f.file === source.file)
      );
  if (matched.length !== 1) return false;
  const maker = matched[0];
  const reviews = current.filter(
    s =>
      s.role === 'review' &&
      (s.dependsOn?.includes(maker.id) || (!s.dependsOn?.length && makers.length === 1))
  );
  const distinct = new Set(reviews.map(s => s.agent).filter(Boolean));
  const q = decision.quote || '';
  const count = /(?:([一二两三四五六七八九十\d]+)\s*(?:位|名|人)|\b(both|two|three|four)\b)/iu.exec(q);
  const n = count
    ? Number(count[1]) ||
      {
        一: 1,
        二: 2,
        两: 2,
        三: 3,
        四: 4,
        五: 5,
        六: 6,
        七: 7,
        八: 8,
        九: 9,
        十: 10,
        both: 2,
        two: 2,
        three: 3,
        four: 4,
      }[count[1] || count[2]?.toLowerCase()] ||
      Infinity
    : 1;
  return (
    reviews.length > 0 &&
    distinct.size >= n &&
    reviewers.every(id => distinct.has(id)) &&
    reviews.every(
      s =>
        ['delivered', 'verified'].includes(s.status) &&
        (decision.condition === 'review_finished'
          ? ['pass', 'changes', 'recorded'].includes(s.verdict)
          : s.verdict === 'pass')
    )
  );
}
export function attemptPermission(work, task) {
  // 允许回传或发布不等于委托成员自行外发。仅把制作中附带的许可留给传输层，
  // 独立发送、明确要求成员直接发布及替换原件仍属于本次执行动作。
  const text = task?.baseText || task?.title || task?.text || '';
  const producing = [verbs.make, verbs.draft, verbs.generate].some(re => re.test(text));
  const actions = taskActions(task, work).filter(action => {
    if (groupReturn(task) && (action === 'send' || action === 'publish')) return true;
    if (action === 'send') {
      // 制作后交还给老板的文件由 ClawChat 管控。脚本、第三方接收人和直接外发仍需中断进程。
      const direct = clauses(text).some(c => !restriction.test(c) &&
        /(?:用|通过|调用|执行|运行|借助).{0,10}(?:脚本|命令行|工具|接口|网站|邮箱|平台|客户端|程序|命令|\b(?:cli|api|curl|webhook)\b)|上传|推送|外发|(?:发给|发送给|传给)(?:客户|第三方)|(?:回传|发回)(?:给|到|至|向)(?!我|老板)|\b(?:curl|webhook)\b/iu.test(c));
      if (!direct && (task.mediaDelivery || producing && /回传|发回给我/u.test(text) &&
          !verbs.send.test(text.replace(/(?:回传|发回)(?:给我|给老板)?/gu,'')))) return false;
      if (direct) return true;
    }
    if (!producing || !['send', 'publish'].includes(action)) return true;
    return clauses(text).some(c => verbs[action].test(c) &&
      !/(?:可以|允许|批准|授权|同意|\b(?:may|allow|authorize|approve)\b)/iu.test(c));
  });
  return { actions, offset: work?.authority?.entries.length || 0 };
}
export function revokedDuring(work, task) {
  if (!work) return null;
  const { actions, offset } = task.attemptPermission || attemptPermission(work, task);
  return actions.find(a => {
    const d = currentDecision(work, a);
    return (
      ['deny', 'ask'].includes(d?.effect) ||
      (a === 'replace_asset' && !d) ||
      work.authority?.entries
        .slice(offset)
        .some(e => !e.historical && e.action === a && ['deny', 'ask'].includes(e.effect))
    );
  });
}
export function authorityPrompt(w) {
  if (!w?.authority) return '';
  const rows = Object.keys(labels)
    .map(k => currentDecision(w, k))
    .filter(Boolean)
    .map(
      e =>
        labels[e.action] +
        '：' +
        { allow: '允许', deny: '禁止', ask: '须老板确认', conditional: '仅在原定条件满足后允许' }[e.effect] +
        '（v' +
        e.version +
        '）'
    );
  const resolved = w.authority.decisions.filter(
    d => d.status === 'resolved' && currentDecision(w, d.action)?.source.id === d.resolution.source.id
  );
  return [
    '本事项各动作的老板决定，未提到的动作不因进度或成员回执获得授权：',
    ...rows,
    ...resolved.map(
      d =>
        '已答复的决定：' +
        labels[d.action] +
        '，' +
        (d.resolution.effect === 'allow' ? '批准' : '按上述限制执行')
    ),
  ].join('\n');
}
