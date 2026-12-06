import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

// 在最后一次只读许可核验挂起时模拟改版、撤权或正常返回。
const next=()=>new Promise(setImmediate);
// 模拟浮窗和一份始终挂载的群聊，事件按捕获、冒泡的顺序传递。
function uiHarness({current, rooms, api, openGroup, insertDraft, jumpWork, local=true}) {
  const els=new Map(), timers=new Map(), events=new Map(), dragStates=[];
  let serial=0, activeElement;
  const $=key=>{
    if(!els.has(key)) els.set(key,{
      innerHTML:'', hidden:true, contains(){return false}, style:{setProperty(){}}, fields:{}, listeners:{},
      setAttribute(k,v){this.fields[k]=v}, getAttribute(k){return this.fields[k]}, getBoundingClientRect(){return {top:90,bottom:440,left:200,right:760}},
      querySelector:s=>$(key+' '+s), addEventListener(k,fn){this.listeners[k]=fn}, dispatch(k,extra={}){this.listeners[k]?.({target:this,preventDefault(){},stopImmediatePropagation(){},...extra})}, focus(){activeElement=this}, blur(){if(activeElement===this)activeElement=null},
      replaceChildren(){this.innerHTML=''}, showModal(){this.previous=activeElement;this.open=true},close(){this.open=false;activeElement=this.previous},
      get firstChild(){return $(key+' textarea')}
    });
    return els.get(key);
  };
  const doc={get activeElement(){return activeElement},querySelector:s=>s==='dialog[open]' && $('#r13-dialog').open?$('#r13-dialog'):null,querySelectorAll:()=>[],
    addEventListener(k,f,capture){const l=events.get(k)||[];if(capture)l.unshift(f);else l.push(f);events.set(k,l)}};
  const ctx={$,document:doc,reportDragRegions:()=>dragStates.push(!!$('#r13-workbench').open),window:{addEventListener(){}},ResizeObserver:class{observe(){}},innerWidth:1360,innerHeight:900,I18N:{lang:'zh-CN'},CSS:{escape:String},
    esc:String,tr:s=>s,URLSearchParams,setTimeout:(fn,ms)=>{timers.set(++serial,{fn,ms});return serial},clearTimeout:i=>timers.delete(i),isLocalHost:()=>local};
  vm.createContext(ctx);
  ctx.setHtml=(el,html)=>{if(el._html!==html){el._html=html;el.innerHTML=html}};
  vm.runInContext(readFileSync(new URL('../public/room-inbox.js',import.meta.url),'utf8'),ctx);
  const a=ctx.bindRoomInbox({current,rooms,api,openGroup,insertDraft,jumpWork});
  function fire(type,props){let stop=false;const e={stopImmediatePropagation(){stop=true},preventDefault(){},...props};
    for(const fn of events.get(type)||[]){fn(e);if(stop)break}}
  const click=(dataset={},attributes=[],inside=dataset.scope==='global'||(a.board() && !dataset.scope))=>{
    const b={dataset,hasAttribute:key=>attributes.includes(key)};
    fire('click',{target:{closest:s=>s==='button'?b:inside && s.includes('#r13-workbench')?$('#r13-workbench'):null}});
  };
  const runTimer=async()=>{const [k,{fn}]=[...timers.entries()].find(([,t])=>t.ms===0);timers.delete(k);await fn()};
  return {a,$,fire,click,runTimer,dragStates,focus:()=>activeElement};
}

function harness(scope, mode) {
  const requests=[], inserted=[];
  let finalCheck, draftReads=0, granted=true;
  const data={id:'card-public',kind:'needs_you',roomId:'r1',roomName:'虚构群',workId:'book',workVersion:1,authorityRevision:3,
    title:'公开第 1 版',why:'是否许可外发',allowedActions:['resolve','snooze'],options:['allow','deny'],recommended:'deny',at:0};
  const room={id:'r1',archivedAt:0}, current=()=>({key:'g:r1',dm:null,roomId:'r1',room});
  const {a,$,click,runTimer}=uiHarness({api:async(method,url,body)=>{
    requests.push({method,url,body});
    if(method==='POST')return {ok:true,workVersion:1,authorityRevision:4};
    if(url.includes('/draft?')){
      draftReads++;
      if(draftReads===3)return new Promise(r=>finalCheck=r);
      return {draft:granted&&!room.archivedAt?'已获许的第 1 版指令':null};
    }
    return {todos:granted?[data]:[]};
  },current,rooms:()=>[room],openGroup:async()=>a.conversation(),
  insertDraft:s=>inserted.push(s),jumpWork(){}});
  return (async()=>{
    if(scope==='global')a.showBoard(true);else a.schedule('r1',0);
    await runTimer();
    click({scope,card:data.id,v:'1',r:'3',r13Op:'allow'});await next();
    assert.equal(draftReads,1);
    const post=requests.filter(r=>r.method==='POST');
    assert.equal(post.length,1);assert.equal(post[0].body.decision,'allow');
    const surface=scope==='global'?'#r13-board-hint':'#r13-approval';
    assert.match($(surface).innerHTML,/data-r13-draft/);
    click({scope},['data-r13-draft']);await next();assert.equal(draftReads,3);
    if(mode==='version'){
      granted=false;a.changed('r1');await next();assert.equal(draftReads,4);
      assert.doesNotMatch($('#r13-approval').innerHTML,/data-r13-draft/);
    }else if(mode==='reopen'){
      a.showBoard(true);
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
  for (const [mode,scenario] of [['valid','当前版本只填一次'],['version','新版使旧响应失效'],['revoke','撤权后拒收迟到响应'],['reopen','重开浮窗后不向底层补写']]) {
    test(label+'外发草稿 · '+scenario,()=>harness(scope,mode));
  }
}

const decision=(id,roomId='r1')=>({id,kind:'needs_you',roomId,roomName:'本地群',workVersion:2,authorityRevision:4,
  title:id,why:'等群主确认',allowedActions:['resolve','snooze'],options:['allow','deny']});
test('切换不同长度的待办列表只重置列表滚动，页签持有焦点，底部关闭提示常驻',async()=>{
  const items=[decision('等印刷确认'),decision('等用图确认'),{...decision('稍后核定'),snoozedUntil:Date.now()+3600000}];
  const {a,$,click,runTimer,focus}=uiHarness({current:()=>null,rooms:()=>[],api:async()=>({todos:items})});
  const panel=$('#r13-workbench'), page=panel.querySelector('.r13-board-page'), list=$('#r13-board-list');
  a.showBoard(true);await runTimer();
  for(const [index,shown,hidden] of [['1','稍后核定','等用图确认'],['0','等用图确认','稍后核定']]){
    page.scrollTop=90;click({boardTab:index},['data-board-tab']);
    assert.equal(panel.open,true);assert.equal(page.scrollTop,0);
    assert.equal(focus(),panel.querySelector('[data-board-tab="'+index+'"]'));
    assert.match($('#r13-board-tabs').innerHTML,new RegExp('data-board-tab="'+index+'" aria-pressed="true"'));
    assert.ok(list.innerHTML.includes(shown) && !list.innerHTML.includes(hidden));
    assert.equal(panel.querySelector('.r13-board-foot').textContent,'Esc 关闭');
  }
});
test('工作台局部重绘移除当前操作后，焦点落在浮窗本身',async()=>{
  const {a,$,runTimer,focus}=uiHarness({current:()=>null,rooms:()=>[],api:async()=>({todos:[]})});
  a.showBoard(true);
  const old=$('#removed'),list=$('#r13-board-list');
  old.hasAttribute=()=>false;
  list.contains=el=>el===old;
  old.focus();
  await runTimer();
  assert.equal(focus(),$('#r13-workbench'));
});
test('工作台浮窗保持当前群、审批页码和草稿，外部点按、Esc 与重复点击均可收起',async()=>{
  const room={id:'r1'}, c={key:'g:r1',roomId:'r1',room}, calls=[];
  const {a,$,click,fire,runTimer,dragStates,focus}=uiHarness({current:()=>c,rooms:()=>[room],
    api:async()=>({todos:[decision('短标题'),decision('长标题')]}),openGroup:id=>calls.push(id),insertDraft:s=>calls.push(s)});
  a.conversation();a.schedule(null,0);await runTimer();click({turn:'1'},['data-turn']);
  const bar=$('#r13-approval').innerHTML;assert.match(bar,/title="长标题"/);assert.match(bar,/title="等群主确认"/);
  const trigger=$('#r13-work-button');
  trigger.focus();trigger.onclick();assert.equal(trigger.fields['aria-expanded'],'true');await runTimer();
  assert.equal($('#r13-approval').innerHTML,bar);assert.equal($('#r13-approval').hidden,false);
  const panel=$('#r13-workbench');
  assert.equal(panel.open,true);assert.equal(focus(),panel);
  const inside={clientX:220,clientY:115},outside={clientX:120,clientY:115};
  panel.dispatch('pointerdown',inside);panel.dispatch('click',outside);assert.equal(a.board(),true);
  panel.dispatch('pointerdown',outside);panel.dispatch('click',outside);
  assert.equal(panel.open,false);assert.equal(focus(),null);assert.deepEqual(dragStates,[true,false]);
  trigger.focus();trigger.onclick();$('#r13-dialog').open=true;fire('keydown',{key:'Escape'});assert.equal(a.board(),true);
  $('#r13-dialog').open=false;panel.dispatch('cancel');assert.equal(a.board(),false);assert.equal(focus(),null);
  trigger.onclick();trigger.onclick();assert.equal(trigger.fields['aria-expanded'],'false');
  trigger.focus();trigger.onclick();$('#r13-board-close').onclick();assert.equal(focus(),null);
  const input=$('#input');input.focus();trigger.onclick();panel.dispatch('cancel');assert.equal(focus(),input);
  trigger.focus();trigger.onclick();panel.close();panel.dispatch('close');assert.equal(a.board(),false);assert.equal(focus(),null);
  assert.deepEqual(calls,[]);
});

for(const scenario of ['jump','public','private','archived','stale','reopen','back','privateReopen']){
  test('从工作台前往目标群 · '+({jump:'关闭浮窗再定位',public:'公开建议进入目标草稿',private:'私有话术只在独立窗',archived:'归档话术只在独立窗',stale:'导航前关闭重开使旧点击失效',reopen:'跳群后重开不抢草稿',back:'手动切走再回不抢草稿',privateReopen:'重开后不弹旧私有话术窗'}[scenario]),async()=>{
    const rooms=[{id:'r1'},{id:'r2',archivedAt:scenario==='archived'?123:0}];
    let currentId='r1',late,hold=false;
    const card={...decision('reminder','r2'),kind:'recovery',workId:'w',suggestedReply:'工作台私有建议',allowedActions:['jump','prefill']};
    const pub={...card,suggestedReply:'群公开建议'},logs=[];
    const {a,$,click,runTimer}=uiHarness({rooms:()=>rooms,current:()=>({key:'g:'+currentId,roomId:currentId,room:rooms.find(r=>r.id===currentId)}),
      api:async(method,url)=>{
        assert.equal(method,'GET');
        if((hold && url.includes('?roomId=')) || (currentId==='r2' && ['reopen','back','privateReopen'].includes(scenario))) return new Promise(r=>{late=r;hold=false});
        return {todos:url.includes('/manager-bot/')?[card]:url.includes('/r2/') && !['private','privateReopen'].includes(scenario)?[pub]:[]};
      },openGroup:async id=>{assert.equal(a.board(),false);currentId=id;logs.push(id);a.conversation()},
      insertDraft:text=>logs.push(text),jumpWork:(id,v)=>logs.push([id,v])});
    a.conversation();a.showBoard(true);await runTimer();hold=scenario==='stale';
    click({r13Op:scenario==='jump'?'jump':'prefill',scope:'global',card:card.id,v:'2',r:'4'});await next();
    if(scenario==='stale'){
      a.showBoard(false);a.showBoard(true);late({todos:[card]});await next();assert.equal(currentId,'r1');assert.deepEqual(logs,[]);return;
    }
    assert.equal(currentId,'r2');assert.equal(a.board(),false);
    if(['reopen','back','privateReopen'].includes(scenario)) {
      if(scenario==='back') {currentId='r1';a.conversation();currentId='r2';a.conversation();} else a.showBoard(true);
      late({todos:[scenario==='privateReopen'?card:pub]});await next();
      assert.deepEqual(logs,['r2']);assert.ok(!$('#r13-dialog').open);return;
    }
    if(scenario==='jump') assert.deepEqual(logs,['r2',['w',2]]);
    else if(scenario==='public') assert.deepEqual(logs,['r2','群公开建议']);
    else {assert.deepEqual(logs,['r2']);assert.equal($('#r13-dialog').open,true);assert.equal($('#r13-dialog-body').firstChild.value,card.suggestedReply);}
  });
}

test('群内和工作台各保留本入口的批准提示，慢回包不覆盖另一入口',async()=>{
  const groupCard=decision('群内待决'), globalCard=decision('跨群待决'),room={id:'r1'};let finish;
  const {a,$,click,runTimer}=uiHarness({current:()=>({key:'g:r1',roomId:room.id,room}),rooms:()=>[room],api:async(method,url)=>{
    if(method==='POST') return url.includes('/manager-bot/')?{authorityRevision:5}:new Promise(r=>finish=r);
    if(url.includes('/draft?')) return {draft:'该版公开成品'};
    return {todos:[url.includes('/manager-bot/')?globalCard:groupCard]};
  }});
  a.conversation();a.schedule(null,0);await runTimer();
  click({scope:'r1',card:groupCard.id,v:'2',r:'4',r13Op:'allow'});a.showBoard(true);await runTimer();
  click({scope:'global',card:globalCard.id,v:'2',r:'4',r13Op:'allow'});await next();
  assert.match($('#r13-board-hint').innerHTML,/data-r13-draft/);
  finish({authorityRevision:5});await next();
  assert.match($('#r13-approval').innerHTML,/data-r13-draft/);assert.match($('#r13-board-hint').innerHTML,/data-r13-draft/);
  a.showBoard(false);assert.match($('#r13-approval').innerHTML,/data-r13-draft/);
});
