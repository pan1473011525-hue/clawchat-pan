import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import links from '../public/local-links.cjs';
import { rasterFormat } from './codex-image.js';
import { projectMedia } from './manager-media.js';
import { isProtectedMediaPath, samePath } from './media-view-paths.js';

// 只处理成员确实在最终回复中嵌入的图片。预览图和高清原图链接各保留自己的用途。
export function replyImageSource(room, file) {
  if (typeof file !== 'string' || !/\.(?:png|jpe?g|gif|webp)$/i.test(file)
    || /^[/\\]{2}/.test(file) || (process.platform !== 'win32' && /^[a-z]:[/\\]/i.test(file))) return null;
  const own = projectMedia([{ ...room, extraDirs: [] }], file);
  const matches = own.length ? own : projectMedia([room], file);
  return matches.length === 1 ? matches[0].file : null;
}

// 归档和历史预览使用同一次打开的文件句柄验证内容，外部进程换文件时放弃本次读取。
export function readReplyImage(source, budget = 25 * 1024 * 1024) {
  let fd;
  try {
    if (isProtectedMediaPath(source, source)) return null;
    const stat = fs.statSync(source);
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > Math.min(budget, 25 * 1024 * 1024)) return null;
    fd = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const current = fs.fstatSync(fd);
    const sameFile = process.platform === 'win32'
      ? current.mtimeMs === stat.mtimeMs && current.birthtimeMs === stat.birthtimeMs
      : current.dev === stat.dev && current.ino === stat.ino;
    if (!current.isFile() || current.nlink !== 1 || !sameFile || current.size !== stat.size || !samePath(fs.realpathSync(source), source)) return null;
    const bytes = Buffer.alloc(current.size);
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return null;
    const format = rasterFormat(bytes);
    return format && { bytes, ext: format[0], type: format[1] };
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function archiveReplyImages(room, uploads, text) {
  const result = [];
  let budget = 40 * 1024 * 1024;
  const { embedded, outputs } = links.artifacts(text);
  for (const file of [...new Set([...embedded, ...outputs])].slice(0, 12)) {
    try {
      const source = replyImageSource(room, file);
      const image = source && readReplyImage(source, budget);
      if (!image) continue;
      const id = randomBytes(8).toString('hex') + '.' + image.ext;
      fs.mkdirSync(uploads, { recursive: true });
      fs.writeFileSync(path.join(uploads, id), image.bytes, { flag: 'wx', mode: 0o600 });
      budget -= image.bytes.length;
      result.push({ path: file, id, type: image.type, ...(outputs.includes(file) && { original: true }) });
    } catch { /* 原文件已移动或不可读时仍要投递正文；文件恢复后可重试预览。 */ }
  }
  return result;
}
