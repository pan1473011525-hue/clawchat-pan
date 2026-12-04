import test from 'node:test';
import assert from 'node:assert/strict';
import {receiptInventory, verificationNote} from '../lib/manager-verification.js';
test('候选题材的对应必须来自本次公开回执，每条证据不能覆盖多个题材',()=>{
  const items=['红花','青山','白塔'];
  const raw=JSON.stringify({count:2,matches:[{item:'红花',quote:'木槿'},{item:'青山',quote:'木槿'},{item:'白塔',quote:'不存在'}],
    extras:[{name:'古道',quote:'旧石道'},{name:'猜出的地名',quote:'旧石道'}]});
  const v=receiptInventory(items,'交了木槿和旧石道。','古道方案',raw);
  assert.deepEqual(v.matches,[{item:'红花',quote:'木槿'}]);assert.deepEqual(v.missing,['青山','白塔']);
  assert.deepEqual(v.extras,[{name:'古道',quote:'旧石道'}]);assert.equal(v.count,2);
  assert.match(verificationNote({items,inventory:v}),/本批没有按本轮成品放行/);
  assert.equal(receiptInventory(items,'资料','','bad').read,false);
});
