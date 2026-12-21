// Only this lane's live worker owns this object. It retains no state on disk.
// The diagnostic detector can propose an edge, never an ID or an official final.
import {Timing,step} from './match.mjs';
import {ShapeStart} from './shape-start.mjs';
import {DiagnosticFlight} from './diagnostic-flight.mjs';

const iso=t=>new Date(t).toISOString();
const bracket=(a,b,provenance)=>({from:iso(a),to:iso(b),provenance});
const validFinal=value=>typeof value==='string'&&/^[1-9]\d{0,8}\.\d{2}$/.test(value);
const equal=(a,b)=>a?.length===b?.length&&a.every((x,i)=>x.value===b[i].value&&(!x.id||!b[i].id||x.id===b[i].id));
const values=w=>w.map(x=>({value:x.value,id:null}));
const oneStep=(a,b)=>a.length>=6&&b.length>=6&&step(values(a),values(b))===1&&step(a,b)===1;
const frameLimit=500, chipLimit=2000, proofLimit=4500;

export class OfficialTiming extends Timing {
  breakRun(){
    this.priorPair=this.pendingPair=null;
    super.breakRun();
  }
  clearEvidence(reason){
    super.clearEvidence(reason);
    this.shapeStart=new ShapeStart();
    this.continuity=new DiagnosticFlight();
    this.lastShape=this.history=this.flight=this.direct=this.path=this.anchor=null;
    this.probing=false;
  }
  interrupt(reason){this.reset(reason);}

  // A card proof consumes all visual candidates. Only a durable, adjacent
  // official pair can extend the Health measurement across that proof.
  committed(row){
    const next=this.pendingPair, prior=this.priorPair;
    this.pendingPair=null;
    if(!next||!row||row.id!==next.id||row.backfill||!Number.isSafeInteger(row.feedSequence)||
       row.start?.to!==next.start.to||row.end?.to!==next.end.to||
       row.evidence?.timingLink?.cardId!==row.id)return this.breakRun();
    if(prior){
      const elapsed=Date.parse(row.start.to)-Date.parse(prior.end);
      if(prior.source===row.source&&prior.account===row.account&&next.method===prior.method&&
        prior.id===next.baseId&&next.predecessor===prior.id&&row.feedSequence===prior.sequence+1&&
        Date.parse(row.start.from)>Date.parse(prior.end)&&elapsed>0&&elapsed<=120000){
        this.gapObserver?.({source:next.method,consecutive:true,gapMs:elapsed});
      }else this.breakRun();
    }
    this.priorPair={source:row.source,account:row.account,id:row.id,sequence:row.feedSequence,
      method:next.method,end:row.end.to,lastFrame:next.lastFrame};
  }
  checkBridge(t,method){
    const prior=this.priorPair;
    if(!prior)return;
    if(prior.method!==method||!Number.isFinite(t)||t<=prior.lastFrame||t-prior.lastFrame>frameLimit)
      return this.breakRun();
    prior.lastFrame=t;
  }

  // Use the ordered display read BEFORE opening a card. A response arriving
  // after a close may describe a poll that started before it.
  beforeRead(frame){
    if(this.pendingPair)this.breakRun(); // no synchronous commit on the previous read
    const t=Date.parse(frame.at),from=Date.parse(frame.readFrom);
    if(!Number.isFinite(t)||!frame.window?.length){this.reset('unready');return {};}
    if(frame.timingReset||frame.interrupted)this.reset('navigation');
    const old=this.history;
    if(old && (t<old.t||t-old.t>1250))this.reset('clock_gap');
    const w=frame.window;
    const h={w,t,from:Number.isFinite(from)&&from<=t?from:null};
    this.history=h;
    if(frame.phase==='unknown'&&this.path==='dom')this.reset('unready');
    if(frame.phase!=='unknown')this.directCue(t,frame.phase,'dom',frame.liveFinal,old);
    const f=this.flight;
    if(f){
      if(equal(f.base,w)){
        if(f.head)this.reset('strip_changed');
        else if(f.end&&h.from>f.closed)f.after=h;
      }else if(f.head){
        if(!equal(f.head.w,w))this.reset('strip_changed');
      }else if(oneStep(f.base,w)&&!f.base.some(x=>x.value===w[0].value)){
        f.head=h;
      }else this.reset('strip_changed');
      if((f.head&&!f.end&&t-f.head.t>frameLimit)||(f.end&&t-f.closed>chipLimit&&!f.head))this.reset('expired');
    }
    this.history=h;
    const active=this.flight;
    // Give the close reader a bounded opportunity to finish. A missing
    // visual callback must never indefinitely prevent a new official save.
    const deferHead=!!active?.head && t-active.head.t<480 &&
      (!active.end||(!active.final && !this.ordered(active)));
    const freshFlight=this.previous?.phase==='flying'&&t-Date.parse(this.previous.at)<=frameLimit;
    // Once the waiting pattern has settled, leave the approaching start
    // unobscured. A new official head always takes priority over backfill.
    const settling=this.shapeStart.waitAt!=null&&t-this.shapeStart.waitAt<=1650;
    return {deferHead,deferProof:!!(freshFlight&&!active?.head)||deferHead||settling||!!(active?.end&&!active.head),official:true};
  }
  ordered(f){
    // A known, previously timed predecessor AND a complete unchanged read
    // after the close bound the insertion. A first sighting alone cannot.
    return !!(f.head&&f.after&&f.predecessor&&f.base[0].id===f.predecessor&&
      f.head.from>f.after.t&&f.after.from>f.closed);
  }
  startFlight(from,to,method,history=this.history){
    if(!history||to-history.t>1250||history.t>to+frameLimit||history.w.length<6)return;
    this.flight={start:bracket(from,to,'Visible '+method+' start'),base:history.w,
      predecessor:this.anchor,method,latest:to};
    this.anchor=null;
    this.mark('observed_start',{source:method,phase:'flying'});
  }
  closeFlight(t,method,final){
    const f=this.flight;
    if(!f||f.method!==method)return;
    if(!f.end){
      if(t<=f.latest||t-f.latest>frameLimit||f.head&&f.head.t<t)return this.reset('clock_gap');
      f.end=bracket(f.latest,t,'Visible '+method+' close');
      f.closed=t;
      this.lastObservedClose=f.end.to;
      this.mark('observed_end',{source:method,phase:'ended',hasStart:true,finalRead:validFinal(final)});
    }
    if(validFinal(final)){
      if(f.final&&f.final!==final)return this.reset('final_mismatch');
      f.final=final;
    }
  }
  shape(packet){
    if(this.probing)return;
    const {at,shape}=packet;
    if(!Number.isSafeInteger(at)||!this.history)return;
    this.checkBridge(at,'window');
    const prior=this.lastShape;
    if(this.path&&this.path!=='window'||prior&&(at<=prior.at||at-prior.at>frameLimit||
       !prior.read))return this.reset('clock_gap');
    this.path='window';
    const proposal=this.shapeStart.push(at,shape);
    this.continuity.frame(at,shape,!!proposal);
    this.lastShape={at,shape};
    if(proposal){
      const first=at-proposal.confirmationMs;
      this.startFlight(first-proposal.bracketMs,first,'window');
    }
    if(shape==='flying'){
      if(!this.flight&&!this.shapeStart.pending)this.anchor=null;
      if(this.flight?.end||this.flight?.head&&at-this.flight.head.t>frameLimit)return this.reset('strip_changed');
      if(this.flight)this.flight.latest=at;
    }else if((shape==='dark'||shape==='waiting')&&this.flight&&!this.flight.end){
      this.reset('missed_start');return;
    }
    if(['waiting','flying'].includes(shape))this.previous={at:iso(at),phase:shape,method:'window'};
  }
  visualCue(cue){
    if(this.probing)return;
    const t=Date.parse(cue.at);
    if(cue.method==='window'){
      const last=this.lastShape;
      if(!last||last.at!==t||last.read)return;
      last.read=true;
      if(!this.flight&&last.shape==='other'&&cue.phase!=='ended')this.breakRun();
      const paired=this.continuity.cue(t,cue.phase,'window');
      if(cue.phase==='ended' && last.shape==='other'){
        if(paired||this.flight?.end)this.closeFlight(t,'window',cue.liveFinal);
        else if(this.flight)this.reset('unready');
        this.previous={at:cue.at,phase:'ended',method:'window'};
      }else if(last.shape==='other'&&this.flight||cue.phase==='ended'&&last.shape!=='other'||
        cue.phase==='waiting'&&last.shape==='flying')this.reset('unready');
      return;
    }
    if(cue.method==='canvas')this.directCue(t,cue.phase,'canvas',cue.liveFinal);
  }
  directCue(t,phase,method,oldFinal,old){
    if(this.probing)return;
    this.checkBridge(t,method);
    const prior=this.direct;
    if(this.path&&this.path!==method||prior&&(t<=prior.at||t-prior.at>frameLimit)||phase==='unknown'){
      this.reset('clock_gap');return;
    }
    this.path=method;
    if(phase==='flying'){
      if(prior?.phase==='waiting'&&(!old||equal(old.w,this.history.w)))this.startFlight(prior.at,t,method);
      if(!this.flight)this.anchor=null;
      if(this.flight?.end)this.reset('next_flight');
      else if(this.flight)this.flight.latest=t;
    }else if(phase==='ended'&&(prior?.phase==='flying'||this.flight?.end))this.closeFlight(t,method,oldFinal);
    else if(phase==='waiting'&&this.flight&&!this.flight.end)this.reset('missed_start');
    this.direct={phase,at:t};this.previous={phase,at:iso(t),method};
  }
  beginProof(index){
    this.probing=true;
    if(index!==0||!this.flight?.end||!this.flight.head)this.flight=null;
  }
  finish(sample){
    // Official proof is independent of phase. Never accept a timestamp or a
    // preconstructed link supplied by a sample, a History clock or a retry.
    const rows=this.clean(sample);
    const f=this.flight,w=sample.window;
    const t=Date.parse(sample.at);
    if(sample.interrupted||sample.timingReset||!sample.visual&&this.path==='window'){
      this.reset('timing_reset');return rows;
    }
    if(this.probing||rows.length){
      const r=rows.length===1?rows[0]:null, e=r?.evidence;
      const proved=Date.parse(r?.at);
      const post=Date.parse(e?.stripCheckedAt);
      const eligible=this.probing&&r&&f?.end&&f.head&&r.proof==='visible-card'&&
        typeof r.id==='string'&&/^\d{4,20}$/.test(r.id)&&validFinal(r.value)&&
        e.stableReads===2&&e.index===0&&e.cardId===r.id&&e.cardValue===r.value&&e.expected===r.value&&
        e.stripVerified===true&&w[0]?.id===r.id&&w[0]?.value===r.value&&
        !f.base.some(x=>x.id===r.id||x.value===r.value)&&equal(f.head.w,w)&&oneStep(f.base,w)&&
        !r.backfill&&proved>=t&&post>=proved&&post-f.closed<=proofLimit&&
        f.head.t<=t&&f.head.t>=f.closed&&f.head.t-f.closed<=chipLimit&&
        t>=f.closed&&(!f.final||f.final===r.value)&&(this.ordered(f)||f.final===r.value);
      if(eligible){
        r.start=f.start;r.end=f.end;
        r.evidence.timingLink={method:'observed-boundaries/ordered-chip/card-v2',cardId:r.id,index:0,
          chipAt:iso(f.head.t),chipValue:r.value,liveFinal:f.final??null,
          priorId:f.predecessor??null,unchangedAfterClose:f.after?.from?iso(f.after.from):null,
          readFrom:f.head.from?iso(f.head.from):null,stripCheckedAt:e.stripCheckedAt};
        this.mark('timing_linked',{index:0,hasStart:true,hasEnd:true,finalRead:!!f.final,backfill:false});
      }else if(f)this.mark('withheld',{reason:'card_mismatch',hasStart:true,hasEnd:!!f.end});
      const observed=this.lastObservedClose;
      const anchor=eligible?r.id:null;
      const lastFrame=this.lastShape?.at??this.direct?.at;
      if(eligible&&Number.isSafeInteger(lastFrame)&&lastFrame>=f.closed&&
          (!this.lastShape||this.lastShape.read)){
        this.pendingPair={id:r.id,baseId:f.base[0].id,predecessor:f.predecessor,method:f.method,
          start:f.start,end:f.end,lastFrame};
        this.clearEvidence('proof_time');
      }else this.reset('proof_time');
      this.lastObservedClose=observed;this.anchor=anchor;
    }
    this.history={t,w};
    return rows;
  }
}
