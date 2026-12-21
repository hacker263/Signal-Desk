// An independent checklist can only audit the recorder. It never writes to the journal.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export function compareObserved(dbPath,csvPath) {
  if(statSync(csvPath).size>1048576)throw Error('Input too large');
  const input=readFileSync(csvPath,'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  const header=input.shift(), timing=header==='source,id,value,startUtc,endUtc';
  if((!timing&&header!=='source,id,value')||!input.length)throw Error('Expected source,id,value with optional startUtc,endUtc');
  const utc=value=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  const timingChecks={requested:0,inside:0,missing:[],outside:[]};
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1200; PRAGMA trusted_schema=OFF; BEGIN;');
    const find=db.prepare("SELECT data FROM evidence WHERE kind='rounds' AND source=? AND record_key=?");
    const seen=new Set(),summary={observed:input.length,matched:0,backfilled:0,withStart:0,withEnd:0,missing:[],mismatches:[]};
    for (const line of input) {
      const fields=line.split(',');
      if(fields.length!==(timing?5:3)||!/^[AB](?:-[1-9]\d{0,6})?,\d{4,20},[1-9]\d{0,8}\.\d{2}$/.test(fields.slice(0,3).join(',')))throw Error('Invalid row');
      const [source,id,value,startUtc,endUtc]=fields;
      const boundaries=[['start',startUtc],['end',endUtc]].filter(([,time])=>time);
      if(boundaries.some(([,time])=>!utc(time))||(startUtc&&endUtc&&startUtc>endUtc))throw Error('Invalid UTC boundary');
      timingChecks.requested+=boundaries.length;
      if(seen.has(source+'-'+id))throw Error('Duplicate reference');
      seen.add(source+'-'+id);
      const entry=find.get(source,id);
      if(!entry){summary.missing.push({source,id});continue;}
      const r=JSON.parse(entry.data);
      if(r.value!==value){summary.mismatches.push({source,id,observed:value,recorded:r.value});continue;}
      summary.matched++;if(r.backfill)summary.backfilled++;
      if(r.start)summary.withStart++;
      if(r.end)summary.withEnd++;
      for(const [boundary,time] of boundaries) {
        const range=r[boundary], check={source,id,boundary,observed:time};
        if(!range)timingChecks.missing.push(check);
        else if(Date.parse(time)<Date.parse(range.from)||Date.parse(time)>Date.parse(range.to))
          timingChecks.outside.push({...check,from:range.from,to:range.to});
        else timingChecks.inside++;
      }
    }
    db.exec('COMMIT;');
    return timing?{...summary,timing:timingChecks}:summary;
  } finally {db.close();}
}
if(import.meta.main){
  try{
    const base=fileURLToPath(new URL('../.private/',import.meta.url));
    const result=compareObserved(join(base,'flight.sqlite'),join(base,'observed.csv'));
    console.log(JSON.stringify(result,null,2));
    if(result.matched!==result.observed||(result.timing&&result.timing.inside!==result.timing.requested))process.exitCode=2;
  } catch {console.error('Check .private/observed.csv and the recorder journal. See docs/Operator-guide.md.');process.exitCode=2;}
}
