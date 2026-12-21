import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../src/engine.mjs';
import {Store} from '../src/store.mjs';
import {DatabaseSync} from 'node:sqlite';
import {DeckServer} from '../src/server.mjs';
import {roundArchive,archiveFiles,roundsOnlyFiles,zipFiles} from '../src/round-export.mjs';
import {roundTimes} from '../public/round-order.mjs';

function put(store,id,at,cardTime,{source='A',value='1.25'}={}){
  store.commit({source,account:source==='A'?'1':'2',at,rounds:[{id,value,cardTime,proof:'visible-card',
    backfill:true,evidence:{cardId:id,cardValue:value}}]});
}
// Decode the stored ZIP entries, not a raw string search for an incidental value.
function unpack(zip){
  const output=Object.create(null);
  let offset=0;
  while(zip.readUInt32LE(offset)===0x04034b50){
    const count=zip.readUInt32LE(offset+18), len=zip.readUInt16LE(offset+26),extra=zip.readUInt16LE(offset+28);
    const name=zip.toString('utf8',offset+30,offset+30+len);
    offset+=30+len+extra;
    output[name]=zip.toString('utf8',offset,offset+count);offset+=count;
  }
  return output;
}
test('clean rounds put catch-up in history-clock order, preserve sessions and leave missed timing blank',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chronology-'));const store=new Store(dir,{minFreeBytes:0});
  try{
    store.commit({source:'A',account:'1',at:'2026-12-20T11:30:00Z',events:[{type:'session_start',message:'Session evidence'}]});
    put(store,'1199','2026-12-20T12:10:00Z','14:09:59');
    put(store,'1172','2026-12-20T12:10:01Z','14:02:00');
    store.gapOpen('A','2026-12-20T12:11:00Z','Capture stopped','1');
    store.gapClose('A','2026-12-20T12:13:00Z','Capture resumed');
    store.commit({source:'A',account:'1',at:'2026-12-20T12:13:00Z',
      events:[{type:'control',message:'Resume requested'}]});
    put(store,'1201','2026-12-20T12:14:01Z','14:13:54');
    const archive=roundArchive('2026-12-20',store.recordsForDay('2026-12-20'));
    assert.deepEqual(archive.rounds.map(r=>r.roundId),['1172','1199','1201']);
    assert.equal(archive.sessions.length,2);
    assert.equal(archive.gaps.length,1);
    assert.deepEqual(archive.rounds[0],{roundId:'1172',multiplier:'1.25',lane:'A',historyTime:'2026-12-20T14:02:00+02:00',startTime:null,closeTime:null});
    const files=archiveFiles(archive);
    assert.ok(files.every(([path])=>path.startsWith('2026/12/20/Round Details/')));
    const zipped=zipFiles(files);
    assert.equal(zipped.readUInt32LE(),0x04034b50);
    assert.ok(zipped.includes('Whole-day.csv'));
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});
test('midnight card rollover does not turn History time into live timing',()=>{
  assert.equal(roundTimes({cardTime:'23:59:59',localAt:'2026-12-21T00:00:10.000+02:00',localDate:'2026-12-21'}).history,'2026-12-20T23:59:59+02:00');
});
test('rounds-only ZIP contains two fields per real round, lanes and time-stamped sessions',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chronology-'));const store=new Store(dir,{minFreeBytes:0});
  try{
    put(store,'1199','2026-12-20T12:10:00Z','14:09:59',{value:'2.15'});
    put(store,'1172','2026-12-20T12:10:01Z','14:02:00',{value:'1.18'});
    put(store,'2993','2026-12-20T12:10:02Z','14:09:59',{source:'B',value:'4.21'});
    store.gapOpen('A','2026-12-20T12:11:00Z','Capture stopped','1');
    store.gapClose('A','2026-12-20T12:13:00Z','Capture resumed');
    store.commit({source:'A',account:'1',at:'2026-12-20T12:13:00Z',
      events:[{type:'control',message:'Resume requested'}]});
    put(store,'1201','2026-12-20T12:14:01Z',null,{value:'3.22'});
    const archive=roundArchive('2026-12-20',store.recordsForDay('2026-12-20'));
    const files=unpack(zipFiles(roundsOnlyFiles(archive))),base='2026/12/20/Flight Deck Rounds/';
    assert.equal(Object.keys(files).length,10);
    assert.ok(Object.keys(files).every(s=>s.startsWith(base)));
    assert.deepEqual(JSON.parse(files[base+'Lane-A/Whole-day.json']),[
      {historyDateTime:'2026-12-20T14:02:00+02:00',multiplier:'1.18'},
      {historyDateTime:'2026-12-20T14:09:59+02:00',multiplier:'2.15'},
      {historyDateTime:null,multiplier:'3.22'},
    ]);
    assert.deepEqual(JSON.parse(files[base+'Lane-B/Whole-day.json']),[
      {historyDateTime:'2026-12-20T14:09:59+02:00',multiplier:'4.21'},
    ]);
    assert.equal(files[base+'Lane-A/Session-02-2026-12-20T14-13-00.csv'],
      'History date and time (SAST),Final multiplier\r\n,3.22\r\n');
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});
test('archive freshness matches the archive date and only advances on committed verified rounds',()=>{
  const dir=mkdtempSync(join(tmpdir(),'archive-freshness-'));
  let store=new Store(dir,{minFreeBytes:0});
  try{
    put(store,'1199','2026-12-21T12:10:00Z','14:09:59');
    put(store,'1198','2026-12-20T22:00:15Z','23:59:59');
    store.commit({source:'A',account:'1',at:'2026-12-21T13:00:00Z',events:[{type:'retry',message:'retry'}]});
    put(store,'1199','2026-12-21T13:10:00Z','15:09:59'); // duplicate ID should not update the saved time
    store.commit({source:'B',account:'2',at:'2026-12-22T13:00:00Z',rounds:[{id:'9999',value:'1.24'}]});
    const state=store.archiveOverview();
    assert.deepEqual(state.archiveDays,['2026-12-22','2026-12-21','2026-12-20']);
    assert.deepEqual(state.archiveLastSaved,{
      '2026-12-22':null,'2026-12-21':'2026-12-21T12:10:00.000000000Z','2026-12-20':'2026-12-20T22:00:15.000000000Z',
    });
    assert.strictEqual(store.archiveOverview(),state);
    store.close();store=new Store(dir,{minFreeBytes:0});
    assert.deepEqual(store.archiveOverview(),state);
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});
test('legacy journal gets a derived archive index without changing original evidence',()=>{
  const dir=mkdtempSync(join(tmpdir(),'archive-legacy-'));
  let store=new Store(dir,{minFreeBytes:0});
  try{
    put(store,'1198','2026-12-20T22:00:15Z','23:59:59');
    const original=store.getRound('A','1198');
    store.close();
    const db=new DatabaseSync(join(dir,'flight.sqlite'));
    db.exec('DROP TABLE round_archive_index; DROP TABLE round_archive_days');
    db.close();
    store=new Store(dir,{minFreeBytes:0});
    assert.deepEqual(store.archiveOverview().archiveLastSaved,{'2026-12-21':null,'2026-12-20':'2026-12-20T22:00:15.000000000Z'});
    assert.deepEqual(store.getRound('A','1198'),original);
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});
test('download routes require authentication and separate all three archive options',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'archive-http-'));const store=new Store(dir,{minFreeBytes:0});
  const server=new DeckServer({runtime:{store,view:()=>({health:{},...store.archiveOverview()})}});
  try{
    const url=await server.listen(0);
    put(store,'1199','2026-12-20T12:10:00Z','14:09:59');
    const prefix=url+'/api/archive/2026-12-20/';
    assert.equal((await fetch(prefix+'rounds.zip')).status,401);
    const login=await fetch(url+'/open/'+server.issue(),{redirect:'manual'}),cookie=login.headers.get('set-cookie').split(';')[0];
    const get=async(kind)=>{
      const response=await fetch(prefix+kind+'.zip',{headers:{cookie}});assert.equal(response.status,200);
      return unpack(Buffer.from(await response.arrayBuffer()));
    };
    const base='2026/12/20/';
    const rounds=await get('rounds');
    assert.deepEqual(JSON.parse(rounds[base+'Flight Deck Rounds/Lane-A/Whole-day.json']),[
      {historyDateTime:'2026-12-20T14:09:59+02:00',multiplier:'1.25'},
    ]);
    const details=await get('details');
    assert.equal(JSON.parse(details[base+'Round Details/Whole-day.json']).rounds[0].roundId,'1199');
    const logs=await get('diagnostics');
    assert.equal(JSON.parse(logs[base+'Recorder Logs/Diagnostics.json']).rounds[0].evidence.cardId,'1199');
    const state=await (await fetch(url+'/api/state',{headers:{cookie}})).json();
    assert.deepEqual(state.archiveLastSaved,{'2026-12-20':'2026-12-20T12:10:00.000000000Z'});
    assert.equal((await fetch(url+'/api/archive/2026-02-31/rounds.zip',{headers:{cookie}})).status,400);
    assert.equal((await fetch(url+'/api/export/2026-12-20T14.json',{headers:{cookie}})).status,200);
  }finally{await server.close();store.close();rmSync(dir,{recursive:true,force:true})}
});

test('49 saves on one lane cannot evict six saved rounds from the other lane card',()=>{
  const dir=mkdtempSync(join(tmpdir(),'lane-order-'));const store=new Store(dir,{minFreeBytes:0});
  try{
    const clock=n=>new Date(Date.parse('2026-12-20T12:00:00Z')+n*1000).toISOString();
    for(let i=0;i<6;i++)put(store,String(50000+i),clock(i),'13:59:0'+i,{source:'B'});
    for(let i=6;i<55;i++)put(store,String(50000+i),clock(i),null);
    const v=new Engine(store,{mode:'replay',clock:()=>clock(60)}).view();
    assert.equal(v.rounds.filter(r=>r.source==='B').length,0);
    assert.deepEqual(v.laneRecents.B.map(r=>r.id),['50005','50004','50003','50002','50001','50000']);
    assert.equal(v.counts.bySource.B,6);
    assert.equal(v.laneRecents.A.length,6);
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});

test('recovery gaps stay visible without splitting the session, while a real restart creates a new session',()=>{
  const dir=mkdtempSync(join(tmpdir(),'session-gaps-'));const store=new Store(dir,{minFreeBytes:0});
  try{
    const d='2026-12-21T', day=d.slice(0,10);
    const now=i=>d+'04:00:'+String(i).padStart(2,'0')+'.000Z';
    const add=(id,i,captureSession)=>store.commit({source:'A',account:'1',at:now(i),captureSession,
      rounds:[{id,value:'3.00',proof:'visible-card',evidence:{cardId:id,cardValue:'3.00'}}]});
    const s1={firstSeq:store.receiptCursor(),startedAt:now(0)};
    add('4001',1,s1);
    store.gapOpen('A',now(2),'Waiting for skipped History cards','1');
    store.gapClose('A',now(3),'History continuity restored');add('4002',4,s1);
    store.gapOpen('A',now(5),'Window lost','1');
    store.gapClose('A',now(6),'History continuity restored');add('4003',7,s1);
    const receipt=store.saveSessionReceipt('A',s1,now(8),'stopped');
    const s2={firstSeq:store.receiptCursor(),startedAt:now(9)};
    add('4004',10,s2);
    const archive=roundArchive(day,store.recordsForDay(day));
    assert.deepEqual(archive.sessions.map(s=>s.rounds.map(r=>r.roundId)),[['4001','4002','4003'],['4004']]);
    assert.deepEqual(archive.sessions.map(s=>s.boundary),['recorded-start','recorded-start']);
    assert.equal(archive.sessions[0].rounds.length,receipt.rounds);
    assert.equal(archive.gaps.length,2);
    assert.equal(store.archiveDayPreview(day).lanes[0].sessions,2);
    assert.equal(store.archiveDayPreview(day).lanes[0].gaps,2);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
