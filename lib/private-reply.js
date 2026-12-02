// 分开群里的公开内容与嵌套的私聊标签，微信和总管都通过这里选取公开正文。
export function splitPrivate(text, { strict = false } = {}) {
  const source = String(text || '');
  let depth = 0;
  let offset = 0;
  let pub = '';
  let priv = '';
  for (const m of source.matchAll(/<(\/?)(私聊[^<>]*|群聊)>/gu)) {
    // 旧记录里的孤立闭合标签表示私聊可能已经被截开，不能确认这一条的公开边界。
    if (strict && !depth && m[1] && m[2].startsWith('私聊')) return { pub: '', priv: source.trim() };
    const chunk = source.slice(offset, m.index);
    if (depth) priv += chunk;
    else pub += chunk;
    if (m[2].startsWith('私聊')) depth = m[1] ? Math.max(0, depth - 1) : depth + 1;
    offset = m.index + m[0].length;
  }
  if (depth) priv += source.slice(offset);
  else pub += source.slice(offset);
  return { pub: pub.trim(), priv: priv.trim() };
}

// 公开出口一律再剥一次（第二道防线）
export const publicPart = (text, options) => splitPrivate(text, options).pub;
