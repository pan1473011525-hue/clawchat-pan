// 协调只沿用本群设置。目视复核另须能证明本版哪些原件实际进入了成员的输入。
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { AGENTS, canSeeImages } from './agents.js';
import { projectMedia, mediaIdentity } from './manager-media.js';
import { readReplyImage } from './reply-images.js';
import { roomForAgent } from './workspaces.js';
export function capability(room, id, steps = [], roles = []) {
  const setting = roomForAgent(room, id),
    engine = AGENTS[id]?.engine,
    role = roles.find(x => x.agent === id);
  return {
    engine,
    model: setting.models?.[id] || null,
    canReadImages: canSeeImages(id, setting),
    nativeImageGeneration: engine === 'codex',
    ...(role && { role: role.value }),
    running: steps.filter(s => s.agent === id && !s.superseded && ['queued', 'running'].includes(s.status))
      .length,
  };
}
export const memberQuestion = t =>
  !/(?:别|不要|不用|不必|不想|没让|不需).{0,6}(?:问|核实)/.test(t) &&
  !/(?:并请|同时|然后|接着).{0,15}(?:开工|制作|开始|出图|派单)/.test(t) &&
  /(?:问(?:一?问|一下|问看)?|打听(?:一下)?|听听|征求|(?:向|找).{1,18}核实).{0,65}(?:意见|看法|建议|是否|有没有|能不能|进度|情况|确认|怎么|为什么|做好|完成|交了|哪一项|缺的|哪项|少了)|(?:只问|代我问|帮我问|去问|请问下|去核实)/.test(
    t
  );
export function reviewCondition(t, hint) {
  if (
    /(?:通过|批准|同意|点头|确认|合格)(?:了)?(?:才|再|之后|后|以后|方可|才能)[^。！？]{0,28}(?:发|传)|(?:发|传).{0,15}(?:要等|须等).{0,12}(?:通过|同意)/.test(
      t
    )
  )
    return 'passed';
  if (
    /(?:审(?:核|图|查)?|复核|把关)(?:完(?:成|毕)?|结束|完了|过)(?:以后|之后|后|再|就|了)[^。！？]{0,28}(?:发|传)/.test(
      t
    )
  )
    return 'finished';
  return hint ? 'passed' : null;
}
export const requiresVisual = t =>
  t
    .split(/[，,。；;\n]/)
    .some(
      s =>
        !/^(?:(?:这次|本次|本轮|你|请|仅需)\s*)?(?:不(?:用|必|需|要)?|无需|不用|无须|只|仅).{0,9}(?:看图|目视|审图|对图|检查画面|清单|文件名|文件路径|哈希|元数据|数量|文字)/.test(
          s.trim()
        ) &&
        /画面|目视|看图|审图|构图|影调|图片.{0,8}(?:审核|复核)|(?:逐张|视觉).{0,5}(?:复核|审核|检查)|实景|美术/.test(
          s
        )
    );
export function reviewMaterials(manager, task) {
  if (task.role !== 'review' || !manager.grant(task.roomId, 'read')) return null;
  const room = manager.store.getRoom(task.roomId),
    state = manager.store.getState(task.roomId),
    allowed = room && canSeeImages(task.agent, roomForAgent(room, task.agent));
  const steps =
    state.taskPlan?.steps.filter(
      s => s.workId === task.workId && s.workVersion === task.workVersion && !s.superseded
    ) || [];
  const parents = manager.state.requests
    .flatMap(r => r.tasks)
    .filter(
      s =>
        s.roomId === task.roomId &&
        s.workId === task.workId &&
        s.workVersion === task.workVersion &&
        task.dependsOn?.includes(s.id)
    );
  const items = parents.flatMap(s => s.imageItems || []);
  if (!items.length && !requiresVisual(task.baseText || task.text)) return null;
  const manifests = parents.map(
    s => steps.find(p => p.id === (s.followStep || s.attemptId || s.id) && p.status!=='blocked')?.manifest
  );
  const expected = [...new Set(items)],
    images = [],
    evidence = [];
  let budget = 40 * 1024 * 1024;
  if (allowed)
    for (const m of manifests)
      for (const src of m?.sources || []) {
        if (
          m.issue ||
          m.missing?.length ||
          images.length >= 8 ||
          !expected.includes(src.item) ||
          evidence.some(s => s.item === src.item)
        )
          continue;
        try {
          const f = projectMedia([room], src.file);
          if (f.length !== 1 || f[0].file !== src.file || mediaIdentity(fs.statSync(src.file)) !== src.stamp)
            continue;
          const img = readReplyImage(src.file, budget);
          if (!img || mediaIdentity(fs.statSync(src.file)) !== src.stamp) continue;
          const sha256=createHash('sha256').update(img.bytes).digest('hex');
          if(src.receiptSha256 && src.receiptSha256!==sha256)continue;
          const dir = manager.store.uploadsDir(room.id),
            id = randomBytes(8).toString('hex') + '.' + img.ext;
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, id), img.bytes, { mode: 0o600, flag: 'wx' });
          images.push({ id, type: img.type });
          evidence.push({ item: src.item, id, sha256 });
          budget -= img.bytes.length;
        } catch {
          /* 失效或替换的路径不能作为审图依据。 */
        }
      }
  return { required: requiresVisual(task.baseText || task.text), expected, allowed, images, evidence };
}
