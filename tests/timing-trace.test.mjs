import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTimingTrace} from '../src/timing-trace.mjs';
import {Store} from '../src/store.mjs';
import {Engine,liveTimingState} from '../src/engine.mjs';
import {packet} from '../fixtures/traffic.mjs';
import {BrowserLane} from '../src/browser.mjs';

// Windows holds SQLite handles until close. Use a single cleanup hook so
// directory removal cannot run before the connection has been released.
function testStore(t) {
  const dir=mkdtempSync(join(tmpdir(),'timing-trace-'));
  const db=new Store(dir);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  return db;
}
function scratch(t) {
  const dir=mkdtempSync(join(tmpdir(),'timing-trace-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('trace is opt-in, finite and contains only relative time and whitelisted metadata',t=>{
  const dir=scratch(t);let ms=1000;
  const trace=openTimingTrace(dir,{durationMs:1000,now:()=>ms,maxBytes:1024});
  trace.emit('1','frame',{phase:'ended',source:'dom',value:'2.34',roundId:'7654321',account:'VeryPrivate',
    at:'2026-12-20T13:14:01.800Z',url:'https://example.invalid',reason:'secret token',finalRead:true});
  trace.emit('secretname','page-text',{text:'Never saved'});
  trace.emit('secretname','cue',{source:'secret method',phase:'secret phase'});
  ms+=1001;trace.emit('1','frame',{phase:'flying'});
  trace.close();
  const bytes=readFileSync(join(dir,trace.name),'utf8');
  const rows=bytes.trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows,[{ms:0,event:'start'},{ms:0,event:'frame',channel:1,phase:'ended',source:'dom',finalRead:true},
    {ms:0,event:'cue'},{ms:1001,event:'stop'}]);
  assert.ok(bytes.length<1024);
});
test('bounded trace stops writing at byte cap',t=>{
  const dir=scratch(t), trace=openTimingTrace(dir,{maxBytes:1024});
  for(let n=0;n<500;n++)trace.emit('1','cue',{source:'window',phase:'unknown'});
  trace.close();
  const bytes=readFileSync(join(dir,trace.name),'utf8');
  assert.ok(bytes.length<=1024); assert.ok(bytes.length>512);
  for(const line of bytes.trim().split('\n'))assert.doesNotThrow(()=>JSON.parse(line));
});
test('passive frame arrives before card probe and confirmed flying defers only the probe',async()=>{
  const local='http://127.0.0.1:44111/game';
  const lane=new BrowserLane({account:'1',profile:'test-only',fixtureUrl:local,executablePath:'not-started'});
  lane.active=true;const frame={};
  let phase='flying';
  lane._read=async()=>({status:'ready',frame,phase,at:new Date().toISOString(),values:['2.00','3.00']});
  const sequence=[];
  lane._proof=async()=>{sequence.push('proof');return {reason:'No completed card responded'};};
  const first=await lane.sample({onFrame:e=>{sequence.push(e.phase);return {observed:true,deferProof:true};}});
  assert.deepEqual(sequence,['flying']);assert.equal(first.proofDeferred,true);assert.equal(first.phaseObserved,true);
  phase='ended';lane.lastProbe=Date.now()-5100;
  await lane.sample({onFrame:e=>{sequence.push(e.phase);return {observed:true};}});
  assert.deepEqual(sequence,['flying','ended','proof']);
});
test('engine journals validated brackets from early passive frames, not delayed proof response times',t=>{
  const store=testStore(t),dir=store.dir;
  const base=Date.parse('2026-12-19T11:59:00Z');let now=base;
  const at=n=>new Date(base+n).toISOString();
  const clock=()=>new Date(now).toISOString();
  const trace=openTimingTrace(dir);t.after(()=>trace.close());
  const e=new Engine(store,{clock,timingTrace:trace});
  e.startAll();e.take();
  const old=packet(at(0),'A',0,{count:1});e.receive('1',old);
  assert.equal(e.owner(e.get('1')).covered,true);
  const receive=(n,phase,off,after,final)=>{
    const phaseView=packet(at(n),'A',off,{count:1});
    const frame={...phaseView,phase,rounds:[],liveFinal:final};
    now=base+n;
    const flags=e.phaseFrame('1',frame);
    assert.equal(flags?.observed,true);
    now=base+n+after;
    const r=phaseView.rounds.map(row=>({...row,at:clock(),backfill:true}));
    e.receive('1',{...frame,phaseObserved:true,rounds:off?r:[]});
  };
  receive(200,'waiting',0,0);
  receive(500,'flying',0,0);
  receive(850,'ended',1,1900);
  const id=packet(at(850),'A',1,{count:1}).rounds[0].id;
  const row=store.getRound('A',id);
  assert.equal(row.start.from,at(200));assert.equal(row.start.to,at(500));
  assert.equal(row.end.from,at(500));assert.equal(row.end.to,at(850));
  assert.equal(row.at,at(2750));assert.equal(row.backfill,true);
  e.sessionChange({ok:false,reason:'locked'});now=base+3000;
  assert.equal(e.phaseFrame('1',{...old,at:at(3000),phase:'waiting'}),null);
  trace.close();
  const evidence=readFileSync(join(dir,trace.name),'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(evidence.find(r=>r.event==='observed_start'));
  assert.ok(evidence.find(r=>r.event==='observed_end'));
  assert.ok(evidence.find(r=>r.event==='chip_pinned'));
  assert.ok(evidence.find(r=>r.event==='timing_linked'));
  assert.ok(evidence.find(r=>r.event==='reject'&&r.reason==='lease'));
  assert.ok(!JSON.stringify(evidence).includes(id));
});

test('visual path reports bounded stage names without screen contents', t=>{
  const dir=scratch(t);const trace=openTimingTrace(dir,{now:()=>42});
  trace.emit('1','visual_path',{source:'window',reason:'frame_accepted',url:'private',text:'private',width:500,pixels:'private'});
  trace.emit('1','visual_path',{source:'window',reason:'cue_parsed',phase:'ended',value:'9.30',at:'absolute'});
  trace.emit('1','visual_path',{source:'arbitrary text',reason:'arbitrary text'});
  trace.close();
  const rows=readFileSync(join(dir,trace.name),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.slice(1,-1),[
    {ms:0,event:'visual_path',channel:1,source:'window',reason:'frame_accepted'},
    {ms:0,event:'visual_path',channel:1,phase:'ended',source:'window',reason:'cue_parsed'},
    {ms:0,event:'visual_path',channel:1}
  ]);
});

test('live timing health separates recent cues, no frames, and inactive lanes',()=>{
  const now='2026-12-20T12:00:02.000Z';
  const info={status:'ready',tracker:{previous:{phase:'flying',at:'2026-12-20T12:00:01.000Z'}},
    visual:{reason:'No fresh game pixels. Timing may be unknown.'}};
  assert.equal(liveTimingState(info,now),'working');
  assert.equal(liveTimingState(info,'2026-12-20T12:00:04.000Z'),'no-frames');
  assert.equal(liveTimingState({...info,tracker:{},visual:{reason:'Game window OCR'}},now),'waiting');
  assert.equal(liveTimingState({...info,status:'paused'},now),'inactive');
  assert.equal(liveTimingState({...info,tracker:{},visual:{reason:'English Windows OCR is unavailable.'}},now),'unavailable');
});

test('timing pilot caps at ten lane A gaps and ignores lane B and unmatched samples',t=>{
 const store=testStore(t);
 const e=new Engine(store);const a=e.get('1'),b=e.get('2');
 Object.assign(a,{status:'ready',resetRequired:false,released:false});
 Object.assign(b,{status:'ready',resetRequired:false,released:false});
 e.owner(a).covered=e.owner(b).covered=true;
 assert.equal(e.view().timingPilot,null);
 assert.equal(e.beginTimingPilot(),true);
 b.tracker.gapObserver({gapMs:4000,source:'window'});
 assert.equal(e.view().timingPilot.count,0);
 a.resetRequired=true;a.tracker.gapObserver({gapMs:4000,source:'window'});a.resetRequired=false;
 assert.equal(e.view().timingPilot.count,0);
 for(let i=0;i<11;i++)a.tracker.gapObserver({gapMs:8000+i,source:'window'});
 const p=e.view().timingPilot;
 assert.equal(p.count,10);assert.equal(p.status,'complete');assert.equal(p.medianMs,8004.5);
 assert.deepEqual(p.rangeMs,[8000,8009]);
 assert.ok(p.samples.every(x=>Object.keys(x).join(',')==='gapMs,source'));
});

test('visual frame age is independent from round verification and rejects old callbacks',t=>{
 const store=testStore(t);
 const now='2026-12-20T12:00:10.000Z',e=new Engine(store,{clock:()=>now});
 const a=e.get('1');Object.assign(a,{status:'ready',released:false,resetRequired:false,lastVerifiedAt:now});
 assert.equal(e.view().accounts[0].lastFreshFrameAt,null);
 e.visualFrame('1','2026-12-20T12:00:09.000Z');
 assert.equal(e.view().accounts[0].lastFreshFrameAt,null);
 const fresh='2026-12-20T12:00:09.800Z';
 e.visualFrame('1',fresh);
 e.visualFrame('1','2026-12-20T12:00:09.600Z');
 assert.equal(e.view().accounts[0].lastFreshFrameAt,fresh);
 e.outage(e.owner(a),'Interrupted');
 e.visualFrame('1',now);
 assert.equal(e.view().accounts[0].lastFreshFrameAt,fresh);
});

test('native window selection reasons survive the trace without window identifiers',t=>{
  const dir=scratch(t),trace=openTimingTrace(dir);
  const suffixes=['missing','hidden','ambiguous','minimized','enumeration'];
  for(const suffix of suffixes) trace.emit('1','visual_path',{source:'window',reason:'capture_window_'+suffix,title:'Private title',hwnd:12345});
  trace.close();
  const raw=readFileSync(join(dir,trace.name),'utf8');
  assert.doesNotMatch(raw,/Private title|hwnd|12345/);
  const reasons=raw.trim().split('\n').map(JSON.parse).filter(r=>r.event==='visual_path').map(r=>r.reason);
  assert.deepEqual(reasons,suffixes.map(s=>'capture_window_'+s));
});
