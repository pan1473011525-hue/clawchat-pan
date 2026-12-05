import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachmentPath, readAttachment, readChatImage } from './attachments.js';
import { rasterFormat } from './codex-image.js';
import { publicPart } from './private-reply.js';
import { verifiedReuse } from './manager-reuse.js';
import { DATA_DIR } from './store.js';
import { workspaceRoots } from './workspaces.js';
import localLinks from '../public/local-links.cjs';

const FORMATS = {
  image: { extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'], words: /图片|照片|截图|封面|海报|图|\b(?:images?|photos?|pictures?|covers?|posters?)\b/i },
  video: { extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'], words: /视频|短片|成片|\b(?:videos?|clips?)\b/i },
  audio: { extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'], words: /音频|录音文件|\baudio\b/i },
  pdf: { extensions: ['pdf'], words: /\bpdf\b/i },
  word: { extensions: ['doc', 'docx'], words: /\b(?:word|doc)\b/i },
  excel: { extensions: ['xls', 'xlsx'], words: /表格|\b(?:excel|xls)\b/i },
  slides: { extensions: ['ppt', 'pptx'], words: /幻灯片|演示文稿|\b(?:powerpoint|ppt)\b/i },
  archive: { extensions: ['zip'], words: /压缩包|\barchive\b/i },
};
const groups = Object.entries(FORMATS);
const extensionGroups = new Map(groups.flatMap(([group, { extensions }]) => extensions.map((ext) => [ext, group])));
const documentGroups = new Set(['pdf', 'word', 'excel', 'slides']);
const officeAliases = new Set(['doc', 'xls', 'ppt']);
const commandGroups = { 图: 'image', 图片: 'image', 视频: 'video', 音频: 'audio' };
const quotedPaths = /`[^`\n]+`|"[^"\n]+"|「[^」\n]+」|“[^”\n]+”|<[^>\n]+>/g;
const directive = /^(?:(?:请|麻烦(?:你)?|帮我|能不能|可以|你|再)\s*)*(?:把|将|给我|发给我|发我|回传|发送)?\s*$/;
const sendToOwner = /(?:(?:发|传)(?:送|回)?(?:原文件|文件|附件|成品)?(?:给我|到(?:我的?)?微信|过来|回来)|发我|给我|回传(?:给我)?)(?:一下|看看|看一下|吧|可以吗|好吗)?$/;
const assignedSendToOwner = /(?:(?:发|传)(?:送|回)?(?:原文件|文件|附件|成品)?(?:给我|到(?:我的?)?微信|过来|回来)|发我|回传给我)(?:一下|看看|看一下|吧|可以吗|好吗)?$/;
const plannerFormats = { image: '图片', video: '视频', file: '附件', pdf: 'PDF', word: 'Word', excel: 'Excel', ppt: 'PPT', zip: 'ZIP', audio: '音频' };
const forbiddenSend = /(?:别|不要|不用|无需|不许|先不)[^，。！？,;\n]{0,8}(?:发|传)|(?:已经|是否|有没有)\s*(?:发|回传|传)|(?:进度|状态|情况)(?:汇总)?发给我/;
const mediaDetails = /(?:内容|文字|标题|文件名|路径|链接|网址|地址|大小|尺寸|分辨率|摘要|简介|要点|页数|进度|状态|情况|说明|结论|总结|描述|解释)(?:汇总)?(?:\s*(?:发给我|回传|即可|就行))?$/;
const MAX_WECHAT_IMAGE_MB = 25;
const MAX_WECHAT_MEDIA_MB = 100;
const mediaOpenFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

const extension = (file) => typeof file === 'string' ? path.extname(file).slice(1).toLowerCase() : '';
export const mediaGroup = (file) => extensionGroups.get(extension(file));
export const deliveryKind = (group) => ['image', 'video'].includes(group) ? group : 'file';
export const mediaMaxMB = (group) => group === 'image' ? MAX_WECHAT_IMAGE_MB : MAX_WECHAT_MEDIA_MB;

export function parseMediaPath(input, link = false) {
  let file = input.trim();
  if (file.startsWith('<') && file.endsWith('>')) file = file.slice(1, -1);
  try {
    if (/^file:\/\//i.test(file)) file = fileURLToPath(file);
    else if (link) file = decodeURI(file);
  } catch { return null; }
  if (/^~[/\\]/.test(file)) file = path.join(os.homedir(), file.slice(2));
  const { root } = path.parse(file);
  const parts = file.slice(root.length).split(process.platform === 'win32' ? /[/\\]/ : '/');
  if (!mediaGroup(file) || file.length > 4096 || /[\x00-\x1f\x7f]/.test(file)
    || !path.isAbsolute(file) && /^[a-z][a-z\d+.-]*:/i.test(file)
    || parts.some((part) => part === '..' || part.includes(':'))) return null;
  return file;
}

export function directMediaRequest(text) {
  const match = /^(?:(?:发|发送)(图|图片|文件|视频|音频)|send (image|file|video|audio))[ \t]+(.+)$/i.exec(text);
  if (!match) return null;
  const filename = match[3].trim().replace(/^(?:`(.*)`|"(.*)"|「(.*)」|“(.*)”)$/, (_, code, quoted, corner, curly) => code ?? quoted ?? corner ?? curly);
  const group = match[1] ? commandGroups[match[1]] : match[2].toLowerCase();
  return { filename, group: group === 'file' ? undefined : group };
}

export function mediaSendRequested(text, roomName, inContext = false) {
  if (forbiddenSend.test(text) || /(?:怎么|如何|怎样)[^\n。！？，,]{0,12}(?:发|回传)/.test(text)) return false;
  const request = text.replace(/[。！？.!?]+$/, '').replace(/^(?:(?:请|麻烦(?:你)?|帮我|能不能|可以|那(?:就)?|你|再)[，,\s]*)+/, '')
    .replace(/^是(?=把|将)/, '');
  const recipient = /(?:发|传)[^。！？，,；;\n]*?(?:给|至|到)\s*([^。！？，,；;\n]+)$/.exec(request)?.[1];
  const englishRecipient = /\b(?:send|forward)\b[\s\S]*\bto[ \t]+([^\r\n]+)$/i.exec(request)?.[1].trim();
  if ((recipient && !/^(?:微信(?:上)?(?:吧|一下)?$|我的?微信|我(?!的|们|方|同事|设计师|朋友|客户|团队|群))/.test(recipient))
    || (englishRecipient && !/^(?:me|my wechat)\b(?!\s+(?:and|or)\b)/i.test(englishRecipient))) return false;
  if (mediaDetails.test(request)
    || mediaDetails.test(request.replace(sendToOwner, '').trimEnd().replace(/(?:也|都|一起|一并|分别)\s*$/, ''))
    || /\b(?:summary|description|contents?|name|size|path|link|url)\s+(?:of|for|from|to)\b/i.test(request)) return false;
  const subject = request.replace(/^(?:在|去)?\s*[「『“"]?/, '');
  const startsWithRoom = roomName && subject.startsWith(roomName);
  const endsWithSend = sendToOwner.test(request);
  return /^(?:回传|发给我|发我|给我|发(?:图|文件|文档|视频|音频|(?:一)?张|一下|封面)|发(?=这|刚|最新|最近|横版|竖版)|发送|传给我)(?!的|了|过)/.test(request)
    || (endsWithSend && (startsWithRoom || inContext || /^(?:把|将|从)/.test(request)))
    || /^(?:(?:please|can you|could you|would you)\s+)*(?:send|forward)\b/i.test(request);
}

function mediaFilter(text) {
  const formats = new Set([...text.toLowerCase().matchAll(/(\.?)([a-z][a-z0-9]*)/g)]
    .filter(([, dot, ext]) => extensionGroups.has(ext) && (dot || !officeAliases.has(ext))).map(([, , ext]) => ext));
  if (formats.size) {
    const selectedGroups = new Set([...formats].map((ext) => extensionGroups.get(ext)));
    return selectedGroups.size === 1 ? (name) => formats.has(extension(name)) : null;
  }
  const selected = groups.filter(([, { words }]) => words.test(text));
  if (selected.length > 1) return null;
  if (selected.length === 1) return (name) => mediaGroup(name) === selected[0][0];
  if (/文档|\bdocuments?\b/i.test(text)) return (name) => documentGroups.has(mediaGroup(name));
  if (/文件|附件|\b(?:files?|attachments?)\b/i.test(text)) return (name) => !!mediaGroup(name) && deliveryKind(mediaGroup(name)) === 'file';
  return null;
}

// 一条消息既可指定参考素材，也可授权制作完成后回传。
export function productionReturn(text) {
  const t=text.trim().replace(/[。！？.!?]+$/, '');
  if (!assignedSendToOwner.test(t) || forbiddenSend.test(t) || /(?:发给我了吗|发我了吗|发给我了没|链接发给我)/.test(t) || /(?:怎么|如何|能否介绍|是否已经).*(?:发我|发给我)$/.test(t)) return false;
  const prep=/(?:生成|制作|生图|出图|画|重做|打包|导出|整理|做好)/g;
  return [...t.matchAll(prep)].some(m=>{
    const before=t.slice(0,m.index), after=t.slice(m.index+m[0].length);
    // 请求取回已经做好的图片时，制作动词描述的是过去的动作。
    if (/(?:已(?:经)?|刚(?:刚)?|之前|上次|不要|别|不用|无需|没让|不再)(?:再)?\s*$/.test(before)
      || /^(?:过|好|出来|完毕|完成|完|了)?的/.test(after)) return false;
    return /(?:直接让|让|叫|安排|交给|请|帮我|麻烦|自己|重新|开始|继续|再|去|先|重做|按.{0,55})[^。！？\n]{0,65}$/.test(before)
      || /^(?:完(?:成|毕)?|好)(?:了)?(?:后|再|之后)/.test(after) || /^(?:请)?(?:生成|制作|打包|整理|导出|重做|画|生图|出图)/.test(t);
  });
}

export function assignedMediaRequest(text, suggestedFormat) {
  const request = text.trim().replace(/[。！？.!?]+$/, '');
  const send = assignedSendToOwner.exec(request);
  const lastClause = request.split(/[，,；;。\n]/).at(-1);
  if (!send || forbiddenSend.test(lastClause)) return null;
  const making = productionReturn(request);
  const explicitAssignment = /^(?:(?:请|麻烦(?:你)?|帮我|你|先|可不可以|可以|直接)\s*)*(?:让|叫|派|安排|交给|找)/.test(request);
  const plannedHint = Object.hasOwn(plannerFormats, suggestedFormat) ? plannerFormats[suggestedFormat] : '';
  if (!explicitAssignment && !plannedHint && !making) return null;
  const task = request.slice(0, send.index)
    .replace(/(?:[，、,；;\s]|然后|之后|以后|完成后|做完后|后|你|再|由你|总管|最后|并)+$/, '');
  if (mediaDetails.test(task)) return null;

  const prepare = [...task.matchAll(/(?:打包|压缩)(?:成|为)?|(?:导出|输出|另存|保存|整理|打成)(?:为|成)?|生成|制作|转成|转为|做成|收成/g)].at(-1);
  if (!explicitAssignment) {
    if (!prepare) return null;
    const preceding = task.slice(Math.max(0, prepare.index - 8), prepare.index);
    const following = task.slice(prepare.index + prepare[0].length).trimStart();
    if (/(?:已(?:经)?|刚(?:刚)?|别|不要|不用)\s*$/.test(preceding) || following.startsWith('的')) return null;
  }
  const output = prepare ? task.slice(prepare.index + prepare[0].length).trim() : task;
  const quoted = [...output.matchAll(quotedPaths)].at(-1)?.[0];
  const filename = parseMediaPath(quoted ? quoted.slice(1, -1) : prepare ? output.replace(/^(?:一个|一份|名为|叫|把|将)\s*/, '') : '');
  const archive = !!prepare && /^(?:打包|压缩|打成)/.test(prepare[0]);
  if (archive && !filename && /\b(?:rar|7z|tar|gz)\b/i.test(output)) return null;
  const directHint = filename ? path.basename(filename) : archive ? 'ZIP' : output;
  const hint = mediaFilter(directHint) ? directHint : plannedHint || (making && mediaFilter(lastClause) ? lastClause : '');
  if (!hint) return null;
  const images = imageBatchQuery(output);
  return {
    hint, ...(filename && { filename: path.basename(filename) }),
    multiple: (asksForMultipleMedia(output) || !!images?.multiple) && (!archive || /zip|压缩包/i.test(output)),
    ...(!archive && !filename && images?.multiple && { images }),
  };
}

export function recentMediaQuery(description) {
  if (!/(?:最新|最近|最后一[张份个段部]|刚.{0,4}(?:发|做|出|生成|上传)|\b(?:latest|last|most recent)\b)/i.test(description)) return null;
  const matches = mediaFilter(description);
  return matches ? { matches, agentOnly: /(?:生成|出图|\bgenerated\b)/i.test(description) } : null;
}

const imageSubjects = { cover: /封面|\bcovers?\b/i, poster: /海报|\bposters?\b/i, scene: /场景[图照]|\bscene (?:images?|stills?)\b/i };
const generatedWords = /生成|出图|刚(?:刚)?(?:做|出的)|\bgenerated\b/i;
const imageRound = /(?:最新|最近|上|这|那|刚才(?:这|那)?|刚(?:刚)?(?:生成|做|出))(?:的)?(?:一)?[轮批组套]|\b(?:this|last|latest)\s+(?:round|batch|set)\b/i;
const pluralImages = /所有|全部|全套|全都|整(?:组|批|套)|一并|(?:都|一起|同时|分别|逐张)\s*(?:给我|发|回传)|\b(?:all|both|several|multiple)\b/i;
const imageNumbers = '零一二三四五六七八九';

function imageQuantity(text) {
  const match = /(?<!第)([一二两三四五六七八九十\d]+)\s*(?:[张幅]|个(?=\s*(?:横竖|横版|竖版|不同的)?\s*(?:图片|图|封面|海报|素材|资产)))/.exec(text);
  if (match) {
    const digits = match[1];
    if (/^\d+$/.test(digits)) return Number(digits);
    const parts = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(digits);
    const value = (digit) => imageNumbers.indexOf(digit === '两' ? '二' : digit);
    if (parts) return (parts[1] ? value(parts[1]) : 1) * 10 + (parts[2] ? value(parts[2]) : 0);
    if (digits.length === 1) return value(digits);
  }
  const english = /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:latest\s+)?(?:images?|pictures?|photos?|covers?|posters?)\b/i.exec(text)?.[1];
  return english ? (Number(english) || 'one two three four five six seven eight nine ten'.split(' ').indexOf(english.toLowerCase()) + 1) : 0;
}

function imageOrientations(text) {
  const variants = new Set();
  if (/横\s*(?:版|屏|图|向|竖)|一横|landscape/i.test(text)) variants.add('landscape');
  if (/竖\s*(?:版|屏|图|向|横)|一竖|横\s*竖|portrait/i.test(text)) variants.add('portrait');
  if (/竖\s*横/.test(text)) variants.add('landscape');
  for (const [, w, h] of text.matchAll(/(?<!\d)(\d{1,4})\s*[:：×x]\s*(\d{1,4})(?!\d)/gi)) {
    if (+w && +h && +w !== +h) variants.add(+w > +h ? 'landscape' : 'portrait');
  }
  return [...variants];
}

export function imageBatchQuery(description) {
  const text = description.normalize('NFKC');
  if (/(?:十六|16)\s*(?:宫格|格)|4\s*[x×*]\s*4/i.test(text)
    && /(?:上一轮|已有|之前|现成|刚才|做好的)/.test(text) && /回传|发给我|发我|重发/.test(text)
    && !/(?:重新|帮我|再)(?:生成|制作|画)/.test(text)) {
    return { grid: true, formats: FORMATS.image.extensions, count: 1, orientations: [], agentOnly: true };
  }
  const matches = mediaFilter(text);
  const formats = matches ? FORMATS.image.extensions.filter((ext) => matches('image.' + ext)) : [];
  if (!formats.length || /(?:第[一二两三四五六七八九十\d]+[张幅]|\b(?:first|second|third) image\b)/i.test(text)) return null;
  const subjects = Object.keys(imageSubjects).filter((key) => imageSubjects[key].test(text));
  const subject = subjects.length === 1 ? subjects[0] : '';
  const orientations = imageOrientations(text);
  const count = imageQuantity(text) || (/(?:那|这)(?:一)?张|\bthe (?:latest|last) (?:image|photo|picture|cover)\b/i.test(text) ? 1 : 0);
  const either = orientations.length > 1 && /(?:横|竖)[版屏向图]?(?:的)?\s*或(?:者)?\s*(?:横|竖)|任选|都行|任[一意]|\beither\b|\b(?:landscape or portrait|portrait or landscape)\b/i.test(text);
  const wanted = either ? count || 1 : count === 1 && orientations.length > 1 ? orientations.length : count;
  const all = pluralImages.test(text);
  const round = imageRound.test(text);
  const whole = wanted !== 1 && (round || all);
  const multiple = wanted > 1 || (!either && orientations.length > 1) || whole;
  if (!multiple && !subject && !orientations.length && !round) return null;
  return {
    formats, subject, orientations, either, count: wanted, round, whole, all, multiple, agentOnly: generatedWords.test(text) || round,
    delivered: /交付|定稿|最终|成品|\b(?:delivered|final)\b/i.test(text),
    last: /(?:最新|最近|最后)(?:的)?\s*[一二两三四五六七八九十\d]+[张幅]|\b(?:latest|last)\s+\d+\s+/i.test(text),
    latest: /最新|最后|\blatest\b/i.test(text),
  };
}

export function imageSendFollowUp(text) {
  const request = text.normalize('NFKC').replace(/[。！？.!?]+$/, '')
    .replace(/^(?:(?:那(?:就)?|好(?:的)?|行|可以|嗯|是|你|就|麻烦(?:你)?|请|帮我|给我)[,\s]*)+/, '');
  const mode = /^(?:(?:把|将)?(?:这|那|刚才(?:这|那)?)[一二两三四五六七八九十\d]*(?:张|组|批|轮|套|个)(?:图|图片|封面|原图)?\s*)?(?:(?:分开|分(?:成)?[一二两三四五六七八九十\d]+[次批]|一张一张|一张张|逐张|直接|都|全部|整批|一起|按顺序|接着|继续|剩下的|再)\s*)*(?:回传|传|发|发送|发图|重发|重新发)(?:给我|过来|回来|原图|给我原图)?(?:一下|一次|一遍|吧)*$/;
  return mode.test(request) ? { resend: /重(?:新)?发|再(?:发|传|发送|回传)|(?:一次|一遍)$/.test(request) } : null;
}

export function asksForMultipleMedia(text) {
  const description = text.replace(quotedPaths, ' ');
  return /所有|全部|全都|一并|(?:都|一起|同时)\s*(?:发|发送|回传|传给)|\b(?:all|both|several|multiple)\b/i.test(description)
    || /(?:[两二三四五六七八九十百][一二三四五六七八九十百]*|[2-9]|[1-9]\d+)\s*[张份个段部]/.test(description)
    || /\b(?:two|three|four|five|[2-9]|[1-9]\d+)\s+(?:latest\s+)?(?:images|photos|pictures|files|videos|clips|documents)\b/i.test(description);
}

export function includesFilename(text) {
  return /[\p{L}\p{N}_)）]\.[a-z][a-z0-9]{0,9}(?![a-z0-9])/iu.test(text)
    || [...text.matchAll(quotedPaths)].some(([literal]) => parseMediaPath(literal.slice(1, -1)));
}

export function matchingMediaPath(text, input, roomName) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const value = input.trim();
  const file = parseMediaPath(value);
  if (!file) return null;
  const separators = /[\s`"'“”‘’「」『』《》<>〔〕，。；：！？,;:!?()（）]/;
  // 引号内的文字是一个完整文件名，不能从中截取后半段去找另一个文件。
  const searchable = text.replace(quotedPaths, (literal) => literal === value || literal.slice(1, -1).trim() === value
    ? literal : ' '.repeat(literal.length));
  for (let index = searchable.indexOf(value); index !== -1; index = searchable.indexOf(value, index + value.length)) {
    const prefix = text.slice(0, index);
    const before = index ? text[index - 1] : '';
    const after = text[index + value.length];
    const followsRoomName = roomName && prefix.endsWith(roomName + '的') && directive.test(prefix.slice(0, -roomName.length - 1));
    if ((!before || separators.test(before) || directive.test(prefix) || followsRoomName)
      && (!after || separators.test(after) || /^(?:发|传|回传)/.test(text.slice(index + value.length)))) return file;
  }
  return null;
}

// 先匹配一份实际附件的完整名称，再判断句子的其余部分是否只在指定群取件给本人。
// 文件名内部可以含空格、标点或人名，不能把里面的字当作收件人，也不能截取文件名后半段。
const literalPairs = [['「','」'],['“','”'],['『','』'],['《','》'],['【','】'],['"','"'],["'","'"],['`','`']];
function removeLiteral(text, value) {
  const quoted = literalPairs.map(([a,b]) => a + value + b).find(s => text.includes(s));
  return text.replace(quoted || value, ' ');
}
export function singleNamedFileRequest(text, roomName, name, standalone=false) {
  if (!name || !text.includes(name)) return false;
  // 限定“只发 X、别发 Y”的排除条款不能扩大授权。禁止发送本件或整批的命令必须保留。
  const clauses=text.split(/[，,。；;\n]/).map(x=>x.trim()).filter(Boolean);
  if(!standalone&&clauses.length>1&&!/[?？]|(?:他说|她说|对方说|同事说|引用|假如|如果|是否|难道|转述)/.test(text)){
    // 先定位真正要求发送哪一件的分句。其余已收到/已有的事实不授予发件权限。
    const requests=clauses.filter(c=>c.includes(name)&&singleNamedFileRequest(c,roomName,name,true));
    if(requests.length===1){
      const rest=clauses.filter(c=>c!==requests[0]);
      const fact=c=>!c.includes(name)&&(
        /^(?:我(?:这边|手上|手头|这里)?|我们)?(?:已经|之前就|早就|早已|刚刚|先前已|手头已|本地已)(?:经)?(?:有|收到|拿到|保存|下载|留着|存过|归档|收过)/.test(c)
        ||/(?:我(?:这边|手上|这里)?(?:已经|早就|早已)?(?:有|收到|拿到|存好)|(?:已经|早已|早就)(?:收到|有了|备份|保存|下载|归档)|(?:已有|在我手上|我这里(?:已)?有|我手里(?:已)?有|手头(?:已)?有))/.test(c));
      const noWork=c=>/^(?:都|也|另外|那份|其余|其他)?(?:无需|不必|不要|不用|别)(?:再|另外|重新)?(?:制作|生成|重做|重制|打包|重新打包|编辑|整理|修改|改动|做|建|压缩|补做)/.test(c);
      const safe=rest.every(c=>(noWork(c)||fact(c)&&!/(?:另|再|并|也|还|请|帮我|仍).{0,8}(?:发送|发给|传给|带上|附上|附带)|(?:给|发|传)(?:给)?(?:我|他|她|[A-Za-z])/.test(c))&&!/改发|不要发|别发|取消|停发|暂停发|停止发/.test(c));
      if(safe)return true;
    }
  }
  if(clauses.length>1){
    const keep=clauses.filter(c=>{
      if(c.includes(name)||/(?:全部|都|任何|本批|这批|这些|所有)(?:先)?(?:不|别|暂停)/.test(c))return true;
      return !(/^(?:(?:其他|其余|别的|额外的|另外的|附带的|剩下的|除此之外).{0,14}(?:不|别|不用|不要|无需)(?:发|传|附|给|带)|(?:请|也|另外|其余)?(?:不要|别|不用|不必|无需)(?:再|同时|另|额外)?(?:发送|回传|附带|附上|附|发|传|捎|带)(?:其他|其余|别的|另外|额外|剩余|任何其他))/.test(c)
        ||includesFilename(c)&&(/^(?:(?:另外|但是|不过|也|请)\s*)*(?:不用|不必|无需|不要|别)(?:再|另外|同时|一起)?(?:发|回传|传|附带|附|带|捎)/.test(c)||/(?:先|暂时|也)?(?:不用|不必|无需|不要|别)(?:再|另外|同时|一起)?(?:发|回传|传|附带|附|带|捎)(?:给我)?[了吧]?$/.test(c)));
    });
    if(keep.length<clauses.length)text=keep.join('，');
  }
  const index=text.indexOf(name), before=text.slice(0,index), after=text.slice(index+name.length);
  const quoted=literalPairs.some(([a,b])=>before.endsWith(a)&&after.startsWith(b));
  if (!quoted && before && !/(?:[\s，,。：:]|的|把|将|名为|叫作|叫做|给我|发我)$/.test(before)) return false;
  if (!quoted && after && !/^(?:[\s，,。！!：:]|转发|发送|回传|发回|传回|发|传|原件|原文件|原样|原封不动|这个|这份)/.test(after)) return false;
  let rest = removeLiteral(text, name);
  if (roomName && rest.includes(roomName)) rest = removeLiteral(rest, roomName);
  rest = rest.replace(/[，,。；;]\s*(?:不用|无需|不必|不要|别)(?:再|重新)?(?:制作|生成|打包|整理|压缩|改动|修改)(?:文件|附件|内容)?[。！!]?$/u, '');
  if (includesFilename(rest) || asksForMultipleMedia(rest) || /[?？]|是否|有没有|难道|莫非|不是|别|不要|不必|无需|不用/.test(rest)) return false;
  if (/^\s*(?:please\s+)?(?:send|forward)\b/i.test(rest)) {
    return /\b(?:to me|to my wechat|send me)\b/i.test(rest)
      && !rest.replace(/\b(?:please|send|forward|the|original|file|attachment|archive|zip|a copy of|from|in|to me|to my wechat|me)\b|[\s,.!]/gi, '');
  }
  const toOwner = /(?:(?:转发|发送|回传|发回|传回|发|传)(?:送|回)?(?:原文件|文件|附件)?(?:给我(?:本人|自己)?|到(?:我的?)?微信|过来|回来)|发我|给我(?:发送|回传|转发|发|传)?)/u;
  if (!toOwner.test(rest)) return false;
  // 剩下的只能描述请求动作、群位置和已有文件。转述、另一个人名或第二个动作不能充当发件授权。
  rest = rest.replace(toOwner, '')
    .replace(/请|麻烦(?:你)?|帮我|帮忙|现在|直接|只要|只需|只用|只把|只|仅|单独|原样|原封不动|一下|一份|一个|一遍|把|将|从|在|去|找出|取回|取出|该群|群(?:聊)?(?:里(?:面|边)?|内|中)?|里(?:面|边)?|中的|的|那(?:一)?[份个]|这(?:一)?[份个]/gu, '')
    .replace(/此前|之前|刚才|最近|最新|最后|刚刚|已经|公开|现有|现成|已有|实际|上传(?:了|过)?|发过|分享(?:过|了)?|提交(?:过|了)?|交付(?:过|了)?|名(?:称)?为|叫作|叫做|作为|原始文件|原文件|原件|原版|附件|文件|压缩包|吧|谢谢|[\s，,。！!：:]/gu, '');
  return !rest;
}

export function namedPublicFile(store, room, text) {
  const messages = store.getMessages(room.id);
  for (let i=messages.length-1; i>=0; i--) {
    const msg=messages[i];
    if (msg.dm || msg.pm || msg.from==='system' || hasPrivateText(msg)) continue;
    for (const entry of msg.files || []) {
      if (typeof entry.name !== 'string' || !mediaGroup(entry.name) || !singleNamedFileRequest(text,room.name,entry.name)) continue;
      const uploads=store.uploadsDir(room.id), file=readAttachment(uploads, entry.id);
      const source=file?.name===entry.name ? { roomId:room.id, name:file.name, file:attachmentPath(fs.realpathSync(uploads),file) } : null;
      return { name:entry.name, source };
    }
  }
  return null;
}

function inside(root, file) {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function visibleChild(root, file) {
  const relative = path.relative(root, file);
  return relative && !path.isAbsolute(relative) && relative.split(path.sep).every((part) => !part.startsWith('.'));
}

export function projectMedia(rooms, filename) {
  const data = fs.realpathSync(DATA_DIR);
  const group = mediaGroup(filename);
  const candidates = new Map();
  for (const room of rooms) {
    for (const root of workspaceRoots(room)) {
      try {
        const base = fs.realpathSync(root);
        const absolute = path.resolve(root, filename);
        if (!visibleChild(root, absolute) && !visibleChild(base, absolute)) continue;
        const file = fs.realpathSync(absolute);
        const sameFormat = group === 'image' ? mediaGroup(file) === group : extension(file) === extension(filename);
        if (!visibleChild(base, file) || !sameFormat
          || (inside(data, file) && !inside(path.join(data, 'projects'), file))) continue;
        // 同一个实体文件可以属于多个获授权的群，回传时绑定本次选中的群。
        if (!candidates.has(file) && fs.statSync(file).isFile()) {
          candidates.set(file, { file, name: path.basename(filename), roomId: room.id });
        }
      } catch {}
    }
  }
  return [...candidates.values()];
}

function replyMediaPaths(text) {
  return [...text.matchAll(/\[[^\]\n]+\]\((<[^>\n]+>|[^)\n]+)\)|`([^`\n]+)`|〔图片：([^〕\n]+)〕/g)]
    .map((match) => parseMediaPath(match[1] || match[2] || match[3], !!match[1])).filter(Boolean);
}

export function assignedMediaSources(room, text, delivery, storedReply, uploads) {
  if (delivery.receipt) {
    if (!storedReply || storedReply.dm || storedReply.pm || !storedReply.managerResultId || hasPrivateText(storedReply)) return [];
    const originals = (storedReply.inlineImages || []).filter(entry => entry.original).flatMap(entry => {
      const image = readChatImage(uploads, entry.id);
      return image ? [{ file:image.path, roomId:room.id, name:path.basename(entry.path) }] : [];
    });
    const files = (storedReply.files || []).flatMap(entry => {
      const file = readAttachment(uploads, entry.id);
      return file && mediaGroup(file.name) ? [{ file:attachmentPath(uploads, file), roomId:room.id, name:file.name }] : [];
    });
    return [...originals, ...files];
  }
  const matches = mediaFilter(delivery.hint);
  if (!matches) return [];
  const reply = publicPart(text, { strict: true });
  const lines = [...reply.matchAll(/^\s*(?:最终文件|成品文件|交付文件|回传附件)\s*[:：]\s*([^\r\n]+)$/gm)];
  const prepared = /(?:已经?|刚刚?)(?:成功)?(?:打包|压缩|生成|制作|导出|整理)|(?:打包|压缩|生成|制作|导出|整理)(?:完毕|完成|好了)|(?:成品|附件|压缩包)(?:已准备好|可下载)/.test(reply);
  const failed = /(?:尚未|未能|没(?:有)?|无法|未|不能)[^。！？\n]{0,12}(?:打包|压缩|生成|制作|导出)|(?:打包|压缩|生成|制作|导出)[^。！？\n]{0,8}失败/.test(reply);
  // 旧回复有明确完成说明时也能回传。同类文件的随口提及不算交付。
  const refs = lines.length ? lines.flatMap(([, line]) => {
    const paths = replyMediaPaths(line);
    return paths.length ? paths : [parseMediaPath(line)].filter(Boolean);
  }) : prepared && !failed ? replyMediaPaths(reply) : [];
  const paths = [...new Set(refs.filter((file) => matches(file)
    && (!delivery.filename || path.basename(file) === delivery.filename)))];
  const snapshots = uploads && storedReply && !storedReply.dm && !storedReply.pm && !hasPrivateText(storedReply) ? storedReply.inlineImages || [] : [];
  const scoped = paths.map(file => {
    const snapshot = snapshots.find(entry => entry.path === file);
    const image = snapshot && readChatImage(uploads, snapshot.id);
    return image ? [{ file: image.path, roomId: room.id, name: path.basename(file) }] : projectMedia([room], file);
  });
  if (scoped.some((candidates) => !candidates.length)) return [];
  return [...new Map(scoped.flat().map((source) => [source.file, source])).values()];
}

// 从本次成员回执按题材找原件。单张总览、同名题材及没有在本轮产出的旧文件都不能凑数。
export function orderedDeliverables(room, text, items, storedReply, uploads, startedAt, reuseProof) {
  const reply=publicPart(text,{strict:true}), list=[];
  const declarations=[...reply.matchAll(/^\s*(?:交付文件|成品文件|最终文件)\s*[:：]\s*([^\r\n]+)$/gm)].map(m=>m[1].trim());
  if(!declarations.length)return {missing:[...items]};
  for(const line of declarations) {
    const divider=line.indexOf('｜'), label=divider<0?'':line.slice(0,divider).trim();
    const raw=divider<0?line:line.slice(divider+1).trim(), paths=replyMediaPaths(raw);
    const file=paths.length===1?paths[0]:parseMediaPath(raw);
    if(!file || mediaGroup(file)!=='image')continue;
    const names=label?items.filter(i=>i===label):items.filter(i=>path.basename(file).includes(i));
    if(names.length!==1 || list.some(x=>x.item===names[0]))return {issue:'ambiguous',missing:[]};
    const files=projectMedia([room],file);
    if(files.length!==1)continue;
    const source=files[0];
    try {
      const stat=fs.statSync(source.file);
      if(!stat.isFile() || !stat.size || stat.nlink!==1 || list.some(x=>x.file===source.file))continue;
      if(reuseProof ? !verifiedReuse(room,reuseProof,names[0],file,source.file,stat) : Math.ceil(stat.mtimeMs)<startedAt)continue;
      list.push({...source,item:names[0],stamp:mediaIdentity(stat)});
    } catch { /* 文件可能在回复入账时被移去。 */ }
  }
  const missing=items.filter(i=>!list.some(s=>s.item===i));
  return {missing,sources:items.flatMap(i=>list.filter(s=>s.item===i))};
}

export function latestRoomMedia(store, room, matches, { agentOnly = false } = {}) {
  const uploads = store.uploadsDir(room.id);
  const recent = store.getMessages(room.id).slice(-80).reverse()
    .filter((item) => !item.dm && !item.pm && item.from !== 'system');
  // 请求生成结果时，优先使用标记为生成图的公开消息。
  const messages = agentOnly
    ? [...recent.filter((item) => item.generatedImage), ...recent.filter((item) => !item.generatedImage && item.from !== 'user')]
    : recent;
  for (const item of messages) {
    const text = String(item.text || '');
    const publicText = publicPart(text, { strict: true });
    if (!/<\/?私聊[^<>]*>/.test(text)) {
      const photo = [...(item.images || []), ...(item.inlineImages || [])].findLast((entry) => mediaGroup(entry?.id) === 'image' && matches(entry.path ? path.basename(entry.path) : entry.id));
      if (photo) {
        const image = readChatImage(uploads, photo.id);
        return image && { file: image.path, name: photo.path ? path.basename(photo.path) : photo.id, roomId: room.id };
      }
      const attachment = item.files?.findLast((entry) => mediaGroup(entry?.name) && matches(entry.name));
      if (attachment) {
        const file = readAttachment(uploads, attachment.id);
        if (!file || !mediaGroup(file.name) || !matches(file.name)) return null;
        return { file: attachmentPath(fs.realpathSync(uploads), file), name: file.name, roomId: room.id };
      }
    }
    const links = replyMediaPaths(publicText).filter(matches);
    if (links.length) {
      const candidates = projectMedia([room], links.at(-1));
      return candidates.length === 1 ? candidates[0] : null;
    }
  }
  return null;
}

export const hasPrivateText = (item) => /<\/?私聊[^<>]*>/.test(item.text || '');
const finishedImages = /(?:交付文件|(?:已|已经|刚刚)(?:交付|生成|导出|做好)|(?:生成|做好|导出|制作)(?:了|完成|完毕)|(?:做|出|改)好了|\b(?:finished|generated|exported|delivered)\b)/i;
const unfinishedImages = /(?:尚未|还没|没有|未能|无法|不能|还在)\s*(?:交付|生成|导出|完成|制作|做)|(?:生成|导出|上传)失败/;
const referenceImage = /(?:参考(?:图|素材)|草稿|旧版|候选)[^。\n]{0,16}[：:]|\b(?:reference|draft)\s*:/i;

function imageMessageSources(dir, room, item, query) {
  const matches = (name) => query.formats.includes(extension(name));
  const text = publicPart(String(item.text || ''), { strict: true });
  const subject = imageSubjects[query.subject];
  const archived = hasPrivateText(item) ? [] : (item.inlineImages || []).filter(entry => matches(entry.id));
  const originals = archived.filter(entry => entry.original);
  const links = text.split('\n').flatMap((line) => {
    // 成品说明中的参考图、草稿和旧版本不是交付项。
    if (referenceImage.test(line)) return [];
    return replyMediaPaths(line).filter(name => matches(name) && !archived.some(entry => entry.path === name)).map((name) => ({ name, label: line }));
  });
  const shares = hasPrivateText(item) ? [] : [
    ...(originals.length ? originals : archived).map(entry => ({ id: entry.id, name: path.basename(entry.path), image: true })),
    ...(item.images || []).filter((entry) => matches(entry?.id)).map(({ id }) => ({ id, name: id, image: true })),
    ...(item.files || []).filter((entry) => matches(entry?.name)).map(({ id, name }) => ({ id, name })),
  ];
  const all = [...links, ...shares];
  if (!all.length) return null;
  const named = subject && all.filter(({ name, label }) => subject.test(path.basename(name)) || subject.test(label || ''));
  const subjectFinished = subject && item.from !== 'user' && text.split(/[。！？\n]/).some((line) => subject.test(line)
    && finishedImages.test(line) && !unfinishedImages.test(line)
    && !Object.values(imageSubjects).some((other) => other !== subject && other.test(line)));
  const chosen = named?.length ? named : !subject || subjectFinished
    ? all.filter(({ name, label }) => !subject || !Object.values(imageSubjects)
      .some((other) => other !== subject && (other.test(path.basename(name)) || other.test(label || ''))))
    : [];
  if (!chosen.length) return null;
  const sources = [];
  for (const item of chosen) {
    const { id, name, label } = item;
    if (!id) {
      const files = projectMedia([room], name);
      if (files.length !== 1) return { sources: [], issue: files.length ? 'ambiguous' : 'incomplete' };
      sources.push({ ...files[0], label });
    } else if (item.image) {
      const image = readChatImage(dir, id);
      if (!image) return { sources: [], issue: 'incomplete' };
      sources.push({ file: image.path, name, roomId: room.id });
    } else {
      const file = readAttachment(dir, id);
      if (!file || file.name !== name) return { sources: [], issue: 'incomplete' };
      sources.push({ file: attachmentPath(fs.realpathSync(dir), file), name, roomId: room.id });
    }
  }
  return { sources: [...new Map(sources.map((source) => [source.file, source])).values()] };
}

export function latestRoomImageSources(store, room, query, before) {
  const records = store.getMessages(room.id).filter((item) => (!item.ts || item.ts <= before)
    && !item.dm && !item.pm && item.from !== 'system');
  const dir = store.uploadsDir(room.id);
  const recent = records.slice(-80).reverse();
  if (query.grid) {
    for (const item of recent) {
      if (item.from === 'user' || hasPrivateText(item) || !/(?:十六|16)\s*(?:宫格|格)|4\s*[x×*]\s*4/i.test(item.text)) continue;
      const { embedded, outputs } = localLinks.artifacts(item.text);
      const files = outputs.length ? outputs : embedded;
      if (!files.length) continue;
      if (files.length !== 1) return { sources: [], issue: 'ambiguous' };
      const [file] = files;
      const snapshot = item.inlineImages?.find(entry => entry.path === file);
      const archived = snapshot && readChatImage(dir, snapshot.id);
      const sources = archived ? [{ file: archived.path, roomId: room.id, name: path.basename(file) }] : projectMedia([room], file);
      return sources.length === 1 ? { sources } : { sources: [], issue: sources.length ? 'ambiguous' : 'incomplete' };
    }
    return null;
  }
  const isGenerated = (item) => item.generatedImage && !hasPrivateText(item) && item.images?.some(({ id }) => query.formats.includes(extension(id)));
  const fromTurn = (anchor) => {
    const group = anchor.imageGroup;
    const sameTurn = group ? records.filter((item) => item.from === anchor.from && item.imageGroup?.id === group.id
      && item.imageGroup.updateSeq === group.updateSeq && isGenerated(item))
      .sort((a, b) => a.imageGroup.slot - b.imageGroup.slot || a.imageGroup.version - b.imageGroup.version) : [anchor];
    const results = sameTurn.map((item) => imageMessageSources(dir, room, item, { ...query, subject: '' }));
    const sources = results.flatMap((result) => result?.sources || []);
    return results.find((result) => result?.issue) || { sources: [...new Map(sources.map((source) => [source.file, source])).values()] };
  };
  for (const [index, item] of recent.entries()) {
    if (isGenerated(item)) {
      if (query.subject || query.delivered) continue; // 生图记录只有图位，成品用途由公开交付说明确认。
      return fromTurn(item);
    }
    if (query.agentOnly) {
      const text = publicPart(String(item.text || ''), { strict: true });
      const completed = finishedImages.test(text) || /(?:成品|定稿|原图)/.test(text);
      if (item.from === 'user' || !completed || unfinishedImages.test(text)) continue;
    }
    const delivered = imageMessageSources(dir, room, item, query);
    if (!delivered) continue;
    // 整轮出图以生成记录为准。需要封面等具体成品时，使用成员明确交付的路径。
    if ((query.whole || query.round) && !query.subject && !query.delivered && !query.orientations.length && item.from !== 'user') {
      const previous = recent.slice(index + 1).find((record) => record.from === 'user' || isGenerated(record));
      if (previous?.from === item.from && isGenerated(previous)) return fromTurn(previous);
    }
    return delivered;
  }
  return null;
}

function imageDimensions(bytes) {
  switch (rasterFormat(bytes)?.[0]) {
    case 'png': return bytes.length >= 24 && [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    case 'gif': return bytes.length >= 10 && [bytes.readUInt16LE(6), bytes.readUInt16LE(8)];
    case 'webp': {
      if (bytes.length < 30) return null;
      const chunk = bytes.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)];
      if (chunk === 'VP8 ' && bytes.readUIntBE(23, 3) === 0x9d012a) return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
      if (chunk === 'VP8L' && bytes[20] === 0x2f) {
        const dimensions = bytes.readUInt32LE(21);
        return [1 + (dimensions & 0x3fff), 1 + ((dimensions >>> 14) & 0x3fff)];
      }
      return null;
    }
    case 'jpg': {
      let offset = 2;
      while (offset + 3 < bytes.length && bytes[offset++] === 0xff) {
        const marker = bytes[offset++];
        if (marker === 0xff) { offset--; continue; }
        if (marker === 0xda || marker === 0xd9) break;
        const size = bytes.readUInt16BE(offset);
        if (size < 2 || offset + size > bytes.length) break;
        if (size >= 8 && marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
        }
        offset += size;
      }
      return null;
    }
    default: return null;
  }
}

async function sourceOrientation(source) {
  let handle;
  try {
    handle = await fs.promises.open(source.file, mediaOpenFlags);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size) return null;
    const bytes = Buffer.alloc(Math.min(stat.size, 65536));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const size = imageDimensions(bytes.subarray(0, bytesRead));
    const identity = mediaIdentity(stat);
    if (size?.[0] && size[1]) {
      if (size[0] === size[1]) return null;
      return { identity, orientation: size[0] > size[1] ? 'landscape' : 'portrait' };
    }
    const label = imageOrientations(source.name);
    const described = label.length ? label : imageOrientations(source.label || '');
    return described.length === 1 ? { identity, orientation: described[0] } : null;
  } catch { return null; }
  finally { await handle?.close(); }
}

export async function selectImageSources(sources, query) {
  let selected = sources.map((source) => ({ source }));
  if (query.orientations.length) {
    const matches = [];
    for (const source of sources) {
      const measured = await sourceOrientation(source);
      if (measured && query.orientations.includes(measured.orientation)) {
        matches.push({ source: { ...source, identity: measured.identity }, orientation: measured.orientation });
      }
    }
    for (const orientation of query.either ? [] : query.orientations) {
      const count = matches.filter((match) => match.orientation === orientation).length;
      if (!count) return { issue: 'incomplete' };
      if (query.orientations.length === 2 && count > 1 && (!query.all || query.count === 2)) return { issue: 'ambiguous' };
    }
    selected = matches;
  }
  if (!selected.length || (query.count && selected.length < query.count)) return { issue: 'incomplete' };
  if (!query.multiple && !query.either && query.orientations.length && selected.length > 1 && !query.latest) return { issue: 'ambiguous' };
  if (query.count > 1 && selected.length > query.count && !query.last) return { issue: 'ambiguous' };
  if (query.count) selected = selected.slice(-query.count);
  else if (!query.multiple) selected = selected.slice(-1);
  if (!query.either && query.orientations.some((orientation) => !selected.some((item) => item.orientation === orientation))) return { issue: 'ambiguous' };
  return { sources: selected.map(({ source }) => source) };
}

// 自动选取群内最近文件时，额外核对常见文件头，避免仅借助扩展名选中异类内容。
function recognizableMedia(bytes, file) {
  const prefix = bytes.subarray(0, 4).toString('hex');
  const box = bytes.toString('ascii', 4, 8);
  const riffType = bytes.toString('ascii', 8, 12);
  const zip = ['504b0304', '504b0506', '504b0708'].includes(prefix);
  const compound = bytes.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1';
  const sync = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  switch (extension(file)) {
    case 'pdf': return bytes.subarray(0, 1024).includes('%PDF-');
    case 'doc': return compound || bytes.toString('ascii', 0, 5) === '{\\rtf';
    case 'xls': case 'ppt': return compound;
    case 'docx': return zip && bytes.includes('word/document.xml');
    case 'xlsx': return zip && bytes.includes('xl/workbook.xml');
    case 'pptx': return zip && bytes.includes('ppt/presentation.xml');
    case 'zip': return zip;
    case 'mp4': case 'm4v': case 'm4a': return box === 'ftyp';
    case 'mov': return ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(box);
    case 'webm': case 'mkv': return prefix === '1a45dfa3';
    case 'avi': return prefix === '52494646' && riffType === 'AVI ';
    case 'mp3': return bytes.toString('ascii', 0, 3) === 'ID3' || sync;
    case 'aac': return prefix === '41444946' || (sync && (bytes[1] & 0xf0) === 0xf0);
    case 'wav': return ['52494646', '52463634'].includes(prefix) && riffType === 'WAVE';
    case 'flac': return prefix === '664c6143';
    case 'ogg': return prefix === '4f676753';
    default: return false;
  }
}

function mediaError(code) {
  return Object.assign(new Error('无法读取微信回传文件'), { code });
}

export const mediaIdentity = ({ dev, ino, size, mtimeMs, ctimeMs }) => [dev, ino, size, mtimeMs, ctimeMs].join(':');
export async function mediaFileIdentity(file) {
  const handle = await fs.promises.open(file, mediaOpenFlags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size) throw mediaError('MEDIA_INVALID');
    return mediaIdentity(stat);
  } finally {
    await handle.close();
  }
}

export async function readMediaBytes(file, { verifyType, identity }) {
  const group = mediaGroup(file);
  const handle = await fs.promises.open(file, mediaOpenFlags);
  try {
    const stat = await handle.stat();
    const real = await fs.promises.realpath(file);
    const current = await fs.promises.stat(real);
    const sameFile = process.platform === 'win32' || (current.dev === stat.dev && current.ino === stat.ino);
    if (path.relative(file, real) || !sameFile || !stat.isFile() || stat.nlink !== 1 || !stat.size) throw mediaError('MEDIA_INVALID');
    if (identity && mediaIdentity(stat) !== identity) throw mediaError('MEDIA_CHANGED');
    if (stat.size > mediaMaxMB(group) * 1024 * 1024) throw mediaError('MEDIA_TOO_LARGE');
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw mediaError('MEDIA_INVALID');
      offset += bytesRead;
    }
    const after = await handle.stat();
    const validType = group === 'image' ? !!rasterFormat(bytes) : !verifyType || recognizableMedia(bytes, file);
    if (mediaIdentity(after) !== mediaIdentity(stat) || !validType) {
      throw mediaError('MEDIA_INVALID');
    }
    return bytes;
  } finally {
    await handle.close();
  }
}
