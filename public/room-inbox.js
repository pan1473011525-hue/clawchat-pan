// 群待办与总管跨群待办不能共用计数、权限或请求结果。写入以点击时所见的两项版本为准。
function bindRoomInbox({ api, current, rooms, openGroup, openBoard, closeBoard, insertDraft, jumpWork }) {
  const byRoom = new Map();
  let globalRows = [], security = 0, changeEpoch = 0, generation = 0, timer, expiry, lastKey, index = 0, board = false, later = false;
  let preview = null, previewTimer, approved = null, proofTurn = 0, dialogCard = null, readError = false, globalReady = false, nextRoom = new Set();
  const writes = new Set();
  const name = { needs_you: tr('待我拍板'), recovery: tr('恢复待核对'), step: tr('步骤卡点') };
  const verbs = { allow: tr('批准'), deny: tr('拒绝'), snooze: tr('稍后'), jump: tr('跳到群'), prefill: tr('预填话术'),
    acknowledge: tr('已知悉'), dismiss: tr('忽略') };
  const policy = { needs_you: ['resolve','snooze'], recovery: ['jump','prefill','acknowledge'], step: ['jump','prefill','snooze','dismiss'] };
  const active = a => !a.snoozedUntil || a.snoozedUntil <= Date.now();
  const path = (scope,id) => scope === 'global' ? '/api/manager-bot/todos' : '/api/rooms/'+encodeURIComponent(id)+'/todos';
  const rows = scope => scope === 'global' ? globalRows : (byRoom.get(scope) || []);
  const currentGroup = () => { const c=current(); return !board && c && !c.dm ? c.roomId : null; };
  const identity = c => JSON.stringify([c.roomId,c.id,c.workVersion,c.authorityRevision]);
  const same = (a,b) => a && b && identity(a) === identity(b);
  const readable = c => policy[c.kind] && Array.isArray(c.allowedActions);
  const btn = (label,attrs,cl='') => '<button type="button" class="r13-action '+cl+'" '+attrs+'>'+esc(label)+'</button>';
  function actions(c,scope) {
    const out = [];
    for (const a of policy[c.kind] || []) {
      if (!c.allowedActions.includes(a) || (a==='snooze' && !active(c))) continue;
      for (const op of a==='resolve' ? (c.options || []).filter(x=>x==='allow'||x==='deny') : [a]) {
        out.push(btn(verbs[op], 'data-r13-op="'+op+'" data-scope="'+esc(scope)+'" data-card="'+esc(c.id)+'" data-v="'+esc(String(c.workVersion))+'" data-r="'+esc(String(c.authorityRevision))+'"'+
          (writes.has(c.id)?' disabled':''), op==='allow'?'allow':op==='deny'?'deny':''));
      }
    }
    return out.join('');
  }
  function meta(c) {
    const time = c.snoozedUntil || c.at;
    return [c.roomName, c.workVersion!=null?'v'+c.workVersion:null, time?new Date(time).toLocaleString(I18N.lang,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):null].filter(Boolean).join(' · ');
  }
  function visibleRoom(room) { return (byRoom.get(room)||[]).filter(active); }
  function indicator(room) {
    const list = visibleRoom(room); if (!list.length) return '';
    return '<button type="button" class="r13-dot" data-todo-room="'+esc(room)+'" aria-label="'+esc(tr('{n} 项群待办',{n:list.length}))+'" aria-haspopup="dialog"><i></i></button>';
  }
  function drawPreview() {
    const el=$('#r13-preview'), trigger = preview && document.querySelector('[data-todo-room="'+CSS.escape(preview)+'"]');
    const list = preview ? visibleRoom(preview) : [];
    if (!trigger || !list.length) { el.hidden=true; setHtml(el,''); preview=null; return; }
    setHtml(el,'<b>'+esc(list[0].roomName)+'</b><ul>'+list.slice(0,3).map(c=>'<li><small>'+esc(name[c.kind])+'</small>'+esc(c.title)+'</li>').join('')+'</ul>'+
      btn(tr('打开群聊'),'data-visit="'+esc(preview)+'"'));
    el.hidden=false;
    const r=trigger.getBoundingClientRect(), w=el.offsetWidth, h=el.offsetHeight;
    const row=trigger.closest('li').getBoundingClientRect(), side=$('#sidebar').getBoundingClientRect();
    const beside=innerWidth-side.right>=w+12;
    el.style.left=(beside?side.right+6:Math.max(8,Math.min(innerWidth-w-8,row.left+8)))+'px';
    el.style.top=Math.max(8,Math.min(innerHeight-h-8,beside?r.top-8:row.bottom+h<innerHeight?row.bottom+3:row.top-h-3))+'px';
  }
  function clearPreview(focus=false) {
    if(focus && preview) document.querySelector('[data-todo-room="'+CSS.escape(preview)+'"]')?.focus();
    preview=null; drawPreview(); clearTimeout(previewTimer);
  }
  function hint(scope) {
    return approved?.scope === scope && approved.ready ? '<div class="r13-handoff">'+esc(tr('已放行许可'))+
      ' · '+btn(tr('填入外发指令'),'data-r13-draft','link')+'</div>' : '';
  }
  function drawBar() {
    const el=$('#r13-approval'), id=currentGroup(), list=id?visibleRoom(id).filter(c=>c.kind==='needs_you' && c.allowedActions.length):[];
    index=Math.min(index,Math.max(0,list.length-1));
    const c=list[index], note=id?hint(id):'';
    if (!c && !note) { el.hidden=true; setHtml(el,''); return; }
    el.hidden=false;
    setHtml(el,(c?'<div class="r13-permit"><div class="r13-permit-text"><div class="r13-eyebrow">'+esc(name.needs_you)+
      (c.workVersion==null?'':' <small>v'+esc(String(c.workVersion))+'</small>')+'</div><strong>'+esc(c.title)+'</strong><small>'+esc(c.why)+'</small></div>'+
      '<div class="r13-actions">'+(list.length>1?btn('‹','data-turn="-1" aria-label="'+esc(tr('上一项'))+'"')+'<small>'+(index+1)+' / '+list.length+'</small>'+btn('›','data-turn="1" aria-label="'+esc(tr('下一项'))+'"'):'')+actions(c,id)+'</div></div>':'')+note);
  }
  function drawBoard() {
    const live=globalRows.filter(active), delayed=globalRows.filter(c=>!active(c)), badge=$('#r13-work-count');
    badge.textContent=String(live.length); badge.hidden=!live.length;
    if(!board) return;
    setHtml($('#r13-board-meta'),esc(tr('来自已授权群聊的待办')));
    const list=later?delayed:live;
    setHtml($('#r13-board-tabs'),[tr('待处理'),tr('已稍后')].map((s,i)=>btn(s+' '+(i?delayed:live).length,'data-board-tab="'+i+'" aria-pressed="'+(later===!!i)+'"')).join(''));
    setHtml($('#r13-board-hint'),hint('global'));
    const content=list.map(c=>'<article class="r13-inbox-row"><div><div class="r13-row-meta"><b data-kind="'+esc(c.kind)+'">'+esc(name[c.kind])+'</b><small>'+esc(meta(c))+'</small></div>'+
      '<h3>'+esc(c.title)+'</h3><p>'+esc(c.why)+'</p></div><div class="r13-actions">'+actions(c,'global')+'</div></article>').join('');
    setHtml($('#r13-board-list'),content || '<div class="r13-blank"><h3>'+esc(readError?tr('暂时无法读取待办'):!globalReady?tr('正在读取…'):later?tr('没有稍后的待办'):tr('暂无待处理事项'))+'</h3><p>'+esc(readError?tr('请重新读取当前权限下的待办。'):tr('有拍板、待核对的送达或步骤卡点时，会在这里出现。'))+'</p>'+(readError?btn(tr('重新读取'),'data-inbox-retry'):'')+'</div>');
  }
  function paint() {
    drawBar(); drawBoard();
    for (const row of document.querySelectorAll('#conv-list li[data-key^="g:"]')) {
      const id=row.dataset.key.slice(2), existing=row.querySelector('[data-todo-room]'), html=indicator(id);
      if (!html) existing?.remove();
      else if(!existing) row.insertAdjacentHTML('beforeend',html);
      else existing.setAttribute('aria-label',tr('{n} 项群待办',{n:visibleRoom(id).length}));
    }
    drawPreview();
  }
  function schedule(id=null, delay=50) {
    if(id) nextRoom.add(id); else nextRoom.add('*');
    clearTimeout(timer); timer=setTimeout(refresh,delay);
  }
  async function refresh() {
    const token=++generation, requested=new Set(nextRoom); nextRoom.clear();
    const ids=rooms().map(r=>r.id), roomSet=new Set(ids);
    for (const id of byRoom.keys()) if(!roomSet.has(id)) byRoom.delete(id);
    // 同时到来的信号合并。一轮若被替换，下一轮也负责完成尚未更新的群。
    for (const id of ids) if(!byRoom.has(id)) requested.add(id);
    const queue=requested.has('*')?ids:ids.filter(id=>requested.has(id));
    const here=currentGroup(); if(here && queue.includes(here)) queue.unshift(queue.splice(queue.indexOf(here),1)[0]);
    const load = async(id) => {
      try {
        const r=await api('GET',path(id,id)+'?includeSnoozed=1');
        if(token!==generation) return;
        const items=(r.todos||[]).filter(readable);
        if(id==='global') { globalRows=items; readError=false; globalReady=true; } else byRoom.set(id,items);
      } catch {
        if(token!==generation) return;
        if(id==='global') { globalRows=[]; readError=true; globalReady=true; } else byRoom.delete(id);
      }
    };
    const work=async()=>{ while(queue.length && token===generation) await load(queue.shift()); };
    await Promise.all([isLocalHost()?load('global'):Promise.resolve(), ...Array.from({length:Math.min(4,queue.length)},work)]);
    if(token!==generation) { for (const id of requested) nextRoom.add(id); return; }
    paint();
    clearTimeout(expiry);
    const times=[...globalRows,...[...byRoom.values()].flat()].map(c=>c.snoozedUntil).filter(t=>t>Date.now());
    expiry=setTimeout(()=>schedule(), Math.min(60000,...times.map(t=>Math.max(40,t-Date.now()+10))));
  }
  function dismissDialog() { if($('#r13-dialog').open) $('#r13-dialog').close(); dialogCard=null; $('#r13-dialog-body').replaceChildren(); }
  function invalidate() {
    generation++; security++; proofTurn++; clearTimeout(expiry); byRoom.clear(); globalRows=[]; approved=null; globalReady=false; readError=false;
    for (const selector of ['#r13-board-meta','#r13-board-tabs','#r13-board-hint','#r13-board-list']) setHtml($(selector),'');
    dismissDialog(); clearPreview(); paint(); schedule(null,0);
  }
  function dropHint() { approved=null; proofTurn++; drawBar(); drawBoard(); }
  function conversation() {
    const id=current()?.key;
    if(id!==lastKey) { index=0; lastKey=id; if(!board && approved && approved.scope!==(currentGroup()||'')) dropHint(); clearPreview(); }
    drawBar();
  }
  function showBoard(on) {
    board=on; $('#r13-workbench').hidden=!on; $('#r13-work-button').setAttribute('aria-pressed',String(on));
    if(!on) { clearPreview(); return; }
    later=false; index=0; if(approved?.scope!=='global') dropHint(); clearPreview(); drawBoard(); drawBar(); schedule(null,0);
    $('#r13-board-title').focus({preventScroll:true});
  }
  async function proof(token,fill=false) {
    if(!token) return;
    const serial=++proofTurn, fence=security;
    try {
      const c=token.card, query=new URLSearchParams({roomId:c.roomId,expectedVersion:c.workVersion,authorityRevision:token.revision});
      const result=await api('GET',path(token.scope,c.roomId)+'/'+encodeURIComponent(c.id)+'/draft?'+query);
      if(serial!==proofTurn || fence!==security || approved!==token) return;
      if(!result.draft) return dropHint();
      token.ready=true; drawBar(); drawBoard();
      if(fill) {
        const text=result.draft;
        if(!board && currentGroup()!==c.roomId) return;
        if(board) {
          // 由群自身入口完成最终核验，合法导航期间保留这次点击的令牌。
          token.scope=c.roomId; token.ready=false; await openGroup(c.roomId);
        }
        if(serial===proofTurn && approved===token && fence===security && currentGroup()===c.roomId && !current().room.archivedAt) {
          // 导航期间可能改版；落进群草稿前再次校验该入口。
          const fresh=await api('GET',path(c.roomId,c.roomId)+'/'+encodeURIComponent(c.id)+'/draft?'+query);
          if(serial===proofTurn && approved===token && fence===security && currentGroup()===c.roomId && fresh.draft===text) insertDraft(text);
        }
        if(serial===proofTurn && approved===token) dropHint();
      }
    } catch { if(serial===proofTurn) dropHint(); }
  }
  function changed(id) { changeEpoch++; if(approved && (!id || id===approved.card.roomId)) { approved.ready=false; drawBar(); drawBoard(); void proof(approved); } schedule(id); }
  function openDialog(c,scope,mode) {
    dialogCard={c,scope,mode};
    $('#r13-dialog-title').textContent=mode==='snooze'?tr('稍后提醒'):tr('建议话术');
    const body=$('#r13-dialog-body');
    if(mode==='snooze') {
      body.innerHTML='<label>'+esc(tr('提醒时间'))+' <select id="r13-delay">'+[[30,tr('30 分钟后')],[120,tr('2 小时后')],[1440,tr('24 小时后')]].map(([n,s])=>'<option value="'+n+'">'+esc(s)+'</option>').join('')+'</select></label>'+btn(tr('确认稍后'),'data-confirm-later','allow');
    } else { body.innerHTML='<textarea aria-label="'+esc(tr('建议话术'))+'"></textarea>'; body.firstChild.value=c.suggestedReply||''; }
    $('#r13-dialog').showModal();
  }
  async function localAction(c,scope,op,fence) {
    const revision=changeEpoch;
    const inScope=()=>scope==='global'?board:currentGroup()===c.roomId;
    const data=await api('GET',path(scope,c.roomId)+'?roomId='+encodeURIComponent(c.roomId));
    if(fence!==security || revision!==changeEpoch || !inScope() || !(data.todos||[]).some(r=>same(r,c)&&r.allowedActions.includes(op))) return changed(c.roomId);
    if(op==='jump') { await openGroup(c.roomId); if(fence===security && currentGroup()===c.roomId) await jumpWork(c.workId,c.workVersion); return; }
    const pub=await api('GET',path(c.roomId,c.roomId));
    if(fence!==security || revision!==changeEpoch || !inScope()) return;
    const visible=pub.todos?.find(r=>same(r,c)&&r.allowedActions.includes('prefill'));
    if(!visible || rooms().find(r=>r.id===c.roomId)?.archivedAt) { openDialog(c,scope,'draft'); return; }
    await openGroup(c.roomId);
    if(fence!==security || revision!==changeEpoch || currentGroup()!==c.roomId) return;
    const fresh=await api('GET',path(c.roomId,c.roomId));
    const valid=fresh.todos?.find(r=>same(r,visible) && r.allowedActions.includes('prefill'));
    if(valid && fence===security && revision===changeEpoch && currentGroup()===c.roomId) insertDraft(valid.suggestedReply);
  }
  async function act(c, scope, op, until) {
    if(writes.has(c.id) || !policy[c.kind]?.includes(['allow','deny'].includes(op)?'resolve':op) ||
       !c.allowedActions.includes(['allow','deny'].includes(op)?'resolve':op)) return;
    if(op==='snooze' && !until) return openDialog(c,scope,op);
    const fence=security;
    try {
      if(op==='jump'||op==='prefill') return await localAction(c,scope,op,fence);
      const decide=op==='allow'||op==='deny';
      if(decide && !c.options.includes(op)) return;
      writes.add(c.id); dropHint(); drawBar(); drawBoard();
      const r=await api('POST',path(scope,c.roomId)+'/'+encodeURIComponent(c.id)+'/'+(decide?'resolve':op),
        {roomId:c.roomId,expectedVersion:c.workVersion,authorityRevision:c.authorityRevision,...(decide && {decision:op}),...(until && {snoozedUntil:until})});
      if(fence!==security) return;
      if(op==='allow' && (scope==='global'?board:currentGroup()===c.roomId)) {
        approved={card:c,scope,revision:r.authorityRevision,ready:false}; void proof(approved);
      }
      schedule(c.roomId,0);
    } catch(e) {
      if(e.status===403) invalidate(); else schedule(c.roomId,0);
      toast(e.status===409?tr('事项已变化，请按最新状态重新决定。'):e.message);
    } finally { writes.delete(c.id); drawBar(); drawBoard(); }
  }
  $('#r13-work-button').onclick=()=>board?closeBoard():openBoard();
  $('#r13-board-back').onclick=closeBoard;
  $('#r13-dialog').addEventListener('close',()=>{dialogCard=null;$('#r13-dialog-body').replaceChildren();});
  $('#r13-dialog-close').onclick=dismissDialog;
  document.addEventListener('click', e=>{
    const b=e.target.closest('button'); if(!b) { if(!e.target.closest('#r13-preview')) clearPreview(); return; }
    if(b.dataset.todoRoom) { e.stopPropagation(); preview=b.dataset.todoRoom; clearTimeout(previewTimer); drawPreview(); return; }
    if(b.hasAttribute('data-visit')) { const id=b.dataset.visit; clearPreview(); void openGroup(id); return; }
    if(b.hasAttribute('data-inbox-retry')) return schedule(null,0);
    if(b.hasAttribute('data-board-tab')) { later=b.dataset.boardTab==='1'; drawBoard(); return; }
    if(b.hasAttribute('data-r13-draft')) { if(approved?.ready) void proof(approved,true); return; }
    if(b.hasAttribute('data-turn')) { const n=visibleRoom(currentGroup()).filter(c=>c.kind==='needs_you' && c.allowedActions.length).length; if(n) index=(index+Number(b.dataset.turn)+n)%n; drawBar(); return; }
    if(b.hasAttribute('data-confirm-later') && dialogCard?.mode==='snooze') {
      const {c,scope}=dialogCard, minutes=Number($('#r13-delay').value); dismissDialog(); void act(c,scope,'snooze',Date.now()+minutes*60000); return;
    }
    if(b.dataset.r13Op) {
      const c=rows(b.dataset.scope).find(c=>c.id===b.dataset.card && String(c.workVersion)===b.dataset.v && String(c.authorityRevision)===b.dataset.r);
      if(c) void act(c,b.dataset.scope,b.dataset.r13Op);
    }
  });
  const side=$('#conv-list'), pop=$('#r13-preview');
  function hover(e) { const id=e.target.closest('[data-todo-room]')?.dataset.todoRoom || e.target.closest('li[data-key^="g:"]')?.dataset.key.slice(2);
    if(e.pointerType==='touch') return;
    if(id && visibleRoom(id).length) {
      clearTimeout(previewTimer);
      const show=()=>{preview=id;drawPreview();};
      if(e.type==='focusin' || e.target.closest('[data-todo-room]')) show(); else previewTimer=setTimeout(show,200);
    } }
  for(const t of ['pointerover','focusin']) side.addEventListener(t,hover);
  function leave(e) { if(e.relatedTarget && (pop.contains(e.relatedTarget)||e.target.closest('li')?.contains(e.relatedTarget))) return; clearTimeout(previewTimer); previewTimer=setTimeout(()=>clearPreview(),160); }
  for(const t of ['pointerout','focusout']) side.addEventListener(t,leave);
  pop.onpointerenter=pop.onfocusin=()=>clearTimeout(previewTimer); pop.onpointerleave=pop.onfocusout=leave;
  document.addEventListener('keydown',e=>{if(e.key==='Escape' && preview) { clearPreview(true); e.stopPropagation(); }});
  return { indicator, showBoard, conversation, changed, invalidate, schedule, board:()=>board };
}
