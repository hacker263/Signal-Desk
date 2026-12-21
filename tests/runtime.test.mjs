import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Store} from '../src/store.mjs';
import {Engine} from '../src/engine.mjs';
import {Runtime} from '../src/runtime.mjs';
import {packet} from '../fixtures/traffic.mjs';
const utc=()=>new Date().toISOString();
const newStore=t=>{
  const dir=mkdtempSync(join(tmpdir(),'Flight-Runtime-'));const s=new Store(dir);
  t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true,maxRetries:4});});return s;
};
const deferred=()=>{let finish;const promise=new Promise(resolve=>finish=resolve);return {promise,finish};};
async function until(condition){
  const start=Date.now();
  while(!condition()&&Date.now()-start<5000)await sleep(35);
  assert.ok(condition(),'Event was not observed within five seconds');
}
test('late samples cannot cross a release barrier and the other writer keeps recording',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'Flight-Runtime-'));const store=new Store(dir);
  const delayed=deferred(),close=deferred();let first=false,two=0,opens=0;
  const app=new Runtime(store,{mode:'fixture',intervalMs:80,monitor:cb=>{cb({ok:true,reason:'Fixture'});return ()=>{};},
    laneFactory:({account})=>({
      async open(){if(account==='1')opens++;},
      async sample(){
        if(account==='2')return packet(utc(),'B',two++,{count:1});
        if(!first){first=true;return packet(utc(),'A',0,{count:1});}
        if(opens===1){await delayed.promise;return packet(utc(),'A',1,{count:1});}
        return packet(utc(),'A',2,{count:1});
      },
      async close(){if(account==='1')await close.promise;}
    })});
  t.after(async()=>{delayed.finish();close.finish();await app.shutdown();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:4});});
  app.begin();await until(()=>first&&two>=2&&app.workers.get('1').task);
  const pause=app.control('pause','1');const n=two;
  assert.equal(app.engine.get('1').released,false);
  assert.equal(app.engine.get('1').status,'releasing');assert.ok(store.loadState().accounts[0].releasePending);
  await assert.rejects(app.control('resume','1'),/progress/);
  delayed.finish();await until(()=>two>n+1);close.finish();await pause;
  assert.equal(app.engine.get('1').released,true);assert.equal(app.engine.get('1').status,'paused');
  assert.equal(store.getRound('A','412561'),null);assert.ok(store.getRound('A','412560'));
  assert.equal(store.loadState().accounts[0].releasePending,false);
  await app.control('resume','1');await until(()=>app.view().coverage===2);
  assert.equal(opens,2);assert.ok(store.getRound('A','412562'));
  await app.control('stopAll');assert.equal(app.view().coverage,0);
  assert.equal(app.engine.accounts.every(a=>a.released),true);
});
test('interrupted release requires local confirmation even if the process restarted',t=>{
  const store=newStore(t), before=new Engine(store);before.startAll();before.take();
  before.receive('1',packet(utc(),'A',0,{count:1}));before.control('pause','1');
  const next=new Engine(store);next.startAll();
  assert.equal(next.get('1').released,false);assert.equal(next.get('1').unknownRelease,true);
  assert.throws(()=>next.control('resume','1'),/Confirm closure/);
  next.control('confirmClosed','1');
  assert.equal(next.get('1').released,true);assert.equal(next.get('1').status,'paused');
  assert.ok(next.view().events.find(e=>e.type==='release_review'));
});
test('DOM polls never narrow OCR brackets, and a raw history alone cannot create a boundary',t=>{
  let ms=Date.parse('2026-12-18T21:59:00Z');
  const next=n=>new Date(ms+=n).toISOString(),clock=()=>next(0);
  const store=newStore(t), e=new Engine(store,{clock});e.startAll();e.take();
  const strip=(offset,count=0)=>e.receive('1',{...packet(next(65),'A',offset,{count,phase:'unknown'}),visual:{rect:{},viewport:{}}});
  const cue=phase=>{const at=next(50);e.cue('1',{phase,at,method:'window'});return at;};
  strip(0,1);const wait=cue('waiting');strip(0);const fly=cue('flying');strip(0);const end=cue('ended');
  strip(1,1);const r=store.getRound('A','412561');
  assert.deepEqual([r.start?.from,r.start?.to,r.end?.from,r.end?.to],[wait,fly,fly,end]);
  assert.match(r.start.provenance,/window/);
  strip(2,1);assert.equal(store.getRound('A','412562').end,null);
});
test('multiple stale or missing proofs never count as current coverage',t=>{
  let ms=Date.parse('2026-12-18T21:59:00Z');
  const clock=()=>new Date(ms).toISOString(),store=newStore(t), e=new Engine(store,{clock});
  e.startAll();e.take();
  for(const [id,source] of [['1','A'],['2','B']])e.receive(id,packet(clock(),source,0));
  assert.equal(e.view().coverage,0);
  ms+=100;
  for(const [id,source] of [['1','A'],['2','B']])e.receive(id,packet(clock(),source,1,{count:1}));
  assert.equal(e.view().coverage,2);ms+=5100;assert.equal(e.view().coverage,0);
  e.tick();assert.equal(e.get('2').status,'stalled');assert.equal(e.take().length,0);
});
test('a frozen display halts evidence health without triggering a standby or a reload',t=>{
  let ms=Date.parse('2026-12-18T21:59:00Z');
  const clock=()=>new Date(ms).toISOString(),e=new Engine(newStore(t),{clock});
  e.startAll();e.take();e.control('enableStandby','3');e.control('toggleReload','1');
  e.receive('1',packet(clock(),'A',0,{count:1}));
  for(let i=0; i<41;i++){ms+=4000;e.receive('1',packet(clock(),'A',0));e.tick();}
  assert.equal(e.get('1').status,'stalled');assert.equal(e.view().coverage,0);assert.deepEqual(e.take(),[]);
  ms+=100;e.receive('1',packet(clock(),'A',1,{count:1}));
  assert.equal(e.get('1').status,'ready');assert.equal(e.view().coverage,1);
});
test('log rotation and retention are independent of durable records',t=>{
  const store=newStore(t);const app=new Runtime(store,{logFiles:2,logBytes:108});
  for(let i=0;i<26;i++)app.log('test_event','1');
  assert.equal(readdirSync(store.dir).filter(f=>f.startsWith('recorder.log')).length,2);
  assert.match(readFileSync(join(store.dir,'recorder.log'),'utf8'),/test_event/);
  assert.equal(store.recent().counts.rounds,0);
});

test('resize, expired capture and a late old close do not cross recovery; the next round saves exactly once',t=>{
  const startVisualHooks=[];
  const store=newStore(t), app=new Runtime(store,{mode:'fixture',startVisual:hooks=>{
    startVisualHooks.push(hooks);const stop=()=>{};stop.update=()=>{};return stop;
  }});
  let time=Date.parse('2026-12-18T21:59:00Z');
  const clock=(advance=0)=>new Date(time+=advance).toISOString();
  const engine=app.engine;engine.clock=clock;engine.startAll();engine.take();
  const w=app.workers.get('1');
  w.lane={profile:'fixture',visualTarget:()=>null};
  const visual={rect:{},viewport:{}};
  const strip=(offset,count=0,hasVisual=true)=>{
    const s={...packet(clock(40),'A',offset,{count,phase:'unknown'}),visual:hasVisual?visual:null};
    if(!hasVisual&&w.visual)app.stopVisual(w);
    engine.receive('1',s);app.visual(w,s);
  };
  const peer=(offset)=>engine.receive('2',packet(clock(30),'B',offset,{count:1}));
  const cue=(h,phase)=>{const at=clock(55);h.onCue({at,phase,method:'window'});return at;};
  strip(0,1);peer(0);
  const old=startVisualHooks[0];
  cue(old,'waiting');cue(old,'flying');old.onFreshFrame({at:clock()});
  assert.ok(engine.get('1').lastFreshFrameAt);
  old.onDiagnosticEvent('capture_geometry_changed');
  old.onDiagnosticEvent('permit_expired');
  assert.equal(engine.get('1').lastFreshFrameAt,null);
  strip(0,0,false);
  peer(1);
  strip(1,1);
  const fresh=startVisualHooks.at(-1);
  assert.notEqual(fresh,old);
  cue(old,'ended');old.onStatus({ok:true,reason:'Old view'});
  old.onFreshFrame({at:clock()});
  assert.equal(engine.get('1').lastFreshFrameAt,null);
  assert.notEqual(engine.get('1').visual?.reason,'Old view');
  assert.equal(store.getRound('A','412561').start,null);
  assert.equal(store.getRound('A','412561').end,null);
  const waiting=cue(fresh,'waiting'), fly=cue(fresh,'flying'), end=cue(fresh,'ended');
  strip(2,1);strip(2,1);peer(2);
  const r=store.getRound('A','412562');
  assert.deepEqual([r.start?.from,r.start?.to,r.end?.from,r.end?.to],[waiting,fly,fly,end]);
  assert.equal(store.recent().rounds.filter(x=>x.source==='A'&&x.id===r.id).length,1);
  assert.equal(store.recent().rounds.filter(x=>x.source==='B').length,3);
});

test('normal recorder serializes each window recheck with browser sampling without blocking another lane',async t=>{
  const store=newStore(t), probes={1:0,2:0};
  let request, gate=deferred(), entered=deferred();
  const app=new Runtime(store,{mode:'fixture',intervalMs:80,
    monitor:cb=>{cb({ok:true,reason:'Fixture'});return ()=>{};},
    startVisual:({visualTarget,profile})=>{
      if(profile.endsWith('1'))request=visualTarget;
      const stop=()=>{};stop.update=()=>{};return stop;
    },
    laneFactory:({account,profile})=>{
      let active=false;
      return {
        profile,open:async()=>{},close:async()=>{},
        async sample(){
          assert.equal(active,false);active=true;
          try{return {...packet(utc(),account==='1'?'A':'B',probes[account]++,{count:1}),visual:{}};}
          finally{active=false;}
        },
        async visualTarget(){
          assert.equal(active,false);active=true;
          entered.finish();await gate.promise;active=false;return {checked:true};
        }
      };
    }});
  t.after(async()=>{gate.finish();await app.shutdown();});
  app.begin();await until(()=>request);
  const checking=request();await entered.promise;
  const a=probes[1],b=probes[2];await until(()=>probes[2]>=b+2);
  assert.equal(probes[1],a);
  gate.finish();assert.deepEqual(await checking,{checked:true});
  await until(()=>probes[1]>a);
  assert.equal(app.engine.get('1').status,'ready');
});

test('a wedged target check retires only its lane and ignores late authorization',async t=>{
  const store=newStore(t), probes={1:0,2:0}, closes={1:0,2:0}, late=deferred();
  let checkA, checkTimeout=false;
  const app=new Runtime(store,{mode:'fixture',intervalMs:80,visualTargetTimeoutMs:60,
    monitor:cb=>{cb({ok:true,reason:'Fixture'});return ()=>{};},
    startVisual:({visualTarget,profile})=>{
      if(profile.endsWith('1'))checkA=visualTarget;
      const stop=()=>{};stop.update=()=>{};return stop;
    },
    laneFactory:({account,profile})=>({
      profile,open:async()=>{},close:async()=>{closes[account]++;},
      sample:async()=>({...packet(utc(),account==='1'?'A':'B',probes[account]++,{count:1}),visual:{}}),
      visualTarget:async()=>{checkTimeout=true;return late.promise;}
    })});
  t.after(async()=>{late.finish();await app.shutdown();});
  app.begin();await until(()=>checkA&&probes[2]>0);
  const b=probes[2];
  assert.equal(await checkA(),null);
  await until(()=>closes[1]===1&&probes[2]>b+1);
  assert.ok(checkTimeout);assert.equal(closes[2],0);
  assert.equal(app.engine.get('1').released,true);
  assert.match(app.engine.get('1').reason,/timed out/);
  late.finish({checked:true});
  assert.ok(store.getRound('A','412560'));
});

test('terminal capture helper exit clears freshness and starts a new reader after backoff',async t=>{
  const store=newStore(t), readers=[];
  const app=new Runtime(store,{mode:'fixture',startVisual:hooks=>{
    const closed=deferred(), reader=()=>{};
    reader.closed=closed.promise;reader.update=()=>{};
    readers.push({hooks,closed});
    return reader;
  }});
  const a=app.engine.get('1'), w=app.workers.get('1');
  app.engine.startAll();app.engine.take();
  const sample={...packet(utc(),'A',0,{count:1,phase:'unknown'}),visual:{}};
  app.engine.receive('1',sample);
  w.lane={profile:'fixture',visualTarget:async()=>null};
  app.visual(w,sample);
  readers[0].hooks.onFreshFrame({at:utc()});
  assert.ok(a.lastFreshFrameAt);
  readers[0].closed.finish();
  await until(()=>!w.visual);
  assert.equal(a.lastFreshFrameAt,null);
  assert.match(a.visual.reason,/Rechecking/);
  app.visual(w,sample);assert.equal(readers.length,1);
  assert.ok(w.visualRetryAt>Date.now());w.visualRetryAt=0; // Simulate passing the configured backoff.
  app.visual(w,sample);assert.equal(readers.length,2);
  readers[0].hooks.onFreshFrame({at:utc()});assert.equal(a.lastFreshFrameAt,null);
  readers[1].hooks.onFreshFrame({at:utc()});assert.ok(a.lastFreshFrameAt);
  assert.equal(w.visualFailures,0);
});

test('a declined window picker does not reopen itself',async t=>{
  const store=newStore(t), closed=deferred();
  let hooks, opens=0;
  const app=new Runtime(store,{mode:'fixture',startVisual:options=>{
    hooks=options;opens++;const stop=()=>{};stop.update=()=>{};stop.closed=closed.promise;return stop;
  }});
  const w=app.workers.get('1'), a=app.engine.get('1');
  app.engine.startAll();app.engine.take();
  const sample={...packet(utc(),'A',0,{count:1,phase:'unknown'}),visual:{}};
  app.engine.receive('1',sample);w.lane={profile:'fixture'};app.visual(w,sample);
  hooks.onDiagnosticEvent('picker_cancelled');closed.finish();
  await until(()=>!w.visual);
  assert.match(a.visual.reason,/Review locally/);
  w.visualRetryAt=0;app.visual(w,sample);
  assert.equal(opens,1);
});
