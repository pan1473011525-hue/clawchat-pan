// 这些表达限制群聊解释可触发的动作。具体事项和交付事实另行核实。
export const pureStatus = t =>
  /^(?:(?:老.{1,3}|请|帮我|麻烦)[，,、 ]*)?(?:现在)?(?:工作)?(?:进度|状态|做到哪|做完了吗|还有多久|进展怎样|进展如何)(?:如何|怎样|了|吗|一下|呢|怎么样|到哪了)*[呀啊吗呢？?！!。 ]*$/.test(
    t.trim()
  );
export const citedOnly = t =>
  !/(?:我决定|我同意|我选|我确认|我采纳|就按|就用|按.{0,9}说的做|我也(?:想|要|觉得)|请(?:照|按|让)|我(?:希望|要求))/.test(
    t
  ) &&
  /(?:对方|同事|成员|客户|制作人|审核人|他|她|群里|策划|有人)(?:们|刚才|之前)?(?:建议|提议|说过|说(?!声))|(?:^|[，,。 ])(?:[A-Za-z0-9_]{1,20}|[\p{Script=Han}]{2,7})(?:刚才)?(?:说[：“「]|建议[：“「])/u.test(
    t
  ) &&
  !/(?:我|你|不)是说|我没(?:有)?说|我(?:刚才)?说|跟你说/.test(t);
export const hypothetical = t =>
  /^(?:如果|假如|要是|设想|假设|能否先讨论|仅讨论)/.test(t.trim()) && !/(?:就请|就让|届时请|到时请)/.test(t);
export const challenges = t =>
  !citedOnly(t) &&
  !/(?:请|直接|立即|让.{1,10}|现在).{0,12}(?:重做|重画|重写|开工)|(?:重做|重画|重写)[，。！! ]*$/.test(t) &&
  /(?:怎么(?:又|还是|会|变|成|把|是|变成)|不是(?:说|定|约|要|该|只)|(?:说好|定好|约好)的.{0,38}(?:呢|哪|[？?])|为何.{0,65}(?:变|换|少|多|还|没)|为什么.{0,65}(?:变|换|少|多|还|没)|怎么少了|怎么多了|这和.{1,30}怎么|哪里像)/.test(
    t
  );
const dimensions = new Set([
  'goal',
  'subject',
  'composition',
  'visual',
  'style',
  'format',
  'deadline',
  'length',
  'content',
  'acceptance',
  'constraint',
]);
export const validDimension = x => dimensions.has(x);
export const referenceOnly = t =>
  /^(?:就|再|还是|请)?(?:按|改|用|调整|处理|继续|修改|照)?(?:上[一个次]|之前那|刚才那|那[个件份套组]|这[个件份套组])/.test(
    t.trim()
  );
export function fieldFor(t) {
  const p = [
    ['aspect', /画幅|宽高比|比例[改为是]|[0-9]+[:：][0-9]+/],
    ['resolution', /分辨率/],
    ['fps', /帧率/],
    ['deadline', /截止|交稿时间|交付时间/],
    ['watermark', /水印/],
    ['layout', /对称|构图|居中|留白|版式|靠左|靠右|偏左|偏右/],
    ['tone', /影调|色调|冷色|暖色/],
    ['length', /时长|字数|页数/],
    ['voice', /配音/],
    ['music', /背景音乐/],
  ];
  return p.find(([, r]) => r.test(t))?.[0];
}
export function relatedWork(works, t, ref, steps = []) {
  const pointed =
    Number.isInteger(ref) &&
    (steps.findLast(s => s.sourceSeq === ref || s.resultSeq === ref)?.workId ||
      works.find(w => w.sourceSeq === ref || w.lastSeq === ref)?.id);
  if (pointed) return works.find(w => w.id === pointed);
  const named = works.filter(w =>
    [w.goal, ...(w.items || [])].some(k => k && k.length >= 2 && t.includes(k))
  );
  return named.length === 1 ? named[0] : null;
}

// 带质疑的句子后可以另有明确决定；只将这些新决定提交给任务修订。
export function decisionTail(t) {
  if (!challenges(t)) return '';
  const clauses = t
    .split(/[。！？?!；;，,\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
  return clauses
    .filter(
      s =>
        !challenges(s) &&
        !citedOnly(s) &&
        !hypothetical(s) &&
        (/(?:删掉|撤下|去掉|删除|移除|保留|留下|照旧|不要了|不做了)[吧了 ]*$/.test(s) ||
          /^(?:(?:我决定|今天|本轮|这次|暂时|请|先|只|清单里|清单|把|将)\s*)*(?:删(?:除|掉)?|去掉|移除|取消|保留|改用|改为|改成|换成|留下|不要|别|暂停|暂缓|不再|只留|只用|不用|按|改|换|沿用|不录|不拍)/.test(
            s
          ))
    )
    .join('。');
}
// 仅识别老板主动设置长期规则的消息。群里的偏好公开，私聊的偏好留在原来绑定。
export const groupMemoryIntent = t =>
  !citedOnly(t) &&
  !hypothetical(t) &&
  !/[？?]/.test(t) &&
  /^(?:请|记住|咱们|我们|这个群|本群|我希望)?(?:以后|今后|从今|从现在起|每次|默认|长期)|^(?:请)?(?:忘掉|忘记|清除|删除).{0,14}(?:偏好|设置|默认)/.test(
    t.trim()
  );
export const thisRoundPart = t =>
  t
    .split(/[，,。；;\n]/)
    .map(s => s.trim())
    .filter(s => /^(?:但是|但|不过)?(?:这次|本次|本轮|这回)/.test(s))
    .join('。');

// “没有通过就不发送”是外发的条件。只从执行意图识别中移除这一否定分句，原文照常留档。
export function beforeConditionalReturn(t) {
  return String(t || '').replace(
    /(?:^|[，,。；;])\s*(?:(?:如果|若|倘若|当|假如)\s*)?(?:未(?:能|获|经|全部)?(?:通过|确认|批准|核实|证实)|没(?:有)?通过|证据不足|资料不齐|原件不齐|没齐|审核失败|不能确认)(?:(?:或|且|并且|、)(?:未(?:获|经)?(?:通过|确认|核实)|没(?:有)?通过|证据不足|原件不齐))?(?:时|则|的情况下|之前|前)?[，,]?\s*(?:就|请|应|务必)?(?:暂停|暂缓|暂不|先不|别|不要|不许|不|禁止)(?:微信|向我|给我|对外)?(?:回传|外发|发送|发给我|发图|传给我)[。！! ]*(?=$|[，,。；;])/g,
    ''
  );
}
