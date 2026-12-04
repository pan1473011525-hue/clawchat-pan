'use strict';

// 群头、设置表单和实际执行共同使用成员自己的引擎目录。目录未就绪时保留旧配置。
const MemberSettings = (() => {
  const maps = { model: 'models', effort: 'efforts', fast: 'fast' };
  const cliCatalogs = new Set(['workbuddy', 'doubao', 'kimi']);

  function catalog(engine, info = {}, harness) {
    const models = info.models || [];
    const choice = id => engine === 'gemini' && id === 'auto' ? '' : id || '';
    const selected = id => engine === 'dsh' && harness ? harness : models.find(m => m.id === (choice(id) || info.defaultModel));
    const efforts = id => engine === 'claude' ? info.efforts || [] : selected(id)?.efforts || [];
    const fast = id => engine === 'codex' ? selected(id)?.fast || '' : '';
    function acceptsModel(id, manual = false) {
      if (!id) return true;
      if (engine === 'dsh') return id === (harness?.id || info.defaultModel);
      const listed = models.some(m => m.id === id);
      return cliCatalogs.has(engine) ? listed : listed || manual || !models.length;
    }
    function acceptsEffort(id, effort) {
      if (!effort) return true;
      const allowed = efforts(id);
      if (allowed.length) return allowed.includes(effort);
      return !cliCatalogs.has(engine) || !selected(id)?.effortsKnown;
    }
    function defaultEffort(id) {
      const model = selected(id);
      if (engine === 'codex') {
        const preferred = info.defaultEffort || 'high';
        const allowed = efforts(id);
        if (!allowed.length || allowed.includes(preferred)) return preferred;
        return allowed.includes(model.defaultEffort) ? model.defaultEffort : allowed[0];
      }
      return (!choice(id) || choice(id) === info.defaultModel ? info.defaultEffort : '') || model?.defaultEffort || '';
    }
    return { engine, choice, selected, efforts, fast, defaultEffort, acceptsModel, acceptsEffort };
  }

  function privateRoom(room, member, capabilities) {
    const own = room.dmSettings?.[member];
    if (!own) return room;
    const view = { ...room };
    for (const [field, map] of Object.entries(maps)) {
      if (own[field] !== undefined) view[map] = { ...room[map], [member]: own[field] };
    }
    // 覆盖模型时，群里的档位只有在私聊模型也支持时才继承。下次群里换回兼容值时仍能跟随。
    if (own.model !== undefined && capabilities) {
      if (own.effort === undefined && !capabilities.acceptsEffort(own.model, room.efforts?.[member])) {
        view.efforts = { ...room.efforts, [member]: '' };
      }
      if (own.fast === undefined && room.fast?.[member] && !capabilities.fast(own.model)) {
        view.fast = { ...room.fast, [member]: false };
      }
    }
    return view;
  }

  // 只给这一轮补上有效默认档，存档里继续留空跟随默认设置。
  function runRoom(room, member, dm, options) {
    const view = dm ? privateRoom(room, member, options) : room;
    if (options?.engine !== 'codex' || view.efforts?.[member]) return view;
    const effort = options.defaultEffort(view.models?.[member]);
    return { ...view, efforts: { ...view.efforts, [member]: effort } };
  }

  function patch(conv, member, field, value) {
    return conv.dm ? { dmSettings: { [member]: { [field]: value } } } : { [maps[field]]: { [member]: value } };
  }

  // 比较打开表单时显示的值，只发实际编辑的字段。旧客户端仍可发送整个表单。
  function changedFields(before, after) {
    const patch = {};
    for (const [key, value] of Object.entries(after)) {
      if (Object.values(maps).includes(key)) {
        const empty = key === 'fast' ? false : '';
        const entries = Object.entries(value).filter(([id, setting]) => (before[key]?.[id] ?? empty) !== setting);
        if (entries.length) patch[key] = Object.fromEntries(entries);
      } else if (JSON.stringify(before[key]) !== JSON.stringify(value)) patch[key] = value;
    }
    return patch;
  }
  return { catalog, privateRoom, runRoom, patch, changedFields };
})();

if (typeof module !== 'undefined') module.exports = MemberSettings;
