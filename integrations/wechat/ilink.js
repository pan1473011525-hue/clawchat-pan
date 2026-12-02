import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';

export const ILINK_BASE = 'https://ilinkai.weixin.qq.com';
const CDN_UPLOAD = 'https://novac2c.cdn.weixin.qq.com/c2c/upload';
const UPLOAD_TYPE = { image: 1, video: 2, file: 3 };
// 与腾讯公开发布的微信 iLink 2.4.10 协议对齐。
const CHANNEL_VERSION = '2.4.10';
const CLIENT_VERSION = '132106';

export function ilinkBase(value = ILINK_BASE) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash
    || !/^(?=[a-z0-9-]*ilink)[a-z0-9-]+\.weixin\.qq\.com$/.test(url.hostname)) {
    throw new Error('微信返回的服务地址无效');
  }
  return url.origin;
}

function uploadUrl({ upload_full_url, upload_param }, filekey) {
  if (typeof upload_full_url === 'string' && upload_full_url.trim()) {
    const url = new URL(upload_full_url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !/(^|\.)cdn\.weixin\.qq\.com$/.test(url.hostname)) {
      throw new Error('微信返回的媒体上传地址无效');
    }
    return url;
  }
  if (typeof upload_param !== 'string' || !upload_param) throw new Error('微信没有返回媒体上传参数');
  const url = new URL(CDN_UPLOAD);
  url.searchParams.set('encrypted_query_param', upload_param);
  url.searchParams.set('filekey', filekey);
  return url;
}

async function uploadMedia(url, bytes, signal, canSend) {
  // 大文件需要更长的上传时间。只重试 CDN 上传，避免重复投递微信消息。
  const timeout = Math.max(20000, Math.ceil(bytes.length / (1024 * 1024)) * 1500);
  for (let attempt = 1; attempt <= 3 && canSend(); attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/octet-stream' },
        body: bytes, signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      });
    } catch (err) {
      if (attempt === 3 || signal.aborted) throw err;
      continue;
    }
    const downloadParam = response.headers.get('x-encrypted-param')?.trim();
    await response.body?.cancel().catch(() => {});
    if (response.status === 200 && downloadParam) return downloadParam;
    if (response.status >= 400 && response.status < 500) break;
  }
  if (canSend()) throw new Error('微信媒体上传失败');
  return null;
}

function mediaItem({ kind, name, bytes }, media, encryptedSize) {
  switch (kind) {
    case 'image': return { type: 2, image_item: { media, mid_size: encryptedSize } };
    case 'video': return { type: 5, video_item: { media, video_size: encryptedSize } };
    case 'file': return { type: 4, file_item: { media, file_name: name, len: String(bytes.length) } };
  }
}

export function createILink() {
  async function request(base, endpoint, { body, token, signal, timeout = 15000 } = {}) {
    const headers = { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': CLIENT_VERSION, accept: 'application/json' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers.AuthorizationType = 'ilink_bot_token';
      headers['X-WECHAT-UIN'] = Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64');
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const deadline = AbortSignal.timeout(timeout);
    const response = await fetch(new URL(`/ilink/bot/${endpoint}`, ilinkBase(base)), {
      method: body === undefined ? 'GET' : 'POST', headers, redirect: 'error',
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok) throw new Error(`微信接口返回 HTTP ${response.status}`);
    const raw = await response.text();
    const parsed = raw ? JSON.parse(raw, (key, value, context) => (
      key === 'message_id' && typeof value === 'number' && context?.source ? context.source : value
    )) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('微信响应格式无效');
    return parsed;
  }

  const baseInfo = { channel_version: CHANNEL_VERSION, bot_agent: 'ClawChat' };
  function sendItem(account, contextToken, item, signal) {
    return request(account.baseUrl, 'sendmessage', {
      token: account.token, signal,
      body: {
        base_info: baseInfo,
        msg: {
          from_user_id: '', to_user_id: account.userId, client_id: 'clawchat-' + randomUUID(),
          message_type: 2, message_state: 2, context_token: contextToken, item_list: [item],
        },
      },
    });
  }

  return {
    qr(signal) {
      return request(ILINK_BASE, 'get_bot_qrcode?bot_type=3', { body: { local_token_list: [] }, signal });
    },
    status(baseUrl, code, pin, signal) {
      const query = new URLSearchParams({ qrcode: code });
      if (pin) query.set('verify_code', pin);
      return request(baseUrl, `get_qrcode_status?${query}`, { signal, timeout: 35000 });
    },
    updates(account, signal, timeout) {
      return request(account.baseUrl, 'getupdates', {
        body: { get_updates_buf: account.cursor || '', base_info: baseInfo }, token: account.token, signal, timeout,
      });
    },
    send(account, contextToken, text, signal) {
      return sendItem(account, contextToken, { type: 1, text_item: { text } }, signal);
    },
    async sendMedia(account, contextToken, source, signal, canSend) {
      if (!canSend()) return null;
      const { kind, bytes } = source;
      if (!Object.hasOwn(UPLOAD_TYPE, kind)) throw new Error('微信媒体类型无效');
      const key = randomBytes(16);
      const aeskey = key.toString('hex');
      const filekey = randomBytes(16).toString('hex');
      const cipher = createCipheriv('aes-128-ecb', key, null);
      const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
      const result = await request(account.baseUrl, 'getuploadurl', {
        token: account.token, signal,
        body: {
          base_info: baseInfo, filekey, media_type: UPLOAD_TYPE[kind], to_user_id: account.userId,
          rawsize: bytes.length, rawfilemd5: createHash('md5').update(bytes).digest('hex'),
          filesize: encrypted.length, no_need_thumb: true, aeskey,
        },
      });
      if (result.ret || result.errcode) return result;
      if (!canSend()) return null;
      const downloadParam = await uploadMedia(uploadUrl(result, filekey), encrypted, signal, canSend);
      if (!downloadParam || !canSend()) return null;
      const media = { encrypt_query_param: downloadParam, aes_key: Buffer.from(aeskey).toString('base64'), encrypt_type: 1 };
      try { return await sendItem(account, contextToken, mediaItem(source, media, encrypted.length), signal); }
      catch (err) {
        source.onUnconfirmed?.();
        throw err;
      }
    },
  };
}
