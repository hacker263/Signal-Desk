// A gap uses the first affirmative sample of each phase ("to"), never
// a bracket midpoint, wall-clock of a card, or a timestamp from history.
export function gapStats(samples){
  const gapsMs=samples.map(x=>x.gapMs).filter(Number.isSafeInteger);
  const ordered=[...gapsMs].sort((a,b)=>a-b),n=ordered.length;
  return {gapsMs,count:n,medianMs:n?(ordered[(n-1)>>1]+ordered[n>>1])/2:null,
    rangeMs:n?[ordered[0],ordered[n-1]]:null};
}
export class GapRun {
  constructor(lane,target=10){
    if(!/^[AB](-[0-9]+)?$/.test(lane))throw Error('Unknown lane');
    this.lane=lane;this.target=target;this.samples=[];this.best=[];this.breaks=0;this.source=null;
  }
  get complete(){return this.best.length>=this.target;}
  interrupt(){
    if(this.complete)return;
    if(this.samples.length)this.breaks++;
    this.samples=[];this.source=null;
  }
  accept(sample){
    if(this.complete)return false;
    if(!Number.isSafeInteger(sample?.gapMs)||sample.gapMs<=0||sample.gapMs>120000||
       !['dom','window','canvas'].includes(sample.source)){this.interrupt();return false;}
    if(this.source&&this.source!==sample.source)this.interrupt();
    this.source=sample.source;
    this.samples.push({gapMs:sample.gapMs,source:sample.source});
    if(this.samples.length>=this.best.length)this.best=this.samples.slice();
    return true;
  }
  view(){
    return {lane:this.lane,target:this.target,method:'first visible close to first visible next start',
      status:this.complete?'complete':'running',current:this.samples.length,breaks:this.breaks,
      ...gapStats(this.best),samples:this.best.slice()};
  }
  estimate({lane,source,nextStart,consecutive}){
    if(!this.complete||this.lane!==lane||!consecutive||source!==this.source)return null;
    const t=Date.parse(nextStart?.to),from=Date.parse(nextStart?.from);
    if(!Number.isFinite(t)||!Number.isFinite(from)||from>=t||t-from>1250)return null;
    const {rangeMs,count}=this.view();
    // A zero-width range has no observed variation to support a window.
    if(rangeMs[1]<=rangeMs[0])return null;
    return {kind:'retrospective-estimate',from:new Date(t-rangeMs[1]).toISOString(),
      to:new Date(t-rangeMs[0]).toISOString(),nextStart:nextStart.to,lane,count,rangeMs};
  }
}
