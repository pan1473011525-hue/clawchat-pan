import { currentDecision } from './manager-authority.js';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import qrCode from '../integrations/wechat/qrcode-generator.mjs';
import { ILINK_BASE, createILink, ilinkBase } from '../integrations/wechat/ilink.js';
import { publicPart } from './private-reply.js';
import { tr } from './i18n.js';
import { MANAGER_TARGET } from './manager-bot.js';

const RECENT_LIMIT = 256;
const pause = (ms, signal) => delay(ms, undefined, { signal, ref: false }).catch(() => {});
const expired = (result) => result.ret === -14 || result.errcode === -14;
const rejected = (result) => !!(result.ret || result.errcode);
const validId = (id) => typeof id === 'string' && !!id && id.length <= 256;

export class WeChatBridge {
  constructor({ hub, store, agentName, saveAccount, manager, api = createILink() }) {
    Object.assign(this, { hub, store, agentName, saveAccount, manager, api });
    this.status = 'unbound';
    this.error = '';
    this.received = new Set();
    this.outgoing = Promise.resolve();
  }

  view() {
    const roomId = this.login?.roomId || this.account?.roomId || '';
    return {
      bound: !!this.account, roomId,
      enabled: !!this.account && !this.account.paused && !this.account.expired && this.validTarget(),
      status: this.status, error: this.error, image: this.login?.image || '',
      ...(this.manager && (this.manager.canBind || roomId === MANAGER_TARGET) && {
        managerTarget: MANAGER_TARGET, managerEnabled: this.manager.canBind, managerName: this.manager.name,
      }),
    };
  }

  report(status, error = '') {
    if (this.status === status && this.error === error) return;
    this.status = status;
    this.error = error;
    // 二维码、账号信息和令牌只经本机接口处理，不放进事件流。
    this.hub.emit('event', { type: 'wechat' });
  }

  room(id = this.account?.roomId) {
    const room = this.store.getRoom(id);
    return room?.archivedJoint || room?.archivedAt ? null : room;
  }

  validTarget(id = this.account?.roomId) {
    return id === MANAGER_TARGET ? !!this.manager : !!this.room(id);
  }

  requireRoom(id) {
    if (id === MANAGER_TARGET && this.manager && !this.manager.canBind) throw new Error(tr('请先启用总管 Bot。'));
    if (!this.validTarget(id)) throw new Error(tr('请选择本机的普通聊天来接收微信消息。'));
  }

  async beginLogin(roomId) {
    this.requireRoom(roomId);
    if (this.account && !this.account.expired) throw new Error(tr('微信已绑定，可以直接更换聊天。'));
    this.cancelLogin();
    const job = { roomId, controller: new AbortController(), baseUrl: ILINK_BASE };
    this.login = job;
    job.timer = setTimeout(() => this.finishLogin(job, 'qr-error', 'qr-expired'), 5 * 60 * 1000);
    job.timer.unref();
    this.report('preparing');
    try {
      const result = await this.api.qr(job.controller.signal);
      if (this.login !== job) return this.view();
      if (rejected(result) || typeof result.qrcode !== 'string' || !result.qrcode
        || typeof result.qrcode_img_content !== 'string' || !result.qrcode_img_content || result.qrcode_img_content.length > 2048) {
        throw new Error('微信二维码响应无效');
      }
      const qr = qrCode(0, 'M');
      qr.addData(result.qrcode_img_content, 'Byte');
      qr.make();
      job.code = result.qrcode;
      job.image = qr.createDataURL(6, 24);
      this.report('scan');
      void this.pollLogin(job);
    } catch {
      this.finishLogin(job, 'qr-error', 'network');
    }
    return this.view();
  }

  finishLogin(job, status, error = '') {
    if (this.login !== job) return;
    clearTimeout(job.timer);
    this.login = null;
    job.controller.abort();
    this.report(status, error);
  }

  cancelLogin() {
    if (this.login) this.finishLogin(this.login, this.account?.expired ? 'reauthorize' : 'unbound');
  }

  submitPin(pin) {
    if (!this.login || this.status !== 'pin' || !/^\d{1,12}$/.test(pin)) {
      throw new Error(tr('请输入手机微信显示的验证码。'));
    }
    this.report('confirm');
    void this.pollLogin(this.login, pin);
  }

  async pollLogin(job, pin) {
    const { signal } = job.controller;
    let failures = 0;
    while (!signal.aborted) {
      let result;
      try {
        result = await this.api.status(job.baseUrl, job.code, pin, signal);
        failures = 0;
      } catch (err) {
        if (signal.aborted) return;
        if (err.name !== 'TimeoutError' && ++failures >= 3) return this.finishLogin(job, 'qr-error', 'network');
        await pause(800, signal);
        continue;
      }
      if (signal.aborted) return;
      switch (result.status) {
        case 'wait': break;
        case 'scaned': this.report('confirm'); break;
        case 'need_verifycode': return this.report('pin', pin ? 'wrong-pin' : '');
        case 'expired': return this.finishLogin(job, 'qr-error', 'qr-expired');
        case 'verify_code_blocked': return this.finishLogin(job, 'qr-error', 'blocked');
        case 'binded_redirect': return this.finishLogin(job, 'qr-error', 'already-bound');
        case 'scaned_but_redirect':
          try { job.baseUrl = ilinkBase(`https://${result.redirect_host}`); }
          catch { return this.finishLogin(job, 'qr-error', 'network'); }
          this.report('confirm');
          break;
        case 'confirmed':
          return this.finishBinding(job, result);
        default: return this.finishLogin(job, 'qr-error', 'network');
      }
      pin = undefined;
      await pause(350, signal);
    }
  }

  finishBinding(job, result) {
    if (!validId(result.ilink_bot_id) || !validId(result.ilink_user_id) || typeof result.bot_token !== 'string' || !result.bot_token) {
      return this.finishLogin(job, 'qr-error', 'account');
    }
    if (!this.validTarget(job.roomId)) return this.finishLogin(job, 'qr-error', 'room');
    let account;
    try {
      account = {
        botId: result.ilink_bot_id, userId: result.ilink_user_id, token: result.bot_token,
        baseUrl: ilinkBase(result.baseurl || job.baseUrl), roomId: job.roomId, cursor: '',
      };
    } catch { return this.finishLogin(job, 'qr-error', 'network'); }
    try { this.saveAccount(account); }
    catch { return this.finishLogin(job, 'qr-error', 'storage'); }
    this.finishLogin(job, 'connecting');
    this.start(account);
  }

  start(account) {
    this.stopPolling();
    this.account = account;
    if (!account) return this.report('unbound');
    if (account.expired) return this.report('reauthorize');
    try {
      if (!validId(account.botId) || !validId(account.userId) || typeof account.token !== 'string' || !account.token) throw new Error();
      ilinkBase(account.baseUrl);
    } catch { return this.expire(account); }
    if (!this.validTarget()) return this.report('needs-room', 'room');
    if (account.paused) return this.report('paused');
    this.report('connecting');
    this.polling = new AbortController();
    void this.pollMessages(account, this.polling.signal);
  }

  setRoom(roomId) {
    if (!this.account || this.login) throw new Error(tr('请先完成微信扫码绑定。'));
    this.requireRoom(roomId);
    if (this.account.roomId === roomId) return;
    const next = { ...this.account, roomId };
    this.saveAccount(next);
    this.start(next);
  }

  setEnabled(enabled) {
    if (typeof enabled !== 'boolean' || !this.account || this.account.expired || this.login) {
      throw new Error(tr('请先完成微信扫码绑定。'));
    }
    if (enabled) this.requireRoom(this.account.roomId);
    const paused = !enabled;
    if (!!this.account.paused === paused) return;
    const next = { ...this.account, paused, ...(enabled && { receiveAfter: Date.now() }) };
    this.saveAccount(next);
    this.start(next);
  }

  unlink() {
    this.saveAccount(null);
    this.cancelLogin();
    this.received.clear();
    this.start(null);
  }

  expire(account) {
    if (this.account !== account) return;
    this.stopPolling();
    this.account = { ...account, expired: true };
    try { this.saveAccount(this.account); } catch {}
    this.report('reauthorize');
  }

  stopPolling() {
    this.active = null;
    this.polling?.abort();
    this.polling = null;
    this.drawerSession = null;
  }

  close() {
    this.cancelLogin();
    this.stopPolling();
  }

  async pollMessages(account, signal) {
    let timeout = 45000;
    let backoff = 1000;
    while (!signal.aborted) {
      try {
        const result = await this.api.updates(account, signal, timeout);
        if (signal.aborted) return;
        if (expired(result)) return this.expire(account);
        if (rejected(result)) throw new Error('微信收信失败');
        this.report('connected', this.error === 'send' ? 'send' : '');
        for (const message of Array.isArray(result.msgs) ? result.msgs : []) this.receive(account, message);
        const cursor = result.get_updates_buf;
        if (typeof cursor === 'string' && cursor !== account.cursor) {
          this.saveAccount({ ...account, cursor });
          account.cursor = cursor;
        }
        if (Number(result.longpolling_timeout_ms) > 0) timeout = Math.min(65000, Math.max(3000, Number(result.longpolling_timeout_ms) + 3000));
        backoff = 1000;
        await pause(250, signal);
      } catch (err) {
        if (signal.aborted) return;
        if (err.name === 'TimeoutError') continue;
        this.report('reconnecting', 'network');
        await pause(backoff, signal);
        backoff = Math.min(backoff * 2, 30000);
      }
    }
  }

  receive(account, message) {
    if (message?.message_type !== 1 || message.group_id || message.from_user_id !== account.userId
      || typeof message.context_token !== 'string' || !message.context_token || !Array.isArray(message.item_list)) return;
    if (message.create_time_ms > 0 && message.create_time_ms < (account.receiveAfter || 0)) return;
    const text = message.item_list.filter((item) => item?.type === 1 && typeof item.text_item?.text === 'string')
      .map((item) => item.text_item.text).join('').trim();
    const id = message.message_id || message.client_id || message.seq;
    const room = this.room();
    const manager = account.roomId === MANAGER_TARGET ? this.manager : null;
    if (!id || (!manager && !room) || !text || text.length > 20000) return;
    const origin = createHash('sha256').update(JSON.stringify([account.botId, account.userId, String(id)])).digest('hex');
    if (this.received.has(origin) || (room && this.store.getMessages(room.id).slice(-RECENT_LIMIT).some((m) => m.from === 'user' && m.wechatOrigin === origin))) return;
    this.received.add(origin);
    if (this.received.size > RECENT_LIMIT) this.received.delete(this.received.values().next().value);
    if (account === this.account && this.polling && !this.polling.signal.aborted)
      this.drawerSession = { account, signal: this.polling.signal, token: message.context_token };
    if (manager) {
      const binding = createHash('sha256').update(JSON.stringify([account.botId, account.userId])).digest('hex');
      const reply = (content, canSend, media) => {
        if (account !== this.account || !this.polling || this.polling.signal.aborted) return false;
        return this.send(message.context_token, content, null, canSend, media);
      };
      try { manager.submit(text, { origin, binding, reply }); }
      catch (err) {
        if (err.status === 400) reply(err.message);
        else {
          this.received.delete(origin);
          throw err;
        }
      }
      return;
    }
    const control = this.hub.groupControl?.(room, text);
    if (!control && (this.hub.status().some((r) => r.roomId === room.id) || this.hub.queued().some((r) => r.roomId === room.id))) {
      this.send(message.context_token, tr('这个聊天还在处理上一条请求，请稍后再发。'));
      return;
    }
    // 控制消息不接管原回合的微信回传上下文。单条业务错误到此结束，存储或传输故障仍交给轮询重试。
    const previous = this.active;
    if (!control) this.active = { origin, contextToken: message.context_token };
    try {
      const notice = this.hub.postUserMessage(room.id, text, [], null, null, null, null, [], origin);
      if (control && notice) this.send(message.context_token, notice);
    } catch (err) {
      this.active = previous;
      if (err.status === 400) {
        this.send(message.context_token, err.message);
        return;
      }
      this.received.delete(origin);
      throw err;
    }
  }

  onHubEvent(event) {
    if (!this.account || this.account.expired) return;
    if (this.account.roomId === MANAGER_TARGET) return;
    if (event.type === 'rooms') {
      if (!this.room()) {
        this.stopPolling();
        this.report('needs-room', 'room');
      } else if (this.status === 'needs-room') {
        const next = { ...this.account, receiveAfter: Date.now() };
        try { this.saveAccount(next); }
        catch { return this.report('needs-room', 'storage'); }
        this.start(next);
      }
      return;
    }
    if (event.type !== 'message' || event.roomId !== this.account.roomId) return;
    const { message } = event;
    // 只有同群公开发言才清空微信回传上下文：本机用户的私聊、同事之间的私聊不是群里说的话，
    // 清掉会让这次微信消息的回复发不回去；它们本来也不会被当成公开回复转发出去。
    if (message.from === 'user' && !message.wechatOrigin && !message.dm && !message.pm) this.active = null;
    if (!this.active || message.wechatOrigin !== this.active.origin
      || message.from === 'user' || message.from === 'system' || message.dm || message.pm || !this.room()) return;
    const text = publicPart(message.text || '').trim();
    const permit=()=>{
      if(!message.sourceWork) return true;
      const work=this.store.getState(event.roomId).roomWorks?.find(w=>w.id===message.sourceWork.id);
      const decision=currentDecision(work,'send');
      return work?.version===message.sourceWork.version && work?.allowReturn!==false && !(decision?decision.effect!=='allow':work?.publicationHeld);
    };
    if (text && permit()) this.send(this.active.contextToken, `${this.agentName(message.from)}：${text}`, this.active, permit);
  }

  // 只复用当次微信私聊留下的回复上下文。换绑、停用或重启均不恢复。
  artifactChannel(roomId) {
    const s = this.drawerSession, account = this.account;
    const valid = () => !!s && !!account && s === this.drawerSession && s.account === this.account &&
      s.signal === this.polling?.signal && !s.signal.aborted && !account.paused && !account.expired &&
      (account.roomId === roomId || (account.roomId === MANAGER_TARGET && this.manager?.grant(roomId, 'read') &&
        this.manager.grant(roomId, 'assign') && !this.manager.observing(roomId)));
    if (!valid()) return null;
    return { binding: createHash('sha256').update(JSON.stringify([account.botId, account.userId])).digest('hex'),
      send: (media, permit) => this.send(s.token, '', null, () => valid() && permit(), media) };
  }
  send(contextToken, text, request, canSend, media) {
    const account = this.account;
    const pollingSignal = this.polling?.signal;
    if (!pollingSignal) return false;
    const signal = media?.signal ? AbortSignal.any([pollingSignal, media.signal]) : pollingSignal;
    const allowed = () => !signal.aborted && (!request || this.active === request) && (!canSend || canSend());
    const dispatch = async () => {
      try {
        if (!allowed()) return false;
        const result = media
          ? await this.api.sendMedia(account, contextToken, media, signal, allowed)
          : await this.api.send(account, contextToken, text, signal);
        if (signal.aborted || !result) {
          if (result && !rejected(result)) media?.onUnconfirmed?.();
          return false;
        }
        if (expired(result)) {
          this.expire(account);
          return false;
        }
        this.report('connected', rejected(result) ? 'send' : '');
        return !rejected(result);
      } catch {
        if (!signal.aborted) this.report('connected', 'send');
        return false;
      }
    };
    // 保留本轮收件回执的先后顺序，上传期间仍可发送之后的文字回复。
    if (media) return this.outgoing.then(dispatch);
    this.outgoing = this.outgoing.then(dispatch);
    return this.outgoing;
  }
}
