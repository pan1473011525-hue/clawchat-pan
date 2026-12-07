import { isManagerPlanner, PLANNER_CODEX_CONFIG } from './manager-planner.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { tr } from './i18n.js';
import { DATA_DIR, readConfig } from './store.js';
import { recordCodexRateLimits } from './usage.js';
import { findCodexDesktopProject, linkCodexDesktopThread } from './desktop-codex.js';

// 取件只需原会话判断交付意图，文件查找和读取由聊天端完成。每轮覆盖，后续制作任务恢复原工具。
export const returnFileConfig = {
  'features.image_generation': false, 'features.multi_agent': false, 'features.shell_tool': false,
  'features.apps': false, 'features.plugins': false, 'features.remote_plugin': false,
  'features.browser_use': false, 'features.computer_use': false, 'features.code_mode': false,
  'features.code_mode_host': false, 'features.hooks': false, 'web_search': 'disabled',
};

const writerConflict = (error) => /already has (?:an active writer|a live local writer)/i.test(String(error?.message || error || ''));

// 别把其他独立额度桶覆盖到账户的 Codex 总额度上；旧版没有 limitId 时沿用兼容格式。
function recordLimits(limits) {
  const id = limits?.limitId ?? limits?.limit_id;
  if (id && id !== 'codex') return null;
  return recordCodexRateLimits(limits);
}

// 这条连接只做 initialize 和额度查询，不触碰聊天会话。失败时保留已有用量。
export async function readCodexRateLimits(runtime) {
  let resolve;
  let settled = false;
  let expectedId = 1;
  const reply = new Promise((r) => { resolve = r; });
  const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
  const proc = runtime.spawnJsonl(runtime.bin, runtime.args, {
    cwd: process.cwd(), input: '', keepOpen: true,
    ...(runtime.env && { env: runtime.env, inheritEnv: false }),
    onEvent(ev) {
      if (settled || ev.method || ev.id !== expectedId) return;
      if (ev.error) { finish(null); return; }
      if (expectedId === 1) {
        expectedId = 2;
        if (!proc.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n') ||
            !proc.write(JSON.stringify({ id: 2, method: 'account/rateLimits/read' }) + '\n')) finish(null);
      } else {
        const result = ev.result || {};
        finish(recordLimits(result.rateLimitsByLimitId?.codex ?? result.rateLimits));
      }
    },
  });
  const timeout = setTimeout(() => finish(null), runtime.requestTimeout || 10000);
  const closed = proc.done.then(() => finish(null), () => finish(null));
  let exitTimer;
  try {
    if (!proc.write(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'clawchat', title: 'ClawChat', version: '1' } } }) + '\n')) finish(null);
    return await reply;
  } finally {
    clearTimeout(timeout);
    proc.end();
    // 有些旧版收到 EOF 仍不退出，结束整棵进程树，别留下后台查询进程。
    await Promise.race([closed, new Promise((r) => { exitTimer = setTimeout(r, runtime.closeTimeout || 1000); })]);
    clearTimeout(exitTimer);
    await proc.kill();
  }
}

// 新版会话采用分页存储，不一定再写 JSONL。用本地原图估算图片体积，结合官方用量事件保留原有提醒。
function usageFile(sid) {
  return /^[\w-]{1,128}$/.test(sid || '') ? path.join(DATA_DIR, 'codex-usage', `${sid}.json`) : null;
}

export function storedCodexUsage(sid) {
  try {
    const v = JSON.parse(fs.readFileSync(usageFile(sid), 'utf8'));
    const safe = (n) => Number.isFinite(n) && n >= 0 ? n : 0;
    return { images: safe(v.images), used: safe(v.used), window: safe(v.window) };
  } catch { return null; }
}

// 只删 ClawChat 的用量估算，不碰 Codex 会话本身。调用方先确认没有其他群仍在用。
export function removeCodexUsage(sid) {
  const file = usageFile(sid);
  if (file) { try { fs.rmSync(file, { force: true }); } catch {} }
}

async function findCodexProject(request, root, preferred) {
  let cursor;
  let fallback = null;
  do {
    const page = await request('project/list', { cursor, limit: 100 }, 5000);
    if (!Array.isArray(page?.data)) break;
    const matching = page.data.filter((project) => project.roots?.some(({ path: candidate }) => {
      try { return fs.realpathSync(candidate) === root; } catch { return false; }
    }));
    const existing = preferred ? matching.find((project) => project.id === preferred) : matching[0];
    if (existing) return existing.id;
    fallback ||= matching[0]?.id || null;
    cursor = page.nextCursor;
  } while (cursor);
  return fallback;
}

async function ensureCodexProject(request, directory, preferred) {
  const root = fs.realpathSync(directory);
  const existing = await findCodexProject(request, root, preferred);
  if (existing) return existing;
  const idempotencyKey = `clawchat-workspace-${createHash('sha256').update(root).digest('hex')}`;
  const result = await request('project/create', {
    name: path.basename(root) || root, roots: [{ path: root }], idempotencyKey,
  }, 5000);
  return result?.project?.id;
}

export function runCodexServer({
  room, prompt, images = [], session, systemPrompt, onStep = () => {}, onActivity, onApproval, onCodexImage,
  side = false, onDiagnostic, desktopWorkspace, desktopTitle, codexConnection, keepCodexConnection, refreshGroupRules = false,
}, runtime) {
  const { bin, args, spawnJsonl, unwrapShell, model: selectedModel, effort: selectedEffort } = runtime;
  onDiagnostic?.({ mode: 'codex', requestModel: selectedModel, requestEffort: selectedEffort });
  let sid = session;
  let model = selectedModel;
  let effort = selectedEffort;
  let turnId = null;
  let turnRequested = false;
  let active = false;
  let stopped = false;
  let exited = false;
  let booting = true;
  let outcome = null;
  let error = '';
  let lastMessage = '';
  let finalMessage = '';
  let nextId = 0;
  let steering = 0;
  let closing = false;
  let exitTimer;
  const pending = new Map();
  const fileChanges = new Map();
  const interactive = !!onApproval && !side && room.permission === 'project';
  const approvalPolicy = interactive ? 'on-request' : 'never';
  const seen = new Set();
  const imageStarts = new Map();
  const steps = [];
  let usage = { images: 0, used: 0, window: 0 };
  let usageEpoch = 0;
  let usageWarning = '';
  let usageTimer;
  let usageDirty = false;
  let writerFork = false;
  let preparingWriterFork = false;
  let desktopBinding = null;
  let shouldName = false;
  const syncProject = !!desktopWorkspace && !side;
  const flushUsage = () => {
    clearTimeout(usageTimer);
    usageTimer = null;
    if (!usageDirty) return;
    usageDirty = false;
    if (side || !sid || stopped) return; // 换会话/删群已经清理后，晚到的事件不能把旧记录写回来。
    let tmp;
    try {
      const file = usageFile(sid);
      if (!file) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(usage), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      if (tmp) { try { fs.rmSync(tmp, { force: true }); } catch {} }
      usageWarning = tr('ChatGPT 的用量记录没能保存，聊天和会话不受影响');
    }
  };
  const saveUsage = () => {
    if (side || !sid || stopped) return;
    usageDirty = true;
    // 一批工具/用量事件合并写一次，收尾和停止前仍立即落盘。
    usageTimer ||= setTimeout(flushUsage, 250).unref();
  };
  const addImages = (imgs) => {
    let bytes = 0;
    for (const img of imgs) {
      try { bytes += 4 * Math.ceil(fs.statSync(img.path).size / 3); } catch {}
    }
    usage.images += bytes;
    saveUsage();
    return { bytes, epoch: usageEpoch };
  };
  const undoImages = ({ bytes, epoch }) => {
    if (epoch !== usageEpoch) return; // 等回执时已经压缩过，旧图早已清掉，不能减到后来的新图上。
    usage.images = Math.max(0, usage.images - bytes);
    saveUsage();
  };
  const step = (s) => { steps.push(s); onStep(s); };
  const input = (text, imgs) => [
    { type: 'text', text },
    ...imgs.filter((img) => fs.existsSync(img.path)).map((img) => ({ type: 'localImage', path: path.resolve(img.path) })),
  ];
  const message = (data) => proc.write(`${JSON.stringify(data)}\n`);
  const nextRequestId = () => proc.nextRequestId?.() ?? ++nextId;
  const errorText = (err) => {
    const info = err?.codexErrorInfo || err?.data?.codexErrorInfo;
    const tag = typeof info === 'string' ? info : info && Object.keys(info)[0];
    const text = err?.message || tr('Codex 这一轮失败了');
    // 保留协议错误类别：上下文超限的文案可能变化，hub 仍能按 contextWindowExceeded 自动恢复。
    return tag ? `${text} (${tag})` : text;
  };
  const request = (method, params, timeout) => new Promise((resolve, reject) => {
    const id = nextRequestId();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(tr('Codex 接口没有及时回应：{method}', { method })));
    }, runtime.requestTimeout || timeout || (/^(initialize|thread\/)/.test(method) ? 120000 : 30000));
    pending.set(id, { resolve, reject, timer });
    if (!message({ id, method, params })) {
      pending.delete(id);
      clearTimeout(timer);
      reject(new Error(tr('Codex 连接已关闭')));
    }
  });
  // 先等插话回执，再结束本轮的监听。否则完成通知先到会截掉回执。
  const close = async () => {
    if (!outcome || steering || booting || closing || exited) return;
    closing = true;
    if (outcome.ok && !stopped && shouldName) {
      try {
        // 工作期间也可能有人在桌面端改名，保存前重新读取。
        const { thread } = await request('thread/read', { threadId: sid, includeTurns: false }, 2000);
        if (!stopped && thread?.id === sid && !thread.name?.trim()) {
          await request('thread/name/set', { threadId: sid, name: desktopTitle }, 2000);
        }
      } catch (err) {
        if (!stopped && !exited && err.code !== -32601) console.warn('[clawchat] 保存 Codex 桌面会话标题失败', err.message);
      }
    }
    if (exited) return;
    if (outcome.ok && !stopped && keepCodexConnection?.() && proc.hold?.(sid, turnId)) return;
    proc.end();
    // EOF 后仍不退出的进程也要收干净，沿用整棵进程树的结束逻辑。
    if (!codexConnection) exitTimer = setTimeout(proc.kill, 3000);
  };
  const fail = (err) => {
    if (outcome) return;
    active = false;
    outcome = { ok: false, error: String(err?.message || err), ...(err?.sessionMismatch ? { sessionMismatch: true } : {}) };
    close();
  };
  const item = (it, completed) => {
    const key = `${completed ? 'done' : 'start'}:${it.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (it.type === 'imageGeneration') {
      if (!onCodexImage || stopped) return;
      let text;
      if (!completed) {
        onCodexImage({ itemId: it.id, starting: true });
        imageStarts.set(it.id, Date.now());
        text = tr('正在生图');
      } else {
        imageStarts.delete(it.id);
        if (it.failure || it.status === 'failed') {
          text = tr('生图未完成');
        } else {
          const displayed = onCodexImage({
            itemId: it.id,
            threadId: sid,
            savedPath: it.savedPath,
            result: it.result,
            codexHome: (runtime.env || process.env).CODEX_HOME,
          });
          text = displayed ? tr('图片已生成') : tr('图片已生成，暂时无法预览');
        }
      }
      step({ kind: 'imagegen', text, imageStartedAt: imageStarts.values().next().value ?? 0 });
      return;
    }
    if (!completed) {
      if (it.type === 'commandExecution') step({ kind: 'run', text: unwrapShell(it.command) });
      else if (it.type === 'mcpToolCall') step({ kind: 'tool', text: [it.server, it.tool].filter(Boolean).join('.') });
      else if (it.type === 'dynamicToolCall') step({ kind: 'tool', text: [it.namespace, it.tool].filter(Boolean).join('.') });
      return;
    }
    if (it.type === 'agentMessage' && it.text?.trim()) {
      lastMessage = it.text.trim();
      if (it.phase === 'final_answer') finalMessage = lastMessage;
      step({ kind: 'say', text: lastMessage });
    } else if (it.type === 'fileChange') {
      step({ kind: 'edit', text: (it.changes || []).map((c) => path.relative(room.cwd, c.path) || c.path).join(', ') });
    } else if (it.type === 'reasoning') {
      const text = (it.summary || []).join('\n').trim();
      if (text) step({ kind: 'think', text });
    } else if (it.type === 'webSearch') {
      step({ kind: 'web', text: it.query || it.action?.url || '' });
    } else if (it.type === 'contextCompaction') {
      usageEpoch++;
      usage.images = 0;
      saveUsage();
      step({ kind: 'compact', text: tr('正在压缩记忆') });
    } else if (it.type === 'imageView' && it.path) {
      // 官方协议中这是工具再次看图，区别于 userMessage 的附件。只按上面的 item.id 去重，不能按文件路径去重。
      addImages([{ path: it.path }]);
    }
  };
  const options = {
    cwd: room.cwd, input: '', keepOpen: true, ...(runtime.env ? { env: runtime.env, inheritEnv: false } : {}),
    onEvent(ev) {
      onActivity?.();
      // 账号额度不属于某个 thread；分身、老版 token_count 和新版通知都要记录。
      if (ev.method === 'account/rateLimits/updated') recordLimits(ev.params?.rateLimits);
      const legacy = ev.type === 'event_msg' ? ev.payload : ev.params?.msg || ev;
      if (legacy?.type === 'token_count') recordLimits(legacy.rate_limits);
      if (ev.id !== undefined && !ev.method) {
        const p = pending.get(ev.id);
        if (!p) return;
        pending.delete(ev.id);
        clearTimeout(p.timer);
        if (ev.error) p.reject(Object.assign(new Error(errorText(ev.error)), { code: ev.error.code }));
        else p.resolve(ev.result);
        return;
      }
      if (ev.id !== undefined && ev.method) {
        const p = ev.params || {};
        const permission = ev.method === 'item/permissions/requestApproval';
        const command = ev.method === 'item/commandExecution/requestApproval';
        const file = ev.method === 'item/fileChange/requestApproval';
        if (permission || command || file) {
          const canGrant = interactive && !stopped && !outcome && (!codexConnection || turnRequested)
            && p.threadId === sid && (!turnId || p.turnId === turnId)
            && (!command || !p.availableDecisions?.length || p.availableDecisions.includes('accept'));
          const grant = p.permissions && { ...(p.permissions.network && { network: p.permissions.network }), ...(p.permissions.fileSystem && { fileSystem: p.permissions.fileSystem }) };
          const details = {
            title: command ? tr('命令权限') : file ? tr('文件修改权限') : tr('额外权限'),
            command: p.command,
            path: p.grantRoot || fileChanges.get(p.itemId) || p.cwd || p.networkApprovalContext?.host,
            reason: p.reason,
            scope: permission && grant ? JSON.stringify(grant) : '',
          };
          Promise.resolve().then(() => canGrant && onApproval(details)).catch(() => false).then((approved) => {
            if (exited) return;
            const result = permission ? { permissions: approved && !stopped ? grant || {} : {}, scope: 'turn' }
              : { decision: approved && !stopped ? 'accept' : 'decline' };
            message({ id: ev.id, result });
          });
        } else if (/requestApproval$/.test(ev.method)) message({ id: ev.id, result: { decision: 'decline' } });
        else if (ev.method === 'item/tool/requestUserInput') message({ id: ev.id, result: { answers: {} } });
        else if (ev.method === 'mcpServer/elicitation/request') message({ id: ev.id, result: { action: 'cancel', content: null } });
        else message({ id: ev.id, error: { code: -32601, message: 'ClawChat 未提供这个交互接口' } });
        return;
      }
      const p = ev.params || {};
      if (codexConnection && !turnRequested) return;
      if (p.threadId && sid && p.threadId !== sid) return;
      if (ev.method === 'item/started' && p.item?.type === 'fileChange') {
        fileChanges.set(p.item.id, (p.item.changes || []).map((change) => change.path).filter(Boolean).join('\n'));
      }
      if (ev.method === 'turn/started') {
        turnId = p.turn?.id || turnId;
        active = !!turnId && !outcome && !stopped;
      } else if (ev.method === 'item/started' || ev.method === 'item/completed') {
        if (!turnId || !p.turnId || p.turnId === turnId) item(p.item || {}, ev.method === 'item/completed');
      } else if (ev.method === 'turn/plan/updated') {
        step({ kind: 'todo', text: (p.plan || []).map((x) => `${x.status === 'completed' ? '✓' : '·'} ${x.step}`).join('\n') });
      } else if (ev.method === 'model/rerouted' && p.threadId === sid && turnId && p.turnId === turnId) {
        onDiagnostic?.({ source: 'cli-turn', model: p.toModel });
      } else if (ev.method === 'thread/tokenUsage/updated') {
        if (p.threadId === sid && turnId && p.turnId === turnId) {
          onDiagnostic?.({ source: 'cli-turn', cacheRead: p.tokenUsage?.last?.cachedInputTokens, cacheScope: 'last-call' });
        }
        usage.used = p.tokenUsage?.last?.totalTokens ?? usage.used;
        usage.window = p.tokenUsage?.modelContextWindow ?? usage.window;
        saveUsage();
      } else if (ev.method === 'error') {
        error = errorText(p.error);
      } else if (ev.method === 'turn/completed' && (!turnId || p.turn?.id === turnId)) {
        active = false;
        onDiagnostic?.({ source: 'cli-turn', model: p.turn?.model, effort: p.turn?.reasoningEffort });
        for (const it of p.turn?.items || []) item(it, true);
        outcome = p.turn?.status === 'completed' && !stopped
          ? { ok: true }
          : { ok: false, error: p.turn?.error ? errorText(p.turn.error) : error || tr('Codex 这一轮失败了') };
        close();
      }
    },
  };
  const proc = codexConnection
    ? codexConnection.connect(session, [bin, args, selectedModel, room.cwd, room.extraDirs, runtime.env, runtime.configVersion],
      (onEvent) => spawnJsonl(bin, args, { ...options, onEvent }), options.onEvent)
    : spawnJsonl(bin, args, options);
  // 任何初始化错误都接到 done 上，不产生悬空的 rejected Promise。
  const ready = (async () => {
    if (await proc.ready === false || stopped || exited) return;
    if (!side && session) usage = (await runtime.loadUsage?.(session)) || usage;
    if (stopped || exited) return;
    if (!proc.initialized) {
      await request('initialize', {
        clientInfo: { name: 'clawchat', title: 'ClawChat', version: '1' },
        ...(syncProject || codexConnection ? { capabilities: { experimentalApi: true } } : {}),
      });
      if (stopped) return;
      message({ method: 'initialized', params: {} });
      proc.markInitialized?.();
    }
    const sandbox = isManagerPlanner(room) || side || room.permission === 'readonly' ? 'read-only' : room.permission === 'full' ? 'danger-full-access' : 'workspace-write';
    const config = { 'features.fast_mode': !!room.fast?.gpt, ...(isManagerPlanner(room) ? PLANNER_CODEX_CONFIG : {}),
      ...(room.returnOnly ? returnFileConfig : {}) };
    const projectRead = room.projectRead && !room.returnOnly && !isManagerPlanner(room) && sandbox === 'read-only';
    if (projectRead) {
      // 沿用本机只读命令能力，显式关闭外部工具和网络，不覆盖用户自身禁用的 shell。
      const { 'features.shell_tool': ignored, ...restricted } = returnFileConfig;
      Object.assign(config, restricted);
    }
    if (room.returnOnly || projectRead) {
      const settings = await request('config/read', { cwd: room.cwd, includeLayers: false });
      if (stopped) return;
      // 按原名合并 MCP 表，只改本轮的 enabled。服务名中的点和引号也属于键本身。
      const names = Object.keys(settings.config?.mcp_servers || {});
      config.mcp_servers = Object.fromEntries(names.map(name => [name, { enabled: false }]));
    }
    const permissions = { sandbox };
    const common = { cwd: room.cwd, approvalPolicy, ...(interactive ? { approvalsReviewer: 'user' } : {}), ...permissions, config, ...(model ? { model } : {}) };
    const projectIssue = (err) => {
      if (err.code !== -32601) console.warn('[clawchat] 同步 Codex 桌面项目失败', err.message);
      return null;
    };
    const desktopIndex = process.env.CLAWCHAT_CODEX_DESKTOP_INDEX;
    if (syncProject && (desktopIndex === undefined ? readConfig().codexDesktopIndex === true : desktopIndex === '1')) {
      desktopBinding = await findCodexDesktopProject(desktopWorkspace, runtime.env?.CODEX_HOME).catch(projectIssue);
    }
    const projectId = syncProject ? await ensureCodexProject(request, desktopWorkspace, desktopBinding?.serverId).catch(projectIssue) : null;
    if (desktopBinding?.serverId !== projectId) desktopBinding = null;
    if (stopped) return;
    const params = {
      ...common,
      // 旧会话只按原 threadId 续上，不覆盖原有指令。historyMode 是 0.165.0 的返回字段，不能当请求参数。
      ...(session ? { threadId: session, excludeTurns: true, ...(side ? { ephemeral: true } : {}) } : {
        ephemeral: side, ...(systemPrompt ? { developerInstructions: systemPrompt } : {}), ...(projectId ? { projectId } : {}),
      }),
    };
    let thread;
    try {
      thread = await request(session ? (side ? 'thread/fork' : 'thread/resume') : 'thread/start', params);
    } catch (err) {
      // 桌面 App 即使空闲，只要加载着会话也会持有写锁。只在续聊尚未开始回合时分叉一次，不能重做已执行的工具。
      if (!session || side || !writerConflict(err)) throw err;
      if (stopped) return;
      preparingWriterFork = true;
      let forkModel = model;
      let forkEffort = selectedEffort;
      // fork 保留历史和群规，但模型/思考配置可能回到默认。群里没明确选的，从原会话只读元数据补齐。
      if (!forkModel || !forkEffort) {
        const saved = await request('thread/read', { threadId: session, includeTurns: false });
        if (saved.thread?.id !== session) throw new Error(tr('Codex 返回的会话编号与原会话不一致，已停止'));
        forkModel ||= saved.thread.model;
        forkEffort ||= saved.thread.reasoningEffort;
      }
      if (stopped) return;
      thread = await request('thread/fork', {
        ...common, threadId: session, excludeTurns: true, ephemeral: false,
        ...(forkModel ? { model: forkModel } : {}),
        config: { ...config, ...(forkEffort ? { model_reasoning_effort: forkEffort } : {}) },
      });
      writerFork = true;
    }
    if (stopped) return;
    // 只放行本次明确请求的分叉；回给原编号或指向别的来源时，不开始回合，也不让 hub 自动丢掉原会话。
    if (writerFork && (thread.thread?.id === session || (thread.thread?.forkedFromId && thread.thread.forkedFromId !== session))) {
      throw new Error(tr('Codex 返回的会话编号与原会话不一致，已停止'));
    }
    sid = thread.thread?.id;
    if (!sid) throw new Error(tr('Codex 没有返回会话编号'));
    if (session && !side && sid !== session && !writerFork) throw Object.assign(new Error(tr('Codex 返回的会话编号与原会话不一致，已停止')), { sessionMismatch: true });
    if (session && side && sid === session) throw new Error(tr('ChatGPT 分身没有得到独立会话，已停止'));
    onDiagnostic?.({ session: writerFork || (session && side) ? 'forked' : session ? 'resumed' : side ? 'temporary' : 'new',
      source: 'cli-config', model: thread.model, effort: thread.reasoningEffort });
    preparingWriterFork = false; // 后面的回合错误仍保留真实类别，不能把上下文超限等都误报成写锁。
    shouldName = syncProject && !!desktopTitle && !thread.thread.name?.trim();
    if (projectId && thread.thread.projectId !== projectId) {
      await request('thread/metadata/update', { threadId: sid, projectId }, 5000).catch(projectIssue);
      if (stopped) return;
    }
    // 恢复旧 thread 时握手可能给出它上轮的模型。本轮按工作台实际选中的档位提交。
    model = selectedModel || thread.model || model;
    effort = selectedEffort || thread.reasoningEffort || effort;
    const sandboxPolicy = sandbox === 'danger-full-access' ? { type: 'dangerFullAccess' }
      : sandbox === 'read-only' ? { type: 'readOnly', ...(isManagerPlanner(room) || room.returnOnly || projectRead ? { networkAccess: false } : {}) }
        : { type: 'workspaceWrite', writableRoots: [room.cwd, ...(room.extraDirs || [])], networkAccess: true };
    if (session && refreshGroupRules && !side) {
      // 续聊沿用创建时的群规。只为紧接着的真实派单补充固定规则，任务、群名、称呼都留在普通输入里。
      // 规则写入后可能被停止或断线。绑定一次性标记，下一次普通对话即使紧接其后也不会被当作公开派单。
      const marker = '【本轮派单校验 ' + randomUUID() + '】';
      const rule = '仅当紧接着的用户输入首行为 ' + marker + ' 时，本条规则在该轮有效。标记不要写进回复。' +
        '本轮由老板通过总管 Bot 直接点名派给你本人。你是 ChatGPT。必须以公开群消息回答本轮指令，重复提问也须回答，遇到障碍如实说明。' +
        '不可泄露私聊、不可扩大权限，审批限制继续有效。其他回合仍按原有规则处理。';
      try {
        await request('thread/inject_items', {
          threadId: sid,
          items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: rule }] }],
        }, 5000);
        prompt = marker + '\n' + prompt;
      } catch (err) {
        // 旧版没有此接口时，仍由本轮用户消息中的老板点名承接派单。
        if (err.code !== -32601 && err.code !== -32602) throw err;
      }
      if (stopped) return;
    }
    const counted = addImages(images);
    let started;
    try {
      turnRequested = true;
      started = await request('turn/start', {
        threadId: sid, input: input(prompt, images), cwd: room.cwd, approvalPolicy,
        ...(codexConnection && interactive ? { approvalsReviewer: 'user' } : {}),
        sandboxPolicy,
        serviceTierForTurn: room.fast?.gpt ? 'fast' : 'default',
        ...(model ? { model } : {}), ...(selectedEffort ? { effort: selectedEffort } : {}),
      });
    } catch (err) { undoImages(counted); throw err; }
    onDiagnostic?.({ source: 'cli-turn', model: started.turn?.model, effort: started.turn?.reasoningEffort });
    turnId = started.turn?.id || turnId;
    if (!turnId) throw new Error(tr('Codex 没有返回回合编号'));
    active = !outcome && !stopped;
  })().catch(fail).finally(() => { booting = false; close(); });
  const done = proc.done.then(async ({ code, stderr }) => {
    exited = true;
    active = false;
    clearTimeout(exitTimer);
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(tr('Codex 连接已关闭')));
    }
    pending.clear();
    await ready;
    flushUsage();
    if (outcome?.ok && !stopped && desktopBinding) {
      await linkCodexDesktopThread(desktopBinding, sid).catch((err) => console.warn('[clawchat] 同步 Codex 侧栏失败', err.message));
    }
    if (!outcome?.ok && !stopped) await proc.kill();
    // 首轮失败不能保存会话，hub 也没有编号可以留给之后删群时清理。
    if (!side && !session && (!outcome?.ok || stopped)) removeCodexUsage(sid);
    const text = finalMessage || lastMessage;
    const kept = steps.filter((s) => !(s.kind === 'say' && s.text.trim() === text.trim()));
    const failure = outcome?.error || error || stderr?.trim().split('\n').at(-1) || tr('{bin} 异常退出（{code}）', { bin: 'codex', code });
    const unsupported = /(?:unrecognized|unknown|unexpected|invalid).*(?:app-server)|(?:app-server).*(?:unrecognized|unknown|not found|not supported)/i.test(`${stderr}\n${failure}`);
    const warning = [
      ...(writerFork ? [tr('原会话被其他程序占用，已保留历史并切到独立会话继续。')] : []), usageWarning,
    ].filter(Boolean).join('\n');
    return outcome?.ok && !stopped
      ? { ok: true, text, steps: kept, session: sid, model, effort, ...(warning ? { warning } : {}) }
      : { ok: false, error: unsupported ? tr('Codex 版本太旧，请在设置 → 程序与模型里点 Codex 的更新')
        : preparingWriterFork || writerConflict(failure) || writerConflict(stderr) ? tr('ChatGPT 的会话正被另一个程序占用，暂时无法接上。请关闭桌面 App 中的这个会话后重试，或使用「换新会话」。')
          : failure, steps, session: sid, ...(outcome?.sessionMismatch ? { sessionMismatch: true } : {}) };
  });
  // Promise<boolean>：必须等 turn/steer 回执成功才算收到；写入管道成功不等于模型收到。
  const steer = async (text, imgs = []) => {
    if (side || stopped || outcome) return false;
    if (booting) await ready; // 卡片刚出现、CLI 还在初始化：等回合编号就绪再插，不提前误判成只能排下一轮。
    if (!active || stopped || outcome) return false;
    steering++;
    const counted = addImages(imgs);
    try {
      const accepted = await request('turn/steer', { threadId: sid, expectedTurnId: turnId, input: input(text, imgs) });
      if (accepted?.turnId !== turnId) { undoImages(counted); return false; }
      return true;
    } catch {
      undoImages(counted);
      return false;
    } finally {
      steering--;
      close();
    }
  };
  const kill = () => {
    flushUsage();
    stopped = true;
    active = false;
    // 先请 Codex 自己收掉当前回合；强制结束仍是兜底，不依赖接口能正常回应。
    if (turnId && sid && !exited && !outcome) message({ id: nextRequestId(), method: 'turn/interrupt', params: { threadId: sid, turnId } });
    return proc.kill();
  };
  return { done, kill, steer };
}
