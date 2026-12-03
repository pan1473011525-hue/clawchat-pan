// 聊天前端和附件归档共用同一套本地 Markdown 链接语法。
'use strict';
const LocalLinks = (() => {
  function destination(raw) {
    let value = raw.trim();
    if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1);
    if (/^file:\/\//i.test(value)) {
      if (!/^file:\/\/\/(?!\/)/i.test(value)) return null;
      value = value.slice(7).replace(/^\/(?=[a-z]:[/\\])/i, '');
    }
    try { value = decodeURI(value); } catch { /* 文件名允许含有单独的百分号 */ }
    if (!value || value.length > 2048 || /[<>\x00-\x1f\x7f]/.test(value) || /^[/\\]{2}/.test(value)
      || (/^[a-z][a-z\d.+-]*:/i.test(value) && !/^[a-z]:[/\\]/i.test(value))) return null;
    if (!/[/\\]/.test(value) && !/\.[a-z\d]{1,10}$/i.test(value)) return null;
    return value;
  }
  // 尖括号目标可含空格和括号，普通目标可带成对括号。行内代码原样保留。
  const links = /(`+[^`\n]*`+)|(!?)\[([^\]\n]*)\]\(\s*(<[^<>\n]+>|(?:[^\s()<>]|\([^()\n]*\))+)\s*\)/g;
  const raster = /\.(?:png|jpe?g|gif|webp)$/i;
  function replace(line, fn) {
    return line.replace(links, (literal, code, bang, label, raw) => {
      if (code) return literal;
      const file = destination(raw);
      return file ? fn({ file, label, image: !!bang && raster.test(file) }) : literal;
    });
  }
  function artifacts(text) {
    const result = new Set();
    const outputs = new Set();
    let fence = false;
    for (const line of String(text || '').split(/\r?\n/)) {
      if (/^\s*```/.test(line)) { fence = !fence; continue; }
      if (!fence) replace(line, ({ image, label, file }) => {
        if (image) result.add(file);
        else if (raster.test(file)
          && /成品|原图|合集|整图|最终|高清|成图|定稿|final|full.resolution|contact.sheet/i.test(label)
          && !/参考|示例|素材|reference|sample/i.test(label)) outputs.add(file);
        return '';
      });
    }
    return { embedded: [...result], outputs: [...outputs] };
  }
  function images(text) {
    const { embedded, outputs } = artifacts(text);
    return embedded.length ? embedded : outputs;
  }
  return { replace, images, artifacts };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LocalLinks;
