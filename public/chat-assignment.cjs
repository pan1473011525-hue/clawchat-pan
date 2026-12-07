'use strict';

// 输入框与派单共用成员表，昵称和多开成员在运行时更新。
const ChatAssignment = (() => {
  const everyone = ['所有人', '全体成员', '全体', '大家', 'all', 'everyone'];
  const baseAliases = { claude: ['claude', '克劳德'], gpt: ['chatgpt', 'gpt', 'codex'], deepseek: ['deepseek', '深度求索'], dsh: ['deepseek harness', 'dsh', 'harness'], doubao: ['豆包', 'doubao'], kimi: ['kimi', 'kimi code', '月之暗面'], glm: ['glm', '智谱'], gemini: ['gemini', '谷歌'], grok: ['grok'], cursor: ['cursor'], api: ['api'], workbuddy: ['workbuddy', 'workbuddy code', 'codebuddy', '腾讯工作搭子'] };
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function directory(agents) {
    const ids = Object.create(null);
    for (const [id, agent] of Object.entries(agents)) {
      for (const alias of [agent.name, ...(agent.aliases || baseAliases[id] || [id])]) if (alias) ids[alias.toLowerCase()] = id;
    }
    const names = Object.keys(ids).sort((a, b) => b.length - a.length).map(escape).join('|');
    const words = '(?:' + names + ')';
    const end = '(?![a-z0-9_-])';
    const all = everyone.join('|');
    const group = new RegExp('(?<![a-z0-9_.@＠-])((?:[@＠][ \\u2002]?(?:' + all + '|' + names + ')|' + words
      + ')(?:\\s*(?:以及|和|与|及|、)\\s*(?:[@＠][ \\u2002]?)?' + words + ')*)' + end, 'giu');
    const tags = new RegExp('(?<![a-z0-9_.])[@＠]([ \\u2002]?)(' + names + '|' + all + ')' + end, 'giu');
    const members = new RegExp(words, 'giu');
    const reassignment = new RegExp('[，,；;。]\\s*(?:改由|改让|由|让|交给|请|叫|指定)?\\s*[@＠]?' + words, 'iu');
    return { ids, names, members, group, tags, reassignment };
  }

  function tokens(text, book) {
    return [...String(text || '').matchAll(book.tags)].map(m => ({
      start: m.index, end: m.index + m[0].length, who: book.ids[m[2].toLowerCase()] || 'all', gap: m[1], name: m[2],
    }));
  }

  // 群聊只认正文里的显式点名。保留原消息，屏蔽仅用于寻找收件人。
  function maskLinks(text) {
    return maskCode(text).masked
      .replace(/\]\([^)\n]*\)|<https?:\/\/[^>\s]+>|(?:https?:\/\/|www\.)[^\s<>"「」。，；！？]+/giu, link => {
        // 中文网址、路径里的 @ 都可能是链接本身。仅把紧接的明确呼叫从裸链中分开。
        if (/^[<\]]/.test(link)) return ' ';
        const boundary = link.search(/(?<![\/?#&=])(?:请让|请问|请|麻烦|劳驾|让|然后|帮我叫)(?=[@＠])/u);
        return boundary < 0 ? ' ' : ' ' + link.slice(boundary);
      });
  }

  function explicit(text, book) {
    const source = maskLinks(text)
      .replace(/^\s*>[^\n]*|\\[@＠]/gm, ' ')
      .replace(/「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"\n]*"|(?<![a-zA-Z])'[^'\n]*'(?![a-zA-Z])/gu, ' ');
    const ids = new Set(), excluded = new Set(), silent = new Set();
    const mentions = tokens(source,book);
    for (let i = 0; i < mentions.length; i++) {
      const first = i;
      while (i + 1 < mentions.length &&
        /^\s*(?:以及|和|与|跟|及|、|and)\s*$/iu.test(source.slice(mentions[i].end, mentions[i + 1].start))) i++;
      const before = source.slice(0,mentions[first].start).trimEnd();
      const after = source.slice(mentions[i].end).trimStart();
      const exclude = /(?:别|不要|不用|无需|不需要|不必|禁止|不许|不让|别让)(?:再)?(?:叫|让|找|请|通知|派给)?$/u.test(before);
      const mute = /^[，,：:\s]*(?:你们?|两位)?(?:都)?(?:先|暂时)?(?:(?:不要|别|不用|无需|不必|不需要)(?:公开)?(?:回(?:答|复)?|说话|发言|出声)|待命|保持沉默)(?=$|[，,。；;！!\s])/u.test(after)
        && !/^[^。；;\n]*?(?:但|仍|继续|照常|请你|你来)(?:要|请)?(?:制作|写|执行|生成|画|做)/u.test(after);
      for (const {who} of mentions.slice(first,i+1)) {
        if (exclude) { excluded.add(who); ids.delete(who); silent.delete(who); }
        else {
          excluded.delete(who);
          ids.add(who);
          if (mute) silent.add(who);
          else silent.delete(who);
        }
      }
    }
    const all = ids.delete('all');
    // 仅在显式排除之后识别同句明确的替代指派。它是单次转交，不是新的单人 @。
    let replacement;
    if (!ids.size && !all && excluded.size) {
      const transfer = /[，,；;。]\s*((?:改让|改由|交给|请|让)\s*[^，,。；;]+)$/u.exec(source.replace(/[。！!]+$/u,''));
      if (transfer && /(?:核对|负责|检查|复核|接手|来做|制作|写|回答|执行|审查)/u.test(transfer[1])) {
        const {named} = inspect(transfer[1],book);
        if (named.length === 1 && !excluded.has(named[0])) replacement = named[0];
      }
    }
    return { named:[...ids], all, excluded, silent, replacement };
  }

  // 桌面、窄屏与服务端共用同一优先级。排除指令不能回落为默认成员或全群。
  function groupTargets(intent, room, reply, authors = []) {
    if (intent.all) return room.members.filter(id => !intent.excluded?.has(id));
    if (intent.named.length) return intent.named;
    if (intent.replacement) return [intent.replacement];
    if (authors.length) return [...new Set(authors)].filter(id => !intent.excluded?.has(id));
    if (room.members.includes(reply)) return intent.excluded?.has(reply) ? [] : [reply];
    if (intent.excluded?.size) return [];
    if (room.members.length === 1) return room.members;
    if (['all', 'sequential'].includes(room.defaultTarget)) return [...room.members];
    const target = room.defaultTarget === 'last' ? room.lastMention : room.defaultTarget;
    return room.members.includes(target) ? [target] : [];
  }

  // 仅在开头逐一剥离成员目录中的完整名字，保留未知 @、引文和正文。
  function instruction(text, book) {
    const raw = String(text || '').trim();
    let offset = 0;
    for (const tag of raw.matchAll(book.tags)) {
      if (tag.index !== offset) break;
      offset += tag[0].length;
      offset += /^[\s，,：:、]*/u.exec(raw.slice(offset))[0].length;
    }
    return raw.slice(offset);
  }

  function shortStop(text) {
    return /^(?:请)?(?:立即|马上)?(?:停止|停下|停掉|暂停|取消)[吧。！!\s]*$/u.test(String(text || '').trim());
  }

  // 无接话人也能发送的纯控制句。问题、转述和附加任务仍走普通消息校验。
  function control(text, book) {
    const body = instruction(text, book).replace(/[吧。！!\s]+$/u, '');
    // 单独的“取消 / 暂停 / 停止”也可能是对上个问题的回答，不能据此中止全群。
    if (/^(?:请)?(?:立即|马上)?(?:停止|停下|停掉|暂停|取消)(?:当前|正在执行的|这个|这项)?(?:任务|工作|执行|制作)$/u.test(body)) return 'stop';
    if (shortStop(body) && /^\s*[@＠]/u.test(text)) return 'stop';
    if (/^(?:我)?(?:禁止|不准|不许|不再允许|不要|不允许|撤销|取消授权)(?:再)?(?:发布(?:成品)?|(?:替换|覆盖|修改|改写)(?:原片|原件|原图|源文件|原文件))(?:权限)?$/u.test(body)) return 'revoke';
    if (/^(?:取消|停止|暂停|先别|先不|不要|别再|不再|不用|禁止)(?:向我|微信|对外|再)?(?:外发|回传|发送|发到微信|发给我|发我|发图|传我|传给我)(?:[，,。；;]\s*(?:其[余他](?:照旧|不变)|继续(?:制作|执行|做|生成)|照常制作))?$/u.test(body)) return 'revoke';
  }

  function inspect(text, book) {
    const source = maskLinks(text)
      .replace(/「[^」\n]*」|“[^”\n]*”|"[^"\n]*"|「[^」\n]*$|^\s*>[^\n]*|\]\([^)\n]*\)/gm, ' ');
    const named = new Set(), excluded = new Set();
    let all = false;
    for (const m of source.matchAll(book.group)) {
      const before = source.slice(0, m.index).trimEnd(), after = source.slice(m.index + m[0].length).trimStart();
      const tag = m[0].match(/^[@＠]\s*(.*)$/u)?.[1]?.toLowerCase();
      const broadcast = everyone.includes(tag);
      const ids = broadcast ? [] : [...m[0].matchAll(book.members)].map(n => book.ids[n[0].toLowerCase()]);
      const rest = after.replace(/^[，,：:]\s*/, '');
      const negative = /(?:别让|别叫|不用|不要|不让|无需|不需要|不必|别)(?:再)?(?:让|叫|找|请)?$/.test(before)
        || /^(?:先|暂时)?(?:等一下|等候|等等|等着|稍等|旁观|待命|不参与|不接单|不用动|别动手|不用做|先别做|别发|别做|先别发)(?=\s*(?:$|[，,；;。！!]))/.test(rest)
        || /^(?:不要|不用|不必|无需|别|不负责)/.test(rest) && book.reassignment.test(after);
      if (negative) {
        for (const id of ids) { excluded.add(id); named.delete(id); }
        continue;
      }
      const reviewHandoff=/(?:交|送|传|转|委托|呈)(?:由|给)?$/.test(before) && /^(?:来|再|做|进行|负责|作)?(?:复核|审核|审稿|验收|检查|把关|审图)/.test(rest);
      if (!reviewHandoff && (/^(?:的|(?:之前|刚刚|已经|上次)?(?:生成|制作|写|画|做|说|发)(?:过|好|出来)?的)/.test(after)
        || /(?:比如|例如|举例|提到|提及|参考|对比|关于|转述|发给|交付给)$/.test(before))) continue;
      const imperative = reviewHandoff || /(?:让|请|安排|交给|指定|派给|叫|由|麻烦)$/.test(before);
      const first = /(?:^|[，,；;。！？\n])$/.test(before);
      const job = /^(?:来|帮我|分别|一起|各自|各|都|请|你)?\s*(?:你来|来做|做|把|将|起草|撰写|计算|出图|画|生成|制作|负责|核对|复核|检查|整理|写|执行|测试|验收|处理|审查|修改|重做|回传|重发|发|查|找|继续|看|回答|说说|接手|不要|不用|别)/.test(rest);
      if (!(tag || m[0].includes('@') || m[0].includes('＠') || imperative || first && (job || /^[，,：:]/.test(after)))) continue;
      if (broadcast) all = true;
      for (const id of ids) { named.add(id); excluded.delete(id); }
    }
    return { named: [...named], excluded, all };
  }

  function recipients(intent, members, { reply, defaults, mentions = [] }) {
    const eligible = ids => [...new Set(ids)].filter(id => members.includes(id) && !intent.excluded.has(id));
    const named = eligible([...(intent.all ? members : []), ...intent.named, ...mentions]);
    if (named.length) return named;
    const replied = eligible([reply]);
    return replied.length ? replied : eligible(defaults());
  }

  function maskCode(text) {
    const codes = [];
    const put = (m) => `\u0000${codes.push(m) - 1}\u0000`;
    const inline = (s) => {
      let out = '';
      let i = 0;
      while (i < s.length) {
        const j = s.indexOf('`', i);
        if (j < 0) {
          out += s.slice(i);
          break;
        }
        out += s.slice(i, j);
        // 正文里前面有奇数个反斜杠的反引号是转义过的普通字符，不开代码（代码里面反斜杠不算转义，结尾照常找）
        let bs = 0;
        while (j - bs - 1 >= i && s[j - bs - 1] === '\\') bs++;
        if (bs % 2) {
          out += '`';
          i = j + 1;
          continue;
        }
        let n = 0;
        while (s[j + n] === '`') n++;
        // 找正好 n 个反引号的结尾（前后都不挨着别的反引号）
        let k = j + n;
        let end = -1;
        while ((k = s.indexOf('`', k)) >= 0) {
          let m = 0;
          while (s[k + m] === '`') m++;
          if (m === n) {
            end = k + m;
            break;
          }
          k += m;
        }
        if (end < 0) {
          out += s.slice(j, j + n);
          i = j + n;
        } else {
          out += put(s.slice(j, end));
          i = end;
        }
      }
      return out;
    };
    const lines = String(text || '').split(/(?<=\n)/);
    let out = '';
    let plain = '';
    for (let i = 0; i < lines.length; i++) {
      const open = lines[i].replace(/\r?\n$/, '').match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (!open || (open[1][0] === '`' && open[2].includes('`'))) {
        plain += lines[i];
        continue;
      }
      out += inline(plain);
      plain = '';
      const [ch, len] = [open[1][0], open[1].length];
      let block = lines[i];
      let j = i + 1;
      for (; j < lines.length; j++) {
        block += lines[j];
        const close = lines[j].replace(/\r?\n$/, '').match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
        if (close && close[1][0] === ch && close[1].length >= len) break;
      }
      out += put(block);
      i = j;
    }
    out += inline(plain);
    const restore = (t) => t.replace(/\u0000(\d+)\u0000/g, (_, k) => codes[Number(k)]);
    return { masked: out, restore };
  }
  return { everyone, baseAliases, directory, tokens, instruction, control, shortStop, inspect, explicit, groupTargets, recipients, maskCode };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ChatAssignment;
