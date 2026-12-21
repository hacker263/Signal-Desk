// Deterministic browser double. No accounts or browsers opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserLane} from '../src/browser.mjs';
const local='http://127.0.0.1:44111/game';
function setup(values){
  const lane=new BrowserLane({account:'1',profile:'test-only',fixtureUrl:local,executablePath:'not-started'});
  const frame={url:()=>local.replace('game','provider')}, ranges=[...values], calls=[];
  lane.active=true; lane.page={mainFrame:()=>({})};
  lane._read=async()=>({status:'ready',frame,phase:'flying',at:new Date().toISOString(),values:[...ranges]});
  lane._proof=async(_f,_s,index,value)=>{
    const round={id:String(900000+Number.parseInt(value,10)),value,cardTime:'13:24:10',evidence:{index}};
    calls.push(value); return {round};
  };
  return {lane,frame,ranges,calls};
}
test('startup verifies 32 still-visible completed cards fairly without waiting for a complete backfill to emit live phases',async()=>{
  const values=Array.from({length:32},(_,i)=>(64-i)+'.00');
  const {lane,calls}=setup(values);
  for(let i=0;i<values.length;i++){
    lane.lastBackfill=Date.now()-1000;
    const s=await lane.sample();
    assert.equal(s.phase,'flying'); assert.equal(s.rounds.length,1);
    assert.equal(s.rounds[0].backfill,true); assert.equal(s.rounds[0].cardTime,'13:24:10');
    assert.equal(s.rounds[0].start,undefined);
  }
  assert.equal(calls[1],values.at(-1));
  assert.deepEqual(new Set(calls),new Set(values));
});
test('an identical frame object reloaded during proof cannot cross a document epoch',async()=>{
  const {lane,frame}=setup(['3.00','2.00','1.00']);
  await lane.sample();
  lane._proof=async()=>{lane.onNavigation(frame);return {round:{id:'1234',value:'2.00',evidence:{index:1}}};};
  lane.lastBackfill=0;
  const stale=await lane.sample();
  assert.notEqual(stale.status,'ready'); assert.deepEqual(stale.rounds,[]);
  lane._proof=async()=>({reason:'No completed card responded'});
  const same=await lane.sample(); assert.equal(same.timingReset,true);
  const again=await lane.sample(); assert.equal(again.timingReset,false);
});

test('target reports verified frame-local canvas geometry and refuses ambiguous targets',async()=>{
  const {lane,frame}=setup(['3.00','2.00','1.00']);
  let n=1;
  const canvas={count:async()=>n};
  frame.locator=()=>canvas;
  lane._read=async()=>({status:'ready',frame,canvas:true,canvasLocal:{width:710,height:400}});
  assert.deepEqual(await lane.visualTarget(),{frame,canvas,local:{width:710,height:400}});
  n=2; assert.equal(await lane.visualTarget(),null);
});
