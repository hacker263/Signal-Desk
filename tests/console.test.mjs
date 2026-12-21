import test from 'node:test';
import assert from 'node:assert/strict';
import {statusText} from '../src/console.mjs';

const reason='Dedicated browser unavailable. Check Chrome, the session and the profile on this PC.';
const data={now:'2026-12-19T23:50:01.000Z',coverage:0,accounts:['1','2'].map((account,i)=>({
  account,source:i?'B':'A',status:'blocked',reason,rate:0,released:false,lastVerifiedAt:null})),
  counts:{gaps:1,rounds:0},health:{memoryMB:71,freeGB:100,lastError:'Account 2 · '+reason}};
test('console fits narrow and standard Windows terminals without masking a blocked lane',()=>{
  for(const n of [40,64,72,80,100]) {
    const text=statusText(data,n);
    assert.ok(text.split('\n').every(s=>s.length<=n-2));
    assert.match(text,/0 \/ 2 histories covered/);
    assert.equal(text.match(/blocked/g)?.length,2);
    assert.match(text,/Accounts 1, 2/);
    assert.equal(text.match(/Dedicated/g)?.length,1);
    assert.doesNotMatch(text,/\x1b/);
  }
});
test('console keeps the verified UTC time distinct from current time and last error',()=>{
  const state=structuredClone(data);
  Object.assign(state.accounts[0],{status:'ready',reason:'',lastVerifiedAt:'2026-12-19T23:48:00.010Z'});
  state.health.lastError='Check disk';
  const text=statusText(state);
  assert.match(text,/23:48:00/);assert.match(text,/23:50:01 UTC/);assert.match(text,/Last alert.*Check disk/);
});
