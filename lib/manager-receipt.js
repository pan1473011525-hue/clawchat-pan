// 总管派单的公开回执。协议是数据，不能创建新派单、扩大权限或代替交付物。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { attachmentPath, attachmentTextPath, readAttachment, readChatImage } from './attachments.js';
import { publicPart } from './private-reply.js';
import { projectMedia } from './manager-media.js';
import { expectsDraft } from './manager-draft.js';

const fence = '\x60\x60\x60';
const marker = fence + 'clawchat-receipt';
const supported = new Set(['make', 'plan', 'review', 'draft-retry']);
const nonempty = (s, max) => typeof s === 'string' && s.trim().length > 0 && s.length <= max;
const hash = data => createHash('sha256').update(data).digest('hex');
const obj = v => v && typeof v === 'object' && !Array.isArray(v);
const only = (o, keys) => obj(o) && Object.keys(o).every(k => keys.includes(k));
const digest = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const positive = new Set(['delivered', 'pass', 'changes']);
const statuses = new Set(['delivered', 'needs_input', 'failed', 'pass', 'changes', 'insufficient']);

export function receiptPrompt(order) {
  if (!order?.managerTaskId || !supported.has(order.managerKind)) return '';
  const review = order.managerKind === 'review';
  const sample = {
    v: 1,
    attempt: order.managerTaskId,
    version: order.managerWork?.version ?? null,
    status: review ? 'insufficient' : 'delivered',
    evidence: review ? [] : [{ type: 'body' }],
  };
  return [
    '本次总管派单使用回执协议 v1。公开正文严格遵守本轮要求的内容和格式，包括只答指定文字。正文后另附一个 clawchat-receipt 代码块，程序会在发布前移除该块，不计入公开正文。回执不是发件或派单授权。',
    review
      ? 'status 只能是 pass、changes、insufficient。写明你实际核对了什么。通过或退改须引用本版前置公开交付的消息 seq，目视审图应列出实际收到的每个 image id。证据不足用 insufficient。'
      : 'status 只能是 delivered、needs_input、failed。只有已经交付内容才用 delivered。缺材料或只能承诺以后完成用 needs_input，执行失败用 failed。后两项说明原因，evidence 为空。',
    'evidence 可列 {"type":"body"} 指当前公开正文，或增加 quote 逐字引用其中的完整正文段；{"type":"message","seq":数字,"quote":"公开原文"}；{"type":"attachment","id":"本回执的上传附件ID"}；{"type":"file","name":"本次公开交付的原文件名"}；审图用 {"type":"image","id":"实际收到的图片ID"}。文件哈希由应用按原件计算，可附 sha256 供比对。普通正文去掉协议后应能独立阅读。不要照抄样例状态。',
    '状态只描述你本人的本次分工。制作人已交原件、下一步等待另一位独立审校或老板批准外发时，制作回执应为 delivered，不能代审或自行外发。可选 reason 字段只说明原因。使用 file 时按原任务指定格式在正文逐行列出「交付文件：题材原名｜项目内绝对路径」；无题材清单时列「交付文件：项目内绝对路径」。只交文字时用 body，无须写文件。',
    marker,
    JSON.stringify(sample),
    fence,
  ].join('\n');
}

// 仅识别顶层、末尾且唯一的协议块。坏块留标记，不能再按旧正文或“通过”验收。
export function splitMemberReceipt(value) {
  const text = publicPart(value, { strict: true });
  const lines = text.split(/\r?\n/u);
  let open = null,
    start = -1,
    end = -1,
    duplicate = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (open) {
      if (new RegExp('^ {0,3}' + open.char + '{' + open.size + ',}\\s*$', 'u').test(line)) {
        if (open.receipt) end = i;
        open = null;
      }
      continue;
    }
    const m = /^ {0,3}(\x60{3,}|~{3,})([^\r\n]*)$/u.exec(line);
    if (!m) continue;
    const receipt = m[2].trim().toLowerCase() === 'clawchat-receipt';
    if (receipt) {
      if (start !== -1) duplicate = true;
      else start = i;
    }
    open = { char: m[1][0], size: m[1].length, receipt };
  }
  if (start < 0) return { text, receipt: null };
  const body = lines.slice(0, start).join('\n').trim();
  if (duplicate || end !== lines.length - 1 || end <= start || lines.length - start > 140)
    return { text: body, receipt: { invalid: true } };
  const json = lines.slice(start + 1, end).join('\n');
  try {
    if (json.length > 12000) throw Error();
    const r = JSON.parse(json);
    if (
      !only(r, ['v', 'attempt', 'version', 'status', 'evidence', 'reason']) ||
      (r.reason !== undefined && !nonempty(r.reason, 1200)) ||
      r.v !== 1 ||
      !nonempty(r.attempt, 180) ||
      !(r.version === null || (Number.isSafeInteger(r.version) && r.version >= 0)) ||
      !statuses.has(r.status) ||
      !Array.isArray(r.evidence) ||
      r.evidence.length > 16
    )
      throw Error();
    for (const ref of r.evidence) {
      if (
        !obj(ref) ||
        typeof ref.type !== 'string' ||
        !['body', 'message', 'attachment', 'file', 'image'].includes(ref.type) ||
        !{
          body: () => only(ref, ['type', 'quote']) && (ref.quote === undefined || nonempty(ref.quote, 8000)),
          message: () =>
            only(ref, ['type', 'seq', 'quote']) &&
            Number.isSafeInteger(ref.seq) &&
            ref.seq >= 0 &&
            nonempty(ref.quote, 8000),
          attachment: () =>
            only(ref, ['type', 'id', 'sha256']) &&
            nonempty(ref.id, 100) &&
            (ref.sha256 === undefined || digest(ref.sha256)),
          file: () =>
            only(ref, ['type', 'name', 'sha256']) &&
            nonempty(ref.name, 255) &&
            path.basename(ref.name) === ref.name &&
            !/[\\/\x00-\x1f]/u.test(ref.name) &&
            (ref.sha256 === undefined || digest(ref.sha256)),
          image: () =>
            only(ref, ['type', 'id', 'sha256']) &&
            nonempty(ref.id, 100) &&
            (ref.sha256 === undefined || digest(ref.sha256)),
        }[ref.type]()
      )
        throw Error();
    }
    return { text: body, receipt: r };
  } catch {
    return { text: body, receipt: { invalid: true } };
  }
}

// 只为宿主已经解析并限界的上传或本轮成品读原件。按块散列，读前读后均核对身份。
function original(file, readText = false) {
  let fd;
  try {
    if (fs.realpathSync(file) !== file) return null;
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)
    );
    const before = fs.fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size < 1n || before.size > 100n * 1024n * 1024n)
      return null;
    const h = createHash('sha256'),
      buf = Buffer.allocUnsafe(65536);
    let n,
      count = 0,
      first;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      if (!count && readText) first = Buffer.from(buf.subarray(0, Math.min(n, 16384)));
      count += n;
      if (count > Number(before.size)) return null;
      h.update(buf.subarray(0, n));
    }
    const same = s => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'].every(k => s[k] === before[k]);
    if (
      count !== Number(before.size) ||
      !same(fs.fstatSync(fd, { bigint: true })) ||
      !same(fs.lstatSync(file, { bigint: true })) ||
      fs.realpathSync(file) !== file
    )
      return null;
    return { sha256: h.digest('hex'), text: first?.includes(0) ? '' : first?.toString('utf8') || '' };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
export const contentHash = hash;
export const originalHash = file => original(file)?.sha256;

// 普通派单的项目文件必须是成员在本条公开回执中列出的本次新文件。
// 媒体派单与复用原图沿用各自已有的清单校验，不能降级到这个入口。
export function declaredNewFiles(room, text, startedAt, previous = []) {
  if (!Number.isFinite(startedAt)) return [];
  const found = new Map();
  for (const match of text.matchAll(/^交付文件[：:][ \t]*(.+)$/gmu)) {
    const name = match[1].trim().replace(/^\x60([^\x60]+)\x60$/u, '$1');
    if (!path.isAbsolute(name) || name.split(path.sep).some(p => p.startsWith('.'))) continue;
    for (const source of projectMedia([room], name)) {
      try {
        if (source.file !== name) continue;
        const stat = fs.statSync(name);
        const before = previous.find(p => p.file === source.file);
        if (before) {
          if (stat.mtimeMs < startedAt - 1) continue;
          const after = originalHash(source.file);
          if (!after || after === before.sha256) continue;
        } else if (stat.birthtimeMs < startedAt - 1) continue;
        found.set(source.file, source);
      } catch {}
    }
  }
  return [...found.values()];
}

// 改版沿用文件名时，仅为同群同作者在该派单较早版本公开列出的文件留指纹。
// 比较发生在新一轮执行之前与之后。取图、复用和补稿仍使用各自原有的证明。
export function previousReceiptFiles(manager, task) {
  if (
    !task.attemptId ||
    task.draftRetry ||
    task.retrieval ||
    task.mediaDelivery ||
    task.imageItems?.length ||
    !manager.grant(task.roomId, 'read')
  )
    return [];
  const earlier = manager.store
    .getMessages(task.roomId)
    .findLast(
      m =>
        publicMessage(m) &&
        m.from === task.agent &&
        (m.managerResultId === task.id || m.managerResultId?.startsWith(task.id + '@v')) &&
        m.memberReceipt?.attempt === m.managerResultId &&
        Number.isInteger(m.memberReceipt.version) &&
        m.memberReceipt.version < task.workVersion
    );
  if (!earlier) return [];
  const room = manager.store.getRoom(task.roomId);
  return declaredNewFiles(room, publicPart(earlier.text, { strict: true }), 0)
    .slice(0, 16)
    .flatMap(s => {
      const sha256 = originalHash(s.file);
      return sha256 ? [{ file: s.file, sha256 }] : [];
    });
}

const publicMessage = m => m && !m.pm && !m.dm && !m.node && m.from !== 'system' && m.from !== 'user';
export function receiptEvidence(manager, task, msg, { files = [], reviewImageIds = [] } = {}) {
  const r = msg?.memberReceipt;
  if (!r) return null;
  const review = task.role === 'review',
    bad = { status: review ? 'insufficient' : 'invalid', proof: [], text: '' };
  const attempt = task.attemptId || task.id;
  if (
    !publicMessage(msg) ||
    msg.from !== task.agent ||
    msg.managerResultId !== attempt ||
    r.invalid ||
    r.attempt !== attempt ||
    r.version !== (task.workVersion ?? null) ||
    (review
      ? !['pass', 'changes', 'insufficient'].includes(r.status)
      : !['delivered', 'needs_input', 'failed'].includes(r.status))
  )
    return bad;
  const visible = publicPart(msg.text, { strict: true }).trim(),
    proof = [],
    texts = [];
  if (!positive.has(r.status)) return { status: r.status, proof, text: visible };
  if (!r.evidence.length || (review && !visible)) return bad;
  const rows = manager.store.getMessages(task.roomId),
    dir = manager.store.uploadsDir(task.roomId);
  const steps = manager.store.getState(task.roomId).taskPlan?.steps || [];
  const depIds = new Set(task.dependsOn || []),
    dependencies = manager.state.requests
      .flatMap(q => q.tasks)
      .filter(
        d =>
          depIds.has(d.id) &&
          d.roomId === task.roomId &&
          d.workId === task.workId &&
          d.workVersion === task.workVersion &&
          d.state === 'done' &&
          !d.partial
      );
  for (const ref of r.evidence) {
    if (ref.type === 'body' || ref.type === 'message') {
      let source = msg;
      if (ref.type === 'message') {
        source = rows.find(m => m.seq === ref.seq);
        if (!publicMessage(source) || source.seq >= msg.seq) return bad;
        if (review) {
          const matched = dependencies.some(
            d =>
              d.agent === source.from &&
              (source.managerResultId === (d.attemptId || d.id) ||
                (d.followStep &&
                  steps.some(
                    s =>
                      s.id === d.followStep &&
                      !s.superseded &&
                      s.workVersion === task.workVersion &&
                      s.resultSeq === source.seq
                  )))
          );
          if (!matched) return bad;
        } else if (
          source.from !== task.agent ||
          !(
            source.managerResultId === attempt ||
            rows.some(
              o =>
                o.seq === source.replyTo?.seq &&
                o.seq < source.seq &&
                o.from === 'user' &&
                !o.dm &&
                !o.pm &&
                o.managerTaskId === attempt
            )
          )
        )
          return bad;
      }
      const body = publicPart(source.text, { strict: true }),
        quote = ref.quote ?? body;
      if (!nonempty(quote, 16000) || !body.includes(quote)) return bad;
      texts.push(quote);
      proof.push({ type: ref.type, seq: source.seq, sha256: hash(quote) });
    } else {
      let file,
        name,
        id = ref.id,
        expected,
        attachment;
      if (ref.type === 'attachment') {
        if (!msg.files?.some(f => f.id === id)) return bad;
        const entry = readAttachment(dir, id);
        if (!entry) return bad;
        attachment = entry;
        file = attachmentPath(fs.realpathSync(dir), entry);
        name = entry.name;
      } else if (ref.type === 'image') {
        const image = task.reviewInput?.evidence?.find(i => i.id === id);
        if (!review || !image || !task.reviewInput.allowed || !reviewImageIds.includes(id)) return bad;
        const actual = readChatImage(dir, id);
        if (!actual) return bad;
        file = actual.path;
        name = image.item;
        if (!digest(image.sha256)) return bad;
        expected = image.sha256;
      } else {
        const matches = files.filter(s => s.name === ref.name);
        if (matches.length !== 1) return bad;
        file = matches[0].file;
        name = ref.name;
      }
      const data = original(file, expectsDraft(task) && /\.(?:txt|md|markdown)$/iu.test(name));
      if (!data || (expected && expected !== data.sha256) || (ref.sha256 && ref.sha256 !== data.sha256))
        return bad;
      const { sha256 } = data;
      let body = data.text;
      if (expectsDraft(task) && attachment?.extracted && /\.(?:docx|odt|pdf)$/iu.test(name)) {
        const extract = original(attachmentTextPath(fs.realpathSync(dir), attachment), true);
        if (sha256 !== attachment.originalSha256 || !extract || extract.sha256 !== attachment.extractedSha256)
          return bad;
        body = extract.text;
      }
      proof.push({ type: ref.type, name, sha256, ...(id && { id }) });
      if (body) texts.push(publicPart(body, { strict: true }));
    }
  }
  if (review) {
    if (!proof.some(p => ['message', 'image'].includes(p.type))) return bad;
    if (
      task.reviewInput?.required &&
      (!task.reviewInput.expected.length ||
        task.reviewInput.evidence.length !== task.reviewInput.expected.length ||
        !task.reviewInput.evidence.every(i => proof.some(p => p.type === 'image' && p.id === i.id)))
    )
      return bad;
  }
  return {
    status: r.status,
    proof,
    text: review ? visible : texts.join('\n\n') || (expectsDraft(task) ? '' : visible),
  };
}

// 明确列出附件时，只登记引用到的原件。正文清单仍使用原有的逐项核对。
export function receiptSources(sources, proof, delivery) {
  const artifacts = proof.filter(p => p.type === 'file' || p.type === 'attachment');
  if (!artifacts.length) return delivery.receipt ? [] : sources;
  return sources.filter(s =>
    artifacts.some(
      p => p.name === s.name && (!p.id || path.basename(path.dirname(path.dirname(s.file))) === p.id)
    )
  );
}

// 持久清单与立即回传使用同一份核准集合，避免未指名的样图进入后续审校或取件。
export function certifiedSources(sources, proof, delivery = {}) {
  const artifacts = proof.filter(p => p.type === 'file' || p.type === 'attachment');
  return receiptSources(sources, proof, delivery).flatMap(s => {
    const sha256 = originalHash(s.file);
    return sha256 && (!artifacts.length || artifacts.some(p => p.name === s.name && p.sha256 === sha256))
      ? [{ ...s, receiptSha256: sha256 }]
      : [];
  });
}
