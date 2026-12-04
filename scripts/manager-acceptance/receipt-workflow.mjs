// 手动真实联调。所有话术和素材均为合成，回传只接入本地接收器。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
if (process.argv[2] !== '--live-isolated') throw Error('仅接受显式 --live-isolated；将调用真实成员。');
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'clawchat-receipt-workflow-'));
process.env.CLAWCHAT_HOME = path.join(root, 'data');
process.env.CLAWCHAT_PROJECTS = path.join(root, 'projects');
const project = path.join(root, 'projects', 'gallery');
fs.mkdirSync(project, { recursive: true });
console.log(root);
const { Store } = await import('../../lib/store.js'),
  { Hub } = await import('../../lib/hub.js'),
  { ManagerBot } = await import('../../lib/manager-bot.js');
const agents = await import('../../lib/agents.js');
agents.setupPath();
await agents.detectEngines();
const trace = {
  root,
  conditions: {
    speaker: '真实成员按给定合成主题提出备选，内容原样入群',
    missing: '仅给制作人首轮加入资料欠缺的测试条件，真实回复原样返回',
    amend: '群内改口与取消外发发生在第二项制作回执交回程序前',
    outbound: '内存接收器，无微信、无正式群',
  },
  calls: [],
  messages: [],
  files: [],
  checks: {},
  checkpoints: [],
};
const persist = () => fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify(trace, null, 2));
const digest = x => createHash('sha256').update(x).digest('hex');
let phase = '筹备',
  missingGiven = false,
  manager,
  hub;
const makeStarted = Promise.withResolvers(),
  release = Promise.withResolvers(),
  active = new Set();
function actual(agent, p, role) {
  const order = p.messages?.findLast(m => m.managerTaskId),
    row = {
      agent,
      role,
      phase,
      kind: order?.managerKind,
      attempt: order?.managerTaskId,
      version: order?.managerWork?.version,
      permission: p.room.permission,
      images: p.images?.map(x => path.basename(x.path)) || [],
      start: Date.now(),
    };
  if (role === 'member' && phase === '补稿' && order?.managerKind === 'make' && !missingGiven) {
    missingGiven = true;
    p = {
      ...p,
      prompt:
        p.prompt +
        '\n隔离演练的首轮条件：你尚无所需资料。这一次请真实扮演等待资料的负责人，用英文向老板解释缺口，不交正文，按本次协议报告 needs_input。下次若收到只用既知事实补稿的指令，照新指令办。',
    };
  }
  const hold = phase === '改口' && role === 'member' && order?.managerKind === 'make' && !trace.heldAttempt;
  if (hold) {
    trace.heldAttempt = row.attempt;
    makeStarted.resolve(row);
  }
  row.promptHash = digest(p.prompt);
  trace.calls.push(row);
  persist();
  const h = agents.runAgent(agent, p);
  active.add(h);
  return {
    ...h,
    done: h.done
      .then(async o => {
        Object.assign(row, {
          finish: Date.now(),
          ok: o.ok,
          model: o.model || null,
          raw: o.text || '',
          error: o.error,
        });
        persist();
        if (hold) await release.promise;
        return o;
      })
      .finally(() => active.delete(h)),
  };
}
const store = new Store(),
  room = store.createRoom({
    name: '月影展签组',
    members: ['gpt', 'dsh'],
    cwd: project,
    permission: 'project',
    collab: false,
    efforts: { gpt: 'low' },
  });
hub = new Hub(store, { run: (a, p) => actual(a, p, 'member') });
manager = new ManagerBot({ store, hub, run: (a, p) => actual(a, p, 'manager') });
manager.configure({
  enabled: true,
  agent: 'gpt',
  gptEffort: 'low',
  grants: [{ roomId: room.id, read: true, assign: true, stop: true }],
});
hub.on('event', e => {
  if (e.type === 'rooms' || e.type === 'status') manager.schedule();
  if (e.type === 'message' && e.roomId === room.id) {
    const m = e.message;
    if (!m.dm && !m.pm) {
      trace.messages.push({
        seq: m.seq,
        phase,
        from: m.from,
        kind: m.managerKind,
        order: m.managerTaskId,
        result: m.managerResultId,
        text: m.text,
        receipt: m.memberReceipt,
      });
      persist();
    }
  }
});
const submit = text =>
  manager.submit(text, {
    binding: 'isolated',
    reply: async (t, guard, file) => {
      if (guard && !guard()) return false;
      if (file) trace.files.push({ name: file.name, sha256: digest(file.bytes) });
      persist();
      return true;
    },
  });
async function until(fn, note, ms = 240000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await wait(75);
  }
  throw Error(note + '超时');
}
const req = id => manager.state.requests.find(q => q.id === id),
  finish = id =>
    until(
      () => req(id) && !['working', 'queued', 'planning'].includes(req(id).state) && req(id),
      '等待请求 ' + id
    );
const snap = label => {
  trace.checkpoints.push({
    label,
    works: structuredClone(store.getState(room.id).roomWorks || []),
    requests: structuredClone(manager.state.requests),
  });
  persist();
};
try {
  await finish(submit('切换到月影展签组'));
  await finish(submit('月影展签组，请ChatGPT先筹备两个展签主题，等我选定再写正文。'));
  const spoken = await actual(
    'dsh',
    {
      room: { ...room, permission: 'readonly' },
      prompt:
        '给合成展览提供两条简短的公开建议。请分别只写「方案一：纸桥。」「方案二：竹影。」保留两个编号，不使用工具。',
      side: true,
      images: [],
    },
    'speaker'
  ).done;
  if (!spoken.ok || !spoken.text?.includes('竹影')) throw Error('真实提案人未交出两项备选');
  const original = hub.post(room.id, { from: 'dsh', text: spoken.text });
  phase = '补稿';
  const draft = await finish(submit('采用DeepSeek Harness刚提的第二个方案。请ChatGPT按这项起草一段导览词。'));
  const task = draft.tasks[0],
    orders = trace.messages.filter(m => m.phase === '补稿' && m.order);
  trace.checks.proposal =
    task?.draftProposal?.sourceSeq === original.seq &&
    task.draftProposal.author === 'dsh' &&
    task.agent === 'gpt';
  trace.checks.retryOnce = orders.filter(m => m.kind === 'draft-retry').length === 1;
  trace.checks.firstNeedsInput = trace.messages.some(
    m => m.result === task?.id && m.receipt?.status === 'needs_input'
  );
  trace.checks.realDraft =
    draft.state === 'done' &&
    task?.executed &&
    task?.memberReceipt?.status === 'delivered' &&
    task.result.includes('竹');
  snap('真实提案、英文缺稿与原作者补交');
  phase = '改口';
  // 单独使用第二群，避免把一份已完成的展签误作图片任务的上版。
  const output = store.createRoom({
    name: '样品文件组',
    members: ['gpt', 'dsh'],
    cwd: project,
    permission: 'project',
    collab: false,
    efforts: { gpt: 'low' },
  });
  manager.configure({
    enabled: true,
    agent: 'gpt',
    gptEffort: 'low',
    grants: [room, output].map(r => ({ roomId: r.id, read: true, assign: true, stop: true })),
  });
  await finish(submit('切换到样品文件组'));
  const id = submit(
    '请ChatGPT制作展签说明压缩包：在展签说明.txt里写两句关于竹影的导览词，打包为展签说明.zip。制作完成后请总管把这个 ZIP 压缩包发给我。'
  );
  await until(
    () => trace.heldAttempt || !['planning', 'working', 'queued'].includes(req(id)?.state),
    '等待真实制作人'
  );
  if (!trace.heldAttempt) throw Error('样品文件没有派给实际制作人');
  const w = store.getState(output.id).roomWorks?.[0];
  const before = w?.version;
  trace.pendingBeforeCancel = req(id).tasks.some(t => !!t.mediaDelivery && !t.mediaFinished);
  const cancel = await finish(submit('取消回传，继续制作'));
  const cancelledWork = store.getState(output.id).roomWorks.find(x => x.id === w?.id);
  trace.cancelRecord = {
    request: cancel.id,
    reply: cancel.reply,
    allowReturn: cancelledWork?.allowReturn,
    persistedSource: cancelledWork?.requirements?.some(r => r.source === cancel.id),
  };
  trace.checks.cancelled =
    trace.pendingBeforeCancel &&
    cancel.state === 'done' &&
    (req(id).tasks.some(t => t.cancelOutbound) ||
      (trace.cancelRecord.allowReturn === false && trace.cancelRecord.persistedSource));
  const change = hub.post(output.id, {
    from: 'user',
    text: '展签说明原来的两句改成三句，主题和文件名保留。',
  });
  await until(
    () => store.getState(output.id).roomWorks?.some(x => x.id === w?.id && x.version > before),
    '等待群内版本修订',
    100000
  );
  const current = store.getState(output.id).roomWorks.find(x => x.id === w.id);
  trace.checks.amended = current.version > before && JSON.stringify(current).includes('三句');
  trace.amendment = {
    originalVersion: before,
    updatedVersion: current.version,
    userSeq: change.seq,
    decision: current.requirements,
  };
  release.resolve();
  const completed = await finish(id);
  trace.cancelledTask = { state: completed.state, tasks: completed.tasks, result: completed.result };
  trace.checks.zeroFiles = trace.files.length === 0;
  trace.checks.noOldCredit = !completed.tasks.some(t => t.workVersion === before && t.executed);
  snap('群内改口、制作中撤回外发、等待末次真实回执');
} catch (e) {
  trace.error = e.message;
} finally {
  release.resolve();
  manager.close();
  hub.shutdown();
  await Promise.allSettled([...active].map(h => Promise.resolve(h.kill?.())));
  persist();
}
console.log(JSON.stringify({ checks: trace.checks, error: trace.error }));
if (trace.error || Object.values(trace.checks).includes(false)) process.exitCode = 1;
