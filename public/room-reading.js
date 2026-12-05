// 群资料与段落批注共享当前会话的生命周期，不把私聊草稿写入全局搜索或本地存储。
function ClawRoomReading({ api, tr, esc, current, convTag, jump, toast, updateSend, name, icon }) {
  const $ = s => document.querySelector(s),
    id = s => document.getElementById(s);
  const drawer = () => id('r14-drawer'),
    flat = s =>
      String(s || '')
        .replace(/\s+/gu, ' ')
        .trim();
  const drafts = new Map();
  let key = null,
    tab = 'works',
    data = null,
    generation = 0,
    selectionGen = 0,
    selection = null,
    notes = [],
    editing = null,
    expanded = false,
    previewGen = 0,
    objectURL = null;
  const group = c => !!c && !c.dm && !c.room.archivedAt && !c.room.archivedJoint && c.room.members.length > 1;
  const route = (c, sub) => '/api/rooms/' + encodeURIComponent(c.roomId) + '/' + sub;
  const available = c => !!c && !c.room.archivedAt && !c.room.archivedJoint;
  function closePreview() {
    previewGen++;
    const dlg = id('r14-preview');
    if (dlg.open) dlg.close();
    dlg.querySelector('strong').textContent = '';
    dlg.querySelector('.r14-preview-body').replaceChildren();
    if (objectURL) URL.revokeObjectURL(objectURL);
    objectURL = null;
  }
  function hideSelection() {
    selection = null;
    selectionGen++;
    id('r14-quote').hidden = true;
  }
  function closeDrawer(focus = false) {
    drawer().hidden = true;
    id('btn-drawer').setAttribute('aria-expanded', 'false');
    id('r14-content').replaceChildren();
    generation++;
    data = null;
    if (focus) id('btn-drawer').focus();
  }
  function conversation(c) {
    id('btn-drawer').hidden = !group(c);
    if ((c?.key || null) !== key || !available(c)) {
      if (key && notes.length)
        drafts.set(
          key,
          notes.map(({ quote, ...n }) => ({ ...n }))
        );
      const token = ++validation;
      key = c?.key || null;
      closeDrawer();
      closePreview();
      hideSelection();
      notes = [];
      editing = null;
      expanded = false;
      renderNotes();
      if (available(c) && drafts.has(key)) {
        const saved = drafts.get(key);
        drafts.delete(key);
        restore(c, saved, token);
      }
    }
  }
  function renderDrawer() {
    id('r14-room').textContent = current()?.room.name || '';
    for (const t of ['works', 'files']) {
      const b = id('r14-' + t);
      b.setAttribute('aria-selected', String(t === tab));
      b.tabIndex = t === tab ? 0 : -1;
    }
    const content = id('r14-content');
    content.setAttribute('aria-labelledby', 'r14-' + tab);
    const empty = t => '<div class="r14-empty">' + esc(t) + '</div>';
    if (!data) {
      content.innerHTML = empty(tr('正在读取…'));
      return;
    }
    if (data.error) {
      content.innerHTML = empty(data.error);
      return;
    }
    const jumpButton = n =>
      Number.isInteger(n)
        ? '<button class="r14-link" data-r14-jump="' + n + '">' + tr('定位原消息') + ' ↗</button>'
        : '';
    if (tab === 'works') {
      content.innerHTML =
        data.works
          .map(
            w =>
              '<article class="r14-work"><div class="r14-meta"><span>v' +
              w.version +
              '</span><span>' +
              esc(w.stage === 'accepted' ? tr('已验收') : w.stage === 'hold' ? tr('待放行') : tr('进行中')) +
              '</span></div><h3>' +
              esc(w.title) +
              '</h3><div class="r14-perms">' +
              w.permissions
                .map(
                  p =>
                    '<span data-effect="' +
                    esc(p.effect) +
                    '">' +
                    esc(p.label) +
                    ' · ' +
                    esc(p.state) +
                    '</span>'
                )
                .join('') +
              '</div>' +
              jumpButton(w.seq) +
              (w.history?.length
                ? '<div class="r14-history">' +
                  w.history.map(h => '<span>v' + h.version + '</span>' + jumpButton(h.seq)).join('') +
                  '</div>'
                : '') +
              '</article>'
          )
          .join('') || empty(tr('暂无公开事项'));
      return;
    }
    const section = (title, arr, final) =>
      '<section class="r14-section"><h3>' +
      esc(title) +
      ' <small>' +
      arr.length +
      '</small></h3>' +
      (arr.length
        ? arr
            .map(f => {
              const u = route(current(), 'drawer/' + f.id + '/preview'),
                image = f.verified && f.media === 'image';
              return (
                '<article class="r14-file"><div class="r14-file-row"><div class="r14-file-icon">' +
                (image ? '<img alt="" loading="lazy" src="' + esc(u) + '">' : icon('file', 20)) +
                '</div><div><strong title="' +
                esc(f.name) +
                '">' +
                esc(f.name) +
                '</strong><small>v' +
                f.workVersion +
                ' · ' +
                esc(
                  !f.verified
                    ? tr('原件待核验')
                    : f.kind === 'old'
                      ? tr('历史版本')
                      : final
                        ? tr('已核验')
                        : tr('过程稿')
                ) +
                '</small></div></div><div class="r14-file-actions">' +
                (f.verified
                  ? '<button class="r14-link" data-r14-preview="' + f.id + '">' + tr('预览') + '</button>'
                  : jumpButton(f.seq)) +
                (final
                  ? '<button class="r14-send" data-r14-wechat="' +
                    f.id +
                    '" ' +
                    (!f.canSend ? 'disabled title="' + esc(f.reason) + '"' : '') +
                    '>' +
                    tr('发微信') +
                    '</button>'
                  : '') +
                '</div>' +
                (final && f.reason ? '<small class="r14-reason">' + esc(f.reason) + '</small>' : '') +
                '</article>'
              );
            })
            .join('')
        : empty(final ? tr('暂无已核验终稿') : tr('暂无过程稿或旧版'))) +
      '</section>';
    content.innerHTML =
      section(
        tr('当前已核验终稿'),
        data.artifacts.filter(f => f.kind === 'final'),
        true
      ) +
      section(
        tr('过程稿与旧版'),
        data.artifacts.filter(f => f.kind !== 'final'),
        false
      );
  }
  async function refresh(clear = false) {
    const c = current();
    if (!group(c) || drawer().hidden) return;
    const gen = ++generation;
    if (clear) {
      data = null;
      renderDrawer();
    }
    try {
      const value = await api('GET', route(c, 'drawer'));
      if (gen !== generation || key !== c.key) return;
      data = value;
    } catch (e) {
      if (gen !== generation) return;
      data = { error: e.message };
    }
    renderDrawer();
  }
  function pick(t) {
    tab = t;
    renderDrawer();
  }
  async function preview(f) {
    closePreview();
    const dlg = id('r14-preview'),
      c = current(),
      gen = previewGen,
      body = dlg.querySelector('.r14-preview-body');
    dlg.querySelector('strong').textContent = f.name;
    dlg.showModal();
    body.textContent = tr('正在读取…');
    try {
      const r = await fetch(route(c, 'drawer/' + f.id + '/preview'), { cache: 'no-store' });
      if (!r.ok) throw Error(tr('该原件已变化或不可见'));
      const type = r.headers.get('Content-Type') || '',
        blob = await r.blob();
      if (gen !== previewGen || key !== c.key || !dlg.open) return;
      let el;
      if (type.startsWith('image/')) {
        el = new Image();
        el.alt = f.name;
        objectURL = URL.createObjectURL(blob);
        el.src = objectURL;
      } else if (type.startsWith('video/') || type.startsWith('audio/')) {
        el = document.createElement(type.split('/')[0]);
        el.controls = true;
        el.preload = 'metadata';
        objectURL = URL.createObjectURL(blob);
        el.src = objectURL;
      } else if (type.startsWith('text/plain')) {
        el = document.createElement('pre');
        el.textContent = await blob.text();
      } else if (type === 'application/pdf') {
        el = document.createElement('iframe');
        el.setAttribute('sandbox', '');
        el.title = f.name;
        objectURL = URL.createObjectURL(blob);
        el.src = objectURL;
      } else {
        el = document.createElement('p');
        el.textContent = tr('此格式暂不支持内嵌预览');
      }
      if (gen === previewGen && dlg.open) body.replaceChildren(el);
    } catch (e) {
      if (gen === previewGen) body.textContent = e.message;
    }
  }
  function renderNotes() {
    const host = id('r14-notes');
    host.hidden = !notes.length;
    const compact = matchMedia('(max-width:420px)').matches,
      shown = compact && !expanded ? notes.slice(0, 2) : notes;
    host.innerHTML =
      '<div class="r14-chip-row">' +
      shown
        .map(
          n =>
            '<div class="r14-chip"><button data-r14-edit="' +
            n.id +
            '" title="' +
            esc(n.quote) +
            '" aria-expanded="' +
            (editing === n.id) +
            '">' +
            icon('edit', 13) +
            '<b>' +
            esc(name(n.from)) +
            ' · ¶' +
            (n.block + 1) +
            '</b><span>' +
            esc(n.quote) +
            '</span></button><button data-r14-remove="' +
            n.id +
            '" aria-label="' +
            esc(tr('删除批注')) +
            '">×</button></div>'
        )
        .join('') +
      (shown.length < notes.length
        ? '<button class="r14-more" data-r14-more>+' + (notes.length - shown.length) + '</button>'
        : '') +
      '</div>';
    const n = notes.find(n => n.id === editing);
    if (n) {
      const editor = document.createElement('div');
      editor.className = 'r14-editor';
      editor.innerHTML =
        '<blockquote>' +
        esc(n.quote) +
        '</blockquote><input maxlength="800" aria-label="' +
        esc(tr('批注意见')) +
        '" placeholder="' +
        esc(tr('写下这段需要怎么改')) +
        '"><button class="r14-link" data-r14-done>' +
        tr('完成') +
        '</button>';
      const input = editor.querySelector('input');
      input.value = n.instruction;
      input.oninput = () => {
        n.instruction = input.value;
        updateSend();
      };
      input.onkeydown = e => {
        if (!e.isComposing && ['Enter', 'Escape'].includes(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          editing = null;
          renderNotes();
          id('input').focus();
        }
      };
      host.append(editor);
    }
  }
  function selectRange() {
    const c = current(),
      sel = getSelection(),
      btn = id('r14-quote');
    if (!available(c) || !sel?.rangeCount || sel.isCollapsed) return hideSelection();
    const r = sel.getRangeAt(0),
      element = node => (node.nodeType === 1 ? node : node.parentElement);
    const prose = element(r.startContainer)?.closest('[data-annotation-prose]');
    if (
      !prose ||
      prose !== element(r.endContainer)?.closest('[data-annotation-prose]') ||
      !flat(r.toString())
    )
      return hideSelection();
    const rect = r.getBoundingClientRect(),
      scroll = id('scroller').getBoundingClientRect(),
      top = Math.max(scroll.top, rect.top);
    if (rect.bottom < scroll.top || rect.top > scroll.bottom) return hideSelection();
    selection = { c, seq: Number(prose.closest('[data-seq]').dataset.seq), r: r.cloneRange(), prose };
    btn.hidden = false;
    btn.style.left = Math.max(8, Math.min(innerWidth - btn.offsetWidth - 8, rect.left)) + 'px';
    btn.style.top = Math.max(9, top - btn.offsetHeight - 7) + 'px';
  }
  function textOf(fragment) {
    fragment.querySelectorAll('[data-copy-block]').forEach(el => el.remove());
    fragment.querySelectorAll('br').forEach(el => el.replaceWith(' '));
    fragment.querySelectorAll('li,p,td,th').forEach(el => el.append(' '));
    return flat(fragment.textContent);
  }
  async function addSelection() {
    const saved = selection;
    if (!saved) return;
    const { c, seq, r, prose } = saved,
      gen = ++selectionGen;
    try {
      const src = await api(
        'GET',
        route(c, 'annotation-anchor?' + new URLSearchParams({ conv: convTag(c), seq }))
      );
      if (gen !== selectionGen || key !== c.key || !prose.isConnected) return;
      const chosen = [];
      for (const [block, el] of [...prose.children].entries()) {
        if (!r.intersectsNode(el)) continue;
        const sub = document.createRange();
        sub.selectNodeContents(el);
        if (sub.compareBoundaryPoints(Range.START_TO_START, r) < 0)
          sub.setStart(r.startContainer, r.startOffset);
        if (sub.compareBoundaryPoints(Range.END_TO_END, r) > 0) sub.setEnd(r.endContainer, r.endOffset);
        const quote = textOf(sub.cloneContents());
        if (!quote) continue;
        const before = document.createRange();
        before.selectNodeContents(el);
        before.setEnd(sub.startContainer, sub.startOffset);
        const line = src.blocks[block] || '',
          prefix = textOf(before.cloneContents());
        if (!line.startsWith(prefix)) throw Error(tr('原段已变化或不可见，请重新选择'));
        let start = prefix.length;
        if (line[start] === ' ' && !quote.startsWith(' ')) start++;
        if (line.slice(start, start + quote.length) !== quote || quote.length > 2400)
          throw Error(tr('原段已变化或不可见，请重新选择'));
        if (!notes.some(n => n.seq === seq && n.block === block && n.start === start && n.quote === quote))
          chosen.push({
            id: ++addSelection.serial,
            roomId: c.roomId,
            conv: convTag(c),
            from: src.from,
            seq,
            revision: src.revision,
            block,
            start,
            end: start + quote.length,
            quote,
            instruction: '',
          });
      }
      if (notes.length + chosen.length > 12) throw Error(tr('每次可带 1 至 12 段批注'));
      notes.push(...chosen);
      hideSelection();
      getSelection()?.removeAllRanges();
      editing = chosen[0]?.id || null;
      renderNotes();
      updateSend();
      id('r14-notes').querySelector('input')?.focus();
    } catch (e) {
      hideSelection();
      toast(e.message);
    }
  }
  addSelection.serial = 0;
  async function restore(c, saved, token) {
    const rows = await Promise.all(
      saved.map(async n => {
        try {
          const src = await api(
            'GET',
            route(c, 'annotation-anchor?' + new URLSearchParams({ conv: n.conv, seq: n.seq }))
          );
          return src.revision === n.revision
            ? { ...n, quote: src.blocks[n.block].slice(n.start, n.end) }
            : null;
        } catch {
          return null;
        }
      })
    );
    if (c.key !== key || token !== validation) return;
    notes = [...rows.filter(Boolean), ...notes];
    renderNotes();
    updateSend();
    if (rows.includes(null)) toast(tr('原段已变化或不可见，请重新选择'));
  }
  function event(e) {
    if (e.type === 'cleared')
      for (const [k, refs] of drafts) if (refs.some(n => n.roomId === e.roomId)) drafts.delete(k);
    const here = current(),
      same = !e.roomId || e.roomId === here?.roomId;
    const next = e.type === 'rooms' && e.rooms?.find(r => r.id === here?.roomId);
    const boundary =
      e.type === 'rooms' &&
      here &&
      (!next ||
        !!next.archivedAt !== !!here.room.archivedAt ||
        !!next.archivedJoint !== !!here.room.archivedJoint ||
        JSON.stringify(next.members) !== JSON.stringify(here.room.members));
    if (e.accessChanged || boundary || (same && ['cleared', 'message-edited'].includes(e.type))) {
      hideSelection();
      closePreview();
      const token = ++validation;
      if (notes.length) {
        const old = notes;
        notes = [];
        editing = null;
        renderNotes();
        updateSend();
        if (e.type !== 'cleared' && here && (!boundary || (next && !next.archivedAt && !next.archivedJoint)))
          restore(here, old, token);
      }
      refresh(true);
    } else if (same && ['task-plan', 'room-artifacts', 'wechat', 'manager-bot'].includes(e.type)) refresh();
  }
  let validation = 0;
  function bind() {
    id('btn-drawer').onclick = () => {
      if (!drawer().hidden) return closeDrawer(true);
      if (!group(current())) return;
      drawer().hidden = false;
      id('btn-drawer').setAttribute('aria-expanded', 'true');
      refresh(true);
      id('r14-' + tab).focus();
    };
    id('r14-close').onclick = () => closeDrawer(true);
    for (const t of ['works', 'files']) {
      const b = id('r14-' + t);
      b.onclick = () => pick(t);
      b.onkeydown = e => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault();
          pick(t === 'works' ? 'files' : 'works');
          id('r14-' + tab).focus();
        }
      };
    }
    id('r14-content').onclick = async e => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.r14Jump != null) {
        if (matchMedia('(max-width:960px)').matches) closeDrawer();
        await jump(Number(b.dataset.r14Jump));
        return;
      }
      const f = data?.artifacts?.find(x => x.id === (b.dataset.r14Preview || b.dataset.r14Wechat));
      if (!f) return;
      if (b.dataset.r14Preview) return preview(f);
      const c = current();
      b.disabled = true;
      try {
        await api('POST', route(c, 'drawer/' + f.id + '/wechat'), {
          expectedVersion: f.workVersion,
          authorityRevision: f.authorityRevision,
        });
        toast(tr('已发送'));
      } catch (err) {
        toast(err.message);
      }
      if (key === c.key) refresh(true);
    };
    id('r14-preview').querySelector('button').onclick = closePreview;
    id('r14-preview').addEventListener('cancel', e => {
      e.preventDefault();
      closePreview();
    });
    id('r14-preview').addEventListener('click', e => {
      if (e.target === id('r14-preview')) closePreview();
    });
    document.addEventListener('keydown', e => {
      if (
        e.key === 'Escape' &&
        !document.querySelector('dialog[open]') &&
        !drawer().hidden &&
        !e.defaultPrevented
      ) {
        e.preventDefault();
        closeDrawer(true);
      }
    });
    document.addEventListener('selectionchange', () => {
      if (!id('r14-quote').matches(':active')) selectRange();
    });
    id('scroller').addEventListener('scroll', hideSelection, { passive: true });
    id('r14-quote').onpointerdown = e => e.preventDefault();
    id('r14-quote').onclick = addSelection;
    id('r14-notes').onclick = e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-r14-more')) expanded = true;
      else if (b.hasAttribute('data-r14-done')) editing = null;
      else if (b.dataset.r14Edit)
        editing = editing === Number(b.dataset.r14Edit) ? null : Number(b.dataset.r14Edit);
      else if (b.dataset.r14Remove) {
        notes = notes.filter(n => n.id !== Number(b.dataset.r14Remove));
        if (editing === Number(b.dataset.r14Remove)) editing = null;
      }
      renderNotes();
      updateSend();
      if (b.dataset.r14Edit) id('r14-notes').querySelector('input')?.focus();
    };
    matchMedia('(max-width:420px)').addEventListener('change', renderNotes);
  }
  return {
    bind,
    conversation,
    event,
    take: () => notes.map(({ id, ...n }) => ({ ...n })),
    ready: () => notes.length > 0 && notes.every(n => n.instruction.trim()),
    sent: (k, refs) => {
      if (!refs.length) return;
      const keep = n =>
        !refs.some(
          r =>
            r.revision === n.revision &&
            r.seq === n.seq &&
            r.block === n.block &&
            r.start === n.start &&
            r.instruction === n.instruction
        );
      if (k !== key) {
        if (drafts.has(k)) drafts.set(k, drafts.get(k).filter(keep));
        return;
      }
      notes = notes.filter(keep);
      editing = null;
      renderNotes();
      updateSend();
    },
  };
}
