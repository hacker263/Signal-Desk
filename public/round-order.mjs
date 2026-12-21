export const lex=(a,b)=>a<b?-1:a>b?1:0;
const dayOK=s=>typeof s==='string'&&/^20\d{2}-\d\d-\d\d$/.test(s)&&
  Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export const exportDayOK=dayOK;
export function local(utc){
  if(!utc||!Number.isFinite(Date.parse(utc)))return null;
  return new Date(Date.parse(utc)+7200000).toISOString().slice(0,19)+(utc.match(/\.\d+/)?.[0]??'')+'+02:00';
}
export function roundTimes(r){
  const start=local(r.start?.to),close=local(r.end?.to);
  let history=null;
  if(r.cardTime&&r.localDate&&r.localAt){
    // Card times are observed local clock labels, not officially classified.
    // A rollover-sized difference means the visible card was from yesterday.
    const t=Date.parse(r.localDate+'T'+r.cardTime+'+02:00'), observed=Date.parse(r.localAt);
    if(Number.isFinite(t)&&Number.isFinite(observed)){
      const date=t-observed>43200000?new Date(Date.parse(r.localDate)-86400000).toISOString().slice(0,10):r.localDate;
      history=date+'T'+r.cardTime+'+02:00';
    }
  }
  const orderedBy=history?'history-clock':start?'observed-start':close?'observed-close':'verification-only';
  return {start,close,history,sortTime:history??start??close??r.localAt,orderedBy};
}
export const roundArchiveDay=r=>(roundTimes(r).sortTime??r.localAt).slice(0,10);
function timeKey(s){return (s??'').replace(/(?:\.([0-9]+))?\+02:00$/,(_,f='')=>'.'+f.padEnd(9,'0'))}
export function chronology(a,b){
  const time=lex(timeKey(roundTimes(a).sortTime),timeKey(roundTimes(b).sortTime));
  if(time)return time;
  if(a.source===b.source){
    for(const rows of [a.window,b.window]){
      const i=rows?.findIndex(r=>r.id===a.id)??-1,j=rows?.findIndex(r=>r.id===b.id)??-1;
      if(i>=0&&j>=0&&i!==j)return j-i;
    }
  }
  return lex(a.source,b.source)||lex(a.at,b.at)||lex(a.id,b.id);
}


// Verified feed positions override clock/arrival order within that source.
// Across sources, keep the best-effort time merge; it is not a shared feed
// sequence. Refill each source's own slots so sorting cannot create cycles.
export function orderVisibleRounds(records,{newest=false,preferClock=false}={}){
  const direction=newest?-1:1;
  const hasClock=r=>roundTimes(r).orderedBy!=='verification-only';
  const rows=[...records].sort((a,b)=>(preferClock?Number(hasClock(b))-Number(hasClock(a)):0)||
    direction*chronology(a,b));
  const slots=new Map();
  for(let i=0;i<rows.length;i++){
    const r=rows[i];
    if(!Number.isSafeInteger(r.feedSequence)||r.feedSequence<1)continue;
    if(!slots.has(r.source))slots.set(r.source,[]);
    slots.get(r.source).push(i);
  }
  for(const indexes of slots.values()){
    const ordered=indexes.map(i=>rows[i]).sort((a,b)=>direction*(a.feedSequence-b.feedSequence||chronology(a,b)));
    indexes.forEach((i,j)=>{rows[i]=ordered[j];});
  }
  return rows;
}
