// 聊天背景有两层。字符波只在点击后绘制，渐变的合成动画在闲置时定格。
const ChatBackground = (() => {
  const root = document.documentElement;
  let canvas = document.getElementById('chat-background');
  const gradient = document.getElementById('chat-gradient');
  const main = canvas.parentElement;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const cellWidth = 8;
  const cellHeight = 13;
  const lifetime = 1510;
  const maxRadius = 338;
  const maxWaves = 3;
  const diameter = 2 * (maxRadius + 18 + 15);
  const capacity = maxWaves * (Math.ceil(diameter / cellWidth) + 1) * (Math.ceil(diameter / cellHeight) + 1);
  const waves = [];
  let renderer;
  let context;
  let atlas;
  let useCanvas2D = false;
  let atlasKey = '';
  let glyphWidth = 0;
  let glyphHeight = 0;
  let width = 0;
  let height = 0;
  let dark = false;
  let overlapping = false;
  let frame = 0;
  let lastDraw = -Infinity;
  let stillTimer = 0;
  let warmTimer = 0;
  let glowTimer = 0;
  let glowUntil = 0;
  let lastMove = -Infinity;
  let working = false;
  let pageParked = false;

  function available() {
    return !pageParked && !document.hidden && !root.hasAttribute('data-window-hidden') && main.clientWidth > 0;
  }

  function replaceCanvas() {
    canvas.removeEventListener('webglcontextlost', onContextLost);
    const fresh = canvas.cloneNode(false);
    fresh.removeAttribute('data-renderer');
    fresh.width = fresh.height = 0;
    canvas.replaceWith(fresh);
    canvas = fresh;
  }

  function openRenderer() {
    if (renderer || context) return true;
    if (!useCanvas2D) {
      renderer = MatrixGlyphs.create(canvas, cellWidth, cellHeight, capacity);
      if (renderer) {
        canvas.addEventListener('webglcontextlost', onContextLost);
        canvas.dataset.renderer = 'webgl2';
        return true;
      }
      // WebGL 有可能已经接管画布，回落时总是使用新画布。
      useCanvas2D = true;
      replaceCanvas();
    }
    context = canvas.getContext('2d');
    if (context) canvas.dataset.renderer = '2d';
    return Boolean(context);
  }

  function prepareAtlas(scale) {
    dark = root.dataset.theme ? root.dataset.theme === 'dark' : systemDark.matches;
    const style = getComputedStyle(root);
    const accent = style.getPropertyValue('--accent').trim() || '#6089c9';
    const tint = style.getPropertyValue(dark ? '--prism-glint-a' : '--muted').trim() || (dark ? '#a0b4e6' : '#546680');
    const ink = style.getPropertyValue(dark ? '--prism-glint-b' : '--text').trim() || accent;
    const nextKey = [scale, accent, tint, ink].join('|');
    if (atlasKey === nextKey) return true;

    glyphWidth = Math.ceil(cellWidth * scale);
    glyphHeight = Math.ceil(cellHeight * scale);
    atlas ||= document.createElement('canvas');
    atlas.width = glyphWidth * chars.length;
    atlas.height = glyphHeight * 3;
    const brush = atlas.getContext('2d');
    if (!brush) return false;
    brush.font = '550 ' + Math.max(5, 9.3 * scale) + 'px ui-monospace, SFMono-Regular, Menlo, monospace';
    brush.textBaseline = 'middle';
    brush.textAlign = 'center';
    [accent, tint, ink].forEach((color, row) => {
      brush.fillStyle = color;
      for (let i = 0; i < chars.length; i++) {
        brush.fillText(chars[i], (i + 0.5) * glyphWidth, (row + 0.51) * glyphHeight);
      }
    });
    renderer?.setAtlas(atlas, glyphWidth, glyphHeight);
    atlasKey = nextKey;
    return true;
  }

  function prepare() {
    width = main.clientWidth;
    height = main.clientHeight;
    if (!width || !height || !openRenderer()) return false;
    // 字形图集独立于画布尺寸。Retina 上减少每帧合成的像素数量。
    const dpr = devicePixelRatio || 1;
    // 重叠的波纹共用较小的缓冲，直到这轮动效结束。单次点击照常绘制。
    const maxScale = renderer ? (overlapping ? 0.8 : 1) : 1.5;
    const maxPixels = renderer ? 950000 : 1700000;
    const scale = Math.min(dpr, maxScale, Math.sqrt(maxPixels / (width * height)));
    const pw = Math.max(1, Math.round(width * scale));
    const ph = Math.max(1, Math.round(height * scale));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    if (renderer) renderer.resize(width, height);
    else context.setTransform(pw / width, 0, 0, ph / height, 0, 0);
    return prepareAtlas(Math.min(dpr, 1.5));
  }

  function stopMatrix() {
    cancelAnimationFrame(frame);
    clearTimeout(stillTimer);
    frame = stillTimer = 0;
    lastDraw = -Infinity;
    waves.length = 0;
    overlapping = false;
    if (canvas.width || canvas.height) canvas.width = canvas.height = 0;
  }

  function releaseRenderer() {
    if (renderer || context) {
      replaceCanvas();
      renderer?.release();
    }
    renderer = context = null;
    if (atlas) atlas.width = atlas.height = 0;
    atlas = null;
    atlasKey = '';
  }

  function onContextLost() {
    useCanvas2D = true;
    releaseRenderer();
    if (!waves.length || !available() || !prepare()) stopMatrix();
  }

  const scheduleWarmup = typeof requestIdleCallback === 'function' ?
    (callback) => requestIdleCallback(callback, { timeout: 500 }) : (callback) => setTimeout(callback, 0);
  const cancelWarmup = typeof cancelIdleCallback === 'function' ?
    (handle) => cancelIdleCallback(handle) : (handle) => clearTimeout(handle);

  function warmRenderer() {
    warmTimer = 0;
    if (canvas.hidden || !available() || renderer || context) return;
    // 只编译程序并上传图集，等点击后再分配动画画布。
    if (openRenderer()) prepareAtlas(Math.min(devicePixelRatio || 1, 1.5));
  }

  function noise(column, row, seed) {
    let hash = Math.imul(column + 17, 374761393) ^ Math.imul(row + 71, 668265263) ^ seed;
    hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
    return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
  }

  function paintWave(wave, progress) {
    const front = 18 + wave.radius * (1 - (1 - progress) ** 1.85);
    const opacity = Math.min(1, 0.36 + progress * 12) * (1 - progress) ** 1.35 * (dark ? 0.92 : 0.72);
    const far = front + 15;
    const rowMin = Math.max(0, Math.floor((wave.y - far) / cellHeight));
    const rowMax = Math.min(Math.ceil(height / cellHeight), Math.ceil((wave.y + far) / cellHeight));
    const colMin = Math.max(0, Math.floor((wave.x - far) / cellWidth));
    const colMax = Math.min(Math.ceil(width / cellWidth), Math.ceil((wave.x + far) / cellWidth));
    const tick = Math.floor(progress * 15);
    const glyphSeed = wave.seed ^ Math.imul(tick + 1, 1597334677);
    const spread = 11 + front * 0.08;
    const edgeWidth = 22 + front * 0.18;
    const grainMin = 0.12 + progress * 0.22;
    for (let row = rowMin; row < rowMax; row++) {
      const y = row * cellHeight;
      const dy = (y + cellHeight * 0.5 - wave.y) * 1.08;
      for (let col = colMin; col < colMax; col++) {
        const x = col * cellWidth;
        const dx = x + cellWidth * 0.5 - wave.x;
        const grain = noise(col, row, wave.seed);
        if (grain < grainMin) continue;
        const distance = Math.sqrt(dx * dx + dy * dy) + (grain - 0.5) * spread;
        const mask = Math.min(1, (front - distance) / edgeWidth);
        if (mask <= 0) continue;
        const streak = 0.64 + 0.36 * Math.sin(distance * 0.095 - progress * 10 + grain * 2.4);
        const alpha = opacity * mask * (0.34 + grain * 0.66) * streak;
        if (alpha < 0.023) continue;
        const character = Math.floor(noise(col, row, glyphSeed) * chars.length);
        const tone = streak > 0.82 ? 0 : grain > 0.73 ? 2 : 1;
        const gx = x + (grain - 0.5) * progress * 5;
        const gy = y + (grain - 0.5) * progress * 4;
        if (renderer) renderer.glyph(gx, gy, character, tone, alpha);
        else {
          context.globalAlpha = alpha;
          context.drawImage(atlas, character * glyphWidth, tone * glyphHeight, glyphWidth, glyphHeight, gx, gy, cellWidth, cellHeight);
        }
      }
    }
  }

  function render(now, stillWave) {
    context?.clearRect(0, 0, width, height);
    if (stillWave) paintWave(stillWave, 0.24);
    else for (const wave of waves) paintWave(wave, Math.max(0, (now - wave.start) / lifetime));
    if (renderer) renderer.draw();
    else context.globalAlpha = 1;
  }

  function draw(now) {
    frame = 0;
    if (!waves.length || canvas.hidden || document.hidden || root.hasAttribute('data-window-hidden')) return stopMatrix();
    if (now - lastDraw < 14) {
      frame = requestAnimationFrame(draw);
      return;
    }
    lastDraw = now;
    while (waves.length && now - waves[0].start >= lifetime) waves.shift();
    if (!waves.length) return stopMatrix();
    render(now);
    frame = requestAnimationFrame(draw);
  }

  function stopGlow() {
    clearTimeout(glowTimer);
    glowTimer = glowUntil = 0;
    gradient.removeAttribute('data-flowing');
  }

  function settleGlow() {
    glowTimer = 0;
    if (working) return;
    const remaining = glowUntil - performance.now();
    if (remaining > 0) glowTimer = setTimeout(settleGlow, remaining);
    else stopGlow();
  }

  function flowFor(ms) {
    if (gradient.hidden || reducedMotion.matches) return;
    glowUntil = Math.max(glowUntil, performance.now() + ms);
    if (!gradient.hasAttribute('data-flowing')) gradient.setAttribute('data-flowing', '');
    if (!working && !glowTimer) glowTimer = setTimeout(settleGlow, ms);
  }

  function sync() {
    const visible = available();
    const wakeGlow = gradient.hidden;
    gradient.hidden = !visible || !root.hasAttribute('data-background-gradient');
    canvas.hidden = !visible || !root.hasAttribute('data-background-ripples');
    if (canvas.hidden) {
      if (warmTimer) cancelWarmup(warmTimer);
      warmTimer = 0;
      stopMatrix();
      releaseRenderer();
    } else if (reducedMotion.matches || (waves.length && !prepare())) {
      stopMatrix();
    } else if (!warmTimer && !renderer && !context) {
      warmTimer = scheduleWarmup(warmRenderer);
    }
    if (gradient.hidden) {
      if (gradient.firstChild) gradient.replaceChildren();
    } else if (!gradient.firstChild) {
      gradient.append(document.createElement('div'), document.createElement('div'));
    }
    if (gradient.hidden || reducedMotion.matches) stopGlow();
    else if (wakeGlow) flowFor(4300);
  }

  main.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || canvas.hidden && gradient.hidden || !(event.target instanceof Element)) return;
    if (!event.target.closest('#scroller, #manager-scroller, #welcome')) return;
    if (event.target.closest('button, a, summary, input, textarea, select, [contenteditable], [role="button"], .file-ref')) return;
    flowFor(3500);
    if (canvas.hidden) return;
    if (waves.length && !reducedMotion.matches) overlapping = true;
    if (!prepare()) return;
    const rect = main.getBoundingClientRect();
    const wave = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      radius: Math.min(maxRadius, Math.max(124, Math.min(width, height) * 0.55)),
      start: performance.now(),
      seed: (Math.random() * 2147483647) | 0,
    };
    if (reducedMotion.matches) {
      render(wave.start, wave);
      clearTimeout(stillTimer);
      stillTimer = setTimeout(stopMatrix, 360);
      return;
    }
    if (waves.length >= maxWaves) waves.shift();
    waves.push(wave);
    if (!frame) frame = requestAnimationFrame(draw);
  }, { passive: true });

  main.addEventListener('pointermove', (event) => {
    if (gradient.hidden || event.pointerType === 'touch' || event.buttons) return;
    const now = performance.now();
    if (now - lastMove < 110) return;
    lastMove = now;
    flowFor(1950);
  }, { passive: true });

  new MutationObserver(sync).observe(root, {
    attributeFilter: ['data-theme', 'data-prism', 'data-prism-accent', 'data-background-ripples', 'data-background-gradient', 'data-window-hidden'],
  });
  new ResizeObserver(sync).observe(main);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', () => { pageParked = true; sync(); });
  window.addEventListener('pageshow', () => { pageParked = false; sync(); });
  reducedMotion.addEventListener('change', sync);
  systemDark.addEventListener('change', sync);
  sync();

  return {
    setWorking(next) {
      if (next === working) return;
      working = next;
      flowFor(next ? 2200 : 1800);
    },
  };
})();
