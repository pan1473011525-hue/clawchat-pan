// 每个会话各自持有索引。正文仍按原有窗口分页；专题只取当前屏缺少的消息。
function bindRoomEvents({ api, current, redraw, pageHtml, renderAll, focusSeq, keepPosition, images }) {
  const titles = { all: tr('全部'), delivery: tr('交付结果'), review: tr('审核与驳回'), dispatch: tr('派单与决定') };
  const topics = { delivery: 'delivery', review_pass: 'review', review_changes: 'review', review_insufficient: 'review',
    dispatch_plan: 'dispatch', dispatch_make: 'dispatch', dispatch_review: 'dispatch', owner_decision: 'dispatch' };
  const solid = new Set(['review_changes', 'review_insufficient', 'needs_input', 'failed']);
  let key = null, epoch = 0, revision = null, through = -1, count = 0, selected = 'all', limit = 80;
  let pending = null, again = false, timer, fetchId = 0, filterLoading = false, error = false;
  let events = new Map();
  const records = new Map(), recent = new Map();
  let seqs = {};
  const $bar = document.getElementById('r13-filters'), box = document.getElementById('messages');
  const url = c => '/api/rooms/' + encodeURIComponent(c.roomId) + '/messages?conv=' + encodeURIComponent(c.dm ? 'd:' + c.dm : 'g');
  function bar() {
    const c = current();
    $bar.hidden = !c || !!c.dm;
    if ($bar.hidden) return;
    const size = k => k === 'all' ? count : seqs[k]?.length || 0;
    const choices = Object.entries(titles);
    setHtml($bar, '<div class="r13-tabs">' + choices.map(([k,t]) => '<button type="button" data-topic="'+k+'" aria-pressed="'+(k===selected)+'">'+esc(t)+' <small>'+size(k)+'</small></button>').join('')+
      '</div><select class="r13-topic-select" aria-label="'+esc(tr('筛选群消息'))+'">'+ choices.map(([k,t]) => '<option value="'+k+'"'+(k===selected?' selected':'')+'>'+esc(t)+' · '+size(k)+'</option>').join('')+'</select>');
  }
  function reset(c, preserve = false, saved = null) {
    const topic = preserve && key === c?.key ? selected : 'all';
    epoch++; fetchId++; pending = null; again = filterLoading = error = false; clearTimeout(timer);
    key = c?.key || null; selected = topic; limit = 80; revision = saved?.revision ?? null;
    through = saved?.through ?? -1; count = saved?.count || 0; events = saved?.events || new Map();
    records.clear(); seqs = saved?.seqs || {};
    bar(); if (key) schedule(0);
  }
  function eventOf(m) { return events.get(m.seq) || (m.seq <= through ? null : m.event); }
  function decoration(m) {
    const e = eventOf(m);
    if (!e) return { head: '', summary: '', classes: '' };
    const kind = e.kind, show = kind !== 'discussion' && !!e.label;
    const tag = show ? '<span class="r13-event '+(solid.has(kind)?'solid ':'')+'e-'+esc(kind)+'">'+esc(e.label)+'</span>' : '';
    const old = e.superseded ? '<span class="r13-old">'+esc(tr('旧版作废'))+'</span>' : '';
    return { head: tag + old, summary: e.summary ? '<blockquote class="r13-summary" title="'+esc(e.summary)+'">'+esc(e.summary)+'</blockquote>' : '',
      classes: (e.superseded?' r13-superseded':'') + (e.statusOnly?' r13-status':'') };
  }
  function schedule(delay = 45) {
    clearTimeout(timer);
    if (key) timer = setTimeout(refresh, delay);
  }
  function refresh() {
    if (pending) { again = true; return pending; }
    const generation = epoch;
    pending = readIndex().finally(() => {
      if (epoch !== generation) return;
      pending = null;
      if (again) { again = false; schedule(0); }
    });
    return pending;
  }
  async function readIndex() {
    const c = current();
    if (!c || c.key !== key) return;
    const generation = epoch;
    try {
      const res = await api('GET', url(c)+'&history=1&eventIndex=1&after='+through+(revision?'&eventRevision='+encodeURIComponent(revision):''));
      if (generation !== epoch || c.key !== current()?.key) return;
      const replace = revision === null || res.resetKeyNodes || res.resetHistory;
      if (replace) { events.clear(); records.clear(); fetchId++; filterLoading = false; count = 0; seqs = {}; }
      const delta = [...(res.keyNodes || []), ...(res.extraEvents || [])].sort((a,b) => a.seq-b.seq);
      for (const {seq,event} of delta) {
        if (events.has(seq)) continue;
        events.set(seq,event);
        const k = topics[event.kind];
        if (k) (seqs[k] ||= []).push(seq);
      }
      count += res.visibleCount || 0; through = res.through; revision = res.eventRevision; error = false;
      bar();
      if (selected !== 'all') await drawFilter();
      else if (replace) redraw();
    } catch { if (epoch === generation) { error = true; if (selected !== 'all') paintFiltered(); } }
  }
  function paintFiltered() {
    if (selected === 'all') return;
    const c = current();
    if (!c || c.key !== key) return;
    const ids = seqs[selected] || [], rows = ids.slice(-limit).map(id => records.get(id)).filter(Boolean);
    const earlier = ids.length > limit ? '<button type="button" class="load-earlier" data-topic-older>'+esc(tr('加载更早的消息'))+'</button>' : '';
    const empty = error ? '<button type="button" data-topic-retry>'+esc(tr('重新读取'))+'</button>' :
      filterLoading || !revision ? esc(tr('正在读取…')) : esc(tr('这个筛选下还没有消息'))+' <button type="button" data-topic="all">'+esc(tr('查看全部'))+'</button>';
    box.innerHTML = earlier + (rows.length ? pageHtml(c, rows) : '<div class="r13-empty">'+empty+'</div>');
  }
  async function drawFilter() {
    const c = current(), topic = selected;
    if (!c || topic === 'all') return;
    const token = ++fetchId, generation = epoch;
    const missing = (seqs[topic] || []).slice(-limit).filter(seq => !records.has(seq));
    filterLoading = true; error = false;
    if (!records.size) paintFiltered();
    try {
      for (let i=0; i<missing.length; i+=80) {
        const r = await api('GET',url(c)+'&eventSeqs='+missing.slice(i,i+80).join(','));
        if (generation !== epoch || token !== fetchId || c.key !== current()?.key) return;
        if (r.eventRevision !== revision) { schedule(0); return; }
        images?.(c.roomId,r.imageGroups || []);
        for (const m of r.messages) records.set(m.seq,m);
      }
    } catch { if (token === fetchId) error = true; }
    finally { if (token === fetchId && generation === epoch) { filterLoading = false; keepPosition(paintFiltered); } }
  }
  function choose(k) {
    if (!Object.hasOwn(titles,k) || !key) return;
    selected = k; limit = 80; fetchId++; bar();
    if (k === 'all') renderAll(); else void drawFilter();
  }
  $bar.addEventListener('click', e => { const b=e.target.closest('[data-topic]'); if(b) choose(b.dataset.topic); });
  $bar.addEventListener('change', e => { if(e.target.matches('select')) choose(e.target.value); });
  box.addEventListener('click', e => {
    if(e.target.closest('[data-topic-older]')) { limit += 80; void drawFilter(); }
    if(e.target.closest('[data-topic-retry]')) { schedule(0); }
    if(e.target.closest('[data-topic="all"]')) choose('all');
  });
  return { reset, schedule, decoration, paintFiltered, filtered: () => selected !== 'all',
    find: seq => records.get(seq), clearFilter: () => { if(selected !== 'all') choose('all'); },
    async jumpWork(id,version) {
      if (!id) return;
      const fence = epoch, conv = current()?.key;
      await (pending || refresh());
      if (fence !== epoch || conv !== current()?.key) return;
      const hits = [...events].filter(([,e]) => e.workId === id && e.workVersion === version && !e.superseded);
      if(hits.length) await focusSeq(hits.at(-1)[0]);
    },
    forget(roomId) {
      if(!roomId) { recent.clear(); return; }
      for(const k of recent.keys()) if(k.split(':')[1]===roomId) recent.delete(k);
    },
    conversation(c) {
      if((c?.key || null)===key) return;
      // 只保留最近八个会话的轻量索引，不缓存专题正文；撤权与清空会另行失效。
      if(key && revision) {
        recent.delete(key); recent.set(key,{revision,through,count,events,seqs});
        if(recent.size>8) recent.delete(recent.keys().next().value);
      }
      const saved=recent.get(c?.key); recent.delete(c?.key); reset(c,false,saved);
    }
  };
}
