import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { tr } from './i18n.js';

export const REPOSITORY = 'https://github.com/pan1473011525-hue/clawchat-pan';
export const MANIFEST_NAME = 'clawchat-pan-update.json';
const OWNER_REPO = 'pan1473011525-hue/clawchat-pan';
const RELEASE_API = 'https://api.github.com/repos/' + OWNER_REPO + '/releases/latest';
const RELEASE_KEY = createPublicKey({
  key: Buffer.from('MCowBQYDK2VwAyEAsjtEzphyXVXSpKQrE//opY4+Sh3CheHOoUiEhgLi8bw=', 'base64'),
  format: 'der',
  type: 'spki',
});
const releaseHosts = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const VERSION = /^(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})$/;
const MAX_INSTALLER_BYTES = 512 * 1024 * 1024;

export function installerName(version, platform, arch) {
  if (!VERSION.test(version) || !['x64', 'arm64'].includes(arch)) return null;
  if (platform === 'darwin') return `ClawChat-Pan-${version}-macOS-${arch}.dmg`;
  if (platform === 'win32') return `ClawChat-Pan-${version}-Windows-${arch}-Setup.exe`;
  return null;
}

function newer(latest, current) {
  const installed = current.split('.').map(Number);
  for (const [index, part] of latest.split('.').map(Number).entries()) {
    if (part !== installed[index]) return part > installed[index];
  }
  return false;
}

async function releaseFetch(url, fetcher, timeout) {
  const signal = AbortSignal.timeout(timeout);
  for (let count = 0; count < 5; count++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password || target.port || !releaseHosts.has(target.hostname)) break;
    const result = await fetcher(target, { signal, redirect: 'manual', headers: { 'User-Agent': 'ClawChat-Pan' } });
    if (![301, 302, 303, 307, 308].includes(result.status)) return result;
    const next = result.headers.get('location');
    await result.body?.cancel();
    if (!next) break;
    url = new URL(next, target);
  }
  throw new Error(tr('GitHub 返回了无效的下载地址'));
}

async function readJSON(res, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) throw new Error(tr('GitHub 更新信息格式无效'));
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function readReleaseJSON(url, fetcher, limit, connectionError) {
  let lastError;
  // 读取响应体时也可能超时，重试时重新走一次 GitHub 的跳转。
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await releaseFetch(url, fetcher, 15000);
      if (res.ok) return { ok: true, data: await readJSON(res, limit) };
      await res.body?.cancel();
      return { ok: false, status: res.status };
    } catch (err) {
      const interrupted = err.name === 'TimeoutError' || err.name === 'AbortError';
      const fetchFailed = err instanceof TypeError && ['fetch failed', 'terminated'].includes(err.message);
      if (!interrupted && !fetchFailed) throw err;
      lastError = err;
    }
  }
  throw new Error(connectionError, { cause: lastError });
}

export function verifyReleaseManifest(envelope, key = RELEASE_KEY) {
  const bytes = Buffer.from(typeof envelope?.signed === 'string' ? envelope.signed : '', 'base64');
  const signature = Buffer.from(typeof envelope?.signature === 'string' ? envelope.signature : '', 'base64');
  if (signature.length !== 64 || !verify(null, bytes, key, signature)) {
    throw new Error(tr('更新签名校验失败'));
  }
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.repository !== REPOSITORY || !VERSION.test(manifest.version) || !Array.isArray(manifest.assets)) {
    throw new Error(tr('GitHub 更新信息格式无效'));
  }
  return manifest;
}

export async function checkRelease(current, { platform = process.platform, arch = process.arch, fetcher = fetch, key = RELEASE_KEY } = {}) {
  const response = await readReleaseJSON(RELEASE_API, fetcher, 2 * 1024 * 1024,
    tr('连接 GitHub 检查更新失败，请检查网络后重试。'));
  const noUpdate = { ok: true, current, latest: current, behind: 0, changes: [], dirty: false, needsRestart: false };
  if (response.status === 404) return noUpdate;
  if (!response.ok) throw new Error(tr('GitHub 更新检查失败（HTTP {status}）', { status: response.status }));
  const release = response.data;
  const version = /^v(.+)$/.exec(release.tag_name)?.[1];
  if (release.draft !== false || release.prerelease !== false || !VERSION.test(version) || !Array.isArray(release.assets)) {
    throw new Error(tr('GitHub 更新信息格式无效'));
  }
  if (!newer(version, current)) return noUpdate;

  const name = installerName(version, platform, arch);
  const page = `${REPOSITORY}/releases/tag/v${version}`;
  const downloads = `${REPOSITORY}/releases/download/v${version}/`;
  const uploaded = release.assets.find((asset) => asset?.name === name && asset.state === 'uploaded');
  if (!name || !uploaded) throw new Error(tr('正式版本 {version} 没有适用于这台电脑的安装包', { version }));
  const responseManifest = await readReleaseJSON(downloads + MANIFEST_NAME, fetcher, 16 * 1024,
    tr('下载 GitHub 的签名更新清单失败，请检查网络后重试。'));
  if (!responseManifest.ok) throw new Error(tr('正式版本缺少可验证的签名清单'));
  const manifest = verifyReleaseManifest(responseManifest.data, key);
  const asset = manifest.assets.find((candidate) => candidate?.name === name && candidate.platform === platform && candidate.arch === arch);
  if (manifest.version !== version || !asset || !/^[0-9a-f]{64}$/.test(asset.sha256)
    || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_INSTALLER_BYTES || asset.size !== uploaded.size) {
    throw new Error(tr('签名清单与安装包不一致'));
  }
  return { ...noUpdate, latest: version, behind: 1, release: {
    version, name, page, url: downloads + name, sha256: asset.sha256, size: asset.size,
    notes: typeof release.body === 'string' ? release.body.slice(0, 24000) : '',
  } };
}

export async function downloadRelease(release, { fetcher = fetch, tempDir = os.tmpdir() } = {}) {
  const dir = fs.mkdtempSync(path.join(tempDir, 'clawchat-release-'));
  const file = path.join(dir, release.name);
  try {
    const response = await releaseFetch(release.url, fetcher, 20 * 60 * 1000);
    if (!response.ok) throw new Error(tr('安装包下载失败（HTTP {status}）', { status: response.status }));
    const hash = createHash('sha256');
    let received = 0;
    const wrongDownload = () => new Error(tr('安装包完整性校验失败，请重新下载'));
    await pipeline(response.body, new Transform({
      transform(chunk, _encoding, done) {
        received += chunk.length;
        if (received > release.size) return done(wrongDownload());
        hash.update(chunk);
        done(null, chunk);
      },
    }), fs.createWriteStream(file, { mode: 0o600, flags: 'wx' }));
    if (received !== release.size || hash.digest('hex') !== release.sha256) throw wrongDownload();
    return { dir, file };
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}
