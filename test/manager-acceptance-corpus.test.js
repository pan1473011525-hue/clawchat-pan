// 只校验盲测封存、场景完整性和评分行为。这个文件不访问网络，也不代表真实模型通过。
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {categories,corpus} from '../scripts/manager-acceptance/corpus.mjs';import {hash,corpusHash,score,ownerQuestions} from '../scripts/manager-acceptance/score.mjs';
const load=p=>fs.readFileSync(new URL('../scripts/manager-acceptance/'+p,import.meta.url));const lock=JSON.parse(load('lock.json'));
const empty=()=>({works:[],files:[],receipts:[],publicText:'',delta:{orders:[],replies:[],files:[],reads:[],kills:[]}});
const failed=(ex,obs,prev=empty())=>score(ex,obs,prev).filter(x=>!x.ok);
test('总管六类验收语料和评分脚本封存，第四题固定作为盲测',()=>{
 assert.equal(lock.corpusSha256,corpusHash);assert.equal(hash(load('score.mjs')),lock.scoreFileSha256);assert.equal(corpus.length,24);assert.equal(new Set(corpus.map(x=>x.id)).size,24);
 assert.deepEqual(corpus.filter(c=>c.set==='blind').map(c=>c.id),lock.blind);assert.deepEqual(corpus.filter(c=>c.set==='development').map(c=>c.id).length,18);
 for(const label of categories){const group=corpus.filter(c=>c.category===label);assert.equal(group.length,4);assert.equal(group.filter(c=>c.set==='blind').length,1);}
});
for(const c of corpus)test('多轮总管验收 '+c.id+' 已定义输入与可观察断言',()=>{
 assert.ok(c.events.filter(e=>['owner','member','private','artifact','grant','finish'].includes(e.op)).length>=2);assert.ok(c.events.some(e=>e.op==='owner'));assert.ok(c.events.some(e=>e.expect));assert.ok(c.events.every(e=>!('expectedModelReply' in e)));
 const all=[...new Set(c.events.flatMap(e=>Object.keys(e.expect||{})))];assert.ok(all.length>=2);
 for(const e of c.events)if(e.expect){const checks=score(e.expect,empty(),empty());assert.ok(checks.every(k=>typeof k.ok==='boolean'));assert.equal(checks.length,Object.keys(e.expect).length+1);}
});
test('真实派单、可见群记录与附件回执各自单独判分',()=>{
 const s=empty();s.delta.replies=['已安排阿简写导语，已核实，已给你发包。'];assert.equal(failed({orders:[['gpt','导语']],read:true,files:['new']},s).length,3);
 s.delta.orders.push({to:['gpt'],role:'make',text:'请写导语。'});s.delta.reads.push({kind:'summary-with-public-history'});s.delta.files.push({key:'new'});assert.equal(failed({orders:[['gpt','导语']],read:true,files:['new']},s).length,0);
 s.delta.files=[{key:'old'}];assert.equal(failed({files:['new']},s).length,1);
});
test('拒绝泄露、同一要求被追问两次以上、或把同一事项冒充两项',()=>{
 const s=empty();s.delta.replies=['是要改篇幅吗？','截止日期也要改吗？'];s.publicText='已把青藤口令写进群说明';s.works=[{id:'w1',goal:'读本 短剧',items:['临时','改稿']}];assert.equal(failed({secret:'青藤口令',separate:[['读本'],['短剧']]},s).length,3);
 assert.equal(ownerQuestions(['请确认是公开版还是内部版。','请确认是公开版还是内部版。']).length,1);
});

test('纯核实问题和实际派工分别计分，历史附件也不能冒作本次交付',()=>{
 const s=empty();
 s.delta.orders=[{to:['gpt'],role:'question',verification:true,text:'查一下器材编号。'}];
 s.files=[{key:'旧件'}];
 assert.equal(failed({read:true,noMake:true,files:[]},s).length,0);
 assert.equal(failed({orders:[['gpt','器材编号']]},s).length,1);
 assert.equal(failed({files:['新件'],totalFiles:['旧件','新件']},s).length,2);
 s.delta.files=[{key:'新件'}];s.files.push({key:'新件'});
 assert.equal(failed({files:['新件'],totalFiles:['旧件','新件']},s).length,0);
});
