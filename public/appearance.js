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
  const options = new Map(Object.entries(optionValues).map(([name, values]) => {
    const saved = read(`clawchat.prism.${name}`);
    return [name, values.includes(saved) ? saved : values[0]];
  }));
  const stored = read('clawchat.theme');
  let mode = Object.hasOwn(modes, stored) ? stored : 'system';

  function paint() {
    let look = modes[mode];
    if (mode === 'system') look = dark.matches ? modes.dark : modes.light;
    if (mode === 'prism-auto') look = dark.matches ? modes.prism : modes['prism-crystal'];
    if (mode === 'system') delete root.dataset.theme;
    else root.dataset.theme = look.scheme;
    if (look.palette) root.dataset.prism = look.palette;
    else delete root.dataset.prism;
    for (const [name, value] of options) root.setAttribute(`data-prism-${name}`, value);
    meta.content = look.chrome;
  }

  dark.addEventListener('change', paint);
  paint();
  return {
    get mode() { return mode; },
    paint,
    select(choice) {
      mode = choice;
      save('clawchat.theme', mode);
      return modes[mode].scheme;
    },
    option: (name) => options.get(name),
    setOption(name, value) {
      if (!optionValues[name]?.includes(value)) return;
      options.set(name, value);
      save(`clawchat.prism.${name}`, value);
      paint();
    },
  };
})();
