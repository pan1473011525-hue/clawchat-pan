// 群任务的步骤、执行回执和人工验收与该群的会话一起保存。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { tr } from './i18n.js';
import { commitWork, sameVersion, versionOf, conflict } from './work-version.js';
import { deniedAction, authorityPrompt, displayAction, attemptPermission } from './manager-authority.js';
import { agentWorkspace, workspaceRoots } from './workspaces.js';
import { readTaskBrief, taskBriefPrompt } from './task-brief.js';

const editable = new Set(['draft', 'blocked', 'partial', 'executed', 'delivered']);
const reviewable = new Set(['partial', 'executed', 'delivered']);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const timestamp = () => Date.now();
const newPlan = () => ({ revision: null, steps: [] });
export const isStepAttempt = (id) => typeof id === 'string' && id.startsWith('step:');
export const isPlanRoom = (room) => !!room && !room.archivedJoint && room.members.length > 1;

export const stepMemoryKey = (id) => 'task-step-' + id;

// 浏览器只拿展示、编辑、核验用的字段。会话、回执号、基线和文件指纹只留在服务端。
export function taskPlanView(plan) {
  return { revision: plan.revision, steps: plan.steps.map((step) => {
    const { id, title, agent, dependsOn, criteria, outputs, status, execution, tries, workspace, resultSeq, resultText, reason, review } = step;
    const files = step.files.map(({ name, state, bytes, modifiedAt, existing }) => ({ name, state, bytes, modifiedAt, existing }));
    return { id, title, agent, dependsOn, criteria, outputs, status, execution, tries, workspace, resultSeq, resultText, reason, review, files,
      ...(step.workId && {workId:step.workId,workVersion:step.workVersion}), ...(step.auto && { auto: true, workVersion: step.workVersion, superseded: !!step.superseded, verdict: step.verdict }) };
  }) };
}

export function detachTaskSessions(plan, agents) {
  if (!plan) return null;
  const affected = (step) => agents.includes(step.agent) && (step.session || ['running', 'queued'].includes(step.status));
  if (!plan.steps.some(affected)) return null;
  return { revision: randomUUID(), steps: plan.steps.map((step) => {
    if (!affected(step)) return step;
    if (step.status !== 'running' && step.status !== 'queued') return { ...step, session: null };
    return { ...step, session: null, attempt: null, status: 'blocked', execution: 'interrupted', reason: tr('成员或工作区已变更，请核对后继续。') };
  }) };
}

function field(value, max) {
  if (typeof value !== 'string' || value.length > max || !value.trim()) fail(400, tr('请填写步骤名称、负责人和验收标准，并检查文字长度。'));
  return value.trim();
}

function noteText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) fail(400, tr('请填写具体依据或受阻原因，最多 2000 字。'));
  return value.trim();
}

function outputPaths(value) {
  if (!Array.isArray(value) || value.length > 50) fail(400, tr('请每行填写一个项目内的相对文件路径，最多 50 项。'));
  return [...new Set(value.map((input) => {
    const name = field(input, 1000).replaceAll('\\', '/');
    if (name.includes('\0') || /[\r\n]/.test(name) || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').some((p) => p === '..' || !p || p === '.')) {
      fail(400, tr('交付物必须是项目内的相对文件路径。'));
    }
    return name;
  }))];
}

function spec(input, room, plan, id) {
  const title = field(input.title, 200);
  const criteria = field(input.criteria, 2000);
  if (!room.members.includes(input.agent)) fail(400, tr('请从当前群选择负责人。'));
  const outputs = outputPaths(input.outputs ?? []);
  if (!Array.isArray(input.dependsOn) || input.dependsOn.length > 100) fail(400, tr('前置步骤无效。'));
  const dependsOn = [...new Set(input.dependsOn)];
  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const visited = new Set();
  function check(dep) {
    if (dep === id || !byId.has(dep)) fail(400, tr('前置步骤必须在当前群内，且不能形成循环。'));
    if (visited.has(dep)) return;
    visited.add(dep);
    byId.get(dep).dependsOn.forEach(check);
  }
  dependsOn.forEach(check);
  return { title, criteria, agent: input.agent, outputs, dependsOn };
}

function inspectFile(root, filename) {
  try {
    const base = fs.realpathSync(root);
    const file = fs.realpathSync(path.join(base, filename));
    const relative = path.relative(base, file);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return { state: 'outside' };
    const stat = fs.statSync(file, { bigint: true });
    if (!stat.isFile()) return { state: 'notFile' };
    return {
      state: 'present', bytes: Number(stat.size), modifiedAt: Number(stat.mtimeMs),
      stamp: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/'),
    };
  } catch (err) {
    return { state: err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 'missing' : 'unavailable' };
  }
}

function inspect(room, step) {
  const allowed = step.workspace && workspaceRoots(room).includes(step.workspace);
  return step.outputs.map((name) => {
    const file = allowed ? inspectFile(step.workspace, name) : { state: 'unavailable' };
    return { name, ...file, existing: file.state === 'present' && step.baseline?.[name] === file.stamp };
  });
}

function sameFiles(a = [], b = []) {
  return a.length === b.length && a.every((f, i) => f.name === b[i].name && f.stamp === b[i].stamp && f.state === b[i].state);
}

function deliveryStatus(files, hasReply) {
  if (!files.length) return hasReply ? 'delivered' : 'executed';
  const delivered = files.filter((f) => f.state === 'present' && !f.existing).length;
  return delivered === files.length ? 'delivered' : delivered ? 'partial' : 'executed';
}

function replaceStep(plan, step) {
  return { revision: plan.revision, steps: plan.steps.map((s) => s.id === step.id ? step : s) };
}

// 在 Hub 提交整轮回执的同一次原子写入里确认执行结果。只有已经落盘的公开回话可以用作验收证据。
export function planAfterDelivery(room, plan, outcome, parts, publicPart) {
  const step = plan?.steps.find((s) => s.status === 'running' && s.attempt === outcome.id);
  if (!step) return null;
  const reply = parts.find((m) => m.managerResultId === outcome.id && m.from === step.agent && !m.dm && !m.pm);
  const resultText = reply ? publicPart(reply.text, { strict: true }).slice(0, 2000) : '';
  const files = inspect(room, step);
  const success = outcome.state === 'done';
  return {...replaceStep(plan, {
    ...step, files, status: success ? deliveryStatus(files, !!resultText) : 'blocked',
    execution: success ? 'success' : 'failed', reason: success ? '' : (outcome.error || tr('本轮执行失败。')),
    resultSeq: resultText ? reply.seq : null, resultText, finishedAt: timestamp(),
    session: Object.hasOwn(outcome, 'session') ? outcome.session : step.session ?? null,
  }),revision:randomUUID()};
}

function instruction(store, room, step, plan) {
  const brief = readTaskBrief(store, room.id);
  const deps = step.dependsOn.map((id) => {
    const d = plan.steps.find((s) => s.id === id);
    return [d.title, '验收依据：' + d.review.note, ...(d.workspace ? d.files.map((f) => path.join(d.workspace, f.name)) : []), d.resultText].filter(Boolean).join('\n');
  });
  return taskBriefPrompt(brief, (id) => id) +
    (step.workId?authorityPrompt(store.getState(room.id).roomWorks?.find(w=>w.id===step.workId))+'\n':'') + '任务步骤：' + step.title + '\n验收标准：' + step.criteria +
    (step.outputs.length ? '\n需要交付的文件（相对于你的工作区）：\n' + step.outputs.join('\n') : '') +
    (deps.length ? '\n已验收的前置成果：\n' + deps.join('\n\n') : '') +
    (step.tries > 1 ? '\n这是继续执行；先核对已有成果。' + (step.files?.length ? '\n上次核查：' + step.files.map((f) => f.name + (f.state === 'present' ? '（已有）' : '（未交）')).join('、') : '') : '') +
    '\n请在群里报告实际交付的内容、具体路径、验证情况和仍有的阻碍。';
}

export class RoomTaskPlans {
  constructor(store, hub) {
    this.store = store;
    this.hub = hub;
    this.enabled = false;
    this.pending = false;
    hub.on('event', ev => {
      if (ev.type === 'status' || ev.type === 'rooms' || ev.type === 'task-plan') this.schedule();
    });
  }

  read(roomId) {
    return this.store.getState(roomId).taskPlan || newPlan();
  }

  commit(roomId, plan, expectedRevision = plan.revision, expectedWork = null) {
    const next = { ...plan, revision: randomUUID() };
    commitWork(this.store, this.hub, roomId, expectedWork, { taskPlan: next }, expectedRevision ?? null);
    return next;
  }

  start() {
    this.enabled = true;
    for (const room of this.store.listRooms()) {
      const state = this.store.getState(room.id);
      if (!state.taskPlan) continue;
      let next = state.taskPlan;
      for (const step of state.taskPlan.steps) {
        if (
          step.auto ||
          step.status !== 'running' ||
          state.deliveries?.some(d => d.managerOutcome?.id === step.attempt)
        )
          continue;
        next = replaceStep(next, {
          ...step,
          status: 'blocked',
          execution: 'interrupted',
          recovery: { process: 'lost', checkedAt: timestamp() },
          reason: tr('上次执行中断，核对已有产物后可继续。'),
          files: inspect(room, step),
        });
      }
      if (next !== state.taskPlan) this.commit(room.id, next);
    }
    this.schedule();
  }

  schedule() {
    if (!this.enabled || this.pending || this.hub.closing || this.hub.restarting) return;
    this.pending = true;
    setImmediate(() => {
      this.pending = false;
      if (this.hub.closing || this.hub.restarting) return;
      try {
        this.dispatch();
      } catch (err) {
        console.error('[clawchat] 任务步骤调度失败', err.message);
        setTimeout(() => this.schedule(), 2000).unref();
      }
    });
  }

  applicableWork(room, step) {
    const works = this.store.getState(room.id).roomWorks || [];
    if (step.workId) return works.find(w => w.id === step.workId);
    const publicWorks = works.filter(w => w.shared || w.scope === 'public');
    if (publicWorks.length > 1 && publicWorks.some(w => w.authority))
      fail(409, tr('请指明这个步骤属于哪一项工作。'));
    return publicWorks.length === 1 ? publicWorks[0] : null;
  }

  dispatch() {
    for (const room of this.store.listRooms()) {
      if (room.archivedAt || !isPlanRoom(room)) continue;
      const plan = this.read(room.id);
      const queued = plan.steps.filter(s => !s.auto && s.status === 'queued');
      for (let step of queued) {
        const current = this.read(room.id);
        let work;
        try {
          work = this.applicableWork(room, step);
        } catch (err) {
          this.commit(room.id, replaceStep(current, { ...step, status: 'blocked', reason: err.message }));
          continue;
        }
        if (!step.workId && work) step = { ...step, workId: work.id, workVersion: work.version };
        if (step.workId) {
          const blocked = deniedAction(work, step);
          if (!sameVersion(work, { id: step.workId, version: step.workVersion }) || blocked) {
            this.commit(
              room.id,
              replaceStep(current, {
                ...step,
                status: 'blocked',
                reason: blocked
                  ? tr('本事项的「{action}」尚未获准。', { action: displayAction(blocked) })
                  : tr('当前事项已变化，请再说明本轮要求。'),
              })
            );
            continue;
          }
        }
        if (!room.members.includes(step.agent)) {
          this.commit(
            room.id,
            replaceStep(current, {
              ...step,
              status: 'blocked',
              reason: tr('负责人已经离开此群，请重新选择。'),
            })
          );
          continue;
        }
        const deps = step.dependsOn.map(id => current.steps.find(s => s.id === id));
        if (deps.some(s => s?.status !== 'verified')) continue;
        const stale = deps.find(d => !sameFiles(d.files, inspect(room, d)));
        if (stale) {
          const files = inspect(room, stale);
          this.commit(
            room.id,
            replaceStep(current, {
              ...stale,
              files,
              status: deliveryStatus(files, !!stale.resultText),
              reason: tr('文件在验收后发生变化，请重新核对。'),
            })
          );
          continue;
        }
        if (!this.hub.managerTaskReady(room.id, step.agent)) continue;
        const workspace = agentWorkspace(room, step.agent);
        const baseline =
          step.baseline && step.workspace === workspace
            ? step.baseline
            : Object.fromEntries(step.outputs.map(name => [name, inspectFile(workspace, name).stamp || '']));
        const running = {
          ...step,
          workspace,
          baseline,
          attemptPermission: attemptPermission(work, step),
          status: 'running',
          execution: 'running',
          attempt: 'step:' + randomUUID(),
          tries: (step.tries || 0) + 1,
          startedAt: timestamp(),
          finishedAt: null,
          reason: '',
          resultText: '',
          resultSeq: null,
        };
        this.commit(room.id, replaceStep(current, running));
        let done;
        try {
          done = this.hub.postManagerTask(
            room.id,
            step.agent,
            instruction(this.store, room, running, current),
            running.attempt,
            step.id
          );
        } catch (err) {
          this.interrupted(room, running, err.message);
          continue;
        }
        if (!done) {
          this.interrupted(room, running, tr('派发中断，请重新执行。'));
          continue;
        }
        done
          .then(result =>
            this.interrupted(
              room,
              running,
              result?.state === 'stopped' ? tr('本轮已停止。') : tr('执行中断，核对已有产物后可继续。'),
              result?.state
            )
          )
          .catch(err => this.interrupted(room, running, err.message));
      }
    }
  }

  interrupted(room, before, reason, result = 'interrupted') {
    if (this.hub.closing || !this.store.getRoom(room.id)) return;
    const plan = this.read(room.id);
    const step = plan.steps.find(s => s.status === 'running' && s.attempt === before.attempt);
    if (!step || this.store.getState(room.id).deliveries?.some(d => d.managerOutcome?.id === step.attempt))
      return;
    this.commit(
      room.id,
      replaceStep(plan, {
        ...step,
        status: 'blocked',
        execution: result === 'stopped' ? 'stopped' : 'interrupted',
        reason,
        files: inspect(room, step),
        finishedAt: timestamp(),
      })
    );
  }

  change(room, input) {
    if (!isPlanRoom(room) || room.archivedAt) fail(409, tr('只能在当前普通群里安排任务步骤。'));
    const plan = this.read(room.id);
    if (!input || input.revision !== plan.revision) fail(409, tr('步骤有更新，请根据最新状态再操作。'));
    const { action } = input;
    let step = plan.steps.find(s => s.id === input.id);
    if (action === 'add') {
      const works = (this.store.getState(room.id).roomWorks || []).filter(
        w => w.shared || w.scope === 'public'
      );
      const related = input.workId
        ? works.find(w => w.id === input.workId)
        : works.length === 1
          ? works[0]
          : null;
      if (input.workId && (!related || input.expectedVersion !== related.version)) throw conflict();
      if (!input.workId && !related && works.some(w => w.authority) && works.length > 1)
        fail(409, tr('请指明这个步骤属于哪一项工作。'));
      if (plan.steps.length >= 150) fail(400, tr('本群最多保留 150 个步骤。'));
      const id = randomUUID();
      const s = {
        ...spec(input, room, plan, id),
        ...(related && { workId: related.id, workVersion: related.version }),
        id,
        status: 'draft',
        execution: null,
        tries: 0,
        files: [],
        createdAt: timestamp(),
      };
      return this.commit(room.id, { steps: [...plan.steps, s] }, plan.revision, versionOf(related));
    }
    if (!step) fail(404, tr('当前群里找不到这个步骤。'));
    if (step.auto) fail(409, tr('本步骤随对话自动更新，可以在聊天中补充要求。'));
    const referenced = ['run', 'verify'].includes(action)
      ? this.applicableWork(room, step)
      : step.workId && this.store.getState(room.id).roomWorks?.find(w => w.id === step.workId);
    if (!step.workId && referenced)
      step = { ...step, workId: referenced.id, workVersion: referenced.version };
    if (step.workId && ['run', 'verify'].includes(action)) {
      if (!sameVersion(referenced, { id: step.workId, version: step.workVersion })) throw conflict();
      const denied = deniedAction(referenced, step);
      if (action === 'run' && denied)
        fail(409, tr('本事项的「{action}」尚未获准。', { action: displayAction(denied) }));
    }
    const set = patch =>
      this.commit(
        room.id,
        replaceStep(plan, { ...step, ...patch }),
        plan.revision,
        referenced ? versionOf(referenced) : null
      );
    if (action === 'edit' && editable.has(step.status)) {
      const changes = spec(input, room, plan, step.id);
      const next = set({
        ...changes,
        status: 'draft',
        execution: null,
        files: [],
        baseline: null,
        session: null,
        workspace: null,
        resultText: '',
        resultSeq: null,
        reason: '',
        review: null,
      });
      this.hub.forgetTaskMemory(room, [step]);
      return next;
    }
    if (action === 'remove' && step.status !== 'running' && step.status !== 'queued') {
      if (plan.steps.some(s => s.dependsOn.includes(step.id)))
        fail(409, tr('仍有其他步骤依赖此项，先调整它们的前置步骤。'));
      const next = this.commit(room.id, { steps: plan.steps.filter(s => s !== step) }, plan.revision);
      this.hub.forgetTaskMemory(room, [step]);
      return next;
    }
    if (action === 'run' && editable.has(step.status))
      return set({ status: 'queued', reason: '', review: null });
    if (action === 'stop' && step.status === 'queued')
      return set({ status: 'blocked', reason: tr('已取消排队。') });
    if (
      action === 'stop' &&
      step.status === 'running' &&
      this.hub.stopManagerTask(room.id, step.agent, step.attempt)
    )
      return this.read(room.id);
    if (action === 'block' && (editable.has(step.status) || step.status === 'queued'))
      return set({ status: 'blocked', reason: noteText(input.note) });
    if (action === 'inspect' && step.workspace && step.status !== 'running' && step.status !== 'queued') {
      const files = inspect(room, step);
      if (sameFiles(step.files, files)) return plan;
      const status = step.execution === 'success' ? deliveryStatus(files, !!step.resultText) : step.status;
      return set({
        files,
        status,
        ...(step.status === 'verified' && { reason: tr('文件在验收后发生变化，请重新核对。') }),
      });
    }
    if (action === 'verify' && reviewable.has(step.status) && step.execution === 'success') {
      const note = noteText(input.note);
      const files = inspect(room, step);
      if (!sameFiles(step.files, files)) {
        set({ files, status: deliveryStatus(files, !!step.resultText) });
        fail(409, tr('产物已变化，请核对最新文件后再验收。'));
      }
      if (files.some(f => f.state !== 'present')) fail(409, tr('仍有缺失或不可访问的交付文件。'));
      if (files.some(f => f.existing) && input.acceptExisting !== true)
        fail(409, tr('请先核对并确认沿用的已有文件。'));
      if (!files.length && !step.resultText) fail(409, tr('这一步尚无可核验的公开回复或交付文件。'));
      return set({ status: 'verified', reason: '', review: { note, at: timestamp() } });
    }
    fail(409, tr('当前状态无法执行这项操作。'));
  }
}
