import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkRelease, downloadRelease, installerName, MANIFEST_NAME, REPOSITORY } from '../lib/release-updates.js';

const { publicKey: key, privateKey } = generateKeyPairSync('ed25519');
const version = '0.7.100';
const data = 'fixture installer';
const platforms = [['darwin', 'arm64'], ['win32', 'x64']];
const assets = platforms.map(([platform, arch]) => ({
  platform, arch, name: installerName(version, platform, arch),
  size: data.length, sha256: createHash('sha256').update(data).digest('hex'),
}));

function signedManifest(manifest = { repository: REPOSITORY, version, assets }) {
  const bytes = Buffer.from(JSON.stringify(manifest));
  return { signed: bytes.toString('base64'), signature: sign(null, bytes, privateKey).toString('base64') };
}

function githubFixture(overrides = {}, manifest = signedManifest()) {
  return async (url) => {
    if (url.hostname === 'api.github.com') return Response.json({
      tag_name: 'v' + version, prerelease: false, draft: false,
      assets: assets.map(({ name, size }) => ({ name, size, state: 'uploaded' })),
      body: 'Release notes',
      ...overrides,
    });
    assert.equal(url.pathname.split('/').at(-1), MANIFEST_NAME);
    return Response.json(manifest);
  };
}

test('正式安装包按数字版本、系统及架构选择', async () => {
  for (const [platform, arch] of platforms) {
    const options = { key, platform, arch, fetcher: githubFixture() };
    const result = await checkRelease('0.7.96', options);
    assert.equal(result.latest, version);
    assert.equal(result.release.name, installerName(version, platform, arch));
    assert.equal(result.release.notes, 'Release notes');
    assert.equal((await checkRelease(version, options)).behind, 0);
    assert.equal((await checkRelease('0.8.0', options)).behind, 0);
  }
  await assert.rejects(checkRelease('0.7.96', { key, platform: 'win32', arch: 'arm64', fetcher: githubFixture() }), /0\.7\.100/);
});

test('检查正式版本时重试 GitHub 请求超时和签名清单读到一半断开', async () => {
  const fixture = githubFixture();
  let metadataRequests = 0;
  let manifestRequests = 0;
  const fetcher = async (url) => {
    if (url.hostname === 'api.github.com' && ++metadataRequests === 1) {
      throw new DOMException('timed out', 'TimeoutError');
    }
    if (url.hostname === 'github.com' && ++manifestRequests === 1) {
      const interrupted = new ReadableStream({
        start(controller) { controller.error(new TypeError('terminated')); },
      });
      return new Response(interrupted);
    }
    return fixture(url);
  };
  const result = await checkRelease('0.7.96', { key, platform: 'win32', arch: 'x64', fetcher });
  assert.equal(result.release.name, installerName(version, 'win32', 'x64'));
  assert.equal(metadataRequests, 2);
  assert.equal(manifestRequests, 2);
});

test('安装版合并并发更新检查，失败后允许立即重查', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-check-updates-test-'));
  const env = { CLAWCHAT_HOME: tempDir, CLAWCHAT_BUNDLED_BUILD: 'release-test' };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const { checkUpdate } = await import('../lib/updater.js');
  let offline = true;
  const fetcher = t.mock.method(globalThis, 'fetch', async () => {
    if (offline) throw new TypeError('fetch failed');
    return Response.json({ tag_name: 'v0.0.0', draft: false, prerelease: false, assets: [] });
  });
  const failures = await Promise.all([checkUpdate(), checkUpdate()]);
  for (const failure of failures) {
    assert.equal(failure.ok, false);
    assert.match(failure.error, /连接 GitHub 检查更新失败/);
  }
  assert.equal(fetcher.mock.callCount(), 2);

  offline = false;
  assert.equal((await checkUpdate()).ok, true);
  assert.equal((await checkUpdate()).ok, true);
  assert.equal(fetcher.mock.callCount(), 3);
});

test('拒绝非正式版本、篡改签名、清单版本或资产大小不一致', async () => {
  const options = { key, platform: 'darwin', arch: 'arm64' };
  const forged = { ...signedManifest(), signature: Buffer.alloc(64, 1).toString('base64') };
  await assert.rejects(checkRelease('0.7.96', { ...options, fetcher: githubFixture({}, forged) }));
  await assert.rejects(checkRelease('0.7.96', { ...options, fetcher: githubFixture({ prerelease: true }) }));
  await assert.rejects(checkRelease('0.7.96', { ...options, fetcher: githubFixture({ draft: true }) }));
  const wrong = signedManifest({ repository: REPOSITORY, version: '0.7.99', assets });
  await assert.rejects(checkRelease('0.7.96', { ...options, fetcher: githubFixture({}, wrong) }));
  const badSizes = assets.map(({ name, size }) => ({ name, size: size + 1, state: 'uploaded' }));
  await assert.rejects(checkRelease('0.7.96', { ...options, fetcher: githubFixture({ assets: badSizes }) }));
});

test('下载验证长度和 SHA-256，失败时清理暂存并拒绝其他域名的跳转', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawchat-release-test-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const release = { ...assets[0], url: REPOSITORY + '/releases/download/v' + version + '/' + assets[0].name };
  const options = { tempDir, fetcher: async () => new Response(data) };
  const output = await downloadRelease(release, options);
  assert.equal(fs.readFileSync(output.file, 'utf8'), data);
  fs.rmSync(output.dir, { recursive: true });
  for (const body of ['corrupt installer', 'too short', data + ' longer']) {
    await assert.rejects(downloadRelease(release, { tempDir, fetcher: async () => new Response(body) }));
    assert.deepEqual(fs.readdirSync(tempDir), []);
  }
  let requests = 0;
  const redirect = async () => {
    requests++;
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } });
  };
  await assert.rejects(downloadRelease(release, { tempDir, fetcher: redirect }));
  assert.equal(requests, 1);
});
