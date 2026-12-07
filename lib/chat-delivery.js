import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { workspaceRoots } from './workspaces.js';
import { nativeGridRequest } from './grid-request.js';
import links from '../public/local-links.cjs';
import { readChatImage, readAttachment, saveAttachment, attachmentName } from './attachments.js';
import { readVideo } from './local-video.js';
import { archiveReplyImages } from './reply-images.js';
import { mediaGroup, projectMedia, readMediaBytes, parseMediaPath } from './manager-media.js';
import { isProtectedMediaPath } from './media-view-paths.js';
import { tr } from './i18n.js';

const grid = /十六\s*宫格|(?:十六|16)\s*格|16\s*宫格|4\s*[x×*✕]\s*4/i;
const send = /回传|重发|再发|发回|发到|发给|发来|发过来|传回|发我|发一下|取回|找回|发出来|发一[遍份]|(?:resend|send|return|retrieve)\b/i;
const nameOf = file => String(file).split(/[/\\]/).pop();

// 先把文件名当作一个整体。引号内的一律是原名，不能再把“之前交付的”等字样当作修饰语去掉。
// 裸文件名可能紧挨着“把、发我、参考”等动作，动作留在句中供下游判断用途。
// 裸名只从词首查找，长段落里没有文件时也只扫描一遍。
const fileMention = new RegExp([
  /[\x60「“"《]([^\x60」”"》\n]+\.[a-z\d]{1,8})[\x60」”"》]/,
  // 绝对路径可带空格，不能把空格后面的半个文件名拿去匹配聊天附件。
  /((?:[a-z]:[/\\]|\/)[^\r\n<>\x60「」“”"《》，,。！？、；;]*?\.[a-z\d]{1,8})(?=原|发|传|回传|给我|[\s，,。！？、；;：）)]|$)/,
  /(^|[\s，,。；;！？!?、：:（(])([^\s<>\x60「」“”"《》，,。；;！？!?、：:（）()\[\]/\\]+\.[a-z\d]{1,8})(?=原|发|传|回传|给我|[\s，,。！？、；：）)]|$)/,
].map(pattern => pattern.source).join('|'), 'gi');
const nounLead = /^(?:我想|请|麻烦|你|帮我|再|只|直接|先)*(?:把|将|回传|重发|发回|取回|找回|发给我|发给|发来|发我|发一下|参考|根据|对照|参照|阅读|先看|查看|看看|分析|总结|梳理|概括|提炼)/u;
const description = /^(?:(?:现成|已有|现有)|(?:之前|上次|刚才|先前|前面|上回|上一轮|本轮|这一轮)(?:已)?(?:交付|做|生成|制作|导出|发|传)(?:好|过|出来|完)?|已交付|已生成|已制作|已完成)的/u;
const fileRef = /\0(\d+)\0/g;

function maskFiles(text, files) {
  const clean = text.replaceAll('\0', '');
  if (!clean.includes('.')) return clean;
  return clean.replace(fileMention, (match, quoted, absolute, space, bare) => {
    const lead = bare?.match(nounLead)?.[0] || '';
    const file = quoted || absolute || bare.slice(lead.length);
    if (bare && /^\d+(?:\.\d+)+$/.test(file)) return match;
    const shorter = bare && file.replace(description, '');
    const index = files.push({ file, fallback:shorter && shorter !== file ? shorter : null }) - 1;
    return (space || '') + lead + '\0' + index + '\0';
  });
}

const reference = /^(?:你|您|我|请|麻烦|帮我|只要)*(?:现成|现有|已有|已(?:经)?(?:做|画|生成|导出|制作|完成)|上次|上一[轮张版份]|之前|刚才|先前|做好的|画好的|生成的|原图|原件|原文件|(?:这|那)(?:些|张|份|个|篇|套|本|批))/;
const deliverable = /(?:文件|附件|图片|照片|图|原件|成品|定稿)$/;
const material = /(?:参考(?!图$)|参照|对照|根据|依据|按照|沿用|遵照|结合|基于|阅读|看完|读完|先看|查看|看看)|按.*(?:条件|要求|标准|规则|格式|风格|口径|模板|计划)/;
const response = /(?:建议|结论|结果|文案|分析|想法|思路|意见|观点|讨论|优缺点|问题|方法|步骤|理由|原因|评价|要求|标准|规则|格式|风格|内容|文字|信息|地方|地点|时间|费用|价格|行程|攻略|标题|摘要|总结|要点|重点|区别|差异|对比|回答|答复|反馈|说明|介绍|计划)$/;
const transformation = /(?:分析|梳理|整理|归纳|汇总|总结|概括|提炼|统计|对比|比较|评估|筛选|写|做|列|举|想|提|挑|改)(?:成|为|出|一下|一遍|完|后|再|[一二两三四五六七八九十几\d])|照做|照着做|执行|落实|处理|(?:分析|想想|概括|研究|总结|梳理|提炼)(?:这|那|之前|上次|后|\0)/;

// 只检查发送动作直接指向的对象。比如“参考甲，把乙发给我”，取件和选文件必须同时选中乙。
function deliveryObject(phrase, files) {
  const clean = phrase.trim().replace(/^[@＠][^\s，,]+\s+/, '').replace(/[\s，,、]/g, '');
  if (!clean || material.test(clean) || transformation.test(clean)) return null;
  const noun = clean.replace(/(?:直接|原样|麻烦|请|再|一下|一遍|一份|吧|哦|呢)+$/, '');
  if (response.test(noun)) return null;
  const refs = [...noun.matchAll(fileRef)];
  if (refs.length) {
    const last = refs.at(-1);
    const tail = noun.slice(last.index + last[0].length);
    if (!/^(?:(?:的)?(?:原文件|原件|文件|原图|附件|高清图)?|tome)\.?$/i.test(tail)) return null;
    if (refs.length > 1) return { ambiguous:true };
    return files[last[1]];
  }
  return reference.test(noun) || deliverable.test(noun) ? {} : null;
}

function deliveryTarget(text) {
  const raw = String(text || '').trim();
  if (!send.test(raw)) return null;
  const files = [];
  const source = maskFiles(raw, files);
  if (/怎么|如何|能否.{0,8}自动|(?:不要|别|不用|无需)\s*(?:再)?(?:发|回传|传)/.test(source)) return null;
  if (/(?:原图|图片|照片|成品|附件|文档|文件|的|只(?:要|发|给)(?:我)?)\s*(?:文件名|名称|路径|地址|链接|尺寸|分辨率|大小|说明|摘要|标题|页数)(?:[，,。\s]|发|给|传|$)/.test(source)) return null;
  const action = source.replace(/(?:不(?:要|用|必|需要)|无需|别)(?:再|重新)?(?:生图|生成|画图?|制作|重画|重做|修改|编辑|调整|打包|压缩)/g, '')
    .replace(/(?:已(?:经)?|上次|之前|刚才|先前)?(?:生成|制作|画|做|导出|修改)(?:好|过|出来|完)?的/g, '');
  if (/重新(?:做|画|生成|制作)|重[做画绘]|(?:生成|制作|绘制|修改|编辑|调整|导出|新建|打包|压缩|收成|做完|做好(?:之?后|再|一起)|完成(?:后|再)|拼接|合成|翻译|改成|换成)|(?:画|做)(?:横|竖|两|三|四|一|个|张|份)|\b(?:create|generate|redraw|edit)\b/i.test(action)) return null;

  const verbs = new RegExp(send.source, 'gi');
  for (const sentence of source.split(/[。；;！？!?]/)) {
    for (const verb of sentence.matchAll(verbs)) {
      const left = sentence.slice(0, verb.index).trimEnd().replace(/(?:请|麻烦|帮我|直接|原样|再|也)$/, '').replace(/[\s，,、]+$/, '');
      const right = sentence.slice(verb.index + verb[0].length);
      // 逗号、换行可以隔开宾语和动词。忽略更早的分句，不把条件或参考资料当成宾语。
      const before = left.split(/[把将，,\n]/).at(-1);
      const after = right.replace(/^\s*(?:给)?(?:我们|我|您|你|他|她)?(?:一下|一遍|一份)?\s*/, '').split(/[，,\n]/)[0];
      const destination = verb[0] === '发到' || /^(?:到|群里|群内|本群)/.test(after);
      const item = deliveryObject(before, files) || (!destination && deliveryObject(after, files));
      if (item) return item;
      if (/^(?:取回|找回|重发|再发(?:一遍|一次|一下)|resend\b|retrieve\b)/i.test(verb[0] + right)) return {};
      if (/^(?:send|return)$/i.test(verb[0]) && /\b(?:previous|existing|finished|original)\b/i.test(after)) return {};
    }
  }
  return null;
}

export function existingDeliveryRequest(text) {
  return !!deliveryTarget(text);
}

function requestFilter(text, cwd) {
  const target = deliveryTarget(text);
  if (target?.ambiguous) return target;
  if (target?.file) return fileFilter(target.file, cwd, target.fallback);
  if (/\.[a-z\d]{1,8}\b/i.test(text)) return { matches: () => false };
  return subjectFilter(text);
}

function fileFilter(filename, cwd, fallback) {
  const qualified = /[/\\]/.test(filename);
  const normalize = file => {
    if (path.win32.isAbsolute(file) && /^[a-z]:/i.test(file)) return path.win32.normalize(file).toLowerCase();
    return path.resolve(cwd, file).normalize('NFC');
  };
  return { file:filename, fallback, matches: candidate => qualified
    ? normalize(candidate.path) === normalize(filename) : nameOf(candidate.path).normalize('NFC') === filename.normalize('NFC') };
}

function subjectFilter(text) {
  if (grid.test(text)) return { grid: true, matches: (candidate, description) => candidate.image && grid.test(candidate.path + ' ' + description) };
  const type = /(?:\bPDF\b|\bZIP\b|\bWord\b|\bExcel\b|\bPPT\b|视频|图片|原图|音频|照片)/i.exec(text)?.[0].toLowerCase();
  const group = ({ ppt:'slides', 视频:'video', 图片:'image', 照片:'image', 原图:'image', 音频:'audio', zip:'archive' })[type] || type;
  const marker = /(?:现成|现有|已有|上次|之前)(?:的)?/.exec(text);
  const subject = marker ? text.slice(marker.index + marker[0].length).split(/(?:再?发|回传|传给|给我|[，。！？\n])/)[0].trim() : '';
  const specific = subject.replace(/^(?:那|这)?(?:一?[个份张套本段])?/, '')
    .replace(/(?:的)?(?:成品|原文件|原件|文件|附件|原图|图片|视频|音频|文档|定稿|高清图|表格|报告)$/,'').trim();
  return { subject: specific, matches: (candidate, description) => (!group || mediaGroup(candidate.path) === group)
    && (!specific || specific.toLowerCase() === type || (candidate.path + ' ' + description).toLowerCase().includes(specific.toLowerCase())) };
}

function recordFiles(record) {
  const text = record.text || '';
  const { embedded, outputs, files, references, labels, caption } = links.artifacts(text);
  const previews = embedded.filter(file => !references.has(file));
  const saved = new Map((record.inlineImages || []).map(e => [e.path, e]));
  const images = new Map();
  for (const file of [...outputs, ...embedded, ...saved.keys()]) {
    if (references.has(file)) continue;
    images.set(file, { path: file, image: true, id: saved.get(file)?.id, original: outputs.includes(file) || saved.get(file)?.original });
  }
  const originals = [...images.values()].filter(item => item.original);
  const items = originals.length ? originals : [...images.values()];
  if (originals.length === 1 && previews.length === 1 && previews[0] !== originals[0].path) originals[0].preview = images.get(previews[0]);
  for (const img of record.images || []) items.push({ image:true, path:img.name || img.id, id:img.id });
  for (const file of record.files || []) items.push({ path:file.name, attachment:file.id, image:false });
  for (const file of files) {
    if (!items.some(item => item.path === file || item.attachment && item.path === nameOf(file))) items.push({ path:file, image:false });
  }
  return items.map(item => ({ ...item, description: [labels.get(item.path), item.preview && labels.get(item.preview.path), items.length === 1 && caption].filter(Boolean).join(' ') }));
}

const linkTo = (file, preview) => (preview ? '![' + tr('预览') : '[' + tr('高清原图')) + '](<' + encodeURI(file) + '>)';
function imageRecord(candidate, room, dir) {
  const archive = item => {
    if (!item) return null;
    const saved = item.id && readChatImage(dir, item.id);
    if (saved) return { id: saved.id, type: saved.type, path: item.path };
    return archiveReplyImages(room, dir, linkTo(item.path, true))[0];
  };
  const original = archive(candidate);
  if (!original) return null;
  const preview = archive(candidate.preview);
  return {
    text: [preview && linkTo(preview.path, true), linkTo(original.path, false)].filter(Boolean).join('\n\n'),
    inlineImages: [...(preview ? [preview] : []), { ...original, original: true }],
  };
}

async function fileRecord(candidate, room, dir) {
  if (candidate.attachment) {
    const video = readVideo(dir, candidate.attachment);
    if (video !== undefined) return video ? { text: tr('已取回本机视频引用。'), files: [video.file] } : null;
  }
  const prior = candidate.attachment && readAttachment(dir, candidate.attachment);
  if (prior) return { text: tr('已取回原文件。'), files: [prior] };
  const name = nameOf(candidate.path);
  if (!attachmentName(encodeURIComponent(name))) return null;
  const sources = projectMedia([room], candidate.path);
  if (sources.length !== 1 || isProtectedMediaPath(path.resolve(room.cwd, candidate.path), sources[0].file)) return null;
  const bytes = await readMediaBytes(sources[0].file, { verifyType: !!mediaGroup(name) });
  const file = await saveAttachment(dir, name, 'application/octet-stream', bytes);
  return { text: tr('已取回原文件。'), files: [file] };
}

// 有明确文件名或题材、但还没有聊天归档时，查找项目中名称吻合的原件。范围太大时不从局部结果猜选。
async function projectCandidates(room, query, canReturn) {
  if (!(query.file || query.grid || query.subject)) return [];
  const matches = new Map();
  let remaining = 1800;
  for (const root of workspaceRoots(room)) {
    const base = await fs.realpath(root).catch(() => null);
    if (!base || base === path.parse(base).root || base === os.homedir() || isProtectedMediaPath(base, base)) continue;
    const pending = [base];
    while (pending.length) {
      const folder = pending.pop();
      let entries;
      try { entries = await fs.opendir(folder); } catch { continue; }
      for await (const item of entries) {
        if (--remaining < 0) return [];
        if (item.name.startsWith('.') || item.name === 'node_modules' || item.isSymbolicLink()) continue;
        const file = path.join(folder, item.name);
        if (item.isDirectory()) {
          if (!isProtectedMediaPath(file, file)) pending.push(file);
          continue;
        }
        const image = mediaGroup(file) === 'image';
        const candidate = { path:file, image };
        if (!item.isFile() || !canReturn(candidate) || !query.matches(candidate, '')) continue;
        if (!projectMedia([room], file).length || isProtectedMediaPath(file, file)) continue;
        matches.set(file, candidate);
        // 两个独立的原件已足以要求指定文件。
        if (matches.size > 2) return [...matches.values()];
      }
    }
  }
  const items = [...matches.values()];
  if (items.length === 2 && items.every(item => item.image) && path.dirname(items[0].path) === path.dirname(items[1].path)) {
    const preview = items.find(item => /预览|缩略|preview|thumbnail/i.test(nameOf(item.path)));
    const original = items.find(item => /原图|高清|original|full[-_ ]?res/i.test(nameOf(item.path)));
    if (preview && original && preview !== original) return [{ ...original, preview }];
  }
  return items;
}

// 只考虑该次请求之前、在发起场合可见的成品。指定引用时固定该条；归档优先于可变的项目路径。
export async function retrieveChatDelivery(room, dir, messages, order, replyText, agent) {
  const query = requestFilter(order.text, room.cwd);
  if (query.ambiguous) return { text: tr('找到多个符合要求的成品，请指定文件名或回复对应的图片。'), issue: true };
  // 裸名有两种读法时先完整匹配。仅在没有找到完整原件时尝试去掉明确的交付描述。
  // 已命中但损坏、存在多个候选、限定了引用消息等情况，仍遵守原有的保护。
  const find = filter => findDelivery(room, dir, messages, order, replyText, agent, filter);
  const exact = await find(query);
  if (exact) return exact;
  if (query.fallback) {
    const described = await find(fileFilter(query.fallback, room.cwd));
    if (described) return described;
  }
  return { text: tr('没有找到对应的现成文件。请回复原交付消息或提供文件名和路径。'), issue: true };
}

async function findDelivery(room, dir, messages, order, replyText, agent, query) {
  const read = async (items, description) => {
    const matches = items.filter(candidate => query.matches(candidate, [candidate.description, description].filter(Boolean).join(' ')));
    if (!matches.length) return null;
    if (matches.length > 1) return { text: tr('找到多个符合要求的成品，请指定文件名或回复对应的图片。'), issue: true };
    const [item] = matches;
    let result;
    try { result = item.image ? imageRecord(item, room, dir) : await fileRecord(item, room, dir); }
    catch { /* 文件移动、损坏或超出读取限制时，保留请求所在会话。 */ }
    return result || { text: tr('找到交付记录，但原文件已无法读取。请提供现有文件的路径。'), issue: true };
  };
  const samePlace = m => !m.pm && (!m.dm || m.dm === order.dm && (m.dm === agent || m.from === agent || m.from === 'user' && m.to?.includes(agent))) && !/<\/?私聊[^<>]*>/.test(m.text || '');
  const quotedSeq = order.replyTo?.seq;
  const eligible = messages.slice(0, order.seq).reverse().filter(m => samePlace(m) && m.from !== 'system' && (quotedSeq == null || m.seq === quotedSeq));
  const userFile = /我(?:刚才|之前|上次)?(?:发|传|上传)|我(?:的)?(?:附件|上传的文件)/.test(order.text);
  // 私聊先找本场合。普通取件先找成员交付，明确引用或点名上传件时保留用户附件。
  const rank = m => (order.dm && !m.dm ? 2 : 0) + Number(userFile ? m.from !== 'user' : m.from === 'user');
  for (const m of eligible.sort((a,b) => rank(a) - rank(b))) {
    if (m.from === 'user' && ((!m.files?.length && !m.images?.length)
      || quotedSeq == null && !query.file && !userFile && /参考|示例|素材|reference|sample/i.test(m.text || ''))) continue;
    const record = m.from === 'user' ? { files: m.files, images: m.images } : m;
    let description = m.from === 'user' ? links.artifacts(m.text).caption : '';
    if (query.grid && m.generatedImage) {
      // 老图没有来源编号，找到同一场合给这位成员的最近一条任务。不能借下一轮的描述给它贴标签。
      const addressed = entry => entry?.from === 'user' && !entry.pm && (entry.dm || null) === (m.dm || null)
        && (!entry.to?.length || entry.to.includes(m.from));
      const source = m.imageRequestSeq == null
        ? messages.slice(0, m.seq).findLast(addressed) : messages[m.imageRequestSeq];
      if (addressed(source) && nativeGridRequest(source.text)) description += ' 十六宫格';
    }
    const result = await read(recordFiles(record), description);
    if (result) return result;
  }
  // 成员能指出尚未发过的既有文件；只能交付当前授权工作目录内可验证的原件。
  if (quotedSeq == null) {
    const hiddenPaths = new Set();
    const visiblePaths = new Set();
    for (const m of messages.slice(0, order.seq)) {
      if (!m.dm && !m.pm && !/<\/?私聊[^<>]*>/.test(m.text || '')) continue;
      const paths = samePlace(m) ? visiblePaths : hiddenPaths;
      for (const item of recordFiles(m)) paths.add(path.resolve(room.cwd, item.path));
    }
    const canReturn = item => {
      const key = path.resolve(room.cwd, item.path);
      return !hiddenPaths.has(key) || visiblePaths.has(key);
    };
    const file = query.file && (parseMediaPath(query.file) || (!mediaGroup(query.file) && query.file));
    const item = file && { path:file, image:mediaGroup(file) === 'image' };
    const result = item && canReturn(item) && await read([item], '');
    if (result && !result.issue) return result;
    if (replyText && !/<\/?(?:私聊|群聊)/.test(replyText)) {
      const found = await read(recordFiles({ text:replyText }).filter(canReturn), '');
      if (found) return found;
    }
    const project = await read(await projectCandidates(room, query, canReturn), '');
    if (project) return project;
    if (result && !query.fallback) return result;
  }
  return null;
}
