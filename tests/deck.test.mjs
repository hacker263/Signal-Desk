import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext,Script} from 'node:vm';
import {makeReplay} from '../fixtures/traffic.mjs';

const js=readFileSync(new URL('../public/deck.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/deck.css',import.meta.url),'utf8');
const bundle=readFileSync(new URL('../samples/Flight-Deck-Replay.html',import.meta.url),'utf8');
const read=(replay,source=js,notification)=>{
  let values={},events={},requests=[];
  const component=id=>values[id]??=( {
    dataset:{},addEventListener(){},classList:{toggle(){}},querySelectorAll:()=>[],querySelector:()=>({focus(){}}),
    replaceChildren(){this.innerHTML='';},showModal(){this.open=true;},close(){this.open=false;}
  });
  const document={getElementById:component,querySelectorAll:()=>[],addEventListener:(k,f)=>{events[k]=f;}};
  const context={URLSearchParams,location:{hash:'',search:''},window:{addEventListener(){},isSecureContext:!!notification,Notification:notification},document,URL,Blob,
    setInterval(){return 1;},clearInterval(){},clearTimeout(){},setTimeout(){},views:{},data:replay};
  // Exercise real view and handler code. Substitute only the final DOM painting call.
  const end=source.lastIndexOf('refresh(true);');
  const ui=runInNewContext(source.slice(0,end)+`
  paint=(id,html)=>{views[id]=html};
  const testData=typeof fixtureSnapshot!=='undefined'?fixtureSnapshot:data;
  replayFrames=testData.frames;frameAt(replayFrames.length-1);
  ({views,frameAt,render,openPanel,val,accountPanel,sessionPanel,inspect,markOffline,all:()=>timeline(),
    role:role=>{replayFrames=null;state={...testData,mode:'live',role};render()},
    replaceSnapshot:next=>{state={...state,...next};render()},
    page:hash=>{location.hash=hash;render()},pageData:()=>state,
    toggleAlerts:typeof toggleAlerts==='undefined'?null:toggleAlerts,
    transitions:typeof notifyTransitions==='undefined'?null:notifyTransitions})
  `,context,{timeout:5000});
  const click=dataset=>events.click({target:{closest:()=>({dataset})}});
  const submitName=async(id,name)=>{
    component('accountDisplayName').value=name;
    return events.submit({target:{id:'accountNameForm',dataset:{account:id}},preventDefault(){}});
  };
  context.AbortSignal=AbortSignal;
  context.fetch=async(path,opts)=>{
    if(path==='/api/control') {
      requests.push(JSON.parse(opts.body));
      return {ok:true,json:async()=>({ok:true,message:'Saved'})};
    }
    return {ok:true,json:async()=>({...replay,frames:undefined,mode:'live',role:'operator'})};
  };
  return {ui,click,component,submitName,requests};
};
test('operator, remote and viewer templates restrict controls and escape untrusted strings',t=>{
  const replay=makeReplay();t.after(()=>replay.close());
  const v=replay.view();v.health.lastError='<script>hello</script>';
  const {ui,component}=read(v);ui.role('operator');
  assert.match(ui.views.deck,/role="switch"[^>]*aria-checked="true"[^>]*data-action="toggleReload"/);
  assert.match(ui.views.deck,/data-action="stopAll"/);assert.match(ui.views.deck,/data-action="pause"/);
  assert.ok(ui.views.deck.includes('&lt;script&gt;hello&lt;/script&gt;'));
  assert.ok(!ui.views.deck.includes('<script>'));
  ui.role('remote');assert.doesNotMatch(ui.views.deck,/role="switch"/);assert.match(ui.views.deck,/data-action="pause"/);assert.doesNotMatch(ui.views.deck,/data-action="stop/);
  ui.role('viewer');assert.doesNotMatch(ui.views.deck,/data-action="/);
  ui.markOffline();assert.match(ui.views.deck,/Recorder offline/);
  ui.accountPanel('1');assert.match(component('dialogContent').innerHTML,/Unknown/);
});
test('offline HTML uses the real templates, original aircraft and ten reviewable evidence frames',()=>{
  const script=bundle.match(/<script>([\s\S]+)<\/script>/)[1];
  new Script(script);
  assert.doesNotMatch(bundle,/fetch\(|<iframe|<script src=|<link rel="stylesheet"/);
  assert.match(bundle,/connect-src 'none'/);assert.match(bundle,/symbol id="plan"/);
  const {ui,component,click}=read(null,script);
  assert.match(ui.views.deck,/Both histories covered/);assert.match(ui.views.mode,/Simulated data/);
  assert.doesNotMatch(ui.views.deck,/data-action=|Name account in Lane/);
  click({do:'play'});assert.match(ui.views.deck,/No confirmed coverage/);
  const states=[];
  for(let i=0;i<10;i++){
    ui.frameAt(i);states.push(ui.pageData().coverage);
    assert.doesNotMatch(ui.views.deck,/undefined|NaN|\[object Object\]/);
  }
  assert.deepEqual(states,[0,2,2,2,2,1,1,2,2,2]);
  click({do:'step-back'});assert.equal(ui.pageData().label,'Account 2 returns as standby');
  click({do:'step-forward'});click({do:'compare'});
  assert.match(component('dialogContent').innerHTML,/Different visible histories/);
  ui.inspect(ui.all().find(x=>x.data.type==='handoff'));
  assert.match(component('dialogContent').innerHTML,/remaining live lane/);
  ui.inspect(ui.all().find(x=>x.kind==='round'&&x.data.start));
  assert.match(component('dialogContent').innerHTML,/Unclassified/);
  assert.match(component('dialogContent').innerHTML,/Observed boundaries/);
  ui.page('#log');click({do:'log-mode',mode:'activity'});click({do:'filter',filter:'gap'});assert.match(ui.views.deck,/Coverage gap/);
  ui.page('#health');assert.match(ui.views.deck,/Event console/);
  ui.page('#exports');assert.equal((ui.views.deck.match(/href="blob:/g)??[]).length,3);assert.match(ui.views.deck,/SAMPLE-FlightDeck-details-2026-12-19-SAST\.zip/);
});
test('both stored sample hours independently reconcile with the JSON and CSV replay',t=>{
  const replay=makeReplay();t.after(()=>replay.close());
  for(const h of replay.store.hours()){
    const file=ext=>readFileSync(new URL('../samples/SAMPLE-'+h.hour+'.'+ext,import.meta.url),'utf8');
    const json=JSON.parse(file('json'));
    assert.equal(json.count,h.count);
    assert.equal(json.rounds.length,h.count);
    assert.equal(file('csv').split('\r\n').filter(x=>x.startsWith('"round"')).length,h.count);
    assert.ok(json.rounds.every(r=>r.evidence.fixture===true));
  }
});

test('named lanes use the current observer, but rounds keep their original names and observed boundaries', t=>{
  const replay=makeReplay();t.after(()=>replay.close());const v=replay.view();
  const observer=v.accounts.find(a=>a.account===v.lanes[0].account);
  Object.assign(observer,{displayName:'Now <Alpha>',proofStalled:true,status:'ready'});
  v.lanes[0].covered=false;
  const round=v.rounds.find(r=>r.source===v.lanes[0].source);round.displayName='Then <Alpha>';
  const {ui,component}=read(v);ui.role('operator');
  assert.match(ui.views.deck,/Now &lt;Alpha&gt;/);
  assert.doesNotMatch(ui.views.deck,/Name account in Lane A/);
  assert.match(ui.views.deck,/Name account in Lane B/);
  assert.match(ui.views.deck,/Proof stalled/);
  assert.match(ui.views.deck,/Verified with timing/);
  assert.match(ui.views.deck,/Verified without timing/);
  const entry={kind:'round',data:round};
  ui.inspect(entry);
  assert.match(component('dialogContent').innerHTML,/Then &lt;Alpha&gt;/);
  assert.doesNotMatch(component('dialogContent').innerHTML,/Now &lt;Alpha&gt;/);
  delete round.displayName;ui.inspect(entry);
  assert.match(component('dialogContent').innerHTML,/Account slot 1/);
  assert.doesNotMatch(component('dialogContent').innerHTML,/Now &lt;Alpha&gt;/);
  round.start=null;v.laneRecents[v.lanes[0].source][0].start=null;ui.render();assert.match(ui.views.deck,/Verified · end only/);
  ui.accountPanel(observer.account);
  assert.match(component('dialogContent').innerHTML,/<label for="accountDisplayName">/);
  assert.match(component('dialogContent').innerHTML,/button type="submit"/);
  for(const role of ['remote','viewer']){
    ui.role(role);ui.accountPanel(observer.account);
    assert.doesNotMatch(component('dialogContent').innerHTML,/accountNameForm|Now &lt;Alpha&gt;/);
    assert.doesNotMatch(ui.views.deck,/Now &lt;Alpha&gt;|Name account in Lane/);
    round.displayName='Then <Alpha>';ui.inspect(entry);
    assert.doesNotMatch(component('dialogContent').innerHTML,/Then &lt;Alpha&gt;/);
  }
});

test('local alias form submits a trimmed label or explicit clear; remote, replay, viewer and offline cannot submit', async t=>{
  const replay=makeReplay();t.after(()=>replay.close());const v=replay.view();
  const {ui,submitName,requests}=read(v);
  await submitName('1','Replay edit');assert.equal(requests.length,0);
  for(const role of ['viewer','remote']){ui.role(role);await submitName('1','Read-only edit');}
  assert.equal(requests.length,0);ui.role('operator');ui.accountPanel('1');
  await submitName('1','   Test observer   ');
  await submitName('1','   ');
  assert.deepEqual(requests,[{action:'setAccountName',account:'1',displayName:'Test observer'},
    {action:'setAccountName',account:'1',displayName:''}]);
  ui.markOffline();await submitName('1','Offline');assert.equal(requests.length,2);
});

test('local desktop alerts require explicit consent, ignore old evidence and emit one private notification per transition', async t=>{
  const replay=makeReplay();t.after(()=>replay.close());
  const v=replay.view();let requests=0;const notices=[];
  class TestNotice {
    static permission='default';
    static async requestPermission(){ requests++; this.permission='granted'; return this.permission; }
    constructor(title,options){notices.push([title,options]);}
  }
  const {ui,component}=read(v,js,TestNotice);
  // Opening the panel alone must never ask for a permission.
  ui.sessionPanel();assert.doesNotMatch(component('dialogContent').innerHTML,/Enable desktop alerts/);
  await ui.toggleAlerts();ui.role('remote');await ui.toggleAlerts();assert.equal(requests,0);
  ui.role('operator');ui.sessionPanel();assert.match(component('dialogContent').innerHTML,/Enable desktop alerts/);
  assert.equal(requests,0);
  const pre={mode:'live',role:'operator',now:'2026-12-18T22:00:00Z',accounts:[{account:'1',proofStalled:false}],events:[],health:{sessionAvailable:true}};
  const next={...pre,now:'2026-12-18T22:00:02Z',accounts:[{account:'1',proofStalled:true,displayName:'Private name'}],
    events:[{type:'verification_stalled',at:'2026-12-18T22:00:01Z',message:'Sensitive detail'}]};
  ui.transitions(pre,next,false);assert.equal(notices.length,0);
  await ui.toggleAlerts();assert.equal(requests,1);
  ui.transitions(null,next,false);ui.transitions(pre,next,true);
  ui.transitions({...pre,mode:'replay'},next,false);ui.transitions(pre,{...next,role:'viewer'},false);
  ui.transitions(pre,{...next,now:'2026-12-18T22:05:00Z'},false);assert.equal(notices.length,0);
  ui.transitions(pre,next,false);ui.transitions(next,next,false);assert.equal(notices.length,1);
  const locked={...next,health:{sessionAvailable:false},now:'2026-12-18T22:00:04Z'};
  ui.transitions(next,locked,false);ui.transitions(locked,locked,false);assert.equal(notices.length,2);
  assert.doesNotMatch(JSON.stringify(notices),/Private name|Sensitive detail/);
  await ui.toggleAlerts();ui.transitions(pre,next,false);assert.equal(notices.length,2);
});

test('multiplier bands follow the same exact cutoffs independent of any lane', t=>{
  const replay=makeReplay();t.after(()=>replay.close());const {ui}=read(replay.view());
  for (const [n,band] of [[0,'blue'],[1.99,'blue'],['2.00','purple'],[9.99,'purple'],
    ['10.00','pink'],[142,'pink']]) {
    assert.equal(ui.val(n),'<span class="multiplier multiplier-'+band+'">'+n+'×</span>');
  }
  for(const n of [null,'','<b>10</b>',-1,'-1',Infinity,NaN,false])
    assert.equal(ui.val(n),'—');
});
test('lane identity is separate from the multiplier band across the main deck, log and evidence', t=>{
  const replay=makeReplay();t.after(()=>replay.close());const v=replay.view();
  const a=v.rounds.find(r=>r.source==='A'), b=v.rounds.find(r=>r.source==='B');
  a.value='10.00'; a.evidence.cardValue='10.00'; b.value='2.00'; b.evidence.cardValue='2.00';
  const {ui,component}=read(v);ui.role('operator');
  const html=ui.views.deck;
  assert.match(html,/<article class="lane alpha"[^>]*>[\s\S]*?Lane A[\s\S]*?multiplier-pink">10\.00×/);
  assert.match(html,/<article class="lane bravo"[^>]*>[\s\S]*?Lane B[\s\S]*?multiplier-purple">2\.00×/);
  assert.match(html,/<i title="Lane A" class="alpha present"><\/i><i title="Lane B" class="bravo present">/);
  ui.page('#log');
  assert.match(ui.views.deck,/<strong class="result"><span class="multiplier multiplier-pink">10\.00×/);
  assert.match(ui.views.deck,/<strong class="result"><span class="multiplier multiplier-purple">2\.00×/);
  a.window=[{id:a.id,value:a.value},{id:b.id,value:b.value},{id:'test-3',value:'1.99'}];
  ui.inspect({kind:'round',data:a});const panel=component('dialogContent').innerHTML;
  assert.match(panel,/<div class="context alpha"/);
  assert.match(panel,/<dt>Final<\/dt><dd><span class="multiplier multiplier-pink">10\.00×/);
  for (const band of ['pink','purple','blue']) assert.match(panel,new RegExp('<b><span class="multiplier multiplier-'+band));
  ui.page('#health');assert.match(ui.views.deck,/<button class="alpha" data-do="account"/);
  ui.page('#overview');v.lanes[0].covered=false;ui.render();
  assert.match(ui.views.deck,/<i title="Lane A" class="alpha"><\/i><i title="Lane B" class="bravo present">/);
});
test('lane labels keep 4.5:1 contrast and R6 dark multiplier colors meet large-text contrast', ()=>{
  const luminance=hex=>{
    const channel=hex.match(/\w\w/g).map(c=>Number.parseInt(c,16)/255).map(c=>c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
    return .2126*channel[0]+.7152*channel[1]+.0722*channel[2];
  };
  const tone=key=>css.match(new RegExp('--'+key+':#([a-f0-9]{6})','i'))[1];
  assert.deepEqual(['brand','base','ink','muted'].map(tone),['ff2828','090909','f8f7f5','bbb9b8']);
  assert.ok((luminance(tone('brand'))+.05)/.05>=4.5,'primary button text');
  assert.ok((luminance(tone('warm'))+.05)/(luminance('303030')+.05)>=4.5,'brand link text');
  for(const band of ['blue','purple','pink']) assert.ok((luminance(tone('multiplier-'+band))+.05)/(luminance('141414')+.05)>=3,band+' large dark reading');
  for(const key of ['small-purple','small-pink']){
    for(const background of ['141414','303030','252525','301a1d','1a2a40']){
      assert.ok((luminance(tone(key))+.05)/(luminance(background)+.05)>=4.5,key+' on #'+background);
    }
  }
  const contrastBlock=css.match(/@media\(prefers-contrast:more\)\s*\{\s*:root\s*\{([^}]*)\}/)[1];
  const lightBlock=css.match(/:root\[data-theme=light\]\s*\{([^}]*)\}/)[1];
  const tokens=block=>Object.fromEntries([...block.matchAll(/--(multiplier-[a-z]+):#([a-f0-9]{6})/gi)].map(m=>[m[1],m[2]]));
  const accessible=tokens(contrastBlock),light=tokens(lightBlock);
  assert.match(lightBlock,/--base:#ffffff/);
  for(const band of ['blue','purple','pink'])
    assert.ok(1.05/(luminance(light['multiplier-'+band])+.05)>=4.5,band+' on white');

  for(const key of ['lane-alpha','lane-bravo','multiplier-blue','multiplier-purple','multiplier-pink']){
    for(const background of [tone('plate'),'252525','303030','301a1d','1a2a40']){
      assert.ok((luminance(accessible[key]??tone(key))+.05)/(luminance(background)+.05)>=4.5,key+' on #'+background);
    }
  }
});

test('lane cards keep their own recents through recovery and show the right guidance', t=>{
  const replay=makeReplay();t.after(()=>replay.close());
  const v=replay.view(),lane=v.lanes.find(l=>l.source==='B'),a=v.accounts.find(a=>a.account===lane.account);
  v.rounds=v.rounds.filter(r=>r.source!=='B');
  const older=v.laneRecents.B[1];
  Object.assign(a,{status:'waiting',automaticRecheck:true});
  const {ui}=read(v);ui.role('operator');
  assert.match(ui.views.deck,/Rechecking/);
  assert.ok(ui.views.deck.includes('Round #'+older.id));
  assert.match(ui.views.deck,/Leave the dedicated window/);
  Object.assign(a,{status:'blocked',automaticRecheck:false,reason:'Game changed during inspection'});
  ui.render();assert.match(ui.views.deck,/Needs your attention/);
  assert.match(ui.views.deck,/When Aviator is visible/);
  assert.ok(ui.views.deck.includes('Round #'+older.id));
  v.counts.rounds=0;ui.page('#exports');
  assert.match(ui.views.deck,/earlier archives stay in the previous recorder folder/);
});

test('timing badge opens details and does not erase saved rounds',t=>{
 const replay=makeReplay();t.after(()=>replay.close());
 const v=replay.view(),a=v.accounts.find(x=>x.account===v.lanes[0].account);
 a.liveTiming='no-frames';
 const {ui,click,component}=read(v);ui.role('operator');
 assert.match(ui.views.deck,/Live timing for Lane A: No fresh frames/);
 assert.match(ui.views.deck,/Newest round/);
 click({do:'account',account:a.account});
 assert.match(component('dialogContent').innerHTML,/History may still save completed rounds/);
});

test('Recorder Activity expands a committed reconnect and retains original evidence through refresh and filtering',t=>{
  const fixture=makeReplay();t.after(()=>fixture.close());
  const {ui,click,component}=read(fixture.view());ui.role('operator');
  const start='2026-12-18T21:54:00.000Z', attempt='2026-12-18T21:54:20.000Z',
    end='2026-12-18T21:54:50.000Z';
  const resolution='History continuity restored. Unseen times and unrecovered rounds remain unknown.';
  const gap={source:'A',account:'1',id:987,start,at:start,end,resolution,reason:'Connection lost'};
  const retry={source:'A',account:'1',at:attempt,type:'reconnect',message:'Reopening after a lost dedicated window'};
  const closed={source:'A',account:'1',at:end,type:'gap_closed',message:resolution,evidence:{gap}};
  const unrelated={...retry,source:'B',account:'2'};
  ui.replaceSnapshot({rounds:[],gaps:[gap],events:[retry,closed,unrelated]});
  assert.doesNotMatch(ui.views.deck,/reconnect-summary/,'Overview must keep the original activity list');
  ui.page('#log');click({do:'log-mode',mode:'activity'});
  assert.equal((ui.views.deck.match(/class="reconnect-summary"/g)||[]).length,1);
  assert.match(ui.views.deck,/Continuity confirmed/);
  assert.match(ui.views.deck,/50s recorded gap/);
  assert.match(ui.views.deck,/aria-expanded="false"/);
  const id=ui.views.deck.match(/data-reconnect="([^"]+)"/)[1];
  click({do:'reconnect-expand',reconnect:id});
  assert.match(ui.views.deck,/aria-expanded="true"/);
  ui.replaceSnapshot({events:[retry,closed]});
  assert.match(ui.views.deck,/aria-expanded="true"/);
  assert.match(ui.views.deck,/Reopening after a lost dedicated window/);
  const retryId=ui.views.deck.match(/data-entry="([^"]+)"[^>]*>(?:(?!data-entry)[\s\S])*?Reopening after a lost dedicated window/)[1];
  click({do:'inspect',entry:retryId});
  assert.match(component('dialogContent').innerHTML,/Reopening after a lost dedicated window/);
  click({do:'filter',filter:'gap'});
  assert.match(ui.views.deck,/aria-expanded="true"/);
  assert.match(ui.views.deck,/Coverage gap/);
  assert.doesNotMatch(ui.views.deck,/Reopening after a lost dedicated window/);
  click({do:'filter',filter:'round'});
  assert.doesNotMatch(ui.views.deck,/reconnect-summary/);
  click({do:'filter',filter:'all'});
  assert.match(ui.views.deck,/aria-expanded="true"/);
  click({do:'log-mode',mode:'rounds'});
  assert.doesNotMatch(ui.views.deck,/reconnect-summary/);
});

test('Recorder Activity leaves incomplete, ambiguous or unrelated recovery evidence ungrouped',t=>{
  const fixture=makeReplay();t.after(()=>fixture.close());
  const {ui,click}=read(fixture.view());ui.role('operator');
  const start='2026-12-18T21:54:00.000Z', attempt='2026-12-18T21:54:20.000Z', end='2026-12-18T21:54:50.000Z';
  const resolution='Old log retired. Missing rounds remain unknown.';
  const open={source:'A',account:'1',id:987,start,at:start,end:null,resolution:null,reason:'Connection lost'};
  const gap={...open,end,resolution};
  const retry={source:'A',account:'1',at:attempt,type:'reconnect',message:'Reopening after a lost dedicated window'};
  const closed={source:'A',account:'1',at:end,type:'gap_closed',message:resolution,evidence:{gap}};
  ui.page('#log');click({do:'log-mode',mode:'activity'});
  ui.replaceSnapshot({rounds:[],events:[retry],gaps:[open]});
  assert.match(ui.views.deck,/Open gap · continuity unconfirmed/);
  assert.doesNotMatch(ui.views.deck,/recorded gap|Continuity confirmed/);
  ui.replaceSnapshot({events:[retry],gaps:[gap]});
  assert.doesNotMatch(ui.views.deck,/reconnect-summary/);
  ui.replaceSnapshot({events:[{...retry,account:'3'},closed],gaps:[gap]});
  assert.doesNotMatch(ui.views.deck,/reconnect-summary/);
  ui.replaceSnapshot({events:[retry,closed],gaps:[gap,{...open,id:988}]});
  assert.doesNotMatch(ui.views.deck,/reconnect-summary/);
  ui.replaceSnapshot({events:[retry,closed],gaps:[gap]});
  assert.match(ui.views.deck,/Gap closed · continuity unconfirmed/);
  assert.doesNotMatch(ui.views.deck,/Continuity confirmed/);
});

test('recent multipliers keep their evidence buttons without filled backgrounds',()=>{
  assert.match(css,/\.lane \.recent-strip button,:root \.lane \.recent-strip button:enabled:hover\{background:transparent;border-color:transparent\}/);
  assert.match(css,/\.recent-strip button:enabled:hover \.multiplier\{text-decoration:underline/);
  assert.match(css,/:focus-visible\{outline:2px solid var\(--focus\)/);
});
