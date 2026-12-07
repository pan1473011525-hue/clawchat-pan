import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

// 还原浏览器的两次布局：ResizeObserver 得到新输入区高度时，滚动区仍报告上一帧的尺寸。
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const follow=app.match(/function followsBottom\(\) \{[\s\S]*?\n\}/)?.[0] || '';
const track=app.match(/function trackChrome\(\) \{[\s\S]*?\n\}/)[0]+'\n'+follow;
function mount(gap=0) {
  const style=()=>{const v=new Map();return {setProperty:(k,a)=>v.set(k,a),removeProperty:k=>v.delete(k),getPropertyValue:k=>v.get(k)}};
  const roof={offsetHeight:48},chat={style:style(),clientHeight:900}, head={offsetHeight:52};
  const composer={style:style(),offsetHeight:246,scrollHeight:246,querySelector:()=>roof};
  const board={style:style()},archive={style:style()}, approval={hidden:false,getBoundingClientRect:()=>({width:720,height:48,top:chat.clientHeight-composer.offsetHeight})},input={offsetHeight:30,parentElement:{classList:{contains:()=>false}}};
  const scroller={scrollHeight:5000,clientHeight:741,scrollTop:4259-gap};
  const els={'#scroller':scroller,'#r13-approval':approval,'#r13-workbench':board,'#dlg-archive':archive,'#composer':composer,'#room-head':head,'#input':input,'#chat':chat};
  const frames=new Map(),observed=new Set(),S={current:'g:校样'};let sync,n=0,hold=false;
  chat.style.setProperty('--composer-h','159px');
  vm.runInNewContext(track+';trackChrome()',{S,$:s=>els[s],ResizeObserver:class{constructor(cb){sync=cb}observe(el){observed.add(el)}},
    nearBottom:slack=>scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop<=slack, liveAnchor:()=>hold,
    scrollToBottom:()=>scroller.scrollTop=scroller.scrollHeight-scroller.clientHeight,
    requestAnimationFrame:cb=>{frames.set(++n,cb);return n},cancelAnimationFrame:id=>frames.delete(id),updateScrollbar(){},updateToBottom(){}});
  return {S,scroller,composer,approval,board,archive,observed,chat,sync,hold:()=>hold=true,frame(){
    scroller.clientHeight=chat.clientHeight-parseFloat(chat.style.getPropertyValue('--composer-h'));
    scroller.scrollTop=Math.min(scroller.scrollTop,scroller.scrollHeight-scroller.clientHeight);
    for(const [k,cb] of frames){frames.delete(k);cb()}
  }};
}
test('审批显隐在实际布局完成后贴底，两次都保留最后一条消息',()=>{
  const b=mount();assert.ok(b.observed.has(b.approval) && b.observed.has(b.composer));
  b.sync();assert.equal(b.chat.style.getPropertyValue('--permit-actual-width'),'720px');
  assert.equal(b.scroller.scrollTop,4259);b.frame();assert.equal(b.scroller.scrollTop,4346);
  b.approval.hidden=true;b.composer.offsetHeight=159;b.sync();b.frame();assert.equal(b.scroller.scrollTop,4259);
});
for(const mode of ['向上读了几行','等待布局时向上滚动','等待布局时切群','正在展开成员过程']){
  test('输入区变高保留阅读位置 · '+mode,()=>{
    const b=mount(mode==='向上读了几行'?50:0);if(mode==='正在展开成员过程')b.hold();b.sync();
    if(mode==='等待布局时向上滚动')b.scroller.scrollTop-=15;
    if(mode==='等待布局时切群')b.S.current='g:其他群';
    const top=b.scroller.scrollTop;b.frame();assert.equal(b.scroller.scrollTop,top);
  });
}

test('同一帧内连续增高，贴底意图延续至最后一次布局',()=>{
  const b=mount();b.sync();b.scroller.clientHeight=654;
  b.composer.offsetHeight=270;b.sync();b.frame();
  assert.equal(b.scroller.scrollHeight-b.scroller.scrollTop-b.scroller.clientHeight,0);
});


// WebKit 整体替换消息列表时会先归零滚动位置。将真实重绘放在输入区增高和下一帧之间。
function redrawFixture() {
  const b = mount();
  const s = b.scroller;
  // 浏览器会把超出可滚动范围的赋值截在底部。
  let top = s.scrollTop;
  Object.defineProperty(s, 'scrollTop', {
    get:()=>top, set:value=>{ top=Math.max(0,Math.min(value,s.scrollHeight-s.clientHeight)); },
  });
  const list = [{ seq: 121 }];
  const row = { dataset:{seq:'121'}, getBoundingClientRect:()=>({ top:4200-s.scrollTop, bottom:5000-s.scrollTop }) };
  const box = { set innerHTML(_) { s.scrollTop = 0; }, querySelectorAll:()=>[row], querySelector:()=>row };
  s.getBoundingClientRect = () => ({ top:0 });
  b.S.rendered = { key:b.S.current, from:0 };
  b.S.pinned = true;
  const functions = ['readerAnchor','restoreReaderAnchor','renderMessages','nearBottom','scrollToBottom','keepBottom'];
  const code = functions.map(name=>app.match(new RegExp('^function '+name+'\\([^\\n]*\\) \\{[\\s\\S]*?^\\}', 'm'))[0]).join('\n');
  const scope = { S:b.S, $:id=>({'#scroller':s,'#messages':box,'#chat':b.chat})[id],
    PAGE:80, currentConv:()=>({key:b.S.current}), convMessages:()=>list, roomEvents:{filtered:()=>false},
    document:{}, CSS:{escape:String}, boundsOf:()=>({}), earlierHtml:()=>'', messageRange:()=>'',
    liveAnchor:()=>null, restoreEditor(){}, refreshFind(){}, hydrateOpenSteps(){} };
  vm.runInNewContext(code+'\n'+follow, scope);
  return {...b, box, paint:()=>scope.keepBottom(scope.renderMessages)};
}

test('输入区增高和下一帧之间整段重绘，继续跟随最新消息',()=>{
  const f=redrawFixture();
  f.sync();
  f.scroller.clientHeight=654;
  f.paint();
  assert.equal(f.scroller.scrollTop,4346);
  f.frame();
  assert.equal(f.scroller.scrollTop,4346);
});

for (const duringLayout of [false,true]) test('滚动事件还没更新旧贴底标记，重画不能抢走刚上翻的行 · '+duringLayout,()=>{
  const f=redrawFixture();
  if(duringLayout){ f.sync(); f.scroller.clientHeight=654; }
  f.scroller.scrollTop-=75;
  const top=f.scroller.scrollTop;
  f.paint();
  if(duringLayout) f.frame();
  assert.equal(f.scroller.scrollTop,top);
  assert.equal(f.S.pinned,false);
});

test('阅读行随索引更新移除时保留重绘前位置',()=>{
  const f=redrawFixture();
  f.S.pinned=false;
  f.scroller.scrollTop=1273;
  f.box.querySelector=()=>null;
  f.paint();
  assert.equal(f.scroller.scrollTop,1273);
});

test('消息头每行居中，普通、警示与旧版胶囊共用尺寸和玻璃底',()=>{
  const css=readFileSync(new URL('../public/room-events.css',import.meta.url),'utf8');
  const base=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
  const event=readFileSync(new URL('../public/room-events.js',import.meta.url),'utf8');
  assert.match(base,/\.msg-name\s*\{[^}]*flex-wrap: wrap; align-items: center/);
  assert.match(css,/\.r13-event\s*\{[^}]*height:19px;[^}]*border-radius:6px;[^}]*currentColor/);
  assert.match(event,/class="r13-event r13-old"/);
  assert.doesNotMatch(css,/\.r13-event\.solid|\.r13-event::before/);
});

const css=readFileSync(new URL('../public/room-events.css',import.meta.url),'utf8');
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
test('输入框变高时工作台给可见审批条留位，收起审批条或隐藏聊天就解除高度限制',()=>{
  const b=mount(),top=()=>b.board.style.getPropertyValue('--board-approval-top');
  b.sync();assert.equal(top(),'654px');assert.equal(b.archive.style.getPropertyValue('--board-approval-top'),top());
  b.composer.offsetHeight+=40;b.sync();assert.equal(top(),'614px');
  b.approval.hidden=true;b.sync();assert.equal(top(),undefined);
  b.approval.hidden=false;b.sync();assert.equal(top(),'614px');
  b.chat.clientHeight=0;b.approval.getBoundingClientRect=()=>({width:0,height:0,top:0});b.sync();assert.equal(top(),undefined);
  assert.match(css,/--board-height-limit:\s*max\(176px,calc\(var\(--board-approval-top\) - var\(--board-top\) - 24px\)\)/);
  assert.match(css,/var\(--board-height-limit,540px\)/);
});
test('工作台入口整行居中，浮窗水平居中并从安全区以下的固定顶边向下展开',()=>{
  assert.match(css,/#r13-work-button \{[^}]*width:100%;[^}]*align-items:center; justify-content:center/);
  assert.doesNotMatch(css.match(/#r13-work-count \{[^}]*}/)[0],/margin-inline-start/);
  const panel=css.match(/:is\(#r13-workbench,#dlg-archive\)\s*\{([^}]+)}/)[1];
  assert.match(panel,/position:\s*fixed/);
  assert.match(panel,/inset:\s*var\(--board-top\) 0 auto/);
  assert.match(panel,/margin:\s*0 auto/);
  assert.match(panel,/height:\s*fit-content/);
  assert.match(panel,/width:\s*min\(560px,\s*calc\(100vw - 24px\)\)/);
  assert.match(panel,/clamp\(64px,12vh,116px\)/);
  assert.match(css,/@supports \(height:100dvh\)\s*\{\s*:is\(#r13-workbench,#dlg-archive\)\s*\{[^}]*clamp\(64px,12dvh,116px\)[^}]*70dvh[^}]*100dvh - var\(--board-top\) - var\(--board-clearance\)/);
  for (const edge of ['top','bottom','left','right']) assert.ok(panel.includes('safe-area-inset-'+edge));
  assert.match(html,/<dialog id="r13-workbench" class="spot"[^>]*>\s*<header class="spot-head">/);
  assert.doesNotMatch(css,/--board-left|--board-bottom/);
});

test('工作台以浮窗宽度 480px 为双栏断点，动作可折行，触屏保留点击高度',()=>{
  assert.match(css,/:is\(#r13-workbench,#dlg-archive\)\s*\{[^}]*container:inbox \/ inline-size/);
  assert.match(css,/\.r13-inbox-row\s*\{[^}]*grid-template-columns:minmax\(0,1fr\);/);
  assert.match(css,/@container inbox \(min-width:480px\)\s*\{\s*\.r13-inbox-row\s*\{[^}]*minmax\(0,1fr\) fit-content\([^)]*%\)[^}]*align-items:center/);
  assert.match(css,/\.r13-inbox-row \.r13-actions\s*\{[^}]*justify-content:flex-end/);
  assert.match(css,/\.r13-actions\s*\{[^}]*flex-wrap:wrap/);
  assert.match(css,/@media\(pointer:coarse\)\s*\{[^}]*\.r13-actions \.r13-action[^}]*min-height:44px/);
  assert.match(css,/@container inbox \(max-width:360px\)\s*\{[^}]*\}[^}]*#r13-board-title,#archive-title\s*\{[^}]*min-width:0/);
  assert.match(css,/#r13-workbench:lang\(en\) header\s*\{display:grid/);
  assert.match(css,/#r13-board-tabs:lang\(en\)\s*\{grid-area:2 \/ 1 \/ 3 \/ -1/);
});

test('工作台只滚动中间列表，顶栏和底栏各有渐隐分割线，末行不重复画线',()=>{
  const dialog=html.match(/<dialog id="r13-workbench"[\s\S]*?<\/dialog>/)[0];
  assert.match(dialog,/<\/header>\s*<div class="r13-board-page"><div id="r13-board-hint"><\/div><div id="r13-board-list"><\/div><\/div>\s*<footer class="r13-board-foot"><\/footer>/);
  assert.match(css,/\.r13-board-page\s*\{[^}]*min-height:0;overflow:auto/);
  assert.match(css,/#r13-board-tabs \.r13-action\s*\{[^}]*font-weight:\d+;font-variant-numeric:tabular-nums/);
  assert.match(css,/:is\(#r13-workbench,#dlg-archive\) header::after,\.r13-board-foot::before,\.r13-inbox-row::after\s*\{[^}]*linear-gradient/);
  assert.match(css,/\.r13-inbox-row:last-child::after\s*\{display:none/);
});

test('工作台与归档共用遮罩，在减少透明度时关闭背景模糊',()=>{
  assert.match(css,/:is\(#r13-workbench,#dlg-archive\)::backdrop\s*\{[^}]*light-dark\([^}]*backdrop-filter:blur\(3px\)/);
  assert.match(css,/@media\(prefers-reduced-transparency:reduce\)\s*\{\s*:is\(#r13-workbench,#dlg-archive\)::backdrop\s*\{[^}]*backdrop-filter:none/);
});

test('工作台和归档标题无焦点框，入口沿用侧栏键盘样式',()=>{
  for (const id of ['r13-board-title','archive-title']) {
    assert.ok(html.includes('<h2 id="'+id+'">'));
    assert.ok(css.includes('#'+id+':focus,#'+id+':focus-visible'));
  }
  assert.match(css,/#archive-title:focus-visible\s*\{outline:none;box-shadow:none;/);
  assert.doesNotMatch(css,/#r13-work-button:focus-visible/);
  assert.match(html,/<dialog id="dlg-archive" class="spot"[^>]*autofocus>/);
});

test('搜索、筛选和窄窗选择器共用起点与高度，滚动区和历史刻度避开整行',()=>{
  const base=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
  assert.match(base,/--chat-head-height: 52px;\s*--top-control-gap: 4px;\s*--top-control-height: var\(--ui-control, 32px\)/);
  for (const selector of ['.side-head','#room-head']) {
    assert.ok(base.split(selector+' {')[1].split('}')[0].includes('height: var(--chat-head-height)'));
  }
  assert.match(base,/\.search \{ margin: var\(--top-control-gap\) 12px 8px/);
  assert.match(base,/\.search input \{[^}]*height: var\(--top-control-height\)/);
  assert.match(base,/\.side-sink \{[^}]*var\(--chat-head-height\) \+ var\(--top-control-gap\) \+ var\(--top-control-height\) \+ 8px/);
  assert.match(base,/@media \(pointer: coarse\) \{\s*:root \{ --top-control-height: 44px/);
  assert.match(css,/#r13-filters \{[^}]*top:var\(--head-h,52px\)[^}]*padding:var\(--top-control-gap\)/);
  assert.match(css,/\.r13-tabs button,\.r13-topic-select \{height:var\(--top-control-height\)/);
  assert.match(css,/--filter-bottom:calc\(var\(--head-h,52px\) \+ var\(--top-control-height\) \+ 2 \* var\(--top-control-gap\)\)/);
  for (const id of ['scroller','scrollbar','message-history']) {
    assert.ok(css.split('#r13-filters:not([hidden]) ~ #'+id+' {')[1].split('}')[0].includes('var(--filter-bottom)'));
  }
  assert.match(css,/@media\(max-width:760px\)[\s\S]*?\.r13-topic-select \{display:block/);
});

test('焦点交还给聊天区时只取消容器的蓝框，保留控件焦点提示', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(html, /<div id="scroller" tabindex="-1">/);
  assert.match(css, /#scroller\[tabindex="-1"\]:focus-visible\s*\{\s*box-shadow:\s*none;/);
  assert.match(css, /^:focus-visible\s*\{[^}]*box-shadow:\s*0 0 0/m);
});
