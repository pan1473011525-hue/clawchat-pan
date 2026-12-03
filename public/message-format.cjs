'use strict';

// 先划出可独立复制的文本块，同一套围栏边界也供归档和成员点名使用。
const MessageFormat = (() => {
  const fence = /^\s*(`{3,}|~{3,})(.*)$/;
  const list = /^\s*(?:(\d+)[.)]|[-+*])\s+(.*)$/;
  const quote = /^\s*>\s?/;
  const heading = /^(#{1,6})\s+(.*)$/;
  const rule = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
  const row = /^\s*\|.*\|\s*$/;
  const divider = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const cells = line => line.trim().slice(1, -1).split('|').map(cell => cell.trim());
  function opening(line) {
    const match = fence.exec(line);
    return match && !(match[1][0] === '`' && match[2].includes('`')) ? match[1] : null;
  }
  function closing(line, marker) {
    const match = fence.exec(line);
    return !!match && match[1][0] === marker[0] && match[1].length >= marker.length && !match[2].trim();
  }
  function blocks(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const result = [];
    const tableAt = i => row.test(lines[i]) && divider.test(lines[i + 1] || '');
    const startsAt = i => opening(lines[i]) || heading.test(lines[i]) || rule.test(lines[i])
      || quote.test(lines[i]) || list.test(lines[i]) || tableAt(i);
    let i = 0;
    while (i < lines.length) {
      const start = i, line = lines[i++];
      if (!line.trim()) continue;
      const marker = opening(line);
      if (marker) {
        while (i < lines.length && !closing(lines[i], marker)) i++;
        result.push({ kind: 'code', text: lines.slice(start + 1, i).join('\n') });
        i++;
      } else if (heading.test(line)) {
        const [, marks, title] = heading.exec(line);
        result.push({ kind: 'heading', level: Math.min(6, marks.length + 2), text: title });
      } else if (rule.test(line)) {
        result.push({ kind: 'rule' });
      } else if (quote.test(line)) {
        while (i < lines.length && quote.test(lines[i])) i++;
        result.push({ kind: 'quote', children: blocks(lines.slice(start, i).map(l => l.replace(quote, '')).join('\n')) });
      } else if (tableAt(start)) {
        i++;
        const rows = [];
        while (i < lines.length && row.test(lines[i])) rows.push(cells(lines[i++]));
        result.push({ kind: 'table', head: cells(line), rows });
      } else if (list.test(line)) {
        const [, first, item] = list.exec(line);
        const items = [item];
        while (i < lines.length) {
          const match = list.exec(lines[i]);
          if (match) items.push(match[2]);
          else if (/^\s{2,}\S/.test(lines[i])) items[items.length - 1] += '\n' + lines[i].trim();
          else break;
          i++;
        }
        result.push({ kind: 'list', first, items });
      } else {
        while (i < lines.length && lines[i].trim() && !startsAt(i)) i++;
        result.push({ kind: 'text', text: lines.slice(start, i).join('\n') });
      }
    }
    return result;
  }

  function render(parts, inline, codeBlock) {
    const lines = value => value.split('\n').map(inline).join('<br>');
    const cellsHtml = (values, tag) => values.map(v => '<' + tag + '>' + inline(v) + '</' + tag + '>').join('');
    return parts.map(part => {
      switch (part.kind) {
        case 'code': return codeBlock(part.text);
        case 'rule': return '<hr>';
        case 'quote': return '<blockquote>' + render(part.children, inline, codeBlock) + '</blockquote>';
        case 'heading': return '<h' + part.level + '>' + inline(part.text) + '</h' + part.level + '>';
        case 'table': return '<div class="table-wrap"><table><thead><tr>' + cellsHtml(part.head, 'th')
          + '</tr></thead><tbody>' + part.rows.map(r => '<tr>' + cellsHtml(r, 'td') + '</tr>').join('') + '</tbody></table></div>';
        case 'list': {
          const items = part.items.map(item => '<li>' + lines(item) + '</li>').join('');
          return part.first === undefined ? '<ul>' + items + '</ul>' : '<ol start="' + Number(part.first) + '">' + items + '</ol>';
        }
        default: return '<p>' + lines(part.text) + '</p>';
      }
    }).join('');
  }
  return { opening, closing, blocks, render };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = MessageFormat;
