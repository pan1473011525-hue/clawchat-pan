import test from 'node:test';
import assert from 'node:assert/strict';
import { ManagerBot } from '../lib/manager-bot.js';

function planner(run) {
  const manager=Object.create(ManagerBot.prototype);
  Object.assign(manager,{run,state:{settings:{agent:'gpt'}},plannerHandles:new Set()});
  return manager;
}

test('总管如实说明两分钟超时，清理调用，不把超时说成未登录',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let killCount=0,finish;
  const manager=planner(()=>({done:new Promise(r=>{finish=r;}),kill(){killCount++;finish({ok:false});}}));
  const query=manager.ask('核实',{});
  t.mock.timers.tick(119999);assert.equal(killCount,0);
  t.mock.timers.tick(1);await assert.rejects(query,e=>/Codex.*两分钟/.test(e.message)&&!e.message.includes('登录'));
  assert.equal(killCount,1);assert.equal(manager.planner,null);assert.equal(manager.plannerHandles.size,0);
});

test('总管保留真正的调用错误与及时返回的结果',async()=>{
  const early=planner(()=>({done:Promise.resolve({ok:false})}));
  await assert.rejects(early.ask('核实',{}),e=>/调用 Codex 失败/.test(e.message)&&!e.message.includes('登录'));
  const expired=planner(()=>({done:Promise.resolve({ok:false,error:'401 Unauthorized: token_expired'})}));
  await assert.rejects(expired.ask('核实',{}),/登录已失效/);
  const ready=planner(()=>({done:Promise.resolve({ok:true,text:'有效答复'})}));
  assert.equal(await ready.ask('核实',{}),'有效答复');assert.equal(ready.plannerHandles.size,0);
});

for(const mode of ['同步异常','异步拒绝']){
  test('总管超时后，停止运行器的'+mode+'不影响服务',async t=>{
    const log=t.mock.method(console,'warn',()=>{});
    t.mock.timers.enable({apis:['setTimeout']});
    const manager=planner(()=>({done:new Promise(()=>{}),kill(){if(mode==='同步异常')throw Error('stop failed');return Promise.reject(Error('stop failed'));}}));
    const query=manager.ask('核实',{});t.mock.timers.tick(120000);
    await assert.rejects(query,/两分钟/);await new Promise(setImmediate);
    assert.equal(log.mock.callCount(),1);assert.equal(manager.planner,null);assert.equal(manager.plannerHandles.size,0);
  });
}
