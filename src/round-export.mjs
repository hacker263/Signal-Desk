// Presentation and portable exports only. The underlying evidence is never rewritten.
import {crc32} from 'node:zlib';
import {orderVisibleRounds,roundTimes,roundArchiveDay,exportDayOK as dayOK,lex,local} from '../public/round-order.mjs';
export {dayOK as exportDayOK};
export const HISTORY_RECOVERY=Object.freeze({checkpoint:'checkpoint-gap',held:'held-history-card'});
const recoveredFromHistory=r=>r.backfill===true&&
  (r.evidence?.historyRecovery===HISTORY_RECOVERY.checkpoint||r.evidence?.historyRecovery===HISTORY_RECOVERY.held);
const isoFile=s=>s.slice(0,19).replaceAll(':','-');
const clean=r=>{
  const t=roundTimes(r);
  return {roundId:r.id,multiplier:r.value,lane:r.source,historyTime:t.history,startTime:t.start,closeTime:t.close,
    ...(Number.isSafeInteger(r.feedSequence)?{ordering:'verified feed sequence'}:t.orderedBy==='verification-only'?{ordering:'unconfirmed'}:{})};
};
export const isArchiveBoundary=r=>r.type==='session_start'||
  r.type==='control'&&['Start requested','Resume requested'].includes(r.message);
export function roundArchive(day, records){
  if(!dayOK(day))throw new TypeError('Invalid date');
  const all=records.rounds;
  const gates=records.events.filter(isArchiveBoundary);
  const breaks=records.gaps.filter(g=>{
    const open=local(g.start),end=local(g.end);
    return open?.slice(0,10)<=day&&(!end||end.slice(0,10)>=day);
  });
  const groups=new Map(), rows=orderVisibleRounds(all.filter(r=>roundArchiveDay(r)===day));
  for(const r of rows){
    // A gap splits coverage, not the recording session. Use the same start
    // that feeds the recorder's receipt, or a real legacy start event.
    const recorded=Number.isSafeInteger(r.captureStartSeq)&&r.captureStartSeq>=0&&
      local(r.captureStartedAt)&&r.captureStartedAt<=r.at;
    const begin=recorded?r.captureStartedAt:gates
      .filter(e=>e.account===r.account&&e.source===r.source&&e.at<=r.at)
      .map(e=>e.at).sort().at(-1)??null;
    const key=r.source+'|'+(recorded?'recorded:'+r.captureStartSeq+':'+begin:begin?'legacy:'+begin:'unknown');
    const boundary=recorded?'recorded-start':begin?'legacy-start-event':'start-unknown';
    if(!groups.has(key))groups.set(key,{lane:r.source,sessionStart:local(begin),boundary,firstVerified:local(r.at),rounds:[]});
    const group=groups.get(key);
    if(local(r.at)<group.firstVerified)group.firstVerified=local(r.at);
    group.rounds.push(clean(r));
  }
  return {date:day,timezone:'Africa/Johannesburg',rounds:rows.map(clean),
    gaps:breaks.map(g=>({lane:g.source,from:local(g.start),to:local(g.end)})),
    sessions:[...groups.values()].sort((a,b)=>lex(a.firstVerified,b.firstVerified))};
}
// Summarize the exact same date projection used to build the downloads.
// No round proof, timestamps, account aliases or event messages go over this endpoint.
export function archiveDayPreview(archive,records=[]){
  const lanes=new Map();
  const recovered=new Set(records.filter(recoveredFromHistory).map(r=>r.source+':'+r.id));
  const lane=id=>{
    if(!lanes.has(id))lanes.set(id,{lane:id,rounds:0,timed:0,recovered:0,sessions:0,gaps:0,openGaps:0});
    return lanes.get(id);
  };
  for(const round of archive.rounds){
    const entry=lane(round.lane);
    entry.rounds++;
    if(round.startTime&&round.closeTime)entry.timed++;
    if(recovered.has(round.lane+':'+round.roundId))entry.recovered++;
  }
  for(const session of archive.sessions)lane(session.lane).sessions++;
  for(const gap of archive.gaps){
    const row=lane(gap.lane);row.gaps++;
    if(!gap.to)row.openGaps++;
  }
  return {date:archive.date,timezone:archive.timezone,lanes:[...lanes.values()].sort((a,b)=>lex(a.lane,b.lane))};
}
export function roundCSV(rows,{receiptBreakdown=false}={}){
  const columns=['roundId','multiplier','lane','historyTime','startTime','closeTime','ordering'];
  if(receiptBreakdown)columns.push('recoveredFromHistory');
  return columns.join(',')+'\r\n'+rows.map(r=>columns.map(k=>r[k]??'').join(',')).join('\r\n')+'\r\n';
}
export function sessionReceiptFileName(receipt){
  return 'FlightDeck-Session-'+receipt.source+'-'+local(receipt.endedAt).slice(0,10)+'-SAST.zip';
}
export function sessionReceiptFiles({receipt,rounds}){
  const receiptBreakdown=Number.isSafeInteger(receipt.recoveredFromHistory);
  const rows=orderVisibleRounds(rounds).map(r=>receiptBreakdown
    ?{...clean(r),recoveredFromHistory:recoveredFromHistory(r)}:clean(r));
  const name='Session-'+receipt.source+'-'+isoFile(local(receipt.startedAt));
  const files=[[name+'/Receipt.json',JSON.stringify({...receipt,timezone:'Africa/Johannesburg',
    startedLocal:local(receipt.startedAt),endedLocal:local(receipt.endedAt)},null,2)+'\n'],
    [name+'/Rounds.json',JSON.stringify(rows,null,2)+'\n'],[name+'/Rounds.csv',roundCSV(rows,{receiptBreakdown})]];
  if(receiptBreakdown)files.push([name+'/Receipt.csv',
    'lane,roundsSaved,fullyTimed,recoveredFromHistory,openGaps\r\n'+
    [receipt.source,receipt.rounds,receipt.timed,receipt.recoveredFromHistory,receipt.openGaps].join(',')+'\r\n']);
  return files;
}
export function archiveFiles(data){
  const base=data.date.replaceAll('-','/')+'/Round Details/';
  const meta={date:data.date,timezone:data.timezone};
  const files=[
    [base+'Whole-day.json',JSON.stringify({...meta,gaps:data.gaps,rounds:data.rounds},null,2)+'\n'],
    [base+'Whole-day.csv',roundCSV(data.rounds)],
    [base+'Read me.txt','History time is the clock displayed on the completed History card. Its meaning is not confirmed. Start and close are directly observed or blank. A gap records an interruption in verification, not proof of missing rounds. Closing a gap does not start a recording session. Session filenames use the recorded session start, or the first verification when the start was not recorded.\r\n'],
  ];
  for(const [i,s] of data.sessions.entries()){
    const name=base+'Session-'+String(i+1).padStart(2,'0')+'-'+s.lane+'-'+isoFile(s.sessionStart??s.firstVerified);
    files.push([name+'.json',JSON.stringify({...meta,...s},null,2)+'\n'],[name+'.csv',roundCSV(s.rounds)]);
  }
  return files;
}
// Rounds Only keeps exactly two fields. Do not turn save/verification
// time into the History clock when the completed card supplied no clock.
export function roundsOnlyFiles(data){
  const base=data.date.replaceAll('-','/')+'/Flight Deck Rounds/';
  const files=[];
  const csvHead='History date and time (SAST),Final multiplier';
  const lanes=new Map();
  for(const round of data.rounds){
    if(!lanes.has(round.lane))lanes.set(round.lane,[]);
    lanes.get(round.lane).push(round);
  }
  function add(name,rows){
    const clean=rows.map(r=>({historyDateTime:r.historyTime,multiplier:r.multiplier}));
    files.push([name+'.json',JSON.stringify(clean,null,2)+'\n'],
      [name+'.csv',[csvHead,...clean.map(r=>(r.historyDateTime??'')+','+r.multiplier)].join('\r\n')+'\r\n']);
  }
  for(const [lane,rounds] of [...lanes].sort(([a],[b])=>lex(a,b))){
    const laneBase=base+'Lane-'+lane+'/';
    add(laneBase+'Whole-day',rounds);
    const sessions=data.sessions.filter(s=>s.lane===lane);
    for(const [i,session] of sessions.entries()){
      const name=laneBase+'Session-'+String(i+1).padStart(2,'0')+'-'+isoFile(session.sessionStart??session.firstVerified);
      add(name,session.rounds);
    }
  }
  return files;
}
export function zipFiles(files){
  const parts=[],central=[];let offset=0,centralSize=0;
  for(const [name,value] of files){
    const path=Buffer.from(name),data=Buffer.from(value),checksum=crc32(data);
    const h=Buffer.alloc(30),c=Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(33,12);h.writeUInt32LE(checksum,14);
    h.writeUInt32LE(data.length,18);h.writeUInt32LE(data.length,22);h.writeUInt16LE(path.length,26);
    c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(33,14);c.writeUInt32LE(checksum,16);
    c.writeUInt32LE(data.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(path.length,28);c.writeUInt32LE(offset,42);
    parts.push(h,path,data);central.push(c,path);offset+=h.length+path.length+data.length;centralSize+=c.length+path.length;
  }
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(centralSize,12);end.writeUInt32LE(offset,16);return Buffer.concat([...parts,...central,end]);
}

// The offline rehearsal and live server export the same formats.
export function dayExportFiles(day,kind,records){
  const prefix=day.replaceAll('-','/')+'/Recorder Logs/';
  return kind==='diagnostics'?[
    [prefix+'Diagnostics.json',JSON.stringify(Object.fromEntries(Object.entries(records)
      .map(([k,v])=>[k,v.filter(r=>r.localDate===day)])),null,2)+'\n'],
  ]:(kind==='rounds'?roundsOnlyFiles:archiveFiles)(roundArchive(day,records));
}
