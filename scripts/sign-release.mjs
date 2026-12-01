import fs from 'node:fs';
import path from 'node:path';
import { createHash, sign } from 'node:crypto';
import { installerName, MANIFEST_NAME, REPOSITORY, verifyReleaseManifest } from '../lib/release-updates.js';

const [version, directory, privateKeyFile] = process.argv.slice(2);
if (!version || !directory || !privateKeyFile) {
  console.error('用法：node scripts/sign-release.mjs <版本号> <安装包目录> <私钥路径>');
  process.exit(2);
}
const assets = [];
for (const [platform, arch] of [['darwin', 'arm64'], ['win32', 'x64']]) {
  const name = installerName(version, platform, arch);
  if (!name) throw new Error('正式版本号不合法');
  const file = path.join(directory, name);
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  assets.push({ platform, arch, name, size: fs.statSync(file).size, sha256: hash.digest('hex') });
}
const signed = Buffer.from(JSON.stringify({ repository: REPOSITORY, version, assets }));
const envelope = { signed: signed.toString('base64'), signature: sign(null, signed, fs.readFileSync(privateKeyFile)).toString('base64') };
verifyReleaseManifest(envelope);
fs.writeFileSync(path.join(directory, MANIFEST_NAME), JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx' });
for (const { name, sha256 } of assets) console.log(sha256 + '  ' + name);
