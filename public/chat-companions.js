// 伙伴的位置属于当前会话。模型状态由聊天的运行事件提供。
const ChatCompanions = (() => {
  const root = document.documentElement;
  const stage = document.getElementById('chat-companions');
  const board = stage.firstElementChild;
  const chatRoof = stage.parentElement;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const actors = new Map();
  const layouts = new Map();
  const floorHeight = CompanionSprites.size;
  const buttonWidth = floorHeight + 4;
  const spacing = buttonWidth + 4;
  const step = Math.round(floorHeight * 0.625);
  stage.style.setProperty('--companion-size', `${floorHeight}px`);
  const maxLayers = 5;
  const phrases = {
    resting: tr('休息中'),
    thinking: tr('思考中'),
    working: tr('工作中'),
    waiting: tr('等待确认'),
  };
  let scene = '';
  let drag;
  let frame = 0;
  let timer = 0;
  let innerWidth = 0;
  let maxX = 0;
  let pageParked = false;

  const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
  const visible = () => !pageParked && !document.hidden && !root.hasAttribute('data-window-hidden');
  const canPaint = () => visible() && !stage.hidden && stage.clientWidth > 0;

  function position(actor, moving = true) {
    let base = actor;
    let depth = 0;
    while (depth < maxLayers) {
      if (moving && base === drag?.actor && drag.moved) {
        return { x: drag.x, y: drag.y + depth * step, depth, moving: true };
      }
      const lower = actors.get(base.onto);
      if (!lower) break;
      depth++;
      base = lower;
    }
    return { x: base.slot, y: depth * step, depth, moving: false };
  }

  function layout() {
    const visibleWidth = stage.clientWidth;
    if (!visibleWidth) return;
    innerWidth = visibleWidth;
    const width = Math.max(visibleWidth, spacing * actors.size + 12);
    stage.classList.toggle('is-overflowing', width > visibleWidth);
    board.style.width = width + 'px';
    maxX = width - buttonWidth;
    let slot = maxX - 6 - spacing * (actors.size - 1);
    const grounded = [];
    for (const actor of actors.values()) {
      if (!actor.onto) grounded.push({ actor, x: actor.offset === null ? slot : actor.offset * maxX });
      slot += spacing;
    }
    // 保持拖放决定的左右顺序。缩窗或加成员后，依旧为每只落地的伙伴留出宽度。
    grounded.sort((a, b) => a.x - b.x || Number(a.actor.offset !== null) - Number(b.actor.offset !== null));
    let right = maxX;
    for (let i = grounded.length - 1; i >= 0; i--) {
      const { actor, x } = grounded[i];
      actor.slot = clamp(x, i * spacing, right);
      right = actor.slot - spacing;
    }
    placeActors();
  }

  function placeActors() {
    const overflowing = stage.classList.contains('is-overflowing');
    let highest = 0;
    for (const actor of actors.values()) {
      const spot = position(actor);
      const transform = 'translate3d(' + Math.round(spot.x) + 'px, ' + Math.round(-spot.y) + 'px, 0)';
      if (actor.el.style.transform !== transform) actor.el.style.transform = transform;
      actor.el.style.zIndex = String(spot.moving ? maxLayers + 1 + spot.depth : spot.depth + 1);
      actor.el.toggleAttribute('data-dragging', spot.moving);
      const settledY = spot.moving ? position(actor, false).y : spot.y;
      highest = Math.max(highest, spot.y, settledY);
    }
    if (drag?.moved && overflowing) highest = Math.max(highest, step * (maxLayers - 1));
    board.style.height = floorHeight + highest + 'px';
  }

  function releaseSprite(actor) {
    const canvas = actor.canvas;
    if (!canvas) return;
    for (const anim of canvas.getAnimations()) anim.cancel();
    canvas.width = canvas.height = 0;
    canvas.remove();
    actor.canvas = null;
    actor.lastPaint = '';
  }

  function release() {
    clearTimeout(timer);
    timer = 0;
    for (const actor of actors.values()) releaseSprite(actor);
  }

  function render() {
    clearTimeout(timer);
    timer = 0;
    if (!canPaint()) return release();
    const motion = !reducedMotion.matches;
    const beat = motion ? Math.floor(performance.now() / 225) % 4 : 0;
    let active = false;
    for (const actor of actors.values()) {
      const moving = actor.pose === 'working' || actor.pose === 'thinking';
      active ||= moving;
      const phase = moving ? beat : 0;
      const key = actor.kind + '/' + actor.pose + '/' + phase;
      if (key === actor.lastPaint) continue;
      if (!actor.canvas) {
        actor.canvas = document.createElement('canvas');
        actor.canvas.setAttribute('aria-hidden', 'true');
        actor.el.appendChild(actor.canvas);
      }
      if (CompanionSprites.paint(actor.canvas, actor.kind, actor.pose, phase)) actor.lastPaint = key;
    }
    if (active && motion) timer = setTimeout(render, 225);
  }

  function cancelDrag() {
    cancelAnimationFrame(frame);
    frame = 0;
    const last = drag;
    drag = null;
    if (last?.actor.el.hasPointerCapture(last.pointer)) last.actor.el.releasePointerCapture(last.pointer);
  }

  function sync() {
    stage.hidden = !visible() || !scene || !actors.size || !root.hasAttribute('data-background-companions');
    if (!canPaint()) {
      cancelDrag();
      return release();
    }
    layout();
    render();
  }

  function savePositions() {
    layouts.delete(scene);
    layouts.set(scene, new Map([...actors.values()].map(actor => [actor.id, { offset: actor.offset, onto: actor.onto }])));
    if (layouts.size > 24) layouts.delete(layouts.keys().next().value);
  }

  function carries(actor, other) {
    for (let level = 0; other && level < maxLayers; level++) {
      if (other === actor) return true;
      other = actors.get(other.onto);
    }
    return false;
  }

  function findSeat(actor, x, y, reach = step) {
    const others = [...actors.values()];
    const carried = others.filter(other => carries(actor, other));
    const base = position(actor, false).depth;
    const levels = Math.max(...carried.map(other => position(other, false).depth - base)) + 1;
    const supports = new Set(others.map(other => other.onto));
    let seat = null;
    let closest = Infinity;
    for (const other of others) {
      if (carried.includes(other) || supports.has(other.id)) continue;
      const target = position(other, false);
      if (target.depth + levels >= maxLayers) continue;
      const dx = Math.abs(x - target.x);
      const dy = Math.abs(y - target.y - step);
      const score = dx * 1.5 + dy;
      if (dx <= reach && dy <= step * 1.7 && score < closest) {
        closest = score;
        seat = other;
      }
    }
    return seat;
  }

  function ground(actor, desired) {
    const occupied = [...actors.values()]
      .filter(other => other !== actor && !other.onto)
      .map(other => position(other, false).x);
    const around = [desired, 0, maxX, ...occupied.flatMap(x => [x - spacing, x + spacing])];
    let best = clamp(desired, 0, maxX);
    let distance = Infinity;
    for (const x of around) {
      if (x < 0 || x > maxX || occupied.some(taken => Math.abs(taken - x) < buttonWidth - 2)) continue;
      if (Math.abs(x - desired) < distance) {
        best = x;
        distance = Math.abs(x - desired);
      }
    }
    actor.onto = null;
    actor.offset = maxX > 0 ? best / maxX : 0;
  }

  function nudge(actor) {
    if (!actor.canvas || reducedMotion.matches) return;
    for (const anim of actor.canvas.getAnimations()) anim.cancel();
    actor.canvas.animate([
      { transform: 'translateY(0)' },
      { transform: 'translateY(-6px)', offset: 0.4 },
      { transform: 'translateY(0)' },
    ], { duration: 250, easing: 'cubic-bezier(0.25, 0.5, 0.42, 1)' });
  }

  function createActor(info, saved) {
    const el = document.createElement('button');
    el.className = 'chat-companion';
    el.type = 'button';
    el.dataset.agent = info.id;
    board.appendChild(el);
    return { id: info.id, el, canvas: null, onto: saved?.onto ?? null, offset: saved?.offset ?? null, slot: 0, lastPaint: '' };
  }

  function actorFor(event) {
    const button = event.target instanceof Element && event.target.closest('.chat-companion');
    return button ? actors.get(button.dataset.agent) : null;
  }

  stage.addEventListener('pointerdown', event => {
    const actor = actorFor(event);
    if (!actor || event.button !== 0 || drag || !canPaint()) return;
    event.preventDefault();
    const start = position(actor, false);
    drag = { actor, pointer: event.pointerId, start, px: event.clientX, py: event.clientY, scroll: stage.scrollLeft, x: start.x, y: start.y, moved: false };
    actor.el.setPointerCapture(event.pointerId);
  });

  stage.addEventListener('pointermove', event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const dx = event.clientX - drag.px + stage.scrollLeft - drag.scroll;
    const dy = drag.py - event.clientY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    drag.x = clamp(drag.start.x + dx, 0, maxX);
    drag.y = clamp(drag.start.y + dy, 0, step * (maxLayers - 1) + 16);
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; placeActors(); });
  });

  stage.addEventListener('pointerup', event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const { actor, moved, x, y } = drag;
    cancelDrag();
    if (!moved) return nudge(actor);
    const seat = findSeat(actor, x, y);
    if (seat) actor.onto = seat.id;
    else ground(actor, x);
    savePositions();
    layout();
  });

  function cancelPointer(event) {
    if (!drag || drag.pointer !== event.pointerId) return;
    cancelDrag();
    if (canPaint()) layout();
  }
  stage.addEventListener('pointercancel', cancelPointer);
  stage.addEventListener('lostpointercapture', cancelPointer);
  stage.addEventListener('click', event => {
    const actor = actorFor(event);
    if (actor && event.detail === 0) nudge(actor);
  });
  stage.addEventListener('keydown', event => {
    const actor = actorFor(event);
    if (!actor || drag || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const start = position(actor, false);
    if (event.key === 'ArrowUp') {
      const seat = findSeat(actor, start.x, start.y + step, spacing * 1.45);
      if (seat) actor.onto = seat.id;
    } else {
      const dx = event.key === 'ArrowLeft' ? -spacing : event.key === 'ArrowRight' ? spacing : 0;
      ground(actor, start.x + dx);
    }
    savePositions();
    layout();
    actor.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  new MutationObserver(sync).observe(root, { attributeFilter: ['data-background-companions', 'data-window-hidden'] });
  new ResizeObserver(() => {
    if (stage.clientWidth !== innerWidth) sync();
  }).observe(stage);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', () => { pageParked = true; sync(); });
  window.addEventListener('pageshow', () => { pageParked = false; sync(); });
  reducedMotion.addEventListener('change', sync);
  CompanionSprites.ready.then(sync);

  return {
    update(key, roster, roof = chatRoof) {
      let changed = key !== scene || stage.parentElement !== roof;
      if (changed) {
        cancelDrag();
        if (stage.parentElement !== roof) roof.append(stage);
        release();
        actors.clear();
        board.replaceChildren();
        stage.scrollLeft = 0;
        scene = key;
      }
      const membership = new Set(roster.map(info => info.id));
      for (const [id, actor] of actors) {
        if (membership.has(id)) continue;
        if (drag?.actor === actor) cancelDrag();
        releaseSprite(actor);
        actor.el.remove();
        actors.delete(id);
        changed = true;
      }
      for (const info of roster) {
        let actor = actors.get(info.id);
        if (!actor) {
          actor = createActor(info, layouts.get(scene)?.get(info.id));
          actors.set(info.id, actor);
          changed = true;
        }
        if (actor.onto && !membership.has(actor.onto)) { actor.onto = null; changed = true; }
        const title = [info.name, info.model, phrases[info.pose]].filter(Boolean).join(' · ');
        if (actor.title !== title) {
          actor.title = title;
          actor.el.title = title + '\n' + tr('方向键移动，上下键叠放或拆开');
          actor.el.setAttribute('aria-label', title);
        }
        if (actor.pose !== info.pose || actor.kind !== info.kind) {
          actor.pose = info.pose;
          actor.kind = info.kind;
          actor.el.dataset.pose = info.pose;
          actor.el.dataset.kind = info.kind;
          changed = true;
        }
      }
      if (changed) sync();
    },
  };
})();
