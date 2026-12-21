import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {BrowserLane} from '../src/browser.mjs';
import {makeReplay,packet} from '../fixtures/traffic.mjs';
import {compareObserved} from '../tools/compare-observations.mjs';

test('independent observations catch missing IDs and mismatches without changing records',t=>{
  const r=makeReplay();t.after(()=>r.close());const {dir}=r.store;
  const input=join(dir,'test-observed.csv');
  const db=join(dir,'flight.sqlite');
  const before=r.store.recent().counts;
  writeFileSync(input,'source,id,value\nA,412560,1.07\nB,823080,1.13\nB,111111,2.51\n');
  const result=compareObserved(db,input);
  assert.equal(result.matched,1);assert.equal(result.backfilled,1);assert.equal(result.observed,3);
  assert.deepEqual(result.missing,[{source:'B',id:'111111'}]);
  assert.deepEqual(result.mismatches,[{source:'B',id:'823080',observed:'1.13',recorded:'5.32'}]);
  writeFileSync(input,'source,id,value\nA,412560,1.07\nA,412560,1.07');
  assert.throws(()=>compareObserved(db,input),/Duplicate/);assert.deepEqual(r.store.recent().counts,before);
});
test('standby preparation confirms the rendered game without opening any result card or taking a lease',async t=>{
  const r=makeReplay();t.after(()=>r.close());const e=r.engine;
  const before=e.view().counts.rounds;
  e.control('prepareStandby','2');assert.deepEqual(e.take(),[{action:'open',account:'2'}]);
  e.receive('2',{at:e.clock(),status:'login',reason:'Sign in'});assert.equal(e.get('2').status,'login');
  const lane=new BrowserLane({profile:'standby-only',account:'2',executablePath:'unstarted'});
  lane.active=true;lane.seq=1;
  lane._read=async()=>({frame:{},at:e.clock(),phase:'unknown',status:'ready',values:['1.20','1.35']});
  lane._proof=async()=>{throw Error('Result card accessed during preparation');};
  const ready=await lane.sample({checkOnly:true});assert.deepEqual(ready.rounds,[]);
  e.receive('2',ready);assert.deepEqual(e.take(),[{action:'close',account:'2'}]);
  e.released('2',true);
  assert.equal(e.get('2').status,'standby');assert.equal(e.view().coverage,2);
  assert.equal(e.view().counts.rounds,before);assert.equal(e.view().lanes[1].account,'3');
});
test('a moving history chip is rechecked without clicking while obscured',async()=>{
  const lane=new BrowserLane({profile:'qa-only',account:'1',executablePath:'unstarted'});
  lane.active=true;lane.seq=1;
  let attempts=0;
  lane._read=async()=>++attempts===1?{status:'stalled',reason:'The latest history result is covered'}:
    {status:'ready',at:new Date().toISOString(),values:['1.07'],phase:'unknown',frame:{}};
  lane._proof=async()=>{assert.equal(attempts,2);return {round:packet(new Date().toISOString(),'A',0,{count:1}).rounds[0]};};
  const r=await lane.sample();assert.equal(r.status,'ready');assert.equal(attempts,2);
  assert.equal(r.rounds[0].value,r.window[0].value);assert.equal(r.rounds[0].id,r.window[0].id);
});

test('independent observed timing audit checks bracket accuracy, not only presence',t=>{
  const replay=makeReplay();t.after(()=>replay.close());
  const r=replay.view().rounds.find(x=>x.start&&x.end);
  assert.ok(r);
  const csv=join(replay.store.dir,'timed-reference.csv');
  const start=new Date(r.start.from).toISOString();
  const end=new Date(Date.parse(r.end.to)+500).toISOString();
  writeFileSync(csv,`source,id,value,startUtc,endUtc\n${r.source},${r.id},${r.value},${start},${end}\n`);
  const a=compareObserved(join(replay.store.dir,'flight.sqlite'),csv);
  assert.equal(a.matched,1);assert.equal(a.timing.requested,2);assert.equal(a.timing.inside,1);
  assert.equal(a.timing.outside[0].boundary,'end');
});
