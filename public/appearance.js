// 在样式加载前读出外观。自动模式也在这里响应系统深浅色变化。
const Appearance = (() => {
  const modes = {
    light: { scheme: 'light', chrome: '#f2f2f4' },
    dark: { scheme: 'dark', chrome: '#1c1c1e' },
    system: { scheme: 'system' },
    'prism-auto': { scheme: 'system' },
    prism: { scheme: 'dark', chrome: '#0e0e11', palette: 'obsidian' },
    'prism-charcoal': { scheme: 'dark', chrome: '#141413', palette: 'charcoal' },
    'prism-crystal': { scheme: 'light', chrome: '#f4f7fb', palette: 'crystal' },
    'prism-alabaster': { scheme: 'light', chrome: '#f6f4ee', palette: 'alabaster' },
  };
  const optionValues = {
    accent: ['palette', 'cobalt', 'iris', 'amber', 'graphite'],
    glow: ['soft', 'off', 'bright'],
    radius: ['standard', 'compact', 'round'],
  };
  const read = (key) => {
    try { return localStorage.getItem(key); } catch { return null; }
  };
  const save = (key, value) => {
    try { localStorage.setItem(key, value); } catch {}
  };
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const meta = document.getElementById('theme-color');
  const root = document.documentElement;
  const backgroundEffects = ['ripples', 'gradient', 'companions'];
  for (const effect of backgroundEffects) {
    const saved = read(`clawchat.background.${effect}`);
    const value = saved ?? (effect === 'gradient' ? read('clawchat.background.stardust') : null);
    root.toggleAttribute(`data-background-${effect}`, value === 'on');
  }
  const options = new Map(Object.entries(optionValues).map(([name, values]) => {
    const saved = read(`clawchat.prism.${name}`);
    return [name, values.includes(saved) ? saved : values[0]];
  }));
  const stored = read('clawchat.theme');
  let mode = Object.hasOwn(modes, stored) ? stored : 'system';
  const fontSizeKey = 'clawchat.chatFontSize';
  const validFontSize = (size) => Number.isInteger(size) && size >= 10 && size <= 20;
  const savedFontSize = Number(read(fontSizeKey));
  let fontSize = validFontSize(savedFontSize) ? savedFontSize : 13;
  const paintFontSize = () => root.style.setProperty('--chat-font-size', `${fontSize}px`);
  let clearPointerLight;

  function paint() {
    let look = modes[mode];
    if (mode === 'system') look = dark.matches ? modes.dark : modes.light;
    if (mode === 'prism-auto') look = dark.matches ? modes.prism : modes['prism-crystal'];
    if (mode === 'system') delete root.dataset.theme;
    else root.dataset.theme = look.scheme;
    if (look.palette) root.dataset.prism = look.palette;
    else delete root.dataset.prism;
    for (const [name, value] of options) root.setAttribute(`data-prism-${name}`, value);
    if (look.palette && options.get('glow') === 'off') clearPointerLight?.();
    meta.content = look.chrome;
  }

  function bindPointerLight() {
    const composer = document.querySelector('#composer .composer-row');
    const canTrack = matchMedia('(any-hover: hover) and (any-pointer: fine) and (prefers-reduced-motion: no-preference)');
    const controls = 'button:not(.history-mark), .conv-item, .search, .msg-file, .find-item, .mention-item';
    const hoverAttr = 'data-ui-hover-light';
    const rimAttr = 'data-ui-rim-light';
    let frame = 0;
    let pointer;
    let control = null;
    let surface = null;

    function updateLight(previous, next, rect, attr, x, y) {
      if (previous && previous !== next) previous.setAttribute(attr, 'off');
      if (!rect) return;
      next.style.setProperty('--ui-light-x', `${Math.round(x - rect.left)}px`);
      next.style.setProperty('--ui-light-y', `${Math.round(y - rect.top)}px`);
      if (next.getAttribute(attr) !== 'on') next.setAttribute(attr, 'on');
    }

    clearPointerLight = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      pointer = null;
      control?.setAttribute(hoverAttr, 'off');
      surface?.setAttribute(rimAttr, 'off');
      control = null;
      surface = null;
    };

    const paintPointer = () => {
      frame = 0;
      const { target, clientX, clientY } = pointer;
      const el = target instanceof Element && target.isConnected ? target : null;
      let nextControl = el?.closest(controls) || null;
      if (nextControl?.matches(':disabled, [aria-disabled="true"], .update-badge, .danger, .danger-text, .dragging, .stopping')) nextControl = null;
      const nextSurface = el?.closest('.composer-row, #dlg-settings, #dlg-room') || (el?.closest('#composer') ? composer : null);

      // 先读取待照亮的控件和表面，再一起更新。鼠标停下即停止更新。
      const controlRect = nextControl?.getBoundingClientRect();
      const surfaceRect = nextSurface?.getBoundingClientRect();
      updateLight(control, nextControl, controlRect, hoverAttr, clientX, clientY);
      updateLight(surface, nextSurface, surfaceRect, rimAttr, clientX, clientY);
      control = nextControl;
      surface = nextSurface;
    };

    const track = (event) => {
      if (event.pointerType === 'touch' || !canTrack.matches || (root.dataset.prism && root.dataset.prismGlow === 'off')) return;
      pointer = event;
      if (!frame) frame = requestAnimationFrame(paintPointer);
    };
    document.addEventListener('pointerover', track, { passive: true });
    document.addEventListener('pointermove', track, { passive: true });
    document.addEventListener('pointerout', (event) => {
      if (!event.relatedTarget) clearPointerLight();
    });
    document.addEventListener('pointercancel', clearPointerLight);
    canTrack.addEventListener('change', clearPointerLight);
    window.addEventListener('blur', clearPointerLight);
  }

  dark.addEventListener('change', paint);
  document.addEventListener('DOMContentLoaded', bindPointerLight, { once: true });
  paint();
  paintFontSize();
  return {
    get mode() { return mode; },
    get fontSize() { return fontSize; },
    paint,
    select(choice) {
      mode = choice;
      save('clawchat.theme', mode);
      return modes[mode].scheme;
    },
    option: (name) => options.get(name),
    backgroundEffect: (name) => root.hasAttribute(`data-background-${name}`),
    setBackgroundEffect(name, enabled) {
      if (!backgroundEffects.includes(name)) return;
      root.toggleAttribute(`data-background-${name}`, enabled);
      save(`clawchat.background.${name}`, enabled ? 'on' : 'off');
    },
    setFontSize(size) {
      if (!validFontSize(size)) return;
      fontSize = size;
      save(fontSizeKey, String(size));
      paintFontSize();
    },
    setOption(name, value) {
      if (!optionValues[name]?.includes(value)) return;
      options.set(name, value);
      save(`clawchat.prism.${name}`, value);
      paint();
    },
  };
})();
