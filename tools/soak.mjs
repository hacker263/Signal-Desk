// Synthetic wall-clock integration run, including one planned pause and recovery.
// No live data, external host, credential, browser or system setting is used.
import {mkdtempSync,readdirSync,readFileSync,statSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Store} from '../src/store.mjs';
import {Runtime} from '../src/runtime.mjs';
import {packet} from '../fixtures/traffic.mjs';
const duration=Number(process.argv[2]||600);
if(!Number.isInteger(duration)||duration<8||duration>86400)throw Error('Duration must be 8 to 86400 seconds.');
const dir=mkdtempSync(join(tmpdir(),'Viator-soak-'));
const store=new Store(dir),began=performance.now(), cpu=process.cpuUsage();
const seen=new Set(), samples={1:0,2:0};
function size(dir){return readdirSync(dir,{withFileTypes:true}).reduce((t,f)=>t+(f.isFile()?statSync(join(dir,f.name)).size:f.isDirectory()?size(join(dir,f.name)):0),0);}
const seconds=()=> (performance.now()-began)/1000;
const changes={1:-1,2:-1};
const sim=new Runtime(store,{mode:'fixture',monitor:cb=>{cb({ok:true,reason:'Synthetic monitor'});return ()=>{};},
  laneFactory:({account})=>({
    async open(){},async close(){},async sample(){
      const i=Math.floor(seconds()/2.5),delta=i-changes[account],source=account==='1'?'A':'B';
      const phase=seconds()%2.5<.4?'ended':seconds()%2.5<1?'waiting':'flying';
      const data=packet(new Date().toISOString(),source,i,{count:Math.min(25,Math.max(0,delta)),phase,backfill:delta>1});
      changes[account]=i;samples[account]++;
      for(const r of data.rounds)seen.add(source+':'+r.id);
      return data;
    }
  })});
const startBytes=size(dir), rss=()=>Math.round(process.memoryUsage.rss()/1048576*10)/10, baseline=rss();
let peak=baseline, paused=false, resumed=false, lateTicks=0, last=seconds(), high=0;
try {
  sim.begin();
  while(seconds()<duration) {
    await sleep(250);
    peak=Math.max(peak,rss());if(seconds()-last>1)lateTicks++;last=seconds();
    high=Math.max(high,[...sim.workers.values()].filter(w=>w.task||w.command).length);
    if(!paused&&seconds()>duration*.30) {await sim.control('pause','2');paused=true;}
    if(!resumed&&seconds()>duration*.30+Math.min(8,duration*.25)) {await sim.control('resume','2');resumed=true;}
  }
  const view=sim.view();const elapsed=+seconds().toFixed(2);
  await sim.shutdown();store.flush();
  const all=store.hours().flatMap(h=>JSON.parse(readFileSync(join(store.exportDir,h.json),'utf8')).rounds);
  const committed=new Set(all.map(r=>r.source+':'+r.id));
  const usage=process.cpuUsage(cpu);
  const result={workload:'Synthetic Windows controller + journal, no game or browser',elapsedSeconds:elapsed,
    node:process.versions.node,sqlite:process.versions.sqlite,platform:process.platform,samples,
    observed:seen.size,committed:committed.size,duplicates:all.length-committed.size,
    missedInputs:[...seen].filter(k=>!committed.has(k)).length,lateTicks,coverageAtFinish:view.coverage,
    plannedGaps:view.gaps.length,resolvedGaps:view.gaps.filter(g=>g.end).length,
    backfilled:all.filter(r=>r.backfill).length,bracketed:all.filter(r=>r.start&&r.end).length,
    rssMiB:{start:baseline,peak,finish:rss()},diskGrowthBytes:size(dir)-startBytes,
    cpuOneCorePercent:+((usage.user+usage.system)/10000/elapsed).toFixed(2),queuedPollHigh:high};
  console.log(JSON.stringify(result,null,2));
  if(result.missedInputs||result.duplicates||result.coverageAtFinish!==2||result.resolvedGaps!==1)process.exitCode=1;
} finally {await sim.shutdown();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});}
