// 聊天前端和附件归档共用同一套本地 Markdown 链接语法。
'use strict';
const LocalLinks = (() => {
  const format = typeof module === 'undefined' ? MessageFormat : require('./message-format.cjs');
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
    return line.replace(links, (literal, code, bang, label, raw, offset) => {
      if (code) return literal;
      const file = destination(raw);
      return file ? fn({ file, label, image: !!bang && raster.test(file), prefix: line.slice(0, offset) }) : literal;
    });
  }
  // 成员有时只写「交付文件：路径」，归档和显示都将这行看作同一份成品。
  function deliveryText(text) {
    let fence;
    return String(text || '').split(/\r?\n/).map(line => {
      if (fence) {
        if (format.closing(line, fence)) fence = null;
        return line;
      }
      fence = format.opening(line);
      if (fence) return line;
      const declaration = /^\s*(成品(?:文件|图片)?|交付文件|最终文件|高清原图|原图|预览图?)\s*[:：]\s*(.+?)\s*$/.exec(line);
      const raw = (declaration ? declaration[2] : line.trim()).replace(/^`([^`]+)`$/, '$1');
      if (!declaration && !/^(?:\/|[a-z]:[/\\]|\.\/)/i.test(raw)) return line;
      if (/[\[\]`]/.test(raw) || !/\.[a-z\d]{1,8}$/i.test(raw)) return line;
      const file = destination('<' + raw + '>');
      if (!file) return line;
      const preview = declaration?.[1].startsWith('预览') && raster.test(file);
      return (preview ? '!' : '') + '[' + (declaration?.[1] || file.split(/[/\\]/).pop()) + '](<' + encodeURI(file) + '>)';
    }).join('\n');
  }
  function artifacts(text) {
    const result = new Set();
    const outputs = new Set();
    const files = new Set();
    const references = new Set();
    const labels = new Map();
    const captions = [];
    let fence;
    for (const line of deliveryText(text).split(/\r?\n/)) {
      if (fence) {
        if (format.closing(line, fence)) fence = null;
        continue;
      }
      fence = format.opening(line);
      if (fence) continue;
      let linked = false;
      const caption = replace(line, ({ image, label, file, prefix }) => {
        linked = true;
        labels.set(file, label);
        const reference = /参考|示例|素材|reference|sample/i.test(label)
          || /(?:参考(?:图|素材)?|示例|reference|sample)\s*[:：]?\s*$/i.test(prefix);
        if (reference) references.add(file);
        if (raster.test(file)) {
          const thumbnail = /预览|缩略|thumbnail|preview/i.test(label);
          if (image || thumbnail) result.add(file);
          // Markdown 普通链接也能交付原图，按钮文案可为「点这里」或文件的原名。
          if (!reference && (!image && !thumbnail || /高清原图|原图|最终|定稿|original|full.resolution/i.test(label))) outputs.add(file);
        } else if (!reference && /\.[a-z\d]{1,8}$/i.test(file)) files.add(file);
        return '';
      }).replace(/`+[^`\n]*`+/g, '').trim();
      if (caption && !linked && !/参考|示例|素材|reference|sample/i.test(caption)) captions.push(caption);
    }
    return { labels, caption: captions.join(' '), embedded: [...result], outputs: [...outputs], files: [...files], references };
  }
  function images(text) {
    const { embedded, outputs } = artifacts(text);
    return embedded.length ? embedded : outputs;
  }
  // 一张预览配一张原图时，点缩略图就打开原图。多张无明确配对的图片各自打开。
  function presentation(base, message) {
    const { embedded, outputs, references } = artifacts(message.text);
    const snapshots = new Map((message.inlineImages || []).map(item => [item.path, item.id]));
    const thumbnails = embedded.filter(file => !references.has(file) && !outputs.includes(file));
    const previews = new Set(thumbnails.length ? thumbnails : outputs);
    const url = file => snapshots.has(file)
      ? base + '/uploads/' + encodeURIComponent(snapshots.get(file))
      : base + '/reply-image?agent=' + encodeURIComponent(message.from) + '&path=' + encodeURIComponent(file);
    return { link(file, image) {
      const preview = image || previews.has(file);
      if (!preview && !outputs.includes(file) && !snapshots.has(file)) return null;
      const original = thumbnails.length === 1 && thumbnails[0] === file && outputs.length === 1 ? outputs[0] : file;
      return { preview: preview ? url(file) : null, open: url(original), archived: snapshots.has(file) };
    } };
  }
  return { replace, images, artifacts, presentation, deliveryText };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LocalLinks;
