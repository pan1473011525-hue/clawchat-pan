// 只消费用户在当前输入框里粘贴的内容。文件、位图和 HTML 是同一次粘贴的不同表示。
(function (root, factory) {
  const api=factory();
  if(typeof module==='object' && module.exports)module.exports=api;
  else root.ClawChatClipboard=api;
})(globalThis,function(){
  'use strict';
  const limit=20, maxBytes=25*1024*1024, maxHtml=Math.ceil(maxBytes/3)*4+96*1024;
  const formats=new Map([['image/png','png'],['image/jpeg','jpg'],['image/webp','webp'],['image/gif','gif'],['image/bmp','bmp']]);
  const aliases=new Map([['image/jpg','image/jpeg'],['image/pjpeg','image/jpeg'],['image/x-png','image/png'],['image/x-ms-bmp','image/bmp']]);
  const handled=new WeakSet(), composing=new WeakSet();
  const mime=t=>{const v=String(t||'').split(';')[0].trim().toLowerCase();return aliases.get(v)||v;};
  const sameDraft=(a,b)=>!!a&&!!b&&a.chat===b.chat&&a.draft===b.draft;
  function asFile(blob,hint,index){
    const type=[mime(blob.type),mime(hint)].find(t=>formats.has(t));
    if(!type || (blob.name && type===blob.type))return blob;
    return new File([blob],blob.name||'clipboard-'+(index+1)+'.'+formats.get(type),{type,lastModified:blob.lastModified??Date.now()});
  }
  function fromTransfer(data){
    const files=Array.from(data?.files||[]).slice(0,limit).map(f=>({f,type:f.type}));
    const items=[];
    for(const item of Array.from(data?.items||[]))if(item.kind==='file')try{
      const f=item.getAsFile();if(f)items.push({f,type:item.type});if(items.length>=limit)break;
    }catch{}
    // 同一文件在两种列表中可以是不同的 File 实例。按出现次数匹配，不合并同一列表中的同名文件。
    const primary=files.length>=items.length?files:items, rest=(primary===files?items:files).slice();
    const ordered=primary.map(row=>{
      let i=rest.findIndex(other=>other.f===row.f);
      if(i<0)i=rest.findIndex(other=>other.f.name===row.f.name && other.f.size===row.f.size && other.f.lastModified===row.f.lastModified);
      if(i<0)i=rest.findIndex(other=>other.f.name===row.f.name && other.f.size===row.f.size);
      const other=i<0?null:rest.splice(i,1)[0];
      return {f:row.f,type:[row.type,other?.type,other?.f.type].find(t=>formats.has(mime(t)))};
    });
    return ordered.concat(rest).slice(0,limit).map((r,i)=>asFile(r.f,r.type,i));
  }
  function dataImage(src,remaining,index){
    if(typeof src!=='string'||src.length>maxHtml)return null;
    const label=/^data:(image\/(?:png|jpeg|jpg|webp|gif|bmp));base64,/i.exec(src);
    if(!label)return null;
    const encoded=src.slice(label[0].length).replace(/[\r\n\t ]/g,'');
    if(!encoded||encoded.length>4*Math.ceil(remaining/3))return null;
    let raw;try{raw=atob(encoded);}catch{return null;}
    if(!raw.length||raw.length>remaining)return null;
    const type=mime(label[1]);
    const ok=type==='image/png'?raw.startsWith('\x89PNG\r\n\x1a\n'):type==='image/jpeg'?raw.startsWith('\xff\xd8\xff'):
      type==='image/webp'?raw.startsWith('RIFF')&&raw.slice(8,12)==='WEBP':type==='image/gif'?/^GIF8[79]a/.test(raw):raw.startsWith('BM');
    if(!ok)return null;
    const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    return new File([bytes],'clipboard-'+(index+1)+'.'+formats.get(type),{type});
  }
  function inlineImages(html,doc){
    if(!html || html.length>maxHtml || !/data:image\//i.test(html) || !/<img\b/i.test(html))return [];
    // template 的内容不会挂入页面，也不启动图片、脚本、iframe 的网络加载。只读取 img 的 src 原文。
    const tpl=doc.createElement('template');tpl.innerHTML=html;
    const seen=new Set(), result=[];let remaining=maxBytes;
    for(const img of tpl.content.querySelectorAll('img[src]')){
      const src=img.getAttribute('src');if(!src||seen.has(src))continue;
      const file=dataImage(src,remaining,result.length);if(!file)continue;
      result.push(file);seen.add(src);remaining-=file.size;if(result.length>=limit||!remaining)break;
    }
    return result;
  }
  async function clipboardImages(read){
    const items=await read(), files=[];let remaining=maxBytes;
    for(const item of Array.from(items).slice(0,limit)){
      // 每项取一种表示，避免同时加入同一张图的 PNG 和 JPEG。
      for(const key of formats.keys()){
        const type=Array.from(item.types||[]).find(t=>mime(t)===key);if(!type)continue;
        try{
          const blob=await item.getType(type);
          if(!blob.size||blob.size>remaining || (blob.type&&mime(blob.type)!==key))continue;
          files.push(asFile(blob,type,files.length));remaining-=blob.size;break;
        }catch{}
      }
    }
    return files;
  }
  function bind(input,{scope,add,accept=()=>true,read,unavailable=()=>{}}){
    input.addEventListener('compositionstart',()=>composing.add(input));
    input.addEventListener('compositionend',()=>composing.delete(input));
    input.addEventListener('blur',()=>composing.delete(input));
    let lane;
    input.addEventListener('paste',event=>{
      if(event.defaultPrevented||event.isComposing||composing.has(input)||input.disabled)return;
      const start=scope();if(!start)return;
      const data=event.clipboardData,types=Array.from(data?.types||[]).map(mime),items=Array.from(data?.items||[]);
      const plain=data?.getData('text/plain')||'';
      const fileHint=types.some(t=>t==='files'||formats.has(t))||items.some(i=>i.kind==='file');
      const hasText=types.includes('text/plain')||types.includes('text/html')||types.includes('text/uri-list')||items.some(i=>i.kind==='string');
      const direct=fromTransfer(data);
      let files=direct.filter(f=>accept(f) && (!formats.has(mime(f.type))||f.size>0));
      if(!files.length && types.includes('text/html'))files=inlineImages(data.getData('text/html'),input.ownerDocument).filter(accept);
      const ready=files.length>0;
      // 文字、链接、路径或非图片文件都不触发系统剪贴板读取。异步读取只在实际粘贴的事件栈启动。
      const fallback=!ready && !plain && !direct.some(f=>f.size>0) && (!hasText || fileHint) && (fileHint||!types.length)
        && event.isTrusted && read && input.ownerDocument.activeElement===input && input.ownerDocument.hasFocus();
      if(!ready&&!fallback)return;
      handled.add(event);if(!plain)event.preventDefault();
      const deliver=list=>{if(sameDraft(start,scope())){if(list.length)add(list);else if(fileHint)unavailable();}};
      if(ready && (!lane||!sameDraft(start,lane.start))){deliver(files);return;}
      const pending=ready?Promise.resolve(files):clipboardImages(read).then(list=>list.filter(accept)).catch(()=>[]);
      const previous=lane&&sameDraft(start,lane.start)?lane.done:Promise.resolve();
      const entry={start,done:previous.then(()=>pending).then(deliver)};lane=entry;
      entry.done.then(()=>{if(lane===entry)lane=null;},()=>{if(lane===entry)lane=null;});
    });
  }
  return {bind,fromTransfer,inlineImages,dataImage,clipboardImages,handled:e=>handled.has(e),composing:input=>composing.has(input)};
});
