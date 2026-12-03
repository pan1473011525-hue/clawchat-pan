import { tr } from './i18n.js';

// 合并旧客户端的完整表单和群头的单字段修改。只检查本次变动，以便原样保留旧群的手动模型。
export function roomModelPatch(body, room, { agents, defaults, forMember, effortLabel }) {
  const result = {};
  const ids = Object.keys(agents);
  const manual = new Set(Array.isArray(body.custom) ? body.custom : []);
  const invalid = message => { throw Object.assign(new Error(message), { status: 400 }); };
  const modelId = value => String(value || '').trim().slice(0, 80);
  function checkOptions(id, model, values, edits) {
    const options = forMember(id);
    const name = agents[id].name;
    if (!options.acceptsEffort(model, values.effort)) {
      if (edits.effort !== undefined) invalid(tr('{name} 现在的模型不支持「{effort}」', { name, effort: effortLabel(values.effort) }));
      values.effort = '';
    }
    if (values.fast && !options.fast(model)) {
      if (edits.fast) invalid(tr('{name} 现在的模型没有快速模式', { name }));
      values.fast = false;
    }
  }

  const group = room || {};
  if (body.models !== undefined) result.models = { ...defaults.models, ...group.models };
  if (body.efforts !== undefined || result.models) result.efforts = { ...defaults.efforts, ...group.efforts };
  if (body.fast !== undefined || result.models) result.fast = { ...defaults.fast, ...group.fast };
  const owners = { claude: 'Claude', gpt: tr('当前的 Codex'), deepseek: 'DeepSeek', dsh: 'DeepSeek Harness', glm: 'GLM', gemini: 'Gemini', grok: 'Grok', cursor: 'Cursor', api: 'API', workbuddy: 'WorkBuddy', doubao: '豆包' };
  for (const id of ids) {
    const oldModel = group.models?.[id] || '';
    const model = body.models?.[id] == null ? oldModel : modelId(body.models[id]);
    const modelChanged = model !== oldModel;
    if (modelChanged && !forMember(id).acceptsModel(model, manual.has(id))) {
      invalid(tr('{owner}用不了 {model} 这个模型，请从列表里选一个', { owner: owners[agents[id].base || id], model }));
    }
    if (result.models) result.models[id] = model;
    const edits = { effort: body.efforts?.[id], fast: agents[id].engine === 'codex' ? body.fast?.[id] : undefined };
    const effort = edits.effort === undefined ? group.efforts?.[id] || '' : String(edits.effort || '').trim();
    const fast = !!(edits.fast ?? group.fast?.[id]);
    const values = {};
    if (modelChanged || effort !== (group.efforts?.[id] || '')) values.effort = effort;
    if (modelChanged || fast !== !!group.fast?.[id]) values.fast = fast;
    checkOptions(id, model, values, edits);
    if (result.efforts) result.efforts[id] = values.effort ?? effort;
    if (result.fast && (id in result.fast || edits.fast !== undefined)) result.fast[id] = values.fast ?? fast;
  }

  const next = { ...group.dmSettings };
  let dmChanged = body.dmSettings !== undefined;
  const changes = body.dmSettings || {};
  for (const id of ids) {
    const edit = changes[id];
    if (edit !== undefined && !edit) {
      delete next[id];
      continue;
    }
    const prior = next[id];
    if (edit === undefined && !prior) continue;
    const override = { ...prior };
    if (edit?.model !== undefined) {
      const model = modelId(edit.model);
      if (model !== prior?.model && !forMember(id).acceptsModel(model, manual.has(id))) {
        invalid(tr('{name} 用不了 {model} 这个模型，请从列表里选一个', { name: agents[id].name, model }));
      }
      override.model = model;
    }
    const model = override.model ?? result.models?.[id] ?? group.models?.[id];
    const modelChanged = (model || '') !== (prior?.model ?? group.models?.[id] ?? '');
    if (edit?.effort !== undefined) override.effort = String(edit.effort || '').trim();
    if (edit?.fast !== undefined) override.fast = !!edit.fast;
    if (modelChanged || edit !== undefined) {
      const changed = {};
      if (override.effort !== undefined && (modelChanged || override.effort !== prior?.effort)) changed.effort = override.effort;
      if (override.fast !== undefined && (modelChanged || override.fast !== prior?.fast)) changed.fast = override.fast;
      checkOptions(id, model, changed, edit || {});
      next[id] = { ...override, ...changed };
      dmChanged = true;
    }
  }
  if (dmChanged) result.dmSettings = next;
  return result;
}
