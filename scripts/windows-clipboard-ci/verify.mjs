// Windows-only integration test. All clipboard writes and files live on a disposable runner.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
if (process.platform !== 'win32') throw Error('This check requires a disposable Windows desktop.');
const runner = process.env.RUNNER_TEMP;
if (!runner || process.env.GITHUB_ACTIONS !== 'true') throw Error('This check replaces the clipboard of a GitHub-hosted test runner.');
const scratch = fs.mkdtempSync(path.join(runner,'clawchat-clipboard-'));
const backend = path.resolve(process.env.CLAWCHAT_TEST_BACKEND || process.cwd());
const testDir = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = require(path.join(runner,'clipboard-driver','node_modules','playwright-core'));
const [wA,hA,wB,hB] = [13,9,7,11];
const orange = [wA,hA,240,112,24,255], blue = [wB,hB,24,112,240,255];
const version = JSON.parse(fs.readFileSync(path.join(backend,'package.json'),'utf8')).version;
const expectedVersion = process.env.CLIPBOARD_EXPECTED_VERSION?.replace(/^v/,'');
if(!expectedVersion || version!==expectedVersion)throw Error('Unexpected version: '+version);
const baseline = !process.env.CLAWCHAT_TEST_BACKEND && expectedVersion === '0.8.2';
const report = {version,baseline,installed:!!process.env.CLAWCHAT_TEST_BACKEND,windows:os.version(),architecture:os.arch(),results:[]};
const resultPath = path.join(runner,'clipboard-result.json');
const save = () => fs.writeFileSync(resultPath,JSON.stringify(report,null,2));
function writeSummary(){
  if(!process.env.GITHUB_STEP_SUMMARY)return;
  const rows=report.results.map(r=>`| ${r.channel} | ${r.kind} | ${r.pass?'Pass':'Fail'} |`);
  const header=`## Windows clipboard results\n\nVersion ${version}. Tested ${report.installed?'installed Windows EXE':'source on Windows'}. Microsoft Edge ${report.edge||'unavailable'}.\n\n`;
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,header+'| Composer | Clipboard source | Result |\n| --- | --- | --- |\n'+rows.join('\n')+'\n');
}
const sleep = ms => new Promise(r => setTimeout(r,ms));
async function availablePort() { const srv=net.createServer().listen(0,'127.0.0.1'); await once(srv,'listening'); const {port}=srv.address(); await new Promise(r=>srv.close(r)); return port; }
const port = await availablePort();
const base = `http://127.0.0.1:${port}`;
const home = path.join(scratch,'data'), projects = path.join(scratch,'work');
fs.mkdirSync(projects,{recursive:true});
const edge=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean).map(p=>path.join(p,'Microsoft','Edge','Application','msedge.exe')).find(p=>fs.existsSync(p));
if(!edge)throw Error('Microsoft Edge is missing');
const dp=await availablePort();const dev=`http://127.0.0.1:${dp}`;
let browser,sourceServer,edgeProcess,child,serverLog='';
const runtimeEnv={...process.env,CLAWCHAT_PORT:String(port),CLAWCHAT_HOME:home,CLAWCHAT_PROJECTS:projects};
async function startEdge(profile,args){edgeProcess=spawn(edge,[`--user-data-dir=${profile}`,`--remote-debugging-port=${dp}`,'--no-first-run','--no-default-browser-check',...args],{stdio:'ignore'});for(let i=0;i<140;i++){try{if((await fetch(dev+'/json/version')).ok)return;}catch{}await sleep(200);}throw Error('Edge did not start');}
async function api(route,body) { const r=await fetch(base+route,body?{method:'POST',headers:{'Content-Type':'application/json','X-ClawChat':'1'},body:JSON.stringify(body)}:{}); if(!r.ok)throw Error(`${route} ${r.status}: ${await r.text()}`);return r.json(); }
function putNative(kind) { return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','RemoteSigned','-File',path.join(testDir,'clipboard.ps1'),kind,scratch],{encoding:'utf8',timeout:20000}).trim(); }
try {
  if(report.installed){
    // The launcher uses this disposable profile. Pre-opening it allows inspection of its actual --app window.
    await startEdge(path.join(home,'window'),['about:blank']);
    child=spawn(path.join(backend,'ClawChat.exe'),[],{cwd:backend,env:runtimeEnv,stdio:'ignore'});
  }else{
    child=spawn(process.execPath,['server.js'],{cwd:backend,env:runtimeEnv,stdio:['ignore','pipe','pipe'],windowsHide:true});
    for(const stream of [child.stdout,child.stderr])stream.on('data',d=>{serverLog=(serverLog+d).slice(-3000);});
  }
  let ready=false; for(let i=0;i<120;i++){try{if((await fetch(base)).ok){ready=true;break;}}catch{}if(!report.installed&&child.exitCode!=null)break;await sleep(250);} if(!ready)throw Error('Backend did not start: '+serverLog);
  if(report.installed){
    const health=await api('/api/health');if(health.bundledBuild!==fs.readFileSync(path.join(backend,'windows','bundle-id.txt'),'utf8').trim())throw Error('Installed launcher did not start the expected backend');report.launcher='ClawChat.exe';
    const state=await api('/api/state');if(!state.agents?.kimi||!fs.existsSync(path.join(backend,'lib','kimi.js'))||!(await fetch(base+'/companions/kimi.png')).ok)throw Error('Installed package did not retain Kimi');report.kimiInstalled=true;
  }
  const {room}=await api('/api/rooms',{name:'Clipboard verification',members:['gpt','gemini'],cwd:projects});
  await api('/api/manager-bot',{action:'settings',enabled:true,grants:[]});
  putNative('bitmap'); // also creates the two input PNGs
  const bluePng=fs.readFileSync(path.join(scratch,'blue photo.png')).toString('base64');
  sourceServer=http.createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end(`<html><body contenteditable="true"><img id="fixture" src="data:image/png;base64,${bluePng}"></body></html>`);}).listen(0,'127.0.0.1');await once(sourceServer,'listening');
  if(!report.installed)await startEdge(path.join(scratch,'edge-profile'),[`--app=${base}/`]);
  browser=await chromium.connectOverCDP(dev);report.edge=browser.version();const context=browser.contexts()[0];
  let page;for(let i=0;i<70;i++){page=context.pages().find(p=>p.url().startsWith(base));if(page)break;await sleep(200);}if(!page)throw Error('Edge did not open the ClawChat app window');page.setDefaultTimeout(12000);
  // 新安装首次启动可能询问是否安装 Claude Code。只取消这一个可选提示，其余弹窗保留为失败证据。
  const startupTitles = new Set(['这台电脑还没装 Claude Code', "Claude Code Isn't Installed"]);
  report.dialogs = [];
  await page.addLocatorHandler(page.locator('#dlg-confirm[open]'), async dialog => {
    const title = (await dialog.locator('#confirm-title').innerText()).trim();
    const known = startupTitles.has(title) && await dialog.getAttribute('data-destructive') === null;
    report.dialogs.push({title, action: known ? 'cancel startup offer' : 'unexpected confirmation'});
    save();
    if (!known) throw Error('Unexpected application confirmation: ' + title);
    await dialog.locator('#btn-confirm-cancel').click();
  });
  const source=await context.newPage();await source.goto(`http://127.0.0.1:${sourceServer.address().port}`);
  await page.addInitScript(()=>{window.nativePaste=[];document.addEventListener('paste',e=>{const d=e.clipboardData;window.nativePaste.push({trusted:e.isTrusted,target:e.target.id,types:[...d.types],items:[...d.items].map(i=>[i.kind,i.type]),files:[...d.files].map(i=>[i.name,i.type]),inlineHtml:/<img\b[^>]*\bsrc\s*=\s*["']?data:image\//i.test(d.getData('text/html'))});},true);});
  await page.reload();report.userAgent=await page.evaluate(()=>navigator.userAgent);
  for (const channel of ['room','manager']) {
    const manager=channel==='manager', id=manager?'#manager-input':'#input', box=manager?'#manager-attachments':'#attachments', button=manager?'#manager-submit':'#btn-send';
    const row=manager?'m:manager-bot':'g:'+room.id;
    await page.locator(`[data-key="${row}"] .name`).first().click();const input=page.locator(id);await input.waitFor();
    for (const [kind,expect] of [['bitmap',[orange]],['file',[orange]],['files',[orange,blue]],['html-image',[blue]],['web-copy',[blue]],['text',[]]]) {
      const entry={channel,kind,expected:expect};report.results.push(entry);
      const removers=page.locator(`${box} .att-remove`);while(await removers.count())await removers.first().click();await input.fill('');
      if(kind==='web-copy') {
        putNative('text'); // A stale previous image must never satisfy the copy assertion.
        await source.bringToFront();await source.locator('#fixture').click();await source.evaluate(()=>{const r=document.createRange();r.selectNode(document.querySelector('img'));const s=getSelection();s.removeAllRanges();s.addRange(r);});await source.keyboard.press('Control+c');await sleep(170);entry.nativeFormats='Copied in Edge with Ctrl+C';
      } else entry.nativeFormats=putNative(kind);
      await page.bringToFront();await input.click();const before=await page.evaluate(()=>window.nativePaste.length);
      await page.keyboard.press('Control+v');
      try {await page.waitForFunction(n=>window.nativePaste.length>n,before,{timeout:2500});} catch {}
      entry.event=await page.evaluate(n=>window.nativePaste[n]||null,before);
      if(expect.length){try{await page.waitForFunction(({box,n})=>{const all=[...document.querySelectorAll(box+' .att.done img')];return all.length>=n&&all.every(i=>i.complete&&i.naturalWidth>0);},{box,n:expect.length},{timeout:4200});}catch{}}
      entry.pixels=await page.locator(`${box} .att.done img`).evaluateAll(images=>images.map(i=>{if(!i.naturalWidth)return null;const c=document.createElement('canvas');c.width=c.height=1;const ctx=c.getContext('2d');ctx.drawImage(i,Math.floor(i.naturalWidth/2),Math.floor(i.naturalHeight/2),1,1,0,0,1,1);return [i.naturalWidth,i.naturalHeight,...ctx.getImageData(0,0,1,1).data];}));
      entry.savedPixels=await page.evaluate(async({manager,row,roomId})=>{
        const files=manager?JSON.parse(localStorage.getItem('clawchat.managerAttachments')||'[]'):(JSON.parse(localStorage.getItem('clawchat.attachDrafts')||'{}')[row]||[]);
        return Promise.all(files.map(async f=>{const url=(manager?'/api/manager-bot':'/api/rooms/'+roomId)+'/uploads/'+encodeURIComponent(f.id);const res=await fetch(url);if(!res.ok)return null;const pic=await createImageBitmap(await res.blob());const c=document.createElement('canvas');c.width=c.height=1;const ctx=c.getContext('2d');ctx.drawImage(pic,Math.floor(pic.width/2),Math.floor(pic.height/2),1,1,0,0,1,1);const value=[pic.width,pic.height,...ctx.getImageData(0,0,1,1).data];pic.close();return value;}));
      },{manager,row,roomId:room.id});
      entry.attachments=await page.locator(`${box} .att`).count();entry.text=await input.inputValue();entry.canSend=await page.locator(button).isEnabled();
      entry.pass=entry.event?.trusted===true && entry.event.target===id.slice(1) && (kind!=='html-image'||(entry.event.inlineHtml && entry.event.files.length===0 && !entry.event.items.some(i=>i[0]==='file'))) && entry.attachments===expect.length && JSON.stringify(entry.pixels)===JSON.stringify(expect) && JSON.stringify(entry.savedPixels)===JSON.stringify(expect) && (kind==='text'?entry.text==='clipboard-text-084':entry.text==='') && entry.canSend;
      console.log(JSON.stringify(entry));save();
    }
  }
  const required=report.results.filter(e=>!baseline || e.kind==='text');
  if(required.some(e=>!e.pass) || report.results.some(e=>!e.event?.trusted))throw Error('One or more native clipboard checks failed.');
  console.log(`${report.results.filter(e=>e.pass).length}/${report.results.length} native clipboard scenarios passed (baseline=${baseline}).`);
} catch(e){report.error=String(e);console.error(e);process.exitCode=1;} finally {save();writeSummary();await browser?.close().catch(()=>{});edgeProcess?.kill();sourceServer?.close();if(report.installed&&child)await api('/api/app/quit',{}).catch(()=>{});else child?.kill();}
