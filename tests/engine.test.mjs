import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {Engine} from '../src/engine.mjs';
import {packet,makeReplay} from '../fixtures/traffic.mjs';

function rig(t) {
  const dir=mkdtempSync(join(tmpdir(),'viator-unit-'));
  const store=new Store(dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  let now=Date.parse('2026-12-19T11:59:00Z');
  const clock=()=>new Date(now).toISOString(), step=(n=100)=>{now+=n;return clock();};
  const e=new Engine(store,{clock,mode:'fixture'});
  const send=(id,s,off=0,count=1)=>e.receive(id,packet(step(),s,off,{count}));
  const both=()=>{send('1','A');send('2','B');assert.equal(e.view().coverage,2);};
  const release=id=>{e.control('pause',id);assert.equal(e.get(id).released,false);e.take();e.released(id,true);};
  e.startAll();assert.equal(e.take().length,2);
  return {e,clock,store,send,both,step,release};
}
test('two histories, duplicate withheld, only the duplicate reloads by default after pacing, capped',t=>{
  const {e,send,step}=rig(t);
  send('1','A');send('2','A');assert.equal(e.view().coverage,1);assert.equal(e.view().counts.rounds,1);
  assert.equal(e.get('2').allowReload,true);send('2','A');assert.deepEqual(e.take(),[]);
  for(let i=0;i<3;i++) {
    step(31000);send('1','A',i+1);send('2','A',i+1);
    assert.deepEqual(e.take(),i<2?[{account:'2',action:'reload'}]:[]);
  }
  send('2','B');assert.equal(e.view().coverage,2);assert.equal(e.view().counts.rounds,5);
});
test('paused owner cannot race replacement. duplicate standby, later continuity and resumed standby',t=>{
  const {e,send,both,release}=rig(t);both();e.control('enableStandby','3');release('2');
  assert.deepEqual(e.take(),[{account:'3',action:'open'}]);
  send('3','A');assert.equal(e.get('3').status,'duplicate');send('1','A',1);
  send('3','B',1,2);assert.equal(e.view().lanes[1].account,'3');assert.equal(e.view().counts.rounds,4);
  assert.equal(e.view().gaps.length,1);assert.ok(e.view().gaps[0].end);
  e.control('resume','2');send('2','B',2);assert.equal(e.view().counts.rounds,4);
  assert.equal(e.get('2').status,'standby');assert.equal(e.view().coverage,2);
});
test('symmetric handoff, disconnected former owner becomes standby',t=>{
  const {e,send,both,step}=rig(t);both();e.control('enableStandby','3');
  e.receive('1',{at:step(),status:'disconnected',reason:'Connection closed'});e.take();e.released('1',true);
  send('2','B',1);send('3','A',1);
  assert.equal(e.view().lanes[0].account,'3');assert.equal(e.get('1').status,'standby');assert.equal(e.view().coverage,2);
});
test('unmatched rounds stay unsaved, no takeover without explicit new log',t=>{
  const {e,send,both,release,store}=rig(t);both();e.control('enableStandby','3');release('2');send('3','C');
  assert.equal(store.getRound('unmatched-3','710000'),null);
  assert.equal(e.get('3').status,'unmatched');assert.equal(e.view().counts.rounds,2);assert.equal(e.view().coverage,1);
  assert.equal(e.view().lanes[1].account,'2');e.control('newLog','3');send('3','C',1);
  assert.equal(e.view().lanes[1].source,'B-2');assert.equal(e.view().counts.bySource['B-2'],1);
  const rows=e.view().rounds.filter(r=>r.source==='B-2');
  assert.deepEqual(rows.map(r=>[r.id,r.backfill]),[['710001',false]]);
  assert.equal(e.view().counts.bySource.B,1);
});
test('blocked sign-in stops further processing, release failure is never manual approval',t=>{
  const {e,send,both,step}=rig(t);both();
  e.receive('2',{at:step(),status:'blocked',reason:'Verification required'});send('2','B',1);
  assert.equal(e.view().counts.rounds,2);assert.equal(e.view().coverage,1);
  e.control('pause','2');e.take();e.released('2',false);
  assert.equal(e.get('2').released,false);assert.equal(e.get('2').status,'error');
  assert.throws(()=>e.control('resume','2'));
});
test('display stall is not a session failure. explicit pause does not stop the other lane',t=>{
  const {e,step,send,both,release}=rig(t);both();e.control('enableStandby','3');
  e.receive('2',{at:step(),status:'stalled',reason:'Waiting for rendering'});e.tick();
  assert.deepEqual(e.take(),[]);send('1','A',1);send('2','B',1);assert.equal(e.view().coverage,2);
  release('1');send('2','B',2);assert.equal(e.view().counts.bySource.B,3);assert.equal(e.view().coverage,1);
});
test('restart retains roles, paused account, continuity requirement and idempotency',t=>{
  const {store,e,both,release,clock}=rig(t);both();release('2');
  const next=new Engine(store,{clock});next.startAll();
  assert.deepEqual(next.take(),[{account:'1',action:'open'}]);
  next.receive('1',packet(clock(),'A',0,{count:1}));assert.equal(next.view().counts.rounds,2);assert.equal(next.view().coverage,0);
  next.receive('1',packet(clock(),'A',1,{count:1}));
  next.control('resume','2');next.receive('2',packet(clock(),'C',0,{count:1}));
  assert.equal(next.get('2').status,'unmatched');assert.equal(next.view().coverage,1);
});
test('disabled desktop, sleep gap, and disk reserve interrupt intake',t=>{
  const {e,both,send}=rig(t);both();e.sessionChange({ok:false,reason:'Windows unavailable'});
  send('1','A',1);assert.equal(e.view().coverage,0);assert.equal(e.view().counts.rounds,2);
  e.sessionChange({ok:true,reason:'Active'});send('1','A',1);send('2','B',1);assert.equal(e.view().coverage,2);
  e.diskFault();assert.equal(e.view().coverage,0);assert.throws(()=>e.control('start','2'));
});
test('replay crosses midnight with bracketed rounds and a reviewed handoff',t=>{
  const replay=makeReplay();t.after(()=>replay.close());const s=replay.engine.view();
  assert.equal(s.coverage,2);assert.equal(s.hours.length,2);
  assert.ok(s.events.some(e=>e.type==='handoff'));assert.ok(s.rounds.some(r=>r.start&&r.end));
});

test('turning reload off persists and still withholds duplicate coverage',t=>{
  const {e,send,step,store,clock}=rig(t);
  e.control('toggleReload','2');
  send('1','A');send('2','A');step(31000);send('1','A',1);send('2','A',1);
  assert.deepEqual(e.take(),[]);assert.equal(e.view().coverage,1);
  assert.equal(e.view().counts.rounds,2);
  assert.equal(new Engine(store,{clock}).get('2').allowReload,false);
});

test('local account labels are private, persistent and not retroactively applied',t=>{
  const {e,send,step,store,clock}=rig(t);
  send('1','A');
  step();e.control('setAccountName','1','Account Alpha');
  send('1','A',1);
  step();e.control('setAccountName','1','Account Bravo');
  send('1','A',2);
  const local=e.view({localNames:true});
  assert.equal(local.accounts[0].displayName,'Account Bravo');
  assert.deepEqual(local.rounds.filter(r=>r.account==='1').map(r=>r.displayName),['Account Bravo','Account Alpha',undefined]);
  assert.ok(!JSON.stringify(e.view()).includes('Account Alpha'));
  assert.ok(!JSON.stringify(store.recent()).includes('Account Alpha'));
  assert.throws(()=>e.control('setAccountName','1','https://example.invalid'));
  const next=new Engine(store,{clock});
  assert.equal(next.view({localNames:true}).accounts[0].displayName,'Account Bravo');
});
test('rereading an existing card cannot advance fresh verification',t=>{
  const {e,send,step}=rig(t);
  send('1','A');
  const initial=e.get('1').lastVerifiedAt;
  step(10_000);send('1','A');
  assert.equal(e.get('1').lastVerifiedAt,initial);
  send('1','A',1);
  assert.notEqual(e.get('1').lastVerifiedAt,initial);
});
test('multiplier-only resemblance does not grant automatic standby ownership',t=>{
  const {e,send,both,release,step}=rig(t);both();
  e.control('enableStandby','3');release('2');e.take();
  send('1','A',1);
  const sample=packet(step(),'B',1);
  sample.window=sample.window.map(x=>({...x,id:null}));
  e.receive('3',sample);
  assert.equal(e.get('3').status,'unmatched');
  assert.equal(e.view().lanes[1].account,'2');
});
test('watchdog logs stale proof once even while the browser still sends samples',t=>{
  const {e,send,step}=rig(t);
  send('1','A');
  for(let i=1;i<=40;i++) {step(4000);send('1','A',Math.floor(i/5),0);e.tick();}
  assert.equal(e.get('1').status,'ready');
  assert.equal(e.view().accounts[0].proofStalled,true);
  assert.equal(e.view().coverage,0);
  assert.equal(e.view().events.filter(x=>x.type==='verification_stalled').length,1);
  send('1','A',9,1);
  assert.equal(e.view().accounts[0].proofStalled,false);
  assert.equal(e.view().events.filter(x=>x.type==='verification_recovered').length,1);
});

test('tab detour retries, holds multiplier-only overlap, and reattaches on official IDs',t=>{
  const {e,send,both,step,store}=rig(t);both();
  e.receive('1',{at:step(),status:'away',reason:'The dedicated tab left Aviator'});
  assert.equal(e.view().coverage,1);
  step(2999);e.tick();assert.deepEqual(e.take(),[]);
  step(1);e.tick();assert.deepEqual(e.take(),[{account:'1',action:'returnToGame'}]);
  send('2','B',1);
  const weak=packet(step(),'A',1,{count:1});
  weak.window=weak.window.map(({value})=>({value,id:null}));
  e.receive('1',weak);
  assert.equal(e.get('1').status,'unmatched');
  assert.equal(store.getRound('A','412561'),null);
  send('2','B',1);
  send('1','A',1);
  assert.equal(e.get('1').status,'ready');
  assert.equal(e.view().coverage,2);
  assert.ok(store.getRound('A','412561'));
});

test('Pause and Stop both cancel a due dedicated tab return',t=>{
  for(const action of ['pause','stop']){
    const {e,both,step}=rig(t);both();
    e.receive('1',{at:step(),status:'away'});
    step(3000);e.tick();
    e.control(action,'1');assert.deepEqual(e.take(),[{account:'1',action:'close'}]);
    e.released('1',true);step(180000);e.tick();
    assert.ok(!e.take().some(({account})=>account==='1'));
  }
});

test('Lane A diagnostic startup does not open or alter the other account',t=>{
  const {store,clock}=rig(t);
  const e=new Engine(store,{clock});
  e.startAll('A');
  assert.deepEqual(e.take(),[{account:'1',action:'open'}]);
  assert.equal(e.get('2').intent,'run');
  assert.equal(e.get('2').released,true);
  assert.equal(e.get('2').status,'stopped');
});

test('temporary loss keeps retrying with capped intervals, never after an access block',t=>{
  const {e,both,step}=rig(t);both();
  e.receive('1',{at:step(),status:'away'});
  for(const delay of [3000,12000,30000,60000,120000,300000,300000]){
    step(delay-1);e.tick();assert.deepEqual(e.take(),[]);
    step(1);e.tick();assert.deepEqual(e.take(),[{account:'1',action:'returnToGame'}]);
  }
  e.receive('1',{at:step(),status:'blocked',reason:'Access or verification required'});
  step(600000);e.tick();assert.deepEqual(e.take(),[]);
  assert.equal(e.get('1').halt,true);
});

test('the dedicated window reopens after repeated ordinary disconnects until Stop',t=>{
  const {e,both,step}=rig(t);both();
  for(const delay of [15000,45000,120000,300000,300000]){
    e.receive('1',{at:step(),status:'disconnected'});
    assert.deepEqual(e.take(),[{account:'1',action:'close'}]);
    e.released('1',true);
    step(delay-1);e.tick();assert.deepEqual(e.take(),[]);
    step(1);e.tick();assert.deepEqual(e.take(),[{account:'1',action:'open'}]);
  }
  e.receive('1',{at:step(),status:'disconnected'});
  e.take();e.released('1',true);
  e.control('stop','1');e.take();e.released('1',true);
  step(600000);e.tick();assert.deepEqual(e.take(),[]);
});


test('only a duplicate of the other running lane reloads while the saved checkpoint stays intact',t=>{
 const {e,send,both,step,release,store}=rig(t);both();
 const checkpoint=store.checkpoints().B;
 e.control('enableStandby','3');release('2');e.take();
 send('3','C');
 assert.equal(e.get('3').status,'unmatched');
 assert.deepEqual(store.checkpoints().B,checkpoint);
 assert.equal(store.getRound('unmatched-3','710000'),null);
 assert.equal(e.get('3').checkpointRetryAt,null);
 send('1','A',1);send('3','A',1);
 assert.equal(e.get('3').status,'duplicate');
 for(let pass=0;pass<4;pass++){
   step(3600);send('1','A',1);send('3','A',1);e.tick();
   if(pass<3)assert.deepEqual(e.take(),[]);
 }
 assert.deepEqual(e.take(),[{account:'3',action:'reloadCheckpoint'}]);
 send('3','B',1);
 assert.equal(e.get('3').status,'ready');
 assert.equal(e.get('3').checkpointRetryAt,null);
 assert.equal(e.view().lanes[1].account,'3');
});
