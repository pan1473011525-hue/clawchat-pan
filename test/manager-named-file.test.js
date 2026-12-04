import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const home=fs.mkdtempSync(path.join(os.tmpdir(),'clawchat-named-file-'));
process.env.CLAWCHAT_HOME=home;
const {Store}=await import('../lib/store.js');
const {Hub}=await import('../lib/hub.js');
const {ManagerBot}=await import('../lib/manager-bot.js');
const {saveAttachment}=await import('../lib/attachments.js');
test.after(()=>fs.rmSync(home,{recursive:true,force:true}));

// 可解压的空 ZIP，用归档注释区分群文件、同名项目文件和私聊中的版本。
function zip(comment) {
  const note=Buffer.from(comment), end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(note.length,20);
  return Buffer.concat([end,note]);
}

test('自然语言点名已有文件时取本群公开上传的原字节，拒绝推测的文件与发件意图',async t=>{
  const store=new Store(), project=path.join(home,'projects','样品');
  fs.mkdirSync(project,{recursive:true});
  const room=store.createRoom({name:'展陈群',members:['gpt'],cwd:project});
  const hidden=store.createRoom({name:'后勤群',members:['gpt'],cwd:project});
  const hub=new Hub(store,{run(){assert.fail('取回文件不用启动群成员');}});
  const sent=[], planned=[];
  const file='春季打样 v2.zip',bytes=zip('公开的归档'),other='调整表.zip';
  const manager=new ManagerBot({store,hub,load:()=>null,save(){},run(_agent,opts){
    const text=JSON.parse(opts.prompt).本轮请求;
    planned.push(text);
    return {kill(){},done:Promise.resolve({ok:true,text:JSON.stringify({actions:[{type:'send_media',roomId:room.id,path:file}]})})};
  }});
  t.after(()=>{manager.close();hub.shutdown();});
  manager.configure({enabled:true,agent:'claude',grants:[{roomId:room.id,read:true,assign:true,stop:true}]});
  fs.writeFileSync(path.join(project,file),zip('同名项目文件'));
  const upload=async (id,name,body,extra={})=>{
    const f=await saveAttachment(store.uploadsDir(id),name,'application/zip',body);
    hub.post(id,{from:'gpt',text:'已上传',files:[f],...extra});
  };
  await upload(room.id,file,bytes);
  await upload(room.id,other,zip('另一份'));
  await upload(room.id,file,zip('私聊新文件'),{dm:'gpt'});
  await upload(room.id,file,zip('私聊标签新文件'),{text:'<私聊老板>稍后确认</私聊老板>'});
  await upload(hidden.id,file,zip('其他群文件'));
  const submit=async text=>{
    const id=manager.submit(text,{binding:'owner',reply:async (_txt,canSend,attachment)=>{
      if(!canSend())return false;
      if(attachment)sent.push({name:attachment.name,bytes:Buffer.from(attachment.bytes)});
      return true;
    }});
    const deadline=Date.now()+5000;
    const find=()=>manager.state.requests.find(r=>r.id===id);
    while(!['done','failed'].includes(find()?.state) && Date.now()<deadline)await delay(5);
    assert.ok(['done','failed'].includes(find()?.state));
    return find();
  };

  for(const wording of [
    '麻烦把展陈群里已经公开上传的《'+file+'》原文件发给我。',
    '请从展陈群把“'+file+'”转发到我的微信。',
    '把展陈群的'+file+'发给我',
    '把展陈群里公开上传的“'+file+'”原样发给我，不用重新打包。',
    '只把展陈群的'+file+'原件发给我，别附带其他文件。',
    '把展陈群的'+file+'原样发给我，不用发草案.zip。',
    '我手头已经有样例说明.pdf，不用重新制作。请把展陈群的'+file+'原文件发给我。',
    '把展陈群的'+file+'发给我。照片草件我这里已有，不用再改动。',
    'Please send the file "'+file+'" from 展陈群 to me.',
  ]) {
    const r=await submit(wording);
    assert.equal(r.state,'done',r.reply);
    assert.equal(sent.at(-1).name,file);
    assert.deepEqual(sent.at(-1).bytes,bytes);
  }
  assert.equal(planned.length,0);
  const count=sent.length;
  for(const text of [
    '把展陈群的'+file+'发给周工。',
    '展陈群的“'+file+'”难道还没有发给我吗？',
    '同事说：“把展陈群的'+file+'发给我”。',
    '发给我和同事展陈群的'+file,
    '不要把展陈群的'+file+'发给我。',
    '把展陈群的'+file+'和'+other+'发给我。',
    '把展陈群新版的「未公开'+file+'」发给我。',
    '把展陈群的完全不同.zip发给我。',
    '把展陈群的'+file+'发给我，我已经收到样例说明.pdf，也把草案发给周工。',
    '请把后勤群里的“'+file+'”转发给我。',
  ]) {
    await submit(text);
    assert.equal(sent.length,count,text);
  }
  fs.writeFileSync(path.join(project,'仅项目.zip'),zip('用户没有要求的文件'));
  const f=store.getMessages(room.id)[0].files[0];
  fs.unlinkSync(path.join(store.uploadsDir(room.id),f.id,'original',f.name));
  const missing=await submit('请把展陈群的“'+file+'”原文件发给我。');
  assert.equal(missing.state,'failed');
  assert.equal(sent.length,count,'已公开的原附件损坏时，不能偷换为同名项目文件');
});
