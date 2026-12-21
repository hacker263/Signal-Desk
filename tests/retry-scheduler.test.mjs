import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserLane} from '../src/browser.mjs';
const make=()=>new BrowserLane({account:'1',profile:'test-only',fixtureUrl:'http://127.0.0.1:44111/game',executablePath:'not-started'});
const ready=(frame,values)=>({status:'ready',frame,phase:'unknown',at:new Date().toISOString(),values});
test('unresolved head is retried at a bounded interval',async()=>{
      const lane=make(), frame={}, calls=[];
        lane.active=true;
          lane._read=async()=>ready(frame,['1.99']);
    lane._proof=async(_f,_s,i,v)=>(calls.push(i),calls.length<=2?{reason:'No completed card responded'}:{round:{id:'50011',value:v}});
    await lane.sample(); lane.lastProbe=Date.now()-1000;
    await lane.sample(); lane.lastProbe=Date.now()-3000;
    await lane.sample(); assert.deepEqual(calls,[0,0]);
    lane.lastProbe=Date.now()-5100;
    const recovered=await lane.sample();
    assert.deepEqual(calls,[0,0,0]);
    assert.equal(recovered.rounds[0].id,'50011');
    assert.equal(recovered.rounds[0].backfill,true);
    lane.lastProbe=Date.now()-5100; await lane.sample(); assert.equal(calls.length,3);
    lane.lastProbe=Date.now()-15100; const repeated=await lane.sample();
    assert.equal(calls.length,4); assert.equal(repeated.rounds.length,0);
    
});

test('shifted unresolved history gets a fresh attempt',async()=>{
    const lane=make(), frame={}, calls=[];
    let values=['1.99','3.00','4.00','5.00','6.00','7.00','8.00'];
    lane.active=true;
    lane._read=async()=>ready(frame,values);
    lane._proof=async(_f,_s,i)=>{ calls.push(i); return i===1 ? {round:{id:'5001',value:'1.99'}} : {reason:'No completed card responded'}; };
    await lane.sample(); lane.lastProbe=Date.now()-1000;
    await lane.sample(); assert.deepEqual(calls,[0,0]);
    values=['2.00','1.99','3.00','4.00','5.00','6.00','7.00'];
    await lane.sample(); lane.lastBackfill=Date.now()-1000; assert.equal(lane.pendingLive,true);
    const recovered=await lane.sample();
    assert.deepEqual(calls,[0,0,0,1]);
    assert.equal(recovered.rounds[0].id,'5001');
    assert.equal(recovered.rounds[0].backfill,true);
});

test('unresolved head gets its bounded retry even with backfill pending',async()=>{
    const lane=make(), frame={}, calls=[];
    lane.active=true;
    lane._read=async()=>ready(frame,['1.99','3.00','4.00']);
    lane._proof=async(_f,_s,i)=>{ calls.push(i); return {reason:'No completed card responded'}; };
    await lane.sample(); lane.lastProbe=Date.now()-1000;
    await lane.sample(); assert.deepEqual(calls,[0,0]);
    lane.lastProbe=Date.now()-5100; lane.lastBackfill=Date.now()-1000;
    await lane.sample(); assert.deepEqual(calls,[0,0,0]);
    lane.lastBackfill=Date.now()-1000;
    await lane.sample(); assert.deepEqual(calls,[0,0,0,1]);
})