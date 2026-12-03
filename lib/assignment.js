// 只匹配派活语境内的成员称呼，优先长名字（DeepSeek Harness 与 DeepSeek 可以同群）。
export function directedMembers(text, agents, excluded = new Set()) {
  const names = new Map();
  for (const [id, agent] of Object.entries(agents)) {
    for (const alias of [agent.name, ...(agent.aliases || [])]) {
      if (alias) names.set(alias.toLowerCase(), id);
    }
  }
  if (!names.size) return [];
  const words = [...names.keys()].sort((a, b) => b.length - a.length)
    .map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const atom = '(?:' + words.join('|') + ')';
  const sep = '(?:和|与|及|、|以及)';
  const re = new RegExp('(?<![a-z0-9_-])(@?' + atom + '(?:\\s*' + sep + '\\s*@?' + atom + ')*)(?![a-z0-9_-])', 'giu');
  const reassigned = new RegExp('[，,；;。]\\s*(?:改由|改让|由|让|交给|请|叫|指定)\\s*@?' + atom, 'iu');
  const source = String(text || '').replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, ' ').replace(/＠/g, '@').toLowerCase();
  const result = new Set();
  for (const match of source.matchAll(re)) {
    const before = source.slice(0, match.index), after = source.slice(match.index + match[0].length);
    const ids = [...match[1].matchAll(new RegExp(atom, 'giu'))].map(m => names.get(m[0]));
    // “@成员 别做 A 了，做 B”仍要投给它；明确另派一位或排除某人才移出接单名单。
    const declined = /^\s*[,，]?\s*(?:不用|不要|不负责|不参与|不必|无需|别)/.test(after);
    if (/(?:不要|不用|不让|别让|别|无需|不需要)(?:再)?(?:让|叫|找|请)?\s*$/.test(before)
      || /^\s*[,，]?\s*(?:不参与|不接单)/.test(after) || declined && reassigned.test(after)) {
      for (const id of ids) excluded.add(id);
      continue;
    }
    const explicit = match[1].includes('@');
    if (!explicit && /^\s*(?:的|(?:之前|刚刚|已经|上次)?(?:生成|制作|写|画|做|说|发)(?:过|好|出来)?的)/.test(after)) continue;
    const imperative = /(?:让|请|安排|交给|指定|派给|叫|由|麻烦)\s*$/.test(before);
    const task = /^\s*[,，]?\s*(?:来|帮我|分别|一起|各自|各|都)?\s*(?:出图|画|生成|制作|负责|核对|复核|检查|整理|写|执行|测试|验收|处理|审查|修改|重做|回传|重发|发送|发回|查找|找回|(?:把|将)[^。！？\n]{1,80}?(?:发|回传|给我|查|找|改|交|画))/.test(after);
    if (!explicit && !imperative && !(/(?:^|[，,；;。！？])\s*$/.test(before) && (task || declined))) continue;
    for (const id of ids) result.add(id);
  }
  for (const id of result) excluded.delete(id);
  return [...result];
}
// 只把用户明确写下的技能标记当作派单约束；一般文字由成员自己的 Harness 理解。
export function namedSkills(text) {
  const plain = String(text || '').replace(/```[\s\S]*?(?:```|$)|`[^`\n]+`/g, ' ');
  const found = new Set();
  for (const m of plain.matchAll(/(?:\$([a-z][a-z\d_.-]{0,79})|(?:使用|调用|用)\s*(?:skill|技能)\s*[:：\s]\s*([a-z][a-z\d_.-]{0,79})|(?:使用|调用|用)\s*([a-z][a-z\d_.-]{0,79})\s*(?:skill|技能))/gi)) {
    if (m[1] && /^[A-Z][A-Z_\d]*$/.test(m[1])) continue;
    found.add((m[1] || m[2] || m[3]).replace(/[.]+$/, ''));
  }
  return [...found];
}
