import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachmentPath, readAttachment, readChatImage } from './attachments.js';
import { rasterFormat } from './codex-image.js';
import { publicPart } from './joint.js';
import { DATA_DIR } from './store.js';
import { workspaceRoots } from './workspaces.js';

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp)$/i;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

function imagePath(input, link = false) {
  let file = input.trim();
  if (file.startsWith('<') && file.endsWith('>')) file = file.slice(1, -1);
  try {
    if (/^file:\/\//i.test(file)) file = fileURLToPath(file);
    else if (link) file = decodeURI(file);
  } catch { return null; }
  if (/^~[/\\]/.test(file)) file = path.join(os.homedir(), file.slice(2));
  const { root } = path.parse(file);
  const parts = file.slice(root.length).split(process.platform === 'win32' ? /[/\\]/ : '/');
  if (!IMAGE_EXT.test(file) || file.length > 4096 || /[\x00-\x1f\x7f]/.test(file)
    || !path.isAbsolute(file) && /^[a-z][a-z\d+.-]*:/i.test(file)
    || parts.some((part) => part === '..' || part.includes(':'))) return null;
  return file;
}

export function directImagePath(text) {
  const match = /^(?:发图|发图片|发送图片|send image)[ \t]+(.+)$/i.exec(text);
  const raw = match?.[1]?.replace(/^(?:`(.*)`|"(.*)"|「(.*)」)$/, (_, code, quoted, chinese) => code ?? quoted ?? chinese);
  return raw && imagePath(raw) ? raw : null;
}

export function imageSendRequested(text) {
  if (directImagePath(text)) return true;
  if (!/图|照片|\.(?:png|jpe?g|gif|webp)\b|\b(?:images?|photos?|pictures?)\b/i.test(text)
    || /(?:别|不要|不用|无需|不许|先不|已经|是否|有没有)[^，。！？,;\n]{0,8}(?:发|传)/.test(text)) return false;
  const request = text.replace(/[。！？.!?]+$/, '').replace(/^(?:(?:请|麻烦(?:你)?|帮我|能不能|可以|你|再)\s*)+/, '');
  return /^(?:回传|发给我|发我|发图|发(?:一)?张|发一下|发送|传给我)(?!的|了|过)/.test(request)
    || /^(?:把|将|从).*(?:(?:发|传)(?:送|回)?(?:给我|到(?:我的?)?微信)|发我|回传)(?:一下|看看|看一下|吧|可以吗|好吗)?$/.test(request)
    || /^(?:(?:please|can you|could you|would you)\s+)*(?:send|forward)\b/i.test(request);
}

export function matchingImagePath(text, input, roomName) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const value = input.trim();
  const file = imagePath(value);
  if (!file) return null;
  const separators = /[\s`"'“”‘’「」『』《》<>〔〕，。；：！？,;:!?()（）]/;
  for (let index = text.indexOf(value); index !== -1; index = text.indexOf(value, index + value.length)) {
    const before = index ? text[index - 1] : '';
    const after = text[index + value.length];
    const followsRoomName = roomName && text.slice(0, index).endsWith(roomName + '的');
    if ((!before || separators.test(before) || '把将'.includes(before) || followsRoomName)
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

export function projectImages(rooms, filename) {
  const data = fs.realpathSync(DATA_DIR);
  const candidates = new Map();
  for (const room of rooms) {
    for (const root of workspaceRoots(room)) {
      try {
        const base = fs.realpathSync(root);
        const absolute = path.resolve(root, filename);
        if (!visibleChild(root, absolute) && !visibleChild(base, absolute)) continue;
        const file = fs.realpathSync(absolute);
        if (!visibleChild(base, file) || !IMAGE_EXT.test(file)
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

export function latestRoomImage(store, room) {
  const uploads = store.uploadsDir(room.id);
  for (const item of store.getMessages(room.id).slice(-80).reverse()) {
    if (item.dm || item.pm || item.from === 'system') continue;
    const text = String(item.text || '');
    const publicText = publicPart(text, { strict: true });
    if (!/<\/?私聊[^<>]*>/.test(text)) {
      const photo = item.images?.at(-1);
      if (photo) {
        const image = readChatImage(uploads, photo.id);
        return image && { file: image.path, name: photo.id, roomId: room.id };
      }
      const attachment = item.files?.findLast((file) => IMAGE_EXT.test(file.name || ''));
      if (attachment) {
        const file = readAttachment(uploads, attachment.id);
        return file && { file: attachmentPath(fs.realpathSync(uploads), file), name: file.name, roomId: room.id };
      }
    }
    const links = [...publicText.matchAll(/\[[^\]\n]+\]\((<[^>\n]+>|[^)\n]+)\)|`([^`\n]+)`|〔图片：([^〕\n]+)〕/g)]
      .map((match) => imagePath(match[1] || match[2] || match[3], !!match[1])).filter(Boolean);
    if (links.length) {
      const images = projectImages([room], links.at(-1));
      return images.length === 1 ? images[0] : null;
    }
  }
  return null;
}

function imageError(code) {
  return Object.assign(new Error('无法读取微信回传图片'), { code });
}

export async function readImageBytes(file) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const handle = await fs.promises.open(file, O_RDONLY | (O_NOFOLLOW || 0) | (O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    const real = await fs.promises.realpath(file);
    const current = await fs.promises.stat(real);
    const sameFile = process.platform === 'win32' || (current.dev === stat.dev && current.ino === stat.ino);
    if (path.relative(file, real) || !sameFile || !stat.isFile() || stat.nlink !== 1 || !stat.size) throw imageError('IMAGE_INVALID');
    if (stat.size > MAX_IMAGE_BYTES) throw imageError('IMAGE_TOO_LARGE');
    const chunks = [];
    for await (const chunk of handle.createReadStream({ start: 0, end: stat.size - 1, autoClose: false })) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const after = await handle.stat();
    if (bytes.length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || !rasterFormat(bytes)) {
      throw imageError('IMAGE_INVALID');
    }
    return bytes;
  } finally {
    await handle.close();
  }
}
