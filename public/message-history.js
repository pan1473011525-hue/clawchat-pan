// 对话历史从服务器取轻量索引，点击后沿用聊天里的原消息跳转。
function bindMessageHistory({ root, scroller, messages, loadEntries, jump }) {
  const track = root.querySelector('.history-marks');
  const card = root.querySelector('.history-card');
  const heading = card.querySelector('.history-card-heading');
  const preview = card.querySelector('.history-preview');
  const rows = card.querySelector('.history-entries');
  const touch = matchMedia('(pointer: coarse)');
  let conversation = null;
  let grouped = false;
  let marks = new Map();
  let active = null;
  let tabStop = null;
  let cardMark = null;
  let expanded = false;
  let frame = 0;

  const keyOf = (entry) => grouped ? new Date(entry.ts).toDateString() : String(entry.seq);
  const summary = (entry) => plainSnippet(entry.text, 140) || (entry.image ? tr('[图片]') : tr('消息'));
  const label = ({ entries }) => grouped
    ? [fmtDate(new Date(entries[0].ts), true), tr('这天有 {n} 条发言', { n: entries.length })]
    : [fmtExact(entries[0].ts), summary(entries[0])];

  function positionCard() {
    if (!cardMark) return;
    const mark = cardMark.button.getBoundingClientRect();
    const center = mark.top + mark.height / 2 - root.getBoundingClientRect().top;
    const top = Math.max(0, Math.min(center - card.offsetHeight / 2, root.clientHeight - card.offsetHeight));
    card.style.top = `${top}px`;
  }

  function closeCard() {
    if (expanded) cardMark.button.setAttribute('aria-expanded', 'false');
    expanded = false;
    cardMark = null;
    card.hidden = true;
  }

  function showCard(mark, open = false) {
    if (cardMark === mark && expanded === open) return;
    closeCard();
    cardMark = mark;
    expanded = open;
    const [date, text] = label(mark);
    heading.textContent = date;
    preview.textContent = text;
    preview.hidden = open;
    rows.hidden = !open;
    card.classList.toggle('expanded', open);
    card.setAttribute('aria-hidden', String(!open));
    if (open) {
      mark.button.setAttribute('aria-expanded', 'true');
      rows.innerHTML = mark.entries.map((entry) => {
        const d = new Date(entry.ts);
        const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        return `<button type="button" class="history-entry" data-history-seq="${entry.seq}"><time>${hm}</time><span>${esc(summary(entry))}</span></button>`;
      }).join('');
      rows.scrollTop = 0;
    }
    card.hidden = false;
    positionCard();
  }

  function setTabStop(button) {
    if (tabStop) tabStop.tabIndex = -1;
    tabStop = button;
    button.tabIndex = 0;
  }

  // 取阅读位置之前的最后一条消息，再定位到它所属的用户发言。查找按顺序二分。
  function lastAtOrBefore(size, fits) {
    let first = 0;
    let end = size;
    while (first < end) {
      const mid = Math.floor((first + end) / 2);
      if (fits(mid)) first = mid + 1;
      else end = mid;
    }
    return Math.max(0, first - 1);
  }

  function updateActive() {
    if (root.hidden || !marks.size || !root.clientHeight) return;
    const entries = conversation.entries;
    const elements = messages.querySelectorAll('.msg[data-seq]');
    const view = root.getBoundingClientRect();
    const center = view.top + view.height / 2;
    const i = lastAtOrBefore(elements.length, (at) => elements[at].getBoundingClientRect().top <= center + 1);
    const seq = Number(elements[i]?.dataset.seq ?? entries.at(-1).seq);
    const entry = entries[lastAtOrBefore(entries.length, (at) => entries[at].seq <= seq)];
    const mark = marks.get(keyOf(entry));
    if (active !== mark) {
      active?.button.removeAttribute('aria-current');
      active = mark;
      active.button.setAttribute('aria-current', 'true');
    }
    if (expanded || track.contains(document.activeElement) || track.matches(':hover')) return;
    setTabStop(active.button);
    const bounds = track.getBoundingClientRect();
    const button = active.button.getBoundingClientRect();
    if (button.top < bounds.top) track.scrollTop += button.top - bounds.top;
    else if (button.bottom > bounds.bottom) track.scrollTop += button.bottom - bounds.bottom;
  }

  function scheduleActive() {
    if (frame || root.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      updateActive();
    });
  }

  function render(force = false) {
    const entries = conversation?.entries || [];
    root.hidden = entries.length < 2;
    if (root.hidden) {
      closeCard();
      marks.clear();
      track.replaceChildren();
      active = tabStop = null;
      return;
    }
    if (!root.clientHeight) return; // 手机留在聊天列表时等消息区显示后再按高度排。
    const markSize = parseFloat(getComputedStyle(root).getPropertyValue('--history-mark-size'));
    const needsGroups = touch.matches || entries.length * markSize > root.clientHeight;
    if (!force && marks.size && grouped === needsGroups) {
      positionCard();
      return;
    }
    const focused = track.contains(document.activeElement) ? document.activeElement.dataset.historyMark : null;
    const openKey = expanded ? cardMark.key : null;
    const focusedSeq = expanded ? document.activeElement.dataset.historySeq : null;
    const rowsScroll = rows.scrollTop;
    closeCard();
    grouped = needsGroups;
    marks = new Map();
    active = tabStop = null;
    for (const entry of entries) {
      const key = keyOf(entry);
      if (!marks.has(key)) marks.set(key, { key, entries: [] });
      marks.get(key).entries.push(entry);
    }
    const buttons = [];
    for (const mark of marks.values()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'history-mark';
      button.tabIndex = -1;
      button.dataset.historyMark = mark.key;
      button.setAttribute('aria-label', label(mark).join(' · '));
      if (grouped) {
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-controls', card.id);
      }
      mark.button = button;
      buttons.push(button);
    }
    track.replaceChildren(...buttons);
    setTabStop(buttons.at(-1));
    marks.get(focused)?.button.focus({ preventScroll: true });
    const savedDay = grouped && marks.get(openKey);
    if (savedDay) {
      showCard(savedDay, true);
      rows.scrollTop = rowsScroll;
      if (focusedSeq !== undefined && focusedSeq !== null) rows.querySelector(`[data-history-seq="${focusedSeq}"]`)?.focus({ preventScroll: true });
    }
    scheduleActive();
  }

  async function refresh() {
    const state = conversation;
    if (!state) return;
    const request = ++state.request;
    try {
      const more = await loadEntries(state.conv, state.entries.at(-1)?.seq);
      if (conversation !== state || request !== state.request || !more.length) return;
      state.entries = state.entries.concat(more);
      render(true);
    } catch {} // 索引读取失败时保留已有刻度，消息列表仍然可用。
  }

  function setConversation(conv, reset = false) {
    if (!reset && conv?.key === conversation?.conv.key) return;
    conversation = conv ? { conv, entries: [], request: 0 } : null;
    render(true);
    if (conversation) refresh();
  }

  function markAt(target) {
    return marks.get(target.closest('[data-history-mark]')?.dataset.historyMark);
  }

  track.addEventListener('pointerover', (e) => {
    const mark = markAt(e.target);
    if (mark && !expanded && e.pointerType !== 'touch') showCard(mark);
  });
  track.addEventListener('pointerleave', () => {
    if (!expanded) closeCard();
    scheduleActive();
  });
  track.addEventListener('focusin', (e) => {
    const mark = markAt(e.target);
    if (!mark) return;
    setTabStop(mark.button);
    if (!expanded) showCard(mark);
  });
  track.addEventListener('focusout', (e) => {
    if (!expanded && !track.contains(e.relatedTarget) && !track.matches(':hover')) closeCard();
  });
  track.addEventListener('scroll', positionCard, { passive: true });

  root.addEventListener('click', async (e) => {
    const mark = markAt(e.target);
    const row = e.target.closest('[data-history-seq]');
    if (!mark && !row) return;
    if (mark && grouped) {
      if (expanded && cardMark === mark) closeCard();
      else {
        showCard(mark, true);
        if (!e.detail) rows.querySelector('button')?.focus();
      }
      return;
    }
    closeCard();
    const message = await jump(row ? Number(row.dataset.historySeq) : mark.entries[0].seq);
    if (!e.detail && message?.isConnected) {
      message.tabIndex = -1;
      message.focus({ preventScroll: true });
    }
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && cardMark) {
      if (expanded) cardMark.button.focus({ preventScroll: true });
      closeCard();
    } else {
      const button = markAt(e.target)?.button;
      if (!button) return;
      const next = { ArrowUp: button.previousElementSibling, ArrowDown: button.nextElementSibling, Home: track.firstElementChild, End: track.lastElementChild }[e.key];
      if (!next) return;
      if (expanded) closeCard();
      next.focus();
    }
    e.preventDefault();
    e.stopPropagation();
  });
  root.addEventListener('focusout', (e) => {
    if (expanded && !root.contains(e.relatedTarget)) closeCard();
  });
  document.addEventListener('pointerdown', (e) => {
    if (expanded && !root.contains(e.target)) closeCard();
  });

  scroller.addEventListener('scroll', scheduleActive, { passive: true });
  const resize = new ResizeObserver((observations) => {
    if (observations.some(({ target }) => target === root)) render();
    scheduleActive();
  });
  resize.observe(root);
  resize.observe(messages);
  touch.addEventListener('change', () => render());
  return { setConversation, refresh };
}
