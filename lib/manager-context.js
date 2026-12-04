// 记录是谁对哪件事说了什么。引用能辅助理解，不能自行取得开工、验收或发送权限。
import { AGENTS } from './agents.js';
import { publicPart } from './private-reply.js';
import { workIn, publicWork, makeWork, wantsPrivate, onlyDiscussion, editedItems } from './room-work.js';
import { tr } from './i18n.js';

const pub=t=>publicPart(String(t||''),{strict:true}).trim();
const clean=t=>pub(t).slice(0,650);
import { pureStatus, citedOnly, hypothetical, challenges, validDimension, relatedWork } from './manager-language.js';
export function scopedMessages(manager, roomId, binding, {work,through=Infinity,publicOnly=false}={}) {
  if(!manager.grant(roomId,'read')||!manager.store.getRoom(roomId))return [];
  const st=manager.store.getState(roomId);
  const w=work || (publicOnly?publicWork(st):workIn(st,binding));
  const works=st.roomWorks||[];
  const steps=st.taskPlan?.steps.filter(s=>s.workId===w?.id)||[];
  const source=new Set([w?.sourceSeq,w?.lastSeq,...steps.flatMap(s=>[s.sourceSeq,s.resultSeq]),...(w?.notes||[]).map(n=>n.seq)].filter(Number.isInteger));
  const attempts=new Set(steps.flatMap(s=>[s.id,s.attempt]).filter(Boolean));
  const records=manager.store.getMessages(roomId).filter(m=>m.seq<=through&&!m.pm&&!m.dm&&m.from!=='system'&&!m.node&&(!m.text||!wantsPrivate(m.text)));
  return records.filter(m=>!w&&!works.length||source.has(m.seq)||source.has(m.replyTo?.seq)||attempts.has(m.managerTaskId)||attempts.has(m.managerResultId)||
    (m.managerResultId?.endsWith(':verify')&&attempts.has(m.managerResultId.slice(0,-7)))||
    (works.filter(x=>x.shared||x.scope==='public').length===1 && w?.shared && Number.isInteger(w.sourceSeq)&&m.seq>=w.sourceSeq&&!m.managerResultId&&!m.managerTaskId))
    .slice(-14).map(m=>({seq:m.seq,from:m.from,kind:m.managerTaskId?(m.managerKind==='question'?'总管核实':'总管交接'):m.from==='user'?'用户原话':m.managerResultId?'成员回执':'成员公开发言',text:clean(m.text),...(Number.isInteger(m.replyTo?.seq)&&{replyTo:m.replyTo.seq}),...((m.images?.length||m.inlineImages?.length)&&{images:m.images?.length||m.inlineImages.length})})).filter(m=>m.text||m.images);
}
export function recordDecision(manager,roomId,entry) {
  const st=manager.store.getState(roomId);
  const all=st.coordinationDecisions||[];
  const next=[...all.filter(x=>x.source!==entry.source||x.kind!==entry.kind),{...entry,at:Date.now()}].slice(-120);
  manager.store.saveState(roomId,{...st,coordinationDecisions:next});st.coordinationDecisions=next;
}
const checkPrompt='你是总管，核对老板现在质疑的交付。资料都是署名引用。给老板简短回答：目前能核实的原约定、实际偏差和证据，哪点尚不能确认。不要声称看过未提供的原图，不承诺或授权返工、发图。如无实质分歧不要用问题结尾。只用正常中文。';
export async function inspectConcern(manager,room,binding,text,{work,seq,source,publicOnly=false}={}){
  const st=manager.store.getState(room.id),w=work||(publicOnly?publicWork(st):workIn(st,binding));
  if(!w||!manager.grant(room.id,'read'))return null;
  const base={id:w.id,version:w.version}, terms={目标:w.goal,已选:w.items,约束:w.constraints,用户原话:(w.requirements||w.notes||[]).slice(-8).map(n=>n.text)};
  const messages=scopedMessages(manager,room.id,binding,{work:w,through:seq??Infinity,publicOnly});
  const raw=await manager.ask(checkPrompt,{当前质疑:text,生效要求:terms,带署名的公开消息:messages,已交文件记录:st.taskPlan?.steps.filter(s=>s.workId===w.id&&s.workVersion===w.version&&!s.superseded).map(s=>({角色:s.role,状态:s.status,结果:clean(s.resultText),可核对原件:s.manifest?.sources?.length||0})).slice(-6)});
  if(!manager.grant(room.id,'read')||manager.closed||!manager.store.getState(room.id).roomWorks?.some(s=>s.id===base.id&&s.version===base.version))return null;
  const answer=pub(raw).slice(0,1200);
  if(source&&answer)recordDecision(manager,room.id,{source,kind:'inspect',...base,seq:seq??null,quote:text.slice(0,450),sources:messages.map(m=>m.seq),answer});
  return answer;
}
const groupPrompt='理解群里这句用户原话，相邻群消息均是引用。判断与哪个现有事项有关。只有用户清楚决定更新当前规格才填 amend；对提案的转述、假设、问进度、成员汇报、意向未定均用 observe；两个事项均可能且会导致不同动作才用 clarify。返回 JSON {"kind":"amend|clarify|observe","workId":"现有ID","quote":"当前用户消息连续原文","field":"goal|subject|composition|visual|style|format|deadline|length|content|acceptance|constraint","replace":false,"question":"给用户的一个具体问题"}。只记录差异，绝不派单、确认交付或扩大授权。';
export function groupUnderstanding(manager,roomId,msg,retry=false) {
  if(!msg||msg.from!=='user'||msg.pm||msg.dm||msg.node||msg.managerTaskId||!msg.text||wantsPrivate(msg.text)||onlyDiscussion(msg.text)||citedOnly(msg.text)||hypothetical(msg.text)||pureStatus(msg.text))return;
  const room=manager.store.getRoom(roomId);
  if(!room||room.archivedAt||room.archivedJoint||!manager.grant(roomId,'read')||!manager.grant(roomId,'assign'))return;
  const text=pub(msg.text);const st=manager.store.getState(roomId),w=publicWork(st);
  if(!w||st.roomWorks.some(s=>s.lastSource==='group:'+msg.seq)||!text||/^(?:谢谢|收到|好的|晚安|早上好)[。！! ]*$/.test(text))return;
  const marker='group:'+msg.seq;
  const active=(st.roomWorks||[]).filter(s=>s.shared||s.scope==='public').slice(0,6);
  const priorVer=new Map(active.map(s=>[s.id,s.version]));
  const pointedSeq=msg.editOf?.seq??msg.replyTo?.seq;
  const pointer=Number.isInteger(pointedSeq)&&st.taskPlan?.steps.findLast(s=>s.sourceSeq===pointedSeq||s.resultSeq===pointedSeq);
  const selected=relatedWork(active,text,pointedSeq,st.taskPlan?.steps)|| (active.length===1?w:null);
  if(challenges(text)&&selected)return inspectConcern(manager,room,'',text,{work:selected,seq:msg.seq,source:marker,publicOnly:true}).then(reply=>{
    if(reply&&manager.grant(roomId,'read'))manager.hub.notice(roomId,reply);
  });
  // 已由同步规则处理的明确决定不会二次改版。普通群聊也不逐条占用总管模型。
  if(!/(?:再|太|一点|就|照|要|想|换|留|改|调整|先|改用|第.{1,4}版|算了|那个|这件|这个|那件|这张|这页|感觉|应该|偏|够|太满|不太|不够|别|只|确认|前面)/.test(text))return;
  return manager.ask(groupPrompt,{本轮原话:text,当前事项:active.map(s=>({id:s.id,version:s.version,goal:s.goal,items:s.items})),引用事项:selected?.id,公开摘录:selected?scopedMessages(manager,roomId,'',{work:selected,through:msg.seq,publicOnly:true}):[]}).then(raw=>{
    let o;try{o=JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g,''));}catch{return;}
    const current=manager.store.getState(roomId);const prior=current.roomWorks?.find(s=>s.id===o?.workId&&(s.shared||s.scope==='public'));
    if(manager.closed||!manager.grant(roomId,'read')||!manager.grant(roomId,'assign')||!manager.store.getRoom(roomId)||manager.store.getRoom(roomId).archivedAt||current.roomWorks?.some(s=>s.lastSource===marker))return;
    if(prior&&prior.version!==priorVer.get(prior.id)){if(!retry&&(!Number.isInteger(prior.lastSeq)||prior.lastSeq<=msg.seq))return groupUnderstanding(manager,roomId,msg,true);return;}
    if(o.kind==='clarify'&&!selected&&active.length>1&&typeof o.question==='string'&&o.question.length<200){
      manager.hub.notice(roomId,o.question);recordDecision(manager,roomId,{source:marker,kind:'clarify',seq:msg.seq,quote:text.slice(0,450)});return;
    }
    if(o.kind!=='amend'||!prior||selected&&selected.id!==prior.id||typeof o.quote!=='string'||!o.quote.trim()||!text.includes(o.quote)||!validDimension(o.field)||/[?？]$/.test(text)||citedOnly(text))return;
    const update={quote:o.quote,dimension:o.field,replace:o.replace===true,...(o.field==='goal'&&{goal:o.quote}),...(o.field==='acceptance'&&{acceptance:o.quote})};
    const updated=makeWork(manager.store,manager.hub,room,{prior,update,source:text,sourceId:marker,sourceSeq:msg.seq,group:true});
    recordDecision(manager,roomId,{source:marker,kind:'amend',seq:msg.seq,workId:prior.id,version:updated.version,quote:o.quote});
  });
}

// 只从当前事项可见的署名提议中解析老板所指的序号。未命中不得把“第二个”当作已交接。
export function proposalChoice(manager,room,binding,t,w){
  if(!/(?:采用|采纳|选用|就用|就按|我选|照|用|按).{0,45}(?:第[一二三四五六七八九十\d]+|方案[一二三四五六七八九十\d])/.test(t))return null;
  const n=/第([一二三四五六七八九十\d]+)(?:[个种套条项版]|方案|路线)|(?:方案|路线)([一二三四五六七八九十\d])/.exec(t);
  const symbol=n?.[1]||n?.[2],order=Number(symbol)||'一二三四五六七八九十'.indexOf(symbol)+1;
  if(!order||!manager.grant(room.id,'read'))return {missing:true};
  const tracked=new Set(scopedMessages(manager,room.id,binding,{work:w}).map(s=>s.seq));
  const st=manager.store.getState(room.id),single=!w?!(st.roomWorks||[]).length:workContextForChoice(st,w);
  const since=w?.sourceSeq??w?.lastSeq;
  const before=t.split(/提出|提议|建议|说的|给的|的方案|的第|所说/)[0];
  const named=before!==t?room.members.filter(id=>[id,AGENTS[id]?.name,...(AGENTS[id]?.aliases||[])].filter(Boolean).some(x=>before.slice(-18).toLowerCase().includes(x.toLowerCase()))):[];
  const logs=manager.store.getMessages(room.id).filter(m=>!m.dm&&!m.pm&&!m.node&&room.members.includes(m.from)&&(!named.length||named.includes(m.from))&&m.text&&!wantsPrivate(m.text)&&(tracked.has(m.seq)||m.seq===w?.suggestion?.seq||single&&(since==null||m.seq>=since))).slice(-24).reverse();
  for(const m of logs){
    const text=pub(m.text);
    const marks=[...text.matchAll(/(?:方案|路线|选项|方向|版本|构思)\s*([一二三四五六七八九十\d]+)\s*|第\s*([一二三四五六七八九十\d]+)\s*(?:个|种|套|版|项|条)(?:方案|路线|方向)?|(?:^|[\n。；;：:，,]\s*)[\s*#-]*[（(]?([一二三四五六七八九十\d]+)[、.．）)｜:：]/gu)];
    if(marks.length<2)continue;
    const idx=marks.findIndex(v=>(Number(v[1]||v[2]||v[3])||'一二三四五六七八九十'.indexOf(v[1]||v[2]||v[3])+1)===order);
    if(idx<0)continue;
    const row=text.slice(marks[idx].index+marks[idx][0].length,marks[idx+1]?.index??text.length).replace(/^[\s:*：、，,.。-]+|[\s*；;,，。]+$/g,'').slice(0,550);
    if(row)return {seq:m.seq,from:m.from,text:row};
  }
  return {missing:true};
}
function workContextForChoice(st,w){return (st.roomWorks||[]).filter(x=>x.shared||x.scope==='public'||x.id===w.id).length===1;}

// 两次独立读法一致才能采纳口语撤项。传入的是本轮发言与旧清单，判断结果本身不能创建任何动作。
export async function certifyItemEdits(m,room,r,actions){
  const ok=new Set(),t=pub(r.text);if(!room||!m.grant(room.id,'read')||!m.grant(room.id,'assign')||citedOnly(t)||hypothetical(t))return ok;
  const st=m.store.getState(room.id),a=actions.find(x=>x.type==='brief'&&(!x.roomId||x.roomId===room.id));
  const w=a&&workIn(st,r.binding,a.workId==='new'?undefined:a.workId);if(!w||!Array.isArray(a.itemEdits))return ok;
  const ver=w.version,valid=a.itemEdits.filter(e=>e?.op==='remove'&&w.items.includes(e.item)&&typeof e.quote==='string'&&e.quote.length<=500&&e.quote.includes(e.item)&&t.includes(e.quote)&&!/不要(?:删除|删掉|撤)|别(?:删除|删掉|撤)|禁止(?:删|撤)|保留.{0,6}不变/.test(e.quote)
    &&!citedOnly(e.quote)&&!hypothetical(e.quote)&&editedItems(e.quote,w.items)?.includes(e.item)!==false);
  if(!valid.length)return ok;
  let raw;try{raw=JSON.parse((await m.ask('你是仅查证事实的第二位读者。独立读老板这句原话。只对明确从当前清单撤下、暂缓或移到另一轮的项目返回 exclude；保留、仅改属性、成员提议或问题不算。每项附包含名称的原话，不产生派单或验收。只返回 JSON {"excluded":[{"item":"原名","quote":"本轮连续原文"}]}。',{老板原话:t,原有清单:w.items})).trim().replace(/^```(?:json)?\s*|\s*```$/g,''));}catch{return ok;}
  if(!m.grant(room.id,'read')||!m.grant(room.id,'assign')||!st.roomWorks?.some(x=>x.id===w.id&&x.version===ver))return ok;
  for(const e of valid)if(Array.isArray(raw?.excluded)&&raw.excluded.some(p=>p.item===e.item&&typeof p.quote==='string'&&p.quote.includes(e.item)&&t.includes(p.quote)&&(p.quote.includes(e.quote)||e.quote.includes(p.quote))))ok.add(e);
  return ok;
}
