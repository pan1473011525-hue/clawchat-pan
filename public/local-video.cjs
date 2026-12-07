// 浏览器的 File 不公开路径。用小段摘要核对所选文件，绝不把视频内容发给服务。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ClawChatLocalVideo = api;
})(globalThis, function () {
  'use strict';
  const videoName = name => /\.(?:mp4|mov|m4v|mkv|avi|webm|mpg|mpeg|mpe|mxf|mts|m2ts|wmv|flv|f4v|ogv|3gp|3g2|vob|asf|rmvb|r3d|braw|insv|hevc|h26[45])$/i.test(name);
  function ranges(size) {
    const block = 16 * 1024;
    if (size <= block * 3) return [[0, size]];
    return [0, Math.floor((size - block) / 2), size - block].map(offset => [offset, block]);
  }
  async function describe(file) {
    const chunks = [];
    for (const [start, length] of ranges(file.size)) {
      const chunk = await file.slice(start, start + length).arrayBuffer();
      if (chunk.byteLength !== length) throw new Error('short read');
      chunks.push(chunk);
    }
    const sample = await new Blob(chunks).arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', sample);
    const fingerprint = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
    return { name: file.name, size: file.size, lastModified: file.lastModified, fingerprint };
  }
  return { videoName, ranges, describe };
});
