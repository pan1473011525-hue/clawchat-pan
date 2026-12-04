import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {setImmediate as settle} from 'node:timers/promises';
import clipboard from '../public/clipboard-attachments.cjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==','base64');
const url='data:image/png;base64,'+png.toString('base64'), jpg=Buffer.from([255,216,255,217]);
const file=(name='截图.png',b=png,type='image/png')=>new File([b],name,{type,lastModified:42});
const item=(f,type=f.type)=>({kind:'file',type,getAsFile:()=>f});
const transfer=(files=[],items=[],strings={},types=undefined)=>({files,items,types:types||[...(files.length||items.some(i=>i.kind==='file')?['Files']:[]),...Object.keys(strings)],getData:t=>strings[t]||''});
function target({read,accept}={}){
  const handlers=new Map(),additions=[],errors=[];let current={chat:1,draft:[]};
  const doc={activeElement:null,hasFocus:()=>true,createElement:()=>{throw Error('此用例没有 HTML');}};
  const el={ownerDocument:doc,addEventListener:(k,fn)=>handlers.set(k,fn)};doc.activeElement=el;
  clipboard.bind(el,{scope:()=>current,add:rows=>additions.push(rows),accept,read,unavailable:()=>errors.push(true)});
  const paste=(data,trusted=true)=>{const e={clipboardData:data,isTrusted:trusted,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};handlers.get('paste')(e);return e;};
  return {el,doc,additions,errors,paste,handlers,change:val=>{current=val;}};
}
async function drain(){await settle();await settle();}

test('截图只出现在 items 或只有 item 标注 MIME 时仍能得到同一份原始字节',async()=>{
  const raw=file('image',png,''), m=target();const e=m.paste(transfer([], [item(raw,'image/x-png')]));
  assert.ok(e.defaultPrevented);assert.equal(m.additions.length,1);assert.equal(m.additions[0][0].type,'image/png');
  assert.deepEqual(Buffer.from(await m.additions[0][0].arrayBuffer()),png);
  assert.equal(clipboard.handled(e),true);
});
test('资源管理器文件的两种表示不会重复，不同目录的两个同名文件按原有顺序保留',async()=>{
  const a=file('同名.png',Buffer.from('ab')),b=file('同名.png',Buffer.from('cd')),c=file('三.jpg',jpg,'image/jpeg');
  const m=target(), extras=[item(file('同名.png',Buffer.from('ab'))),item(file('同名.png',Buffer.from('cd'))),item(c)];
  m.paste(transfer([a,b,c],extras));assert.equal(m.additions[0].length,3);
  assert.deepEqual(await Promise.all(m.additions[0].map(async f=>Buffer.from(await f.arrayBuffer()))),[Buffer.from('ab'),Buffer.from('cd'),jpg]);
  assert.deepEqual(clipboard.fromTransfer(transfer([a,c],[item(a),item(b),item(c)])).map(f=>f.name),['同名.png','同名.png','三.jpg']);
});
test('有文字时保留浏览器粘贴，兼容普通文件，未给文件和纯文本均不取系统剪贴板',async()=>{
  let reads=0;const read=async()=>{reads++;return[];};const m=target({read});
  const note=m.paste(transfer([],[],{'text/plain':'Hello @Claude'}));assert.equal(note.defaultPrevented,false);assert.equal(clipboard.handled(note),false);
  assert.equal(m.paste(transfer([],[],{'text/plain':''})).defaultPrevented,false);
  const path=m.paste(transfer([],[],{'text/uri-list':'file:///C:/one.png'}));assert.equal(path.defaultPrevented,false);
  const both=m.paste(transfer([file()],[],{'text/plain':'图片说明'}));assert.equal(both.defaultPrevented,false);assert.equal(clipboard.handled(both),true);
  const doc=file('说明.txt',Buffer.from('notes'),'text/plain');m.paste(transfer([doc]));assert.equal(m.additions[1][0].name,'说明.txt');
  const room=target({read,accept:f=>f.type==='image/png'});assert.equal(room.paste(transfer([doc])).defaultPrevented,false);assert.equal(room.additions.length,0);
  await drain();assert.equal(reads,0);
});
test('仅内嵌有签名的位图可解码，拒绝路径、外链、SVG、伪造 MIME 和超额数据',async()=>{
  const inline=clipboard.dataImage(url,png.length,0);assert.equal(inline.type,'image/png');assert.deepEqual(Buffer.from(await inline.arrayBuffer()),png);
  for(const s of ['https://example.invalid/a.png','file:///D:/a.png','data:image/svg+xml;base64,PHN2Zy8+','data:image/png;base64,PHN2Zy8+','data:image/webp;base64,'+png.toString('base64'),'data:image/png;base64,**','data:text/html;base64,YQ=='])assert.equal(clipboard.dataImage(s,1024,0),null,s);
  assert.equal(clipboard.dataImage(url,png.length-1,0),null);assert.equal(clipboard.dataImage('data:image/jpeg;base64,'+jpg.toString('base64'),1024,1).type,'image/jpeg');
});
test('同一事件只取一组图，HTML 原序保留且重合表示去重；普通文本和远程 HTML 不发起系统读取',async()=>{
  let reads=0;const m=target({read:()=>{reads++;return Promise.resolve([]);}}),jpgUrl='data:image/jpeg;base64,'+jpg.toString('base64');
  // 多种表示与绑定使用同一个前端处理器。浏览器的 template 解析另由 Edge 的 DOM 测试覆盖。
  let tags=[url,jpgUrl,url];m.doc.createElement=t=>{assert.equal(t,'template');return {set innerHTML(h){assert.match(h,/<img/);},content:{querySelectorAll:s=>{assert.equal(s,'img[src]');return tags.map(v=>({getAttribute:k=>{assert.equal(k,'src');return v;}}));}}};};
  m.paste(transfer([],[],{'text/html':'<img src="'+url+'">'}));assert.deepEqual(m.additions[0].map(f=>f.type),['image/png','image/jpeg']);
  m.paste(transfer([file('源.png')],[item(file('源.png'))],{'text/html':'<img src="'+url+'">'}));assert.equal(m.additions[1].length,1);assert.equal(m.additions[1][0].name,'源.png');
  tags=[];const n=m.paste(transfer([],[],{'text/html':'<img src="https://example.invalid/a.png">','text/plain':'一段文字'}));assert.equal(n.defaultPrevented,false);await drain();assert.equal(reads,0);
});
test('异步回退只在可信粘贴且当前输入框聚焦时读取，多个格式只取一张，返回前换房间或清空草稿会丢弃结果',async()=>{
  let reads=0,resume;const m=target({read:()=>{reads++;return new Promise(r=>{resume=r;});}});
  const data=transfer([],[],{},['image/png']);m.paste(data,false);assert.equal(reads,0);
  m.doc.activeElement={};m.paste(data);assert.equal(reads,0);m.doc.activeElement=m.el;
  m.handlers.get('compositionstart')();assert.equal(m.paste(data).defaultPrevented,false);assert.equal(reads,0);m.handlers.get('compositionend')();
  const item={types:['text/html','image/jpeg','image/png'],getType:async type=>new Blob([type==='image/png'?png:jpg],{type})};
  m.paste(data);assert.equal(reads,1);m.change({chat:2,draft:[]});resume([item]);await drain();assert.equal(m.additions.length,0);
  m.paste(data);m.change({chat:2,draft:[]});resume([item]);await drain();assert.equal(m.additions.length,0);
  m.paste(data);m.paste(transfer([file('下一张.png')]));assert.equal(m.additions.length,0);resume([item]);await drain();
  assert.deepEqual(m.additions.map(r=>r.map(f=>f.name)),[['clipboard-1.png'],['下一张.png']]);assert.equal(m.errors.length,0);
  m.paste(data);resume([{types:['text/plain'],getType:()=>assert.fail('不应读取文字')}]);await drain();assert.equal(m.errors.length,1);
});
test('两个编辑器使用同一个粘贴适配，脚本先于界面加载',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.ok(html.indexOf('src="/clipboard-attachments.cjs"')<html.indexOf('src="/manager-bot.js"'));
  for(const name of ['app.js','manager-bot.js']){const code=fs.readFileSync(new URL('../public/'+name,import.meta.url),'utf8');assert.match(code,/ClawChatClipboard\.bind\(input/);}
});
