import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// 这些是双端安装包已经验收过的原图。换图时一并更新对应的校验值。
const checksums = {
  'cursor.png': '081f1bfed39f7876a2a555415e4e5901a0f38f397bfc3066bfb4e6eec96c0f64',
  'deepseek.png': 'db5bde1698487f3a7b6f85e0d9c25bc06007eb186bb78b4c5c55385a2e69af1f',
  'doubao.png': 'ca25cef315258b6687b4b8efa2ff4ece8ab0e859b43be6a171296ba0e2778623',
  'gemini.png': '5dccbfbde13e1c1c222eeccfe49c9986adc9c75f741be1ae0e6626a92fad4765',
  'glm.png': '771e775bfaa6e66fcfec1eb0f384099de433b5e65db44f3a3c1480a8423b8986',
  'gpt.png': 'a4c36896a019505b19414a21f1c2faa1cbfad20af7df81ad09769040d395a9a5',
  'kimi.png': 'ee98ba669e4ecb979b207a4b17eb00397ca54bd798de2d796b405ee62bedc51a',
};

const source = process.env.CLAWCHAT_LOCAL_ICON_DIR || path.join(homedir(), '.config', 'clawchat-pan', 'release-icons');
const destination = process.argv[2];

try {
  if (!destination) throw new Error('请指定安装包的头像暂存目录');
  // 读到的字节同时用于校验和打包，全部通过后再写入暂存目录。
  const icons = Object.entries(checksums).map(([name, expected]) => {
    const file = name === 'kimi.png' ? new URL('../public/icons/kimi.png', import.meta.url) : path.join(source, name);
    let bytes;
    try { bytes = readFileSync(file); }
    catch (error) {
      // 没有豆包官方图标的打包机可以沿用应用自带的像素头像。
      if (name === 'doubao.png' && error.code === 'ENOENT') return null;
      if (error.code === 'ENOENT') throw new Error(`缺少打包头像 ${file}。请补齐原图，或设置 CLAWCHAT_LOCAL_ICON_DIR 指向素材目录。`);
      throw error;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`打包头像校验失败：${file}。请使用已验收的原图。`);
    }
    return [name, bytes];
  }).filter(Boolean);
  mkdirSync(destination, { recursive: true });
  for (const [name, bytes] of icons) writeFileSync(path.join(destination, name), bytes);
  console.log(`→ 已校验并装入 ${icons.length} 张成员头像`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
