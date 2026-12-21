import {createInterface as createPrompt} from 'node:readline/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync,readFileSync,mkdirSync,lstatSync,writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {DeckServer,readNetwork} from './server.mjs';
import {Runtime} from './runtime.mjs';
import {Store} from './store.mjs';
import {findBrowser} from './browser.mjs';
import {startVisual} from './visual.mjs';
import {statusText} from './console.mjs';
import {openTimingTrace} from './timing-trace.mjs';

const args=new Set(process.argv.slice(2)),root=fileURLToPath(new URL('../',import.meta.url));
const review=args.has('--review'), probe=args.has('--live-check'), isolated=probe||review;
const dir=isolated?mkdtempSync(join(tmpdir(),review?'FlightDeck-fixture-':'FlightDeck-probe-')):join(root,'.private');
const consoleMode=args.has('--console'), autoDiagnostic=args.has('--timing-diagnostic')||args.has('--observe-gaps')||args.has('--shape-check'), pilotMode=args.has('--timing-pilot');
const slot=args.has('--lane-b-only')?'B':'A';
const port=isolated?0:47638;
let stopping=false, runtime, journal, deck, terminal, deadline, timingTrace, pilotTimer, pilotBegan, pilotReport;
async function shutdown(code=0) {
  if(stopping)return;
  stopping=true;clearTimeout(deadline);clearInterval(pilotTimer);finishPilot(true);terminal?.close();timingTrace?.close();
  try {
    await deck?.close();
    if(runtime && !await runtime.shutdown()) {console.error('Check the dedicated windows. Release could not be verified.');code=2;}
    journal?.close();
  }catch{console.error('Shutdown interrupted. Check dedicated windows and disk space.');code=2;}
  process.exitCode=code;
  console.log('Flight Deck closed.');
}
function display(){
  console.log('\n'+statusText(runtime.view(),process.stdout.columns));
}
function openDeck() {
  const folder=join(dir,'dashboard');
  if(!existsSync(folder)){mkdirSync(folder);writeFileSync(join(folder,'.viator-ui'),'deck',{flag:'wx'});}
  if(lstatSync(folder).isSymbolicLink()||readFileSync(join(folder,'.viator-ui'),'utf8')!=='deck')throw Error();
  const code=deck.issue();
  const app=spawn(findBrowser(),['--user-data-dir='+folder,'--no-first-run','--no-default-browser-check',
    '--app='+deck.url+'/open/'+code],{stdio:'ignore',windowsHide:false,detached:true});
  let warned=false;
  const check=()=>{
    if(stopping||warned||!deck.codes.has(code))return;
    warned=true;
    console.log('\n  Flight Deck has not connected. Check Chrome or Edge on this PC.');
    if(terminal)console.log('  Type open to retry, or code for one-time local dashboard access.');
    display();
    terminal?.prompt(true);
  };
  app.once('error',check);
  setTimeout(check,7500).unref();
  app.unref();
}
function beginTimingTrace(durationMs=120000) {
  timingTrace?.close();
  try {
    timingTrace=openTimingTrace(dir,{durationMs});
    console.log('  '+(durationMs===60000?'One-minute diagnostic trace: ':'Two-minute timing trace: ')+(probe?'probe folder':'.private')+' / '+timingTrace.name);
  }catch{console.log('  Timing trace could not open. Continuing without a trace.');}
}
function finishPilot(interrupted=false) {
  const engine=runtime?.engine;
  if(!engine?.timingPilot||pilotReport)return false;
  if(interrupted)engine.endTimingPilot();
  const report=engine.timingPilotView();
  if(report.status==='running')return false;
  try {
    pilotReport='timing-pilot-'+slot+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
    writeFileSync(join(dir,pilotReport),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log('  Timing pilot '+report.status+': '+report.count+' / '+report.target+' transitions. Report: .private / '+pilotReport);
  } catch {console.log('  Timing pilot finished but its report could not be written. See Flight Deck.');}
  return true;
}
function consoleInput() {
  if(!process.stdin.isTTY)return;
  console.log('  status   open   code   start 1   pause 2   resume 2   stop 1   stopAll   trace   quit');
  terminal=createInterface({input:process.stdin,output:process.stdout,prompt:'  deck > '});
  terminal.on('line',async line=>{
    const [action,id]=line.trim().split(/\s+/);
    try {
      if(action==='quit')return void shutdown();
      if(action==='open')openDeck();
      else if(action==='trace')beginTimingTrace();
      else if(action==='code')console.log('  Local one-time access for 90 seconds only  '+deck.issue());
      else if(['pause','resume','stop','start','stopAll','retry','toggleReload','enableStandby','disableStandby','newLog'].includes(action)){
        if(action==='newLog')console.log('Use Flight Deck to review and confirm the change.');
        else console.log('  '+await runtime.control(action,id));
      }else if(action&&action!=='status')console.log('  Unknown command. Use status to check lanes.');
      display();
    }catch{console.log('  Action unavailable. Check Flight Deck on this PC.');}
    if(!stopping)terminal.prompt();
  });
  terminal.prompt();
}
async function confirmGameVisible({remainingMs,signal}){
  if(remainingMs<=0||signal?.aborted)return false;
  const rl=createPrompt({input:process.stdin,output:process.stdout});
  const timeout=AbortSignal.timeout(Math.max(1,Math.ceil(remainingMs)));
  const stop=signal?AbortSignal.any([signal,timeout]):timeout;
  const done=new AbortController();
  rl.once('close',()=>done.abort());
  try{
    const response=await rl.question('Handle any browser prompt yourself, dismiss the promo, and restore the visible game. Press ENTER here only when the game is clear. ',{signal:AbortSignal.any([stop,done.signal])});
    return response.trim()==='';
  }catch{return false;}
  finally{rl.close();}
}
async function main(){
  if([...args].some(x=>!['--review','--live-check','--console','--autostart','--timing-trace','--lane-a-only','--lane-b-only','--timing-diagnostic','--observe-gaps','--timing-pilot','--shape-check'].includes(x))||(args.has('--lane-b-only')&&args.has('--lane-a-only'))||(review&&probe)||(pilotMode&&(review||probe||autoDiagnostic))||(autoDiagnostic&&(review||probe||args.has('--timing-trace')))){
    console.error('See README.md for launcher options.');process.exitCode=1;return;
  }
  if(autoDiagnostic){
    const {checkTiming}=await import('./diagnostic.mjs');
    const stop=new AbortController();
    for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,()=>stop.abort());
    const observe=args.has('--observe-gaps');
    const report=await checkTiming({root,observe,shapeCheck:args.has('--shape-check'),confirmVisible:args.has('--shape-check')?confirmGameVisible:undefined,waitMs:args.has('--shape-check')?300000:120000,durationMs:observe?900000:60000,slot:args.has('--lane-b-only')?'B':'A',signal:stop.signal});
    if(report.verdict)console.log('\n'+report.verdict);
    console.log(report.reason);
    if(report.name)console.log('Send this file: diagnostics / '+report.name);
    process.exitCode=!report.ok?2:report.verdict&&report.outcome!=='visual_pair_seen'?3:0;
    return;
  }
  deck=new DeckServer({mode:review?'replay':'live',review,shutdown});
  // Reserve the fixed loopback port before touching the live database or launching any observer.
  try{await deck.listen(port);}catch(e){
    console.error(e.code==='EADDRINUSE'?'Flight Deck port is in use. Return to the original Flight Deck window or console. No extra observer started.':'Cannot reserve the local dashboard port.');
    process.exitCode=2;return;
  }
  if(review){
    deck.replayData();
    console.log('Local fixture only. No live access. '+deck.url);
    deadline=setTimeout(()=>void shutdown(),20*60*1000);return;
  }
  mkdirSync(dir,{recursive:true});
  if(lstatSync(dir).isSymbolicLink())throw Error();
  const settingsFile=join(dir,'settings.json');
  const settings=existsSync(settingsFile)?JSON.parse(readFileSync(settingsFile,'utf8')):{};
  const bounded=(n,min,max,fallback)=>Number.isInteger(n)&&n>=min&&n<=max?n:fallback;
  journal=new Store(dir,{minFreeBytes:bounded(settings.reserveMiB,256,102400,256)*1048576});
  if(probe) {
    // Disposable single-profile probe. Does not open the other lanes or read existing sessions.
    const {Engine}=await import('./engine.mjs');
    const config=new Engine(journal).config();config.accounts[1].intent='stop';journal.saveState(config);
  }
  if(args.has('--timing-trace'))beginTimingTrace();
  runtime=new Runtime(journal,{startupSlot:(args.has('--lane-a-only')||args.has('--lane-b-only')||pilotMode)?slot:null,timingTrace:{emit:(...args)=>timingTrace?.emit(...args)},startVisual:settings.visual===false?null:startVisual,
    logFiles:bounded(settings.logFiles,0,10,3),logBytes:bounded(settings.logKiB,64,4096,512)*1024});
  deck.runtime=runtime;
  if(!probe)try{await deck.privateListen(readNetwork(dir));}catch{
    deck.networkWarning='Private HTTPS unavailable. Check the adapter, certificate and network configuration.';
    console.log('  '+deck.networkWarning);
  }
  console.log('\n  VIATOR   /   FLIGHT RECORDER    R6 OFFICIAL\n  Observation only   '+deck.url);
  console.log('  '+(probe?'Dedicated single-account readiness check. No automated sign-in.':'Keep this recorder running. Closing the dashboard is safe.'));
  runtime.begin();
  if(pilotMode){
    console.log('  Lane '+slot+' timing pilot. Keep the game restored for ten clean transitions.');
    const waitingSince=performance.now();
    pilotTimer=setInterval(()=>{
      const engine=runtime.engine,lane=engine.lanes.find(l=>l.slot===slot);
      if(!pilotBegan&&lane?.covered&&engine.get(lane.account).status==='ready'&&engine.beginTimingPilot(slot))
        pilotBegan=performance.now();
      if(!pilotBegan&&performance.now()-waitingSince>=120000){
        console.log('  No confirmed lane within two minutes. Use Timing Check for a trace without writing rounds.');
        clearInterval(pilotTimer);void shutdown(2);return;
      }
      if(pilotBegan&&performance.now()-pilotBegan>=15*60*1000)engine.endTimingPilot('timed-out');
      if(finishPilot())clearInterval(pilotTimer);
    },250);pilotTimer.unref();
  }
  if(probe){
    const began=Date.now();
    while(Date.now()-began<35000&&!stopping) {
      await delay(400);
      const a=runtime.engine.get('1');
      if(['blocked','error','disconnected','ready','login','releasing'].includes(a.status))break;
    }
    display();const a=runtime.engine.get('1');
    console.log('  Windows session  '+runtime.engine.session.reason);
    console.log('  Result  '+a.status+'   '+a.reason);
    return shutdown(a.status==='ready'&&a.lastVerifiedAt?0:2);
  }
  if(!consoleMode)try{openDeck();}catch{console.log('  Run code here to authenticate a local dashboard tab.');}
  if(!args.has('--autostart'))consoleInput();
}
if(!autoDiagnostic){process.once('SIGINT',()=>void shutdown());process.once('SIGTERM',()=>void shutdown());
process.once('SIGHUP',()=>void shutdown());}
main().catch(async()=>{console.error('Could not start the recorder. Check the local data folder, settings, browser and disk reserve.');await shutdown(1);});
