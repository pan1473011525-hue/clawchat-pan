// 老板明确授权复制项目内的指定原图时，先封存来源摘要和交付目录已有的名字。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DATA_DIR } from './store.js';
import { rasterFormat } from './codex-image.js';
import { isProtectedMediaPath, underProtectedRoot, underViewRoot } from './media-view-paths.js';
import { citedOnly, hypothetical } from './manager-language.js';

const extensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const comparisonName = name =>
  ['darwin', 'win32'].includes(process.platform) ? name.normalize('NFC').toLowerCase() : name;
const identity = stat => stat.dev + ':' + stat.ino;
const stable = (a, b) =>
  identity(a) === identity(b) && a.size === b.size && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs;
const token = /“([^”\n]+)”|「([^」\n]+)」|‘([^’\n]+)’|"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`/gu;

function instruction(text) {
  if (
    typeof text !== 'string' ||
    !/复用/u.test(text) ||
    /[？?]/u.test(text) ||
    citedOnly(text) ||
    hypothetical(text)
  )
    return null;
  const clauses = text.split(/[，,。；;！？!?\n]|而是|但是/u);
  const denied =
    /(?:不要|不得|不许|不用|不准|不能|不授权|不同意|禁止|没(?:有)?(?:说|授权|许可)|未(?:获|经)?(?:授权|许可))\s*(?:(?:再|直接|擅自|自行|继续|允许|授权|许可)\s*)*(?:(?:将|把)[^改生制，,。；;]{1,20})?(?:复用|复制|拷贝)/u;
  if (clauses.some(s => denied.test(s))) return null;
  const copy = /复制|拷贝/u.test(text);
  if (
    !copy &&
    !/复用\s*(?:本(?:次|测试)?项目|当前项目|项目|原图|原件|这(?:批|些|[零一二两三四五六七八九十\d]+张)图)/u.test(
      text
    )
  )
    return null;
  if (!copy || !/新建|新创建/u.test(text)) return { invalid: true };
  const sources = new Set(),
    targets = new Set();
  for (const match of text.matchAll(token)) {
    const before = text
      .slice(0, match.index)
      .split(/[，,。；;\n]/u)
      .at(-1)
      .trim();
    const name = match
      .slice(1)
      .find(x => x !== undefined)
      .trim();
    if (
      /(?:复用\s*(?:本(?:次|测试)?项目|当前项目|项目)?\s*(?:中|内|下|里的|中的|内的|下的|的)?\s*|(?:来源|源)(?:文件夹|目录)\s*(?:为|是|[：:])\s*)$/u.test(
        before
      )
    )
      sources.add(name);
    const destination =
      /(?:复制|拷贝)(?:至|到|进|入)\s*(?:(?:本(?:次|测试)?项目|当前项目|项目)(?:中|内|下)?(?:的)?)?\s*新(?:建|创建)(?:的|一个)?\s*(?:(?:目标|交付|输出)?(?:文件夹|目录)\s*(?:为|是|[：:])?)?$/u;
    const labeled =
      /(?:新(?:建|创建)(?:的|一个)?\s*(?:目标|交付|输出)(?:文件夹|目录)\s*(?:为|是|[：:])?|(?:目标|交付|输出)(?:文件夹|目录)\s*(?:为|是|[：:])\s*新(?:建|创建)(?:的)?)$/u;
    if (destination.test(before) || labeled.test(before)) targets.add(name);
  }
  // 无引号时仅接受明确的目录字段或带目录后缀的项目路径，其他提及不会扩大原件授权。
  const fields = [
    [sources, /(?:来源|源)(?:文件夹|目录)\s*[：:]\s*([^\s，,。；;“「‘"'`]+)/gu],
    [
      sources,
      /复用(?:本(?:次|测试)?项目|当前项目|项目)(?:中|内|下|的)?\s*([^\s，,。；;“「‘"'`]+?)(?:目录|文件夹)(?:中|内|下|里)/gu,
    ],
    [targets, /新(?:建|创建)(?:的)?(?:目标|交付|输出)(?:目录|文件夹)\s*[：:]\s*([^\s，,。；;“「‘"'`]+)/gu],
    [
      targets,
      /(?:复制|拷贝)(?:至|到)(?:本(?:测试)?项目|项目)?(?:中|内|下)?新建(?:的)?\s*([^\s，,。；;“「‘"'`]+?)(?:目录|文件夹)(?:[，,。；;\s]|$)/gu,
    ],
  ];
  for (const [names, pattern] of fields) for (const match of text.matchAll(pattern)) names.add(match[1]);
  if (sources.size !== 1 || targets.size !== 1) return { invalid: true };
  return { from: [...sources][0], to: [...targets][0] };
}

function projectDirectory(root, cwd, name) {
  if (!name || name.split(/[\\/]/u).some(s => s === '..') || /[\x00-\x1f]/u.test(name))
    throw Error('项目目录无效');
  const relative = path.isAbsolute(name) ? path.relative(underViewRoot(name, root) ? root : cwd, name) : name;
  const dir = path.resolve(root, relative);
  const parts = path.relative(root, dir).split(path.sep);
  if (
    !underViewRoot(dir, root) ||
    dir === root ||
    parts.some(p => p.startsWith('.')) ||
    isProtectedMediaPath(dir, dir)
  )
    throw Error('目录不在公开项目内');
  const data = fs.existsSync(DATA_DIR) ? fs.realpathSync(DATA_DIR) : DATA_DIR;
  if (underProtectedRoot(dir, data) && !underProtectedRoot(dir, path.join(data, 'projects')))
    throw Error('不能读取聊天数据目录');
  return dir;
}

function checkedDirectory(root, dir, allowMissing) {
  let current = root;
  for (const part of path.relative(root, dir).split(path.sep)) {
    current = path.join(current, part);
    try {
      if (!fs.lstatSync(current).isDirectory()) return false;
    } catch (e) {
      if (e.code === 'ENOENT' && allowMissing) return true;
      throw e;
    }
  }
  return fs.realpathSync(dir) === dir;
}

function fingerprint(file, expected) {
  let fd;
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)
    );
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      !stat.ino ||
      !stat.size ||
      stat.size > 25 * 1024 * 1024 ||
      (expected && !stable(expected, stat))
    )
      return null;
    const bytes = fs.readFileSync(fd);
    const ext = path
      .extname(file)
      .slice(1)
      .toLowerCase()
      .replace(/^jpeg$/, 'jpg');
    if (
      rasterFormat(bytes)?.[0] !== ext ||
      !stable(stat, fs.fstatSync(fd)) ||
      fs.realpathSync(file) !== file ||
      !stable(stat, fs.lstatSync(file))
    )
      return null;
    return { inode: identity(stat), sha256: createHash('sha256').update(bytes).digest('hex') };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function captureReuse(room, text, items, canInspect = true) {
  const order = instruction(text);
  if (!order || !items?.length) return null;
  // 已明确指定复制来源时，即使某个来源缺失，也不能把一张刚改过时间的无关图当作替代品。
  const invalid = { version: 1, valid: false };
  if (order.invalid || !canInspect) return invalid;
  try {
    const root = fs.realpathSync(room.cwd);
    const from = projectDirectory(root, room.cwd, order.from),
      to = projectDirectory(root, room.cwd, order.to);
    if (
      underProtectedRoot(from, to) ||
      underProtectedRoot(to, from) ||
      !checkedDirectory(root, from, false) ||
      !checkedDirectory(root, to, true)
    )
      return invalid;
    const targetInode = fs.existsSync(to) ? identity(fs.lstatSync(to)) : null;
    const existing = targetInode ? fs.readdirSync(to) : [];
    const occupied = existing.map(name => ({
      name: comparisonName(name),
      inode: identity(fs.lstatSync(path.join(to, name))),
    }));
    const candidates = fs
      .readdirSync(from, { withFileTypes: true })
      .filter(
        entry =>
          entry.isFile() &&
          !entry.name.startsWith('.') &&
          extensions.has(path.extname(entry.name).toLowerCase())
      );
    const entries = [];
    for (const item of items) {
      const found = candidates.filter(e =>
        [e.name, path.parse(e.name).name].some(s => s.normalize('NFC') === item.normalize('NFC'))
      );
      if (found.length !== 1) continue;
      const name = found[0].name;
      const print = fingerprint(path.join(from, name));
      if (print) entries.push({ item, name, ...print });
    }
    if (entries.length !== items.length || new Set(entries.map(entry => entry.inode)).size !== items.length)
      return invalid;
    return {
      version: 1,
      valid: true,
      root,
      rootInode: identity(fs.statSync(root)),
      from,
      to,
      targetInode,
      occupied,
      entries,
    };
  } catch {
    return invalid;
  }
}

export function verifiedReuse(room, proof, item, declared, file, stat) {
  if (!proof?.valid || proof.version !== 1) return false;
  try {
    if (
      fs.realpathSync(room.cwd) !== proof.root ||
      identity(fs.statSync(proof.root)) !== proof.rootInode ||
      !checkedDirectory(proof.root, proof.to, false) ||
      (proof.targetInode && proof.targetInode !== identity(fs.lstatSync(proof.to)))
    )
      return false;
    const name = path.basename(file),
      expected = proof.entries.find(e => e.item === item);
    if (
      !expected ||
      path.dirname(file) !== proof.to ||
      !extensions.has(path.extname(name).toLowerCase()) ||
      path.extname(name).toLowerCase() !== path.extname(expected.name).toLowerCase()
    )
      return false;
    if (
      ![path.resolve(room.cwd, declared), path.resolve(proof.root, declared)].some(
        p => p === file || p === path.join(room.cwd, path.relative(proof.root, file))
      )
    )
      return false;
    const stem = path.parse(name).name.normalize('NFC'),
      original = path.parse(expected.name).name.normalize('NFC');
    if (stem !== original && stem.replace(/^\d{1,3}[_\- .、]+/u, '') !== original) return false;
    if (
      proof.entries.some(e => e.inode === identity(stat)) ||
      proof.occupied.some(old => old.name === comparisonName(name) || old.inode === identity(stat))
    )
      return false;
    return fingerprint(file, stat)?.sha256 === expected.sha256;
  } catch {
    return false;
  }
}
