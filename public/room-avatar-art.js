// 在圆形群头像的中央绘制 16×16 的职责图标，旧预设仍使用同一个 ID。
const RoomAvatarArt = (() => {
  const ink = '#29263d';
  const slate = '#55566f';
  const paper = '#fff2d5';
  const gold = '#ffca69';
  const amber = '#bd6d46';
  const sky = '#8bcced';
  const mint = '#77d4b9';
  const jade = '#338d83';
  const rose = '#e17177';
  const lilac = '#b6a2d7';
  const violet = '#7868a0';

  const marks = {
    film(p) {
      p(ink, 2, 3, 12, 11);
      p(slate, 3, 7, 10, 6);
      p(paper, 3, 4, 2);
      p(paper, 6, 4, 2);
      p(paper, 9, 4, 2);
      p(paper, 12, 4);
      p(paper, 4, 5, 2);
      p(paper, 7, 5, 2);
      p(paper, 10, 5, 2);
      p(rose, 4, 8, 1, 2);
      p(paper, 6, 9, 5);
      p(paper, 4, 11, 8);
    },
    story(p) {
      p(ink, 1, 5, 14, 8);
      p(ink, 2, 3, 5, 2);
      p(ink, 9, 3, 5, 2);
      p(amber, 2, 5, 12, 7);
      p(paper, 2, 4, 5, 7);
      p(paper, 9, 4, 5, 7);
      p(gold, 7, 5, 1, 7);
      p(paper, 8, 5, 1, 6);
      p(amber, 3, 6, 3);
      p(amber, 3, 8, 3);
      p(amber, 10, 6, 3);
      p(rose, 11, 4, 2, 5);
      p(rose, 11, 9);
    },
    image(p) {
      p(ink, 1, 2, 14, 12);
      p(paper, 2, 3, 12, 10);
      p(sky, 3, 4, 10, 8);
      p(gold, 10, 5, 2, 2);
      p(jade, 3, 9, 10, 3);
      p(jade, 4, 8, 4);
      p(jade, 5, 7, 2);
      p(mint, 9, 8, 2);
      p(mint, 8, 9, 4, 2);
      p(mint, 7, 11, 6);
    },
    code(p) {
      p(ink, 2, 2, 12, 10);
      p(slate, 3, 3, 10, 8);
      p(ink, 4, 4, 8, 6);
      p(mint, 6, 5);
      p(mint, 5, 6);
      p(mint, 6, 7);
      p(mint, 9, 5);
      p(mint, 10, 6);
      p(mint, 9, 7);
      p(ink, 1, 11, 14, 3);
      p(sky, 2, 12, 12);
      p(paper, 6, 12, 4);
    },
    notes(p) {
      p(ink, 2, 2, 10, 12);
      p(lilac, 3, 3, 8, 10);
      p(paper, 4, 4, 6, 8);
      p(violet, 5, 6, 4);
      p(violet, 5, 8, 4);
      p(violet, 5, 10, 3);
      p(ink, 9, 10, 5, 3);
      p(ink, 12, 6, 2, 4);
      p(gold, 12, 7, 1, 4);
      p(gold, 11, 9, 1, 3);
      p(rose, 13, 6);
      p(paper, 10, 12);
    },
    idea(p) {
      p(ink, 4, 3, 8, 7);
      p(ink, 5, 2, 6, 10);
      p(ink, 6, 12, 4, 2);
      p(gold, 5, 4, 6, 5);
      p(gold, 6, 3, 4);
      p(gold, 6, 9, 4);
      p(paper, 6, 4, 2);
      p(paper, 6, 5);
      p(amber, 7, 8, 2, 2);
      p(sky, 6, 11, 4);
      p(slate, 7, 12, 2);
      p(gold, 2, 5);
      p(gold, 13, 5);
    },
    work(p) {
      p(ink, 5, 2, 6, 4);
      p(gold, 6, 3, 4);
      p(ink, 1, 5, 14, 9);
      p(amber, 2, 6, 12, 7);
      p(gold, 2, 6, 12, 3);
      p(slate, 2, 9, 12);
      p(ink, 6, 8, 4, 4);
      p(paper, 7, 9, 2, 2);
    },
    research(p) {
      p(ink, 5, 2, 6, 2);
      p(ink, 6, 4, 4, 4);
      p(ink, 5, 8, 6, 2);
      p(ink, 4, 10, 8, 4);
      p(ink, 3, 12, 10, 1);
      p(paper, 7, 3, 2, 5);
      p(sky, 6, 8, 4, 2);
      p(mint, 5, 10, 6, 3);
      p(jade, 5, 12, 6);
      p(paper, 6, 11);
      p(sky, 9, 10);
      p(mint, 11, 5);
    },
    audio(p) {
      p(ink, 5, 2, 6, 2);
      p(ink, 3, 3, 2, 6);
      p(ink, 11, 3, 2, 6);
      p(mint, 5, 3, 6);
      p(jade, 4, 4, 1, 4);
      p(jade, 11, 4, 1, 4);
      p(ink, 2, 8, 4, 6);
      p(ink, 10, 8, 4, 6);
      p(jade, 3, 9, 2, 4);
      p(jade, 11, 9, 2, 4);
      p(paper, 3, 9);
      p(paper, 12, 9);
    },
    target(p) {
      p(ink, 3, 3, 10, 10);
      p(ink, 5, 1, 6, 14);
      p(ink, 1, 5, 14, 6);
      p(rose, 4, 3, 8, 10);
      p(rose, 3, 4, 10, 8);
      p(paper, 5, 5, 6, 6);
      p(paper, 4, 6, 8, 4);
      p(rose, 6, 6, 4, 4);
      p(gold, 7, 7, 2, 2);
    },
    archive(p) {
      p(ink, 2, 2, 12, 12);
      p(violet, 3, 3, 10, 10);
      p(lilac, 3, 3, 10, 2);
      p(ink, 3, 6, 10);
      p(ink, 3, 10, 10);
      p(paper, 6, 4, 4);
      p(paper, 6, 8, 4);
      p(paper, 6, 11, 4);
    },
    launch(p) {
      p(ink, 11, 2, 3, 5);
      p(ink, 9, 3, 4, 6);
      p(ink, 7, 5, 5, 6);
      p(ink, 5, 8, 5, 5);
      p(rose, 4, 8, 3, 2);
      p(rose, 8, 11, 2, 3);
      p(paper, 11, 3, 2, 2);
      p(paper, 9, 5, 4, 3);
      p(paper, 7, 8, 4, 2);
      p(sky, 10, 5, 2, 2);
      p(lilac, 6, 10, 3, 2);
      p(amber, 4, 11, 2, 3);
      p(gold, 3, 13, 2, 2);
    },
  };

  const images = new Map();
  function image(preset) {
    if (!Object.hasOwn(marks, preset)) return null;
    if (!images.has(preset)) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      marks[preset]((color, x, y, width = 1, height = 1) => {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, width, height);
      });
      images.set(preset, canvas.toDataURL('image/png'));
    }
    return images.get(preset);
  }

  return { image };
})();
