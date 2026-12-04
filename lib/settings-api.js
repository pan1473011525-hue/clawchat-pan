import { AGENTS, INSTALLERS, LOGINS, installEngine, loginEngine, updateEngine, probeModel, providerModelsFor } from './agents.js';
import { PROVIDERS, providerKey, validApiBase } from './providers.js';
import { readConfig, saveConfig } from './store.js';
import { tr } from './i18n.js';

const updates = new Set(['claude', 'codex', 'grok', 'cursor', 'gemini', 'workbuddy', 'doubao', 'kimi']);
const bad = error => { throw Object.assign(new Error(error), { status: 400 }); };
const validKey = key => /^[\x21-\x7e]{8,200}$/.test(key);

export function settingsActions({ snapshot, refresh, emit }) {
  const updating = new Map();
  const saving = new Map();
  const unknown = () => bad(tr('不认识这个程序'));
  async function login(engine) {
    const result = await loginEngine(engine, { onDone(ok, receipt) {
      if (receipt) emit({ type: 'engine-login-done', engine, ok, attemptId: receipt.attemptId, error: receipt.error });
      if (!receipt?.canceled) refresh(true);
    } });
    return result;
  }
  async function engineAction(action, engine) {
    switch (action) {
      case 'refresh':
        await refresh(false, 30_000);
        return { engines: snapshot() };
      case 'install': {
        if (!Object.hasOwn(INSTALLERS, engine)) unknown();
        emit({ type: 'installing', engine, on: true });
        let result;
        try { result = await installEngine(engine); }
        finally { emit({ type: 'installing', engine, on: false }); }
        await refresh(true);
        const signin = result.ok && Object.hasOwn(LOGINS, engine) && snapshot()[engine]?.loggedIn === false ? await login(engine) : null;
        if (['workbuddy', 'doubao', 'kimi'].includes(engine) && signin?.ok && signin.done) await refresh(true);
        return { ...result, login: signin, engines: snapshot() };
      }
      case 'login': {
        if (!Object.hasOwn(LOGINS, engine)) unknown();
        const result = await login(engine);
        if (result.done) await refresh(true);
        return { ...result, engines: snapshot() };
      }
      case 'update': {
        if (!updates.has(engine)) unknown();
        if (!updating.has(engine)) updating.set(engine, (async () => {
          const result = await updateEngine(engine);
          await refresh(true);
          return result;
        })().finally(() => updating.delete(engine)));
        return { ...await updating.get(engine), engines: snapshot() };
      }
    }
  }

  async function saveKey(id, body) {
    const p = PROVIDERS[id];
    const key = p?.bridge && body.key === undefined ? providerKey(p) : String(body.key || '').trim();
    const name = p?.name || 'Gemini';
    let base;
    if (p?.bridge) {
      base = body.base === undefined ? readConfig()[p.baseField] || '' : body.base && validApiBase(body.base);
      if (!base && (key || body.base)) bad(tr('地址不对：要填平台给的 https://…/v1 这种地址'));
      base ||= '';
    }
    if (key && !validKey(key)) bad(tr('这不像 {name} 的 API Key（一般是一串字母数字）', { name }));
    let warning = '';
    if (key && p) {
      const check = await providerModelsFor(id, key, base);
      if (check.badKey) bad(tr('{name} 说这个 API Key 不对，请检查一下有没有复制完整', { name }));
      if (check.error) warning = tr('已保存，但现在{error}，等网络好了会自动用上', { error: check.error });
    }
    saveConfig({ [p?.keyField || 'geminiKey']: key, ...(p?.bridge ? { [p.baseField]: base } : {}) });
    await refresh(true);
    return { ok: true, warning, engines: snapshot() };
  }

  // 同一供应商按提交顺序校验并保存，切换平台时地址与凭据始终成对生效。
  function providerAction(id, body) {
    const previous = saving.get(id) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => saveKey(id, body)).finally(() => {
      if (saving.get(id) === next) saving.delete(id);
    });
    saving.set(id, next);
    return next;
  }
  async function checkModel({ agent, id }) {
    const model = String(id || '').trim();
    if (!Object.hasOwn(AGENTS, agent) || !/^[\w.:@/-]{1,80}$/.test(model)) bad(tr('模型名不对'));
    return probeModel(agent, model);
  }
  return { engineAction, providerAction, checkModel };
}
