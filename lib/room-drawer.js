// 群抽屉只投影公开事项。所有文件动作都从公开回执重建，不接受客户端路径。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { messageEvents } from './message-events.js';
import { groupGoal, openGroupAsks } from './manager-todos.js';
import { isGroupStep } from './room-work.js';
import { currentDecision, displayAction, reviewedForDelivery } from './manager-authority.js';
import { inspectManifest, inspectArtifactProof } from './manager-close-guard.js';
import { projectMedia, hasPrivateText, mediaGroup, deliveryKind, readMediaBytes } from './manager-media.js';
import { attachmentPath, readAttachment, readChatImage } from './attachments.js';
import { rasterFormat } from './codex-image.js';
import { directedMembers } from './assignment.js';
import { AGENTS } from './agents.js';
import { tr } from './i18n.js';

const hash = v => createHash('sha256').update(v).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });
const textFile = name => /\.(txt|md|csv|json|log)$/i.test(name);
const mediaMime = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
};
const validHash = s => /^[a-f0-9]{64}$/i.test(s || '');
const effects = {
  allow: () => tr('已允许'),
  deny: () => tr('未放行'),
  conditional: () => tr('有条件'),
  ask: () => tr('待拍板'),
};
function proofPath(store, room, msg, f) {
  const dir = store.uploadsDir(room.id);
  if (f.type === 'image') return readChatImage(dir, f.id)?.path;
  if (f.type === 'attachment') {
    const a = readAttachment(dir, f.id);
    return a && attachmentPath(fs.realpathSync(dir), a);
  }
  if (f.type !== 'file') return;
  if (f.file) return f.file;
  const matches = String(msg.text || '')
    .split('\n')
    .filter(x => /^交付文件[：:]/u.test(x))
    .flatMap(x =>
      projectMedia(
        [room],
        x
          .replace(/^交付文件[：:]\s*/u, '')
          .split('｜')
          .at(-1)
          .trim()
      )
    )
    .filter(x => x.name === f.name);
  return matches.length === 1 ? matches[0].file : null;
}
function matchesReceipt(msg, step, kind) {
  const r = msg?.memberReceipt,
    w = msg?.sourceWork || msg?.managerWork;
  if (
    !msg ||
    hasPrivateText(msg) ||
    msg.from !== step.agent ||
    (w && (w.id !== step.workId || w.version !== step.workVersion))
  )
    return false;
  const attempts = [r?.attempt, msg.managerResultId].filter(Boolean);
  return (
    attempts.every(a => a === step.id || a === step.attempt) &&
    (!r || (!r.invalid && (r.version === undefined || r.version === step.workVersion) && r.status === kind))
  );
}
function original(store, room, w, s, m) {
  // 有清单时以整份清单为准，混合回执绝不以单件替代缺件。
  if (s.manifest) {
    if (
      !inspectManifest(store, room.id, s.manifest, s.workVersion === w.version ? w.items : []) ||
      !s.manifest.sources.every(f => validHash(f.receiptSha256))
    )
      return [];
    return s.manifest.sources.map(f => ({
      file: f.file,
      name: f.name || path.basename(f.file),
      sha: f.receiptSha256,
    }));
  }
  const p = s.artifactProof;
  if (
    p &&
    p.seq === s.resultSeq &&
    p.agent === s.agent &&
    (!p.attempt || p.attempt === s.attempt || p.attempt === s.id) &&
    inspectArtifactProof(store, room.id, p)
  )
    return p.files
      .map(f => ({ file: proofPath(store, room, m, f), name: f.name, sha: f.sha256 }))
      .filter(f => f.file && validHash(f.sha));
  return [];
}
function recoveries(manager, room, w, sha, binding) {
  return (manager.state?.requests || []).some(r => {
    const tasks = (r.tasks || []).filter(
      t => t.roomId === room.id && t.workId === w.id && t.workVersion === w.version
    );
    if (
      tasks.some(
        t => t.cancelOutbound || t.recovery?.process === 'lost' || t.recovery?.artifacts === 'unverifiable'
      )
    )
      return true;
    if (!binding || r.binding !== binding) return false;
    return (
      tasks.some(t => ['partial', 'unknown'].includes(t.recovery?.delivery)) ||
      (r.deliveryJournal || []).some(
        j =>
          j.roomId === room.id &&
          j.workVersion === w.version &&
          j.sha256 === sha &&
          ['pending', 'sent', 'unknown'].includes(j.status) &&
          (!(r.tasks || []).length || tasks.some(t => [t.id, t.attemptId, r.id].includes(j.attempt)))
      )
    );
  });
}
function catalogue(manager, bridge, room, { internal = false, own = null } = {}) {
  room = manager.store.getRoom(room.id);
  if (!room || room.members.length < 2 || room.archivedAt || room.archivedJoint)
    throw fail(404, tr('本群抽屉不可用'));
  const store = manager.store,
    state = store.getState(room.id),
    msgs = store.getMessages(room.id),
    read = manager.grant(room.id, 'read');
  const idx = messageEvents(state, msgs, { read }),
    steps = state.taskPlan?.steps || [],
    works = [],
    artifacts = [];
  const channel = bridge?.artifactChannel(room.id);
  for (const w of idx.publicWorks.values()) {
    const entries = w.authority?.entries || [];
    const publicEntry = d =>
      d?.source?.kind === 'group' ||
      (d?.source?.kind === 'inbox' &&
        (w.authority.decisions || []).some(
          a =>
            a.status === 'resolved' &&
            a.action === d.action &&
            a.resolution?.source?.id === d.source.id &&
            (a.opened?.source?.kind === 'group' ||
              openGroupAsks({ entries: entries.slice(0, entries.indexOf(d)) }).has(d.action))
        ));
    const decisions = entries.filter(
      d => !d.historical && d.version === w.version && (read || publicEntry(d))
    );
    const perms = decisions.filter(d => currentDecision(w, d.action) === d);
    const visible = steps.filter(s => s.workId === w.id && (read || isGroupStep(s)));
    const safeSeq = n => Number.isInteger(n) && idx.canQuote(msgs[n]);
    const source = [
      ...decisions.map(d => (d.source?.kind === 'group' ? d.source.seq : null)).reverse(),
      w.source?.kind === 'group' ? w.source.seq : null,
      w.origin !== 'manager' && w.source?.kind !== 'manager' ? w.sourceSeq : null,
      ...visible.map(s => s.sourceSeq),
    ].find(safeSeq);
    const title = (read ? w.goal : groupGoal(w, msgs)) || tr('群内事项');
    works.push({
      id: w.id,
      title,
      version: w.version,
      seq: source ?? null,
      stage: w.stage,
      history: (w.history || [])
        .filter(h => Number.isInteger(h.version) && h.version < w.version)
        .flatMap(h => {
          const raw = h.changedBy || h.source || h.lastSource;
          const seq =
            raw?.kind === 'group'
              ? raw.seq
              : typeof raw === 'string' && /^group:\d+$/.test(raw)
                ? Number(raw.slice(6))
                : null;
          return read || safeSeq(seq) ? [{ version: h.version, seq: safeSeq(seq) ? seq : null }] : [];
        }),
      permissions: perms.map(d => ({
        action: d.action,
        label: displayAction(d.action),
        effect: d.effect,
        state: effects[d.effect]?.() || '',
      })),
    });
    for (const s of visible.filter(s => s.role === 'make')) {
      const msg = msgs[s.resultSeq];
      if (!Number.isInteger(s.resultSeq) || !safeSeq(s.resultSeq) || !matchesReceipt(msg, s, 'delivered'))
        continue;
      const receiptAttempt = msg.memberReceipt?.attempt || msg.managerResultId;
      if (receiptAttempt && receiptAttempt !== s.attempt && receiptAttempt !== s.id) continue;
      const files = original(store, room, w, s, msg);
      const makers = visible.filter(a => a.workVersion === w.version && a.role === 'make' && !a.superseded);
      const reviews = visible.filter(
        a =>
          a.workVersion === w.version &&
          !a.superseded &&
          a.role === 'review' &&
          (a.dependsOn?.includes(s.id) || (!a.dependsOn?.length && makers.length === 1))
      );
      const reviewed =
        reviews.length > 0 &&
        reviews.every(
          r =>
            r.verdict === 'pass' &&
            ['delivered', 'verified'].includes(r.status) &&
            safeSeq(r.resultSeq) &&
            matchesReceipt(msgs[r.resultSeq], r, 'pass') &&
            r.agent !== s.agent
        );
      const current = w.version === s.workVersion && !s.superseded,
        final =
          current &&
          !s.draftRequired &&
          !s.draftOnly &&
          !w.preparationAuthority &&
          w.stage !== 'hold' &&
          ['delivered', 'verified'].includes(s.status) &&
          (reviews.length ? reviewed : s.status === 'verified' || w.stage === 'accepted');
      // 无哈希或文件失核时保留公开回执入口，不能用它预览或外发。
      const missing = files.length
        ? []
        : [...(s.manifest?.sources || s.artifactProof?.files || [])].map(f => ({ name: f.name, sha: null }));
      for (const f of [...files, ...missing]) {
        if (!f.name) continue;
        const name = String(f.name).split(/[\\/]/).pop(),
          id = hash(JSON.stringify([room.id, w.id, s.id, s.workVersion, name, f.sha])).slice(0, 32);
        const key = channel && hash(JSON.stringify([channel.binding, w.id, w.version, f.sha]));
        const last = (state.drawerTransfers || []).find(x => x.key === key && x !== own),
          send = currentDecision(w, 'send');
        const permit =
          w.allowReturn !== false &&
          send?.version === w.version &&
          (read || publicEntry(send)) &&
          (send.effect === 'allow' ||
            (send.effect === 'conditional' &&
              reviewed &&
              reviewedForDelivery(
                w,
                visible,
                f,
                s.id,
                send,
                directedMembers((send.quote || '').split(/审校|审核|审图|复核|评审|review/iu)[0], AGENTS)
              )));
        const kind = !current ? 'old' : final && f.sha ? 'final' : 'process';
        const supported = !!mediaGroup(name) || textFile(name);
        const reason = !f.sha
          ? tr('原件待核验')
          : kind !== 'final'
            ? tr('仅供查阅')
            : !supported
              ? tr('此格式不支持微信外发')
              : !permit
                ? tr('本版尚未放行外发')
                : recoveries(manager, room, w, f.sha, channel?.binding) ||
                    (mediaGroup(name) === 'image' &&
                      channel &&
                      manager.verification?.hold(channel.binding, room.id, w.id))
                  ? tr('请先核对送达记录')
                  : !channel
                    ? tr('暂无可用微信会话')
                    : last
                      ? last.status === 'sent'
                        ? tr('已发送')
                        : tr('送达待核对')
                      : '';
        const row = {
          id,
          name,
          workId: w.id,
          workTitle: title,
          workVersion: s.workVersion,
          authorityRevision: w.authorityRevision || 0,
          seq: s.resultSeq,
          kind,
          media: mediaGroup(name) || 'file',
          verified: !!f.sha,
          canSend: !reason,
          reason,
        };
        artifacts.push(internal ? { ...row, file: f.file, sha: f.sha, key } : row);
      }
    }
  }
  return { works, artifacts };
}
export const roomDrawer = (manager, bridge, room) => catalogue(manager, bridge, room);
function lookup(manager, bridge, room, id, own) {
  const item = catalogue(manager, bridge, room, { internal: true, own }).artifacts.find(f => f.id === id);
  if (!item?.verified) throw fail(404, tr('该原件已变化或不可见'));
  return item;
}
async function verifiedBytes(item, verifyType) {
  let bytes;
  try {
    bytes = await readMediaBytes(item.file, { verifyType });
  } catch {}
  if (!bytes || hash(bytes) !== item.sha) throw fail(409, tr('该原件已变化或不可见'));
  return bytes;
}
export async function drawerPreview(manager, bridge, room, id) {
  const item = lookup(manager, bridge, room, id),
    bytes = await verifiedBytes(item, ['video', 'audio'].includes(item.media));
  lookup(manager, bridge, room, id);
  const raster = rasterFormat(bytes);
  const mime =
    raster?.[1] ||
    mediaMime[path.extname(item.name).slice(1).toLowerCase()] ||
    (textFile(item.name)
      ? 'text/plain; charset=utf-8'
      : bytes.subarray(0, 5).toString() === '%PDF-'
        ? 'application/pdf'
        : 'application/octet-stream');
  return { bytes, mime };
}
export async function sendDrawerArtifact(manager, bridge, room, id, body) {
  const initial = lookup(manager, bridge, room, id),
    channel = bridge?.artifactChannel(room.id),
    generation = manager.revision;
  const valid = i =>
    i.canSend &&
    i.workVersion === body?.expectedVersion &&
    i.authorityRevision === body?.authorityRevision &&
    i.key === initial.key &&
    generation === manager.revision;
  if (!channel || !valid(initial)) throw fail(409, initial.reason || tr('版本或许可已变化，请刷新'));
  const state = manager.store.getState(room.id),
    epoch = state.historyEpoch,
    own = { key: initial.key, status: 'pending', at: Date.now() };
  const persist = rows => {
    if (
      !manager.store.getRoom(room.id) ||
      manager.store.getState(room.id) !== state ||
      state.historyEpoch !== epoch
    )
      return;
    manager.store.saveState(room.id, { ...state, drawerTransfers: rows });
    state.drawerTransfers = rows;
  };
  persist([...(state.drawerTransfers || []), own]);
  const permitted = () => {
    try {
      return state.historyEpoch === epoch && valid(lookup(manager, bridge, room, id, own));
    } catch {
      return false;
    }
  };
  let attempted = false,
    ok = false;
  try {
    const text = textFile(initial.name);
    const bytes = await verifiedBytes(initial, !text);
    if (text) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (bytes.includes(0)) throw Error();
      } catch {
        throw fail(409, tr('该原件已变化或不可见'));
      }
    }
    if (!permitted()) throw fail(409, tr('版本或许可已变化，请刷新'));
    attempted = true;
    ok = !!(await channel.send({ name: initial.name, kind: deliveryKind(initial.media), bytes }, permitted));
    if (!ok) throw fail(409, tr('请先核对送达记录'));
    return { sent: true };
  } finally {
    const rows = state.drawerTransfers || [];
    persist(
      attempted
        ? rows.map(x => (x === own ? { ...x, status: ok ? 'sent' : 'unknown' } : x))
        : rows.filter(x => x !== own)
    );
    manager.hub.emit('event', { type: 'room-artifacts', roomId: room.id });
  }
}
