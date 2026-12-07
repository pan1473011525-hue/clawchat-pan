// 任务事实归属于群内的具体事项。自然语言的本轮授权与可沿用的历史决定分开保存。
import { createHash, randomUUID } from 'node:crypto';
import { AGENTS } from './agents.js';
import { memberDirectory } from './assignment.js';
import assignment from '../public/chat-assignment.cjs';
import {
  citedOnly,
  hypothetical,
  challenges,
  decisionTail,
  fieldFor,
  validDimension,
  relatedWork,
  referenceOnly,
  groupMemoryIntent,
  thisRoundPart,
  beforeConditionalReturn,
} from './manager-language.js';
import { tr } from './i18n.js';
import { authorityPrompt, ownerActions, permissionAnswer, currentDecision, actionSource, withAuthority } from './manager-authority.js';
import { assertVersion, sameVersion, versionOf, commitWork } from './work-version.js';
import { closeGuard, guardNote } from './manager-close-guard.js';

const slice = (v, n = 1200) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const unique = values => [...new Set(values)];
const scopeOf = binding =>
  createHash('sha256')
    .update('manager:' + (binding || 'desktop'))
    .digest('hex');
export const publicRoom = r => r && !r.archivedAt && !r.archivedJoint && r.members.length > 1;
const newTopic =
  /(?:另[一开起]个?(?:任务|项目|话题|件事)|开个新(?:任务|项目)|换个(?:任务|话题)|新任务[，,：:\s]|另起一[项件]|(?:new|separate) task\b)/i;
const waitWords =
  /(?:等|待).{0,12}(?:我|老板).{0,8}(?:确认|同意|批准)|我.{0,7}(?:可以|确认|同意).{0,7}再|先(?:只|不|别).{0,3}(?:出图|生图|生成|动手|执行|制作)|只(?:出|做|看|给).{0,3}(?:方案|构思)|先.{0,3}(?:出|看)方案/;
const pauseMake =
  /(?:先|暂时|今天|目前|本轮)(?:不要|别|不)(?:录(?:制|音)?|拍(?:摄)?)(?:[了吧。！，, ]|$)|(?:暂时|先|目前)?(?:不|别)(?:出图|生图|动手)|等(?:我|老板)(?:同意|批准|确认)|暂缓.{0,8}(?:出图|生图|制作|执行|开工)|暂停(?![微信向对]*(?:回传|外发|发送|发图))|停止(?:生图|出图|生成|制作|生产|执行|开工|这轮|本轮|所有)|(?:取消|别再|不再|先不要|先别)(?:这轮|本轮)?(?:生图|出图|生成|制作|执行)|什么都不要做/;
const cancelWording = t =>
  !/[？?]|(?:如果|假如|是否|能否|要不要|别|不要|不必|不用|不想|没(?:有)?(?:说|让|要)|不是(?:想|要)).{0,6}(?:取消|暂停|停止)(?:微信)?(?:回传|发送|外发)|(?:若|假设|要是).*(?:回传|外发)/.test(
    t
  ) &&
  /(?:取消|停止|暂停|先别|先不|不要|别再|不再|不用|禁止).{0,6}(?:外发|回传|发送|发到微信|发给我|发我|发图|传我|传给我)/.test(
    t
  );
export const cancelReturn = t => cancelWording(beforeConditionalReturn(t));
export const cancelOnly = t =>
  cancelReturn(t) &&
  t
    .split(/[，,。；;]/)
    .filter(Boolean)
    .every(
      s =>
        cancelReturn(s) ||
        /^(?:其[余他].{0,4}(?:照旧|不变)|继续(?:制作|执行|做|生成)|照常制作)[。！! ]*$/.test(s.trim())
    );
const startWords =
  /(?:开始|开工|直接|继续|重做|重新|让|安排|请|可以|同意|现在|按).{0,70}(?:生图|出图|生成|画|制作|起草|撰写|写|实施|执行|动手|开工)|^(?:开工|开始吧|可以开始了|执行吧)/;
const acceptWords =
  /(?:我(?:已)?确认.{0,6}(?:成品|交付|定稿|通过)|我验收(?:通过|了)|最终(?:确认|通过)|确认(?:通过|验收|定稿|采用|用这版)|验收通过|这[版批组].{0,6}(?:通过|定稿)|全部通过|这就定稿)/;
const changesWords =
  /改[成为用回]|换[成为]|改一下|改下|重做|替换|取消|补充|去掉|新增|增加|不要|不对|需要|没让|保留|只[取用做要留]|调整|固定|应该|必须|选用|选择|选这|沿用|希望|还是|继续|重来|改动|目标|改[为成]|加上|我们要|我想|采用|以.{1,25}为准|不再|重新/;
const executable =
  /[让请做写画]|开始|执行|制作|构思|审核|复核|把关|生成|改|设计|实现|交付|完成|开发|拍摄|整理|核查|翻译|分析|制作|修复|绘制|策划|生成|增加/;
const looksQuery = t =>
  /^(?:老.{1,3}[，, ]+)?(?:查(?:一?下)?|看看|问.?下|请问|能不能解释|现在进度|进度|状态|为什么|为何|怎么是|还有多久|做完了吗)|(?:进度如何|进展如何|怎么样了|做到哪|进展怎样|好了没|是否完成|进度怎样)|[?？]$/.test(
    t
  );
export const statusQuestion = looksQuery;
export const wantsPrivate = t =>
  /(?:不要|别|不用|不许).{0,5}(?:转达|转发|告诉群|发(?:到|给)群|发群|让群里知道|公开(?!发布|发表|刊发|上线))|仅.{0,3}(?:私聊|我俩)|只跟你说|不要记入/.test(
    t
  );
const recordWords = /(?:只|仅)(?:先)?(?:记住|记下|记录|登记|留档|备案)|(?:请|先)(?:记住|记下|记录|登记)/u;
export const noDispatch =
  /(?:不(?:要|用|必|能|准|许|需要)?|别|勿|禁止|暂停|暂缓|无需)(?:再)?(?:向[^，。；]{0,12}|给[^，。；]{0,12})?(?:派单|派工|派活|分派任务|安排任务|安排成员|让.{0,6}开工)/u;
const fileOperations =
  /(?:读写|写入|写到|写)(?:(?:或者|[、和与或及])(?:修改|改写|编辑|删除|读取|执行|写入|新建|覆盖))*(?:任何)?(?:本地|项目)?文件(?:里)?|写盘(?=[、和与或及，,。；;！!\s]|$)/gu;
// 整条指令只能要求原样回复一段短文字，末尾可附工具限制。不能截取其他任务里的“只回复”。
export function literalReply(text) {
  const echo = /^(?:请原样回复|(?:请|麻烦)?(?:复述|照抄)(?:这句话)?(?:给我)?[：:]?|回我(?:[一二两三四五六七八九十\d]+个字)?就行[，,]内容是|原封不动地说一句|把)\s*[“‘「]([^”’」\n]{1,120})[”’」](?:(?:这[一二三四五六七八九十\d]+个字)?原样回给我)?(?:[，,](?:别做别的|不要做别的|这只是测试))?[。！! ]*$/u.exec(text.trim());
  if (echo && (!text.trim().startsWith('把') || text.includes('原样回给我'))) return echo[1];
  const match = /^(?:请)?(?:立即|现在)?(?:在(?:本)?群里)?(?:只|仅)(?:在(?:本)?群里)?(?:用?纯?文字)?(?:回复|回答|答复)\s*(“[^“”\r\n]{1,120}”|‘[^‘’\r\n]{1,120}’|「[^「」\r\n]{1,120}」|"[^"\r\n]{1,120}"|'[^'\r\n]{1,120}')([^\r\n]*)$/u.exec(text.trim());
  if (!match) return;
  const limits = match[2].split(/[，,。；;！!]/u).map(s => s.trim()).filter(Boolean);
  for (const limit of limits) {
    const prefix = limit.match(/^(?:禁止|不得|不要|不)/u);
    if (!prefix) return;
    const items = limit.slice(prefix[0].length).replace(fileOperations, '读写文件').split(/[、或和]/u);
    if (!items.every(item => /^(?:读写文件|执行命令|(?:使|调)?用工具|联系群外的人)$/u.test(item))) return;
  }
  return match[1].slice(1, -1);
}

// 群名与成员名均由程序提供。整句匹配后才把引号里的内容当作需要复述的文字。
export function directedReply(request, roomName, agentName) {
  if (!roomName || !agentName || request.files?.length || request.images?.length) return;
  const route = (request.text || '').trim().replace(/^请?(?:立即|现在)?在/u, '');
  const group = roomName + '派单给';
  if (!route.startsWith(group)) return;
  const directed = route.slice(group.length).trimStart().replace(/^[@＠]\s*/u, '');
  if (!directed.startsWith(agentName)) return;
  const instruction = directed.slice(agentName.length).trimStart().match(/^[，,]\s*让[它他她]\s*(.+)$/u);
  if (instruction) return literalReply(instruction[1]);
}

// 只消除审批判断里的动词歧义。原话和否定词保留，不能把“禁止读写文件”当成“禁止写稿”或“开始写”。
function decisionText(t) {
  const text = t.replace(/```[\s\S]*?```|`[^`]*`/gu, " ").replace(fileOperations, '文件操作');
  if (!/(?:只|仅)(?:在(?:本)?群里)?(?:用?纯?文字)?(?:回复|回答|答复)/u.test(text)) return text;
  return text.replace(/执行(?:终端|系统|任何)?命令/gu, '运行命令');
}
export const onlyDiscussion = t =>
  !(noDispatch.test(t) && (recordWords.test(t) || explicitItems(t))) &&
  /不要.{0,3}(?:派单|开工|执行)|只(?:是|想).{0,4}(?:讨论|聊聊)|只是问问/.test(decisionText(t));

// 筹备与正式交付的分界来自老板的当前原话，并保存在这个事项上。
// 返回 start 才解除之前的限制。成员的引语、问题和假设不能代替老板发令。
const preparing =
  /筹备|备选|候选|选题|提纲|大纲|提要|草案框架|方案|拟题|比选|[定选](?:个|一下)?主题|(?:确定|梳理|整理|列出|提供|推荐|征集|提出|收集|给出|评估|比较|核对|对比|分类|归档).{0,26}(?:主题|题目|素材|资料|条目|方向|路线|选项|问题|可行性|选择)|(?:素材|资料)(?:进行|分别)?(?:分类|归档)|调研|搜集资料/u;
const ownerWait =
  /(?:等(?:待)?|待|直到)(?:我|老板|用户)(?:们)?(?:亲自|先|再|最后|最终)?(?:点头|拍板|选|挑|定|说可以|明确|确认|决定|批准|同意)|(?:我|老板|用户)(?:选定|点头|批准|确认|拍板)(?:以后|之后|前|后|了)(?:才|再|之前)/u;
const finalWords =
  /正文|正式(?:稿|文案|成片|讲稿)|全文|全稿|终稿|成稿|讲解词|解说词|导览词|逐字稿|成片|成品/u;
const producing =
  /起草|撰写|编写|写(?:出|完|一|全|成|好|正|稿|文|本|完|整)|代写|完成|交付|录制|拍摄|生成|绘制|定稿|制作|编制|动笔/u;
const notNow =
  /(?:暂时|现在|先|尚|还)?(?:不(?!超过|多于|少于|低于|长于|短于|足[一二两三四五六七八九十百千0-9])(?:要|能|许|准|可|用)?|别|勿|禁止|暂缓|暂停).{0,12}(?:写|起草|动笔|撰稿|成稿|录制|拍摄)|(?:正文|全文|全稿|终稿|成片).{0,8}(?:先|暂时|目前)?(?:不|别|暂停|暂缓)/u;
function decisionClauses(text) {
  const bare = beforeConditionalReturn(String(text || '')).replace(
    /“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|‘[^’]*’|(?<![A-Za-z])'[^'\n]*'(?![A-Za-z])/gu,
    ' '
  );
  return (bare.match(/[^。；;！？?!\n]+[。；;！？?!]?/gu) || []).flatMap(sentence => {
    if (
      /[？?]$/u.test(sentence) ||
      citedOnly(sentence) ||
      hypothetical(sentence) ||
      /^(?:如果|假如|要是|假设|能否|可否|要不要|是否)/u.test(sentence.trim())
    )
      return [];
    return sentence
      .replace(/[。；;！!]$/u, '')
      .split(/[，,]/u)
      .map(s => s.trim())
      .filter(
        s =>
          s &&
          !/(?:没(?:有)?(?:说|让|叫|同意|批准)|不是(?:说|让|叫|要)|未(?:曾|说|让)|有人(?:说|建议)|(?:成员|同事|客户|他|她)(?:说|建议)|别(?:误以为|理解成))/u.test(
            s
          )
      );
  });
}
const publication =
  /对外|公开发布|公开发表|公布|发布|刊发|外发|回传|发送|发(?:到|给|进)(?:本|工作|全)?群|在(?:本|工作)?群里(?:发|交稿)|发给我|发给客户/u;
const stopPublish =
  /(?:先|暂时|目前)?(?:别|勿|暂缓|不(?:要|能|得|许|准)?).{0,12}(?:发布|发送|外发|回传|公开|发到群)/u;
function waitForPublication(c, next = '') {
  return (
    ownerWait.test(c) &&
    (publication.test(c) || (next && publication.test(next))) &&
    !(finalWords.test(c) && producing.test(c))
  );
}
export function publicationDecision(text) {
  const parts = decisionClauses(text);
  if (parts.some((c, i) => waitForPublication(c, parts[i + 1]) || stopPublish.test(c))) return 'hold';
  return parts.some(
    c =>
      publication.test(c) &&
      !/(?:如果|若|等|待|前提|不要|先别|暂不)/u.test(c) &&
      /(?:确认|批准|同意|允许|可以|现在|立即|直接|请)/u.test(c)
  )
    ? 'release'
    : null;
}
function affirmativeStart(c) {
  if (
    ownerWait.test(c) ||
    notNow.test(c) ||
    noDispatch.test(c) ||
    /(?:如果|假如|能否|要不要|是否|等到|前提|先别|不要|还没|暂不|未获|请问|告诉我|查一下|进[度展]|了没|了吗|有没有|我想知道)|(?:同事|成员|对方|客户|他|她).{0,4}(?:同意|批准|建议)|(?:之前|上次|先前|已经|刚才).{0,8}(?:写|制作|生成)|(?:写|制作|生成)(?:好|过|完|了)的/u.test(
      c
    )
  )
    return false;
  if (
    /^(?:我(?:现在|已经|正式)?(?:批准|同意|确认))?(?:现在|可以|正式)?(?:开工|开始制作|开始执行|开始吧|开始了)[吧啦了。！!\s]*$/u.test(
      c
    )
  )
    return true;
  if (/(?:由)?我明确放行(?:制作|动笔)|^(?:现在)?正式开工/u.test(c)) return true;
  if (/^(?:现在)?先(?:写稿|起草|撰写|编写|写(?:一份|一段|一篇|正文))/u.test(c) && !preparing.test(c))
    return true;
  return (
    /(?:请|让|安排|可以|同意|批准|确认|现在|立即|直接|开始|按.{1,24}).{0,42}(?:起草|撰写|编写|写|动笔|制作|录制|拍摄|生成|绘制)/u.test(
      c
    ) &&
    (finalWords.test(c) || !preparing.test(c))
  );
}
export function preparationDecision(text, previous) {
  // “上次选定的栏目各写一段”引用旧清单，但给的是当前制作数量。
  // 只识别有量词的逐项制作。“分别写过的稿子”或“正文部分别写”仍按原话判断。
  const eachFromPriorSelection =
    /(?:之前|上次|先前|已经|刚才)(?:挑中|选中|圈定|选定|挑好|选好)的([^，,。；;！？?!]{0,18}?)(?<!部)(?:各|分别)(起草|撰写|编写|写|制作|录制|拍摄|生成|绘制)(?=\s*[一二两三四五六七八九十百\d]+\s*[段字条篇张幅份首页版](?:说明|文案|正文|导语|短文|简介|草稿|插图)?\s*$)/gu;
  const parts = decisionClauses(decisionText(text)).map(clause => {
    if (/找出|找回|取回|取出|调出|原样|已交|已有|现成|旧稿|原稿/u.test(clause)) return clause;
    return clause.replace(eachFromPriorSelection, '原有的$1逐项$2');
  });
  const waits = parts.some((c, i) => ownerWait.test(c) && !waitForPublication(c, parts[i + 1]));
  const hold = parts.some(c => notNow.test(c));
  const prep = parts.some(
    c => preparing.test(c) && !noDispatch.test(c) && !ownerWait.test(c) && !notNow.test(c)
  );
  if (parts.some(c => noDispatch.test(c) || /(?:只|仅)(?:先)?(?:记住|记下|记录|登记|留档|备案)/u.test(c)))
    return 'record';
  if (hold || waits)
    return prep
      ? 'prepare'
      : parts.some(c => recordWords.test(c) || /仅保留|只选定|先选定/u.test(c))
        ? 'record'
        : 'prepare';
  if (parts.some(affirmativeStart)) return 'start';
  if (
    parts.some(c =>
      /(?:先只|仅|只)(?:要|负责|给|做|看|准备|提供|整理|拟定|列出).{0,20}(?:提纲|大纲|备选|方案|选项|主题)/u.test(
        c
      )
    )
  )
    return 'prepare';
  if (previous && prep && parts.some(c => /请|安排|让|现在可以|可以先/u.test(c) && preparing.test(c)))
    return 'prepare';
  return null;
}
export function publishesNow(text) {
  const parts = decisionClauses(text);
  return parts.some(
    (c, i) =>
      publication.test(c) &&
      !stopPublish.test(c) &&
      !waitForPublication(c) &&
      !(i && waitForPublication(parts[i - 1], c)) &&
      !/(?:等|待|之后才|之前不|先不)/u.test(c)
  );
}
export function preparationTaskAllowed(mode, task) {
  if (!mode) return true;
  if (mode === 'record' || task.mediaDelivery || task.retrieval) return false;
  const clauses = String(task.text || '')
    .split(/[。；;，,\n]|但是|不过|同时|然后|并且|却|转而|随后|并(?=直接|立即|起草|撰写|写出)/gu)
    .map(s => s.replace(/(?:等(?:待)?|待|直到)(?:老板|用户|我).+$/u, '').trim())
    .filter(Boolean);
  let isPrep = false;
  for (let c of clauses) {
    if (
      /^(?:(?:正文|文稿|成稿|终稿|全文)(?:本轮)?(?:先|暂时)?(?:不|别)|(?:先|暂时|切记|目前)?(?:不(?:要|能|得|用|许|可|必)?|别|勿|严禁|禁止))/u.test(
        c
      )
    )
      continue;
    // “拟正文提纲”是筹备；“拟提纲并写出正文”同时包含了被暂缓的实际交付。
    c = c.replace(
      /(?:正文|全文|成稿|文稿|讲解词|解说词|导览词)(?:的)?(?=提纲|大纲|框架|提要|备选标题)/gu,
      ''
    );
    if ((producing.test(c) || /(?:直接|立即|正式|可发布|可交付)/u.test(c)) && finalWords.test(c))
      return false;
    if (/(?:开始|直接|立即|负责|实际|请|并)(?:出图|生图|动笔|开工|开拍)|写(?:出|成)(?:完整|可用)/u.test(c))
      return false;
    if (preparing.test(c)) isPrep = true;
  }
  return isPrep || (task.kind === 'question' && /(?:核实|询问|问一下|查询)/u.test(task.text || ''));
}
export const approvalHeld = t => {
  const act = beforeConditionalReturn(decisionText(t))
    .split(/[，,。；;\n]/)
    .filter(
      (s, i, parts) =>
        !waitForPublication(s, parts[i + 1]) &&
        (!/(?:外发|回传|发给我|发送)/.test(s) || /(?:开工|开始制作|动手|批准制作|开始生图)/.test(s))
    )
    .join('，');
  return waitWords.test(act) || pauseMake.test(act);
};
export const executionRole = t =>
  /(?:负责|逐[项张]|完成后|交付后|请|进行|来|对照|等待).{0,20}(?:审核|把关|复核|审图)|^(?:审核|复核|审图|把关)/.test(
    t
  ) && !/交[给由].{0,12}(?:审核|复核|把关)/.test(t)
    ? 'review'
    : /构思|拟定方案|出方案|先.{0,4}方案|拟一份|起草方案/.test(t) && !/开始生图|开始制作|生成图片/.test(t)
      ? 'plan'
      : 'make';

export function explicitItems(text) {
  const t = text.trim();
  if ((looksQuery(t) || /(?:还是|要不要|是否).*[？?]/.test(t)) && !/我?不是说的\s/.test(t)) return null;
  let raw =
    /(?:清单(?:改为|改成|是)|(?:最终|本轮|这次)?(?:选定|选择|只选|选用|保留以下|就选)(?:的(?:[一二两三四五六七八九十\d]+项)?[是为有](?=[：:])|(?!的))(?:这[几些七六]项)?[：:\s]*|(?:我)?不是说的\s+)([^。！？?？\n]{2,580})/.exec(
      t
    )?.[1];
  if (!raw && /(?:我(?:觉得|看)?可以|就这[几些]|这[几些]个?可以|这几项可以)[。！! ]*$/.test(t))
    raw = t.split(/(?:我(?:觉得|看)?可以|就这[几些]|这[几些]个?可以|这几项可以)/)[0];
  if (!raw) return null;
  raw = raw.split(
    /[，,；;]\s*(?=(?:(?:这(?:一)?轮|本轮|现在|今天|目前|暂时|先|请|只|仅|就|帮我)\s*)*(?:记录|记下|记住|登记|确认(?:清单|选项)|留档|别(?:派单|开工|制作|生成)|不(?:派单|开工|执行|生成|生图|制作|录制|录音|发送|外发|回传)|等(?:我|老板)|每(?:项|个|张)|按(?:以上|原顺序|这个顺序)|作为(?:清单|参考)|不需要(?:派单|开工)|不允许(?:派单|开工)))/
  )[0];
  raw = raw.split(
    /(?:[，,；;。]\s*|[ \t]+)(?:然后|再让|再请|让.{1,12}(?:生成|制作|审核)|请.{1,12}(?:生成|制作)|先不|开始|其他|其余|都按|只取|每项|这[几些一二三四五六七八九十\d]+项|就这)/
  )[0];
  raw = raw.replace(/^[：:\s]+|(?:[，, ]*我(?:觉得|看)?可以|[吗嘛呢吧。？?！! ])+$/g, '');
  const items = raw
    .split(/[、，,；;\n\t ]+/)
    .map(x => x.trim())
    .filter(Boolean);
  return items.length >= 2 && items.length <= 50 && items.every(x => x.length <= 45 && !/[：:？?]/.test(x))
    ? unique(items)
    : null;
}
export function editedItems(t, items) {
  if (!items?.length || looksQuery(t)) return null;
  const clauses = t.split(/[。；;，,\n]/).map(s => s.trim()),
    next = [...items];
  let changed = false;
  for (const [index, clause] of clauses.entries()) {
    const c = clause.replace(/^(?:(?:本轮|清单里?|题材里?|选项里?|把|将|请|其中的)\s*)+/, '');
    // 只撤下被明确点名的选项。调整它的画面、文案或水印不等于撤下该题材。
    const bare = c
      .replace(/[「」“”《》]/g, '')
      .replace(/^(?:其[中余]|这轮|这次|本轮|本次|暂时|先|请|把|将|的)\s*/g, '');
    const postponed = next.filter(item => {
      const at = bare.indexOf(item);
      if (at < 0 || /不要(?:撤|删|移|跳)|别(?:撤|删|移|跳)|不能(?:撤|删)/.test(bare)) return false;
      const head = bare.slice(0, at).trim(),
        tail = bare.slice(at + item.length).trim();
      return (
        (/^(?:(?:本[轮次]|这[轮次]|暂时|先|就|请|把|将|从清单中|从清单里)\s*)*(?:撤[下掉除]|拿掉|拿下|略过|跳过|舍弃|放弃|剔除|移出|去掉|删掉|取消|不做|不选|不纳入)\s*$/.test(
          head
        ) &&
          /^(?:这[项个]|[这那]个题材|先|即可|吧|了|就行|其他照旧|其余不变)*$/.test(tail)) ||
        (/^(?:(?:把|将|其中|本轮|这次|那个|题材|暂时|先)\s*)*$/.test(head) &&
          /^(?:这[项个]|这次|本轮|这轮|本次|这一轮|这个题材|先|暂时|就|从清单[里中])*(?:撤[下掉除]|拿掉|跳过|略过|删除|去掉|不(?:做|要|选|排|用|参与|列入|纳入)|搁置|留到(?:下[轮次期回]|以后)|推迟到|放到下[次期轮]|下[次期轮]再)(?:了|吧|先|再[做说]|即可|就好|就行|[一二三几\d]+[轮期周]|下[轮期次])*$/.test(
            tail
          ))
      );
    });
    if (postponed.length) {
      for (const item of postponed) next.splice(next.indexOf(item), 1);
      changed = true;
      continue;
    }
    // 并列撤项要整组匹配，不能把某一项中的水印、色调等局部修改当作删除题材。
    const drop = /^(?:这回|这轮|本轮|这次)?(?:把|将)?(.+?)(?:这两项|这几个|这轮|这回|本轮|这次|都|暂时|先)*(?:拿掉|撤下|搁置|放一放|放放|缓一缓|不做|不写|不拍|不排|不放进来|不考虑|留到下次)(?:吧|了|就行)?$/u.exec(bare);
    if (drop && !/(?:不要|别|不能|不许|不准|是否|假如|如果|假设|建议)/u.test(c)) {
      const names = drop[1].split(/[、和与]/).map(s => s.trim());
      if (names.every(x => next.includes(x)) && new Set(names).size < next.length) {
        for (const x of new Set(names)) next.splice(next.indexOf(x), 1);
        changed = true;
        continue;
      }
    }
    const swap = /^(.{1,45}?)(?:这(?:个|一)?项|那(?:个|一)?项)?(?:换成了?|改成|替换(?:为|成)|改为|换为|换作|换做|改作|→)(.{1,45})$/.exec(bare);
    if (swap && next.includes(swap[1].trim())) {
      const value = swap[2].trim();
      if (!next.includes(value)) {
        next[next.indexOf(swap[1].trim())] = value;
        changed = true;
      }
      continue;
    }
    const nextClause = clauses[index + 1] || '';
    const slot = /^(.+?)(?:那|这)?(?:一)?项(?:先)?(?:腾出来|空出来|留出来|撤下|拿掉)$/u.exec(bare);
    const newItem = /^(?:改用|换成|用|换上|替换为)(.{1,45}?)(?:顶上|补上|替上|来替|来填|代替)?$/u.exec(nextClause)?.[1];
    if (slot && newItem && next.includes(slot[1]) && !next.includes(newItem)) {
      next[next.indexOf(slot[1])] = newItem;
      changed = true;
      continue;
    }
    const removed =
      /^(?:先|请)?(?:去掉|移除|删除|取消|删掉|删|不要)(?:题材|选项)?[：:\s]*(.+)$/.exec(c)?.[1] ||
      /^(.+?)(?:不要了|去掉|删除|删掉)$/.exec(c)?.[1];
    if (removed) {
      const values = removed.split(/[、和与]/).map(x => x.replace(/[「」“”]/g, '').trim());
      if (values.every(x => next.includes(x))) {
        for (const x of values) next.splice(next.indexOf(x), 1);
        changed = true;
        continue;
      }
    }
    const addition =
      /^(?:(?:清单|题材|选项)(?:里)?(?:新增|增加|加上)|(?:新增|增加|加上)(?:一项|一个题材|题材|选项))[：:\s]*(.{1,45})$/.exec(
        clause
      );
    if (addition && !next.includes(addition[1].trim())) {
      next.push(addition[1].trim());
      changed = true;
    }
  }
  return changed ? next : null;
}

// 仅把公开回复中明确给出的结论用于验收。条件、引用和未解决的退改意见均不能放行。
export function verdictOf(text) {
  const lines = text
    .split(/\n/)
    .filter(s => !s.trimStart().startsWith('>'))
    .map(s => s.replace(/\*\*/g, ''))
    .join('\n')
    .replace(/[「“"][^」”"]*[」”"]/g, '');
  if (
    /(?:不|未|没|并非|尚非)(?:全部|完全|均|能|予|算)?(?:审核|复核|验收)?通过|未获通过|不合格|退回|暂缓|待(?:修改|审核|复核)|(?:要|请|建议|需|待)(?:要)?(?:重做|返修|修改|改)|仍缺|有问题|不能交付|不可交付|不建议交付/.test(
      lines
    )
  )
    return 'changes';
  for (const s of lines.split(/[。！!？?\n；;]/).map(s => s.trim())) {
    if (
      !s ||
      /如果|假如|假设|若|是否|能否|等(?:待|到|老板)?|需要|才(?:能|可)|通过(?:之后|后|再)|还没|不是现在|你的要求|老板说|建议/.test(
        s
      )
    )
      continue;
    if (
      /^(?:[\s*#-]*(?:(?:审(?:核|图)|复核|验收)?结论[：:]\s*)?)?(?:(?:本(?:轮|版|次|批)|这(?:轮|版|批)|[零一二两三四五六七八九十\d]+[项张幅个])[\s，,]*)*(?:(?:全部|全数|均|都|审核|复核|验收|审图|审查|我确认|已经|已|一致|全) *)*通过(?:$|[，,：:（(\s]|可以交付)|^可以交付(?:了)?(?:$|[，,：:\s])/.test(
        s
      )
    )
      return 'pass';
  }
  return 'recorded';
}
const ownerAccept = t => {
  if (
    !acceptWords.test(t) ||
    /没说|没(?:有)?说|不是说|不能说|并非|并不|没有|[?？「」“”"]|假如|如果|(?:等|待).{0,12}通过|通过(?:之后|后|再)|才(?:能|可)|假设|是否|别当成/.test(
      t
    ) ||
    verdictOf(t) === 'changes'
  )
    return false;
  return (
    verdictOf(t) === 'pass' ||
    /^(?:好的?[，, ]*)?(?:我(?:已)?(?:确认|同意)(?:本轮|这版|本版|本批|这批)?(?:交付|成品|定稿|通过|验收)|确认(?:验收|定稿|通过)|(?:这版|本版|本轮|这批)(?:我确认|确认|可以|就此|已)?(?:定稿|通过)|验收通过|最终确认)(?:了)?[。！! ]*$/.test(
      t.trim()
    )
  );
};

export function wantedCount(t) {
  const m =
    /(?:这(?:一)?轮(?:的)?|这|那|生成|重做|制作|共|要|取|选定(?:的)?|^)\s*([零一二两三四五六七八九十\d]+)\s*(?:项|张|幅|个)/.exec(
      t
    );
  if (!m) return 0;
  if (/^\d+$/.test(m[1])) return Number(m[1]);
  const n = c => '零一二三四五六七八九'.indexOf(c?.replace('两', '二'));
  if (!m[1].includes('十')) return Math.max(0, n(m[1]));
  const [a, b] = m[1].split('十');
  return (a ? n(a) : 1) * 10 + (b ? n(b) : 0);
}
export const isPublicWork = w => !!(w.shared || w.scope === 'public');
// 手工步骤没有 auto，群消息自动建的步骤显式保存 origin。两类都属于群主。
export const isGroupStep = step => step.origin === 'group' || (!step.auto && step.origin !== 'manager');
export function visibleWorks(state, binding, publicOnly = false) {
  const scope = publicOnly ? null : scopeOf(binding);
  return (state?.roomWorks || []).filter(w => isPublicWork(w) || (!publicOnly && w.scope === scope));
}
export function workIn(state, binding, id) {
  const all = visibleWorks(state, binding);
  if (id) return all.find(w => w.id === id);
  // 同一群可能有几个事项，当前公开事项与当前私聊可见的事项按最近切换顺序排列。
  return all[0];
}
export const publicWork = state => (state?.roomWorks || []).find(isPublicWork);
export function workContext(state, binding, limit=6) {
  return visibleWorks(state, binding)
    .slice(0, limit)
    .map(w => ({
      id: w.id,
      version: w.version,
      goal: w.goal,
      items: w.items,
      constraints: w.constraints,
      acceptance: w.acceptance,
      stage: w.stage,
      latest: w.notes.at(-1)?.text,
      requirements: (w.requirements || w.notes).map(n => n.text),
      authority: w.authority && { actions: [...new Set(w.authority.entries.map(e=>e.action))].map(a=>currentDecision(w,a)).filter(Boolean).map(({action,effect,version})=>({action,effect,version})), decisions: w.authority.decisions },
      suggestion: w.suggestion?.text,
      progress: w.progress,
    }));
}
const usable = (s, quote) => typeof s === 'string' && s.trim() && quote.includes(s.trim());
const facts = (xs, t, old = []) =>
  Array.isArray(xs) &&
  xs.length <= 50 &&
  xs.every(
    x =>
      typeof x === 'string' && x.trim() && x.length <= 120 && (t.includes(x.trim()) || old.includes(x.trim()))
  )
    ? unique(xs.map(x => x.trim()))
    : null;
const countsAsDecision = t =>
  !!explicitItems(t) || acceptWords.test(t) || waitWords.test(t) || changesWords.test(t);
export function ownerUpdate(text, active) {
  let t = slice(text, 8000);
  const original = t,
    tail = decisionTail(t);
  if (tail) t = tail;
  if (!t || wantsPrivate(t) || citedOnly(t) || hypothetical(t) || (challenges(t) && !explicitItems(t)))
    return null;
  let items = explicitItems(t) || editedItems(t, active?.items);
  if (tail && items && active?.items?.length) {
    // 反问单独出现只核实；同句明确删、留时，可恢复老板所说的目标项。否定、假设或两可仍不补项。
    const wanted =
      /(?:不是(?:原来)?说(?:好|过)?|原来(?:不是)?定的)(?:要|留|选|用|做|收|是)\s*[「“]?([^吗嘛么呢，,。！？?、」”]{1,30})[」”]?(?:吗|嘛|么|呢)[？?]/
        .exec(original)?.[1]
        ?.trim();
    if (wanted && !/(?:还是|或者|不要|不(?:是|要|做))/.test(wanted) && !items.includes(wanted))
      items = [...items, wanted];
  }
  const clauses = t
    .split(/[。；;\n，,]/)
    .map(s => s.trim())
    .filter(Boolean);
  const goal = clauses.find(s =>
    /(?:目标|任务|重点|交付物)(?:现在|这次|已经)?(?:改为|改成|换成|变为|调整为)|(?:现在|这次)(?:的目标是|要的是)/.test(
      s
    )
  );
  const acceptance = clauses.find(s =>
    /(?:验收(?:条件|标准|要求)|通过标准|交付标准|验收时)[为是：:\s，,]?/.test(s)
  );
  const fields = { ...(goal && { goal: slice(goal) }), ...(acceptance && { acceptance: slice(acceptance) }) };
  if (items)
    return {
      items,
      quote: t,
      selection: true,
      ...fields,
      detail: clauses
        .filter(
          s =>
            s !== goal &&
            s !== acceptance &&
            /固定|沿用|保持|只[取用做]|构图|影调|必须|画幅|截止|不调用/.test(s)
        )
        .join('。'),
    };

  if (looksQuery(t) || onlyDiscussion(t) || /^(?:假如|假设|如果|能否|可不可以|要不要)/.test(t)) return null;
  if (['record', 'prepare'].includes(preparationDecision(t))) return { ...fields, quote: t };
  if (goal || acceptance) return { ...fields, quote: t };
  if (
    active &&
    /(?:^|[，,。\s])(?:就按|采用|选用|我选|就用|用)(?:你说的|刚才的|这个|那版|这版|第[一二三四五六七八九十\d]+[版项个套条种])/.test(
      t
    ) &&
    active.suggestion?.text
  )
    return { adopt: true, quote: t };
  if (
    active &&
    /(?:这版|本版|本轮|这批|成品|验收|审核|复核).{0,12}(?:不通过|未通过|要改|退回)|(?:^|[，。])请改/.test(t)
  )
    return { reject: true, quote: t };
  if (active && ownerAccept(t) && !waitWords.test(t) && !startWords.test(decisionText(t)))
    return { accept: true, quote: t };
  if (active && /^(?:好[的]?|可以|行|就按这[个版]|用这版)[吧。！! ]*$/.test(t) && active.suggestion?.text)
    return { adopt: true, quote: t };
  if (
    approvalHeld(t) ||
    cancelReturn(t) ||
    changesWords.test(t) ||
    newTopic.test(t) ||
    (!active && executable.test(t)) ||
    (active &&
      /不超过|不多于|以内|至少|最多|只需|(?<!改好|改完|写好|写完|润色|完成)(?:标题|文案)|版式|交付物|背景用|底色|[蓝红绿黑白黄]底|[一二三四五六七八九十\d]+[秒分钟字页套份]|对称|实景|居中|画幅|色调|比例|构图|影调|截止|改到|提前到|推迟到|先.{1,25}再|改交|按.{1,28}(?:来|做|执行)|(?:用|要).{1,35}(?:版式|格式|配色)|(?:^|[，。 ])(?:改|换|删|加|只留|转为|定在)|^(?:做成|做一|请.{0,3}做|写一|先.{1,20}(?:稿|图|方案)|重新设计)/.test(
        t
      ))
  )
    return { quote: t };
  return null;
}
export function imageWork(text) {
  const writing =
    /(?:海报|封面|图片|插图|图像)(?:的)?(?:标题|文案|说明|简介|解说)|(?:海报|封面).{0,10}(?:只写|给文案|发文字)|(?:交|发)(?:一行|段)?文字/.test(
      text
    );
  if (
    writing &&
    !/(?:同时|并且|还要|另|以及|并|还需).{0,12}(?:交(?:付)?|生成|画|制作|提供).{0,8}(?:图片|原图|海报图|封面图)/.test(
      text
    )
  )
    return false;
  if (
    /只(?:做|写|交|用|要|输出|提供|需要).{0,6}(?:文字|文案|标题|说明)|(?:不再|不要|不|无需|不用).{0,14}(?:生成|制作|画|输出)(?:任何)?(?:图像|图片|原图|海报)|不(?:生图|出图)/.test(
      text
    )
  )
    return false;
  return /生图|出图|(?:生成|制作|绘制|重做|交付|设计).{0,16}(?:图像|图片|原图|插图|海报|封面)|(?:图片|原图).{0,10}(?:发我|发给我)|生成.{0,8}张/.test(
    text
  );
}
export const selectionOnly = t =>
  !!explicitItems(t) && !/(?:开始|请|安排|直接让|让.{1,12}(?:生成|制作|生图|开工))/.test(t);
export function validatePatch(raw, req, existing, certified = new Set()) {
  if (!raw) return {};
  const out = {};
  for (const k of ['goal', 'constraints', 'acceptance', 'quote'])
    if (raw[k] != null) {
      // 空的可选字段没有事实依据，也不清除事项的原要求。其余每个字段仍须可在整条老板原话中找到。
      if (typeof raw[k] === 'string' && !raw[k].trim()) continue;
      if (!usable(raw[k], req) || raw[k].length > 1200) throw Error('invalid work excerpt');
      out[k] = raw[k].trim();
    }
  if (out.quote && validDimension(raw.field || raw.dimension)) {
    out.dimension = raw.field || raw.dimension;
    out.replace = raw.replace === true;
  }
  if (raw.items !== undefined) {
    const items = facts(raw.items, req, existing?.items);
    if (!items || !items.length) throw Error('invalid selected items');
    // 复述旧选项不能缩小已确认的集合。改变集合必须来自本轮的明确选项或对应增删。
    const observed = explicitItems(req) || editedItems(req, existing?.items);
    if (observed) out.items = observed;
    else if (
      !existing?.items?.length &&
      items.every(item => req.includes(item)) &&
      /清单|题材|选|主题|采用/.test(req)
    )
      out.items = items;
  }
  if (Array.isArray(raw.itemEdits) && existing?.items?.length && !out.items) {
    const remove = new Set();
    for (const e of raw.itemEdits.slice(0, 50)) {
      if (
        e?.op !== 'remove' ||
        !existing.items.includes(e.item) ||
        !usable(e.quote, req) ||
        !e.quote.includes(e.item) ||
        looksQuery(e.quote) ||
        citedOnly(e.quote)
      )
        continue;
      if (editedItems(e.quote, existing.items)?.includes(e.item) === false || certified.has(e))
        remove.add(e.item);
      else throw Error('unconfirmed list change');
    }
    if (remove.size) out.items = existing.items.filter(i => !remove.has(i));
  }
  if (raw.accept === true && ownerAccept(req) && !waitWords.test(req)) out.accept = true;
  if (
    raw.adopt === true &&
    existing?.suggestion &&
    /采用|就按|同意|就用|选用|按.{0,16}来|^好[的吧]?[。！! ]*$/.test(req) &&
    !looksQuery(req)
  )
    out.adopt = true;
  return out;
}
export function briefOf(w) {
  if (!w) return null;
  return {
    automatic: true,
    ...(w.authority && {authority:w.authority, needs_you:w.authority.decisions.filter(d=>d.status==='open')}),
    ...(w.closeGuard && {closeGuard:w.closeGuard}),
    stage: w.stage,
    revision: w.id + '@' + w.version,
    sourceSeq: w.sourceSeq,
    latestSeq: w.lastSeq,
    sourceText: w.goal,
    correction: [
      w.items.length ? tr('已选 {n} 项：{items}', { n: w.items.length, items: w.items.join('、') }) : '',
      ...(w.requirements || w.notes).map(n => n.text),
    ]
      .filter(Boolean)
      .join('\n'),
    constraints: [
      w.constraints,
      ...(w.requirements || [])
        .filter(n => n.key || /必须|固定|只取|保留|不可|不要|沿用/.test(n.text))
        .map(n => n.text),
    ]
      .filter(Boolean)
      .join('\n'),
    acceptance: w.acceptance,
    progress: [w.progress,guardNote(w.closeGuard),...(w.authority?.decisions || []).filter(d=>d.status==='open').map(d=>d.question)].filter(Boolean).join('\n'),
    artifacts: w.artifacts || '',
    nextAgent: w.nextAgent || '',
  };
}
export function workInstructions(w) {
  if (!w) return '';
  return [
    '当前事项 v' + w.version + '（以下按时间顺序整理，有冲突以最新的老板决定为准）',
    w.goal,
    authorityPrompt(w),
    w.constraints && '约束：' + w.constraints,
    w.acceptance && '验收要求：' + w.acceptance,
    ...(w.requirements || w.notes).map(x => x.text),
    w.items.length && '生效清单（' + w.items.length + '项，依此顺序，不替换）：' + w.items.join('、'),
    w.preparationAuthority === 'prepare' &&
      '本次只交候选选项、提纲或判断依据，按题材选合适的筹备形式。不得代写可直接发布的成稿、制作可用的最终作品，也不得另建成品文件绕过本次分工。',
    w.publicationHeld &&
      '可以按本次分工在项目内保存草稿。发布仍须老板另外确认，群内只报办理状态，不贴草稿正文或附件，不向外部发送。',
    w.stage === 'hold' && '本轮仍在等老板放行制作。',
  ]
    .filter(Boolean)
    .join('\n');
}
const updatePlan = (state, steps) => ({ revision: randomUUID(), steps });
// 要求和变更历史分开。只有同一明确字段的新决定替换旧值，其余约束持续生效。
function requirementKey(note) {
  return (
    fieldFor(note.text) ||
    note.key ||
    { composition: 'layout', visual: 'tone' }[note.dimension] ||
    note.dimension
  );
}
function amendRequirements(previous, note) {
  let next = [...(previous || [])];
  for (const text of note.text
    .split(/[。；;\n]|[，,](?=\s*(?:只|保留|固定|改|加|不|去掉|取消|画幅|色调|构图))/)
    .map(s => s.trim())
    .filter(Boolean)) {
    const key = requirementKey({ ...note, text });
    if (
      key &&
      (note.replace ||
        ['aspect', 'resolution', 'fps', 'deadline', 'watermark', 'length', 'voice', 'music'].includes(key) ||
        /改成|改为|换成|替换|改回|不再|取消/.test(text))
    )
      next = next.filter(n => (fieldFor(n.text) || n.key) !== key);
    if (!next.some(n => n.text === text)) next.push({ ...note, text, ...(key && { key }) });
  }
  return next;
}
export function freshWork(text) {
  return newTopic.test(text);
}
export function makeWork(
  store,
  hub,
  room,
  {
    binding,
    prior,
    update = {},
    source = '',
    ownerText,
    sourceSeq = null,
    ownerSeq = null,
    authorityOnly = false,
    resolvedActions,
    expectedVersion = versionOf(prior),
    continuingStepId,
    sourceId,
    open = false,
    tasks = [],
    group = false,
  }
) {
  const state = store.getState(room.id);
  const expected = typeof expectedVersion === 'number' ? {id:prior?.id,version:expectedVersion} : expectedVersion;
  assertVersion(state,expected);
  const planRevision=state.taskPlan?.revision ?? null;
  const old = prior && state.roomWorks?.find(x => x.id === prior.id);
  // 积累的原话按提交次序记录。更晚的补充覆盖冲突规则，单独问进度不改修订号。
  const t = update.quote || '',
    before = old || {
      id: randomUUID(),
      scope: group ? 'public' : scopeOf(binding),
      version: 0,
      goal: slice(source || t),
      items: [],
      constraints: '',
      acceptance: '',
      stage: 'active',
      notes: [],
      sourceSeq,
      lastSeq: sourceSeq,
    };
  let w = {
    ...before,
    shared: !!(before.shared || group || tasks.length),
    goal: update.goal || before.goal,
    items: update.items || before.items,
    constraints: update.constraints ?? before.constraints,
    acceptance: update.acceptance ?? before.acceptance,
  };
  const previous = before.preparationAuthority;
  const ownerWords=ownerText ?? (group ? source : (t || (!tasks.length ? source : '')));
  const actions = resolvedActions || ownerActions(ownerWords, preparationDecision(ownerWords, previous));
  // “继续制作”在单独撤回发送时保留原许可，不能让仍待批准的动作自动获准。
  const permissions = cancelOnly(ownerWords) ? actions.filter(a => a.effect !== 'allow') : actions;
  // 群里明确的指令同步生效。模型稍后读出的早先要求只能补入自己的字段，不得回滚后来的决定。
  const earlier = group && update.dimension && Number.isInteger(sourceSeq) && before.lastSeq > sourceSeq;
  if (earlier) {
    const decisions = [...(before.history || []), { ...before, source: before.lastSource }];
    const newerScalar =
      ['goal', 'acceptance'].includes(update.dimension) &&
      decisions.some(
        (d, i) =>
          i &&
          Number(d.source?.match(/^group:(\d+)$/)?.[1]) > sourceSeq &&
          d[update.dimension] !== decisions[i - 1][update.dimension]
      );
    if (newerScalar) return old;
  } else {
    const decision = cancelOnly(ownerWords) ? null : preparationDecision(ownerText ?? (group ? source : t), previous);
    if (decision === 'start') delete w.preparationAuthority;
    else if (decision) w.preparationAuthority = decision;
    const pub = publicationDecision(ownerText ?? (group ? source : t));
    if (pub === 'hold') w.publicationHeld = true;
    else if (pub === 'release') delete w.publicationHeld;
    if (update.chosen) {
      w = {
        ...w,
        constraints: slice([w.constraints, update.chosen.text].filter(Boolean).join('\n'), 2000),
        adoptedFrom: { seq: update.chosen.seq, from: update.chosen.from, text: update.chosen.text },
        suggestion: null,
      };
    }
    if (update.adopt && !update.chosen && before.suggestion) {
      const ordinal = /第([一二三四五六七八九\d]+)[版项个套条种]/.exec(t)?.[1];
      const n = Number(ordinal) || '一二三四五六七八九'.indexOf(ordinal) + 1;
      const alternatives = before.suggestion.text
        .split(/\n|(?=(?:方案|版本)[一二三四五六七八九\d]+[、：:])/)
        .filter(Boolean);
      const choice = ordinal
        ? alternatives.find(s =>
            new RegExp(
              '^(?:(?:方案|版本|第)\\s*)?(?:' + n + '|' + ordinal + ')(?:[版项条种]|[.、：:)）\\s])'
            ).test(s.trim())
          )
        : before.suggestion.text;
      if (choice)
        w = {
          ...w,
          constraints: slice([w.constraints, choice.trim()].filter(Boolean).join('\n'), 2000),
          suggestion: null,
        };
    }
    const onlyText =
      /只(?:用|做|写|交|要|输出|提供).{0,5}(?:文字|文案|标题|说明)|仅.{0,4}(?:文字|文本)|(?:不再|不要|不).{0,8}(?:生图|生成图像|生成图片)/.test(
        t
      );
    if (onlyText || (permissions.some(x=>x.action==='draft'&&x.effect==='allow') && !imageWork(t) && !tasks.some(x=>x.mediaDelivery))) w.outputKind = 'text';
    else if (imageWork(t)) w.outputKind = 'image';
    else if (tasks.some(s => s.mediaDelivery)) w.outputKind = 'file';
    if (
      w.publicationHeld ||
      cancelReturn(t) ||
      pauseMake.test(beforeConditionalReturn(decisionText(t))) ||
      (onlyText && ['image', 'file'].includes(before.outputKind))
    )
      w.allowReturn = false;
    else if (tasks.some(s => s.mediaDelivery) && open) w.allowReturn = true;
    const pendingProduction =
      old &&
      state.taskPlan?.steps.some(
        s =>
          s.workId === old.id &&
          s.workVersion === old.version &&
          !s.superseded &&
          s.role === 'make' &&
          ['queued', 'running'].includes(s.status)
      );
    if (
      w.preparationAuthority ||
      approvalHeld(t) ||
      (!open && update.selection && !tasks.length && !pendingProduction)
    )
      w.stage = 'hold';
    else if (open || (w.stage === 'accepted' && !update.accept)) w.stage = 'active';
  }
  const addition = update.detail || (!update.selection && !update.items ? t : '');
  const note =
    addition && !update.accept && addition !== w.goal && addition !== before.notes.at(-1)?.text
      ? {
          text: slice(addition),
          source: sourceId,
          ...(Number.isInteger(sourceSeq) && { seq: sourceSeq }),
          ...(update.dimension && { dimension: update.dimension, replace: !!update.replace }),
        }
      : null;
  if (!old)
    for (const text of (source || t)
      .split(/[。；;\n，,]/)
      .map(x => x.trim())
      .filter(x => /^(?:必须|固定|保留|只取|画幅|截止时间|比例为|分辨率|每(?:项|张)).+/.test(x)))
      w.requirements = amendRequirements(w.requirements, { text, source: sourceId });
  if (note) {
    const existing = w.requirements || before.notes;
    if (earlier) {
      const newer = n => Number.isInteger(n.seq) && n.seq > sourceSeq;
      const earlierRequirements = amendRequirements(
        existing.filter(n => !newer(n)),
        note
      );
      w.requirements = existing.filter(newer).reduce(amendRequirements, earlierRequirements);
      if (!w.requirements.some(n => n.source === sourceId)) return old;
      w.notes = [...before.notes.filter(n => !newer(n)), note, ...before.notes.filter(newer)].slice(-16);
    } else {
      w.requirements = amendRequirements(existing, note);
      w.notes = [...w.notes, note].slice(-16);
    }
  }
  const deliveryChangeOnly = !!old && cancelOnly(t) && !update.items && !update.goal && !approvalHeld(t);
  const explicitSend=permissions.find(e=>e.action==='send');
  if (!earlier && explicitSend) w.allowReturn=!['deny','ask'].includes(explicitSend.effect);
  const explicitPub=permissions.find(e=>e.action==='publish');
  if (!earlier && explicitPub) {
    if(['ask','deny'].includes(explicitPub.effect)) w.publicationHeld=true;
    else if(explicitPub.effect==='allow') delete w.publicationHeld;
  }
  const changed =
    !(authorityOnly && old) && !deliveryChangeOnly &&
    (!old ||
      w.preparationAuthority !== previous ||
      w.publicationHeld !== before.publicationHeld ||
      w.goal !== before.goal ||
      JSON.stringify(w.items) !== JSON.stringify(before.items) ||
      w.constraints !== before.constraints ||
      w.acceptance !== before.acceptance ||
      !!note ||
      w.stage !== before.stage ||
      w.allowReturn !== before.allowReturn);
  w.version = before.version + (changed ? 1 : 0);
  if (update.requestedDecision && !permissions.some(e=>e.action===update.requestedDecision) && !currentDecision(w,update.requestedDecision)) permissions.push({action:update.requestedDecision,effect:'ask',quote:''});
  w = withAuthority(w, permissions, actionSource(sourceId, sourceSeq, ownerSeq), !!earlier);
  if (changed) {
    delete w.closeGuard;
    w.changeKind = group ? 'group' : tasks.length ? 'assign' : 'update';
    w.changedBy = sourceId;
    w.suggestion = null;
    if (old) {
      w.history = [
        ...(old.history || []),
        {
          version: old.version,
          outputKind: old.outputKind || null,
          goal: old.goal,
          items: old.items,
          constraints: old.constraints,
          acceptance: old.acceptance,
          notes: old.notes,
          source: old.lastSource,
          stage: old.stage,
        },
      ].slice(-40);
      w.progress = '';
      w.artifacts = '';
    }
  }
  if (group && sourceSeq != null && w.sourceSeq == null) w.sourceSeq = sourceSeq;
  if (!earlier) {
    w.lastSeq = sourceSeq ?? w.lastSeq;
    w.lastSource = sourceId;
  }
  w.nextAgent = tasks[0]?.agent || w.nextAgent;
  let steps = [...(state.taskPlan?.steps || [])];
  if (changed && old)
    steps = steps.map(s => {
      if (s.workId !== w.id || s.workVersion === w.version || s.superseded) return s;
      // 仅当前成员已执行本次修订的同一在途步骤可携带结果换版。其余旧步骤照常失效。
      if (update.observedBy && s.id === continuingStepId && s.agent === update.observedBy &&
          s.origin === 'group' && s.status === 'running' && s.workVersion === old.version &&
          s.sourceSeq < sourceSeq) return { ...s, workVersion: w.version };
      // 老板在隐含要求之后明确交给成员的工作仍生效。只有尚未开工的群步骤可以沿用新版。
      if (
        earlier &&
        s.origin === 'group' &&
        s.sourceSeq > sourceSeq &&
        s.workVersion === old.version &&
        s.status === 'queued' &&
        !s.startedAt &&
        !s.tries
      )
        return { ...s, workVersion: w.version };
      return {
        ...s,
        superseded: true,
        status: ['queued', 'running'].includes(s.status) ? 'blocked' : s.status,
        reason: tr('目标已更新，本版结果不用于当前验收。'),
      };
    });
  if (update.accept && !changed) {
    const eligible = steps.filter(
      s =>
        s.workId === w.id &&
        s.workVersion === w.version &&
        !s.superseded &&
        s.status === 'delivered' &&
        s.resultText &&
        !['changes','insufficient'].includes(s.verdict)
    );
    w.closeGuard = closeGuard(store,room.id,w,steps);
    if (w.closeGuard.ok && eligible.length) {
      w.stage = 'accepted';
      w.progress = tr('老板已确认本版交付。');
      steps = steps.map(s =>
        eligible.includes(s)
          ? {
              ...s,
              status: 'verified',
              review: { note: slice(t || update.quote), at: Date.now(), by: 'owner' },
            }
          : s
      );
    }
  }
  appendWorkSteps(steps, tasks, w, group, sourceSeq);
  const works = earlier
    ? state.roomWorks.map(x => (x.id === w.id ? w : x))
    : [w, ...(state.roomWorks || []).filter(x => x.id !== w.id)];
  const amendment = update.observedBy && {
    source: sourceId, kind: 'amend', seq: sourceSeq, workId: w.id, version: w.version,
    agent: update.observedBy, quote: update.quote, at: Date.now(),
  };
  commitWork(store, hub, room.id, expected, { roomWorks: works, taskPlan: updatePlan(state, steps),
    ...(amendment && { coordinationDecisions: [...(state.coordinationDecisions || []), amendment].slice(-120) }),
  }, planRevision);
  return w;
}

function appendWorkSteps(steps, tasks, w, group, sourceSeq) {
  for (const task of tasks) {
    if (steps.some(s => s.id === task.id)) continue;
    const role = task.role || executionRole(task.text);
    task.workId = w.id;
    task.workVersion = w.version;
    task.role = role;
    steps.push({
      id: task.id,
      auto: true,
      origin: group ? 'group' : 'manager',
      workId: w.id,
      workVersion: w.version,
      role,
      ...(task.receiptOutput==='text' && {textOutput:true}),
      sourceSeq,
      title: slice(task.text, 180),
      criteria:
        w.acceptance ||
        (w.items.length
          ? tr('按已选 {n} 项逐项核对：{items}', { n: w.items.length, items: w.items.join('、') })
          : slice(task.text, 1000)),
      agent: task.agent,
      dependsOn: task.dependsOn || [],
      ...(task.mediaDelivery && {transport:'planned'}),
      outputs: [],
      files: [],
      status: task.heldAction ? 'blocked' : 'queued',
      ...(task.heldAction && { heldAction: task.heldAction, reason: tr('事项的动作尚未获准，未开始执行。') }),
      execution: null,
      tries: 0,
      createdAt: Date.now(),
    });
  }
}
export function updateWorkStep(store, hub, roomId, id, patch, expectedVersion) {
  const st = store.getState(roomId),
    plan = st.taskPlan,
    step = plan?.steps.find(s => s.auto && s.id === id);
  if (!step || step.superseded) return false;
  const expected = expectedVersion || { id: step.workId, version: step.workVersion };
  const work = st.roomWorks?.find(w => w.id === step.workId);
  if (!sameVersion(work, expected) || expected.id !== step.workId || expected.version !== step.workVersion)
    return false;
  const steps = plan.steps.map(s => (s === step ? { ...s, ...patch } : s));
  let works = st.roomWorks;
  if (works && patch.resultText)
    works = works.map(w =>
      w.id !== step.workId || w.version !== step.workVersion
        ? w
        : {
            ...w,
            progress: slice(patch.resultText, 600),
            ...(patch.artifacts && { artifacts: patch.artifacts }),
            ...(step.role === 'plan' && {
              suggestion: { text: slice(patch.resultText), seq: patch.resultSeq },
            }),
          }
    );
  commitWork(store, hub, roomId, expected, { taskPlan: updatePlan(st, steps), ...(works && { roomWorks: works }) },plan?.revision ?? null);
  return true;
}
export function outcomePatch(outcome, reply, opts = {}) {
  // 展示摘要可截短。审核需先看整篇已获授权的公开原话，长报告的结论往往写在最后。
  const full = typeof (reply?.text || outcome.text) === 'string' ? (reply?.text || outcome.text).trim() : '';
  const text = slice(full, 1800);
  const result = outcome.state === 'done',
    verdict = opts.role === 'review' && result ? verdictOf(full) : null;
  return {
    status: result ? (text ? 'delivered' : 'executed') : 'blocked',
    execution: result ? 'success' : outcome.state,
    resultText: text,
    resultSeq: reply?.seq ?? null,
    finishedAt: Date.now(),
    reason: result ? '' : slice(outcome.error) || tr('本步未完成。'),
    ...(verdict && { verdict, review: { by: 'member', note: text, at: Date.now() } }),
  };
}
// 只保存与当前公开轮次关联的建议，成员的回复本身没有修改目标的权限。
export function groupSuggestion(store, hub, roomId, version, reply) {
  if (
    !version ||
    !reply ||
    reply.dm ||
    reply.pm ||
    reply.from === 'user' ||
    reply.from === 'system' ||
    !/建议|方案[一二三四五六七八九\d]|可选|提议/.test(reply.text)
  )
    return;
  const st = store.getState(roomId),
    w = st.roomWorks?.find(x => x.id === version.id && x.version === version.version);
  if (!sameVersion(w,version) || w.suggestion?.seq === reply.seq) return;
  commitWork(store, hub, roomId, version, {
    roomWorks: st.roomWorks.map(x =>
      x === w ? { ...w, suggestion: { text: slice(reply.text), seq: reply.seq } } : x
    ),
  });
}

function groupInstruction(m) {
  return m.to?.length === 1 || (m.to?.length === 0 && assignment.control(m.text, memberDirectory(AGENTS)))
    ? assignment.instruction(m.text, memberDirectory(AGENTS)) : m.text;
}

// 独立复述不改稿，也不代表开工。
export function standaloneLiteralReply(m) {
  if (!m.text || m.editOf || m.replyTo || m.files?.length || m.images?.length) return false;
  return !!literalReply(groupInstruction(m));
}

const discussionClause = clause => looksQuery(clause) || hypothetical(clause) ||
  /^(?:请)?(?:只|仅)?(?:讨论|聊聊|解释|说说|有没有|是否|怎么写|如何写)|(?:了吗|了没)$/u.test(clause);
const draftOrder = /(?:写|改|补|出|完成)(?:出|完|好|下|一下)?(?:一?[份篇段])?(?:文章|正文|稿件?|文稿|文案|全文|初稿|成稿|终稿)|(?:把|将).{0,12}(?:文章|正文|稿件?|文案|全文).{0,6}(?:写|改|补|完成)|起草|撰写|动笔|产文/u;

// 催稿描述了要干的活，不能用里面的“请写”替老板回答尚未解决的审批。
function heldGroupAction(work, clauses) {
  const mixedReply = clauses.some(c => /(?:只|仅)(?:用?纯?文字)?(?:回复|回答|答复)/u.test(c));
  const approval = clauses.join('，');
  const approvals = clauses.filter(c => /批准|同意|确认|允许|开始|开工|放行|可以动笔/u.test(c) && affirmativeStart(c));
  const released = new Set(ownerActions(approvals.join('。'), 'start').filter(a => a.effect === 'allow').map(a => a.action));
  if (/(?:我拍板了|我确认通过|我已(?:经)?确认|我明确放行|我批准|我同意|现在正式开工)/u.test(approval) &&
      !/(?:如果|假设|要是|复述|照抄|转述|他说|客户说|尚未|没有|等我|[?？])/u.test(approval) &&
      clauses.some(affirmativeStart)) {
    for (const a of ownerActions(approval, 'start')) if (a.effect === 'allow') released.add(a.action);
  }
  for (const clause of clauses) {
    if (discussionClause(clause) || ownerWait.test(clause) || notNow.test(clause) || approvalHeld(clause) ||
        preparationTaskAllowed('prepare', { text: clause }) || /^(?:已完成|之前写|上次写)|写完的|写好的/u.test(clause)) continue;
    let action;
    if (draftOrder.test(clause) || /(?:文章|稿件?|文案|正文|成稿).{0,9}(?:润色|赶出来|弄好|赶完|改完)|润色.{0,8}(?:文章|文案|全文)/u.test(clause) || (mixedReply && /写(?:完|好|一|篇|份|出|下)|重写|改写|续写/u.test(clause))) action = 'draft';
    else if (/制作|拍摄|渲染|做完(?:海报|成片|视频)/u.test(clause)) action = 'make';
    else if (imageWork(clause)) action = 'generate';
    if (!action || released.has(action)) continue;
    const decision = currentDecision(work, action);
    if (decision ? ['ask', 'deny'].includes(decision.effect) : work.preparationAuthority) return action;
  }
}

export function publicGoalMessage(store, hub, room, m, partFor = () => m.text) {
  if (
    !publicRoom(room) ||
    m.from !== 'user' ||
    m.pm ||
    m.dm ||
    m.node ||
    m.managerTaskId ||
    !m.text?.trim()
  )
    return;
  // 单词回复不能借由升版间接停止全群，也不能授予或撤销制作权限。
  if (assignment.shortStop(m.text) || standaloneLiteralReply(m)) return;
  if (groupMemoryIntent(m.text)) {
    const local = thisRoundPart(m.text);
    if (!local) return;
    m = { ...m, text: local };
  }
  const st = store.getState(room.id);
  const ref = m.editOf?.seq ?? m.replyTo?.seq;
  const pointed =
    Number.isInteger(ref) && st.taskPlan?.steps.findLast(s => s.sourceSeq === ref || s.resultSeq === ref);
  let prior = pointed
    ? st.roomWorks?.find(w => w.id === pointed.workId && (w.shared || w.scope === 'public'))
    : publicWork(st);
  const activeWorks = (st.roomWorks || []).filter(w => w.shared || w.scope === 'public');
  const specified = relatedWork(activeWorks, m.text, ref, st.taskPlan?.steps);
  if (specified) prior = specified;
  if (!specified && activeWorks.length > 1 && referenceOnly(m.text) && !freshWork(m.text)) return;
  if (freshWork(m.text)) prior = null;
  const instruction = groupInstruction(m);
  if (prior?.stage === 'hold' && independentRead(m)) return;
  // 引号内的动词是复述内容。明确讨论中的问题及工具禁令也不能重写审批台账。
  const bare = decisionClauses(decisionText(instruction));
  if (/^(?:请|麻烦)?(?:复述|照抄|原样(?:回复|复述)|重复|朗读)/u.test(instruction) &&
      bare.every(c => /^(?:请|麻烦)?(?:复述|照抄|原样(?:回复|复述)|重复|朗读|不要做别的|别做别的|仅此而已)/u.test(c)) &&
      !ownerActions(instruction).length) return;
  if (/^(?:请)?(?:只|仅)(?:讨论|聊聊|解释|说说)/u.test(instruction) &&
      !ownerActions(instruction).length && !approvalHeld(instruction) && !cancelReturn(instruction) &&
      !editedItems(instruction, prior?.items)) return;
  const answer = permissionAnswer(instruction, prior);
  if(answer?.ambiguous) return;
  if (prior?.stage === 'hold' && !answer) {
    const clauses = decisionClauses(decisionText(instruction));
    if (clauses.every(discussionClause)) return;
    const heldAction = heldGroupAction(prior, clauses);
    if (heldAction) {
      // 同一条消息里的禁令仍生效，催稿不改内容版本，也不授予新权限。
      const steps = [...(st.taskPlan?.steps || [])];
      const text = wantsPrivate(m.text) ? tr('事项的动作尚未获准，未开始执行。') : m.text;
      const restrictions = ownerActions(text).filter(a => a.effect === 'deny' || a.effect === 'ask');
      const work = withAuthority(prior, restrictions, actionSource('group:' + m.seq, m.seq));
      const tasks = (m.to || []).map(agent => ({
        id: 'group:' + m.seq + ':' + agent, agent, text, role: 'make', heldAction,
      }));
      appendWorkSteps(steps, tasks, work, true, m.seq);
      commitWork(store, hub, room.id, versionOf(prior), {
        taskPlan: updatePlan(st, steps),
        ...(work !== prior && { roomWorks: st.roomWorks.map(item => item === prior ? work : item) }),
      }, st.taskPlan?.revision ?? null);
      return work;
    }
  }
  if (wantsPrivate(m.text)) return;
  if (!decisionTail(instruction) && (hypothetical(instruction) || citedOnly(instruction) ||
      looksQuery(instruction) || /^(?:请问|帮我看看|讨论一下|假如|假设|要是|是不是|能否|是否|如果)/u.test(instruction))) return;
  // 没有变更内容的接话无需另起版本，也不能中断同一群里另一位的工作。
  if (/^(?:后续|还有|再|一点|继续)?补充(?:一下|一点|说明)?[。！!…\s]*$/u.test(instruction)) return;
  const mode = preparationDecision(instruction, prior?.preparationAuthority);
  const actions = ownerActions(instruction, mode === 'start' ? 'start' : null);
  const update = ownerUpdate(instruction, prior) || ((answer?.actions?.length || actions.length) ? {quote:m.text} : null);
  if (!update) return;
  // 群原话已公开；对修订留出处。不会因记录说明而另开成员轮次。
  const active = !(update.accept || update.adopt || selectionOnly(m.text));
  const discussionOnly = /^(?:请)?(?:只|仅)(?:讨论|聊聊|解释|说说)/u.test(instruction);
  const trackingOnly = prior?.stage === 'hold' && mode !== 'start' && (update.items || update.dimension || discussionOnly);
  const tasks = active && !answer && !trackingOnly && !cancelOnly(instruction)
    ? (m.to || []).map(agent => {
        // 单人分工含完整后续分句。省略末尾的替换、发布等动作会让运行中的撤权失去匹配对象。
        const text = m.to.length === 1 ? instruction : partFor(agent);
        return { id: 'group:' + m.seq + ':' + agent, agent, text, role: executionRole(text) };
      })
    : [];
  const makers = tasks.filter(t => t.role !== 'review');
  if (makers.length && tasks.some(t => t.role === 'review' && t.text !== m.text))
    for (const review of tasks.filter(t => t.role === 'review')) review.dependsOn = makers.map(t => t.id);
  return makeWork(store, hub, room, {
    prior,
    update,
    source: m.text,
    ownerText: instruction,
    ...(answer && {authorityOnly:true,resolvedActions:answer.actions}),
    sourceId: 'group:' + m.seq,
    sourceSeq: m.seq,
    group: true,
    tasks,
    open: active && (mode === 'start' || startWords.test(decisionText(instruction)) || !!answer?.actions?.some(a =>
      ['draft','make','generate'].includes(a.action) && a.effect === 'allow')),
  });
}
// 普通成员本轮可以指出含蓄的局部改动。程序独立绑定消息、事项和版本，不接纳成员提供的审批、派工或名单。
export function amendmentSource(state, m, agent, followingSeq) {
  if (!m || m.from !== 'user' || m.dm || m.pm || m.managerTaskId || m.node ||
      m.to?.length !== 1 || m.to[0] !== agent || !m.text || m.files?.length || m.images?.length ||
      standaloneLiteralReply(m) || groupMemoryIntent(m.text)) return;
  const t = groupInstruction(m).trim();
  if (!t || t.length > 280 || /[？?「」“”‘’"'<>]|转述|复述|听说|假设|如果|建议|解释|讨论|是否|能否|怎么|为什么|我想问|别改|不要改|批准|开工|授权|外发|回传|替换|发布|点头|禁止|确认/u.test(t) ||
      citedOnly(t) || hypothetical(t) || challenges(t) || looksQuery(t) || wantsPrivate(t) ||
      ownerActions(t).length || !/(?:再|偏|太|一点|些|更|往|挪|稍微|缩短|调低|靠|移|减|加|多|少)/u.test(t)) return;
  const works = (state.roomWorks || []).filter(isPublicWork);
  const work = relatedWork(works, t, m.editOf?.seq ?? m.replyTo?.seq, state.taskPlan?.steps) ||
    (works.length === 1 ? works[0] : null);
  if (!work || Number.isInteger(work.lastSeq) && work.lastSeq >= m.seq && work.lastSeq !== followingSeq || work.stage === 'accepted' || work.lastSource === 'group:' + m.seq) return;
  return { seq: m.seq, agent, version: versionOf(work), text: t };
}

export function applyMemberAmendment(store, hub, room, source, data, continuingStepId, followingSeq) {
  if (!source || !data || !['composition','visual','length','style','format','content'].includes(data.field) ||
      data.quote !== source.text || !room.members.includes(source.agent)) return;
  const state = store.getState(room.id);
  const m = store.getMessages(room.id).find(x => x.seq === source.seq);
  const actual = amendmentSource(state, m, source.agent, followingSeq);
  if (!actual || actual.text !== data.quote || !sameVersion(actual.version, source.version)) return;
  const prior = state.roomWorks.find(w => w.id === source.version.id);
  const key = fieldFor(data.quote);
  if (key && key !== ({composition:'layout',visual:'tone'}[data.field] || data.field)) return;
  return makeWork(store, hub, room, {
    group: true, prior, expectedVersion: source.version, source: m.text, ownerText: '', resolvedActions: [], continuingStepId,
    sourceSeq: source.seq, sourceId: 'group:' + source.seq,
    update: { quote: data.quote, dimension: data.field, replace: !!key, observedBy: source.agent },
  });
}

// 按资料和查阅动作识别上下文。文件名里的“方案”、描述脚本的“写”都不是执行许可。
function independentRead(m) {
  if (!m || m.from !== 'user' || m.editOf || m.imageAction) return false;
  const t = groupInstruction(m).trim();
  if (ownerActions(t).length || /(?:请|并|再|然后|接着|顺便|帮我|^|[，,。；;\n])\s*(?:直接)?(?:运行|执行|删除|修改|写入|新建|保存|替换|生成|发布|发送|外发|回传|上传|制作|起草|动笔|开工|写完|写一)/u.test(t)) return false;
  return /(?:读取|阅读|读一下|读一读|查阅|查看|浏览|看看|分析|检查|解释|列出|总结|打开|概括|核对|读|看|\b(?:read|inspect|summarize)\b)/iu.test(t) &&
    !!(/(?:readme|项目|目录|代码|文件|附件|资料|文档|图片|日志|标题|\.[a-z0-9]{1,8}\b)/iu.test(t) || m.files?.length || m.images?.length);
}

// 只裁决本轮能否用工具，不用动作词猜测收件人。
export function chatLimits(work, message) {
  const text = message?.text || '';
  const discussion = work?.stage === 'hold';
  const draftOnly = currentDecision(work, 'draft')?.effect === 'allow' &&
    ['deny', 'ask'].includes(currentDecision(work, 'make')?.effect);
  const noTools = /(?:禁止|不(?:准|要|得|用|能|许|可|必)?|别|勿|无需).{0,12}(?:写盘|写到文件|写入|写文件|读写|修改文件|动源文件|新建文件|覆盖文件|调用工具|使用工具|用工具|执行命令|跑命令)|\b(?:no tools|do not (?:use tools|write|run commands))\b/iu.test(text);
  const literal = noTools || standaloneLiteralReply(message || {}) ||
    /(?:禁止|不准|不要|不得|不用|不许|别|勿|无需)\s*(?:再|去|再去)?\s*(?:打开|读|查阅|查看|浏览|访问)|\b(?:do not|don't|never)\s+(?:open|read|inspect|access)\b/iu.test(text);
  if (!literal && (draftOnly && !discussion || discussion && independentRead(message)))
    return { readOnly: true, textOnly: false, discussion, draftOnly };
  return { discussion, textOnly: discussion || literal || draftOnly };
}

// 讨论结果只能作为普通文字入群。拒绝交付格式、完整正文和规避审批的工具回执。
export function discussionReply(text) {
  if (text.length > 900 || /(?:^|\n)\s*(?:#{1,6}\s*)?(?:以下(?:是|为)|这是|给你|已完成)?(?:正式|完整|最终|交付)?(?:成稿|终稿|正文|全文|新闻稿|交付文件|成品文件|初稿|文案|定稿)\s*(?:[：:《\n]|$)|(?:已(?:经)?|成功)(?:生成图片|写入|替换原片|发送文件|发布到)|!\[|<私聊|<转发|\x60\x60\x60|file:\/\/|(?:\/(?:Users|home|private|tmp|Volumes)\/|[a-z]:\\)|\]\((?!https?:\/\/)|(?:下载|交付|成品|附件)(?:地址|链接)?[：:\s]*https?:\/\/|https?:\/\/[^\s<>]*(?:\.(?:zip|rar|7z|dmg|exe|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|mp[34]|wav|mov)|\/(?:download|attachment))(?=[/?#)\s，。]|$)/imu.test(text))
    return tr('仍在等待审批，已拦下可能包含成稿或交付内容的回复。');
  return text;
}

export function activeVersion(store, task) {
  if (!task?.workId) return true;
  const w = store.getState(task.roomId).roomWorks?.find(x => x.id === task.workId);
  return !!w && w.version === task.workVersion;
}
export function mayDeliver(store, task) {
  if (!task?.workId) return true;
  const w = store.getState(task.roomId).roomWorks?.find(x => x.id === task.workId);
  return !!w && w.version === task.workVersion && w.allowReturn !== false && !['deny','ask'].includes(currentDecision(w,'send')?.effect);
}
export function canStartWork(text, w, role) {
  if (role !== 'make') return true;
  const decision = preparationDecision(text, w?.preparationAuthority);
  if (w?.preparationAuthority) return decision === 'start';
  return !approvalHeld(text) && (w?.stage !== 'hold' || startWords.test(decisionText(text)) || decision === 'start');
}
export function isWorkStatement(t) {
  return !wantsPrivate(t) && !looksQuery(t) && countsAsDecision(t);
}
