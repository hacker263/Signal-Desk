import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {runInNewContext} from 'node:vm';
import {BrowserLane, trustedPage, trustedProvider, GAME_URL} from '../src/browser.mjs';
import {inspectRendered} from '../src/browser-dom.mjs';
import {startFixture} from '../fixtures/browser.mjs';
import {startDOMCheck} from '../tools/dom-check.mjs';

const local='http://127.0.0.1:44111/game';
const make=(opts={})=>new BrowserLane({account:'1',profile:'test-only',fixtureUrl:local,executablePath:'not-started',...opts});
const now=()=>new Date().toISOString();
const dir=t=>{
  const root=mkdtempSync(join(tmpdir(),'Flight-Browser-Test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:2}));
  return root;
};

test('accepts the exact approved origin or isolated local fixture and refuses lookalikes and mixed mode',()=>{
  assert.equal(trustedPage(GAME_URL),true);
  for(const s of ['https://www.betway.co.za.unrelated.invalid/','https://u@www.betway.co.za/','http://www.betway.co.za/','blob:https://www.betway.co.za/1234','https://www.betway.co.za:444/','data:text/html,x',local])
    assert.equal(trustedPage(s),false);
  assert.equal(trustedProvider('https://aviator-next.spribegaming.com/v1'),true);
  assert.equal(trustedProvider('https://aviator-next.spribegaming.com.other.invalid/'),false);
  assert.equal(trustedProvider('blob:https://aviator-next.spribegaming.com/1234'),false);
  assert.equal(trustedPage(local,local),true);
  assert.equal(trustedProvider('http://127.0.0.1:44111/provider',local),true);
  assert.equal(trustedPage(GAME_URL,local),false);
  assert.equal(trustedPage(local+'?key=not-a-fixture',local),false);
  for(const url of ['https://private.invalid/game','http://localhost:42000/game','http://127.0.0.1:65536/game','http://127.0.0.1:8080/login'])
    assert.throws(()=>make({fixtureUrl:url}),/local test server/);
  assert.throws(()=>make({account:'../../2'}));
});

test('refuses unrelated, mixed-lane, mixed-mode or nested profile directories before browser launch',async t=>{
  const root=dir(t);
  const profile=join(root,'existing');mkdirSync(profile);writeFileSync(join(profile,'existing.txt'),'unchanged');
  await assert.rejects(make({profile}).open(),/Refused/);
  assert.deepEqual(readdirSync(profile),['existing.txt']);
  const marked=join(root,'marked');mkdirSync(marked);
  const marker='flight-recorder:fixture:2';
  writeFileSync(join(marked,'.flight-recorder-account'),marker);
  await assert.rejects(make({profile:marked}).open(),/Refused/);
  await assert.rejects(make({profile:marked,account:'2',fixtureUrl:null}).open(),/Refused/);
  await assert.rejects(make({profile:join(marked,'new')}).open(),/Refused/);
  assert.equal(readFileSync(join(marked,'.flight-recorder-account'),'utf8'),marker);
  const personal=join(root,'Chrome','User Data','Default');
  await assert.rejects(make({profile:personal}).open(),/Refused/);
});

// These are deterministic DOM doubles. Real Chromium has its own separate acceptance test.
function node(innerText,extra={}){
  return {
    innerText,isConnected:true,closest:()=>null,contains:el=>el===this,
    checkVisibility:()=>true,querySelector:()=>null,querySelectorAll:()=>[],
    getBoundingClientRect:()=>({width:80,height:20,left:10,top:20,right:90,bottom:40}),
    ...extra
  };
}
function observer(input, {text='',tag='',action='Deposit',card=false,headers=[],signals=[],close='Close',origin='https://www.betway.co.za'}={}){
  const button=node(close,{title:'',getAttribute:()=>null,hasAttribute:()=>false,matches:()=>true,contains:()=>true,
    click(){throw Error('An unrecognized close button was activated');}});
  const head=node('',{querySelectorAll:()=>[button]});
  const proof=node('',{querySelectorAll:s=>s.includes('modal-header')?[head]:[node('Server Seed:'),node('Client Seed')]});
  const nodes=headers.map(textContent=>({textContent,parentElement:node(textContent)}));
  const chip=node('1.23x',{contains:el=>el===button});
  const strip=node('',{querySelectorAll:()=>[chip]});
  const document={
    body:{innerText:text},elementFromPoint:()=>button,
    querySelectorAll:s=>s==='.payouts-block'?[strip]:s.startsWith('.game-state,')?signals.map(t=>node(t)):s==='app-fairness'&&card?[proof]:s==='button,[role="button"],a'?[node(action)]:tag&&s.includes(tag)?[node('')]:[],
    createTreeWalker:()=>({nextNode:()=>nodes.shift()})
  };
  return JSON.parse(JSON.stringify(runInNewContext('('+inspectRendered.toString()+')(input)',{
    document,input,innerWidth:1024,innerHeight:680,devicePixelRatio:1,NodeFilter:{SHOW_TEXT:4},
    location:new URL(origin), getComputedStyle:()=>({visibility:'visible',display:'block',opacity:1})
  })));
}

test('only a visible affirmative account cue is accepted. MFA, access blocks and unknown prompts halt',()=>{
  const req={scope:'host'};
  assert.equal(observer(req).status,'ready');
  assert.equal(observer(req,{action:'Sign in'}).status,'login');
  assert.equal(observer(req,{action:'Home'}).status,'waiting');
  for(const text of ['Captcha','Enter your OTP','MFA','Verify your account','Account suspended','Too many requests','Session ended','Access denied'])
    assert.equal(observer(req,{text}).status,'blocked');
  assert.equal(observer(req,{tag:'dialog[open]'}).status,'blocked');
  assert.equal(observer({...req,allowedOrigins:['https://www.betway.co.za']},{origin:'https://unrelated.invalid/'}).status,'blocked');
});

test('the same visible card must contain one round ID and final, with an optional unclassified clock',()=>{
  const req={scope:'game',command:'inspect'};
  const headers=['ROUND','#','10083','1.00','\u00d7','00:00:02'];
  const plus=observer(req,{card:true,headers});
  assert.equal(plus.status,'verified');assert.deepEqual(plus.detail,{id:'10083',value:'1.00',cardTime:'00:00:02'});
  assert.deepEqual(observer(req,{card:true,headers:['ROUND 7788 1.07x']}).detail,{id:'7788',value:'1.07',cardTime:null});
  for(const row of ['ROUND # 1.00x','ROUND #12 1.01x','ROUND 7723 1.29x 4.98x','ROUND 7723 0.01x','ROUND 7723 1.02x 26:05:12','OTHER 7723 2.62x'])
    assert.notEqual(observer(req,{card:true,headers:[row]}).status,'verified');
  assert.equal(observer({...req,command:'close',expectId:'10083',expected:'1.00'},{card:true,headers,close:'Continue'}).status,'blocked');
});

test('window identity and minimized state are checked before any observation',async()=>{
  const lane=make();
  lane.active=true;lane.seq=1;
  lane.page={url:()=>local,isClosed:()=>false,evaluate:async()=>{throw Error('Wrong window evaluated');}};
  lane.context={pages:()=>[lane.page,{}]};
  assert.equal((await lane._read(1)).status,'blocked');
  lane.context.pages=()=>[lane.page];
  lane.windowState={send:async()=>({bounds:{windowState:'minimized'}})};
  assert.equal((await lane._read(1)).status,'stalled');
  lane.windowState=null;
  assert.equal((await lane._read(1)).status,'stalled');
  lane.page.url=()=>GAME_URL;
  assert.equal((await lane._read(1)).status,'blocked');
});

test('wrong, unstable and ambiguous card results are never confirmed by the sampler',async()=>{
  const lane=make();lane.active=true;lane.seq=1;lane.page={evaluate:async()=>({status:'ready'})};
  const actual={value:'1.07',id:'500151',cardTime:'15:13:09'};
  for(const [second,expected,approved] of [[actual,'1.00',false],[{...actual,id:'500152'},'1.07',false],[{...actual,cardTime:'15:13:11'},'1.07',false],[actual,'1.07',true]]){
    const results=[{status:'opened'},{status:'verified',detail:actual},{status:'verified',detail:second},{status:'closed'},{status:'absent'}];
    lane._inspect=async()=>results.shift();
    const pair=await lane._proof({},1,0,expected,expected);
    assert.equal(!!pair.round,approved);
    if(approved){assert.equal(pair.round.evidence.cardId,actual.id);assert.equal(pair.round.evidence.stableReads,2);}
    else assert.equal(pair.blocked,true);
  }
});

test('shifted history distinguishes live, recovered, repeated and unverified cards',async()=>{
  const l=make();l.active=true;const frame={};
  let values=['1.01','1.14','2.13','7.01','1.11','1.18','2.92','1.70','1.24'];
  l._read=async()=>({status:'ready',frame,phase:'unknown',at:now(),values});
  let id=500211;
  l._proof=async(frame,seq,index,expected)=>({round:{id:String(id++),value:expected,evidence:{index}}});
  let sample=await l.sample();
  assert.ok(sample.rounds[0].backfill);
  values=['1.01',...values.slice(0,-1)];sample=await l.sample();
  assert.equal(sample.rounds[0].backfill,false);assert.equal(sample.window[0].id,'500212');
  assert.equal(sample.window[1].id,null);
  values=['1.00','1.38',...values.slice(0,-2)];sample=await l.sample();
  assert.ok(sample.rounds[0].backfill);
  l._proof=async()=>({reason:'Missing official ID'});
  values=['1.00',...values.slice(0,-1)];sample=await l.sample();
  assert.equal(sample.rounds.length,0);assert.equal(sample.observations[0].value,'1.00');
  l._proof=async()=>({reason:'Close is unrecognized',blocked:true,round:{id:'991999',value:'5.12',evidence:{index:0}}});
  values=['5.12',...values.slice(0,-1)];sample=await l.sample();
  assert.equal(sample.status,'blocked');assert.equal(sample.rounds.length,0);assert.equal(sample.observations[0].id,'991999');
  assert.equal((await l.sample()).status,'blocked');
});

test('review after verification never navigates or interacts, and cannot clear ongoing blocks',async()=>{
  const l=make();l.active=true;l.halt='Verify';l.page={isClosed:()=>false};
  l._navigate=async()=>{throw Error('Should never navigate');};
  let reads=0;
  l._read=async(seq,allow)=>{assert.equal(allow,false);reads++;return {status:'blocked',reason:'Verify'};};
  assert.equal((await l.sample()).status,'blocked');assert.equal(reads,0);
  assert.equal(await l.retry(),false);assert.equal(reads,1);assert.equal(l.halt,'Verify');
  l.deniedAt=l.navigation=1;
  assert.equal(await l.retry(),false);assert.equal(reads,1);
  l.navigation++;
  l._read=async(seq,allow)=>{assert.equal(allow,false);return {status:'ready'};};
  assert.equal(await l.retry(),true);assert.equal(l.halt,null);
});

test('single-flight sampling, confirmed close, and failure to verify closure',async()=>{
  const l=make();l.active=true;
  let done;
  l._sample=()=>new Promise(resolve=>{done=resolve;});
  const pending=l.sample();assert.equal((await l.sample()).status,'stalled');
  l.context={close:async()=>{},pages:()=>[],browser:()=>({isConnected:()=>true})};
  await assert.rejects(l.close(),/not confirmed/);
  done({status:'ready'});assert.equal((await pending).status,'disconnected');
  l.context.browser=()=>({isConnected:()=>false});
  await l.close();assert.equal(l.context,null);assert.equal(l.active,false);
});

test('local rendered fixture serves two known pages and a browser-only diagnostic, with no login endpoint',async t=>{
  const fx=await startFixture(), dom=await startDOMCheck();
  t.after(async()=>{dom.close();await fx.close();});
  assert.ok((await (await fetch(fx.url)).text()).includes('LOCAL TEST'));
  assert.ok((await (await fetch(new URL('/provider',fx.url))).text()).includes('payouts-block'));
  const script=await(await fetch(dom.url+'runtime.js')).text();
  assert.ok(script.includes(inspectRendered.toString()));
  assert.equal((await fetch(dom.url+'login')).status,404);
  assert.equal((await fetch(dom.url,{method:'POST'})).status,404);
});

test('Windows headed browser acceptance with local fixture and actual profile release',
  {skip:process.env.FLIGHT_BROWSER_TEST!=='1'?'Set FLIGHT_BROWSER_TEST=1 for interactive Windows Chromium':false,timeout:60000},async t=>{
    const profile=join(dir(t),'profile'),fx=await startFixture();
    const lane=new BrowserLane({profile,fixtureUrl:fx.url,account:'1'});
    try{
      await lane.open();
      const read=async predicate=>{
        let packet;
        for(let n=0;n<30;n++){packet=await lane.sample();if(predicate(packet))return packet;await sleep(100);}
        throw Error('Expected local fixture state missing: '+packet.status+' '+packet.reason);
      };
      const opening=await read(s=>s.rounds.length);
      assert.equal(opening.rounds[0].id,fx.rows[0].id);assert.ok(opening.rounds[0].backfill);
      fx.push({id:'993456',value:'1.00'});
      const next=await read(s=>s.rounds.some(r=>r.id==='993456'));
      assert.equal(next.rounds[0].value,'1.00');assert.equal(next.rounds[0].backfill,false);
      fx.setMode('blocked');await read(s=>s.status==='blocked');
      assert.equal(await lane.retry(),false);
      fx.setMode('ready');await sleep(200);
      assert.equal(await lane.retry(),true);
      await lane.close();assert.equal(lane.context,null);
    }finally{await lane.close();await fx.close();}
  });

test('independent final comes only from a unique visible ended status',()=>{
  const req={scope:'game'};
  const sample=observer(req,{signals:['Flew away: 1.23×']});
  assert.equal(sample.phase,'ended');assert.equal(sample.liveFinal,'1.23');
  assert.equal(observer(req,{signals:['FLEW AWAY!\n2.25x']}).liveFinal,'2.25');
  assert.equal(observer(req,{signals:['2.25x\nFLEW AWAY!']}).liveFinal,'2.25');
  assert.equal(observer(req,{signals:['FLEW AWAY!','2.25x']}).liveFinal,null);
  assert.equal(observer(req,{signals:['Flew away']}).liveFinal,null);
  assert.equal(observer(req,{signals:['1.23×']}).liveFinal,null);
  assert.equal(observer(req,{signals:['Flying','Flew away: 1.23×']}).liveFinal,null);
  assert.equal(observer(req,{signals:['Flew away: 1.23×','Round ended: 1.24×']}).liveFinal,null);
});

test('automatic return checks active ownership, visible sign-in and document again',async()=>{
  const l=make(); l.active=true;
  l.page={}; let calls=[]; l._navigate=async reload=>calls.push(reload);
  l._read=async()=>({status:'away'});
  assert.equal(await l.returnToGame(),false);
  l.observedGame=true;
  for(const status of ['ready','waiting','login','stalled','disconnected']){
    l._read=async (seq,allow)=>{assert.equal(allow,false);return {status};};
    assert.equal(await l.returnToGame(),false);
  }
  assert.deepEqual(calls,[]);
  l._read=async()=>{l.timingEpoch++;return {status:'away'};};
  assert.equal(await l.returnToGame(),false);
  l._read=async()=>({status:'away'});
  assert.equal(await l.returnToGame(),true);
  assert.deepEqual(calls,[undefined]);
  l._read=async()=>({status:'blocked',reason:'Manual verification required. No retry'});
  assert.equal(await l.returnToGame(),false);
  assert.match(l.halt,/Manual verification/);
  assert.deepEqual(calls,[undefined]);
});

test('same-host detour checks the signed-in display before requesting return',async()=>{
  const l=make();l.fixtureUrl=null;
  l.active=true;l.observedGame=true;
  let url='https://betway.co.za/lobby/casino-games';
  let status='ready',reads=0;
  l.page={url:()=>url,isClosed:()=>false,evaluate:async()=>{reads++;return {status};}};
  l.context={pages:()=>[l.page]};l._state=async()=> 'normal';
  l._navigate=async()=>{throw Error('A read must not navigate after startup');};
  assert.equal((await l._read(l.seq)).status,'away');
  status='login';
  assert.equal((await l._read(l.seq)).status,'login');
  status='blocked';
  assert.equal((await l._read(l.seq)).status,'blocked');
  url='https://not-betway.example/';
  assert.equal((await l._read(l.seq)).status,'blocked');
  assert.equal(reads,3);
});
