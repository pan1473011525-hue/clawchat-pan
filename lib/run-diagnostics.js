import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// 只保存界面需要的白名单字段。原始请求、错误、消息、路径、命令和会话编号都不落入诊断。
const modes = new Set(['codex', 'claude', 'deepseek', 'glm', 'api', 'gemini-api', 'gemini-stream', 'gemini-acp', 'dsh', 'workbuddy', 'doubao', 'grok-acp', 'grok-stream', 'cursor']);
const sessions = new Set(['new', 'resumed', 'forked', 'temporary', 'imported', 'rejected']);
const sources = new Set(['cli-init', 'cli-config', 'provider', 'cli-turn']);
const scopes = new Set(['last-call', 'cli-result', 'last-step']);
const MAX_RECORDS = 160;
function name(value) {
  return typeof value === 'string' && /^[\p{L}\d][\p{L}\d_ .:+/()\[\]-]{0,95}$/u.test(value)
    && !/(?:^|\b)(?:sk-|AIza|Bearer |token[:=]|https?:)/i.test(value) ? value : null;
}
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function applyDiagnostic(row, event) {
  if (modes.has(event.mode)) row.mode = event.mode;
  if ('requestModel' in event) row.requestModel = name(event.requestModel);
  if ('requestEffort' in event) row.requestEffort = name(event.requestEffort);
  if (sessions.has(event.session)) row.session = event.session;
  if (!sources.has(event.source)) return;
  if (event.source === 'cli-config') {
    if (name(event.model)) row.configuredModel = name(event.model);
    if (name(event.effort)) row.configuredEffort = name(event.effort);
    return;
  }
  if (name(event.model)) { row.model = name(event.model); row.modelSource = event.source; }
  if (name(event.effort)) { row.effort = name(event.effort); row.effortSource = event.source; }
  // 每条用量只描述同一次原生回报，不能拿之前一次的写入数拼在新读数上。
  if (scopes.has(event.cacheScope) && (count(event.cacheRead) !== null || count(event.cacheWrite) !== null)) {
    row.cacheRead = count(event.cacheRead);
    row.cacheWrite = count(event.cacheWrite);
    row.cacheScope = event.cacheScope;
  }
}

export function anthropicEvidence(event, report) {
  if (!report || event.parent_tool_use_id) return;
  if (event.type === 'system' && event.subtype === 'init') report({ source: 'cli-init', model: event.model, effort: event.reasoning_effort });
  if (event.type !== 'assistant' && event.type !== 'result') return;
  const value = event.type === 'assistant' ? event.message : event;
  const usage = value?.usage;
  report({ source: event.type === 'assistant' ? 'provider' : 'cli-turn', model: value?.model, effort: value?.reasoning_effort,
    cacheRead: usage?.cache_read_input_tokens, cacheWrite: usage?.cache_creation_input_tokens, cacheScope: event.type === 'assistant' ? 'last-call' : 'cli-result' });
}

export class RunDiagnostics {
  constructor(store) { this.store = store; }
  file(roomId) { return path.join(this.store.roomDir(roomId), 'run-diagnostics.json'); }
  read(roomId) {
    try { return JSON.parse(fs.readFileSync(this.file(roomId), 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  save(roomId, rows) {
    const file = this.file(roomId);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  }
  list(roomId, dm) { return this.read(roomId).filter(r => r.dm === dm).reverse(); }
  recover(roomId) {
    const rows = this.read(roomId);
    if (!rows.some(r => r.status === 'running')) return;
    for (const row of rows) if (row.status === 'running') row.status = 'interrupted';
    this.save(roomId, rows);
  }
  clear(roomId) { fs.rmSync(this.file(roomId), { force: true }); }
  // 辅助记录写失败不能重做一个已经执行过工具的回合。
  bestEffort(fn) {
    try { fn(); } catch (err) { console.warn('[clawchat] 保存运行诊断失败', err.code || err.name); }
  }
  run(engine, run, opts, start, isClosing) {
    const id = randomUUID();
    const { roomId, agent } = run;
    const dm = run.delegatedDm || (run.peer ? (run.threads?.[run.peer] || agent) : run.dmMode || run.withDm ? agent : null);
    const row = { id, agent, dm, side: !!opts.side, started: run.startedAt, ended: null, status: 'running',
      ...(opts.guidanceCounts && { guidance: opts.guidanceCounts }),
      mode: modes.has(engine) ? engine : null, requestModel: name(run.model), requestEffort: name(run.effort), requestedResume: !!opts.session,
      configuredModel: null, configuredEffort: null, model: null, modelSource: null, effort: null, effortSource: null, session: null, cacheRead: null, cacheWrite: null, cacheScope: null };
    this.bestEffort(() => {
      const rows = this.read(roomId);
      rows.push(row);
      while (rows.length > MAX_RECORDS) {
        const index = rows.findIndex(r => r.status !== 'running');
        if (index < 0) break;
        rows.splice(index, 1);
      }
      this.save(roomId, rows);
    });
    let finished = false;
    const persist = () => this.bestEffort(() => {
      if (run.forgotten) return;
      const rows = this.read(roomId);
      const index = rows.findIndex(r => r.id === id);
      if (index < 0) return;
      rows[index] = row;
      this.save(roomId, rows);
    });
    const onDiagnostic = event => {
      if (finished || run.forgotten) return;
      const before = JSON.stringify(row);
      applyDiagnostic(row, event);
      if (JSON.stringify(row) !== before) persist();
    };
    const finish = result => {
      if (finished) return;
      finished = true;
      row.status = isClosing() ? 'interrupted' : run.stopped ? 'stopped' : result?.ok ? 'ok' : 'failed';
      if (!row.session && row.requestedResume && !result?.ok && (result?.sessionMismatch ||
        /(?:session|thread).*not found|no conversation found|unknown (?:session|thread)/i.test(result?.error || ''))) row.session = 'rejected';
      row.ended = Date.now();
      persist();
    };
    try {
      const handle = start(agent, { ...opts, onDiagnostic });
      return { ...handle, done: handle.done.then(result => { finish(result); return result; }, err => { finish(); throw err; }) };
    } catch (err) { finish(); throw err; }
  }
}
