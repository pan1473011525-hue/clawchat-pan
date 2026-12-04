// 伙伴使用同一套 48 px 透底像素图。头像、设置预览和动作共用角色作画。
const CompanionSprites = (() => {
  const size = 48;
  const agents = ['gpt', 'gemini', 'dsh', 'deepseek', 'workbuddy', 'doubao', 'kimi', 'claude', 'glm', 'grok', 'cursor'];
  const apiStyles = [
    { kind: 'api', name: tr('柠黄接线员') },
    { kind: 'api-jelly', name: tr('莓紫资料员') },
    { kind: 'api-turtle', name: tr('终端工程师') },
    { kind: 'api-plane', name: tr('珊瑚信使') },
  ];
  const sharedStyles = [
    { kind: 'milk-dragon', name: tr('奶龙') },
    { kind: 'banana-cat', name: tr('比比拉布') },
    { kind: 'doge', name: tr('Doge') },
    { kind: 'blade-shield-dog', name: tr('刀盾狗') },
    { kind: 'owl', name: tr('巴巴博一') },
    { kind: 'gardener', name: tr('歪比巴卜') },
    { kind: 'grumpy-bird', name: tr('咕咕嘎嘎') },
    { kind: 'marco-bear', name: tr('帝王小马可 · 小熊版') },
    { kind: 'marco-original', name: tr('帝王小马可 · 原皮版') },
  ];
  const managerStyles = [
    { kind: 'manager-gpt', name: tr('ChatGPT · 管理者') },
    { kind: 'manager-claude', name: tr('Claude · 管理者') },
    ...sharedStyles.map(({ kind, name }) => ({ kind: 'manager-' + kind, name })),
  ];
  const managerKinds = new Set(managerStyles.map(({ kind }) => kind));
  const kinds = new Set([...agents, ...apiStyles.map(({ kind }) => kind), ...sharedStyles.map(({ kind }) => kind)]);
  const sharedKinds = new Set(sharedStyles.map(({ kind }) => kind));
  const apiKinds = new Set(apiStyles.map(({ kind }) => kind));
  const art = new Map();
  const neutralPortrait = [6, 0, 36];
  const portraitFrames = {
    'milk-dragon': [8, 0, 32],
    doge: [1, 1, 32],
    'blade-shield-dog': [7, 16, 34],
    owl: [4, 2, 40],
    'grumpy-bird': [5, 5, 38],
  };

  function isManager(kind) { return managerKinds.has(kind); }
  function isShared(kind) { return sharedKinds.has(kind); }
  function isApi(kind) { return apiKinds.has(kind); }

  function base(kind) {
    if (isManager(kind)) return kind.slice('manager-'.length);
    return kinds.has(kind) ? kind : 'api';
  }

  function image(kind) { return '/companions/' + base(kind) + '.png'; }

  function portrait(kind) {
    const [x, y, edge] = portraitFrames[base(kind)] || neutralPortrait;
    const style = `--portrait-width:${size * 100 / edge}%; --portrait-x:${-x * 100 / edge}%; --portrait-y:${-y * 100 / edge}%`;
    const badge = isManager(kind) ? '<span class="companion-work-badge"></span>' : '';
    return `<span class="companion-portrait" aria-hidden="true" style="${style}"><img src="${image(kind)}" alt="">${badge}</span>`;
  }

  // 静态图体积小，一次载入。聊天先照常显示，图就绪后补画伙伴。
  const ready = Promise.all([...kinds].map(kind => new Promise(resolve => {
    const sprite = new Image();
    art.set(kind, sprite);
    sprite.onload = sprite.onerror = resolve;
    sprite.src = image(kind);
  })));

  function paint(canvas, kind, pose, beat) {
    const asset = base(kind);
    const sprite = art.get(asset);
    if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.clearRect(0, 0, size, size);
    if (!sprite.complete || !sprite.naturalWidth) return false;
    ctx.imageSmoothingEnabled = false;
    const block = (color, x, y, width, height) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, width, height);
    };
    const sway = beat === 1 || beat === 2 ? 1 : 0;
    const ink = '#302838';
    const bright = '#fff0ce';
    const resting = pose === 'resting';
    const working = pose === 'working';
    // 两种柴犬的前爪和盾有各自的定稿姿势，动作放在身体旁边。
    const dog = asset === 'doge' || asset === 'blade-shield-dog';
    const x = pose === 'thinking' ? -sway : working && !dog ? -2 : 0;
    const y = resting ? 3 : working ? 1 : 0;
    ctx.drawImage(sprite, x, y, size, resting ? 45 : size);

    if (isManager(kind)) {
      block('#513926', 28 + x, 27 + y, 7, 9);
      block('#e4a641', 29 + x, 28 + y, 5, 7);
      block('#fff0b4', 30 + x, 30 + y, 3, 1);
      block('#774a28', 30 + x, 32 + y, 3, 1);
    }

    switch (pose) {
      case 'thinking':
        block(ink, 34, 1, 13, 7);
        block(bright, 35, 2, 11, 5);
        block(ink, 36, 8, 2, 2);
        for (let i = 0; i < 3; i++) block(i === beat ? '#ad683d' : '#57445b', 36 + i * 3, 4, 2, 1);
        break;
      case 'working':
        if (dog) {
          block(ink, 36, 2, 10, 8);
          block('#546986', 37, 3, 8, 5);
          block('#aad6d2', 38, 5, Math.min(6, 2 + beat * 2), 1);
          break;
        }
        block(ink, 33, 33, 13, 9);
        block('#546986', 34, 34, 11, 6);
        block('#aad6d2', 36, 35, 2 + beat * 2, 1);
        block('#7a9eb2', 36, 37, 6, 1);
        block(ink, 27, 41, 20, 3);
        block('#a88360', 28, 41, 18, 1);
        block('#f6c294', 28 + sway * 2, 39, 3, 2);
        break;
      case 'waiting':
        block(ink, 38, 1, 9, 9);
        block('#ffcb69', 39, 2, 7, 7);
        block('#693d2d', 41, 3, 1, 5);
        block('#693d2d', 43, 3, 1, 5);
        break;
      case 'resting':
        if (dog) {
          block('#878090', 39, 7, 6, 1);
          block('#878090', 42, 8, 2, 1);
          block('#878090', 41, 9, 2, 1);
          block('#878090', 39, 10, 6, 1);
          break;
        }
        block(ink, 39, 38, 6, 7);
        block(ink, 44, 39, 3, 4);
        block('#9bc3be', 40, 39, 4, 5);
        block('#9bc3be', 45, 40, 1, 2);
        block(bright, 40, 39, 4, 1);
        break;
    }
    return true;
  }

  return { apiStyles, sharedStyles, managerStyles, image, portrait, paint, ready, isManager, isShared, isApi, size };
})();
