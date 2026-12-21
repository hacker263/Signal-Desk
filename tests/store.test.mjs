import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.mjs';

const pre = '2026-12-31T21:59:59.987Z';
const post = '2026-12-31T22:00:01.123Z';
const base = {at:pre,source:'B',account:'2'};
const sample = (id='123456',value='1.00',extra={}) => ({
  id,value,proof:'visible-card',evidence:{cardId:id,cardValue:value,index:0},...extra
});
const interval = (from,to) => ({from,to,provenance:'observed transition'});
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),'flight-journal-'));
  const opened = [];
  t.opened = opened;
  t.after(() => {
    for (const item of opened) item.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  });
  return dir;
}
function journal(t, dir=scratch(t), opts) {
  const s = new Store(dir,opts);
  t.opened.push(s);
  return s;
}
function output(s,hour,format='json') {
  const text = readFileSync(join(s.exportDir,hour+'.'+format),'utf8');
  return format === 'json' ? JSON.parse(text) : text;
}
function csvRecords(text) {
  const [header,...lines] = text.trimEnd().split('\r\n');
  const names = header.split(',');
  const rows = lines.map(line => {
    const fields = Array.from(line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g),m => m[1].replaceAll('""','"'));
    assert.equal(fields.length,names.length);
    return Object.fromEntries(names.map((key,i) => [key,fields[i]]));
  });
  return rows;
}

test('scoped identity tolerates handoff and repeated values, preserves conflicts without overwriting', t => {
  const store = journal(t);
  assert.deepEqual(store.commit({...base,rounds:[sample(),sample('123457')]}),{inserted:2,conflicts:0,duplicates:0});
  assert.deepEqual(store.commit({...base,at:post,account:'3',rounds:[sample(),sample('123456','9.99')]}),{inserted:0,conflicts:1,duplicates:1});
  assert.equal(store.commit({...base,at:post,account:'3',rounds:[sample('123456','9.99')]}).duplicates,1);
  assert.equal(store.commit({...base,source:'A',account:'1',rounds:[sample('123456','3.00')]}).inserted,1);
  const recent = store.recent(1);
  assert.equal(recent.rounds.length,1);
  assert.equal(recent.counts.rounds,3);
  assert.deepEqual(recent.counts.bySource,{A:1,B:2});
  assert.equal(recent.counts.conflicts,1);
  assert.equal(recent.conflicts[0].originalAccount,'2');
  assert.equal(recent.conflicts[0].value,'9.99');
  assert.equal(store.getRound('B','123456').value,'1.00');
  assert.equal(store.getRound('B','123456').account,'2');
});

test('no ID, malformed card, wrong ID/result pairing, unverified source stay outside canonical rounds', t => {
  const store = journal(t);
  const rows = [sample(null),sample('123456','1.02',{evidence:{cardId:'123456',cardValue:'1.01'}}),
    sample('123457','3.00',{evidence:{cardId:'123458',cardValue:'3.00'}}),
    sample('123459','0.99'),sample('123460','1.05',{proof:'history-chip'}),sample(123461)];
  store.commit({...base,rounds:rows});
  store.commit({...base,rounds:rows});
  store.commit({...base,source:'unmatched-3',account:'3',rounds:[sample()]});
  const recent = store.recent();
  assert.equal(recent.counts.rounds,0);
  assert.equal(recent.counts.observations,7);
  assert.equal(recent.observations.find(r=>r.id==='123457').evidence.cardId,'123458');
  assert.match(recent.observations[0].reason,/Unmatched/);
});

test('unknown, sub-second, invalid and backfilled boundaries remain distinct, card clock is unclassified', t => {
  const s = journal(t);
  const start = interval('2026-12-31T21:59:59.001100Z','2026-12-31T21:59:59.001900Z');
  const end = interval('2026-12-31T21:59:59.150Z','2026-12-31T21:59:59.290Z');
  s.commit({...base,rounds:[
    sample('123456','1.00',{start,end,cardTime:'00:00:15'}),
    sample('123457','1.09',{end}),sample('123458','1.40',{start,end,backfill:true}),
    sample('123459','1.23',{start:interval(pre,post),end:interval(post,pre)}),
    sample('123460','1.21',{start:end,end:start}),
    sample('123461','2.34',{start:interval('2026-02-31T00:00:00Z',pre)})
  ]});
  const observed = s.getRound('B','123456');
  assert.equal(observed.start.uncertaintyMs,0.8);
  assert.equal(observed.end.uncertaintyMs,140);
  assert.equal(observed.start.from,start.from);
  assert.equal(observed.cardTime,'00:00:15');
  assert.equal(observed.cardTimeMeaning,'unclassified');
  assert.equal(s.getRound('B','123457').start,null);
  assert.equal(s.getRound('B','123457').end.to,end.to);
  for (const id of ['123458','123459','123460','123461']) {
    assert.equal(s.getRound('B',id).start,null);
    assert.equal(s.getRound('B',id).end,null);
  }
  assert.equal(s.recent().counts.observations,4);
});

test('UTC observation time, SAST midnight, cross-hour gap closure and 20-digit ID survive CSV/JSON and restart', t => {
  const dir = scratch(t);
  const first = journal(t,dir);
  const oldHour='2026-12-31T23', newHour='2027-01-01T00';
  const id = '12345678901234567890';
  const window = Array.from({length:35},()=>({value:'1.00',id}));
  first.commit({...base,at:post,window,rounds:[sample(id,'1.00',{at:pre}),sample('100001','1.01',{at:post})],
    observations:[{value:'1.12',reason:'=UNTRUSTED'}],
    events:[{type:'handoff',message:'Comma, quote " and ×'}]});
  const gap = first.gapOpen('B',pre,'Disconnected','2');
  assert.equal(gap,first.gapOpen('B',post,'Already open','2'));
  assert.deepEqual(first.flush(),[oldHour,newHour]);
  assert.equal(output(first,oldHour).gaps[0].end,null);
  first.close();
  const s = journal(t,dir);
  assert.equal(s.gapClose('B',post,'Resumed after comparison'),gap);
  assert.equal(s.gapClose('B',post,'Redundant'),null);
  assert.deepEqual(s.hours().map(h=>h.dirty),[true,true]);
  assert.deepEqual(s.flush(1),[oldHour]);
  assert.deepEqual(s.flush(1),[newHour]);
  assert.deepEqual(s.flush(),[]);
  const before = output(s,oldHour), after = output(s,newHour);
  assert.equal(before.count,1);
  assert.equal(before.rounds[0].id,id);
  assert.equal(before.rounds[0].window.length,25);
  assert.equal(before.rounds[0].localAt,'2026-12-31T23:59:59.987+02:00');
  assert.equal(before.rounds[0].zone,'Africa/Johannesburg');
  assert.equal(after.rounds[0].localAt,'2027-01-01T00:00:01.123+02:00');
  assert.equal(after.rounds[0].at,post);
  assert.equal(before.gaps[0].end,post);
  assert.equal(before.gaps[0].missed,null);
  assert.equal(after.events.find(e=>e.type==='gap_closed').evidence.gap.id,gap);
  for (const archive of [before,after]) {
    const rows = csvRecords(output(s,archive.hour,'csv'));
    assert.deepEqual(rows.map(r=>JSON.parse(r.recordJson)),
      [...archive.rounds,...archive.events,...archive.gaps,...archive.observations,...archive.conflicts]);
    assert.equal(rows.filter(r=>r.kind==='round').length,archive.count);
    assert.ok(rows.every(r=>Number(r.revision)===archive.revision));
  }
  assert.equal(csvRecords(output(s,oldHour,'csv'))[0].roundId,id);
  assert.equal(csvRecords(output(s,newHour,'csv')).find(r=>r.kind==='observation').reason,"'=UNTRUSTED");
  s.close();
  const restored = journal(t,dir);
  assert.deepEqual(restored.flush(),[]);
  restored.flushHour(oldHour,{force:true});
  assert.deepEqual(output(restored,oldHour),before);
});

test('uncommitted checkpoint errors roll back all evidence and counters in the batch', t => {
  const s = journal(t);
  const old = {at:pre,window:[{id:'100000',value:'1.00'}]};
  s.commit({...base,checkpoint:old,state:{owners:{A:'1',B:'2'}}});
  assert.throws(()=>s.commit({...base,checkpoint:{at:post},state:{owners:{B:'3'}},rounds:[sample(),sample('123457','1.09',{at:'n/a'})]}),/UTC/);
  assert.equal(s.getRound('B','123456'),null);
  assert.equal(s.recent().counts.rounds,0);
  assert.deepEqual(s.hours(),[]);
  assert.deepEqual(s.checkpoints(),{B:old});
  assert.deepEqual(s.loadState(),{owners:{A:'1',B:'2'}});
  s.saveState({phase:'released'});
  assert.deepEqual(s.loadState(),{phase:'released'});
});

test('process exits without close after commit, WAL survives and repeated input stays idempotent', t => {
  const dir = scratch(t);
  const url = new URL('../src/store.mjs',import.meta.url).href;
  const batch = {...base,rounds:[sample()],state:{status:'capturing'},checkpoint:{at:pre},events:[{type:'connect',message:'Observed'}]};
  const src = `import {Store} from ${JSON.stringify(url)};
    const s = new Store(${JSON.stringify(dir)});
    s.commit(${JSON.stringify(batch)});
    process.exit(73);`;
  const child = spawnSync(process.execPath,['--input-type=module','-e',src],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(child.status,73,child.stderr);
  const s = journal(t,dir);
  assert.equal(s.loadState().status,'capturing');
  assert.equal(s.checkpoints().B.at,pre);
  assert.equal(s.commit(batch).duplicates,1);
  assert.equal(s.recent().counts.rounds,1);
  assert.equal(s.recent().counts.events,1);
  assert.equal(s.flush().length,1);
  assert.equal(output(s,'2026-12-31T23').rounds[0].id,'123456');
  s.close();
  const db = new DatabaseSync(join(dir,'flight.sqlite'),{readOnly:true});
  try { assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok'); } finally { db.close(); }
});

test('a failed publish stays dirty and regenerates the complete pair after restart', t => {
  const dir = scratch(t);
  const s = journal(t,dir);
  s.commit({...base,rounds:[sample()]});
  const hour = s.hours()[0].hour;
  const path = join(s.exportDir,hour+'.csv');
  mkdirSync(path);
  assert.throws(()=>s.flush());
  assert.equal(s.hours()[0].dirty,true);
  s.close();
  rmdirSync(path);
  writeFileSync(path+'.partial','interrupted');
  const re = journal(t,dir);
  assert.deepEqual(re.flush(),[hour]);
  assert.equal(re.hours()[0].dirty,false);
  assert.deepEqual(JSON.parse(csvRecords(output(re,hour,'csv'))[0].recordJson),output(re,hour).rounds[0]);
  rmSync(path);
  re.flushHour(hour);
  assert.equal(csvRecords(output(re,hour,'csv')).length,1);
  assert.throws(()=>re.flushHour('../private'),/Invalid/);
});

test('disk reserve stops evidence and exports but preserves a small outage path', t => {
  const dir = scratch(t);
  const s = journal(t,dir,{minFreeBytes:Number.MAX_SAFE_INTEGER});
  assert.throws(()=>s.commit({...base,rounds:[sample()]}),{code:'LOW_DISK'});
  assert.equal(s.recent().counts.rounds,0);
  s.gapOpen('B',pre,'Low disk','2');
  assert.throws(()=>s.flush(),{code:'LOW_DISK'});
  s.close();
  const restored = journal(t,dir,{minFreeBytes:0});
  assert.equal(restored.recent().gaps[0].reason,'Low disk');
  assert.throws(()=>restored.gapClose('B',post,'recovered',-1),/Invalid/);
  restored.gapClose('B',post,'recovered',0);
  assert.equal(restored.recent().gaps[0].missed,0);
  assert.equal(restored.flush().length,2);
});

test('sensitive keys and URLs never flow into journals or archives', t => {
  const s = journal(t);
  const secret = 'fixture-should-not-appear';
  const evidence = {password:secret,cookies:[secret],profile:secret,child:{authorization:secret},link:'https://example.invalid/'+secret};
  s.commit({...base,events:[{type:'status',message:'token='+secret,evidence}],checkpoint:{...evidence,at:pre},
    state:{...evidence,phase:'paused'},rounds:[sample('100001','1.00',{evidence:{...evidence,cardId:'100001',cardValue:'1.00'}})]});
  const [hour] = s.flush();
  for (const data of [s.checkpoints(),s.loadState(),s.recent(),output(s,hour),output(s,hour,'csv')])
    assert.ok(!JSON.stringify(data).includes(secret));
  assert.equal(s.loadState().phase,'paused');
});

test('late History proof preserves only linked live timing and can supplement one already-stored ID', t => {
  const s=journal(t), begin='2026-12-31T21:59:58.800Z', close='2026-12-31T21:59:59.300Z';
  const start=interval(begin,begin),end=interval(close,close);
  const id='930001',value='1.05',window=[{id,value}];
  const proof={...sample(id,value),backfill:true};
  const link={method:'observed-boundaries/ordered-chip/card-v1',chipAt:pre,chipValue:value,liveFinal:value,index:0,cardId:id};
  const timed={...proof,start,end,evidence:{...proof.evidence,timingLink:link}};
  s.commit({...base,window,rounds:[proof]});
  s.commit({...base,window,rounds:[timed],account:'other',at:post});
  assert.equal(s.getRound('B',id).end,null);
  s.commit({...base,window,rounds:[timed],at:post});
  const rec=s.getRound('B',id);
  assert.equal(rec.at,pre);assert.equal(rec.start.from,begin);assert.equal(rec.end.to,close);
  assert.equal(rec.evidence.timingConfirmedAt,post);
  assert.equal(s.recent().counts.rounds,1);assert.equal(s.hours()[0].count,1);
  const wrong={...timed,evidence:{...timed.evidence,timingLink:{...link,chipAt:begin}}};
  s.commit({...base,source:'A',window,rounds:[wrong],at:post});
  assert.equal(s.getRound('A',id).end,null);
});
