import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const PNG_HEADER = Buffer.from('89504e470d0a1a0a', 'hex');

export function rasterFormat(bytes) {
  if (bytes.subarray(0, 8).equals(PNG_HEADER)) return ['png', 'image/png'];
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return ['jpg', 'image/jpeg'];
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return ['gif', 'image/gif'];
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return ['webp', 'image/webp'];
  return null;
}

function readGeneratedFile({ savedPath, threadId, codexHome }) {
  if (typeof savedPath !== 'string' || !path.isAbsolute(savedPath) || !/^[\w-]{1,128}$/.test(threadId || '')) return null;
  let fd;
  try {
    const home = fs.realpathSync(codexHome || path.join(os.homedir(), '.codex'));
    const file = fs.realpathSync(savedPath);
    // 只取该会话的生成文件，项目文件和别的会话的生成图走原有的文件分享。
    const folder = path.join(home, 'generated_images', threadId);
    if (path.relative(folder, path.dirname(file)) !== '') return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    return stat.isFile() && stat.size <= MAX_IMAGE_BYTES ? fs.readFileSync(fd) : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function storeCodexImage(uploadsDir, source) {
  let bytes = readGeneratedFile(source);
  if (!bytes && typeof source.result === 'string' && source.result.length <= Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
    bytes = Buffer.from(source.result, 'base64');
  }
  const format = bytes?.length <= MAX_IMAGE_BYTES && rasterFormat(bytes);
  if (!format) return null;
  const [ext, type] = format;
  const id = `${randomBytes(8).toString('hex')}.${ext}`;
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, id), bytes, { flag: 'wx', mode: 0o600 });
  return { id, type };
}
