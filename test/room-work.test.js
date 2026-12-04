import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {publicGoalMessage,workInstructions,ownerUpdate,outcomePatch,makeWork,updateWorkStep,publicWork,briefOf,mayDeliver,imageWork,cancelOnly} from '../lib/room-work.js';
import {productionReturn} from '../lib/manager-media.js';
import {groupSuggestion} from '../lib/room-work.js';

const fixture=()=>{
  const state={},room={id:'isolated',members:['gpt','gemini']}, hub=new EventEmitter();
  const store={getState:()=>state,saveState:(_id,st)=>Object.assign(state,st)};
  let seq=0;
  const send=(text,to=['gpt'])=>publicGoalMessage(store,hub,room,{from:'user',text,to,seq:++seq});
  return {state,room,store,hub,send};
};
test('成员仅用阿拉伯数字列出方案时也会保存本轮公开建议', () => {
  const {store, hub, room, send, state} = fixture();
  const w = send('制作产品海报');
  const reply = {seq:2, from:'gemini', text:'方案1：竹叶。方案2：溪流。'};
  groupSuggestion(store,hub,room.id,w,reply);
  assert.deepEqual(state.roomWorks[0].suggestion, {text:reply.text, seq:2});
});
test('长期有效的要求、同字段修改、局部删除和替换随本轮继续保留',()=>{
  const {send,state}=fixture();
  send('制作产品海报');
  for(const text of ['固定保留产品原色','固定画幅9:16','只取局部','取消水印','增加页码','新增一页目录','新增片尾','画幅改成1:1'])send(text);
  send('选定星盘、棱镜架、遮光罩');
  send('把棱镜架换成计时钟，其他保持不变');
  const w=send('不要遮光罩，另外两项不变');
  assert.deepEqual(w.items,['星盘','计时钟']);
  assert.equal(state.roomWorks.length,1);assert.ok(w.history.length>6);
  assert.match(workInstructions(w),/产品原色/);assert.match(briefOf(w).correction,/只取局部/);
  assert.match(briefOf(w).constraints,/1:1/);assert.doesNotMatch(briefOf(w).correction,/9:16/);
  assert.equal(ownerUpdate('到底选用甲、乙还是丙？',w),null);
  assert.deepEqual(ownerUpdate('选定甲、乙，再让图稿员生成',w).items,['甲','乙']);
  const v=w.version;send('进度如何？');assert.equal(state.roomWorks[0].version,v);
});
test('审核退改、条件句与否定句无法放行或提前验收，老板可以明确确认已交成品',()=>{
  for(const text of ['如果这批全部通过再发给我','并非全部通过，第二张有问题','要等老板审核通过再发，不是现在','如果通过我同意交付','还没全部通过','我没说全部通过','我并没有说“验收通过”','不能说这版通过']){
    assert.notEqual(outcomePatch({state:'done',text},null,{role:'review'}).verdict,'pass',text);
    assert.notEqual(ownerUpdate(text,{})?.accept,true,text);
  }
  const {store,hub,room,state}=fixture();
  const w=makeWork(store,hub,room,{group:true,source:'制作样品',sourceId:'a',tasks:[{id:'a',agent:'gpt',text:'制作样品',role:'make'}]});
  updateWorkStep(store,hub,room.id,'a',{status:'delivered',resultText:'样品已交回'});
  makeWork(store,hub,room,{prior:w,sourceId:'b',update:ownerUpdate('我确认本版交付',w)});
  assert.equal(state.taskPlan.steps[0].status,'verified');assert.equal(publicWork(state).stage,'accepted');
  assert.equal(state.taskPlan.steps[0].review.by,'owner');
  assert.notEqual(ownerUpdate('这版不通过，请改颜色',w)?.accept,true);
  for(const text of ['这批全部通过。','逐项核对。\n\n**审核结论：通过**（已核对题材和顺序）。'])assert.equal(outcomePatch({state:'done',text},null,{role:'review'}).verdict,'pass');
});
test('撤销回传立即对运行中版本生效，暂停制作保留事项和历史',()=>{
  const {store,hub,room,send,state}=fixture();
  const original=makeWork(store,hub,room,{group:true,source:'制作样品',sourceId:'a',open:true,
    tasks:[{id:'a',agent:'gpt',text:'制作样品',role:'make',mediaDelivery:{hint:'图片'}}]});
  const task={workId:original.id,roomId:room.id,workVersion:original.version};assert.equal(mayDeliver(store,task),true);
  for(const no of ['要取消回传吗？','不要取消回传，继续制作','如果取消回传，继续制作','我没有让你取消回传，继续制作'])assert.equal(cancelOnly(no),false,no);
  const same=send('取消回传，继续制作');assert.equal(same.version,original.version);assert.equal(mayDeliver(store,task),false);
  assert.equal(send('先暂停，什么都不要做').stage,'hold');assert.ok(state.roomWorks[0].history.length);
});
test('文字交付和真实生图回传有不同的产物要求',()=>{
  for(const text of ['只用文字，不调用工具或生成图像','制作海报文案','设计封面标题文案','为两项设计海报的标题，发文字给我'])assert.equal(imageWork(text),false,text);
  assert.equal(imageWork('制作海报文案，同时生成两张图片'),true);
  assert.equal(imageWork('制作七张图片，完成后依次回传'),true);
  assert.equal(productionReturn('请让图稿员沿用夜空讲堂器材卡的深色底，按清单生成七张图，做好后发给我。'),true);
  assert.equal(productionReturn('把图稿员上次已经画好的器材图片发给我。'),false);
});
