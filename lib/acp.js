import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.js';
import { tr } from './i18n.js';
import { workspaceRoots } from './workspaces.js';
import { queueHarnessWorkspace } from './desktop-harness.js';
import { readHarnessAccount } from './dsh-account.js';

const DSH_BUNDLE = 'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
export const HARNESS_MODEL = {
  id: 'deepseek-flash',
  name: 'DeepSeek-V4.1-Flash',
  vision: true,
  efforts: ['low', 'high', 'max'],
  defaultEffort: 'high',
};

export function dshBinary(which) {
  const installed = which('dsh');
  if (installed || process.platform !== 'darwin') return installed;
  for (const dir of ['/Applications', path.join(process.env.HOME || '', 'Applications')]) {
    const bin = path.join(dir, DSH_BUNDLE);
    try { fs.accessSync(bin, fs.constants.X_OK); return bin; } catch {}
  }
  return null;
}

function failure(error) {
  return { done: Promise.resolve({ ok: false, error, session: null, steps: [] }), kill() {} };
}

export function runHarness(opts, { which, spawnJsonl }) {
  const bin = dshBinary(which);
  if (!bin) return failure(tr('找不到 DeepSeek Harness 的 dsh 命令'));
  const selected = opts.room.models?.dsh;
  const selectedEffort = opts.room.efforts?.dsh;
  if ((selected && selected !== 'auto' && selected !== HARNESS_MODEL.id) || (selectedEffort && !HARNESS_MODEL.efforts.includes(selectedEffort))) {
    return failure(tr('所选模型或思考强度不可用（{choice}），请手动重新选择', { choice: [selected || HARNESS_MODEL.id, selectedEffort].filter(Boolean).join(' · ') }));
  }
  let running;
  let stopped = false;
  const stopResult = () => ({ ok: false, error: tr('已停止'), session: opts.session || null, steps: [] });
  const { promise: cancelled, resolve: cancel } = Promise.withResolvers();
  const launch = (async () => {
    const account = await readHarnessAccount(process.env, undefined, opts.room.cwd).catch(() => null);
    if (stopped) return stopResult();
    // 只选择 Harness 自带的路由，由 Harness 自己解析登录凭据。
    const provider = account?.mode === 'platform' ? 'deepseek-account' : 'deepseek-official';
    running = startHarness(opts, bin, provider, selectedEffort, spawnJsonl);
    return running.done;
  })();
  return {
    done: Promise.race([launch, cancelled]),
    kill() {
      if (running) return running.kill();
      stopped = true;
      cancel(stopResult());
    },
    steer(body, images) { return running?.steer?.(body, images) ?? false; },
  };
}

function startHarness(opts, bin, provider, selectedEffort, spawnJsonl) {
  const parent = path.join(DATA_DIR, 'acp-runs');
  let temp;
  try {
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    temp = fs.mkdtempSync(path.join(parent, 'dsh-'));
    const patch = path.join(temp, 'acp.yml');
    const { room, side, onApproval } = opts;
    const mode = side || room.permission === 'readonly' ? 'read-only' : room.permission === 'full' ? 'danger-full-access' : 'workspace-write';
    const extras = mode === 'workspace-write' ? workspaceRoots(room).filter((dir) => dir !== room.cwd) : [];
    const policy = mode === 'workspace-write' && onApproval ? 'ask' : 'never';
    const effort = selectedEffort || HARNESS_MODEL.defaultEffort;
    // Harness 在握手时按 ACP 的启动模型声明能否接收图片，所以先用临时配置选到支持图片的 Flash。
    fs.writeFileSync(patch, [
      '- id: acp',
      '  config:',
      `    provider: ${provider}`,
      `    model: ${HARNESS_MODEL.id}`,
      '- id: sandbox-policy',
      '  config:',
      `    mode: ${mode}`,
      `    workspaceRoot: ${JSON.stringify(room.cwd)}`,
      `    additionalWritableRoots: ${JSON.stringify(extras)}`,
      '- id: approval',
      '  config:',
      `    policy: ${policy}`,
    ].join('\n') + '\n', { mode: 0o600 });
    const handle = runAcp(opts, {
      bin, args: ['--profile', 'acp', '--patch', patch], spawnJsonl, prefix: 'dsh:', name: 'DeepSeek Harness',
      model: JSON.stringify([provider, HARNESS_MODEL.id]), modelLabel: HARNESS_MODEL.id, effort, requireConfig: true,
      env: { DSH_PERMISSION_MODE: mode },
      cleanup: () => fs.rmSync(temp, { recursive: true, force: true }),
    });
    if (!opts.desktopWorkspace || side) return handle;
    const done = handle.done.then((result) => {
      if (result.ok && result.session) {
        try { queueHarnessWorkspace(result.session, opts.desktopWorkspace); }
        catch (err) { console.warn('[clawchat] 同步 Harness 桌面工作区失败', err.message); }
      }
      return result;
    });
    return { ...handle, done };
  } catch (err) {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
    return failure(err.message);
  }
}

function toolDetails(tool, fallback) {
  const data = tool.rawInput || {};
  const command = data.command ?? data.CommandLine;
  const locations = (tool.locations || []).map((location) => location.path).filter(Boolean);
  return {
    title: tool.title || tool.name || fallback,
    path: locations.join('\n') || data.file_path || data.path || data.cwd || data.Path || data.Cwd || data.WorkingDirectory || '',
    command: typeof data === 'string' && tool.kind === 'execute' ? data
      : typeof command === 'string' ? command : Array.isArray(command) ? command.join(' ') : '',
    reason: tool.reason || data.reason || '',
  };
}

export async function configureAcp(open, setConfig, { name, model, effort, modelLabel, requireConfig, effortConfigId = 'reasoning_effort' }) {
  let options = open?.configOptions || [];
  const findSetting = (category, id) => options.find((option) => option.category === category || option.id === id);
  const configError = () => new Error(tr('{name} 未能应用所选模型或思考强度', { name }));
  for (const [category, configId, value] of [['model', 'model', model], ['thought_level', effortConfigId, effort]]) {
    const setting = findSetting(category, configId);
    if (!value || setting?.currentValue === value) continue;
    const choices = setting?.options?.flatMap((option) => option.options || [option]);
    if (!choices?.some((option) => option.value === value)) {
      if (requireConfig) throw configError();
      continue;
    }
    const updated = await setConfig({ configId: setting.id, value });
    options = updated?.configOptions || options;
    if (requireConfig && findSetting(category, configId)?.currentValue !== value) throw configError();
  }
  const current = findSetting('model', 'model')?.currentValue;
  return { model: modelLabel || model || current, effort, reportedModel: modelLabel && current === model ? modelLabel : current,
    reportedEffort: findSetting('thought_level', effortConfigId)?.currentValue };
}

// 必须是对应加载请求的结构化错误，不能匹配提示词、命令输出或普通的数据库锁。
export function acpWriteConflict(method, code, details, nativeId) {
  return !!nativeId && code === -32603 && ['session/resume', 'session/load'].includes(method) &&
    details === `session "${nativeId}" is already owned by an active write handle`;
}

// ACP 客户端只处理已绑定的会话。停掉进程时连同等待中的 JSON-RPC 和插话一起结束。
export function runAcp(opts, {
  bin, args, spawnJsonl, prefix, name, env, cleanup, model, effort, modelLabel,
  requireConfig = false, resumeMethod = 'session/resume', inspect = false, openTimeout,
  configure, observeTurn, authenticate, onInitialize, onNotification, authRequiredMessage, denyTerminal = false,
}) {
  const { room, prompt, systemPrompt, session, side, onApproval, onActivity, onDiagnostic, onStep = () => {} } = opts;
  const mode = prefix === 'agy:' ? 'gemini-acp' : prefix?.replace(/:$/, '');
  onDiagnostic?.({ mode, ...(model && { requestModel: modelLabel || model }), ...(effort && { requestEffort: effort }) });
  const steps = [];
  const requests = new Map();
  const tools = new Map();
  const followups = [];
  let nextId = 0;
  let sid = '';
  let stopped = false;
  let exited = false;
  let accepting = false;
  let active = false;
  let text = '';
  let chunk = '';
  let canSeeImage = false;
  let canClose = false;
  let turnStarted = false;
  let turnObserver;
  let permissionTurn;
  let responseModel;
  const notify = (method, params) => send({ method, params });
  const send = (v) => proc.write(`${JSON.stringify({ jsonrpc: '2.0', ...v })}\n`);
  const closedError = () => new Error(tr('{name} 的 ACP 连接已关闭', { name }));
  const call = (method, params, timeout = 30000) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      requests.delete(id);
      reject(new Error(tr('{name} 的 ACP 请求超时：{method}', { name, method })));
    }, timeout);
    timer.unref();
    requests.set(id, { resolve, reject, timer, method });
    if (send({ id, method, params })) return;
    requests.delete(id);
    clearTimeout(timer);
    reject(closedError());
  });
  const step = (s) => { steps.push(s); onStep(s); };

  function permission(ev) {
    const params = ev.params || {};
    const options = Array.isArray(params.options) ? params.options : [];
    const allow = options.find((option) => option.kind === 'allow_once' && typeof option.optionId === 'string');
    const reject = options.find((option) => option.kind === 'reject_once' && typeof option.optionId === 'string');
    let asked;
    const decide = () => {
      if (!active || params.sessionId !== sid || !allow || stopped || side || !onApproval) return false;
      const tool = params.toolCall || {};
      const details = toolDetails({ ...tools.get(tool.toolCallId), ...tool }, tr('工具权限'));
      if (details.command && !details.path) details.path = room.cwd;
      asked = permissionTurn;
      return onApproval(details);
    };
    Promise.resolve().then(decide).catch(() => false).then((approved) => {
      if (exited || stopped) return;
      const optionId = (approved ? allow : reject)?.optionId;
      const sent = send({ id: ev.id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
      // 只记录实际发出的单次拒绝。迟到的权限答复不能归到下一条插话。
      if (sent && asked && !approved && optionId) asked.denied = true;
    });
  }

  const proc = spawnJsonl(bin, args, { cwd: room.cwd, env, input: '', keepOpen: true, onEvent(ev) {
    onActivity?.();
    if (ev.id !== undefined && !ev.method) {
      const req = requests.get(ev.id);
      if (!req) return;
      requests.delete(ev.id);
      clearTimeout(req.timer);
      if (ev.error) req.reject(Object.assign(new Error(ev.error.message), { code: ev.error.code, method: req.method, details: ev.error.data?.details }));
      else req.resolve(ev.result);
      return;
    }
    if (ev.id !== undefined && ev.method) {
      if (ev.method === 'session/request_permission') permission(ev);
      else if (denyTerminal && ev.method === 'terminal/create') {
        send({ id: ev.id, error: { code: -32099, message: tr('只读模式不能运行命令') } });
      } else send({ id: ev.id, error: { code: -32601, message: 'Method not supported' } });
      return;
    }
    if (!stopped) onNotification?.(ev);
    if (!active || ev.method !== 'session/update' || ev.params?.sessionId !== sid) return;
    const update = ev.params.update || {};
    turnObserver?.update(update);
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') chunk += update.content.text || '';
    if (['tool_call', 'tool_call_update'].includes(update.sessionUpdate) && update.toolCallId) {
      const previous = tools.get(update.toolCallId) || {};
      tools.set(update.toolCallId, { ...previous, ...update });
      if (update.sessionUpdate === 'tool_call') {
        const details = toolDetails(update, tr('工具'));
        step({ kind: update.kind === 'read' ? 'read' : update.kind === 'edit' ? 'edit' : update.kind === 'execute' ? 'run' : 'tool', text: details.command || details.path || details.title });
      }
    }
  } });
  let processResult;
  const exitedPromise = proc.done.then((result) => {
    exited = true;
    processResult = result;
    for (const req of requests.values()) { clearTimeout(req.timer); req.reject(closedError()); }
    requests.clear();
  });

  function input(body, images) {
    const content = [{ type: 'text', text: body }];
    for (const image of images || []) {
      if (!canSeeImage) {
        content[0].text += `\n〔图片文件：${image.path}〕`;
        continue;
      }
      try { content.push({ type: 'image', mimeType: image.type, data: fs.readFileSync(image.path).toString('base64') }); }
      catch { content[0].text += `\n〔图片文件：${image.path}〕`; }
    }
    return content;
  }

  async function promptTurn(body, images) {
    chunk = '';
    active = true;
    turnStarted = true;
    turnObserver = observeTurn?.();
    permissionTurn = prefix === 'workbuddy:' ? { denied: false } : null;
    let result;
    try {
      result = await call('session/prompt', { sessionId: sid, prompt: input(body, images) }, 6 * 60 * 60 * 1000);
      onDiagnostic?.({ source: 'cli-turn', cacheRead: result?.usage?.cachedReadTokens, cacheWrite: result?.usage?.cachedWriteTokens, cacheScope: 'cli-result' });
      if (!stopped && permissionTurn?.denied && result?.stopReason === 'cancelled') {
        throw Object.assign(new Error(tr('工具权限被拒绝，{name} 已结束本轮。', { name })), { cancelledAfterDenial: true });
      }
      if (stopped || result?.stopReason === 'cancelled') throw new Error(tr('已停止'));
      if (result?.stopReason !== 'end_turn') throw new Error(tr('{name} 未完成这一轮（{reason}）', { name, reason: result?.stopReason || 'unknown' }));
      if (chunk.trim()) text = [text, chunk.trim()].filter(Boolean).join('\n\n');
    } finally {
      active = false;
      const reported = turnObserver?.finish(result);
      if (reported) { responseModel = reported; onDiagnostic?.({ source: 'cli-turn', model: reported }); }
      turnObserver = null;
    }
  }

  const done = (async () => {
    let nativeId = '';
    try {
      const clientCapabilities = denyTerminal ? { terminal: true } : {};
      const initialized = await call('initialize', { protocolVersion: 1, clientCapabilities, clientInfo: { name: 'clawchat', version: '1' } });
      if (initialized?.protocolVersion !== 1) throw new Error(tr('{name} 的 ACP 版本不兼容', { name }));
      onInitialize?.(initialized);
      canSeeImage = !!initialized.agentCapabilities?.promptCapabilities?.image;
      canClose = !!initialized.agentCapabilities?.sessionCapabilities?.close;
      if (stopped) throw new Error(tr('已停止'));
      if (authenticate) {
        await authenticate(initialized, call);
        return { ok: true };
      }
      if (session && !session.startsWith(prefix)) throw new Error('session not found: ACP 会话类型已改变');
      nativeId = session && !side ? session.slice(prefix.length) : '';
      const cwd = fs.realpathSync(room.cwd);
      const params = { cwd, mcpServers: [] };
      const open = nativeId
        ? await call(resumeMethod, { ...params, sessionId: nativeId }, openTimeout).catch((err) => {
          if (err.code === -32601 && initialized.agentCapabilities?.loadSession) return call('session/load', { ...params, sessionId: nativeId }, openTimeout);
          throw err;
        })
        : await call('session/new', params, openTimeout);
      sid = open?.sessionId || nativeId;
      if (typeof sid !== 'string' || !sid || (nativeId && sid !== nativeId)) throw new Error('session not found: ACP 返回了不同的会话');
      if (stopped) throw new Error(tr('已停止'));
      if (inspect) return { ok: true, open };
      onDiagnostic?.({ session: nativeId ? 'resumed' : side ? 'temporary' : 'new' });
      const selection = configure
        ? await configure(open, (method, params) => call(method, { sessionId: sid, ...params }))
        : await configureAcp(open, (params) => call('session/set_config_option', { sessionId: sid, ...params }),
          { name, model, effort, modelLabel, requireConfig });
      onDiagnostic?.({ source: 'cli-config', model: selection.reportedModel, effort: selection.reportedEffort,
        ...(selection.requested && { requestModel: selection.requested.model, requestEffort: selection.requested.effort }) });
      if (selection.vision === false) canSeeImage = false;
      if (stopped) throw new Error(tr('已停止'));
      accepting = !side;
      await promptTurn([!nativeId && systemPrompt, prompt].filter(Boolean).join('\n\n'), opts.images);
      while (followups.length && !stopped) {
        const next = followups.shift();
        try { await promptTurn(next.body, next.images); next.resolve(true); }
        catch (err) { next.resolve(false); throw err; }
      }
      return { ok: true, text, steps, session: side ? null : `${prefix}${sid}`, model: responseModel || selection.model, effort: selection.effort };
    } catch (err) {
      // ACP 只有在加载这个会话时明确返回写锁，且从未发出本轮指令，才可安全换会话。
      // 不根据 stderr、模型输出、超时或一般的 Internal error 猜测执行状态。
      if (!stopped && !turnStarted && !sid && !steps.length && acpWriteConflict(err.method, err.code, err.details, nativeId)) {
        onDiagnostic?.({ session: 'rejected' });
        return { ok: false, error: tr('{name} 的原会话正在另一处打开', { name }), steps, session, sessionBusy: true, promptSent: false };
      }
      let message = stopped ? tr('已停止') : processResult?.stderr?.trim().split('\n').at(-1) || err.message;
      if (!stopped && err.cancelledAfterDenial) message = err.message;
      if (!stopped && err.code === -32000 && authRequiredMessage) message = authRequiredMessage;
      if (!stopped && prefix === 'dsh:' && /\b(?:ACCOUNT_SIGN_IN_REQUIRED|ACCOUNT_TOKEN_INVALID)\b|no API key for provider route "deepseek-official"|Sign in to DeepSeek to use the account provider/i.test(`${err.message}\n${err.details || ''}\n${message}`)) {
        message = tr('请打开 DeepSeek Harness 登录账号，或在 Harness 的「模型」页配置 API Key，再重试。');
      }
      if (!stopped && text) return { ok: true, text, steps, session, warning: message };
      const sessionMismatch = !!session && /not found|not resumable|does not exist|unknown session/i.test(err.message);
      return { ok: false, error: message, steps, session, sessionMismatch,
        ...(!stopped && err.cancelledAfterDenial && { cancelledAfterDenial: true }), ...(inspect && { errorCode: err.code }), acpUnavailable: !turnStarted && exited && !sid && /unknown (command|subcommand)|unrecognized.*acp/i.test(message) };
    } finally {
      accepting = false;
      for (const entry of followups) entry.resolve(false);
      if (sid && canClose && !exited && !stopped) await call('session/close', { sessionId: sid }, 1000).catch(() => {});
      proc.end();
      const timer = setTimeout(proc.kill, 2000);
      timer.unref();
      await exitedPromise;
      clearTimeout(timer);
      try { cleanup?.(); } catch (err) { console.error('[clawchat] 清理 ACP 临时文件失败', err.message); }
    }
  })();

  return {
    done,
    kill() {
      stopped = true;
      if (sid) notify('session/cancel', { sessionId: sid });
      return proc.kill();
    },
    steer(body, images) {
      if (!accepting || stopped || exited) return false;
      return new Promise((resolve) => followups.push({ body, images, resolve }));
    },
  };
}
