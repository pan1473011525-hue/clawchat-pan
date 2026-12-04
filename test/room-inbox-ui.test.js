import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

// 在最后一次只读许可核验挂起时模拟改版、撤权或正常返回。
const next=()=>new Promise(setImmediate);
function harness(scope, mode) {
  const els=new Map, timers=new Map, clicks={}, requests=[], inserted=[];
  let serial=0, finalCheck, a, draftReads=0, granted=true, archived=false;
  const data={id:'card-public',kind:'needs_you',roomId:'r1',roomName:'虚构群',workId:'book',workVersion:1,authorityRevision:3,
    title:'公开第 1 版',why:'是否许可外发',allowedActions:['resolve','snooze'],options:['allow','deny'],recommended:'deny',at:0};
  const room={id:'r1',archivedAt:0}, current=()=>a?.board()?null:{key:'g:r1',dm:null,roomId:'r1',room};
  const $=id=>{if(!els.has(id))els.set(id,{innerHTML:'',addEventListener(){},focus(){},replaceChildren(){this.innerHTML=''},setAttribute(){}});return els.get(id)};
  const ctx={$,document:{querySelector(){return null},querySelectorAll(){return []},addEventListener:(k,f)=>clicks[k]=f},I18N:{lang:'zh-CN'},CSS:{escape:s=>s},
    esc:String,tr:s=>s,URLSearchParams,setTimeout:(fn,ms)=>{timers.set(++serial,{fn,ms});return serial},clearTimeout:i=>timers.delete(i),isLocalHost:()=>true};

  vm.createContext(ctx);
  ctx.setHtml=(el,html)=>{if(el._html!==html) {el._html=html;el.innerHTML=html;}};
  vm.runInContext(readFileSync(new URL('../public/room-inbox.js',import.meta.url),'utf8'),ctx);
  const click=(dataset,attributes=[])=>{const b={dataset,hasAttribute:key=>attributes.includes(key)};clicks.click({target:{closest:sel=>sel==='button'?b:null}})};
  a=ctx.bindRoomInbox({api:async(method,url,body)=>{
    requests.push({method,url,body});
    if(method==='POST')return {ok:true,workVersion:1,authorityRevision:4};
    if(url.includes('/draft?')){
      draftReads++;
      if(draftReads===3)return new Promise(r=>finalCheck=r);
      return {draft:granted&&!archived?'已获许的第 1 版指令':null};
    }
    return {todos:granted?[data]:[]};
  },current,rooms:()=>[room],openGroup:async()=>{a.showBoard(false);a.conversation()},
  insertDraft:s=>inserted.push(s),jumpWork(){},closeBoard(){},openBoard(){}});
  const runTimer=async()=>{const [k,{fn}]=[...timers.entries()].find(([,t])=>t.ms===0);timers.delete(k);await fn()};
  return (async()=>{
    if(scope==='global')a.showBoard(true);else a.schedule('r1',0);
    await runTimer();
    click({scope,card:data.id,v:'1',r:'3',r13Op:'allow'});await next();
    assert.equal(draftReads,1);
    const post=requests.filter(r=>r.method==='POST');
    assert.equal(post.length,1);assert.equal(post[0].body.decision,'allow');
    const surface=scope==='global'?'#r13-board-hint':'#r13-approval';
    assert.match($(surface).innerHTML,/data-r13-draft/);
    click({},['data-r13-draft']);await next();assert.equal(draftReads,3);
    if(mode==='version'){
      granted=false;a.changed('r1');await next();assert.equal(draftReads,4);
      assert.doesNotMatch($('#r13-approval').innerHTML,/data-r13-draft/);
    }else if(mode==='revoke'){
      granted=false;a.invalidate();await next();
    }
    finalCheck({draft:'已获许的第 1 版指令'});await next();
    assert.deepEqual(inserted,mode==='valid'?['已获许的第 1 版指令']:[],scope+'/'+mode+' stale draft gate');
    assert.equal(requests.filter(r=>r.method==='POST').length,1,'只记一次许可，不发送群消息');
    return {scope,mode,readChecks:draftReads,insertions:inserted.length};
  })();
}

for (const [scope,label] of [['r1','群内'],['global','跨群']]) {
  for (const [mode,scenario] of [['valid','当前版本只填一次'],['version','新版使旧响应失效'],['revoke','撤权后拒收迟到响应']]) {
    test(label+'外发草稿 · '+scenario,()=>harness(scope,mode));
  }
}
