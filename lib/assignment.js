import assignment from '../public/chat-assignment.cjs';

let lastAliases, lastDirectory;
export function memberDirectory(agents) {
  const key = JSON.stringify(Object.entries(agents).map(([id, a]) => [id, a.name, a.aliases]));
  if (key !== lastAliases) {
    lastAliases = key;
    lastDirectory = assignment.directory(agents);
  }
  return lastDirectory;
}

export function assignmentIntent(text, agents) {
  return assignment.inspect(text, memberDirectory(agents));
}

export function directedMembers(text, agents, excluded = new Set()) {
  const intent = assignmentIntent(text, agents);
  for (const id of intent.excluded) excluded.add(id);
  return intent.named;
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
