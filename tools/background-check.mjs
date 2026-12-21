// Real Windows geometry, disposable browser and local synthetic evidence only.
// No capture of the desktop or an unowned window. No profile is reused.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { startFixture } from '../fixtures/browser.mjs';
import { BrowserLane } from '../src/browser.mjs';
import { buildHelper } from '../src/win-session.mjs';

const stages = ['foreground','unfocused','covered','minimized','restored'];
const stop = why => { throw Object.assign(new Error(why), {safe:true}); };
const bounded = async (p, ms=5000) => {
  let timer;
  try {
    return await Promise.race([p,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Object.assign(new Error('Diagnostic operation timed out'),{safe:true})),ms);
    })]);
  } finally {clearTimeout(timer);}
};

async function controller(helper,args) {
  const proc = spawn(helper.exe,args,{windowsHide:true,stdio:['pipe','pipe','ignore']});
  proc.stdin.on('error',()=>{});
  const exit = once(proc,'close').catch(()=>null);
  const lines = createInterface({input:proc.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const read = async command => {
    if (proc.exitCode!==null) stop('Window helper stopped');
    if (command) proc.stdin.write(command+'\n');
    const {value} = await bounded(lines.next());
    if (!value || value==='unavailable' || value==='refused') stop('Could not verify the dedicated fixture window');
    return value;
  };
  const close = async () => {
    proc.stdin.end('quit\n');
    try {await bounded(exit,1600);} catch {
      if (proc.exitCode===null) proc.kill();
      await bounded(exit,1500).catch(()=>{});
    }
  };
  try {
    if (await read()!=='ready') stop('Window helper did not start');
  } catch (e) {await close();throw e;}
  return {
    async begin(stage,geometryOnly) {
      if (await read(stage)!=='ok') stop('Positioning failed');
      await sleep(geometryOnly ? 550 : 1400);
      if (await read('begin')!=='ok') stop('Position check failed');
    },
    async end() {
      const m = /^checks (\d+) (\d+) ([a-z-]+)$/.exec(await read('end'));
      if (!m) stop('Invalid geometry report');
      return {checks:+m[1],invalidChecks:+m[2],reason:m[3],valid:+m[1]>=4 && +m[2]===0};
    },
    close
  };
}

async function fixturePid(lane,title,url) {
  if (!lane.page || lane.page.url()!==url || await bounded(lane.page.title())!==title)
    stop('The new page does not match the local fixture');
  const session = await bounded(lane.context.browser().newBrowserCDPSession());
  try {
    // Identifies the browser we just launched via its own local pipe.
    const data=await bounded(session.send('SystemInfo.getProcessInfo'));
    const matches=data.processInfo.filter(p=>p.type==='browser');
    if(matches.length!==1 || !Number.isSafeInteger(matches[0].id) || matches[0].id<=0)
      stop('Dedicated fixture PID uncertain');
    return String(matches[0].id);
  } finally {await session.detach().catch(()=>{});}
}

async function witness(lane,fixture,title) {
  const url=new URL('/provider',fixture.url).href;
  const frame = lane.page.frames().find(f=>f.url()===url);
  if (!frame || lane.page.url()!==fixture.url || await bounded(frame.title())!==title)
    stop('No unambiguous local history frame');
  // The fixture is our own HTML. Observe animation-frame callbacks independent
  // of the card reader. These indicate scheduling, not physical pixel delivery.
  if(!await bounded(frame.evaluate(({url,title})=>{
    if(location.href!==url || document.title!==title) return false;
    let count=0;
    const display=document.createElement('output');
    display.id='fixture-callbacks';
    display.style.cssText='display:block;font:12px monospace;color:#9fe0ca';
    document.body.append(display);
    function pulse(){
      const chip=document.querySelector('.payouts-block > .payout');
      display.textContent=String(++count)+' | '+(chip?.innerText||'');
      requestAnimationFrame(pulse);
    }
    requestAnimationFrame(pulse);
    return true;
  },{url,title}))) stop('Local callback witness did not start');
  return async () => {
    if (frame.url()!==url || lane.page.url()!==fixture.url) stop('Fixture navigated away');
    return bounded(frame.evaluate(({url,title})=>{
      if(location.href!==url || document.title!==title) return null;
      const text=document.getElementById('fixture-callbacks')?.textContent || '';
      const match=/^(\d+) \| (\d+\.\d\d)x$/i.exec(text);
      return {frames:match ? Number(match[1]) : 0,value:match?.[2]||null,visibility:document.visibilityState};
    },{url,title}),2700);
  };
}

async function sampleStage(index,fixture,lane,readWitness) {
  // Do not wake a minimized renderer by polling JavaScript. The adapter
  // owes a stalled state and no accepted observations until restoration.
  const minimized=stages[index]==='minimized';
  const first=minimized?{frames:0,visibility:'not-polled'}:await readWitness();
  if(!first) stop('Fixture identity was lost');
  const updates=['1.00','1.07','2.89','1.36','1.07'].map((value,i)=>({
    id:String(919000+index*10+i),value,cardTime:'12:34:56'
  }));
  const published=new Map(), observed=new Map(), seen=new Set(), ready=new Set();
  const durations=[], flags=new Set();
  const begin=performance.now();
  let latest=null, priorFrame=first.frames, samples=0, wrongPairs=0, correctlyStalled=0;
  const timers=updates.map((row,i)=>setTimeout(()=>{
    published.set(row.id,performance.now());
    latest=row;
    fixture.push(row);
  },100+i*1060));
  let current=first;
  try {
    while(performance.now()-begin < 6380) {
      const start=performance.now();
      const sample=await lane.sample();
      const time=performance.now();
      samples++;
      durations.push(time-start);
      if (sample.status!=='ready')flags.add(sample.status);
      if (sample.status==='blocked' || sample.status==='disconnected')stop('The local fixture was blocked or disconnected');
      if(minimized && sample.status==='stalled' && !sample.window?.length && !sample.rounds?.length
        && /minimized/i.test(sample.reason??''))correctlyStalled++;
      const top=sample.window?.[0];
      if (top && published.has(top.id) && updates.some(x=>x.id===top.id && x.value===top.value))
        seen.add(top.id);
      for(const r of sample.rounds??[]){
        if(!published.has(r.id))continue;
        const expected=updates.find(x=>x.id===r.id);
        if(!expected || r.value!==expected.value || r.evidence?.cardId!==r.id ||
           r.evidence?.cardValue!==r.value || r.proof!=='visible-card') {
          wrongPairs++; continue;
        }
        if(!observed.has(r.id)) observed.set(r.id,time-published.get(r.id));
      }
      if(!minimized) {
        current=await readWitness();
        if(!current)stop('Fixture changed during sampling');
        if(latest && current.frames>priorFrame && current.value===latest.value)ready.add(latest.id);
        priorFrame=current.frames;
      }
      await sleep(75);
    }
  }finally{for(const timer of timers)clearTimeout(timer);}
  const elapsed=performance.now()-begin;
  const quantile=(values,p)=>values.length
    ? Math.round([...values].sort((a,b)=>a-b)[Math.max(0,Math.ceil(values.length*p)-1)]) : null;
  const lags=Array.from(observed.values());
  return {
    elapsedMs:Math.round(elapsed),samples,samplesPerSecond:+(1000*samples/elapsed).toFixed(2),
    sampleP95Ms:quantile(durations,.95),published:published.size,exactCardPairs:observed.size,
    missing:updates.filter(item=>published.has(item.id)&&!observed.has(item.id)).map(item=>item.id),
    wrongPairs,headsWithIds:seen.size,latencyMedianMs:quantile(lags,.5),latencyP95Ms:quantile(lags,.95),
    visibility:current.visibility,animationCallbacks:minimized?null:current.frames-first.frames,
    updatesSeenByCallback:minimized?null:ready.size,nonReadyStates:Array.from(flags),
    pauseVerified:minimized ? samples>2 && correctlyStalled===samples : null,
    allPairs:published.size===updates.length && observed.size===updates.length && wrongPairs===0,
    callbackProgress:minimized?null:ready.size===updates.length && current.frames>first.frames
  };
}

export async function runBackgroundCheck({geometryOnly=false,executablePath}={}) {
  const result={kind:geometryOnly?'native geometry only':'localhost rendered history fixture',
    startedAt:new Date().toISOString(),live:false,recordsSaved:false,stages:[],status:'blocked'};
  let helper,control,dir,lane,fixture;
  let step='Windows native helper';
  const started=performance.now();
  try {
    if (process.platform!=='win32') stop('An interactive Windows desktop is required');
    helper=await buildHelper('FixtureWindows');
    let args=['self'],readWitness;
    if(!geometryOnly) {
      step='Loopback test fixture';
      const title='Viator-FX-'+randomBytes(12).toString('hex');
      fixture=await startFixture({title});
      dir=await mkdtemp(join(tmpdir(),'FlightRecorder-background-'));
      step='Dedicated Chromium startup';
      lane=new BrowserLane({account:'1',profile:join(dir,'test'),fixtureUrl:fixture.url,executablePath});
      await lane.open();
      step='Local game detection';
      const until=Date.now()+9000;
      let initial;
      do {
        initial=await lane.sample();
        if(initial.status==='ready' && initial.window[0]?.id===fixture.rows[0].id) break;
        if(['blocked','disconnected'].includes(initial.status)) break;
        await sleep(180);
      } while(Date.now()<until);
      if(initial.status!=='ready'||initial.window[0]?.id!==fixture.rows[0].id)stop('The first local result card did not verify');
      step='Local fixture identity';
      args=[await fixturePid(lane,title,fixture.url),title];
      readWitness=await witness(lane,fixture,title);
    }
    step='Window ownership check';
    control=await controller(helper,args);
    for(const [index,name] of stages.entries()) {
      step=name;
      await control.begin(name,geometryOnly);
      const data=geometryOnly ? (await sleep(800),{}) : await sampleStage(index,fixture,lane,readWitness);
      const geometry=await control.end();
      const status=!geometry.valid ? 'inconclusive' : geometryOnly?'geometry-only':
        name==='minimized'?(data.pauseVerified?'paused-as-expected':'pause-unconfirmed'):
        !data.allPairs?'missing-pairs':!data.callbackProgress?'cards-only':'cards-and-callbacks';
      result.stages.push({name,status,geometry,...data});
    }
    result.status=result.stages.some(s=>!s.geometry.valid)?'inconclusive':geometryOnly?'geometry-only':
      result.stages.every(s=>['paused-as-expected','cards-and-callbacks'].includes(s.status))?'fixture-passed':'degraded';
  } catch(e) {
    result.step=step;
    result.reason=e.safe?e.message:step==='Dedicated Chromium startup'?
      'The dedicated test browser did not start. No browser evidence obtained.':
      'The local diagnostic could not complete this stage.';
  } finally {
    if(control)await control.close().catch(()=>{ result.cleanupWarning=true; });
    let released=true;
    if(lane)await lane.close().catch(()=>{ released=false;result.cleanupWarning=true; });
    if(fixture)await fixture.close().catch(()=>{result.cleanupWarning=true;});
    if(helper)await helper.cleanup().catch(()=>{result.cleanupWarning=true;});
    if(dir && released && dirname(resolve(dir))===resolve(tmpdir()) &&
      resolve(dir).startsWith(join(resolve(tmpdir()),'FlightRecorder-background-'))) {
      await rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{result.cleanupWarning=true;});
    }
    result.durationMs=Math.round(performance.now()-started);
    result.finishedAt=new Date().toISOString();
  }
  return result;
}

if(import.meta.main) {
  const report=await runBackgroundCheck({geometryOnly:process.argv.includes('--geometry-only')});
  console.log(JSON.stringify(report,null,2));
  process.exitCode=['geometry-only','fixture-passed'].includes(report.status)&&!report.cleanupWarning ? 0 : 2;
}
