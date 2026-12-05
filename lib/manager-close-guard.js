// 结案检查只读取本版，不补件、不派单、不发送。请求完成与老板验收整项分别记录。
import fs from 'node:fs';
import path from 'node:path';
import { mediaIdentity, projectMedia, mediaGroup } from './manager-media.js';
import { attachmentPath, readAttachment, readChatImage } from './attachments.js';
import { originalHash } from './manager-receipt.js';
import { tr } from './i18n.js';
import { workspaceRoots } from './workspaces.js';

// 在收件当时固定清单中的每份原件。旧清单不在稍后浏览时倒补哈希。
export function sealManifest(manifest) {
  const result = { ...manifest, sources: (manifest.sources || []).map(s => ({ ...s, receiptSha256: originalHash(s.file) })) };
  if (result.sources.some(s => !s.receiptSha256)) result.issue = 'unverified';
  return result;
}

export function inspectManifest(store, roomId, manifest, items = []) {
  if (!manifest || manifest.issue || manifest.missing?.length || !manifest.sources?.length) return false;
  const room = store.getRoom(roomId);
  if (
    !room ||
    (items.length &&
      (manifest.sources.length !== items.length ||
        !items.every((item, i) => manifest.sources[i].item === item)))
  )
    return false;
  try {
    return manifest.sources.every(s => {
      if (s.roomId !== roomId || !s.file || (!s.stamp && !s.receiptSha256)) return false;
      const real = fs.realpathSync(s.file);
      const upload = store.uploadsDir?.(roomId);
      if (
        real !== s.file ||
        (!projectMedia([room], real).some(x => x.file === real) &&
          !(upload && fs.existsSync(upload) && path.dirname(real) === fs.realpathSync(upload)))
      )
        return false;
      const st = fs.lstatSync(real);
      return (
        st.isFile() &&
        st.nlink === 1 &&
        st.size > 0 &&
        (!s.stamp || s.stamp === mediaIdentity(st)) &&
        (!s.receiptSha256 || s.receiptSha256 === originalHash(real))
      );
    });
  } catch {
    return false;
  }
}

// 旧文本回执也能关联公开的真实文件。图片快照必须能追溯到这条回执所附的图片编号。
export function captureArtifactProof(store, roomId, msg, sources, attempt) {
  if (!msg || msg.dm || msg.pm || !sources.length) return null;
  const files = [];
  for (const s of sources) {
    let proof;
    const pic = [...(msg.inlineImages || []), ...(msg.images || [])].find(
      x => readChatImage(store.uploadsDir(roomId), x.id)?.path === s.file
    );
    if (pic) proof = { type: 'image', id: pic.id };
    else if (projectMedia([store.getRoom(roomId)], s.file).some(x => x.file === s.file && x.name === s.name))
      proof = { type: 'file', file: s.file };
    const sha256 = proof && originalHash(s.file);
    if (!sha256) return null;
    files.push({ ...proof, name: s.name, sha256 });
  }
  return { agent: msg.from, seq: msg.seq, attempt, files };
}
export function inspectArtifactProof(store, roomId, p) {
  const msg = store.getMessages(roomId).find(m => m.seq === p.seq && m.from === p.agent && !m.dm && !m.pm);
  const dir = store.uploadsDir(roomId);
  return (
    !!msg &&
    Array.isArray(p.files) &&
    p.files.length > 0 &&
    p.files.every(f => {
      try {
        let file;
        if (f.type === 'attachment' && msg.files?.some(a => a.id === f.id)) {
          const a = readAttachment(dir, f.id);
          if (a && a.name === f.name) file = attachmentPath(fs.realpathSync(dir), a);
        } else if (
          f.type === 'image' &&
          [...(msg.inlineImages || []), ...(msg.images || [])].some(x => x.id === f.id)
        ) {
          file = readChatImage(dir, f.id)?.path;
        } else if (f.type === 'file' && f.file) {
          if (projectMedia([store.getRoom(roomId)], f.file).some(x => x.file === f.file && x.name === f.name))
            file = f.file;
        } else if (f.type === 'file') {
          const candidates = String(msg.text)
            .split('\n')
            .filter(line => /^交付文件[：:]/u.test(line))
            .flatMap(line =>
              projectMedia(
                [store.getRoom(roomId)],
                line
                  .replace(/^交付文件[：:]\s*/u, '')
                  .split('｜')
                  .at(-1)
                  .trim()
              )
            );
          const match = candidates.filter(x => x.name === f.name);
          if (match.length === 1) file = match[0].file;
        }
        return file && originalHash(file) === f.sha256;
      } catch {
        return false;
      }
    })
  );
}

export function closeGuard(store, roomId, work, steps, { whole = true, requiredIds = null } = {}) {
  const reasons = [];
  const add = (code, ref) => reasons.push({ code, ...(ref != null && { ref }) });
  if (!work) {
    add('unknown_work');
    return { ok: false, reasons };
  }
  const current = steps.filter(
    s =>
      s.workId === work.id &&
      s.workVersion === work.version &&
      !s.superseded &&
      (!requiredIds || requiredIds.includes(s.id))
  );
  if (!current.length || requiredIds?.some(id => !current.some(s => s.id === id))) add('missing_step');
  if (whole) for (const d of work.authority?.decisions || []) if (d.status === 'open') add('needs_you', d.id);
  for (const s of current) {
    if (['queued', 'running', 'stopping', 'sending', 'draft'].includes(s.status)) {
      add('active_step', s.id);
      continue;
    }
    if (!['delivered', 'verified'].includes(s.status)) {
      add('incomplete_step', s.id);
      continue;
    }
    if (s.role === 'review' && s.verdict !== 'pass') add('review_unconfirmed', s.id);
    if (
      s.manifest ||
      (work.outputKind === 'image' && work.items?.length && s.role === 'make' && !s.textOutput)
    ) {
      if (!inspectManifest(store, roomId, s.manifest, work.items)) add('missing_artifact', s.id);
    } else if (!s.resultText?.trim() && !s.files?.some(f => f.state === 'present'))
      add('missing_evidence', s.id);
    if (s.artifactProof && !inspectArtifactProof(store, roomId, s.artifactProof))
      add('missing_artifact', s.id);
    if (
      work.outputKind === 'image' &&
      !work.items?.length &&
      s.role === 'make' &&
      !s.textOutput &&
      !s.manifest &&
      !s.artifactProof?.files?.some(f => mediaGroup(f.name) === 'image')
    )
      add('missing_artifact', s.id);
    if (s.outputs?.length) {
      const valid = s.outputs.every(name => {
        const file = s.files?.find(f => f.name === name && f.state === 'present');
        if (!file?.stamp || !s.workspace || !workspaceRoots(store.getRoom(roomId)).includes(s.workspace))
          return false;
        try {
          const base = fs.realpathSync(s.workspace),
            real = fs.realpathSync(path.join(base, name)),
            rel = path.relative(base, real);
          if (!rel || rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) return false;
          const st = fs.statSync(real, { bigint: true });
          return st.isFile() && [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/') === file.stamp;
        } catch {
          return false;
        }
      });
      if (!valid) add('missing_artifact', s.id);
    }
    if (s.transport && !['sent', 'cancelled'].includes(s.transport)) add('delivery_unconfirmed', s.id);
  }
  return { ok: reasons.length === 0, version: work.version, reasons };
}
export function guardNote(guard) {
  if (guard?.ok || !guard?.reasons?.length) return '';
  const messages = {
    active_step: tr('仍有步骤正在执行或排队。'),
    needs_you: tr('仍有需要老板决定的事项。'),
    review_unconfirmed: tr('本版审校尚未确认通过。'),
    missing_artifact: tr('本版交付文件缺失、已变化或无法核实。'),
    delivery_unconfirmed: tr('文件是否已送达尚不能确认。'),
  };
  return [...new Set(guard.reasons.map(x => messages[x.code] || tr('尚无足够的本版交付证据。')))].join(' ');
}
