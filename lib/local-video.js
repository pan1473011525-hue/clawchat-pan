import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import video from '../public/local-video.cjs';
import { attachmentName, createAttachmentDir, FILE_ID_RE } from './attachments.js';
import { samePath } from './media-view-paths.js';

// 仅由 Mac 外壳写入用户本次选择或拖放的文件。不要把授权目录传给成员进程。
const selectionDir = process.env.CLAWCHAT_VIDEO_SELECTION;
delete process.env.CLAWCHAT_VIDEO_SELECTION;
let batch;
const used = new Set();
function nativeSelection(name) {
  if (!selectionDir) return [];
  try {
    const file = path.join(selectionDir, 'selection.json');
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 128 * 1024 || Date.now() - st.mtimeMs > 60000) return [];
    const { nonce, paths } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof nonce !== 'string' || !nonce || !Array.isArray(paths) || paths.length > 20) return [];
    if (nonce !== batch) { batch = nonce; used.clear(); }
    return paths.filter(p => path.basename(p).normalize('NFC') === name && !used.has(p));
  } catch { return []; }
}

function identity(st) {
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
}

// 一律拒绝目录、符号链接和路径替换。open 后对同一个文件描述符做校验。
function inspect(file, sample) {
  if (!path.isAbsolute(file) || /[\x00-\x1f\x7f]/.test(file)) return null;
  const before = fs.lstatSync(file, { bigint: true });
  if (!before.isFile() || !before.size || !samePath(fs.realpathSync(file), file)) return null;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const st = fs.fstatSync(fd, { bigint: true });
    const stamp = identity(st);
    if (!st.isFile() || stamp !== identity(before)) return null;
    if (sample) {
      // WKWebView 的 File.lastModified 截断到整秒。仍须同秒、同大小且分段摘要完全一致。
      const ms = Number(st.mtimeMs);
      const sameTime = Math.abs(ms - sample.lastModified) <= 1 || Math.floor(ms / 1000) * 1000 === sample.lastModified;
      if (Number(st.size) !== sample.size || !sameTime) return null;
      const hash = crypto.createHash('sha256');
      for (const [offset, length] of video.ranges(sample.size)) {
        const bytes = Buffer.alloc(length);
        if (fs.readSync(fd, bytes, 0, length, offset) !== length) return null;
        hash.update(bytes);
      }
      if (hash.digest('hex') !== sample.fingerprint || identity(fs.fstatSync(fd, { bigint: true })) !== stamp) return null;
    }
    return stamp;
  } finally { fs.closeSync(fd); }
}

// 绝不接收网页给出的绝对路径。没有原生选择时，只核对已授权目录第一层，不递归搜索。
export function referenceVideo(dir, sample, roots, selected) {
  if (!sample || typeof sample.name !== 'string' || !sample.name.isWellFormed() ||
      !Number.isSafeInteger(sample.size) || sample.size < 1 || !Number.isSafeInteger(sample.lastModified) ||
      typeof sample.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(sample.fingerprint)) return null;
  const name = attachmentName(encodeURIComponent(sample.name));
  if (!name || !video.videoName(name)) return null;
  const picked = selected ?? nativeSelection(name);
  const paths = picked.length ? picked : roots.map(root => path.join(root, name));
  const matches = new Map();
  for (const p of new Set(paths)) {
    try {
      if (!path.isAbsolute(p) || path.basename(p).normalize('NFC') !== name || !fs.lstatSync(p).isFile()) continue;
      const source = fs.realpathSync(p);
      if (!picked.length && !samePath(path.dirname(source), fs.realpathSync(path.dirname(p)))) continue;
      const stamp = inspect(source, sample);
      if (stamp) matches.set(source, { source, stamp, p });
    } catch { /* 不能打开原件，绝不回退到复制 */ }
  }
  if (matches.size !== 1) return null;
  const [{ source, stamp, p }] = matches.values();
  const id = crypto.randomBytes(12).toString('hex');
  const ext = path.extname(name).slice(1).toLowerCase();
  const subtype = { mov: 'quicktime', m4v: 'x-m4v', mkv: 'x-matroska', avi: 'x-msvideo', mpg: 'mpeg' }[ext] || ext;
  const file = { id, name, size: sample.size, type: 'video/' + subtype, localVideo: true };
  const root = createAttachmentDir(dir, id);
  try {
    // 独立于可下载的普通附件。聊天记录、下载接口和微信不会得到原路径或文件内容。
    fs.writeFileSync(path.join(root, 'video-reference.json'), JSON.stringify({ file, source, stamp }), { flag: 'wx', mode: 0o600 });
    if (picked.length && !selected) used.add(p);
    return file;
  } catch (err) {
    fs.rmSync(root, { recursive: true, force: true });
    throw err;
  }
}

// undefined 是旧附件或未知编号，null 是失效引用。每次发送、引用和构造成员上下文都复核。
export function readVideo(dir, id) {
  if (typeof id !== 'string' || !FILE_ID_RE.test(id)) return;
  const ref = path.join(dir, id, 'video-reference.json');
  if (!fs.existsSync(ref)) return;
  try {
    for (const folder of [dir, path.dirname(dir), path.dirname(path.dirname(dir)), path.join(dir, id)]) {
      if (!fs.lstatSync(folder).isDirectory()) return null;
    }
    const st = fs.lstatSync(ref);
    if (!st.isFile() || st.size > 16384) return null;
    const { file, source, stamp } = JSON.parse(fs.readFileSync(ref, 'utf8'));
    if (file.id !== id || file.localVideo !== true || !video.videoName(file.name) ||
        path.basename(source).normalize('NFC') !== file.name || !stamp || inspect(source) !== stamp) return null;
    return { file, source };
  } catch { return null; }
}
