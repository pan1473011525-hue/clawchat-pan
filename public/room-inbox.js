// 工作台和归档共用浮窗行为。浏览器会在 close() 时自动还原焦点，只清掉落回入口的那一处。
function bindBoardDialog(panel, trigger, closeButton, onClosed) {
  panel.querySelector('.r13-board-foot').textContent = tr('Esc 关闭');
  function finish() {
    if (panel.open || trigger.getAttribute('aria-expanded') !== 'true') return;
    trigger.setAttribute('aria-expanded', 'false');
    if (document.activeElement === trigger) trigger.blur();
    reportDragRegions();
    onClosed?.();
  }
  function close() {
    if (panel.open) panel.close();
    finish();
  }
  closeButton.onclick = close;
  panel.addEventListener('cancel', e => {
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  });
  panel.addEventListener('close', finish);
  // 两端都在遮罩上才关闭，避免从内容区拖选到外面时误关。
  const onBackdrop = e => {
    if (e.target !== panel) return false;
    const r = panel.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedBackdrop = false;
  panel.addEventListener('pointerdown', e => { pressedBackdrop = onBackdrop(e); });
  panel.addEventListener('click', e => {
    if (pressedBackdrop && onBackdrop(e)) close();
    pressedBackdrop = false;
  });
  function open() {
    trigger.setAttribute('aria-expanded', 'true');
    panel.showModal();
    panel.focus({ preventScroll: true });
    panel.querySelector('.r13-board-page').scrollTop = 0;
    reportDragRegions();
  }
  return { open, close };
}

// 群待办与总管跨群待办不能共用计数、权限或请求结果。写入以点击时所见的两项版本为准。
function bindRoomInbox({ api, current, rooms, openGroup, insertDraft, jumpWork }) {
  const byRoom = new Map();
  let globalRows = [], security = 0, changeEpoch = 0, generation = 0, timer, expiry, lastKey, index = 0, board = false, later = false;
  let preview = null, previewTimer, dialogCard = null, readError = false, globalReady = false, nextRoom = new Set();
  const writes = new Set(), approvals = new Map(), pendingHints = new Map();
  const name = { needs_you: tr('待我拍板'), recovery: tr('恢复待核对'), step: tr('步骤卡点') };
  const verbs = { allow: tr('批准'), deny: tr('拒绝'), snooze: tr('稍后'), jump: tr('跳到群'), prefill: tr('预填话术'),
    acknowledge: tr('已知悉'), dismiss: tr('忽略') };
  const policy = { needs_you: ['resolve','snooze'], recovery: ['jump','prefill','acknowledge'], step: ['jump','prefill','snooze','dismiss'] };
  const active = a => !a.snoozedUntil || a.snoozedUntil <= Date.now();
  const path = (scope,id) => scope === 'global' ? '/api/manager-bot/todos' : '/api/rooms/'+encodeURIComponent(id)+'/todos';
  const rows = scope => scope === 'global' ? globalRows : (byRoom.get(scope) || []);
  const currentGroup = () => { const c=current(); return c && !c.dm ? c.roomId : null; };
  const panel=$('#r13-workbench'), trigger=$('#r13-work-button');
  const dialog = bindBoardDialog(panel, trigger, $('#r13-board-close'), () => {
    board=false; boardVisit++;
    clearPreview();
    dropHint('global');
  });
  let boardVisit=0, conversationVisit=0;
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
    return approvals.get(scope)?.ready ? '<div class="r13-handoff" role="status">'+esc(tr('已放行许可'))+
      ' · '+btn(tr('填入外发指令'),'data-r13-draft data-scope="'+esc(scope)+'"','link')+'</div>' : '';
  }
  // 实时更新会替换旧按钮。只在它本来持有焦点时恢复，避免跳到另一张卡的批准键。
  function paintControls(el,html,fallback) {
    const old=document.activeElement, hadFocus=old && el.contains(old);
    setHtml(el,html);
    if(!hadFocus || old.isConnected) return;
    const attrs=['data-card','data-r13-op','data-board-tab','data-turn','data-r13-draft'];
    const selector=attrs.filter(k=>old.hasAttribute(k)).map(k=>'['+k+'="'+CSS.escape(old.getAttribute(k))+'"]').join('');
    const replacement=selector && el.querySelector('button:not(:disabled)'+selector);
    (replacement || fallback()).focus({preventScroll:true});
  }
  function drawBar() {
    const el=$('#r13-approval'), id=currentGroup(), list=id?visibleRoom(id).filter(c=>c.kind==='needs_you' && c.allowedActions.length):[];
    index=Math.min(index,Math.max(0,list.length-1));
    const c=list[index], note=id?hint(id):'';
    if (!c && !note) {
      paintControls(el,'',()=>$('#scroller'));
      if(document.activeElement===el) $('#scroller').focus({preventScroll:true});
      el.hidden=true; return;
    }
    el.hidden=false;
    const pager=list.length>1?'<span class="r13-page-turn">'+btn('‹','data-turn="-1" aria-label="'+esc(tr('上一项'))+'"')+
      '<span>'+(index+1)+' / '+list.length+'</span>'+btn('›','data-turn="1" aria-label="'+esc(tr('下一项'))+'"')+'</span>':'';
    paintControls(el,(c?'<div class="r13-permit"><div class="r13-permit-text"><div class="r13-eyebrow">'+esc(name.needs_you)+
      (c.workVersion==null?'':' <small>v'+esc(String(c.workVersion))+'</small>')+pager+'</div><strong title="'+esc(c.title)+'">'+esc(c.title)+'</strong>'+
      '<small title="'+esc(c.why)+'">'+esc(c.why)+'</small></div><div class="r13-actions">'+actions(c,id)+'</div></div>':'')+note,()=>el);
  }
  function drawBoard() {
    const live=globalRows.filter(active), delayed=globalRows.filter(c=>!active(c)), badge=$('#r13-work-count');
    badge.textContent=String(live.length); badge.hidden=!live.length;
    if(!board) return;
    const list=later?delayed:live;
    const fallback=()=>panel;
    paintControls($('#r13-board-tabs'),[tr('待处理'),tr('已稍后')].map((s,i)=>btn(s+' '+(i?delayed:live).length,'data-board-tab="'+i+'" aria-pressed="'+(later===!!i)+'"')).join(''),fallback);
    paintControls($('#r13-board-hint'),hint('global'),fallback);
    const content=list.map(c=>'<article class="r13-inbox-row"><div><div class="r13-row-meta"><b data-kind="'+esc(c.kind)+'">'+esc(name[c.kind])+'</b><small>'+esc(meta(c))+'</small></div>'+
      '<h3>'+esc(c.title)+'</h3><p>'+esc(c.why)+'</p></div><div class="r13-actions">'+actions(c,'global')+'</div></article>').join('');
    paintControls($('#r13-board-list'),content || '<div class="r13-blank"><h3>'+esc(readError?tr('暂时无法读取待办'):!globalReady?tr('正在读取…'):later?tr('没有稍后的待办'):tr('暂无待处理事项'))+'</h3><p>'+esc(readError?tr('请重新读取当前权限下的待办。'):tr('有拍板、待核对的送达或步骤卡点时，会在这里出现。'))+'</p>'+(readError?btn(tr('重新读取'),'data-inbox-retry'):'')+'</div>',fallback);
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
    generation++; security++; approvals.clear(); pendingHints.clear(); clearTimeout(expiry); byRoom.clear(); globalRows=[]; globalReady=false; readError=false;
    for (const selector of ['#r13-board-tabs','#r13-board-hint','#r13-board-list']) setHtml($(selector),'');
    dismissDialog(); clearPreview(); paint(); schedule(null,0);
  }
  function dropHint(scope) { if(approvals.delete(scope)) { drawBar(); drawBoard(); } }
  function conversation() {
    const id=current()?.key;
    if(id!==lastKey) {
      conversationVisit++; index=0; lastKey=id;
      for(const scope of approvals.keys()) if(scope!==currentGroup() && !(board && scope==='global')) dropHint(scope);
      if(dialogCard) dismissDialog();
      clearPreview();
    }
    drawBar();
  }
  function showBoard(on) {
    if(board===on || (on && !isLocalHost())) return;
    if(!on) return dialog.close();
    board=true; boardVisit++;
    clearPreview();
    dialog.open();
    later=false; drawBoard(); schedule(null,0);
  }
  function visitGroup(id) {
    showBoard(false);
    const opening=openGroup(id), visit=boardVisit, chat=conversationVisit;
    return {opening, stillHere:()=>boardVisit===visit && conversationVisit===chat && currentGroup()===id};
  }
  async function proof(token,fill=false) {
    if(!token) return;
    const serial=++token.serial, fence=security, visit=boardVisit;
    const valid=()=>serial===token.serial && fence===security && approvals.get(token.scope)===token;
    try {
      const c=token.card, query=new URLSearchParams({roomId:c.roomId,expectedVersion:c.workVersion,authorityRevision:token.revision});
      const result=await api('GET',path(token.scope,c.roomId)+'/'+encodeURIComponent(c.id)+'/draft?'+query);
      if(!valid()) return;
      if(!result.draft) return dropHint(token.scope);
      token.ready=true; drawBar(); drawBoard();
      if(fill) {
        if(visit!==boardVisit) return;
        const text=result.draft;
        let stillHere=()=>boardVisit===visit && currentGroup()===c.roomId;
        if(token.scope==='global') {
          if(!board) return;
          // 由群自身入口完成最终核验，合法导航期间保留这次点击的令牌。
          approvals.delete(token.scope); pendingHints.delete(c.roomId);
          token.scope=c.roomId; token.ready=false; approvals.set(token.scope,token);
          const target=visitGroup(c.roomId); stillHere=target.stillHere; await target.opening;
        } else if(currentGroup()!==c.roomId) return;
        if(valid() && stillHere() && !current().room.archivedAt && !current().room.archivedJoint) {
          // 导航期间可能改版；落进群草稿前再次校验该入口。
          const fresh=await api('GET',path(c.roomId,c.roomId)+'/'+encodeURIComponent(c.id)+'/draft?'+query);
          if(valid() && stillHere() && !current().room.archivedAt && !current().room.archivedJoint && fresh.draft===text) insertDraft(text);
        }
        if(valid()) dropHint(token.scope);
      }
    } catch { if(valid()) dropHint(token.scope); }
  }
  function changed(id) {
    changeEpoch++;
    for(const token of approvals.values()) if(!id || id===token.card.roomId) { token.ready=false; void proof(token); }
    drawBar(); drawBoard(); schedule(id);
  }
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
    const revision=changeEpoch, visit=boardVisit, chat=conversationVisit;
    const inScope=()=>visit===boardVisit && (scope==='global'?board:chat===conversationVisit && currentGroup()===c.roomId);
    const data=await api('GET',path(scope,c.roomId)+'?roomId='+encodeURIComponent(c.roomId));
    if(fence!==security || revision!==changeEpoch || !inScope() || !(data.todos||[]).some(r=>same(r,c)&&r.allowedActions.includes(op))) return changed(c.roomId);
    if(op==='jump') { const target=visitGroup(c.roomId); await target.opening; if(fence===security && target.stillHere()) await jumpWork(c.workId,c.workVersion); return; }
    const pub=await api('GET',path(c.roomId,c.roomId));
    if(fence!==security || revision!==changeEpoch || !inScope()) return;
    const visible=pub.todos?.find(r=>same(r,c)&&r.allowedActions.includes('prefill'));
    const target=visitGroup(c.roomId);
    await target.opening;
    if(fence!==security || revision!==changeEpoch || !target.stillHere()) return;
    // 私有事项及归档群只在独立草稿窗展示。切群以后重新核对原入口权限。
    if(!visible || current().room.archivedAt || current().room.archivedJoint) {
      const checked=await api('GET',path(scope,c.roomId)+'?roomId='+encodeURIComponent(c.roomId));
      const card=checked.todos?.find(r=>same(r,c)&&r.allowedActions.includes('prefill'));
      if(card && fence===security && revision===changeEpoch && target.stillHere()) openDialog(card,scope,'draft');
      return;
    }
    const fresh=await api('GET',path(c.roomId,c.roomId));
    const valid=fresh.todos?.find(r=>same(r,visible) && r.allowedActions.includes('prefill'));
    if(valid && fence===security && revision===changeEpoch && target.stillHere() && !current().room.archivedAt && !current().room.archivedJoint) insertDraft(valid.suggestedReply);
  }
  async function act(c, scope, op, until) {
    if(writes.has(c.id) || !policy[c.kind]?.includes(['allow','deny'].includes(op)?'resolve':op) ||
       !c.allowedActions.includes(['allow','deny'].includes(op)?'resolve':op)) return;
    if(op==='snooze' && !until) return openDialog(c,scope,op);
    const fence=security, visit=boardVisit, chat=conversationVisit, intent=Symbol();
    try {
      if(op==='jump'||op==='prefill') return await localAction(c,scope,op,fence);
      const decide=op==='allow'||op==='deny';
      if(decide && !c.options.includes(op)) return;
      writes.add(c.id); pendingHints.set(scope,intent); dropHint(scope); drawBar(); drawBoard();
      const r=await api('POST',path(scope,c.roomId)+'/'+encodeURIComponent(c.id)+'/'+(decide?'resolve':op),
        {roomId:c.roomId,expectedVersion:c.workVersion,authorityRevision:c.authorityRevision,...(decide && {decision:op}),...(until && {snoozedUntil:until})});
      if(fence!==security) return;
      if(op==='allow' && pendingHints.get(scope)===intent && (scope==='global'?board && boardVisit===visit:conversationVisit===chat && currentGroup()===c.roomId)) {
        const token={card:c,scope,revision:r.authorityRevision,ready:false,serial:0}; approvals.set(scope,token); void proof(token);
      }
      schedule(c.roomId,0);
    } catch(e) {
      if(e.status===403) invalidate(); else schedule(c.roomId,0);
      toast(e.status===409?tr('事项已变化，请按最新状态重新决定。'):e.message);
    } finally { if(pendingHints.get(scope)===intent) pendingHints.delete(scope); writes.delete(c.id); drawBar(); drawBoard(); }
  }
  trigger.onclick=()=>showBoard(!board);
  $('#r13-dialog').addEventListener('close',()=>{dialogCard=null;$('#r13-dialog-body').replaceChildren();});
  $('#r13-dialog-close').onclick=dismissDialog;
  document.addEventListener('click', e=>{
    const b=e.target.closest('button'); if(!b) { if(!e.target.closest('#r13-preview')) clearPreview(); return; }
    if(b.dataset.todoRoom) { e.stopPropagation(); preview=b.dataset.todoRoom; clearTimeout(previewTimer); drawPreview(); return; }
    if(b.hasAttribute('data-visit')) { const id=b.dataset.visit; clearPreview(); void openGroup(id); return; }
    if(b.hasAttribute('data-inbox-retry')) return schedule(null,0);
    if(b.hasAttribute('data-board-tab')) { later=b.dataset.boardTab==='1'; drawBoard(); panel.querySelector('.r13-board-page').scrollTop=0; panel.querySelector('[data-board-tab="'+b.dataset.boardTab+'"]').focus({preventScroll:true}); return; }
    if(b.hasAttribute('data-r13-draft')) { const token=approvals.get(b.dataset.scope); if(token?.ready) void proof(token,true); return; }
    if(b.hasAttribute('data-turn')) { const n=visibleRoom(currentGroup()).filter(c=>c.kind==='needs_you' && c.allowedActions.length).length; if(n) index=(index+Number(b.dataset.turn)+n)%n; drawBar(); $('#r13-approval').querySelector('[data-turn="'+b.dataset.turn+'"]')?.focus({preventScroll:true}); return; }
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
    if(board || e.pointerType==='touch') return;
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
