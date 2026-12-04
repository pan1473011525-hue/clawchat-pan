import test from 'node:test';
import assert from 'node:assert/strict';
import { ManagerBot } from '../lib/manager-bot.js';

// 通过真正的请求结算入口，同时观察最终状态、用户可见内容及是否再次发送回执。
function settle(tasks, { recovered = false, waiting = false, grant = () => true } = {}) {
  const request = {
    id: 'request',
    state: 'working',
    tasks: tasks.map((task, i) => ({ id: String(i), roomId: 'room', ...task })),
  };
  const delivered = [];
  const manager = {
    state: { requests: [request] },
    verification: { waiting: () => waiting },
    grant,
    replyTo: new Map([[request.id, true]]),
    describeTask: t => '任务' + t.id,
    changeRequest: (_id, change) => Object.assign(request, change(request)),
    deliver: (...args) => delivered.push(args),
  };
  ManagerBot.prototype.settle.call(manager, request.id, recovered);
  return { request, delivered, hasReply: manager.replyTo.has(request.id) };
}

const states = [
  'queued',
  'running',
  'stopping',
  'sending',
  'done',
  'failed',
  'stopped',
  'revoked',
  'archived',
  'interrupted',
];
const active = new Set(['queued', 'running', 'stopping', 'sending']);
const bools = [false, true];

test('单任务结算覆盖所有状态和交付、部分成功、草稿、事项、媒体完成标志的组合', () => {
  const basic = {
    done: 'done',
    failed: 'failed',
    stopped: 'done',
    revoked: 'done',
    archived: 'done',
    interrupted: 'interrupted',
  };
  for (const state of states)
    for (const deliveryFailed of bools)
      for (const partial of bools)
        for (const draftRequired of bools)
          for (const workId of [null, 'work'])
            for (const mediaFinished of bools) {
              const task = { state, deliveryFailed, partial, draftRequired, workId, mediaFinished };
              let expected = basic[state];
              if (state === 'stopped' && (draftRequired || mediaFinished)) expected = 'stopped';
              if (draftRequired && ['revoked', 'archived'].includes(state)) expected = 'interrupted';
              if (deliveryFailed || partial) expected = 'failed';
              if (active.has(state)) expected = 'working';
              const { request, delivered } = settle([task]);
              assert.equal(request.state, expected, JSON.stringify(task));
              assert.equal(delivered.length, expected === 'working' ? 0 : 1);
            }
});

test('两项混合结算覆盖全部状态对、各项事项归属与交付失败优先级', () => {
  for (const left of states)
    for (const right of states)
      for (const leftWork of bools)
        for (const rightWork of bools)
          for (const flag of ['none', 'leftDeliveryFailed', 'rightPartial']) {
            const tasks = [
              { state: left, workId: leftWork ? 'a' : null, deliveryFailed: flag === 'leftDeliveryFailed' },
              { state: right, workId: rightWork ? 'b' : null, partial: flag === 'rightPartial' },
            ];
            let expected = 'done';
            if (
              (left === 'interrupted' && (leftWork || right === 'interrupted')) ||
              (right === 'interrupted' && rightWork)
            )
              expected = 'interrupted';
            if (left === 'failed' || right === 'failed' || flag !== 'none') expected = 'failed';
            if (active.has(left) || active.has(right)) expected = 'working';
            assert.equal(settle(tasks).request.state, expected, JSON.stringify(tasks));
          }
  assert.equal(settle([]).request.state, 'interrupted');
});

test('结算不泄露已撤销群的说明，保留当前可见群的结果与对应来源', () => {
  const { request, delivered } = settle(
    [
      { roomId: 'public', state: 'done', draftRequired: true, reason: '已交正文' },
      { roomId: 'hidden', state: 'revoked', reason: '内部详情' },
      { roomId: 'assign-only', state: 'done', reason: '不可读取的回执' },
    ],
    { grant: (id, action) => id === 'public' || (id === 'assign-only' && action === 'assign') }
  );
  assert.equal(request.state, 'done');
  assert.match(request.result, /任务0\n已交正文/);
  assert.match(request.result, /任务2/);
  assert.doesNotMatch(request.result, /任务1|内部详情|不可读取的回执/);
  assert.match(request.result, /部分群的授权已撤销/);
  assert.deepEqual(delivered[0].slice(1), [request.result, true, { readRooms: ['public'] }]);
});

test('等待核实、重启恢复和单项媒体交付分别决定是否再通知', () => {
  assert.equal(settle([{ state: 'done' }], { waiting: true }).request.state, 'working');
  const recovered = settle([{ state: 'done' }], { waiting: true, recovered: true });
  assert.equal(recovered.request.state, 'done');
  assert.equal(recovered.delivered.length, 0);
  assert.equal(recovered.hasReply, false);
  for (const failed of bools) {
    const { request, delivered, hasReply } = settle([
      { state: 'done', mediaFinished: true, deliveryFailed: failed, deliveryText: '本次交付结果' },
    ]);
    assert.equal(request.result, '本次交付结果');
    assert.equal(delivered.length, Number(failed));
    if (!failed) assert.equal(hasReply, false);
  }
});
