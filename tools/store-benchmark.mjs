// Explicit offline benchmark. All writes are to a freshly created scratch folder.
import { appendFileSync, closeSync, fsyncSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { Store } from '../src/store.mjs';

const temp = mkdtempSync(join(tmpdir(),'flight-bench-'));
const round2 = n => Math.round(n*100)/100;
const rss = () => round2(process.memoryUsage.rss()/1048576);
function measure(fn) {
  const start=performance.now();
  fn();
  return round2(performance.now()-start);
}
function latency(entries) {
  const ordered = [...entries].sort((a,b)=>a-b);
  return {
    medianMs: ordered[Math.floor(ordered.length/2)],
    p95Ms: ordered[Math.ceil(ordered.length*0.95)-1],
    maxMs: ordered.at(-1)
  };
}
const reports = {
  workload:'Synthetic 720 finals, two histories, one SAST hour, 25 entries per window. No browser or live feed.',
  platform:process.platform, node:process.versions.node, sqlite:process.versions.sqlite, rssBaselineMiB:rss()
};
let journal;
try {
  const batches = [];
  for (let i=0; i<720; i++) {
    const at = new Date(Date.UTC(2026,11,19,9,0,i*5)).toISOString();
    const source=i%2?'B':'A', account=i%2?'2':'1';
    const window = Array.from({length:25},(_,j)=>({
      id:String(700000+i-j*2),value:(1+((1000+i-j*2)*37%467)/100).toFixed(2)
    }));
    const {id,value} = window[0];
    const round = {id,value,at,proof:'visible-card',evidence:{cardId:id,cardValue:value,index:0}};
    batches.push({source,account,at,window,rounds:[round],checkpoint:{source,account,at,window}});
  }
  const path = join(temp,'reference.jsonl');
  const fd=openSync(path,'wx');
  try {
    reports.jsonlFsync = latency(batches.map(batch=>measure(()=>{
      appendFileSync(fd,JSON.stringify(batch)+'\n');
      fsyncSync(fd);
    })));
  } finally { closeSync(fd); }
  reports.jsonlBytes=statSync(path).size;
  reports.jsonlRebuildMs = measure(()=>{
    const ids = new Set();
    for (const line of readFileSync(path,'utf8').trimEnd().split('\n')) {
      const parsed=JSON.parse(line);
      ids.add(parsed.source+'-'+parsed.rounds[0].id);
    }
    assert.equal(ids.size,batches.length);
  });
  journal = new Store(temp);
  reports.sqliteCommit = latency(batches.map(batch=>measure(()=>{
    assert.equal(journal.commit(batch).inserted,1);
  })));
  reports.sqliteRecent = latency(Array.from({length:50},()=>measure(()=>{
    assert.equal(journal.recent().rounds.length,80);
  })));
  reports.exportMs=measure(()=>journal.flush());
  reports.exportBytes = readdirSync(journal.exportDir).reduce((n,name)=>n+statSync(join(journal.exportDir,name)).size,0);
  reports.rssSampleMiB=rss();
  journal.close();
  reports.dbBytes=statSync(join(temp,'flight.sqlite')).size;
  reports.sqliteReopenAndInspectMs=measure(()=>{
    journal = new Store(temp);
    assert.equal(journal.recent(1).counts.rounds,batches.length);
    assert.equal(journal.checkpoints().B.at,batches.at(-1).at);
  });
  assert.deepEqual(journal.flush(),[]);
  assert.equal(journal.commit(batches.at(-1)).duplicates,1);
  console.log(JSON.stringify(reports,null,2));
} finally {
  journal?.close();
  rmSync(temp,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
