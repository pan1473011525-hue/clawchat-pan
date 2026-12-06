// 验收写作派单的正文。只有明确点名采用已有提案的任务才可能获得一次补稿权限。
import { readAttachment, readAttachmentExcerpt } from './attachments.js';
import { publicPart } from './private-reply.js';

// 初次派单的正文可能附带整个事项的历史。改版后以完整的新任务为准。
export function currentDuty(task) {
  const full = task.text || task.baseText || '';
  return !task.attemptId && task.baseText && full.startsWith(task.baseText + '\n') ? task.baseText : full;
}

// 新派单由规划结果说明是否要求文字交付。旧单仍可按写作指令核对，补稿授权另行判断。
export function expectsDraft(task) {
  if (task.draftRequired) return true;
  if (
    task.role !== 'make' ||
    task.kind !== 'assignment' ||
    task.literalOnly ||
    task.retrieval ||
    task.mediaDelivery ||
    task.imageItems?.length
  )
    return false;
  if (task.receiptOutput === 'file' || task.receiptOutput === 'image') return false;
  const title = currentDuty(task);
  return (
    task.receiptOutput === 'text' ||
    /(?:写|拟).{0,20}(?:稿|正文|导语|文案|导览词|讲解词)|\b(?:write|draft|compose)\b/iu.test(title)
  );
}

const heading =
  /^(?:#{1,6}\s*|\*+|[【「]|(?:以下(?:是|为)|这是)\s*)*(?:(?:导览词|导游词|导语|讲解词|解说词|文案|稿件|开场白|开头|介绍词|介绍|正文|初稿|草稿)\s*)+(?:[】」*]+|[：:—])\s*/u;
const requestForFacts =
  /(?:请(?:你|您)?(?:先|再)?\s*(?:把|将|发(?:我|给)|提供|告知|补充|核实|确认|明确|转发|给(?:我|出))|(?:能否|可否|能不能|可以先|麻烦|请问|还需要|还缺|尚缺|有待)(?:.{0,24})(?:发|给|确认|提供|补充|信息|名单|顺序|资料|材料|说明)|^(?:待核实|待确认|待补充|需要核实|尚未核实|还要确认|请问)|(?:烦请|请教))/u;
const deferred =
  /(?:拿到|收到|等到|等(?:你|您|他|她)|待.{0,28}(?:齐|发来|提供|明确|确认)|获得|有了).{0,55}(?:再|就|后|才|会).{0,45}(?:起草|撰写|写|拟|补|给|出稿)|(?:我(?:会|将|正准备|准备|正在|再|来)|届时|稍后|随后|一会儿|马上|接下来|接到后|到时).{0,42}(?:起草|撰写|动笔|写|出稿|交稿|给出|发给|补交)|(?:还没|尚未|暂不|无法|不能|没有|暂时不).{0,15}(?:完成|提供|动笔|起草|撰写|写|出稿|正文|下笔)|(?:^|[，,])(?:等|待|收到|拿到).{0,30}(?:后|再|才)|(?:先|会|将|稍后)(?:给你|为你|按.{0,14})?(?:写|起草|拟一|草拟|整理一)|(?:等待|等候)(?:.{0,18})(?:确认|材料|资料|明细|细节)|\b(?:i(?:'ll| will| can)|once i|please (?:send|share|confirm)|could you|waiting for)\b/iu;
const meta =
  /^(?:(?:我|我们|老板|用户|项目组|目前|这次|本次|本轮|关于).{0,8}(?:已(?:经)?(?:选|定|确认|收到|安排|了解)|选(?:中|定)了?|要求我|希望我)|(?:收到|明白|了解|好的|没问题|已(?:记录|完成|起草|登记|安排|收到|提交|写好|交付)|现已(?:完成|写好)|交付文件|见(?:附件|文件)|附件(?:见|为|中|是)|[未待]完成|仅供(?:参考|确认)|请查收|草稿(?:见|在|已)|(?:当前|本次)状态)|(?:初稿|草稿|导览词|正文)(?:尚|待|将|稍后)|(?:上面|这是|以下是|相关|具体)(?:.{0,10})(?:说明|如下|文件|细节|材料)[：:]?$)/u;

// 缺材料的说明本身也可能很长，要分辨它说的是写作条件还是读者能直接阅读的内容。
const missingMaterials =
  /(?:缺少|缺乏|还缺|还差|没(?:有)?拿到|尚未提供|尚不清楚).{0,34}(?:素材|资料|材料|来源|清单|信息|名称|细节|站点|顺序|看点|路线|开放时间)|^(?:(?:目前|当前|手头|手里|这边|现在|暂时|我)(?:.{0,6}))(?:只有|只知(?:道)?|只拿到|只收到).{0,30}(?:名字|名称|标题|线索|资料|信息)|(?:起草|撰写|写(?:好|出|成)?|拟写|编写).{0,16}(?:导览词|导语|正文|稿件|初稿|文案|解说词|简介|讲解词|说明).{0,12}(?:需要|还得|缺少|有赖于)|(?:资料|材料|清单|信息)(?:齐全|到齐|补齐|齐备)后.{0,20}(?:动笔|起草|写|拟稿)/u;
const courtesy =
  /^(?:感谢|多谢|谢谢).{0,22}(?:信任|配合|提醒|确认|提供|补充|支持|耐心)|^(?:这个|这条|所选)(?:方案|路线|方向|提案|主题).{0,12}(?:很好|不错|很有意思|有趣|收到)/u;

// 英文兼容回执里对未来交稿或等待输入的叙述，不能充当已经写出的段落。
const futureDraft =
  /\b(?:will|would|shall|going to)\b.{0,35}\b(?:ready|writ\w*|deliver\w*|draft\w*|send|finish\w*|follow|provid\w*)\b|\b(?:pending|waiting|awaiting|once|as soon as|until)\b.{0,65}\b(?:details?|materials?|inputs?|information|approval|brief|arriv\w*)\b/iu;

// 先按自然句识别，不因文末另问开放时间等核实事项而丢弃已经给出的正文。
export function hasDraftBody(value, selection = '') {
  const text = publicPart(value, { strict: true }).slice(0, 16000),
    selected = String(selection || '').trim();
  let markedBlock = false;
  for (let raw of text.split(/\r?\n/u)) {
    if (
      /^\s*(?:[【#*\s]*)(?:(?:导览词|导游词|讲解词|解说词|导语|正文|初稿|草稿)\s*)+[】*：:\s]*$/u.test(raw)
    ) {
      markedBlock = true;
      continue;
    }
    if (/^\s*>/u.test(raw)) {
      if (!markedBlock) continue;
      raw = raw.replace(/^\s*>\s*/u, '');
    } else if (raw.trim()) markedBlock = false;
    if (/^\s*(?:\[?https?:\/\/|!\[|交付文件\s*[：:]|(?:待核实|待确认)(?:事项)?\s*[：:])/iu.test(raw))
      continue;
    let line = raw.trim().replaceAll('**', '').replace(heading, '').trim();
    line = line.replace(/[，,]\s*(?=(?:另(?:外)?|也|还)?请(?:确认|核实|补充))/gu, '。');
    for (const sentence of line.match(/[^。！？!?；;.]+[。！？!?；;.]?/gu) || []) {
      const s = sentence
        .trim()
        .replace(/^[@＠][^，,。！？!?\s@]{1,40}[，,\s]+/u, '')
        .replace(/^[「“『（(]+|[）)』”」]+$/gu, '')
        .trim();
      if (
        !s ||
        /[？?]$/u.test(s) ||
        /^(?:@|\d+[.、]\s*|方案[一二三四五六七八九\d][：:])/u.test(s) ||
        s.includes('://') ||
        requestForFacts.test(s) ||
        deferred.test(s) ||
        futureDraft.test(s) ||
        meta.test(s) ||
        missingMaterials.test(s) ||
        courtesy.test(s)
      )
        continue;
      const normalized = s.replace(/[\p{P}\p{Z}\s]/gu, '');
      if (!normalized || selected.replace(/[\p{P}\p{Z}\s]/gu, '').includes(normalized)) continue;
      if (
        (s.match(/\p{Script=Han}/gu) || []).length >= 12 ||
        (s.match(/\b[a-z][a-z'-]*\b/gi) || []).length >= 7
      )
        return true;
    }
  }
  return false;
}

export function draftReceipt(manager, task, msg, text) {
  if (!msg) return '';
  if (hasDraftBody(text, task.draftProposal?.text)) return text;
  // 只查看这条回执在该群实际上传的文稿。绝不按模型给出的项目路径或 URL 打开文件。
  for (const f of (msg.files || []).slice(0, 8)) {
    const dir = manager.store.uploadsDir(task.roomId),
      file = readAttachment(dir, f?.id);
    if (!file || !/\.(?:txt|md|markdown|docx|odt|pdf)$/iu.test(file.name)) continue;
    const body = readAttachmentExcerpt(dir, file.id, 16384)?.text;
    if (body && hasDraftBody(body, task.draftProposal?.text)) return publicPart(body, { strict: true });
  }
  return '';
}

export function mayRetryDraft(manager, request, task, { recovered = false } = {}) {
  if (
    (request.state !== 'working' && !(recovered && request.state === 'interrupted')) ||
    request.tasks.length !== 1 ||
    task.draftRequired !== true ||
    task.role !== 'make' ||
    task.kind !== 'assignment' ||
    task.retrieval ||
    task.mediaDelivery ||
    task.dependsOn?.length ||
    task.imageItems?.length ||
    task.cancelOutbound ||
    task.followStep ||
    !manager.grant(task.roomId, 'read') ||
    !manager.grant(task.roomId, 'assign')
  )
    return false;
  const room = manager.store.getRoom(task.roomId),
    st = manager.store.getState(task.roomId),
    w = st.roomWorks?.find(x => x.id === task.workId);
  const p = task.draftProposal,
    a = w?.adoptedFrom,
    step = st.taskPlan?.steps.find(s => s.id === (task.draftRetry?.stepId || task.id));
  if (
    !room ||
    room.archivedAt ||
    !room.members.includes(task.agent) ||
    !w ||
    w.version !== task.workVersion ||
    w.stage !== 'active' ||
    w.publicationHeld ||
    w.preparationAuthority ||
    !step ||
    step.superseded ||
    step.workId !== w.id ||
    step.workVersion !== w.version ||
    step.agent !== task.agent ||
    !['running', 'queued'].includes(step.status) ||
    !p?.text ||
    !Number.isInteger(p.sourceSeq) ||
    p.sourceSeq !== a?.seq ||
    p.author !== a.from ||
    p.text !== a.text
  )
    return false;
  const original = manager.store
    .getMessages(room.id)
    .find(m => m.seq === p.sourceSeq && !m.dm && !m.pm && !m.node && m.from === p.author);
  return (
    !!original &&
    publicPart(original.text, { strict: true })
      .split('\n')
      .filter(line => !/^\s*>/u.test(line))
      .join('\n')
      .includes(p.text)
  );
}

export function draftRetryPrompt(request, task) {
  return (
    '老板指定由你起草这份文字。上一条公开回执没有交付可阅读的正文。请在本群这一次回复中直接写一段初稿。\n' +
    '已核实并由老板选中的提案内容：' +
    JSON.stringify(task.draftProposal.text) +
    '\n老板的写作要求：' +
    JSON.stringify(request.text) +
    '\n' +
    '只用已知事实。站点、数字、开放时间等没有依据的细节不要写；确需确认的细节在正文后另列。只回复正文，不调用工具，不操作文件，不发布，不外发，不转派也不要联系提案人。'
  );
}
