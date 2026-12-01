import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const FILE_ID_RE = /^[a-f0-9]{24}$/;
const exec = promisify(execFile);
const OFFICE_PARTS = {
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
    return xmlText(xml.replace(/<\/(?:w:p|a:p)>/g, '\n')).trim();
  } catch {
    return '';
  }
}

export async function saveAttachment(dir, name, type, data) {
  const id = crypto.randomBytes(12).toString('hex');
  const root = path.join(dir, id);
  const file = { id, name, type, size: data.length };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const directory of [dir, path.dirname(dir), path.dirname(path.dirname(dir))]) {
    if (!fs.lstatSync(directory).isDirectory()) throw new Error('附件存储目录无效');
  }
  fs.mkdirSync(root, { mode: 0o700 });
  try {
    const original = attachmentPath(dir, file);
    fs.mkdirSync(path.dirname(original), { mode: 0o700 });
    fs.writeFileSync(original, data, { flag: 'wx', mode: 0o600 });
    const text = (await extractText(original)).slice(0, 100000);
    if (text) {
      fs.writeFileSync(attachmentTextPath(dir, file), text, { flag: 'wx', mode: 0o600 });
      file.extracted = true;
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
