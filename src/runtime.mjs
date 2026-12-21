import {serialInspection} from './capture-inspection.mjs';
import {join} from 'node:path';
import {appendFileSync,statSync,renameSync,existsSync,unlinkSync} from 'node:fs';
import {BrowserLane} from './browser.mjs';
import {monitorSession} from './win-session.mjs';
import {OfficialTiming} from './official-timing.mjs';
import {Engine} from './engine.mjs';

const NO_PROOF_REASON=new Map([
  ['History moved or a chip is covered','moved_or_covered'],
  ['No completed card responded','no_card'],
  ['The latest history result is covered','covered_head']
]);

const MANUAL_VISUAL_REVIEW=new Set(['picker_cancelled','capture_access','ocr_unavailable','invalid_target']);
const VISUAL_INTERRUPTION=new Set(['window_recheck','window_changed','capture_geometry_changed',
  'shape_layout_standard','shape_layout_wide','frame_stale','cue_rejected','canvas_overlay','canvas_overlap','canvas_hidden',
  'canvas_blank','canvas_geometry','canvas_rejected','picker_cancelled','capture_access','frame_size_changed','permit_expired','no_reply','worker_closed','invalid_target','target_missing','target_check_failed']);

// Each lane has one browser, one in-flight sample and at most one pending control.
// Lease generation changes invalidate a sample before a close can wait on browser I/O.
export class Runtime {
  constructor(store,{mode='live',laneFactory=opts=>new BrowserLane(opts),monitor=monitorSession,
    startVisual=null, timingTrace=null, startupSlot=null, intervalMs=180, visualTargetTimeoutMs=1800, logFiles=3, logBytes=524288}={}) {
    this.store=store;this.timingTrace=timingTrace;this.engine=new Engine(store,{mode,timingTrace,observer:mode==='live'?OfficialTiming:undefined});
    this.intervalMs=Math.max(80,intervalMs);
    this.visualTargetTimeoutMs=Math.max(40,Math.min(1800,visualTargetTimeoutMs));this.factory=laneFactory;this.monitor=monitor;
    this.startVisual=startVisual;this.startupSlot=startupSlot;this.logFiles=logFiles;this.logBytes=logBytes;
    this.workers=new Map(this.engine.accounts.map(a=>[a.account,{id:a.account,serial:0,next:0,inspect:serialInspection()}]));
    this.exiting=false;this.startup=true;this.controlling=false;this.sessionTick=0;
  }
  log(category,account=null) {
    // Fixed categories only. Never log exceptions, page content, paths, URLs, or credentials.
    try {
      const file=join(this.store.dir,'recorder.log');
      if(!this.logFiles)return;
      if(existsSync(file)&&statSync(file).size>this.logBytes) {
        const part=i=>i===0?file:file+'.'+i;
        if(existsSync(part(this.logFiles-1)))unlinkSync(part(this.logFiles-1));
        for(let n=this.logFiles-2;n>=0;n--)if(existsSync(part(n)))renameSync(part(n),part(n+1));
      }
      appendFileSync(file,JSON.stringify({at:new Date().toISOString(),category,account})+'\n',{mode:0o600});
    }catch{}
  }
  guard(fn) {
    try {return fn();}catch(err){
      this.log(err.code==='LOW_DISK'?'disk_reserve':'write_or_validation_fault');
      this.engine.diskFault();
      return undefined;
    }
  }
  begin() {
    this.engine.sessionChange({ok:false,reason:'Verifying the Windows desktop'});
    this.stopMonitor=this.monitor(status=>this.guard(()=>{
      if(this.exiting)return;
      this.engine.sessionChange(status);this.log(status.ok?'desktop_active':'desktop_unavailable');
      if(!status.ok)for(const w of this.workers.values()){w.serial++;this.stopVisual(w);}
      if(status.ok&&this.startup){this.startup=false;this.engine.startAll(this.startupSlot);this.engine.save();}
      this.pump();
    }));
    this.timer=setInterval(()=>this.guard(()=>this.pump()),90);
    this.archive=setInterval(()=>this.flush(),30000);
    this.flush();this.log('started');
  }
  flush(){
    try{this.store.flush(2);}
    catch(err){
      if(err.code==='LOW_DISK'||err.code==='ENOSPC')this.guard(()=>this.engine.diskFault());
      else {this.engine.lastError='Archive could not publish. Close open export files and check storage. Retrying.';this.log('archive_pending');}
    }
  }
  stopVisual(w) {
    w.visualEpoch=(w.visualEpoch??0)+1;
    if(w.visual){
      this.engine.visualInterrupted(w.id);
      const vision=w.visual;w.visual=null;
      let closed;
      try{closed=Promise.resolve(vision()).then(()=>true,()=>false);}catch{closed=Promise.resolve(false);}
      w.visionClosed=w.visionClosed?Promise.all([w.visionClosed,closed]).then(results=>results.every(Boolean)):closed;
    }
    this.engine.get(w.id).visual=null;
  }
  visualTarget(w,lane,live) {
    return w.inspect(async()=>{
      if(!live()||!this.engine.session.ok||this.engine.lowDisk)return null;
      let timer;
      const timeout=Symbol('visual target timeout');
      try{
        const target=await Promise.race([lane.visualTarget({nativeGeometry:true}),new Promise(resolve=>{
          timer=setTimeout(()=>resolve(timeout),this.visualTargetTimeoutMs);
        })]);
        if(target===timeout){
          // Invalidate the window lease before resolving the inspection queue.
          // Only a verified release can create another browser and new queue.
          const account=this.engine.get(w.id);
          if(!this.exiting&&w.lane===lane&&!w.closing&&!account.released&&account.intent==='run'){
            this.guard(()=>this.engine.fault(account,'disconnected',
              'Game window check timed out. Releasing this lane before reconnecting.'));
            this.dispatch();
          }
          return null;
        }
        return live()&&this.engine.session.ok&&!this.engine.lowDisk?target:null;
      }finally{clearTimeout(timer);}
    });
  }
  visual(w,sample) {
    if(!this.startVisual){
      this.timingTrace?.emit(w.id,'visual_state',{reason:'unavailable'});return;
    }
    if(sample.status!=='ready'||!sample.visual||this.engine.get(w.id).status!=='ready'){
      this.timingTrace?.emit(w.id,'visual_state',{reason:sample.status!=='ready'?'unready':!sample.visual?'unavailable':'lease'});
      this.stopVisual(w);
      return;
    }
    try{
      if(w.visual&&w.visualSource!==this.engine.owner(this.engine.get(w.id))?.source)this.stopVisual(w);
      if(w.visual){w.visual.update(sample.visual);return;}
      if(w.visualManualHold||w.visualRetryAt>Date.now())return;
      const current=w.serial, lane=w.lane, epoch=w.visualEpoch=(w.visualEpoch??0)+1;
      const source=this.engine.owner(this.engine.get(w.id))?.source;
      w.visualSource=source;
      const live=()=>current===w.serial&&epoch===w.visualEpoch&&!this.exiting&&w.lane===lane&&
        source===this.engine.owner(this.engine.get(w.id))?.source;
      const reader=this.startVisual({...sample.visual,official:true,profile:lane.profile,visualTarget:()=>this.visualTarget(w,lane,live),
        onShape:packet=>{if(live())this.engine.visualShape(w.id,packet);},
        onDiagnosticEvent:reason=>{
          if(!live())return;
          if(VISUAL_INTERRUPTION.has(reason))this.engine.visualInterrupted(w.id);
          if(MANUAL_VISUAL_REVIEW.has(reason))w.visualManualHold=true;
        },
        onFreshFrame:info=>{if(live()){
          this.engine.visualFrame(w.id,info.at);w.visualFailures=0;w.visualRetryAt=0;
        }},
        onDiagnostic:info=>{if(live()){
          this.timingTrace?.emit(w.id,'visual_path',info);
        }},
        onCue:cue=>{if(live())this.engine.cue(w.id,cue);},
        onStatus:info=>{if(live()){
          this.timingTrace?.emit(w.id,'visual_state',{reason:info.ok?'visible':'unavailable'});
          this.engine.get(w.id).visual={ok:!!info.ok,reason:String(info.reason).slice(0,180)};
        }}
      });
      w.visual=reader;
      if(reader?.closed?.then)Promise.resolve(reader.closed).then(
        ()=>this.visualReaderClosed(w,reader,live),()=>this.visualReaderClosed(w,reader,live));
    }catch{this.stopVisual(w);this.engine.get(w.id).visual={ok:false,reason:'Visual timing unavailable. Unseen boundaries stay blank.'};}
  }
  visualReaderClosed(w,reader,live){
    if(!live()||w.visual!==reader)return;
    this.stopVisual(w);
    w.visualFailures=(w.visualFailures??0)+1;
    w.visualRetryAt=Date.now()+Math.min(15000,500*2**Math.min(5,w.visualFailures-1));
    this.engine.get(w.id).visual={ok:false,reason:w.visualManualHold?
      'Visual timing unavailable. Review locally and reopen the lane to try again.':
      'Visual reader closed. Rechecking the game window.'};
  }
  pump() {
    if(this.exiting)return;
    const now=Date.now();
    if(now-this.sessionTick>1000||now<this.sessionTick) {
      if(this.sessionTick&&(now-this.sessionTick>5000||now<this.sessionTick))this.engine.suspend('System clock or scheduler gap');
      this.sessionTick=now;
      if(!this.engine.lowDisk&&this.store.freeBytes()<this.store.minFreeBytes)this.engine.diskFault();
      this.engine.tick();
    }
    this.dispatch();
    if(!this.engine.session.ok||this.engine.lowDisk)return;
    for(const w of this.workers.values()) {
      if(w.task||w.next>now)continue;
      const a=this.engine.get(w.id);
      if(w.command) {
        const command=w.command;w.command=null;this.launch(w,command);continue;
      }
      if(w.lane&&['run','prepare'].includes(a.intent)&&!a.released&&!a.halt&&!['releasing','error','blocked'].includes(a.status))this.launch(w,'sample');
    }
  }
  dispatch(){
    const pending=[];
    for(const {account,action} of this.engine.take()){
      const w=this.workers.get(account);
      if(action==='close') {
        w.command=null; w.serial++; this.stopVisual(w);
        if(!w.closing) w.closing=this.closeLane(w).finally(()=>{w.closing=null;});
        pending.push(w.closing);
      } else if(!w.closing){w.command=action;w.next=0;}
    }
    return pending;
  }
  async closeLane(w) {
    let ok=true;
    try{if(w.lane)await w.lane.close();}catch{ok=false;}
    if(ok)w.lane=null;
    if(w.visionClosed) {
      let timer;
      try {
        const stopped=await Promise.race([w.visionClosed,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),20000);})]);
        if(!stopped)ok=false;
        else w.visionClosed=null;
      } finally {clearTimeout(timer);}
    }
    if(!this.exiting) {
      this.guard(()=>this.engine.released(w.id,ok));
      this.log(ok?'release_confirmed':'release_unknown',w.id);
    }
    return ok;
  }
  launch(w,action) {
    if(w.closing||w.task||this.exiting)return;
    const stamp=w.serial;
    const valid=()=>!this.exiting&&w.serial===stamp&&this.engine.session.ok;
    const run=async()=>{
      if(action==='open'){
        this.log('opening',w.id);
        w.inspect=serialInspection();w.visualFailures=0;w.visualRetryAt=0;
        w.lane=this.factory({account:w.id,profile:join(this.store.dir,'profiles',w.id)});
        await w.lane.open();return;
      }
      if(action==='retry'){await w.lane.retry();return;}
      if(action==='returnToGame'){
        const a=this.engine.get(w.id);
        if(!valid()||a.intent!=='run'||a.released||a.halt||a.status!=='away')return;
        this.stopVisual(w);
        await w.lane.returnToGame();
        return;
      }
      if(action==='reloadCheckpoint'){
        const a=this.engine.get(w.id);
        if(!valid()||!this.engine.checkpointReloadEligible(a))return;
        this.stopVisual(w);
        await w.lane.reload({skipIfNotReady:true});
        return;
      }
      if(action==='reload'){
        const a=this.engine.get(w.id);
        // Never reload the reference, even if its role changed during a pending operation.
        if(!a.allowReload||a.halt||!valid()||this.engine.owner(a)?.slot===this.engine.nextReference)return;
        this.stopVisual(w);
        await w.lane.reload();return;
      }
      const writer=this.engine.get(w.id), previous=writer.sample;
      const sample=await w.inspect(()=>valid()?w.lane.sample({checkOnly:writer.intent==='prepare',
        refreshCards:!this.engine.fresh(writer),
        onFrame:frame=>{
          if(!valid())return null;
          const account=this.engine.get(w.id),lane=this.engine.target(account);
          const approval=this.engine.phaseFrame(w.id,frame);
          // Only queue card reads. An old checkpoint never supplies the ID
          // for a new sample, even when the displayed numbers align.
          if(lane?.checkpoint&&(!approval||frame.timingReset||frame.interrupted))
            return {recovering:true,seek:this.engine.checkpointView(lane).window};
          return approval;
        }}):null);
      // A desktop or stall watchdog may have revoked the last view while
      // the browser was reading a card. The following pass reopens the cards.
      if(!sample||!valid()||writer.sample!==previous)return;
      this.timingTrace?.emit(w.id,'read_state',{status:sample.status,phase:sample.phase,
        cards:sample.rounds?.length,hasWindow:!!sample.window?.length,visual:!!sample.visual,
        reason:NO_PROOF_REASON.get(sample.reason)});
      const layout=sample.visual?JSON.stringify(sample.visual):null;
      if(w.visual&&(sample.status!=='ready'||!sample.visual||sample.timingReset||sample.interrupted||
          w.layout&&w.layout!==layout))this.stopVisual(w);
      w.layout=layout;
      const before=this.engine.get(w.id).status;
      this.guard(()=>this.engine.receive(w.id,sample));
      const after=this.engine.get(w.id).status;
      if(before!==after)this.log(after,w.id);
      this.visual(w,sample);
    };
    w.task=run().catch(()=>{
      if(valid())this.guard(()=>this.engine.fault(this.engine.get(w.id),'blocked',
        action==='open'?'Dedicated browser unavailable. Check Chrome, the session and the profile on this PC.':
        'Browser action stopped. Check the dedicated window locally.'));
    }).finally(()=>{
      w.task=null;
      const a=this.engine.get(w.id);
      w.next=Date.now()+(w.command?0:a.status==='login'?1000:action==='sample'?this.intervalMs:0);
    });
  }
  async control(action,account,value) {
    if(this.controlling||this.exiting)throw Error('A release is already in progress. Wait for confirmation.');
    this.controlling=true;
    try{
      const message=this.engine.control(action,account,value);
      if(['start','retry','resume'].includes(action)&&this.workers.has(String(account)))
        this.workers.get(String(account)).visualManualHold=false;
      const results=await Promise.all(this.dispatch());
      if(results.some(x=>!x)||action==='stopAll'&&this.engine.accounts.some(a=>!a.released))
        throw Error('Release is unconfirmed. Review the account on the Windows PC.');
      this.pump();
      return action==='pause'?'Recorder released this account. You can now use it manually.':action==='stopAll'?'All account windows released.':message;
    } catch(e) {
      if(e.code){this.guard(()=>this.engine.diskFault());throw Error('Storage unavailable. Check the recorder drive.');}
      throw e;
    } finally {this.controlling=false;}
  }
  view(options) {
    const result=this.engine.view(options);
    result.health.queue=[...this.workers.values()].filter(w=>w.task||w.closing||w.command).length;
    return result;
  }
  async shutdown() {
    if(this.exiting)return;
    this.exiting=true;clearInterval(this.timer);clearInterval(this.archive);this.stopMonitor?.();
    if(!this.engine.lowDisk)this.guard(()=>{this.engine.endCaptureSessions('shutdown');this.engine.suspend('Recorder session ended');this.engine.save();});
    const closed=await Promise.all([...this.workers.values()].map(w=>{
      w.serial++;this.stopVisual(w);return w.closing||this.closeLane(w);
    }));
    this.log(closed.every(Boolean)?'shutdown':'shutdown_release_unknown');
    this.flush();
    return closed.every(Boolean);
  }
}
