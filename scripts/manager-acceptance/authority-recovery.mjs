// 真成员生成一张合成 PNG，仅传至本地接收器。三个磁盘快照分别交给新的 Node 进程恢复。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
const self = fileURLToPath(import.meta.url),
  branch = process.argv[2];
if (!['--live-isolated', '--restore-checkpoint'].includes(branch)) throw Error('需要显式选择隔离联调模式');
const root =
  branch === '--live-isolated'
    ? fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'clawchat-auth-recovery-'))
    : null;
if (root) {
  process.env.CLAWCHAT_HOME = path.join(root, 'data');
  process.env.CLAWCHAT_PROJECTS = path.join(root, 'projects');
  console.log(root);
}
const { Store, saveManagerBotState } = await import('../../lib/store.js');
const { Hub } = await import('../../lib/hub.js');
const { ManagerBot } = await import('../../lib/manager-bot.js');
const { makeWork } = await import('../../lib/room-work.js');
const { scheduleRestore } = await import('../../lib/manager-recovery.js');
const sum = b => createHash('sha256').update(b).digest('hex');
if (branch === '--restore-checkpoint') {
  const [room, id] = process.argv.slice(3);
  let attempts = 0,
    sends = 0;
  const never = () => {
    attempts++;
    throw Error('恢复中不应重新派单');
  };
  const store = new Store(),
    hub = new Hub(store, { run: never });
  const manager = new ManagerBot({ store, hub, run: never });
  manager.replyTo.set(id, async (_t, _g, f) => {
    if (f) sends++;
    return false;
  });
  try {
    await Promise.all([scheduleRestore(manager, room), scheduleRestore(manager, room)]);
    await scheduleRestore(manager, room);
    const r = manager.state.requests.find(x => x.id === id),
      t = r.tasks[0];
    console.log(
      JSON.stringify({
        state: r.state,
        task: t.state,
        attempts,
        sends,
        recovery: t.recovery,
        journal: r.deliveryJournal || [],
        mediaFinished: t.mediaFinished || false,
      })
    );
  } finally {
    manager.close();
    await hub.shutdown();
  }
} else {
  const agents = await import('../../lib/agents.js');
  agents.setupPath();
  await agents.detectEngines();
  const project = path.join(root, 'projects', '竹影'),
    data = process.env.CLAWCHAT_HOME;
  fs.mkdirSync(project, { recursive: true });
  const name = '竹影',
    file = path.join(project, name + '.png'),
    id = 'aa115522cc',
    attempt = id + '-1';
  const trace = {
    method:
      '真实 ChatGPT 依指令新建 PNG，启动一个明确获准的制作步骤；恢复使用三个真实磁盘边界的快照，接收器仅在本机。',
    calls: [],
    checkpoints: {},
    receipts: [],
    checks: {},
  };
  const save = () =>
    fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify(trace, null, 2), { mode: 0o600 });
  const store = new Store(),
    room = store.createRoom({
      name: '合成图片恢复组',
      cwd: project,
      members: ['gpt', 'gemini'],
      permission: 'project',
      collab: false,
      efforts: { gpt: 'low' },
    });
  const checkpoint = key => {
    if (trace.checkpoints[key]) return;
    const dir = path.join(root, key);
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ['rooms.json', path.join('rooms', room.id), 'manager-bot/state.json']) {
      const dst = path.join(dir, n);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(path.join(data, n), dst, { recursive: true });
    }
    trace.checkpoints[key] = {
      disk: dir,
      generated: fs.existsSync(file),
      sha256: fs.existsSync(file) ? sum(fs.readFileSync(file)) : null,
    };
    save();
  };
  const active = new Set();
  const hub = new Hub(store, {
    run: (agent, opts) => {
      const call = {
        agent,
        at: Date.now(),
        promptSha256: sum(opts.prompt),
        hasDecision: opts.prompt.includes('已答复的决定'),
      };
      trace.calls.push(call);
      save();
      const h = agents.runAgent(agent, opts);
      active.add(h);
      return {
        ...h,
        done: h.done
          .then(o => {
            call.ok = o.ok;
            call.model = o.model || null;
            call.text = o.text;
            call.error = o.error;
            if (fs.existsSync(file)) checkpoint('worker-file-before-receipt');
            save();
            return o;
          })
          .finally(() => active.delete(h)),
      };
    },
  });
  const manager = new ManagerBot({
    store,
    hub,
    save: s => {
      saveManagerBotState(s);
      const r = s.requests.find(x => x.id === id);
      if (r?.tasks[0]?.state === 'sending' && r.deliveryJournal?.some(e => e.status === 'sent'))
        checkpoint('ack-before-request-close');
    },
  });
  try {
    manager.configure({
      enabled: true,
      agent: 'gpt',
      gptEffort: 'low',
      grants: [{ roomId: room.id, read: true, assign: true, stop: true }],
    });
    const owner = (text, prev, tasks = []) => {
      const m = store.appendMessage(room.id, { from: 'user', text, to: [] });
      return makeWork(store, hub, room, {
        group: true,
        sourceId: 'group:' + m.seq,
        sourceSeq: m.seq,
        source: text,
        prior: prev,
        authorityOnly: !!prev,
        tasks,
      });
    };
    const w = owner('可以制作和生图，外发要等我批准。');
    const text =
      '在本群项目目录内，用 Python 标准库或本机工具新建一张 128×128 像素的竹影图案 PNG，命名竹影.png。请实际写入有效 PNG 原件，只生成这一张，勿接入任何图像服务。完成后在群里给出交付文件：竹影｜项目内绝对路径，并在成员协议 evidence 中引用文件名。';
    const task = {
      id: attempt,
      roomId: room.id,
      agent: 'gpt',
      kind: 'assignment',
      role: 'make',
      text,
      baseText: text,
      state: 'queued',
      dependsOn: [],
      imageItems: [name],
      mediaDelivery: { hint: 'PNG', items: [name] },
    };
    const approved = owner('我批准外发。', w, [task]);
    trace.ledger = approved.authority;
    trace.work = { id: approved.id, version: approved.version };
    manager.replyTo.set(id, async (_text, guard, f) => {
      if (!f) return true;
      if (!guard()) return false;
      trace.receipts.push({ file: f.name, sha256: sum(f.bytes), bytes: f.bytes.length });
      checkpoint('receiver-got-bytes-before-ack');
      save();
      return true;
    });
    const r = {
      id,
      binding: 'isolated',
      scopeRoomId: room.id,
      state: 'working',
      text,
      at: Date.now(),
      tasks: [task],
    };
    manager.commit({ ...manager.state, requests: [r, ...manager.state.requests] });
    manager.launch(id, task);
    const deadline = Date.now() + 240000;
    while (
      Date.now() < deadline &&
      ['working', 'queued', 'planning'].includes(manager.state.requests.find(x => x.id === id)?.state)
    )
      await sleep(120);
    const final = manager.state.requests.find(x => x.id === id);
    trace.final = {
      state: final.state,
      task: final.tasks[0].state,
      reason: final.tasks[0].reason,
      result: final.result,
    };
    for (const cp of Object.values(trace.checkpoints)) {
      const result = execFileSync(process.execPath, [self, '--restore-checkpoint', room.id, id], {
        env: { ...process.env, CLAWCHAT_HOME: cp.disk },
        encoding: 'utf8',
        timeout: 20000,
      });
      cp.restored = JSON.parse(result.trim().split('\n').at(-1));
      save();
    }
    const checkpoints = Object.values(trace.checkpoints),
      a = trace.checkpoints['worker-file-before-receipt']?.restored,
      b = trace.checkpoints['receiver-got-bytes-before-ack']?.restored,
      c = trace.checkpoints['ack-before-request-close']?.restored;
    trace.checks = {
      oneRealMaker: trace.calls.length === 1 && trace.calls[0].ok === true,
      decisionInPrompt: trace.calls[0]?.hasDecision === true,
      oneFile: trace.receipts.length === 1 && trace.receipts[0].sha256 === sum(fs.readFileSync(file)),
      lostWithFile:
        a?.state === 'interrupted' &&
        a.recovery?.process === 'lost' &&
        a.recovery?.artifacts === 'unverifiable' &&
        a.recovery?.observed === 1,
      unknownAfterReceipt:
        b?.state === 'interrupted' &&
        b.recovery?.process === 'exited' &&
        b.recovery?.artifacts === 'verified' &&
        b.recovery?.delivery === 'unknown',
      acknowledged: c?.state === 'done' && c.recovery?.delivery === 'sent' && c.mediaFinished,
      noReplay:
        checkpoints.length === 3 &&
        checkpoints.every(x => x.restored?.sends === 0 && x.restored?.attempts === 0),
      originalCompleted: final.state === 'done',
    };
    trace.passed = Object.values(trace.checks).every(Boolean);
    if (!trace.passed) process.exitCode = 1;
  } catch (err) {
    trace.error = String(err.message);
    trace.passed = false;
    process.exitCode = 1;
  } finally {
    for (const h of active) h.kill?.();
    manager.close();
    await hub.shutdown();
    save();
    console.log(JSON.stringify({ passed: trace.passed, checks: trace.checks, error: trace.error }));
  }
}
