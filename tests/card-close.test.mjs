import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserLane} from '../src/browser.mjs';
const detail={id:'500151',value:'1.07',cardTime:'15:13:09'};
function make(poll){const lane=new BrowserLane({account:1,profile:'test-only',fixtureUrl:'http://127.0.0.1:1/game',executablePath:'not-started'}); lane.active=true; lane.seq=1; lane.page={evaluate:async()=>({status:'ready'})}; let closed=false,n=0; lane._inspect=async(_f,_s,o)=>{if(o.command==='open') return {status:'opened'}; if(o.command==='close'){closed=true; return {status:'closed'};} if(!closed) return {status:'verified',detail}; return poll(++n);}; return lane;}
test('late dismissal is allowed within a bounded wait',async()=>{const lane=make(n=>n<10?{status:'verified',detail}:{status:'absent'}); const r=await lane._proof({},1,0,'1.07','1.07'); assert.equal(r.round.id,detail.id); assert.notEqual(r.blocked,true);});
test('persistent card still blocks',async()=>{const lane=make(()=>({status:'verified',detail})); const r=await lane._proof({},1,0,'1.07','1.07'); assert.equal(r.round.id,detail.id); assert.equal(r.blocked,true);});
test('changed card after close blocks',async()=>{const lane=make(n=>n===1?{status:'verified',detail:{...detail,id:'500152'}}:{status:'absent'}); const r=await lane._proof({},1,0,'1.07','1.07'); assert.equal(r.round.id,detail.id); assert.equal(r.blocked,true);});
