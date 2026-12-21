import {orderVisibleRounds,roundTimes} from '../public/round-order.mjs';
// A recorder always owns two logical slots. Account numbers are replaceable writers.
// All changes are serialized here, including the commit that transfers a lease.
import { GapRun } from './gaps.mjs';
import { compare, Timing } from './match.mjs';
import {HISTORY_RECOVERY} from './round-export.mjs';
import {checkpointView,confirmed,disjoint,replacement,sameCardPosition,stableCard} from './feed-recovery.mjs';
const iso = () => new Date().toISOString();
const age = (now,at) => at ? Date.parse(now)-Date.parse(at) : Infinity;
const key = w => w.map(x=>x.value).join('|');
const cleanWindow = w => Array.isArray(w) ? w.slice(0,25).map(x=>({id:x?.id??null,value:x?.value})) : [];
const proofAgeMs = 150000;
const pacedDelay = (delays, attempt) => delays[Math.min(attempt-1,delays.length-1)];
const nameAt = (a,at) => a?.names?.findLast(entry=>!at || Date.parse(entry.at) <= Date.parse(at))?.name || null;
const hasProof = (a,now) => a.verifiedInSession && age(now,a.lastVerifiedAt) <= proofAgeMs;
const safeName = value => {
  if(typeof value!=='string'||value.length>48||!/^$|^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'-]*$/u.test(value.trim()))
    throw Error('Use up to 48 characters for the local account name');
  return value.trim();
};
const blank = (now,reason='Waiting for two fresh histories') => ({verdict:'unclear',reason,at:now,offset:null,overlap:0,matches:0,contradictions:0,ids:0,left:[],right:[]});
const defaults = () => ({
  sequence: {A:1,B:1}, owners:{A:'1',B:'2'}, accounts:['1','2','3'].map((account,i)=>({
    account, enabled:i<2, allowReload:true, intent:i<2?'run':'standby', target:null
  }))
});
function liveAccount(saved,Observer) {
  const unknownRelease=!!saved.releasePending;
  return {...saved,names:Array.isArray(saved.names)?saved.names:[],proofSince:null,proofStalled:false,allowReload:saved.allowReload??true,unknownRelease,status:unknownRelease?'error':saved.intent==='pause'?'paused':saved.intent==='standby'?'standby':'stopped',
    reason:unknownRelease?'Release interrupted. Confirm the dedicated window has closed on the PC.':'',released:!unknownRelease, sample:null, tick:[], tracker:new Observer(), lastVerifiedAt:null,lastChangeAt:null,lastFreshFrameAt:null,
    pending:[],checkpointAttempts:0,checkpointRetryAt:null,returnAttempts:0,returnAt:null,requireOfficialOverlap:false,reloads:saved.reloads??0,retryAt:saved.retryAt??null,resetRequired:true,attempts:0,failedAt:null,signal:null,visual:null,verifiedInSession:false};
}
// UI status only: seeing a recent phase is not the same as saving a round with both boundaries.
export function liveTimingState(a,now) {
  if(!a||a.status!=='ready'||a.halt||a.released)return 'inactive';
  const cue=a.tracker?.previous;
  const elapsed=Date.parse(now)-Date.parse(cue?.at);
  if(elapsed>=0&&elapsed<=1500&&['waiting','flying','ended'].includes(cue?.phase))return 'working';
  const reason=a.visual?.reason??'';
  if(/^No fresh game pixels\./.test(reason))return 'no-frames';
  if(/unavailable|protected|could not start/i.test(reason))return 'unavailable';
  return 'waiting';
}
export class Engine {
  constructor(store,{clock=iso,mode='live',resume=true,timingTrace=null,observer=Timing}={}) {
    this.store=store; this.clock=clock; this.mode=mode;
    const config=resume && store.loadState() || defaults();
    this.accounts=config.accounts.map(a=>liveAccount(a,observer));
    this.timingTrace=timingTrace;
    if(timingTrace)for(const a of this.accounts)
      a.tracker.setTrace((event,data)=>timingTrace.emit(a.account,event,data));
    for(const a of this.accounts)if(a.intent==='prepare'){
      a.intent='standby';a.status=a.unknownRelease?'error':'standby';
    }
    this.lanes=Object.entries(config.owners).map(([slot,account])=>({
      slot,account,number:config.sequence[slot],source:slot+(config.sequence[slot]>1?'-'+config.sequence[slot]:''),
      covered:false, checkpoint:null
    }));
    const saved=store.checkpoints();
    for(const l of this.lanes) {
      l.checkpoint=saved[l.source]??null;
      if (l.checkpoint) {
        this.get(l.account).requireOfficialOverlap=true;
        const t=l.checkpoint.at;
        store.gapOpen(l.source,t,'Recorder restarted after last checkpoint',l.account);
      }
    }
    // Scope measurements to a single uninterrupted owner and source.
    this.runs=new Map();
    if(mode==='live')for(const a of this.accounts)a.tracker.setGapObserver(event=>{
      const l=this.owner(a);
      if(!l)return;
      const run=this.runFor(l);
      if(!event||a.status!=='ready'||a.released||a.halt||a.resetRequired||!l.covered||!this.session.ok||this.lowDisk){
        run.interrupt();return;
      }
      if(event.gapMs===null){
        const estimate=run.estimate({...event,lane:l.source});
        if(estimate){
          a.estimates??=[];
          a.estimates.push({estimate,claim:event.claim});
          a.estimates=a.estimates.slice(-25);
        }
        run.interrupt();
      }else run.accept(event);
    });
    this.captureSessions=new Map();
    this.since=this.clock(); this.lastError=''; this.comparison=blank(this.clock());
    this.session={ok:true,reason:''}; this.due=[]; this.lowDisk=false;
    this.nextReference=this.lanes.find(l=>this.get(l.account).intent==='run')?.slot??'A';
  }
  runFor(l){
    let run=this.runs.get(l.slot);
    if(!run||run.lane!==l.source||run.account!==l.account){
      run=new GapRun(l.source);run.account=l.account;this.runs.set(l.slot,run);
    }
    return run;
  }
  beginTimingPilot(slot='A') {
    const l=this.lanes.find(x=>x.slot===slot);
    if(this.mode!=='live'||this.timingPilot||!l)return false;
    this.timingPilot={slot,run:this.runFor(l),status:'running'};
    return true;
  }
  endTimingPilot(status='stopped') {
    const p=this.timingPilot;
    if(!p||p.status!=='running')return;
    p.status=p.run.complete?'complete':status;
    p.report={...p.run.view(),status:p.status};
  }
  timingPilotView() {
    const p=this.timingPilot;
    if(!p)return null;
    const lane=this.lanes.find(l=>l.slot===p.slot);
    if(p.run.complete||p.run!==this.runFor(lane))this.endTimingPilot();
    return p.report??p.run.view();
  }
  publishEstimates(a,l,at){
    if(!a.estimates?.length)return;
    a.estimates=a.estimates.filter(({estimate,claim})=>{
      if(estimate.lane!==l.source||age(at,estimate.nextStart)>90000)return false;
      if(!claim.cardId)return true;
      const round=this.store.getRound(l.source,claim.cardId);
      if(!round)return true;
      if(round.end||round.account!==a.account||round.value!==claim.value||
         round.evidence?.timingLink?.cardId!==round.id||round.evidence.timingLink.chipValue!==round.value||
         (round.start&&age(estimate.from,round.start.to)<0))return false;
      // Immutable supplemental evidence, never amend either observed field.
      this.event(a,'estimated_close','Estimated close window for round #'+round.id,
        {roundId:round.id,estimate},at,l.source);
      return false;
    });
  }
  get(id) { const a=this.accounts.find(a=>a.account===String(id)); if(!a) throw Error('Unknown account'); return a; }
  owner(a) { return this.lanes.find(l=>l.account===a.account); }
  target(a) { return this.lanes.find(l=>l.slot===a.target) || this.owner(a); }
  peer(l) { return this.lanes.find(p=>p!==l); }
  checkpointView(l) { return checkpointView(this.store,l); }
  clearTrial(a) { a.feedTrial=null;a.pending=[]; }
  separate(l,a,at) {
    this.outage(l,'Original History unavailable',l.checkpoint.at);
    // The retired gap remains open. Its final receipt belongs to the old
    // source. The new ordinal and its first cards are committed together.
    this.endCaptureSession(l,'new-history',at);
    l.number++;l.source=l.slot+'-'+l.number;l.checkpoint=null;l.reference=null;
    this.clearTrial(a);
    a.checkpointAttempts=0;a.checkpointRetryAt=null;a.requireOfficialOverlap=false;
    a.tracker.reset('navigation');a.signal=null;a.lastVerifiedAt=null;
  }
  config() {
    return {sequence:Object.fromEntries(this.lanes.map(l=>[l.slot,l.number])),owners:Object.fromEntries(this.lanes.map(l=>[l.slot,l.account])),
      accounts:this.accounts.map(({account,enabled,allowReload,intent,target,reloads,retryAt,halt,releasePending,names})=>({account,enabled,allowReload,intent,target,reloads,retryAt,names,halt:!!halt,releasePending:!!releasePending}))};
  }
  save() {this.store.saveState(this.config());}
  event(a,type,message,evidence={},at=this.clock(),source) {
    this.store.commit({source:source??this.target(a)?.source??'station',account:a.account,at,events:[{type,message,evidence}],state:this.config()});
  }
  queue(a,action) {
    if(!this.due.some(d=>d.account===a.account&&d.action===action)) this.due.push({account:a.account,action});
  }
  take() {return this.due.splice(0);}
  startAll(slot=null) {
    for(const a of this.accounts) if((!slot||this.owner(a)?.slot===slot)&&a.enabled&&a.intent==='run'&&!a.unknownRelease) {
      if(a.halt){a.status='blocked'; a.reason='Review required before reconnecting';continue;}
      if(this.start(a))this.event(a,'session_start','Recorder opened a capture session');
    }
  }
  start(a) {
    if(!a.enabled||!a.released||this.lowDisk||a.halt) return false;
    if(!this.target(a))return false;
    Object.assign(a,{status:'starting',intent:'run',released:false,reason:'Opening a dedicated profile',sample:null,
      pending:[],feedTrial:null,historyRecoverySlots:[],lastChangeAt:null,lastFreshFrameAt:null,proofSince:null,proofStalled:false,resetRequired:true,failedAt:null,signal:null});
    a.tracker.reset(); this.queue(a,'open'); return true;
  }
  outage(l,reason,at=this.clock()) {
    if(!l)return;
    if(l.covered || !this.get(l.account).resetRequired) {
      l.covered=false;
      if(l.checkpoint)this.store.gapOpen(l.source,at,reason,l.account);
    }
    const a=this.get(l.account);
    if(l.checkpoint)a.requireOfficialOverlap=true;
    a.tracker.reset();a.resetRequired=true;a.signal=null;a.verifiedInSession=false;a.proofSince=null;a.proofStalled=false;
    a.historyRecoverySlots=[];
    if(this.peer(l)?.covered || (this.nextReference===l.slot&&!l.checkpoint)) this.nextReference=this.peer(l).slot;
  }
  requestRelease(a,intent,reason) {
    const l=this.owner(a);
    if(l) this.outage(l,reason);
    if(a.unknownRelease)return;
    a.releasePending=!a.released;
    a.feedTrial=null;
    a.intent=intent; a.checkpointRetryAt=null; a.checkpointAttempts=0; a.returnAt=null; a.returnAttempts=0; a.tracker.reset(); a.signal=null; a.pending=[]; a.sample=null;
    a.status='releasing'; a.reason=reason;
    this.due=this.due.filter(x=>x.account!==a.account); this.queue(a,'close');
  }
  released(id,ok) {
    const a=this.get(id);
    a.released=ok;a.releasePending=!ok;
    if(ok&&['stop','standby'].includes(a.intent))a.halt=false;
    if(!ok) {
      a.status='error';a.halt=true;
      a.reason='Release unconfirmed. Close only this dedicated game window and retry Stop.';
      this.lastError=a.reason;
    } else {
      a.status=({pause:'paused',stop:'stopped',standby:'standby',run:'disconnected'})[a.intent];
      if(a.intent!=='run') a.reason='Dedicated browser closed. Recorder released.';
    }
    if(!this.lowDisk)this.event(a,ok?'released':'release_failed',a.reason);
    if(ok && this.owner(a) && (a.intent==='pause'||a.intent==='run'))this.rotate(this.owner(a));
  }
  rotate(l) {
    if(!l?.checkpoint||!this.peer(l).covered||this.lowDisk||!this.session.ok||!this.get(l.account).released)return;
    if(this.accounts.some(a=>a.target===l.slot&&a.intent==='run'))return;
    const spare=this.accounts.find(a=>a.enabled&&a.intent==='standby'&&a.released&&!a.halt);
    if(!spare) return;
    spare.target=l.slot; spare.reloads=0;spare.retryAt=null;
    this.start(spare);this.event(spare,'standby_check','Comparing standby with the remaining live history');
  }
  endCaptureSession(lane,reason,at=this.clock()) {
    const session=lane&&this.captureSessions.get(lane.source);
    if(!session)return;
    this.captureSessions.delete(lane.source);
    if(this.lowDisk)return;
    try{this.store.saveSessionReceipt(lane.source,session,at,reason);}
    catch{this.lastError='Capture stopped, but the session receipt could not be saved. Existing round records are unchanged.';}
  }
  endCaptureSessions(reason) {
    const at=this.clock();
    for(const lane of this.lanes)this.endCaptureSession(lane,reason,at);
  }
  control(action,id,value) {
    if(action==='stopAll') {
      this.endCaptureSessions('stopped');
      for(const a of this.accounts) {
        if(!this.owner(a))a.target=null;
        this.requestRelease(a,this.owner(a)?'stop':'standby','Operator stopped all capture');
      }
      if(!this.lowDisk)this.save();
      return 'Stopping all observers';
    }
    const a=this.get(id), l=this.owner(a);
    if(action==='setAccountName') {
      const name=safeName(value);
      if(name===(nameAt(a)??''))return 'Account name unchanged';
      if(this.lowDisk)throw Error('Free disk space before saving');
      if(a.names.length>=256)throw Error('Account name change limit reached');
      const previous=a.names;
      a.names=[...previous,{at:this.clock(),name}];
      try{this.save();}catch(error){a.names=previous;throw error;}
      return name?'Local account name saved':'Local account name cleared';
    }
    if(a.status==='releasing')throw Error('Wait for confirmed release');
    if(a.unknownRelease) {
      if(action!=='confirmClosed')throw Error('Confirm closure on the recorder PC before continuing.');
      a.unknownRelease=false;a.releasePending=false;a.released=true;a.halt=false;
      a.intent=a.intent==='pause'?'pause':l?'stop':'standby';a.status=a.intent==='pause'?'paused':l?'stopped':'standby';
      a.reason='Local operator confirmed the dedicated window was closed.';
      this.event(a,'release_review',a.reason);return a.reason;
    }
    if(this.lowDisk&&!['stop','pause'].includes(action))throw Error('Free disk space before starting');
    switch(action) {
      case 'pause': case 'stop': {
        if(!a.enabled)throw Error('Account is disabled');
        if(action==='pause'&&(a.intent!=='run'||a.status==='error'))throw Error('Only an active account can be paused');
        if(l)this.endCaptureSession(l,action==='pause'?'paused':'stopped');
        if(!l) a.target=null;
        this.requestRelease(a,action==='pause'?'pause':l?'stop':'standby',action==='pause'?'Paused for manual use':'Capture stopped');
        if(action==='stop'&&l)for(const other of this.accounts.filter(x=>x.target===l.slot)) {
          other.target=null; this.requestRelease(other,'standby','Replacement cancelled');
        }
        break;
      }
      case 'start': case 'resume': {
        if(!a.enabled||!a.released||a.halt)throw Error('Review this account on the PC before starting');
        if(action==='resume'&&a.intent!=='pause')throw Error('Only a paused account can resume');
        if(!l&&!a.target) {
          a.intent='standby';a.status='standby';a.reason='Standby ready. The new owner keeps its lane.';
          this.event(a,'standby','Account returned to standby without taking over the active lane');
          return a.reason;
        }
        a.attempts=0;a.reloads=0;a.retryAt=null;
        if(!this.start(a))throw Error('Account cannot start');
        break;
      }
      case 'prepareStandby': {
        if(l||!a.enabled||!a.released||a.halt||a.intent!=='standby')throw Error('First enable an idle standby account.');
        a.status='starting';a.intent='prepare';a.released=false;
        a.reason='Preparing the dedicated standby browser';
        this.queue(a,'open');break;
      }
      case 'enableStandby':case 'disableStandby': {
        if(l)throw Error('The current lane owner cannot be disabled');
        a.enabled=action==='enableStandby';
        if(!a.enabled){a.target=null;this.requestRelease(a,'standby','Standby disabled');}
        else {if(a.intent!=='pause')a.intent='standby';for(const x of this.lanes)if(['paused','disconnected'].includes(this.get(x.account).status))this.rotate(x);}
        break;
      }
      case 'toggleReload': a.allowReload=!a.allowReload;break;
      case 'retry': {
        if(!['login','blocked','error','disconnected'].includes(a.status))throw Error('No local review required');
        if(a.status==='error'&&!a.released)throw Error('Confirm Stop before reconnecting');
        a.halt=false;a.attempts=0;
        if(a.released){if(!this.start(a))throw Error('Start the assigned account first');}
        else {a.status='waiting';a.reason='Checking visible page';a.tracker.reset();this.queue(a,'retry');}
        break;
      }
      case 'newLog': {
        const target=this.target(a);
        if(!target||!target.checkpoint||a.status!=='unmatched'||!this.fresh(a))throw Error('A fresh unmatched history is required');
        const peer=this.peer(target), other=this.get(peer.account);
        if(!a.target||!peer.covered||!this.fresh(other)||!hasProof(other,this.clock())||
           !disjoint(other.sample,a.sample)||!disjoint(this.checkpointView(target),a.sample)||
           compare(other.sample,a.sample,{now:this.clock()}).verdict!=='different')
          throw Error('Feed confirmation pending. Check both dedicated views.');
        this.separate(target,a,this.clock());
        this.event(a,'new_log','Operator opened a separate history. No continuity assumed.');
        break;
      }
      default: throw Error('Unknown control');
    }
    if(!this.lowDisk)this.event(a,'control',({start:'Start requested',resume:'Resume requested',toggleReload:a.allowReload?'Duplicate reload allowed':'Automatic reload disabled',
      stop:'Stop requested',pause:'Manual release requested',retry:'Operator requested review',prepareStandby:'Standby sign-in requested',enableStandby:'Standby enabled',disableStandby:'Standby disabled',newLog:'New log requested'})[action]);
    return 'Request accepted';
  }
  fresh(a,now=this.clock()) {return a.sample?.status==='ready'&&!a.released&&age(now,a.sample.at)>=-100&&age(now,a.sample.at)<=5000;}
  suspend(reason) {
    for(const l of this.lanes){
      if(l.checkpoint)this.get(l.account).requireOfficialOverlap=true;
      this.outage(l,reason,l.checkpoint?.at??this.clock());
    }
    for(const a of this.accounts) {
      this.clearTrial(a);
      if(!a.released&&['waiting','ready','duplicate','unmatched','stalled'].includes(a.status)) {
        a.status='stalled';a.sample=null;a.reason=reason;a.signal=null;a.tracker.reset();
      }
    }
    this.comparison=blank(this.clock(),reason);
  }
  sessionChange({ok,reason}) {
    this.session={ok,reason};
    if(!ok)this.suspend(reason);
  }
  diskFault() {
    if(this.lowDisk)return;
    this.lowDisk=true;this.lastError='Storage unavailable. Free space or check the recorder drive before restarting.';
    try{this.suspend(this.lastError);}catch{}
    for(const l of this.lanes)l.covered=false;
    for(const a of this.accounts)if(!a.released){a.resetRequired=true;this.requestRelease(a,'stop',this.lastError);}
  }
  fault(a,status,reason,at=this.clock()) {
    this.clearTrial(a);
    const l=this.owner(a);
    if(l)this.outage(l,reason,a.sample?.at??at);
    const changed=a.status!==status||a.reason!==reason;
    a.tracker.reset();a.signal=null;a.status=status;a.reason=reason;a.sample=null;
    if(status==='blocked'){
      a.halt=true; a.returnAt=null; a.checkpointRetryAt=null;
      this.due=this.due.filter(d=>d.account!==a.account||d.action==='close');
    }
    if(changed) {
      if(['error','blocked','disconnected'].includes(status))this.lastError='Account '+a.account+' · '+reason;
      this.event(a,status,reason,{},at);
    }
    if(status==='away'){
      a.requireOfficialOverlap=true;
      a.returnAt??=new Date(Date.parse(at)+3000).toISOString();
    }
    if(status==='disconnected'){
      a.requireOfficialOverlap=true;
      a.failedAt=at;a.attempts++;
      this.requestRelease(a,'run',reason);
    }
  }
  // Processing the passive DOM frame cannot write an official result. The
  // usual receive path still validates the lease, continuity and full card.
  phaseFrame(id,frame) {
    const a=this.get(id), trace=this.timingTrace, clock=this.clock();
    trace?.emit(id,'frame',{source:'dom',phase:frame.phase,status:frame.status,
      signals:frame.signals,finalRead:frame.liveFinal!=null,visual:!!frame.canvas,hasWindow:!!frame.window?.length});
    if(frame.timingReset && a.status==='ready'){
      a.tracker.reset('navigation');a.signal=null;
    }
    if(!this.session.ok||this.lowDisk||a.status!=='ready'||a.intent!=='run'||a.released||a.halt||
       a.resetRequired||!this.owner(a)?.covered||!this.fresh(a)){
      trace?.emit(id,'reject',{source:'dom',reason:'lease'});
      return null;
    }
    if(a.tracker.beforeRead){
      if(!Number.isFinite(age(clock,frame.at))||age(clock,frame.at)>1000||age(clock,frame.at)<-250){
        a.tracker.reset('clock_gap');return null;
      }
      a.domPhase=frame.phase;
      const flags=a.tracker.beforeRead({...frame,window:cleanWindow(frame.window)});
      return {...flags,beginProof:index=>a.tracker.beginProof(index)};
    }
    if(!Number.isFinite(age(clock,frame.at))||age(clock,frame.at)>1000||age(clock,frame.at)<-250||
       age(frame.at,a.tracker.previous?.at)<=0) {
      trace?.emit(id,'reject',{source:'dom',reason:'out_of_order'});
      return null;
    }
    const deferProof=frame.phase==='flying'||(frame.phase==='unknown'&&a.signal?.phase==='flying'&&
      age(frame.at,a.signal.at)>=0&&age(frame.at,a.signal.at)<350);
    a.domPhase=frame.phase;
    if(!['waiting','flying','ended'].includes(frame.phase))return {deferProof};
    a.tracker.push({...frame,window:cleanWindow(frame.window),rounds:[]});
    a.domFrameAt=frame.at;
    a.signal=null;
    return {observed:true,deferProof};
  }
  visualShape(id,packet) {
    const a=this.get(id),now=Date.parse(this.clock());
    if(!a.tracker.shape||a.status!=='ready'||a.resetRequired||a.released||a.halt||this.lowDisk||
       !this.session.ok||!a.sample?.visual||!this.owner(a)?.covered||!this.fresh(a)||a.domPhase&&a.domPhase!=='unknown'||
       !Number.isSafeInteger(packet.at)||packet.at>now||now-packet.at>750||packet.at<=a.revokedThrough)return;
    a.tracker.shape(packet);
  }
  visualInterrupted(id) {
    const a=this.get(id);
    a.lastFreshFrameAt=null;
    const method=a.signal?.method??a.tracker.previous?.method;
    a.revokedThrough=Date.parse(this.clock());
    if(a.tracker.interrupt||method==='window'||method==='canvas'){
      a.tracker.reset('timing_reset');a.signal=null;
    }
    a.visual={ok:false,reason:'Game view changed. Waiting for fresh visual timing.'};
  }
  visualFrame(id,at) {
    const a=this.get(id),elapsed=age(this.clock(),at);
    if(a.status!=='ready'||a.released||a.halt||a.resetRequired||!this.session.ok||
       !Number.isFinite(elapsed)||elapsed<0||elapsed>800||age(at,a.lastFreshFrameAt)<=0)return;
    a.lastFreshFrameAt=at;
  }
  // A visual cue is accepted only inside a recent, approved game sample.
  cue(id,cue) {
    const a=this.get(id);
    const trace=this.timingTrace;
    trace?.emit(id,'cue',{source:cue.method,phase:cue.phase,finalRead:cue.liveFinal!=null});
    if(!this.fresh(a)||a.status!=='ready'||!this.session.ok||a.resetRequired||!a.sample.visual){
      trace?.emit(id,'reject',{source:cue.method,reason:'lease'});return;
    }
    if(['waiting','flying','ended'].includes(a.domPhase))return;
    if(a.tracker.visualCue){
      const t=Date.parse(cue.at),elapsed=age(this.clock(),cue.at);
      if(!Number.isFinite(elapsed)||elapsed<0||elapsed>750||t<=a.revokedThrough||a.released||a.halt||
         !this.owner(a)?.covered||this.lowDisk)return;
      a.tracker.visualCue(cue);return;
    }
    if(age(a.sample.at,a.domFrameAt)<0||age(cue.at,a.sample.at)<0||age(cue.at,a.sample.at)>2000||age(cue.at,a.signal?.at)<=0||
       age(cue.at,a.tracker.previous?.at)<=0){
      trace?.emit(id,'reject',{source:cue.method,reason:'old_frame'});return;
    }
    a.tracker.push({...a.sample,at:cue.at,phase:cue.phase,historyOnly:cue.phase==='unknown',method:cue.method,liveFinal:cue.liveFinal,rounds:[],observations:[]});
    a.signal=cue;
  }
  receive(id,sample) {
    const a=this.get(id), now=this.clock();
    if(sample?.timingReset||sample?.interrupted||sample?.viewRestored)this.clearTrial(a);
    if(!['run','prepare'].includes(a.intent)||a.released||a.halt||a.status==='releasing'||!this.session.ok||this.lowDisk)return;
    if(a.intent==='prepare') {
      if(sample.status==='ready'&&sample.window?.length){
        this.event(a,'standby_ready','Signed-in game confirmed. Releasing the standby until needed.');
        this.requestRelease(a,'standby','Standby prepared');this.save();
      } else this.fault(a,sample.status==='disconnected'?'blocked':sample.status,sample.reason||'Standby awaiting sign-in');
      return;
    }
    if(sample.status!=='ready'||!sample.window?.length) {
      if(!this.target(a)?.checkpoint&&sample.observations?.length) this.store.commit({source:'unmatched-'+id,account:id,at:sample.at??now,
        window:cleanWindow(sample.window),observations:sample.observations.slice(0,50)});
      this.fault(a,sample.status==='ready'?'waiting':sample.status,sample.reason||'Waiting for rendered evidence',sample.at??now);return;
    }
    if(!Number.isFinite(age(now,sample.at))||age(now,sample.at)>5000||age(now,sample.at)<-250||age(sample.at,a.sample?.at)<0) {
      this.fault(a,'stalled','Late or out-of-order sample withheld');return;
    }
    const l=this.target(a); if(!l)return;
    const old=a.sample;
    if((old&&age(sample.at,old.at)>5000)||sample.timingReset||sample.viewRestored){
      this.clearTrial(a);
      if(l.checkpoint)this.outage(this.owner(a),'Observation interrupted',old?.at??l.checkpoint.at);
    }
    const window=cleanWindow(sample.window), shifted=key(window)!==key(old?.window??[]);
    if(shifted || (window[0]?.id && old?.window[0]?.id && window[0].id!==old.window[0].id))a.lastChangeAt=sample.at;
    a.tick.push(Date.parse(sample.at));a.tick=a.tick.filter(t=>Date.parse(now)-t<=10000).slice(-250);
    if(sample.proofDeferred)this.timingTrace?.emit(id,'proof_deferred',{phase:sample.phase});
    if(sample.timingReset&&!sample.phaseObserved){a.tracker.reset('navigation');a.signal=null;}
    const priorSignal=a.signal;
    const historyOnly=sample.phase==='unknown' && (!!sample.visual||!!a.tracker.previous);
    if(!historyOnly)a.signal=null;
    // A DOM history read which started before an OCR response must never rewind the tracker.
    // Never consume delayed visual callbacks from under a History dialog.
    if(a.tracker.finish&&(a.tracker.probing||sample.rounds?.length))a.revokedThrough=Date.parse(now);
    let rounds=a.tracker.finish?a.tracker.finish({...sample,window}):(sample.phaseObserved||age(sample.at,priorSignal?.at)<0)?(a.tracker.confirmPast?.({...sample,window})??(sample.rounds??[]).map(r=>({...r,start:null,end:null}))):a.tracker.push({...sample,window,historyOnly});
    a.sample={at:sample.at,window,status:'ready',visual:!!sample.visual};
    if(age(now,a.lastChangeAt)>150000) {
      this.fault(a,'stalled','No history movement. Waiting for change without rotating.');a.sample={...a.sample,at:sample.at,window,status:'stalled'};return;
    }
    const p=this.peer(l), other=this.get(p.account), candidate=l.account!==id;
    if(!candidate&&!l.checkpoint&&!p.covered&&!this.fresh(other)&&['login','paused','standby','blocked','disconnected','stopped','error'].includes(other.status))
      this.nextReference=l.slot;
    // If a previously distinct peer stops replying, keep the known writer
    // running only against its own proven, continuous checkpoint. Do not
    // use an out-of-date peer to approve a new writer or to transfer a lane.
    if(!candidate&&l.covered&&l.checkpoint&&!a.resetRequired&&a.status==='ready'&&
       this.nextReference!==l.slot&&other.sample&&age(sample.at,other.sample.at)>2500&&
       compare(l.checkpoint,a.sample,{continuity:true,now}).verdict==='same')
      this.nextReference=l.slot;
    const ref=this.nextReference===l.slot&&!candidate;
    const left=ref?a:other,right=ref?other:a;
    const pair=this.fresh(other)&&this.fresh(a)?compare(left.sample,right.sample,{now}):blank(now);
    pair.leftAccount=left.account;pair.rightAccount=right.account;
    this.comparison=pair;
    let approval=null, message='', issue='';
    const newWindow=l.checkpoint&&(a.resetRequired||candidate||key(l.checkpoint.window)!==key(window)||
      window.some((v,i)=>v.id && l.checkpoint.window[i]?.id && v.id!==l.checkpoint.window[i].id));
    const peerReady=p.covered&&other.status==='ready'&&other.intent==='run'&&
      this.fresh(other,now)&&!other.halt&&!other.resetRequired;
    const peerConfirmed=peerReady&&hasProof(other,now)&&!other.proofStalled;
    const returning=l.checkpoint&&(candidate||a.requireOfficialOverlap||a.resetRequired);
    if(newWindow)approval=compare(returning?this.checkpointView(l):l.checkpoint,a.sample,{continuity:true,now});
    let split=false,pendingReason='';
    if(l.checkpoint&&(returning||approval&&approval.verdict!=='same')){
      // The returning writer has no authority to displace the healthy lane,
      // even when the returning writer used to be the reference.
      const original=this.checkpointView(l);
      if(!returning)approval=compare(original,a.sample,{continuity:true,now});
      if(peerReady&&confirmed(pair))issue='duplicate';
      else if(confirmed(approval)&&(!candidate||peerReady&&pair.verdict==='different')&&
              !(peerReady&&pair.verdict==='same')){
        if(!peerReady&&!candidate)this.nextReference=l.slot;
      }else{
        issue='unmatched';
        if(!candidate&&!sample.interrupted&&!sample.timingReset){
          const peer=peerConfirmed?{source:p.source,sample:other.sample}:null;
          const result=replacement(a,original,peer,pair,rounds,this.store,l,now);
          pendingReason=result.reason;
          if(result.cards){
            rounds=result.cards;
            this.separate(l,a,now);
            split=true;issue='';approval=null;
          }
        }
      }
    }else if(candidate||!ref){
      if(!peerReady||pair.verdict!=='different'){
        if(peerReady&&confirmed(pair))issue='duplicate';
        else if(peerReady&&pair.verdict==='same')issue='unmatched';
        else if(!candidate&&l.covered&&l.checkpoint&&!peerReady)this.nextReference=l.slot;
        else issue=pair.reason||'Waiting for the reference lane';
      }
    }
    const events=[], observations=[...(a.tracker.drainObservations?.()??[]),...(sample.observations??[])].slice(0,50);
    if(!ref&&this.fresh(other)&&(!this.previousPair||this.previousPair!==pair.verdict||shifted)) {
      events.push({type:'comparison',message:pair.reason,evidence:pair});this.previousPair=pair.verdict;
    }
    if(issue) {
      if(!candidate)this.outage(l,issue==='duplicate'?'Duplicate visible history':'History identity is uncertain',old?.at??sample.at);
      const state=issue==='duplicate'?'duplicate':issue==='unmatched'?'unmatched':'waiting';
      const reason=state==='duplicate'?'Matches the other lane. Duplicate saving suppressed.':
        state==='unmatched'?pendingReason||'Feed confirmation pending. Rechecking ordered official IDs.':issue;
      if(a.status!==state||a.reason!==reason)events.push({type:state,message:reason,evidence:approval??pair});
      const priorStatus=a.status;
      Object.assign(a,{status:state,reason,resetRequired:true});
      if(l.checkpoint){
        a.requireOfficialOverlap=true;
        // Park only untimed proof in RAM while older cards establish the two
        // required anchors. No checkpoint or round write until identity returns.
        if(candidate||state==='duplicate')this.clearTrial(a);
        else a.pending=[...a.pending,...rounds.filter(stableCard).map(r=>{
            const evidence={...r.evidence};delete evidence.timingLink;
            return {...r,evidence,start:null,end:null,context:a.sample};
          })].slice(-25);
        if(priorStatus!==state && ['duplicate','unmatched'].includes(state))this.event(a,state,reason,{},sample.at,l.source);
        if(state==='duplicate'&&a.allowReload)a.checkpointRetryAt??=new Date(Date.parse(now)+15000).toISOString();
        else a.checkpointRetryAt=null;
        return;
      }
      a.checkpointRetryAt=null;
      if(shifted)observations.push({reason,value:window[0].value,id:window[0].id});
      if(rounds.length) a.pending=[...a.pending,...rounds.map(r=>({...r,context:a.sample}))].slice(-25);
      if(rounds.length||events.length||observations.length)this.store.commit({source:'unmatched-'+id,account:id,at:sample.at,window,events,observations,rounds});
      if(state==='duplicate'&&a.allowReload&&a.reloads<2&&!a.halt) {
        a.retryAt??=new Date(Date.parse(now)+15000).toISOString();
        if(age(now,a.retryAt)>=0) {
          a.reloads++;a.retryAt=new Date(Date.parse(now)+30000).toISOString();
          a.sample=null;a.pending=[];a.tracker.reset();a.status='waiting';a.reason='Checking duplicate history again';
          this.event(a,'reload','Duplicate-only reload '+a.reloads+' of 2',pair);this.queue(a,'reload');
        }
      }
      return;
    }
    a.feedTrial=null;
    if(split){
      message='New feed confirmed. The previous log and its open gap are preserved.';
      events.push({type:'new_log',message,evidence:{confirmedIds:rounds.length,reference:p.source}});
    }
    if(candidate) {
      const displaced=this.get(l.account);
      if(!displaced.released||!['disconnected','paused','stopped'].includes(displaced.status))return;
      l.account=id; a.target=null;
      if(displaced.intent!=='pause'){displaced.intent='standby';displaced.status='standby';displaced.reason='Replaced after disconnection';}
      message='Account '+id+' took over from '+displaced.account+' after verified overlap';
      events.push({type:'handoff',message,evidence:{...approval,from:displaced.account,to:id,reference:pair}});
    } else if(a.resetRequired) {
      if(!split)message=l.checkpoint?'Continuity confirmed after interruption':'History assigned to account '+id;
      events.push({type:l.checkpoint?'recovery':'assigned',message,evidence:approval??pair});
      // An owner may recover before its candidate has established a lease.
      for(const alt of this.accounts.filter(x=>x.target===l.slot)){
        alt.target=null;this.requestRelease(alt,'standby','Original owner re-established coverage');
      }
    }
    const recovered=a.pending.filter(r=>window.some(item=>item.id===r.id&&item.value===r.value)&&
      (sameCardPosition(r,window)||compare(r.context,a.sample,{continuity:true,now}).verdict==='same')).map(({context,...r})=>({...r,backfill:true,start:null,end:null,
        evidence:{...r.evidence,historyRecovery:HISTORY_RECOVERY.held}}));
    a.pending=[];
    // Follow only positions that were ahead of an approved checkpoint
    // during interruption or a multi-result jump. Ordinary History-only
    // reads (including initial catch-up) are not recovery evidence.
    const shift=approval?.verdict==='same'&&approval.offset>0?approval.offset:0;
    // The strip is newest-first. Extend its ordinal only by the already
    // approved forward shift, never by arrival time or a multiplier alone.
    const priorHead=l.checkpoint?.headSequence;
    const headSequence=(Number.isSafeInteger(priorHead)&&priorHead>=25?priorHead:25)+shift;
    const previousSlots=l.checkpoint?.unverifiedSlots??[];
    const carried=previousSlots.map(i=>i+shift);
    const unresolved=!!l.checkpoint?.unresolvedHistory||carried.some(i=>i>=window.length);
    const slots=new Set(carried.filter(i=>i<window.length));
    if(shift===1&&a.tracker.finish&&!sample.proofDeferred&&!window[0]?.id&&sample.observations?.length)slots.add(0);
    if(shift&&(a.resetRequired||candidate||shift>1))
      for(let i=0;i<Math.min(shift,window.length);i++)slots.add(i);
    // Retain exact skipped positions until the corresponding ID has been
    // durably proved. Do not close a gap merely because the newest card saved.
    const proved=[...rounds,...recovered];
    const outstanding=[...slots].filter(i=>{
      const item=window[i];
      if(!item?.id)return true;
      const old=this.store.getRound(l.source,item.id);
      return old?old.value!==item.value:!proved.some(r=>r.id===item.id&&r.value===item.value&&
        r.proof==='visible-card'&&r.evidence?.cardId===item.id&&r.evidence.cardValue===item.value);
    });
    a.historyRecoverySlots=outstanding;
    if(approval?.offset>1) {
      this.store.gapOpen(l.source,l.checkpoint.at,'History advanced by multiple results between observations',id);
      events.push({type:'jump',message:'Visible history advanced. Missing count unverified.',evidence:approval});
    }
    if((outstanding.length||unresolved)&&l.checkpoint)
      this.store.gapOpen(l.source,l.checkpoint.at,'Waiting for skipped History cards',id);
    // A deliberately deferred head has not had a single proof attempt.
    // Keep the last approved strip so another insertion becomes a jump.
    const hold=shift===1&&a.tracker.finish&&sample.proofDeferred&&!window[0]?.id;
    const checkpoint=hold?l.checkpoint:{at:sample.at,account:id,window,headSequence,...(outstanding.length?{unverifiedSlots:outstanding}:{}),
      ...(unresolved?{unresolvedHistory:true}:{})};
    if(!this.captureSessions.has(l.source)&&this.mode==='live')
      this.captureSessions.set(l.source,{firstSeq:this.store.receiptCursor(),
        startedAt:[...rounds,...recovered].reduce((start,r)=>r.at&&r.at<start?r.at:start,sample.at)});
    const shouldSave=events.length||rounds.length||recovered.length||observations.length||!l.checkpoint||
      JSON.stringify(l.checkpoint.window)!==JSON.stringify(window)||age(sample.at,l.checkpoint.at)>10000;
    if(shouldSave) {
      const heldIds=new Set(recovered.map(r=>r.id));
      const incoming=[...rounds.map(r=>{
        const index=window.findIndex(item=>item.id===r.id&&item.value===r.value);
        const historyRecovery=slots.has(index)?HISTORY_RECOVERY.checkpoint:
          heldIds.has(r.id)&&r.backfill?HISTORY_RECOVERY.held:null;
        if(!historyRecovery)return r;
        const evidence={...r.evidence,historyRecovery};delete evidence.timingLink;
        return {...r,backfill:true,start:null,end:null,evidence};
      }),...recovered];
      const newProof=incoming.filter(r=>r.id&&r.proof==='visible-card'&&r.evidence?.cardId===r.id&&
        r.evidence?.cardValue===r.value&&!this.store.getRound(l.source,r.id));
      const stats=this.store.commit({source:l.source,account:id,at:sample.at,window,events,rounds:incoming,observations,checkpoint,headSequence,captureSession:this.captureSessions.get(l.source),state:this.config()});
      l.checkpoint=checkpoint;
      if(a.tracker.committed&&incoming.length){
        const continuous=shift===1&&!candidate&&!returning&&!a.resetRequired&&!unresolved&&
          !previousSlots.length&&!outstanding.length&&!stats.conflicts&&stats.inserted===1&&
          incoming.length===1&&newProof.length===1&&newProof[0].id===window[0]?.id;
        a.tracker.committed(continuous?this.store.getRound(l.source,newProof[0].id):null);
      }
      if(stats.inserted&&newProof.some(r=>this.store.getRound(l.source,r.id)?.value===r.value)) {
        a.lastVerifiedAt=now;a.verifiedInSession=true;
      }
      if(stats.conflicts)this.lastError='Conflicting official result retained for review';
      if((hasProof(a,now)||returning&&confirmed(approval))&&!outstanding.length&&!unresolved&&(a.resetRequired||approval?.offset>1||stats.inserted||previousSlots.length))this.store.gapClose(l.source,sample.at,'History continuity restored. Unseen times and unrecovered rounds remain unknown.');
    }
    if(hasProof(a,now)) {
      if(a.proofStalled)this.event(a,'verification_recovered','Fresh completed-card verification resumed',{},now);
      a.proofSince=null;a.proofStalled=false;
    } else a.proofSince??=(a.verifiedInSession?a.lastVerifiedAt:null)??now;
    this.publishEstimates(a,l,sample.at);
    l.covered=true;
    Object.assign(a,{status:'ready',reason:message||sample.reason||'Observing visible history',resetRequired:false,failedAt:null,attempts:0,retryAt:null,returnAttempts:0,returnAt:null,checkpointAttempts:0,checkpointRetryAt:null,requireOfficialOverlap:false});
  }
  checkpointReloadEligible(a){
    const l=this.target(a);
    if(a.status!=='duplicate'||!a.allowReload||a.intent!=='run'||a.released||a.halt||!l?.checkpoint||!this.fresh(a))return false;
    const peer=this.peer(l), other=this.get(peer.account);
    const now=this.clock();
    return peer.covered&&other.account!==a.account&&other.intent==='run'&&this.fresh(other,now)&&
      confirmed(compare(other.sample,a.sample,{now}));
  }
  tick() {
    const now=this.clock();
    if(this.lowDisk||!this.session.ok)return;
    for(const a of this.accounts) {
      if(a.status==='ready'&&!this.fresh(a,now))this.fault(a,'stalled','No fresh samples. Checking the same window.');
      if(a.status==='ready'&&this.fresh(a,now)&&!hasProof(a,now)&&!a.proofStalled&&a.proofSince&&age(now,a.proofSince)>=proofAgeMs) {
        a.proofStalled=true;
        this.event(a,'verification_stalled','Window responding but no fresh verified round');
      }
      if(this.checkpointReloadEligible(a) && a.checkpointRetryAt && age(now,a.checkpointRetryAt)>=0){
        a.checkpointAttempts++;
        a.checkpointRetryAt=new Date(Date.parse(now)+pacedDelay([30000,60000,120000,300000],a.checkpointAttempts)).toISOString();
        this.queue(a,'reloadCheckpoint');
      }
      if(a.status==='away' && a.intent==='run' && !a.released && !a.halt && age(now,a.returnAt)>=0 && a.returnAt){
        a.returnAttempts++;
        a.returnAt=new Date(Date.parse(now)+pacedDelay([12000,30000,60000,120000,300000],a.returnAttempts)).toISOString();
        this.queue(a,'returnToGame');
        this.event(a,'reconnect','Returning the dedicated tab to Aviator');
      }
      if(a.status==='disconnected'&&a.released&&a.intent==='run'&&a.attempts>0&&!a.halt&&
         !this.accounts.some(s=>s.target===this.owner(a)?.slot&&s.target&&s.intent==='run')&&
         age(now,a.failedAt)>=pacedDelay([15000,45000,120000,300000],a.attempts)) {
        this.start(a);this.event(a,'reconnect','Reopening after a lost dedicated window');
      }
      if(this.owner(a)&&a.released&&['paused','disconnected'].includes(a.status))this.rotate(this.owner(a));
    }
  }
  view({localNames=false}={}) {
    const now=this.clock(), ready=l=>{
      const a=this.get(l.account);
      return l.covered&&hasProof(a,now)&&this.fresh(a,now)&&this.session.ok&&!this.lowDisk;
    };
    let comparison=this.comparison;
    if(age(now,comparison.at)>5000||this.accounts.filter(a=>this.fresh(a,now)).length<2)comparison=blank(now);
    const lanes=this.lanes.map(l=>({source:l.source,account:l.account,checkpointAt:l.checkpoint?.at??null,
      covered:ready(l)&&(this.nextReference===l.slot||comparison.verdict==='different'),
      unresolvedHistory:!!(l.checkpoint?.unresolvedHistory||l.checkpoint?.unverifiedSlots?.length),
      lastObservedClose:l.covered&&this.fresh(this.get(l.account),now)&&this.session.ok&&!this.lowDisk?this.get(l.account).tracker.lastObservedClose??null:null,window:l.checkpoint?.window??[]}));
    const accounts=this.accounts.map(a=>{
      const automaticRecheck=this.session.ok&&!this.lowDisk&&!a.halt&&a.intent==='run'&&(
        (a.status==='away'&&!!a.returnAt&&!a.released)||
        (a.status==='disconnected'&&a.attempts>0&&(!a.released||
          !this.accounts.some(s=>s.target===this.owner(a)?.slot&&s.target&&s.intent==='run')))||
        (a.status==='waiting'&&a.reason==='Checking visible page'));
      const ticks=a.tick.filter(t=>Date.parse(now)-t<=10000);
      return {account:a.account,source:this.owner(a)?.source??null,status:a.status,reason:a.reason,enabled:a.enabled,
        released:a.released,allowReload:a.allowReload,window:a.sample?.window??[],automaticRecheck,lastSampleAt:a.sample?.at??null,
        lastVerifiedAt:a.lastVerifiedAt,lastFreshFrameAt:a.lastFreshFrameAt,proofFresh:hasProof(a,now)&&this.fresh(a,now),proofStalled:a.proofStalled,
        ...(localNames?{displayName:nameAt(a)}:{}),rate:ticks.length>1?Math.round((ticks.length-1)*10000/Math.max(1000,Date.parse(now)-ticks[0]))/10:0,
        visual:a.visual,liveTiming:liveTimingState(a,now),reloads:a.reloads,candidateFor:a.target,preparing:a.intent==='prepare',unknownRelease:a.unknownRelease,reviewRequired:!!a.halt};
    });
    const evidence=this.store.recent(48);
    const laneRecents=Object.fromEntries(lanes.map(l=>[l.source,
      orderVisibleRounds(this.store.recentForLane(l.source),{newest:true}).slice(0,6)]));
    if(localNames)for(const record of [...Object.values(laneRecents).flat(),
      ...['rounds','events','gaps','observations','conflicts'].flatMap(key=>evidence[key]??[])]) {
      const observer=this.accounts.find(a=>a.account===record.account);
      const displayName=nameAt(observer,record.at);
      if(displayName)record.displayName=displayName;
    }
    return {now,mode:this.mode,coverage:lanes.filter(l=>l.covered).length,comparison,lanes,accounts,
      transitions:this.mode==='live'?this.lanes.map(l=>this.runFor(l).view()):[],
      timingPilot:this.timingPilotView(), sessionReceipts:this.store.sessionReceipts(),
      health:{lastError:this.lastError||(!this.session.ok?this.session.reason:''),uptimeSec:Math.max(0,Math.floor(age(now,this.since)/1000)),
        sessionAvailable:this.session.ok,monitorReason:this.session.reason,memoryMB:Math.round(process.memoryUsage.rss()/1048576),freeGB:Math.round(this.store.freeBytes()/107374182.4)/10,queue:this.due.length,capacity:this.accounts.length},
      ...evidence, laneRecents, roundOrder:orderVisibleRounds(evidence.rounds,{newest:true}).map(r=>r.source+':'+r.id),
      roundTimelineOrder:orderVisibleRounds(evidence.rounds,{newest:true,preferClock:true}).map(r=>r.source+':'+r.id),
      roundClock:Object.fromEntries(evidence.rounds.map(r=>{
        const {sortTime,orderedBy}=roundTimes(r);
        return [r.source+':'+r.id,{sortTime,orderedBy}];
      })), hours:this.store.hours(720), ...this.store.archiveOverview()};
  }
}
