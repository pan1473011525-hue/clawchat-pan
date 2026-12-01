import { randomBytes, randomUUID } from 'node:crypto';

export const ILINK_BASE = 'https://ilinkai.weixin.qq.com';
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
      return request(account.baseUrl, 'sendmessage', {
        token: account.token, signal,
        body: {
          base_info: baseInfo,
          msg: {
            from_user_id: '', to_user_id: account.userId, client_id: `clawchat-${randomUUID()}`,
            message_type: 2, message_state: 2, context_token: contextToken,
            item_list: [{ type: 1, text_item: { text } }],
          },
        },
      });
    },
  };
}
