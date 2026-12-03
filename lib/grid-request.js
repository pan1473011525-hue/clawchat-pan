// 只约束正在要求制作的新图。查找、重发、复核以及明确要本地拼现有图是其他操作。
export function nativeGridRequest(text) {
  const s = String(text || '').normalize('NFKC');
  const grid = /(?:4\s*[x×*✕]\s*4|4\s*行\s*[×x、，和]?\s*4\s*列|(?:16|十六)\s*(?:宫格|格(?:图|合集|分镜)))/i;
  if (!grid.test(s) || /[吗么][？?。!！]?\s*$|(?:怎么|如何|为什么)|(?:写|给|整理).{0,6}提示词/.test(s)) return false;
  const clauses = s.split(/[。！？!?；;，,\n]/).map(c => c.trim()).filter(Boolean);
  const otherOutput = /提示词|提示语|文字说明|脚本|方案|代码|链接|路径|步骤|教程/;
  const existing = /(?:已(?:经)?|刚(?:才|刚)?|上次|之前).{0,10}(?:生成|画|制作|做)|(?:生成|画|做)(?:过|好|出来)?的|检查|核对|分析|复核|查找|找出|有没有|(?:做|作|当)(?:为)?参考/;
  const remake = /重(?:新)?(?:做|画|绘|生成)/;
  const make = /出图|生图|生成|重(?:新)?[做画绘]|画一|画出|绘制|制作|做一|generate|draw|create/i;
  const negated = /(?:不需要|不想要|不用|不要|不必|别|无需|先不)(?:再|重新)?(?:生成|生图|画图|出图|重画)/;
  if (negated.test(s) || /(?:用|把|将).{0,24}(?:已有|现有|这几张|四张|4张).{0,20}(?:拼接|拼成|拼在)/.test(s)
    && !/(?:不要|不用|别).{0,35}(?:拼接|拼成|拼在)/.test(s)) return false;
  return clauses.some((clause, i) => {
    if (!grid.test(clause) || otherOutput.test(clause) || existing.test(clause) && !remake.test(clause)
      || /(?:不需要|不想要|不要|不用|不必|别|无需).{0,12}(?:4|十六|16)/.test(clause)) return false;
    if (make.test(clause)) return true;
    if (/回传|发给|重发|发回|已有|现成|刚才|上一轮/.test(s)) return false;
    if (/(?:我需要|我想要|我要|请给我|来一张|请画|请出)/.test(clause)) return true;
    const short = /^(?:[图的，。！!\s]|十六宫格|16宫格)*$/.test(clause.replace(grid, '').replace(/原生|单张/g, '').trim());
    return short && (clauses.length === 1 || i > 0 && make.test(clauses[i-1]) && !otherOutput.test(clauses[i-1]) && !/\d\s*[x×*]\s*\d/i.test(clauses[i-1]));
  });
}

export const nativeGridPrompt = '本次交付是一张原生 4 行 × 4 列的十六宫格图。请在一次 Codex 内置 image_gen 调用中生成一张完整画布，把十六个画面、行列顺序和构图直接写入该次生图提示。不得自动拆成四张 2×2 再本地拼接。分辨率或人脸细节确实无法满足时，请说明取舍并等用户决定。交付前核对四行四列，无法核实就说明。';
