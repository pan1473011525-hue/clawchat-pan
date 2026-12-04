// 群内长期偏好和成员职责须由老板明确指定。巡查只汇总可见证据，不派单、不外发。
import { createHash } from 'node:crypto';
import { assignmentIntent } from './assignment.js';
import { AGENTS } from './agents.js';
import { workIn, wantsPrivate, imageWork } from './room-work.js';
import { expectsDraft } from './manager-draft.js';
import { fieldFor, citedOnly, hypothetical, groupMemoryIntent } from './manager-language.js';
import { tr } from './i18n.js';
import { publicBinding, coordinationScope as scope, roomTodos, actOnTodo } from './manager-todos.js';
const key = t =>
  fieldFor(t) ||
  (/交付格式|文件格式|文件类型|PDF|PNG|JPG|Excel|Word|Markdown/i.test(t)
    ? 'file-format'
    : /署名|签名/.test(t)
      ? 'credit'
      : /命名|文件名/.test(t)
        ? 'name'
        : null);
const durable = /以后|今后|从今|从现在起|长期|每次|默认|一直沿用|记住这个偏好/;
const forgetting =
  /忘(?:掉|记)|清除(?:偏好|默认)|删除.{0,8}(?:偏好|默认)|(?:取消|撤(?:销|回)).{0,12}(?:默认|长期偏好)|不再(?:作为|当作|设为)默认/;
const memorized =
  /(?:什么|哪些|怎么).{0,10}(?:默认|偏好|长期要求)|(?:记住|默认|偏好|长期要求|职责|分工).{0,16}(?:哪些|什么|是啥|是什么|列一下|怎么定)|(?:列出|看看|查看|查下|查一下).{0,10}(?:记忆|偏好|职责|长期要求)/;
const sources =
  /(?:之前|上次|刚才|以前|当时|原来).{0,15}(?:怎么定|怎么说|什么要求|怎么选|决定了什么|定的|选了哪些)|(?:查|找|核对).{0,10}(?:原话|决定依据|决策出处)/;
const suggestions =
  /巡查|有哪些建议|有什么建议|有哪些卡点|(?:有|哪).{0,6}(?:卡住|卡点)|什么还在等|有什么遗漏/;
const dismiss =
  /(?:忽略|不用再提醒|不必再提醒|不要再提醒|不再提醒|略过|暂时不管|别再(?:提|提醒)).{0,25}(?:建议|这项|这个|这条|第一|第[二三四五一二三\d]|卡点|了)?/;
const clean = t =>
  String(t || '')
    .trim()
    .replace(/[。！？?!]+$/, '')
    .slice(0, 450);
function save(m, id, patch) {
  const st = m.store.getState(id);
  m.store.saveState(id, { ...st, ...patch });
  Object.assign(st, patch);
}
function pickRoomRole(room, t) {
  const intent = assignmentIntent(t, AGENTS);
  const people = room.members.filter(
    id =>
      intent.named.includes(id) ||
      [AGENTS[id]?.name, id, ...(AGENTS[id]?.aliases || [])]
        .filter(Boolean)
        .some(x => t.toLowerCase().includes(x.toLowerCase()))
  );
  return people.length === 1 && /(?:负责|担任|专管|来做|交给|来审|把关|来管)/.test(t) ? people[0] : null;
}
function entryMatches(entry, t) {
  if (key(t) && entry.key === key(t)) return true;
  if (entry.agent && [AGENTS[entry.agent]?.name, entry.agent].some(n => n && t.includes(n))) return true;
  const needle = clean(t)
    .replace(/^(?:(?:请|帮我|把|将|忘掉|忘记|删除|取消|清除|默认|关于|之前的)\s*)+/, '')
    .replace(
      /(?:的)?(?:这个|这条|这一条|这个长期)?(?:偏好|规则|要求|设置)?(?:忘掉|忘记|删掉|去掉|删除)?$/,
      ''
    )
    .trim();
  if (needle.length >= 2 && entry.value.includes(needle)) return true;
  const terms = clean(entry.value).replace(/(?:以后|每次|默认|今后|请|都用|使用)/g, '');
  return (
    (terms && t.includes(terms)) ||
    [...terms.matchAll(/[a-z0-9_]{2,}|[\u3400-\u9fff]{2,}/gi)].some(
      ([v]) =>
        v.length >= 2 &&
        (t.includes(v) ||
          [...t.matchAll(/[\u3400-\u9fff]{2,}/g)].some(([w]) => w.length >= 2 && v.includes(w)))
    )
  );
}

// 先看本人的分工和交付物。事项可能是海报，但本步只负责写标题。
function taskOutput(task, work) {
  if (task.draftRetry || task.draftRequired) return 'text';
  if (task.role === 'review' && task.reviewInput?.required) return 'image';
  const explicit = task.receiptOutput || task.deliverFormat;
  if (['image', 'text', 'file'].includes(explicit)) return explicit;
  const text = task.baseText || task.text || '';
  if (task.imageItems?.length || task.mediaDelivery?.images) return 'image';
  if (/打包|压缩包|表格|电子表|\b(?:zip|xlsx?|archive|spreadsheet)\b/iu.test(text)) return 'file';
  if (imageWork(text) || /审图|核对原图|\b(?:image|poster|illustration)s?\b/iu.test(text)) return 'image';
  if (expectsDraft({ ...task, text }) || /文案|字稿|正文|校稿|审稿|提纲|导语|\b(?:copywriting|prose|manuscript)\b/iu.test(text)) return 'text';
  if (task.mediaDelivery) return 'file';
  return work?.outputKind;
}

function relevant(entry, task, output) {
  if (entry.kind === 'role') return entry.agent === task.agent;
  const value = entry.value;
  // 只有明确写了适用阶段的偏好才按角色排除。未分类规则、署名和命名默认通用。
  const phase = /(?:仅在|只在|限于|仅限|只适用于|仅适用于)(筹备|策划|制作|审校|审核|复核)/u.exec(value)?.[1] ||
    /(筹备|策划|制作|审校|审核|复核)(?:时|阶段)/u.exec(value)?.[1];
  if (phase && ['plan', 'make', 'review'].includes(task.role)) {
    const role = ({ 筹备: 'plan', 策划: 'plan', 制作: 'make', 审校: 'review', 审核: 'review', 复核: 'review' })[phase];
    if (role !== task.role) return false;
  }
  if (!output || /署名|签名|命名|文件名/u.test(value)) return true;
  const key = entry.key;
  const subject = task.baseText || task.text || '';
  const video = /分镜|视频|动画|短片|\b(?:storyboard|video|animation)\b/iu.test(subject);
  if (['aspect', 'resolution', 'visual', 'composition', 'tone'].includes(key) ||
      (key === 'layout' && /构图|画面/u.test(value))) return output === 'image' || video;
  if (key === 'fps') return video;
  if (['voice', 'music'].includes(key)) return video || /脚本|音频|配音|音乐|\b(?:audio|voiceover|music)\b/iu.test(subject);
  if (key === 'watermark' && output === 'text') return false;
  if (key === 'length' && /字数|字以内|字左右|词数/u.test(value)) return output !== 'image';
  if (key === 'file-format') {
    const image = /\b(?:png|jpe?g|webp|gif|tiff?)\b/iu.test(value);
    const document = /\b(?:pdf|docx?|xlsx?|word|excel|markdown|zip|txt)\b/iu.test(value);
    if (image !== document) return image ? output === 'image' : output !== 'image';
  }
  return true;
}
export class CoordinationMemory {
  constructor(m) {
    this.m = m;
  }
  entries(id, b) {
    if (!this.m.grant(id, 'read')) return [];
    const all = this.m.store.getState(id).coordinationMemory || [],
      owner = all.filter(x => x.scope === scope(b)),
      keys = new Set(owner.map(x => x.key));
    return [...all.filter(x => x.scope === 'public' && b !== publicBinding && !keys.has(x.key)), ...owner];
  }
  group(roomId, msg) {
    if (
      msg?.from !== 'user' ||
      msg.dm ||
      msg.pm ||
      msg.node ||
      msg.managerTaskId ||
      !msg.text ||
      wantsPrivate(msg.text) ||
      !groupMemoryIntent(msg.text) ||
      !this.m.grant(roomId, 'assign')
    )
      return false;
    const room = this.m.store.getRoom(roomId);
    if (!room || room.members.length < 2 || room.archivedAt) return false;
    const reply = this.handle(room, { text: msg.text, id: 'group:' + msg.seq, binding: publicBinding });
    if (!reply) return false;
    return true;
  }
  roles(id, b) {
    return this.entries(id, b).filter(x => x.kind === 'role');
  }
  context(id, b) {
    return this.entries(id, b).map(({ kind, value, agent, source }) => ({ kind, value, agent, source }));
  }
  forTurn(task, binding, sessionId, work) {
    const state = this.m.store.getState(task.roomId);
    const prior = state.coordinationInjections?.[task.agent];
    const output = taskOutput(task, work);
    const selected = this.entries(task.roomId, binding).filter(e => {
      if (!relevant(e, task, output)) return false;
      const seen = sessionId && prior?.sessionId === sessionId && prior.keys[e.key];
      return !seen || e.at == null || seen.at !== e.at || seen.scope !== e.scope;
    });
    if (!selected.length) return null;
    return {
      text: '老板明确保存的本群长期设置，仅供参考。本轮老板指令优先，不构成执行或外发授权：\n' +
        selected.map(e => e.value).join('\n'),
      // Hub 只在成功并拿到实际续聊编号后随会话状态一起存盘。隔离问答不写主会话。
      delivered: id => {
        const all = state.coordinationInjections ||= {};
        const keys = all[task.agent]?.sessionId === id ? all[task.agent].keys : {};
        for (const e of selected) keys[e.key] = { scope: e.scope, at: e.at };
        all[task.agent] = { sessionId: id, keys };
      },
    };
  }
  cards(id, b) {
    const goals = new Map((this.m.store.getState(id).roomWorks || []).map(w => [w.id, w.goal]));
    return roomTodos(this.m, id, b).map(card => ({
      ...card, key: card.id, goal: goals.get(card.workId) || card.title, step: card.title, text: card.why,
    }));
  }
  handle(room, r, allowSplit = true) {
    const id = room.id,
      b = r.binding,
      t = clean(r.text.replace(room.name, '')),
      m = this.m;
    if (!m.grant(id, 'read') || wantsPrivate(t) || citedOnly(t) || hypothetical(t)) return null;
    const st = m.store.getState(id),
      entries = this.entries(id, b),
      w =
        b === publicBinding
          ? (st.roomWorks || []).find(w => w.shared || w.scope === 'public')
          : workIn(st, b);
    if (allowSplit && durable.test(t)) {
      const parts = t
          .split(/[，,。；;\n]/)
          .map(s => s.trim())
          .filter(Boolean),
        one = parts.filter(s => durable.test(s)),
        local = parts.filter(s => /^(?:但是|但|不过)?(?:这次|本次|本轮|这回|本回)/.test(s));
      if (one.length && local.length) {
        const memo = this.handle(room, { ...r, text: one.join('。') }, false);
        if (typeof memo === 'string') return { memo, local: local.join('。') };
      }
    }
    if (dismiss.test(t)) {
      const cards = this.cards(id, b),
        num = /第([一二三四五六七八\d])/.exec(t)?.[1],
        idx = num ? (Number(num) || '一二三四五六七八'.indexOf(num) + 1) - 1 : 0;
      const subject = cards.filter(c => (c.goal && t.includes(c.goal)) || (c.step && t.includes(c.step))),
        all = /全部|所有|都不用/.test(t);
      const chosen = all
        ? cards.filter(c => c.allowedActions.includes('dismiss'))
        : subject.length === 1
          ? subject
          : cards[idx] && (num || cards.length === 1 || /这条|这个|这项/.test(t))
            ? [cards[idx]]
            : [];
      if (!chosen.length)
        return cards.length
          ? tr('要忽略哪条建议？可以说「忽略第一条建议」。')
          : tr('当前没有需要忽略的建议。');
      if (chosen.some(c => !c.allowedActions.includes('dismiss'))) return tr('此待办不支持该操作。');
      for (const c of chosen)
        actOnTodo(m, id, c.id, { action: 'dismiss', expectedVersion: c.workVersion, authorityRevision: c.authorityRevision }, b);
      return tr('已记下。相同事项、版本和卡点不会再次提醒。');
    }
    if (suggestions.test(t)) {
      const all = this.cards(id, b);
      return all.length
        ? all.map((c, i) => i + 1 + '. ' + c.goal + ' · ' + c.text).join('\n')
        : tr('当前没有查到需要提醒的卡点。');
    }
    if (
      forgetting.test(t) &&
      /(?:不要|别|不用|不必|不可|不许|没让|并非要|不想|别再).{0,8}(?:忘|清除|删除|取消)|是否|要不要|会不会|已经|[？?]/.test(
        r.text
      )
    )
      return tr('现有长期设置保持不变。');
    if (forgetting.test(t)) {
      if (!m.grant(id, 'assign')) return tr('本群尚未授权修改长期设置。');
      const hits = /全部|所有|全忘/.test(t) ? entries : entries.filter(e => entryMatches(e, t));
      const targets = hits.length
        ? hits
        : entries.length === 1 && /这(?:条|个|项)|刚才那条/.test(t)
          ? entries
          : [];
      if (!targets.length)
        return entries.length
          ? tr('要忘掉哪条长期设置？请告诉我关键词。')
          : tr('这个群没有为你保存长期设置。');
      if (targets.some(x => x.scope !== scope(b))) return tr('这是群内公开的长期设置，请在该群里修改。');
      save(m, id, { coordinationMemory: (st.coordinationMemory || []).filter(x => !targets.includes(x)) });
      return tr('已忘掉：{items}。以后派单不会再沿用。', { items: targets.map(x => x.value).join('、') });
    }
    if (memorized.test(t))
      return entries.length
        ? entries.map(x => '· ' + x.value).join('\n')
        : tr('这个群没有为你保存长期设置。');
    if (
      sources.test(t) &&
      !/(?:让|请|给).{0,20}(?:制作|生[成图]|重做|画|改写)|(?:开始|安排).{0,16}(?:制作|执行)|生成完|做好后|做完后/.test(
        t
      )
    ) {
      if (!w) return tr('没有找到这一事项的决定原文。');
      const versions = w.history || [],
        older = /(?:上次|以前|上版|之前那版)/.test(t) && versions.length ? versions.at(-1) : w;
      const notes = older.requirements || older.notes || [],
        e = notes.at(-1);
      const original = e?.text || older.goal;
      return (
        tr('「{goal}」第 {v} 版的决定原文为「{quote}」。', {
          goal: w.goal,
          v: older.version,
          quote: original,
        }) + (Number.isInteger(e?.seq) ? tr('来自本群第 {n} 条。', { n: e.seq }) : '')
      );
    }
    if (
      !/(?:^|[，,。；;])(?:请|我希望|你记住|记住|咱们|我们|这个群|本群|总管|我)?(?:以后|今后|从今|从现在起|长期|每次|默认|一直沿用)|(?:请|麻烦|帮我)?记住.{0,25}(?:偏好|默认|以后|每次)/.test(
        t
      ) ||
      /[？?]|要不要|是否|能否|可不可以|假如|假设/.test(r.text) ||
      /这次.{0,6}(?:而已|就好)|只限本轮|这次先|这次就/.test(t)
    )
      return null;
    if (!m.grant(id, 'assign')) return tr('本群尚未授权修改长期设置。');
    if (/(?:发给|回传|发送|外发|派给).{0,12}(?:我|微信|群)|自动(?:开工|派单|发送)/.test(t)) return null;
    const role = pickRoomRole(room, t);
    let value = t,
      src = r.id;
    if (/^(?:以后|今后|每次|默认).{0,8}(?:都)?(?:按这(?:个|条|样)|这样|照旧)(?:来|做|办|就行)?$/.test(t)) {
      const term = (w?.requirements || w?.notes || []).at(-1);
      if (!term) return tr('你希望以后沿用哪一条要求？');
      value = term.text;
      src = term.source || r.id;
    }
    const k = role
      ? 'role/' + role
      : key(value) || 'preference/' + createHash('sha256').update(value).digest('hex').slice(0, 16);
    const prev = (st.coordinationMemory || []).filter(x => x.scope !== scope(b) || x.key !== k);
    save(m, id, {
      coordinationMemory: [
        ...prev,
        {
          scope: scope(b),
          key: k,
          kind: role ? 'role' : 'preference',
          agent: role || null,
          value,
          source: r.id,
          basis: src,
          at: Math.max(Date.now(), ((st.coordinationMemory || []).find(x => x.scope === scope(b) && x.key === k)?.at || 0) + 1),
        },
      ],
    });
    return tr('已在「{room}」记为长期设置：{item}。', { room: room.name, item: value });
  }
}
