import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

// 还原浏览器的两次布局：ResizeObserver 得到新输入区高度时，滚动区仍报告上一帧的尺寸。
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const track=app.match(/function trackChrome\(\) \{[\s\S]*?\n\}/)[0];
function mount(gap=0) {
  const style=()=>{const v=new Map();return {setProperty:(k,a)=>v.set(k,a),getPropertyValue:k=>v.get(k)}};
  const roof={offsetHeight:48},chat={style:style(),clientHeight:900}, head={offsetHeight:52};
  const composer={style:style(),offsetHeight:246,scrollHeight:246,querySelector:()=>roof};
  const approval={hidden:false,getBoundingClientRect:()=>({width:720})},input={offsetHeight:30,parentElement:{classList:{contains:()=>false}}};
  const scroller={scrollHeight:5000,clientHeight:741,scrollTop:4259-gap};
  const els={'#scroller':scroller,'#r13-approval':approval,'#composer':composer,'#room-head':head,'#input':input,'#chat':chat};
  const frames=new Map(),observed=new Set(),S={current:'g:校样'};let sync,n=0,hold=false;
  chat.style.setProperty('--composer-h','159px');
  vm.runInNewContext(track+';trackChrome()',{S,$:s=>els[s],ResizeObserver:class{constructor(cb){sync=cb}observe(el){observed.add(el)}},
    nearBottom:slack=>scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop<=slack, liveAnchor:()=>hold,
    scrollToBottom:()=>scroller.scrollTop=scroller.scrollHeight-scroller.clientHeight,
    requestAnimationFrame:cb=>{frames.set(++n,cb);return n},cancelAnimationFrame:id=>frames.delete(id),updateScrollbar(){},updateToBottom(){}});
  return {S,scroller,composer,approval,observed,chat,sync,hold:()=>hold=true,frame(){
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
