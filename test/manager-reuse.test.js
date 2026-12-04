import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {crc32} from 'node:zlib';

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'clawchat-copy-proof-'));
process.env.CLAWCHAT_HOME=temp;
const {captureReuse}=await import('../lib/manager-reuse.js');
const {orderedDeliverables}=await import('../lib/manager-media.js');
const {Store}=await import('../lib/store.js');
const {Hub}=await import('../lib/hub.js');
const {ManagerBot}=await import('../lib/manager-bot.js');
test.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
const pngs=[
 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==',
].map(s=>Buffer.from(s,'base64'));
const approved='已许可直接复用本测试项目“原件库”内的这两张图，不要再生图或改像素。请将两张按题材命名，逐项复制到项目中新建的“会审交付”目录。';
const items=['河堤','古盏'];
function project(){
  fs.mkdirSync(path.join(temp,'projects'),{recursive:true});
  const cwd=fs.mkdtempSync(path.join(temp,'projects','素材-'));
  const src=path.join(cwd,'原件库'), dst=path.join(cwd,'会审交付');
  fs.mkdirSync(src);
  for(const [i,item] of items.entries()){
    const p=path.join(src,item+'.png');fs.writeFileSync(p,pngs[i]);fs.utimesSync(p,100000000,100000000);
  }
  const room={id:'g',cwd};
  const target=i=>path.join(dst,items[i]+'.png'), origin=i=>path.join(src,items[i]+'.png');
  const copy=i=>{fs.mkdirSync(dst,{recursive:true});fs.cpSync(origin(i),target(i),{preserveTimestamps:true});};
  const declare=(i,file=target(i))=>'交付文件：'+items[i]+'｜'+file;
  const check=(proof,text=items.map((_,i)=>declare(i)).join('\n'))=>orderedDeliverables(room,text,items,{},null,Date.now(),proof);
  return {cwd,src,dst,room,target,origin,copy,declare,check};
}

test('老板点名复制来源和新目录后，以新路径和来源摘要验收；普通任务仍要求本轮的新文件',()=>{
  const p=project();const proof=captureReuse(p.room,approved,items);
  assert.equal(proof.valid,true);assert.equal(proof.entries.length,2);
  p.copy(0);p.copy(1);
  assert.notEqual(fs.statSync(p.target(0)).ino,fs.statSync(p.origin(0)).ino);
  assert.ok(fs.statSync(p.target(0)).mtimeMs<Date.now()-86400000);
  assert.deepEqual(p.check(JSON.parse(JSON.stringify(proof))).missing,[]);
  assert.deepEqual(p.check(null).missing,items);
  fs.writeFileSync(p.target(1),pngs[0]);
  assert.deepEqual(p.check(proof).missing,[items[1]],'修改到当前时间的错图也不能算作授权复制');
  assert.ok(p.check(proof,p.declare(0,p.origin(0))).missing.includes(items[0]));
  const plain='本次允许复用本项目原件。来源目录：原件库。请复制到新建交付目录：会审交付。';
  assert.equal(captureReuse(p.room,plain,items)?.entries.length,2);
});

test('已占用的位置、挪入的旧文件、移动原件或链接不能充当本轮副本',()=>{
  const p=project();fs.mkdirSync(p.dst);
  fs.writeFileSync(p.target(0),pngs[1]);
  const staged=path.join(p.dst,'等待改名.png');fs.writeFileSync(staged,pngs[1]);
  const proof=captureReuse(p.room,approved,items);
  fs.unlinkSync(p.target(0));p.copy(0);
  fs.renameSync(staged,p.target(1));
  assert.deepEqual(p.check(proof).missing,items);
  fs.unlinkSync(p.target(1));fs.renameSync(p.origin(1),p.target(1));
  assert.deepEqual(p.check(proof).missing,items);
  const q=project();const independent=captureReuse(q.room,approved,items);fs.mkdirSync(q.dst);
  fs.linkSync(q.origin(0),q.target(0));fs.symlinkSync(q.origin(1),q.target(1));
  assert.deepEqual(q.check(independent).missing,items);
});

test('模型转述、缺目录授权、越界、同目录或模糊来源都不能作为复制来源',()=>{
  const p=project();
  for(const text of ['请提出两个复用办法。','如果'+approved,'同事建议：“'+approved+'”','请不要复用本项目“原件库”，复制到新建的“会审交付”目录。'])
    assert.equal(captureReuse(p.room,text,items),null,text);
  assert.equal(captureReuse(p.room,approved.replace('“原件库”','“../外部来源”'),items).valid,false);
  assert.equal(captureReuse(p.room,approved.replace('“会审交付”','“原件库”'),items).valid,false);
  fs.writeFileSync(path.join(p.src,'河堤.jpg'),pngs[0]);
  assert.equal(captureReuse(p.room,approved,items).valid,false,'一项有多份同名原件，整批不能自行猜测');
});

test('不要生图只约束生图，缺来源或新目录的明确复用不能靠新时间戳交差',()=>{
  const p=project();
  const short='已许可直接复用本测试项目“原件库”内的这两张图，不要再生图或改像素。请逐项复制到项目中新建的“会审交付”目录。';
  const proof=captureReuse(p.room,short,items);
  assert.equal(proof?.entries.length,2);
  p.copy(0);p.copy(1);
  assert.deepEqual(p.check(proof).missing,[]);
  assert.equal(captureReuse(p.room,short,items,false).valid,false,'没有读权时不能建立复制证明');
  fs.writeFileSync(p.target(0),pngs[0]);fs.writeFileSync(p.target(1),pngs[1]);
  for (const text of ['复用本项目“原件库”的原件，复制到“会审交付”。',
    '本次仅允许复用原件，逐项复制到新建的“会审交付”目录。','复用原图，按主题交付。',
    '复用本项目“原件库”的原件，复制到原来的交付目录。另请新建“会审交付”目录。',
    short.replace('“原件库”','“不存在的库”')]){
    const missing=captureReuse(p.room,text,items);
    assert.equal(missing?.valid,false,text);
    assert.deepEqual(p.check(missing).missing,items);
  }
  fs.unlinkSync(p.origin(0));
  const partial=captureReuse(p.room,short,items);
  assert.equal(partial.valid,false);assert.deepEqual(p.check(partial).missing,items);
});

test('七个不同的合成 PNG 保留历史时间戳，逐项按老板原话验收',()=>{
  const p=project(),from=path.join(p.cwd,'授权复用来源'),to=path.join(p.cwd,'本轮交付');
  fs.mkdirSync(from);
  const names=['芦滩','旧市集','白桥','绿洲','钟楼','红亭','星台'];
  for(const [i,name] of names.entries()){
    const content=Buffer.from('label\0sample-'+i),tag=Buffer.from('tEXt'),chunk=Buffer.alloc(12+content.length);
    chunk.writeUInt32BE(content.length);tag.copy(chunk,4);content.copy(chunk,8);chunk.writeUInt32BE(crc32(Buffer.concat([tag,content])),chunk.length-4);
    const src=path.join(from,name+'.png');
    fs.writeFileSync(src,Buffer.concat([pngs[0].subarray(0,-12),chunk,pngs[0].subarray(-12)]));
    fs.utimesSync(src,100000000,100000000);
  }
  const short='已许可直接复用本测试项目“授权复用来源”内的这七张图，不要再生图或改像素。请逐项复制到项目中新建的“本轮交付”目录。';
  const proof=captureReuse(p.room,short,names);
  assert.equal(new Set(proof.entries.map(e=>e.sha256)).size,7);
  fs.mkdirSync(to);
  const lines=names.map(n=>{
    const src=path.join(from,n+'.png'),target=path.join(to,n+'.png');
    fs.cpSync(src,target,{preserveTimestamps:true});
    assert.notEqual(fs.statSync(src).ino,fs.statSync(target).ino);
    assert.equal(fs.statSync(src).mtimeMs,fs.statSync(target).mtimeMs);
    return '交付文件：'+n+'｜'+target;
  }).reverse().join('\n');
  const m=orderedDeliverables(p.room,lines,names,{},null,Date.now(),proof);
  assert.deepEqual(m.missing,[]);assert.deepEqual(m.sources.map(s=>s.item),names);
});

test('总管实际派单前保存来源证明，制作回执与微信回传复核沿用同一份证据',async t=>{
  const p=project(),store=new Store();
  const room=store.createRoom({name:'古城物料群',members:['gpt','gemini'],cwd:p.cwd,permission:'project'});
  let manager, turns=0;
  const answer=text=>({done:Promise.resolve({ok:true,text,steps:[]}),kill(){}});
  const hub=new Hub(store,{run(){
    turns++;
    const task=manager.state.requests.at(-1).tasks[0];
    assert.equal(task.reuseProof?.valid,true,JSON.stringify({role:task.role,items:task.imageItems,attempt:task.attemptId,work:task.workVersion}));
    p.copy(0);p.copy(1);
    return answer([p.declare(1),p.declare(0)].join('\n'));
  }});
  manager=new ManagerBot({store,hub,load:()=>null,save(){},run(_agent,o){
    const data=JSON.parse(o.prompt);
    const actions=data.本轮请求?.includes('复用')
      ? [{type:'assign',roomId:room.id,agent:'gpt',text:'按本轮清单制作图片。',deliver:'image'}]
      : [{type:'reply',text:'已知悉。'}];
    return answer(JSON.stringify({actions}));
  }});
  hub.on('event',e=>{if(e.type==='rooms'||e.type==='status')manager.schedule();});
  t.after(()=>{manager.close();hub.shutdown();});
  manager.configure({enabled:true,agent:'claude',grants:[{roomId:room.id,read:true,assign:true,stop:true}]});
  const files=[];
  async function submit(text){
    const id=manager.submit(text,{binding:'boss',reply:async (_txt,ok,a)=>{if(!ok())return false;if(a)files.push({name:a.name,bytes:a.bytes});return true;}});
    const find=()=>manager.state.requests.find(r=>r.id===id),until=Date.now()+4000;
    while(!['done','failed'].includes(find()?.state) && Date.now()<until)await delay(5);
    const row=find();assert.equal(row.state,'done',row.result||row.reply);return row;
  }
  await submit('切换到古城物料群');await submit('选定河堤、古盏。');
  const order=await submit('让ChatGPT开始制作这两张图片。'+approved+'完成后把两张原件发给我。');
  assert.equal(turns,1);
  assert.equal(order.tasks[0].partial,undefined);
  assert.equal(order.tasks[0].verification,undefined);
  assert.deepEqual(files.map(s=>s.name),items.map(x=>x+'.png'));
  assert.deepEqual(files.map(s=>s.bytes),pngs);
});
