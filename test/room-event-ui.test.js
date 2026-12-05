import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

// 在内置的 Node 测试中运行生产视图控制器。网络响应可控，验证换会话后迟到的结果不会复活。
const code=readFileSync(new URL('../public/room-events.js',import.meta.url),'utf8');
function setup() {
  const nodes=new Map(), queue=[], requests=[], jumps=[], c={key:'g:one',roomId:'one'}, state={conv:c};
  const node=id=>{ if(!nodes.has(id)) nodes.set(id,{innerHTML:'',events:{},addEventListener(k,v){this.events[k]=v;}}); return nodes.get(id); };
  const sandbox={document:{getElementById:node},tr:s=>s,esc:s=>String(s).replaceAll('<','&lt;'),setHtml:(el,h)=>el.innerHTML=h,
    setTimeout:fn=>{queue.push(fn);return fn;},clearTimeout:fn=>{const j=queue.indexOf(fn);if(j>=0)queue.splice(j,1);},encodeURIComponent};
  const bind=vm.runInNewContext(code+';bindRoomEvents',sandbox);
  const view=bind({current:()=>state.conv,api:(m,url)=>new Promise(resolve=>requests.push({url,resolve})),redraw(){},renderAll(){},
    pageHtml:(conv,rows)=>rows.map(m=>m.text).join(' '),keepPosition:f=>f(),focusSeq:seq=>jumps.push(seq)});
  return {view,state,node,requests,jumps,run:()=>queue.shift()?.()};
}
const meta=(kind,x={})=>({kind,label:kind,tone:'info',summary:null,superseded:false,statusOnly:false,...x});
test('所有事件在消息头共用胶囊结构，旧版修饰、普通探讨与引文保持独立',()=>{
  const {view}=setup();
  assert.equal(view.decoration({seq:0,event:meta('discussion')}).head,'');
  const kinds=['dispatch_plan','dispatch_make','dispatch_review','verify','draft_retry','owner_decision',
    'delivery','review_pass','review_changes','review_insufficient','failed','needs_input'];
  for(const kind of kinds){
    const badge='<span class="r13-event e-'+kind+'">'+kind+'</span>';
    assert.equal(view.decoration({seq:2,event:meta(kind)}).head,badge);
    const x=view.decoration({seq:7,event:meta(kind,{summary:'<新依据>',superseded:true,statusOnly:true})});
    assert.equal(x.head,badge+'<span class="r13-event r13-old">旧版作废</span>');
    assert.match(x.classes,/r13-status/);assert.match(x.classes,/r13-superseded/);
    assert.match(x.summary,/&lt;新依据/);assert.doesNotMatch(x.summary,/<新依据/);
  }
});
test('按会话增量拉取；翻版重置计数和已降级的事件；拒收旧会话的迟到响应',async()=>{
  const {view,state,requests,run,node}=setup();
  view.reset(state.conv);const first=run();
  const wire=()=>({through:8,eventRevision:'a.1',visibleCount:4,keyNodes:[{seq:1,event:meta('delivery')}],extraEvents:[{seq:8,event:meta('review_changes',{statusOnly:true})}]});
  requests[0].resolve(wire());await first;
  assert.match(node('r13-filters').innerHTML,/交付结果 <small>1/);
  assert.match(view.decoration({seq:8}).head,/review_changes/);
  view.schedule();const more=run();assert.match(requests[1].url,/after=8&eventRevision=a.1/);
  requests[1].resolve({...wire(),eventRevision:'a.2',resetKeyNodes:true,keyNodes:[],extraEvents:[]});await more;
  assert.equal(view.decoration({seq:8,event:meta('delivery')}).head,'');
  view.schedule();const stale=run();state.conv={key:'d:one:gpt',roomId:'one',dm:'gpt'};view.reset(state.conv);const next=run();
  assert.match(requests[3].url,/conv=d%3Agpt/);requests[3].resolve({...wire(),through:10,visibleCount:0,keyNodes:[],extraEvents:[]});await next;
  requests[2].resolve(wire());await stale;assert.equal(view.decoration({seq:1}).head,'');assert.equal(node('r13-filters').hidden,true);
});

test('切回长对话续用该会话的游标，尚在途的索引完成后才定位待办',async()=>{
  const {view,state,requests,run,jumps}=setup();
  const origin=state.conv;
  view.conversation(origin);
  const first=run(), jump=view.jumpWork('w',2);
  requests[0].resolve({through:42,eventRevision:'m.1',visibleCount:41,keyNodes:[{seq:42,event:meta('delivery',{workId:'w',workVersion:2})}],extraEvents:[]});
  await first;await jump;assert.deepEqual(jumps,[42]);
  state.conv={key:'g:two',roomId:'two'};view.conversation(state.conv);
  const other=run();requests[1].resolve({through:0,eventRevision:'n.4',visibleCount:1,keyNodes:[],extraEvents:[]});await other;
  state.conv=origin;view.conversation(origin);const back=run();
  assert.match(requests[2].url,/rooms\/one.*after=42&eventRevision=m.1/);
  requests[2].resolve({through:42,eventRevision:'m.1',visibleCount:0,keyNodes:[]});await back;
});
