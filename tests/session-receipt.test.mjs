import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {Engine} from '../src/engine.mjs';
import {DeckServer} from '../src/server.mjs';
import {packet} from '../fixtures/traffic.mjs';
import {HISTORY_RECOVERY,sessionReceiptFiles,roundArchive} from '../src/round-export.mjs';
import {DatabaseSync} from 'node:sqlite';
const at=n=>new Date(Date.parse('2026-12-20T21:59:55Z')+n*1000).toISOString();
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'flight-receipt-'));
  const store=new Store(dir,{minFreeBytes:0});
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})});
  return store;
}
const round=(store,id,source,sec,{backfill=false,timed=false,historyRecovery}={})=>{
 const value='1.24',range=n=>({from:at(n-1),to:at(n),provenance:'Fixture observed'});
 store.commit({source,account:source==='A'?'1':'2',at:at(sec),rounds:[{id,value,backfill,
  start:timed?range(sec-2):null,end:timed?range(sec-1):null,
  proof:'visible-card',evidence:{cardId:id,cardValue:value,...(historyRecovery?{historyRecovery}:{})}}]});
};
test('receipt covers only the lane and session and remains exact across midnight and later rounds',async t=>{
 const store=setup(t);
 round(store,'5000','A',0);
 const firstSeq=store.receiptCursor();
 round(store,'5001','A',3,{timed:true});
 round(store,'6001','B',4);
 round(store,'5002','A',8,{backfill:true});
 store.gapOpen('A',at(9),'Observed outage','1');
 const r=store.saveSessionReceipt('A',{firstSeq,startedAt:at(1)},at(10),'stopped');
 assert.deepEqual([r.rounds,r.timed,r.backfilled,r.recoveredFromHistory,r.openGaps,r.openGap?.from],[2,1,1,0,1,at(9)]);
 round(store,'5003','A',11);
 store.gapClose('A',at(13),'Later recovery');
 const exported=store.sessionReceiptExport(r.id);
 assert.deepEqual(exported.rounds.map(row=>row.id),['5001','5002']);
 assert.equal(store.sessionReceipts()[0].openGap.from,at(9));
 const server=new DeckServer({runtime:{store}});try{
   const url=await server.listen(0),path=url+'/api/session-receipt/'+r.id+'.zip';
   assert.equal((await fetch(path)).status,401);
   const session=await fetch(url+'/open/'+server.issue(),{redirect:'manual'});
   const res=await fetch(path,{headers:{cookie:session.headers.get('set-cookie').split(';')[0]}});
   assert.equal(res.status,200);
   assert.equal(res.headers.get('content-disposition'),
     'attachment; filename="FlightDeck-Session-A-2026-12-21-SAST.zip"');
   const data=Buffer.from(await res.arrayBuffer());
   assert.equal(data.readUInt32LE(),0x04034b50);assert.ok(data.includes('Receipt.json'));
   assert.ok(data.includes('5002'));assert.ok(!data.includes('5003'));
 }finally{await server.close()}
});
function proof(store,id,observed,confirmed){
 const value='1.24',window=[{id,value}],source='A',account='1';
 const original={id,value,proof:'visible-card',backfill:true,evidence:{index:0,cardId:id,cardValue:value}};
 const range=n=>({from:at(n),to:at(n),provenance:'Fixture observed'});
 const row=confirmed===undefined?original:{...original,start:range(observed-2),end:range(observed-1),evidence:{
   ...original.evidence,timingLink:{method:'observed-boundaries/ordered-chip/card-v1',chipAt:at(observed),
     liveFinal:value,chipValue:value,index:0,cardId:id}
 }};
 store.commit({source,account,at:at(confirmed??observed),window,rounds:[row]});
}
test('receipt downloads are byte-exact after same-time and backdated live timing amendments',async t=>{
 const store=setup(t), session={firstSeq:store.receiptCursor(),startedAt:at(0)};
 proof(store,'720001',3);
 proof(store,'720002',4);
 const receipt=store.saveSessionReceipt('A',session,at(10),'paused');
 assert.equal(receipt.timed,0);
 const server=new DeckServer({runtime:{store}});
 try{
   const url=await server.listen(0),path=url+'/api/session-receipt/'+receipt.id+'.zip';
   const login=await fetch(url+'/open/'+server.issue(),{redirect:'manual'});
   const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
   const get=async()=>{
     const r=await fetch(path,{headers});
     assert.equal(r.status,200);
     return Buffer.from(await r.arrayBuffer());
   };
   const before=await get();
   proof(store,'720001',3,10); // later DB transaction, exact same displayed time
   proof(store,'720002',4,9); // later DB transaction, wall clock before stop
   const after=await get();
   assert.deepEqual(after,before);
   const projection=roundArchive('2026-12-20',store.recordsForDay('2026-12-20'));
   assert.deepEqual(projection.rounds.map(r=>[r.roundId,!!r.startTime,!!r.closeTime]),[
     ['720001',true,true],['720002',true,true]
   ]);
   const subsequent=store.saveSessionReceipt('A',session,at(11),'stopped');
   assert.equal(subsequent.timed,2);
   assert.ok(store.sessionReceiptExport(subsequent.id).rounds.every(r=>r.start&&r.end));
 }finally{await server.close();}
});
test('legacy receipts without a timing sequence fence still use a strictly later confirmation timestamp',t=>{
 const store=setup(t), session={firstSeq:store.receiptCursor(),startedAt:at(0)};
 proof(store,'730001',3);
 const receipt=store.saveSessionReceipt('A',session,at(7),'stopped');
 proof(store,'730001',3,9);
 const other=new DatabaseSync(join(store.dir,'flight.sqlite'));
 try{other.exec("UPDATE evidence SET data=json_remove(data,'$.evidence.timingConfirmedAfterReceiptSeq') WHERE kind='rounds'");}
 finally{other.close();}
 const files=sessionReceiptFiles(store.sessionReceiptExport(receipt.id));
 assert.equal(JSON.parse(files[1][1])[0].closeTime,null);
});

test('normal stop emits one receipt before the intentional stop gap is opened',t=>{
 const store=setup(t);let now=at(0);
 const e=new Engine(store,{clock:()=>now});
 e.startAll();e.take();
 now=at(2);e.receive('1',packet(now,'A',0,{count:1,backfill:true}));
 assert.equal(e.captureSessions.has('A'),true);
 now=at(3);e.control('stop','1');
 const [r]=store.sessionReceipts();
 assert.equal(r.rounds,1);assert.equal(r.timed,0);
 assert.equal(r.openGap,null);
 assert.equal(e.captureSessions.has('A'),false);
 e.endCaptureSessions('shutdown');
 assert.equal(store.sessionReceipts().length,1);
});

test('engine records only positively proven checkpoint recovery as the visible results shift',t=>{
 const store=setup(t);let now=at(0);
 const engine=new Engine(store,{clock:()=>now});
 engine.startAll();engine.take();
 const sample=(sec,offset,n)=>{
   now=at(sec);
   engine.receive('1',packet(now,'A',offset,{count:n,backfill:true}));
 };
 sample(1,0,1); // Ordinary startup History, not recovery.
 assert.equal(store.getRound('A','412560').evidence.historyRecovery,undefined);
 sample(2,2,1); // Proved two results advanced; only the first card was read.
 assert.equal(store.getRound('A','412562').evidence.historyRecovery,HISTORY_RECOVERY.checkpoint);
 assert.equal(store.getRound('A','412561'),null);
 sample(3,3,3); // One regular new result; the second missed card is read later.
 assert.equal(store.getRound('A','412563').evidence.historyRecovery,undefined);
 assert.equal(store.getRound('A','412561').evidence.historyRecovery,HISTORY_RECOVERY.checkpoint);
 now=at(4);engine.control('stop','1');
 const [r]=store.sessionReceipts();
 assert.deepEqual([r.rounds,r.timed,r.recoveredFromHistory,r.openGaps],[4,0,2,0]);
 const files=sessionReceiptFiles(store.sessionReceiptExport(r.id));
 const rounds=JSON.parse(files.find(([f])=>f.endsWith('/Rounds.json'))[1]);
 assert.deepEqual(rounds.filter(r=>r.recoveredFromHistory).map(r=>r.roundId).sort(),['412561','412562']);
 const csv=files.find(([f])=>f.endsWith('/Rounds.csv'))[1].trim().split('\r\n');
 assert.match(csv[0],/,recoveredFromHistory$/);
 assert.equal(csv.slice(1).filter(row=>row.endsWith(',true')).length,2);
 assert.equal(files.find(([f])=>f.endsWith('/Receipt.csv'))[1],
   'lane,roundsSaved,fullyTimed,recoveredFromHistory,openGaps\r\nA,4,0,2,0\r\n');
 const day=roundArchive('2026-12-20',store.recordsForDay('2026-12-20'));
 assert.equal(day.rounds.some(r=>Object.hasOwn(r,'recoveredFromHistory')),false,'no day archive schema change');
});

test('legacy receipts do not infer recovery from old backfill and keep their exported schema',t=>{
 const store=setup(t),session={firstSeq:store.receiptCursor(),startedAt:at(0)};
 round(store,'740001','A',2,{backfill:true,historyRecovery:HISTORY_RECOVERY.held});
 const receipt=store.saveSessionReceipt('A',session,at(4),'stopped');
 assert.equal(receipt.recoveredFromHistory,1);
 const other=new DatabaseSync(join(store.dir,'flight.sqlite'));
 try{other.exec("UPDATE session_receipts SET data=json_remove(data,'$.recoveredFromHistory','$.openGaps')");}
 finally{other.close();}
 const report=store.sessionReceiptExport(receipt.id);
 assert.equal(report.receipt.recoveredFromHistory,undefined);
 const files=sessionReceiptFiles(report);
 assert.equal(files.length,3);
 assert.equal(JSON.parse(files[1][1])[0].recoveredFromHistory,undefined);
 assert.doesNotMatch(files[2][1],/recoveredFromHistory/);
});
