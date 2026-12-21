// Exercise the normal worker, BrowserLane proof loop, Engine, SQLite and exports.
// Only Windows frame delivery and the rendered DOM are doubled.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {Engine} from '../src/engine.mjs';
import {BrowserLane} from '../src/browser.mjs';
import {Runtime} from '../src/runtime.mjs';
import {roundArchive,sessionReceiptFiles} from '../src/round-export.mjs';
import {history} from '../fixtures/traffic.mjs';
import {parseCue} from '../src/visual.mjs';

const iso=()=>new Date().toISOString();
const blank=r=>{assert.ok(r,'official result saved');assert.equal(r.start,null);assert.equal(r.end,null);assert.equal(r.evidence.timingLink,undefined);};
async function rig(t,both=false){
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-20T10:00:00Z')});
  const tick=(n=160)=>t.mock.timers.tick(n);
  const dir=mkdtempSync(join(tmpdir(),'R6-normal-'));
  let store=new Store(dir,{minFreeBytes:0});
  const lanes=['A','B'].map((slot,i)=>({slot,id:String(i+1),strip:history(slot).slice(0,12),reads:0,width:640}));
  const app=new Runtime(store,{logFiles:0,laneFactory:({profile,account})=>{
    const x=lanes[Number(account)-1];
    const l=x.browser=new BrowserLane({profile,account,executablePath:'fixture'});
    l.open=async()=>{l.active=true;l.page={evaluate:async()=>({status:'ready'}),mainFrame:()=>null};};
    const frame=x.frame={locator:()=>({count:async()=>1,boundingBox:async()=>({x:60,y:80,width:x.width,height:300})})};
    l._read=async()=>{
      if(x.offline)return {status:'disconnected',reason:'Dedicated window is closed'};
      if(x.covered)return {status:'stalled',reason:'Game view unavailable'};
      if(x.changeAfterClose&&x.closed&&x.selected?.id==='700102'){x.changeAfterClose=false;x.strip.unshift({value:'7.77',id:'979701'});x.strip.pop();}
      return {frame,at:iso(),readFrom:x.readFrom??iso(),status:'ready',phase:x.phase??'unknown',liveFinal:x.final,
        viewport:{width:1060,height:720,dpr:1},canvas:true,values:x.strip.map(r=>r.value)};
    };
    l._inspect=async(_f,_s,opts)=>{
      if(opts.command==='open'){
        assert.equal(opts.expectedStrip,x.strip.map(r=>r.value).join(','));
        x.selected=x.strip[opts.index];x.seen=0;x.closed=false;return {status:'opened'};
      }
      if(opts.command==='close'){x.closed=true;return {status:'closed'};}
      if(x.closed)return {status:'absent'};
      x.reads++;x.seen++;
      const detail={...x.selected,cardTime:x.cardTimes?.[x.selected?.id]??'04:33:01'};
      if(x.wrong)detail.value='99.00';
      if(x.unstable&&x.seen===2)detail.id='889911';
      return {status:'verified',detail};
    };
    return l;
  },startVisual:h=>{
    const x=lanes.find(x=>x.browser?.profile===h.profile);
    x.h=h;const stop=()=>{};stop.update=()=>{};return stop;
  }});
  const act=async(x,action='sample')=>{
    const w=app.workers.get(x.id);assert.ok(!w.task&&!w.closing);
    w.command=null;app.launch(w,action);await w.task;assert.equal(app.engine.lowDisk,false);
  };
  for(const x of lanes){
    x.sample=async(ms=60)=>{tick(ms);await act(x);};
    x.next=(id,value)=>{x.strip.unshift({id,value});x.strip.pop();};
    x.frameCue=(shape,phase='unknown',liveFinal=null,delay=150,hook=x.h)=>{
      tick(delay);const at=Date.now();
      hook.onFreshFrame({at:iso()});hook.onShape({at,shape});
      hook.onCue({at:iso(),method:'window',phase,liveFinal});return iso();
    };
    x.fly=async()=>{
      for(let i=0;i<3;i++)x.frameCue('waiting');
      await x.sample(20);
      const before=x.frameCue('dark'),first=x.frameCue('flying');
      x.frameCue('flying');await x.sample(20);
      const last=x.frameCue('flying');
      return {before,first,last};
    };
    x.finish=value=>x.frameCue('other','ended',value);
    x.read=id=>store.getRound(x.slot,id);
  }
  const [a,b]=lanes;
  t.after(async()=>{if(!app.exiting)await app.shutdown();store.close();rmSync(dir,{force:true,recursive:true,maxRetries:3});});
  app.engine.startAll(both?null:'A');app.engine.take();
  for(const x of both?lanes:[a]){
    await act(x,'open');await x.sample();assert.equal(app.engine.get(x.id).status,'ready');
    assert.equal(x.reads,2);
    assert.equal(x.h.official,true);
  }
  const restart=async()=>{await app.shutdown();store.close();store=new Store(dir,{minFreeBytes:0});return store;};
  return {app,store,a,b,act,tick,restart};
}

test('normal recorder binds only the new twice-read head, preserving raw card time and receipt through restart',async t=>{
  const {a,app,restart}=await rig(t);
  const {before,first,last}=await a.fly();
  const end=a.finish('4.19');a.next('700101','4.19');await a.sample();
  const r=a.read('700101');
  assert.equal(r?.evidence.stripVerified,true);assert.equal(a.reads,4);
  assert.deepEqual([r.start?.from,r.start?.to,r.end?.from,r.end?.to],[before,first,last,end]);
  assert.equal(r.cardTime,'04:33:01');assert.equal(r.cardTimeMeaning,'unclassified');
  assert.equal(app.view().counts.bySource.A,2);
  const db=await restart(),receipt=db.sessionReceipts()[0];
  assert.deepEqual([receipt.rounds,receipt.timed,receipt.recoveredFromHistory,receipt.openGaps],[2,1,0,0]);
  const file=sessionReceiptFiles(db.sessionReceiptExport(receipt.id));
  const rows=JSON.parse(file.find(([p])=>p.endsWith('/Rounds.json'))[1]);
  const day=roundArchive('2026-12-20',db.recordsForDay('2026-12-20'));
  assert.equal(rows.length,2);assert.equal(day.rounds.length,2);
  const timed=rows.find(r=>r.roundId==='700101');assert.ok(timed.startTime&&timed.closeTime);
  assert.equal(day.rounds.find(r=>r.roundId==='700101').closeTime,timed.closeTime);
  assert.match(file.find(([p])=>p.endsWith('/Receipt.csv'))[1],/A,2,1,0,0/);
});
for(const variant of ['missing start','missing close','same value different IDs','late prior chip','no independent final',
  'lost frames','overlapping read','strip changed after card','view resized','reload','different frame close','overlay']){
  test('normal recorder keeps the result untimed for '+variant,async t=>{
    const {a,tick}=await rig(t);
    const revisit=['overlay','reload'].includes(variant);
    // Returning to a real feed needs two previously proved IDs. A single
    // known card is covered separately below and must remain pending.
    if(revisit)await a.sample(50);
    if(variant!=='missing start')await a.fly();
    if(variant==='lost frames')tick(700);
    if(variant==='reload')a.browser.onNavigation(a.frame);
    if(variant==='view resized')a.width-=40;
    if(variant==='overlay'){a.covered=true;await a.sample();a.covered=false;}
    if(variant==='overlapping read')a.readFrom=iso();
    const value=variant==='same value different IDs'?'1.07':'4.19';
    if(variant==='different frame close'){
      a.frameCue('other');a.h.onCue({method:'window',at:new Date(Date.now()+1).toISOString(),phase:'ended',liveFinal:value});
    }else if(variant!=='missing close')a.finish(variant==='late prior chip'?'3.17':
      ['no independent final','overlapping read'].includes(variant)?null:value);
    if(variant==='strip changed after card')a.changeAfterClose=true;
    a.next('700102',value);
    await a.sample();await a.sample(550);
    if(revisit){assert.equal(a.read('700102'),null);await a.sample(930);}
    blank(a.read('700102'));
    if(variant==='same value different IDs')assert.equal(a.read('412560').value,value);
    if(variant==='late prior chip'){a.next('700103','3.17');await a.sample();blank(a.read('700103'));}
  });
}
for(const variant of ['wrong','unstable']){
  test('normal recorder rejects '+variant+' card despite plausible visual cues',async t=>{
    const {app,a}=await rig(t);await a.fly();a.finish('4.19');a.next('700103','4.19');
    a[variant]=true;await a.sample();assert.equal(a.read('700103'),null);assert.equal(app.engine.get('1').status,'blocked');
  });
}
test('two-result jump keeps the gap open until both cards are verified, then exports two recovered results',async t=>{
  const {app,a,store,restart}=await rig(t);await a.fly();a.finish('5.19');
  a.next('700101','4.19');a.next('700102','5.19');await a.sample();
  blank(a.read('700102'));assert.ok(store.checkpoints().A.unverifiedSlots.includes(1));
  assert.ok(store.recent().gaps.some(g=>!g.end));assert.ok(app.view().lanes[0].unresolvedHistory);
  a.browser.lastBackfill=0;await a.sample();blank(a.read('700101'));
  assert.ok(!store.recent().gaps.some(g=>!g.end));
  const db=await restart();const receipt=db.sessionReceipts()[0];
  assert.deepEqual([receipt.rounds,receipt.timed,receipt.recoveredFromHistory,receipt.openGaps],[3,0,2,0]);
  assert.equal(db.archiveDayPreview("2026-12-20").lanes[0].recovered,2);
  assert.equal(db.sessionReceiptExport(receipt.id).rounds.filter(r=>r.evidence.historyRecovery).length,2);
});
test('unresolved jump survives shutdown and a reopen without rewriting the receipt',async t=>{
  const {a,restart}=await rig(t);
  a.next('700101','4.19');a.next('700102','5.19');await a.sample();
  const db=await restart(),receipt=db.sessionReceipts()[0];
  assert.equal(receipt.openGaps,1);assert.deepEqual(db.checkpoints().A.unverifiedSlots,[1]);
  assert.match(sessionReceiptFiles(db.sessionReceiptExport(receipt.id)).at(-1)[1],/A,2,0,1,1/);
});
test('strict visual protocol accepts an exact final only with an explicit end cue',()=>{
 const at=Date.now();const parse=s=>parseCue('cue '+at+' '+s,at,0,at);
 assert.equal(parse('ended 2.34').liveFinal,'2.34');
 for(const text of ['unknown 2.34','flying 2.34','ended 02.34','ended 2.34x','ended 2.3'])assert.equal(parse(text),null);
});

test('a proven predecessor and a wholly post-close unchanged poll allow unambiguous ordering',async t=>{
  const {a}=await rig(t);
  await a.fly();a.finish('4.19');a.next('700101','4.19');await a.sample();
  assert.ok(a.read('700101').end);
  await a.fly();const close=a.finish(null);
  await a.sample(70);
  a.next('700102','5.29');await a.sample();
  const saved=a.read('700102');
  assert.equal(saved.end?.to,close);
  assert.equal(saved.evidence.timingLink.priorId,'700101');
  assert.equal(saved.evidence.timingLink.liveFinal,null);
});
test('even with a timed predecessor an in-flight poll returning after close cannot establish ordering',async t=>{
  const {a}=await rig(t);
  await a.fly();a.finish('4.19');a.next('700101','4.19');await a.sample();
  await a.fly();a.readFrom=iso();a.finish(null);await a.sample(50);a.readFrom=null;
  a.next('700102','5.29');await a.sample();await a.sample(1000);blank(a.read('700102'));
});
test('resize, disconnect and late callbacks cannot contaminate recovery or interrupt the other lane',async t=>{
  const {app,store,a,b,act,restart}=await rig(t,true);
  await a.sample(50);
  assert.ok(store.checkpoints().A.window[1].id);
  await a.fly();
  const old=a.h;a.width-=60;await a.sample();assert.notEqual(a.h,old);
  const resized=a.h;
  a.offline=true;await a.sample();await Promise.all(app.dispatch());
  assert.equal(app.engine.get('1').status,'disconnected');
  for(let i=0;i<5;i++){
    const id=String(700101+i),value=(80+i)+'.10';
    b.next(id,value);await b.sample(3200);
    assert.equal(b.read(id)?.value,value);
    assert.equal(app.engine.get('2').status,'ready');
  }
  a.offline=false;a.next('700101','4.19');
  app.engine.tick();app.dispatch();
  assert.equal(app.workers.get('1').command,'open');
  await act(a,'open');await a.sample();
  assert.equal(app.engine.get('1').status,'unmatched');
  assert.equal(a.read('700101'),null);
  await a.sample(930);await a.sample(930);
  assert.equal(app.engine.get('1').status,'ready');
  blank(a.read('700101'));assert.ok(a.read('700101').evidence.historyRecovery);
  assert.equal(b.read('700101').value,'80.10');
  await b.sample(50);
  assert.equal(app.engine.get('2').status,'ready');
  const {first}=await a.fly();
  for(const hook of [old,resized]){
    hook.onDiagnosticEvent('capture_window_changed');
    hook.onShape({at:Date.now(),shape:'other'});
    hook.onCue({at:iso(),method:'window',phase:'ended',liveFinal:'9.91'});
  }
  const end=a.finish('6.24');a.next('700102','6.24');await a.sample();
  a.browser.lastProbe=0;await a.sample();
  assert.ok(a.read('700102'),app.engine.get('1').reason);
  assert.equal(a.read('700102').start?.to,first);
  assert.equal(a.read('700102').end?.to,end);
  const db=await restart();
  const receipts=db.sessionReceipts();
  assert.equal(receipts.length,2);
  const receipt=receipts.find(r=>r.source==='A');
  assert.deepEqual([receipt.timed,receipt.recoveredFromHistory,receipt.openGaps],[1,1,0]);
  assert.equal(db.sessionReceiptExport(receipt.id).rounds.filter(r=>r.id==='700102').length,1);
  assert.equal(receipts.find(r=>r.source==='B').rounds,6);
});
test('Windows live-caption number reader refuses ambiguous and unrelated numbers',{skip:process.platform!=='win32'},async t=>{
  const {buildVisual}=await import('../src/visual.mjs');
  const {execFileSync}=await import('node:child_process');
  const helper=await buildVisual();t.after(helper.cleanup);
  const out=execFileSync(helper.exe,['final-selftest'],{windowsHide:true,encoding:'utf8',timeout:20000}).trim();
  if(out==='unavailable ocr')return t.skip('Windows English OCR unavailable');
  assert.deepEqual(out.split(/\r?\n/),['final 2.34','final unknown','final unknown']);
});

test('a new chip already visible before the observed close stays untimed even if the number matches',async t=>{
  const {a}=await rig(t);await a.fly();
  a.next('700160','7.58');await a.sample(20);
  a.finish('7.58');await a.sample(60);await a.sample(580);
  blank(a.read('700160'));
});
test('a second insertion while the first proof was deferred preserves both as recovered',async t=>{
  const {a,store}=await rig(t);await a.fly();
  a.next('700161','7.58');await a.sample(20);
  assert.equal(a.read('700161'),null);
  a.next('700162','3.49');await a.sample(80);blank(a.read('700162'));
  assert.deepEqual(store.checkpoints().A.unverifiedSlots,[1]);
  await a.sample(940);blank(a.read('700161'));
  assert.ok(a.read('700161').evidence.historyRecovery);
  assert.ok(a.read('700162').evidence.historyRecovery);
});
test('an established lane keeps saving against its own checkpoint while the reference is stalled',async t=>{
  const {a,b,app}=await rig(t,true);
  assert.equal(app.engine.nextReference,'A');
  b.next('700128','4.80');await b.sample(2650);
  blank(b.read('700128'));assert.equal(a.read('700128'),null);
  assert.equal(app.engine.get('2').status,'ready');
  b.next('700129','2.91');await b.sample(2800);blank(b.read('700129'));
});
test('refusing the visual picker survives a worker restart and still permits History proof',async t=>{
  const {a,app}=await rig(t);
  const prior=a.h;
  prior.onDiagnosticEvent('picker_cancelled');
  app.stopVisual(app.workers.get('1'));
  a.width-=60;a.next('700131','4.80');await a.sample(120);
  blank(a.read('700131'));
  assert.equal(app.workers.get('1').visualManualHold,true);
  assert.equal(app.workers.get('1').visual,null);
  assert.equal(a.h,prior);
});


test('restart retains per-lane sequence through backfill, repeated values and a misleading card clock',async t=>{
  const {app,a,b,store,restart,tick}=await rig(t,true);
  a.cardTimes={'700101':'04:33:58','700102':'04:33:01'};
  // The newer card verifies first. The older one has the same multiplier
  // and a later displayed clock, so neither value nor time can sort it.
  a.next('700101','4.19');a.next('700102','4.19');await a.sample();
  assert.ok(a.read('700102'));assert.equal(a.read('700101'),null);
  b.next('700101','7.43');await b.sample();
  a.browser.lastBackfill=0;await a.sample();
  const older=a.read('700101'),newer=a.read('700102');
  assert.equal(older.feedSequence+1,newer.feedSequence);
  assert.ok(older.at>newer.at);
  assert.equal(store.getRound('B','700101').value,'7.43');
  assert.deepEqual(app.view().laneRecents.A.slice(0,2).map(r=>r.id),['700102','700101']);
  const aRank=app.view().roundOrder.filter(r=>r.startsWith('A:'));
  assert.ok(aRank.indexOf('A:700102')<aRank.indexOf('A:700101'));
  const exportRoundIds=db=>roundArchive('2026-12-20',db.recordsForDay('2026-12-20'))
    .rounds.filter(r=>r.lane==='A'&&r.roundId.startsWith('700')).map(r=>r.roundId);
  assert.deepEqual(exportRoundIds(store),['700101','700102']);
  const db=await restart();
  assert.deepEqual(exportRoundIds(db),['700101','700102']);
  const receipt=db.sessionReceipts().find(r=>r.source==='A');
  const files=sessionReceiptFiles(db.sessionReceiptExport(receipt.id));
  const rows=JSON.parse(files.find(([name])=>name.endsWith('/Rounds.json'))[1]);
  assert.deepEqual(rows.filter(r=>r.roundId.startsWith('700')).map(r=>r.roundId),['700101','700102']);
  assert.equal(db.checkpoints().A.headSequence,newer.feedSequence);
  const engine=new Engine(db,{clock:iso});
  engine.startAll('A');engine.take();
  const next={id:'700103',value:'5.52'};
  tick(200);
  engine.receive('1',{at:iso(),status:'ready',phase:'waiting',window:[next,...a.strip.slice(0,-1)],
    rounds:[{...next,at:iso(),proof:'visible-card',evidence:{cardId:next.id,cardValue:next.value,index:0}}]});
  assert.equal(db.getRound('A',next.id)?.feedSequence,newer.feedSequence+1);
});

async function interruptedPair(t,slot='A'){
  const ctx=await rig(t,true);
  const x=slot==='A'?ctx.a:ctx.b, y=slot==='A'?ctx.b:ctx.a;
  await x.sample();await y.sample(); // two different confirmed IDs on each lane
  const before=ctx.store.checkpoints()[slot];
  assert.ok(before.window[0].id&&before.window[1].id);
  x.covered=true;await x.sample();x.covered=false;
  const lane=ctx.app.engine.get(x.id);
  assert.equal(lane.status,'stalled');
  return {...ctx,x,y,before,lane};
}
function verifyReceipt(db,source,count,open){
  const receipts=db.sessionReceipts(20).filter(r=>r.source===source);
  assert.equal(receipts.length,1);
  const [receipt]=receipts;
  const files=sessionReceiptFiles(db.sessionReceiptExport(receipt.id));
  const rows=JSON.parse(files.find(([p])=>p.endsWith('/Rounds.json'))[1]);
  const csv=files.find(([p])=>p.endsWith('/Rounds.csv'))[1].trim().split(/\r?\n/);
  const summary=files.find(([p])=>p.endsWith('/Receipt.csv'))[1].trim().split(/\r?\n/).at(-1);
  assert.deepEqual([rows.length,new Set(rows.map(r=>r.roundId)).size,csv.length-1,receipt.rounds,receipt.openGaps],
    [count,count,count,count,open]);
  assert.equal(summary,[source,count,receipt.timed,rows.filter(r=>r.recoveredFromHistory).length,open].join(','));
  const day=roundArchive('2026-12-20',db.recordsForDay('2026-12-20'));
  const groups=day.sessions.filter(s=>s.lane===source);
  assert.equal(groups.length,1,'gap events cannot split a recording session');
  assert.deepEqual(groups[0].rounds.map(r=>r.roundId),rows.map(r=>r.roundId));
  return rows;
}
test('feed recovery rereads both anchors after a covered view and saves a late card once in its original session',async t=>{
  const {app,x,y,store,before,lane,restart}=await interruptedPair(t);
  const initialReads=x.reads;
  x.next('740011','4.12');x.next('740012','4.12');
  x.cardTimes={'740011':'04:33:59','740012':'04:33:00'};
  await x.sample();await x.sample(100);
  assert.equal(x.reads,initialReads+4);
  assert.equal(lane.status,'unmatched');
  assert.deepEqual(store.checkpoints().A,before);assert.equal(x.read('740012'),null);
  await x.sample(930);
  assert.equal(lane.status,'ready');blank(x.read('740012'));
  assert.ok(store.recent().gaps.some(g=>g.source==='A'&&!g.end));
  await y.sample();await x.sample(930);blank(x.read('740011'));
  assert.equal(x.read('740011').feedSequence+1,x.read('740012').feedSequence);
  assert.equal(app.view().lanes[0].source,'A');
  x.browser.lastProbe=0;await x.sample();
  const db=await restart();
  const rows=verifyReceipt(db,'A',4,0);
  assert.deepEqual(rows.slice(-2).map(r=>r.roundId),['740011','740012']);
  assert.equal(db.checkpoints().A.headSequence,before.headSequence+2);
});
test('feed recovery cannot attach with a single old ID even when all multipliers and clocks agree',async t=>{
  const {app,a,store}=await rig(t);
  const before=store.checkpoints().A;
  a.covered=true;await a.sample();a.covered=false;
  a.next('740099','4.99');await a.sample();await a.sample();await a.sample(940);
  assert.equal(app.engine.get('1').status,'unmatched');
  assert.match(app.engine.get('1').reason,/Feed confirmation pending/);
  assert.deepEqual(store.checkpoints().A,before);
  assert.equal(a.read('740099'),null);
});
test('feed recovery suppresses a confirmed duplicate, keeps the other writer saving and can return home',async t=>{
  const {app,x,y,store,before,lane}=await interruptedPair(t,'B');
  const home=x.strip;x.strip=y.strip.map(v=>({...v}));
  await x.sample();assert.equal(lane.status,'unmatched');
  await x.sample();assert.equal(lane.status,'duplicate');
  assert.equal(store.getRound('B',x.strip[0].id),null);
  y.next('740020','3.40');await y.sample();blank(y.read('740020'));
  assert.deepEqual(store.checkpoints().B,before);
  x.strip=home;x.next('740021','5.90');await x.sample();await x.sample(940);await x.sample(940);
  assert.equal(lane.status,'ready');blank(x.read('740021'));
  assert.equal(app.view().lanes[1].source,'B');assert.equal(store.getRound('B','740020'),null);
});
for(const slot of ['A','B'])test('feed recovery opens one separate '+slot+' segment only after a confirmed distinct advance',async t=>{
  const {app,x,y,store,before,lane,restart}=await interruptedPair(t,slot);
  const segment=slot+'-2';
  x.strip=history('C').slice(0,12);
  await x.sample();await x.sample();await x.sample(100);await x.sample(300);
  assert.equal(lane.status,'unmatched');assert.equal(store.checkpoints()[segment],undefined);
  assert.equal(store.getRound(slot,'710000'),null);
  const extra=slot==='B';
  if(extra)await x.sample(930); // a third pending card will move before confirmation
  y.next('740080','19.80');await y.sample();await y.sample(950);
  blank(y.read('740080'));
  x.next('710001','6.66');await x.sample();await x.sample(930);
  assert.equal(lane.status,'unmatched','only one ID has been read again');
  await x.sample(930);
  assert.equal(lane.status,'ready',lane.reason);
  assert.equal(app.engine.owner(lane).source,segment);
  if(extra){x.browser.lastBackfill=0;await x.sample();blank(store.getRound(segment,'709998'));}
  for(let i=0;i<3;i++){x.browser.lastProbe=0;await x.sample();}
  assert.deepEqual(store.checkpoints()[slot],before);
  assert.ok(store.recent().gaps.some(g=>g.source===slot&&!g.end));
  assert.equal(store.getRound(slot,'710001'),null);
  for(const id of ['709999','710000','710001'])blank(store.getRound(segment,id));
  assert.equal(store.getRound(segment,before.window[0].id),null);
  assert.equal(store.loadState().sequence[slot],2);
  assert.equal(app.view().events.filter(e=>e.type==='new_log'&&e.source===segment).length,1);
  const db=await restart();
  verifyReceipt(db,slot,2,1);
  const rows=verifyReceipt(db,segment,extra?4:3,0);
  assert.deepEqual(rows.map(r=>r.roundId),[...(extra?['709998']:[]),'709999','710000','710001']);
  assert.equal(rows.filter(r=>r.recoveredFromHistory).length,0);
  const resumed=new Engine(db,{clock:iso});resumed.startAll(slot);resumed.take();
  assert.equal(resumed.owner(resumed.get(x.id)).source,segment);
  const fresh={id:'710002',value:'3.27'};
  const ret={at:iso(),status:'ready',phase:'unknown',window:[fresh,...x.strip.slice(0,-1)],
    rounds:[{...fresh,at:iso(),proof:'visible-card',evidence:{index:0,cardId:fresh.id,cardValue:fresh.value,stableReads:2,stripVerified:true}}]};
  resumed.receive(x.id,ret);resumed.receive(x.id,ret);
  assert.equal(db.getRound(segment,fresh.id)?.feedSequence,db.getRound(segment,'710001').feedSequence+1);
  assert.equal(db.recentForLane(segment).length,extra?5:4);
  assert.equal(db.checkpoints()[slot+'-3'],undefined);
  assert.equal(db.sessionReceipts().find(r=>r.source===slot).openGaps,1);
});
test('feed recovery holds a distinct history without a confirmed peer even as it advances',async t=>{
  const {app,x,y,store,before,lane}=await interruptedPair(t);
  y.covered=true;await y.sample();
  x.strip=history('C').slice(0,12);
  await x.sample();await x.sample();x.next('710001','6.66');
  await x.sample();await x.sample(930);await x.sample(930);
  assert.equal(lane.status,'unmatched');assert.match(lane.reason,/other lane/);
  assert.deepEqual(store.checkpoints().A,before);
  assert.equal(store.checkpoints()['A-2'],undefined);
  assert.throws(()=>app.engine.control('newLog',x.id),/confirmation pending/);
  assert.equal(store.getRound('A','710001'),null);
});

test('desktop interruption cannot reuse cached IDs or join similar multipliers with contradictory IDs',async t=>{
  const {a,app,store}=await rig(t);
  await a.sample();const before=store.checkpoints().A, reads=a.reads;
  app.engine.suspend('Desktop interrupted');
  a.strip=a.strip.map((r,i)=>({...r,id:i===0?r.id:String(940000-i)}));
  await a.sample();assert.equal(a.reads,reads+2);
  await a.sample();assert.equal(a.reads,reads+4);
  assert.equal(app.engine.get('1').status,'unmatched');
  assert.equal(a.read('939999'),null);
  assert.deepEqual(store.checkpoints().A,before);
});
test('a sparse checkpoint can relocate archived IDs by feed position but still requires new card reads',async t=>{
  const {a,app,store}=await rig(t);await a.sample();
  a.next('750000','4.71');await a.sample();
  const before=store.checkpoints().A;
  assert.equal(before.window.filter(x=>x.id).length,1);
  a.covered=true;await a.sample();a.covered=false;
  a.next('750001','9.71');await a.sample();await a.sample();
  assert.equal(a.read('750001'),null);
  assert.deepEqual(store.checkpoints().A,before);
  await a.sample(940);
  assert.equal(app.engine.get('1').status,'ready');
  assert.equal(a.read('750001').feedSequence,before.headSequence+1);
});
test('an older possible alignment blocks a split while its original cards are unread',async t=>{
  const {replacement}=await import('../src/feed-recovery.mjs');
  const original={at:iso(),window:history('A').slice(0,10)};
  const side={source:'B',sample:{at:iso(),window:history('B').slice(0,10)}};
  const view=history('C').slice(0,3).concat(original.window.slice(0,6).map(x=>({...x,id:null})));
  const a={sample:{at:iso(),window:view},pending:[]};
  const r=replacement(a,original,side,{verdict:'different'},[],null,{source:'A'},iso());
  assert.match(r.reason,/older positions/);assert.equal(a.feedTrial,null);
});

test('live Health counts only consecutive durable pairs on the owning lane, from first close to first start',async t=>{
  const {app,a,b,restart}=await rig(t,true);
  const meter=slot=>app.view().transitions.find(x=>x.lane===slot);
  const expected=[];
  let prior=null;
  for(let i=0;i<=10;i++){
    const {first}=await a.fly(),id=String(730100+i),value=(22.31+i).toFixed(2);
    if(prior)expected.push(Date.parse(first)-Date.parse(prior));
    prior=a.finish(value);a.next(id,value);
    assert.equal(meter('A').count,Math.max(0,i-1),'no credit before card commit');
    await a.sample(55+i*3);
    const row=a.read(id);
    assert.equal(row.start?.to,first);assert.equal(row.end?.to,prior);
    assert.deepEqual(meter('A').gapsMs,expected);
    assert.equal(meter('B').count,0);
  }
  const run=meter('A');
  assert.equal(run.status,'complete');
  assert.equal(run.medianMs,(expected[4]+expected[5])/2);
  assert.deepEqual(run.rangeMs,[expected[0],expected.at(-1)]);
  const db=await restart(),receipt=db.sessionReceipts().find(r=>r.source==='A'||r.lane==='A');
  assert.equal(receipt.timed,11);
  const day=db.archiveDayPreview('2026-12-20').lanes.find(r=>r.lane==='A');
  assert.deepEqual([day.rounds,day.timed,day.recovered],[receipt.rounds,receipt.timed,receipt.recoveredFromHistory]);
  assert.equal(db.getRound('A','730110').end.to,prior);
});

test('new pairs survive a missing frame, an untimed card and an interruption without bridging a gap',async t=>{
  const {app,a,tick}=await rig(t);
  const meter=()=>app.view().transitions[0];
  const one=async(i,live=true)=>{
    const id=String(740100+i),value=(36.51+i).toFixed(2);
    if(live){await a.fly();a.finish(value);}
    a.next(id,value);await a.sample();
    if(live)assert.ok(a.read(id)?.end);else blank(a.read(id));
  };
  await one(0);await one(1);assert.equal(meter().current,1);
  tick(750);await one(2);assert.equal(meter().current,0);
  await one(3);assert.equal(meter().current,1);
  await one(4,false);await one(5);assert.equal(meter().current,0);
  await one(6);assert.equal(meter().current,1);
  app.engine.visualInterrupted('1');
  await a.sample();await one(7);assert.equal(meter().current,0);
  await one(8);assert.equal(meter().current,1);
  assert.equal(meter().count,1);
});
