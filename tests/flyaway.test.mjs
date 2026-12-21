import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const js=readFileSync(new URL('../public/deck.js',import.meta.url),'utf8');

function harness(){
  const animations=[];
  let reduce=false;
  const lanePlane={animate(frames,config){animations.push({place:'lane',frames,config});return {cancel(){},finished:Promise.resolve()};}};
  const samplePlane={animate(frames,config){animations.push({place:'sample',frames,config});return {cancel(){},finished:Promise.resolve()};}};
  const document={addEventListener(){},hidden:false,querySelectorAll:()=>[{dataset:{k:'lane-A'},querySelector:()=>lanePlane}],
    getElementById:id=>({addEventListener(){},querySelector:()=>id==='deckSettings'?samplePlane:null})};
  const ctx={document,location:{hash:'#overview',search:''},URLSearchParams,window:{addEventListener(){},matchMedia:()=>({matches:reduce})},
    getComputedStyle:()=>({opacity:'.85'}),setInterval(){return 1;},clearInterval(){},clearTimeout(){},setTimeout(){}};
  const ui=runInNewContext(js.slice(0,js.lastIndexOf('refresh(true);'))+
    '\n({flightAnimation,previewFlightMotion,deckSettings,setMotion:flag=>motionEnabled=flag})',ctx);
  return {ui,ctx,animations,setReduced:value=>{reduce=value;}};
}
const at=n=>new Date(Date.UTC(2026,11,20,12,0,0,n)).toISOString();
const frame=(now,close,overrides={})=>({mode:'live',now:at(now),
  lanes:[{source:'A',account:'1',covered:true,lastObservedClose:close==null?null:at(close),...overrides}]});
test('an explicit close first reported on a later poll animates once although its timestamp predates that poll',()=>{
  const {ui,animations}=harness(),previous=frame(1000,null),next=frame(2000,950);
  ui.flightAnimation(null,previous,false);ui.flightAnimation(previous,next,false);
  assert.equal(animations.length,1);
  ui.flightAnimation(next,frame(3000,950),false);
  ui.flightAnimation(frame(3000,950),frame(4000,925),false);
  assert.equal(animations.length,1,'repeat and out-of-order close are ignored');
  assert.equal(animations[0].place,'lane');
  assert.equal(animations[0].config.duration,1000);
});
test('initial, history-only, late, offline and reassigned lane snapshots cannot replay the fly-away',()=>{
  const {ui,animations}=harness();
  const seed=frame(1000,900);ui.flightAnimation(null,seed,false);
  ui.flightAnimation(seed,frame(1300,900),false);
  ui.flightAnimation(seed,{...frame(1400,900),rounds:[{source:'A',end:{to:at(1200)},backfill:true}]},false);
  ui.flightAnimation(seed,frame(8000,1700),false);
  ui.flightAnimation(seed,frame(8100,8000),true);
  ui.flightAnimation(seed,frame(8200,8100,{account:'2'}),false);
  ui.flightAnimation(frame(8200,8100,{account:'2'}),frame(8300,8100,{account:'1'}),false);
  ui.flightAnimation(frame(8300,8100,{covered:false}),frame(8400,8300),false);
  ui.flightAnimation(frame(8400,8300),frame(8500,8440,{covered:false}),false);
  assert.equal(animations.length,0);
});
test('Settings preview uses only its own artwork and obeys motion preference and accessibility settings',()=>{
  const {ui,animations,setReduced}=harness();
  assert.match(ui.deckSettings(),/Sample only · does not affect recording/);
  ui.previewFlightMotion();
  assert.deepEqual(animations.map(x=>x.place),['sample']);
  assert.equal(animations[0].config.duration,1000);
  setReduced(true);
  ui.previewFlightMotion();assert.equal(animations.length,1);
  assert.match(ui.deckSettings(),/disabled[^>]*>.*Preview fly-away/);
  assert.match(ui.deckSettings(),/Preview paused by system reduced motion/);
  setReduced(false);ui.setMotion(false);ui.previewFlightMotion();
  assert.equal(animations.length,1);
  assert.match(ui.deckSettings(),/Turn on animations to preview/);
});
