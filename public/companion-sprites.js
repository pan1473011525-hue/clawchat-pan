// 20 格扁平像素伙伴。每行是一行像素，点号透明，其余字符按顺序对应色表。
const CompanionSprites = (() => {
  const size = 48;
  const art = {
    'claude': [[
      '....................',
      '....................',
      '....................',
      '....................',
      '.........aa.........',
      '...bcccccaacccccb...',
      '...bccccccccccccb...',
      '...bbbbbbbbbbbbbb...',
      '...bbbddbbbbddbbb...',
      '...bbbddbbbbddbbb...',
      '...bbbddbbbbddbbb...',
      '.bbbbbbbbbbbbbbbbbb.',
      '.eebbbbbbbbbbbbbbee.',
      '...bbbbbbbbbbbbbb...',
      '...eeeeeeeeeeeeee...',
      '....bb.bb..bb.bb....',
      '....bb.bb..bb.bb....',
      '....ee.ee..ee.ee....',
      '....................',
      '....................',
    ], ['#ffd366', '#ef8a61', '#f59a72', '#66332f', '#d77555']],
    'gpt': [[
      '....................',
      '....................',
      '......aaaa..a.......',
      '.....abbbbaabaa.....',
      '....abaaaaaaabba....',
      '....abaaaaaaaaaaaa..',
      '..abbccccccccccaaaa.',
      '.abaccdcccccccccaaa.',
      '.aaacccddcccccccaaa.',
      '.aaaccddccddddccaaa.',
      '.aaaccccccccccccaaa.',
      '.aaaaccccccccccaaa..',
      '..aaeeeeeeeeeeeeaa..',
      '....eeeeeeeeeeee....',
      '......aaaaaaaa......',
      '....eeaafaafaaee....',
      '....eeaaaaaaaaee....',
      '......eee..eee......',
      '......eee..eee......',
      '....................',
    ], ['#7290f6', '#95abff', '#2b376d', '#bdffff', '#516bdb', '#e4ecff']],
    'deepseek': [[
      '....................',
      '.........aa.........',
      '........a..a........',
      '........a...........',
      '.....bcbacbbc.......',
      '.....cccccccccb.....',
      '....deeeeeeeddd.....',
      '...bdeeeeeeeeedb.a..',
      '.fffdeeeggeeeeaaffa.',
      '.aaaaghigghiggaaaa..',
      '.aaaagiiggiiggdaaa.a',
      '...ajkggglggkgmaaann',
      '..bdjddgggggddmdbann',
      '..bdjdooooooodmdbaaa',
      '..bddooccpccoodbbaa.',
      '..bbbgocccccogbbbaa.',
      '....ooocccccoooaa...',
      '....oooqqqqqooo.....',
      '......rrooorr.......',
      '....................',
    ], ['#628deb', '#3c51ba', '#fafffa', '#5369db', '#92b0ff', '#a8e6ff', '#ffe4d5', '#a9eaff', '#263b8a', '#b1caff', '#ee9bba', '#bf7083', '#7b9ff0', '#9edbff', '#35477f', '#487ec3', '#cde6fa', '#2c3769']],
    'dsh': [[
      '....................',
      '......aaaaaaa.......',
      '......aabaabaa......',
      '......aabbbbaa......',
      '.....caabaabaa......',
      '.....aaabaabaaa.....',
      '....daeeeeeeeea.....',
      '...cdfffffffffdc.g..',
      '.hhhdfffiiffffgghhg.',
      '.ggggijkiijkiigggg..',
      '.ggggikkiikkiidggg.g',
      '...glmiiiniimiogggpp',
      '..cdlddiiiiiddodcgpp',
      '..cdldqqqqqqqdodcggg',
      '..cddqqrrsrrqqdccgg.',
      '..ccciqrrrrrqicccgg.',
      '....qqqrrrrrqqqgg...',
      '....qqqtttttqqq.....',
      '......uuqqquu.......',
      '....................',
    ], ['#6046a4', '#fffde0', '#3c51ba', '#5369db', '#a98aff', '#92b0ff', '#628deb', '#a8e6ff', '#ffe4d5', '#a9eaff', '#263b8a', '#b1caff', '#ee9bba', '#bf7083', '#7b9ff0', '#9edbff', '#35477f', '#fafffa', '#487ec3', '#cde6fa', '#2c3769']],
    'workbuddy': [[
      '....................',
      '.........ee.........',
      '.........ee.........',
      '.........aa.........',
      '......aaaaaaaa......',
      '.....abbbbbbbba.....',
      '....abbbbbbbbbba....',
      '...fabccccccccbaf...',
      '...fabccdccdccbaf...',
      '...fabccdccdccbaf...',
      '....abccccccccba....',
      '.....agggggggaa.....',
      '.......aaaaaa.......',
      '.....fabbhhbbaf.....',
      '....ffabbhhbbaff....',
      '....ggabbbbbbagg....',
      '......agggggga......',
      '......aa....aa......',
      '.....ggg....ggg.....',
      '....................',
    ], ['#3f8b64', '#80cda2', '#234f43', '#d9fff1', '#d7ee74', '#65b686', '#36755c', '#b2f3d0']],
    'gemini': [[
      '....................',
      '........aa......b...',
      '........aa......b...',
      '.......acaa....bbb..',
      '.......acaa..bbbdbbb',
      '.......caaaa...bbb..',
      '......acaaaaa...b...',
      '....accaaaaaaaaab...',
      '.aaacaeeaaeeaaaaaa..',
      '.aacaaeeaaeeaaaaaa..',
      '.aaaafaaaaaafgggga..',
      '....aaaaaaaggga.....',
      '.....aaaaaggg.......',
      '......aaaggg........',
      '.......aagga........',
      '.......aggg.........',
      '.......aggg.........',
      '........gg..........',
      '........gg..........',
      '....................',
    ], ['#a892ee', '#83d6fa', '#d4c5ff', '#d4f9ff', '#4a397e', '#f9e6ff', '#8f76d9']],
    'glm': [[
      '....................',
      '....................',
      '....................',
      '....aaa.aaaa.aaa....',
      '...abbaaabbaaabba...',
      '...abbaaabbaaabba...',
      '...aaaaabbbbaaaaa...',
      '..aaccccabbaccccaa..',
      '..aaccddaaaaddccaa..',
      '.aaaccddaaaaddccaaa.',
      '.aaaccddaaaaddccaaa.',
      '.aaaacccaeeacccaaaa.',
      '.aaaacccceeccccaaaa.',
      '.aaaaccccccccccaaaa.',
      '...afffccccccfffa...',
      '...affffffffffffa...',
      '...aagagaaaagagaa...',
      '.....aaaa..aaaa.....',
      '....................',
      '....................',
    ], ['#df627c', '#ffd084', '#ffd8c9', '#632d44', '#8d3e52', '#c74b68', '#ffd29a']],
    'grok': [[
      '....................',
      '....................',
      '......aaaaaaaa......',
      '.....aabbbbbbaaa....',
      '...aabbaaaaaaaaaa...',
      '..aabaaaaaaaaaaaaa..',
      '..abaaaccaaaaccaaa..',
      '.abaaaccccaaccccaaa.',
      '.aaaaaccccaaccccaaa.',
      '.aaaacccccacccccaaa.',
      '.aaaaccccaaccccaaaa.',
      '.aaaaccccaaccccaaaa.',
      '.aaaaaccaaaaccaaada.',
      '..aaaaaaaaaaaaaaad..',
      '..aaaaaaaaaaaaaada..',
      '...aaaaaaaaaaadda...',
      '....aaaddddddda.....',
      '......aaaaaaaa......',
      '....................',
      '....................',
    ], ['#383c51', '#6c728d', '#f9f9ff', '#252838']],
    'cursor': [[
      '....................',
      '....................',
      '....................',
      '....aaaaaaaaaaaa....',
      '...abbbbbbbbbbbba...',
      '..aabbbcbbbbbbbbaa..',
      '..aaaaaccaaaaaaaaa..',
      '..aaaaaccccaaaaaaa..',
      '..aaaaacccccaaaaaa..',
      '..aadaacccccccadaa..',
      '..aaaaaccccccccaaa..',
      '..aaaaacccccaaaaaa..',
      '..aaaaaccacccaaaaa..',
      '..aaaaacaacccaaaaa..',
      '..aaeeeeeeeceeeeaa..',
      '...aeeeeeeeeeeeea...',
      '....aaaa....aaaa....',
      '....aaaa....aaaa....',
      '....................',
      '....................',
    ], ['#6ec8a5', '#a5e8cc', '#28595b', '#d4ffed', '#4da282']],
    'api': [[
      '....................',
      '....................',
      '.....aaa....aaa.....',
      '.....aaa....aaa.....',
      '.....bbb....bbb.....',
      '.....bbb....bbb.....',
      '....cccccccccccc....',
      '...cddddddddddddc...',
      '..ccddddddddddddcc..',
      '..ccceeccccceecccc..',
      '..ccceeccccceecccc..',
      '..ccceeccccceecccc..',
      '..ccccccfccfcccccc..',
      '...ccccccffcccccc...',
      '....cggggggggggc....',
      '.....gggghggggg.....',
      '.........h.....hhh..',
      '.........h....h.....',
      '..........hhhh......',
      '....................',
    ], ['#e5daaa', '#b5ad7e', '#f4cb62', '#ffe49b', '#796034', '#a77943', '#d8ab47', '#67a477']],
    'api-jelly': [[
      '....................',
      '....................',
      '....................',
      '.....aaaaaaaaa......',
      '....aaabbbbbbaa.....',
      '...aabbaaaaaaaaaa...',
      '..aabaaaaaaaaaaaa...',
      '..abaaaaaaaaaaaaaa..',
      '.aaaaccaaaaaccaaaaa.',
      '.aaaaccaaaaaccaaaaa.',
      '.aaaaccaaaaaccaaaaa.',
      '.aaadaaaadaaaadaaaa.',
      '.aeeeeeeeeeeeeeeeea.',
      '..eeeaeebbeeabeeee..',
      '....ea..bb..ab..e...',
      '....ea..bb..ab..e...',
      '....ea..bb..ab...e..',
      '...ea...bb...ab.....',
      '.............a......',
      '....................',
    ], ['#d48fcf', '#f5bee9', '#793f70', '#ffe0f0', '#ba72bb']],
    'api-turtle': [[
      '....................',
      '....................',
      '....................',
      '....................',
      '......aaaaaaa.......',
      '.....abbbbbbaa......',
      '...aabaaaaaaaaa.....',
      '...abcccccccaaaddd..',
      '..abacecccccccadddd.',
      '..aaccceecccccdddfdd',
      '..aacceeceeeccdddddd',
      '.gaaccccccccccddddfd',
      '..gaaccccccccaadddd.',
      '..aaaaaaaaaaaaad....',
      '...aggggggggggg.....',
      '....ggggggggggg.....',
      '.....ggg....ggg.....',
      '....................',
      '....................',
      '....................',
    ], ['#a4b773', '#c4d698', '#384e48', '#bad98f', '#d5f8b2', '#415348', '#7e9654']],
    'api-plane': [[
      '....................',
      '....................',
      '....................',
      '....................',
      '.................aaa',
      '.............aaaabaa',
      '.......aaaaaabbbbaaa',
      '.aaaaaabbbbbbbbbcaa.',
      '.abbbbbddbbdbbccaa..',
      '.aabbbbddbbbccaaa...',
      '..aabbbbbaccaaaaa...',
      '...aaabaacaaaaaa....',
      '......accaaaaaa.....',
      '...e.acaaaaaaa......',
      '.e...aaaaaaaaa......',
      '.....aaa...a........',
      '....e...............',
      '....................',
      '....................',
      '....................',
    ], ['#ed987f', '#ffc7a7', '#c76e67', '#874858', '#f5ae93']],
  };
  const apiStyles = [
    { kind: 'api', name: tr('柠黄插头') },
    { kind: 'api-jelly', name: tr('莓紫水母') },
    { kind: 'api-turtle', name: tr('终端龟') },
    { kind: 'api-plane', name: tr('珊瑚纸飞机') },
  ];
  const frames = new Map();
  const tileEdge = Array.from({ length: 21 }, (_, tile) => Math.round(tile * size / 20));

  // 每种造型只铺一次像素格线。工作动画移位复用这份图，窗口隐藏时也无需留着绘图画布。
  function rasterize([rows, palette]) {
    const frame = new ImageData(size, size);
    const colors = palette.map(hex => {
      const rgb = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16));
      const fill = [...rgb, 255];
      const seam = Math.max(...rgb) > 105 && Math.max(...rgb) < 247 && Math.min(...rgb) < 226
        ? [...rgb.map(value => Math.round(value * 0.95)), 255] : fill;
      return { fill, seam };
    });
    for (let row = 0; row < rows.length; row++) {
      for (let column = 0; column < rows[row].length; column++) {
        const symbol = rows[row][column];
        if (symbol === '.') continue;
        const { fill, seam } = colors[symbol.charCodeAt(0) - 97];
        const right = tileEdge[column + 1] - 1;
        const bottom = tileEdge[row + 1] - 1;
        const rightSeam = rows[row][column + 1] === symbol;
        const bottomSeam = rows[row + 1]?.[column] === symbol;
        for (let y = tileEdge[row]; y <= bottom; y++) {
          for (let x = tileEdge[column]; x <= right; x++) {
            const edge = (x === right && rightSeam) || (y === bottom && bottomSeam);
            frame.data.set(edge ? seam : fill, (y * size + x) * 4);
          }
        }
      }
    }
    return frame;
  }

  function paint(canvas, kind, pose, beat) {
    if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const id = Object.hasOwn(art, kind) ? kind : 'api';
    if (!frames.has(id)) frames.set(id, rasterize(art[id]));
    const busy = pose === 'working';
    ctx.clearRect(0, 0, size, size);
    ctx.putImageData(frames.get(id), 0, busy && beat % 4 < 2 ? -2 : 0);
    if (busy) {
      const y = 2 + beat % 3 * 2;
      ctx.fillStyle = '#5577c6';
      ctx.fillRect(size - 6, y, 4, 4);
      ctx.fillStyle = '#cdefff';
      ctx.fillRect(size - 5, y + 1, 2, 2);
    } else if (pose === 'waiting') {
      ctx.fillStyle = '#83582e';
      ctx.fillRect(size - 9, 1, 8, 8);
      ctx.fillStyle = '#ffcf84';
      ctx.fillRect(size - 7, 3, 4, 4);
    }
  }

  return { apiStyles, paint, size };
})();
