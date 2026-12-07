import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const FILE_ID_RE = /^[a-f0-9]{24}$/;
export const CHAT_IMAGE_ID_RE = /^[a-f0-9]{16}s?\.(png|jpg|gif|webp)$/;
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.xml', '.yaml', '.yml', '.log', '.srt', '.vtt']);
const exec = promisify(execFile);
const OFFICE_PARTS = {
  '.odt': ['content.xml'],
  '.docx': ['word/document.xml'],
  '.pptx': ['ppt/slides/slide*.xml'],
  '.xlsx': ['xl/sharedStrings.xml', 'xl/worksheets/sheet*.xml'],
};
const PDFKIT = `ObjC.import('PDFKit');
function run(args) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(args[0]));
  let text = '';
  for (let page = 0; page < Math.min(30, Number(doc.pageCount)) && text.length < 100000; page++) {
    text += (ObjC.unwrap(doc.pageAtIndex(page).string) || '') + '\\n';
  }
  return text;
}`;

export function attachmentName(header) {
  let name;
  try { name = decodeURIComponent(String(header || '')).normalize('NFC'); }
  catch { return ''; }
  if (!name || Buffer.byteLength(name) > 240 || /[\x00-\x1f\x7f/\\:*?"<>|]/.test(name) || /[. ]$/.test(name)) return '';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return '';
  return name;
}

export function attachmentPath(dir, file) {
  return path.join(dir, file.id, 'original', file.name);
}

export function attachmentTextPath(dir, file) {
  return path.join(dir, file.id, 'text.txt');
}

function xmlText(value) {
  return value.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|apos);/g, (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity]);
}

function spreadsheetText(xml) {
  const shared = [...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((cell) => xmlText(cell[1]));
  return [...xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)].map((row) => {
    return [...row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map((cell) => {
      const value = /<v>([\s\S]*?)<\/v>/.exec(cell[2])?.[1];
      const displayed = /\bt="s"/.test(cell[1]) ? shared[Number(value)] : value ?? cell[2];
      return xmlText(displayed || '');
    }).join('\t');
  }).join('\n');
}

async function extractText(file) {
  const ext = path.extname(file).toLowerCase();
  const options = { timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true };
  try {
    if (ext === '.pdf') {
      const result = await exec('pdftotext', ['-f', '1', '-l', '30', '-layout', file, '-'], options).catch((err) => {
        if (err.code === 'ENOENT' && process.platform === 'darwin') return exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PDFKIT, file], options);
        throw err;
      });
      return result.stdout.trim();
    }
    const parts = OFFICE_PARTS[ext];
    if (!parts) return '';
    const xml = (await exec('unzip', ['-p', file, ...parts], options).catch((err) => {
      // 部分工作簿没有共享字符串表，unzip 仍会输出工作表。
      if (err.code === 11 && err.stdout) return { stdout: err.stdout };
      throw err;
    })).stdout;
    if (ext === '.xlsx') return spreadsheetText(xml).trim();
    return xmlText(xml.replace(/<\/(?:w:p|a:p|text:p)>/g, '\n')).trim();
  } catch {
    return '';
  }
}

export function createAttachmentDir(dir, id) {
  if (!FILE_ID_RE.test(id)) throw new Error('附件编号无效');
  const root = path.join(dir, id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const directory of [dir, path.dirname(dir), path.dirname(path.dirname(dir))]) {
    if (!fs.lstatSync(directory).isDirectory()) throw new Error('附件存储目录无效');
  }
  fs.mkdirSync(root, { mode: 0o700 });
  return root;
}

export async function saveAttachment(dir, name, type, data) {
  const id = crypto.randomBytes(12).toString('hex');
  const root = createAttachmentDir(dir, id);
  const file = { id, name, type, size: data.length };
  try {
    const original = attachmentPath(dir, file);
    fs.mkdirSync(path.dirname(original), { mode: 0o700 });
    fs.writeFileSync(original, data, { flag: 'wx', mode: 0o600 });
    const raw = await extractText(original);
    const text = raw.slice(0, 100000);
    if (text) {
      fs.writeFileSync(attachmentTextPath(dir, file), text, { flag: 'wx', mode: 0o600 });
      file.extracted = true;
      const pdf = path.extname(name).toLowerCase() === '.pdf';
      file.excerptScope = pdf ? '仅抽取前 30 页以内、最多 100000 字符，扫描页可能缺字'
        : raw.length > text.length ? '仅前 100000 字符' : '文档抽取文字，格式和插图请核对原件';
      file.partial = pdf || raw.length > text.length;
      file.originalSha256 = crypto.createHash('sha256').update(data).digest('hex');
      file.extractedSha256 = crypto.createHash('sha256').update(text).digest('hex');
    }
    fs.writeFileSync(path.join(root, 'metadata.json'), JSON.stringify(file), { flag: 'wx', mode: 0o600 });
    return file;
  } catch (err) {
    fs.rmSync(root, { recursive: true, force: true });
    throw err;
  }
}

export function readAttachment(dir, id) {
  if (typeof id !== 'string' || !FILE_ID_RE.test(id)) return null;
  try {
    for (const directory of [dir, path.dirname(dir), path.dirname(path.dirname(dir))]) {
      if (!fs.lstatSync(directory).isDirectory()) return null;
    }
    const base = fs.realpathSync(dir);
    const root = path.join(base, id);
    const metadata = path.join(root, 'metadata.json');
    if (fs.realpathSync(metadata) !== metadata || !fs.statSync(metadata).isFile()) return null;
    const file = JSON.parse(fs.readFileSync(metadata, 'utf8'));
    if (file.id !== id || typeof file.name !== 'string' || attachmentName(encodeURIComponent(file.name)) !== file.name) return null;
    const original = attachmentPath(base, file);
    if (fs.realpathSync(original) !== original || !fs.statSync(original).isFile()) return null;
    return file;
  } catch {
    return null;
  }
}

export function readChatImage(dir, id) {
  if (typeof id !== 'string' || !CHAT_IMAGE_ID_RE.test(id)) return null;
  try {
    if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(path.dirname(dir)).isDirectory()) return null;
    const file = path.join(fs.realpathSync(dir), id);
    if (fs.realpathSync(file) !== file) return null;
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size ? { id, type: IMAGE_TYPES[path.extname(id)], path: file, size: stat.size, stat } : null;
  } catch {
    return null;
  }
}

// 限量读取上传文件中的文字；已抽取的文档文字和纯文本共用同一限制。
export function readAttachmentExcerpt(dir, id, limit) {
  const file = readAttachment(dir, id);
  if (!file) return null;
  if (!file.extracted && !file.type?.startsWith('text/') && !TEXT_EXTENSIONS.has(path.extname(file.name).toLowerCase())) return null;
  let fd;
  try {
    const root = fs.realpathSync(dir);
    const source = file.extracted ? attachmentTextPath(root, file) : attachmentPath(root, file);
    if (fs.realpathSync(source) !== source || !fs.lstatSync(source).isFile()) return null;
    fd = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const { size } = fs.fstatSync(fd);
    const bytes = Buffer.alloc(Math.min(size, limit));
    const read = fs.readSync(fd, bytes, 0, bytes.length, 0);
    const text = bytes.subarray(0, read).toString('utf8').trim();
    return text && !text.includes('\0') ? { text, truncated: read < size || !!file.partial, ...(file.excerptScope && { scope: file.excerptScope }) } : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
