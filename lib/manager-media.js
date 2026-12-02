import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachmentPath, readAttachment, readChatImage } from './attachments.js';
import { rasterFormat } from './codex-image.js';
import { publicPart } from './joint.js';
import { DATA_DIR } from './store.js';
import { workspaceRoots } from './workspaces.js';

const FORMATS = {
  image: { extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'], words: /图片|照片|截图|海报|图|\b(?:images?|photos?|pictures?)\b/i },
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
const sendToOwner = /(?:(?:发|传)(?:送|回)?(?:原文件|文件|附件|成品)?(?:给我|到(?:我的?)?微信|过来|回来)|发我|回传(?:给我)?)(?:一下|看看|看一下|吧|可以吗|好吗)?$/;
const assignedSendToOwner = /(?:(?:发|传)(?:送|回)?(?:原文件|文件|附件|成品)?(?:给我|到(?:我的?)?微信|过来|回来)|发我|回传给我)(?:一下|看看|看一下|吧|可以吗|好吗)?$/;
const plannerFormats = { image: '图片', video: '视频', file: '附件', pdf: 'PDF', word: 'Word', excel: 'Excel', ppt: 'PPT', zip: 'ZIP', audio: '音频' };
const forbiddenSend = /(?:别|不要|不用|无需|不许|先不)[^，。！？,;\n]{0,8}(?:发|传)|(?:已经|是否|有没有)\s*(?:发|回传|传)|(?:进度|状态|情况)(?:汇总)?发给我/;
const mediaDetails = /(?:内容|文字|标题|文件名|路径|链接|网址|地址|大小|尺寸|分辨率|摘要|简介|要点|页数|进度|状态|情况|说明|结论)(?:汇总)?(?:\s*(?:发给我|回传|即可|就行))?$/;
const MAX_WECHAT_IMAGE_MB = 25;
const MAX_WECHAT_MEDIA_MB = 100;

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
  if (forbiddenSend.test(text)) return false;
  const request = text.replace(/[。！？.!?]+$/, '').replace(/^(?:(?:请|麻烦(?:你)?|帮我|能不能|可以|你|再)\s*)+/, '');
  if (mediaDetails.test(request)
    || /\b(?:summary|description|contents?|name|size|path|link|url)\s+(?:of|for|from|to)\b/i.test(request)) return false;
  const subject = request.replace(/^(?:在|去)?\s*[「『“"]?/, '');
  const startsWithRoom = roomName && subject.startsWith(roomName);
  const endsWithSend = sendToOwner.test(request);
  return /^(?:回传|发给我|发我|发(?:图|文件|文档|视频|音频|(?:一)?张|一下)|发送|传给我)(?!的|了|过)/.test(request)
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

export function assignedMediaRequest(text, suggestedFormat) {
  const request = text.trim().replace(/[。！？.!?]+$/, '');
  const send = assignedSendToOwner.exec(request);
  const lastClause = request.split(/[，,；;。\n]/).at(-1);
  if (!send || forbiddenSend.test(lastClause)) return null;
  const explicitAssignment = /^(?:(?:请|麻烦(?:你)?|帮我|你|先|可不可以|可以)\s*)*(?:让|叫|派|安排|交给|找)/.test(request);
  const plannedHint = Object.hasOwn(plannerFormats, suggestedFormat) ? plannerFormats[suggestedFormat] : '';
  if (!explicitAssignment && !plannedHint) return null;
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
  const hint = mediaFilter(directHint) ? directHint : plannedHint;
  if (!hint) return null;
  return {
    hint, ...(filename && { filename: path.basename(filename) }),
    multiple: asksForMultipleMedia(output) && (!archive || /zip|压缩包/i.test(output)),
  };
}

export function recentMediaQuery(description) {
  if (!/(?:最新|最近|最后一[张份个段部]|刚.{0,4}(?:发|做|出|生成|上传)|\b(?:latest|last|most recent)\b)/i.test(description)) return null;
  const matches = mediaFilter(description);
  return matches ? { matches, agentOnly: /(?:生成|出图|\bgenerated\b)/i.test(description) } : null;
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

export function assignedMediaSources(room, text, delivery) {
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
  const scoped = paths.map((file) => projectMedia([room], file));
  if (scoped.some((candidates) => !candidates.length)) return [];
  return [...new Map(scoped.flat().map((source) => [source.file, source])).values()];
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
      const photo = item.images?.findLast((entry) => mediaGroup(entry?.id) === 'image' && matches(entry.id));
      if (photo) {
        const image = readChatImage(uploads, photo.id);
        return image && { file: image.path, name: photo.id, roomId: room.id };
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

export async function readMediaBytes(file, { verifyType }) {
  const group = mediaGroup(file);
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const handle = await fs.promises.open(file, O_RDONLY | (O_NOFOLLOW || 0) | (O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    const real = await fs.promises.realpath(file);
    const current = await fs.promises.stat(real);
    const sameFile = process.platform === 'win32' || (current.dev === stat.dev && current.ino === stat.ino);
    if (path.relative(file, real) || !sameFile || !stat.isFile() || stat.nlink !== 1 || !stat.size) throw mediaError('MEDIA_INVALID');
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
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || !validType) {
      throw mediaError('MEDIA_INVALID');
    }
    return bytes;
  } finally {
    await handle.close();
  }
}
