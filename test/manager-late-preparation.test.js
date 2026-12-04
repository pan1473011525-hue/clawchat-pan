import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ManagerBot} from '../lib/manager-bot.js';

function closePreparation({read=true,publicReceipt=true,outcome='done',missingWork=false}={}) {
  const task={id:'prep',roomId:'room',agent:'gpt',workId:'work',workVersion:1,role:'plan',state:'running'};
  const request={id:'user-request',state:'working',tasks:[task]};
  const current={id:'work',version:2,stage:'active',changeKind:'assign',progress:'新版尚待交稿'};
  const roomState={roomWorks:missingWork?[]:[current],taskPlan:{steps:[{id:'prep',auto:true,superseded:true}]}};
  const manager=Object.create(ManagerBot.prototype);
  Object.assign(manager,{state:{requests:[request]},grant:(_id,right)=>right==='assign'||read,store:{getState:()=>roomState,getMessages:()=>publicReceipt?[{seq:3,from:'gpt',managerResultId:'prep',text:'候选方向'}]:[]},changeRequest:(_id,edit)=>manager.state.requests[0]=edit(request),settle(){}});
  manager.finishTask(request.id,task.id,{state:outcome,text:'候选方向'},false,'prep');return {task:manager.state.requests[0].tasks[0],current};
}

test('目标改版后承认收到旧版筹备回执，不能当成本轮交付',()=>{
  const {task,current}=closePreparation();assert.equal(task.state,'interrupted');assert.match(task.reason,/已收到旧版任务的回执/);assert.equal(current.progress,'新版尚待交稿');assert.equal(task.executed,false);assert.equal(task.mediaFinished,undefined);
});
test('未找到公开回执、没有读取权限或实际失败都不报告旧版已收到',()=>{
  for(const context of [{publicReceipt:false},{read:false},{outcome:'failed'},{missingWork:true}])assert.doesNotMatch(closePreparation(context).task.reason,/已收到旧版任务的回执/);
});
