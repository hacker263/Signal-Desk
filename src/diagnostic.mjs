import {serialInspection} from './capture-inspection.mjs';
import {DiagnosticFlight} from './diagnostic-flight.mjs';
import {ShapeStart} from './shape-start.mjs';
// This module intentionally has no dependency on Runtime, Store or DeckServer.
// Diagnostic reads stop before the browser's proof queue, even on a matched lane.
import {mkdtempSync,mkdirSync,lstatSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as pause} from 'node:timers/promises';
import {BrowserLane} from './browser.mjs';
import {GapRun} from './gaps.mjs';
import {Timing} from './match.mjs';
import {monitorSession} from './win-session.mjs';
import {startVisual} from './visual.mjs';
import {openTimingTrace} from './timing-trace.mjs';

const elapsed=()=>performance.now();
const signedPhases=new Set(['waiting','flying','ended']);
const continuityBreaks=new Set(['window_recheck','window_changed','permit_expired','frame_size_changed',
  'capture_geometry_changed','shape_layout_wide','shape_layout_standard','worker_closed','no_reply',
  'invalid_target','target_missing','target_check_failed']);
async function bounded(op,ms){
  let timer;
  try{return await Promise.race([op,new Promise(resolve=>{timer=setTimeout(resolve,Math.max(0,ms));})]);}
  finally{clearTimeout(timer);}
}

export function verificationResult({ok,shapeFrames,shapeStarts,closeCueFrames,shapePairs}){
  if(!ok)return ['incomplete','INCOMPLETE: The Windows check did not finish.'];
  if(shapePairs)return ['visual_pair_seen','PASS: At least one continuous visual start and close. No official round timestamps saved.'];
  if(!shapeFrames)return ['no_shape_frames','FAIL: No usable Windows game frames.'];
  if(!shapeStarts&&!closeCueFrames)return ['no_boundary_cues','FAIL: Frames arrived, but no start or close was detected.'];
  if(!shapeStarts)return ['no_start_cue','FAIL: Close cue seen, but no start was detected.'];
  if(!closeCueFrames)return ['no_close_cue','FAIL: Possible start seen, but no close was detected.'];
  return ['cues_unpaired','FAIL: Start and close cues were seen, but not in one continuous flight.'];
}
export async function checkTiming({root,slot='A',observe=false,shapeCheck=false,confirmVisible,frameWaitMs=45000,waitMs=120000,durationMs=60000,
  factory=options=>new BrowserLane(options),monitor=monitorSession,visual=startVisual,
  say=console.log,signal,interval=165}){
  if(!['A','B'].includes(slot))throw Error('Unknown lane');
  const id=slot==='A'?'1':'2',begin=elapsed(),temp=mkdtempSync(join(tmpdir(),'Flight-Check-'+slot+'-'));
  const profile=join(temp,'browser'), output=join(root,'diagnostics');
  const gaps=new GapRun(slot),shapes=new ShapeStart(),flight=new DiagnosticFlight();
  let shapeStarts=0,shapePairs=0,shapeFrames=0,closeCueFrames=0;
  const inspect=shapeCheck?serialInspection():work=>work();
  const clearShapes=()=>{shapes.reset();flight.reset();};
  const manual=shapeCheck&&typeof confirmVisible==='function';
  let cleared=!manual,sampling=!manual,frameDeadline;
  const deadline=()=>until??frameDeadline??begin+waitMs;
  const tracker=new Timing(),counts={frames:0,starts:0,closes:0};
  let lane,trace,reader,stopMonitor,last,until,closingReader,ending=false,session={ok:false,reason:'Checking the Windows desktop'};
  let hint='Waiting for the approved game frame',stage='',epoch=0,problem='',priorHint='';
  const emit=(event,data)=>trace?.emit(id,event,data);
  const notify=s=>{if(priorHint!==s){say(s);priorHint=s;}};
  if(observe)tracker.setGapObserver(event=>{
    if(!event||event.gapMs===null){
      if(gaps.samples.length)emit('interruption',{reason:'timing_reset'});
      gaps.interrupt();return;
    }
    if(gaps.accept(event)){
      emit('transition',{source:event.source,gapMs:event.gapMs,index:gaps.samples.length});
      say('Lane '+slot+'  '+gaps.samples.length+'/10   '+event.gapMs+' ms');
    }
  });
  tracker.setTrace((event,data)=>{
    if(event==='observed_start')counts.starts++;
    if(event==='observed_end')counts.closes++;
    emit(event,data);
  });
  function revoke(){
    epoch++;last=null;tracker.reset('unready');clearShapes();
    const stop=reader;reader=null;
    if(stop)closingReader=Promise.resolve(stop()).catch(()=>{});
  }
  function authorize(sample){
    if(sample.timingReset)revoke();
    last=sample;
    emit('frame',{source:'dom',status:'ready',hasWindow:true,phase:sample.phase,
      signals:sample.signals,visual:!!sample.visual,finalRead:sample.liveFinal!=null});
    if(sampling&&signedPhases.has(sample.phase))tracker.push({...sample,rounds:[]});
    if(!sample.visual){
      if(reader)revoke();
      emit('visual_state',{reason:'unavailable'});return;
    }
    if(reader){reader.update(sample.visual);return;}
    const stamp=++epoch;
    const valid=()=>stamp===epoch&&!ending&&session.ok&&last&&elapsed()<deadline()&&
      Date.now()-Date.parse(last.at)>=0&&Date.now()-Date.parse(last.at)<=2000;
    reader=visual({...sample.visual,profile,preview:observe,visualTarget:()=>inspect(()=>valid()?lane.visualTarget({nativeGeometry:true}):null),
      onShape:shapeCheck?packet=>{
        if(!valid())return;
        if(!sampling){
          // Windows has supplied a fresh frame and the approved crop was read.
          // A dark frame alone is not evidence that the game is visible.
          if(packet.shape==='dark')return;
          sampling=true;until=elapsed()+durationMs;
          tracker.reset('timing_reset');clearShapes();
          emit('sample_window_begin',{source:'window'});
          say('Fresh game-area frame received. Checking Lane '+slot+' for '+Math.round(durationMs/1000)+' seconds.');
        }
        shapeFrames++;
        emit('shape_frame',{source:'window',reason:'shape_'+packet.shape});
        const candidate=shapes.push(packet.at,packet.shape);
        flight.frame(packet.at,packet.shape,!!candidate);
        if(candidate){shapeStarts++;emit('shape_start_candidate',{source:'window',...candidate});}
      }:undefined,
      onFreshFrame:()=>{if(valid()&&sampling)counts.frames++;},
      onStatus:s=>{if(valid()){emit('visual_state',{reason:s.ok?'visible':'unavailable'});if(!s.ok)problem=s.reason;}},
      onDiagnosticEvent:reason=>{if(stamp===epoch&&!ending&&continuityBreaks.has(reason))clearShapes();},
      onDiagnostic:d=>{
        if(stamp!==epoch||ending)return;
        emit('visual_path',d);
        if(d.reason==='window_recheck')tracker.reset('timing_reset');
        if(d.reason==='picker_open')say('Confirm this lane in the window picker. Only the dedicated browser can be selected.');
        if(d.reason==='canvas_overlap')problem='Canvas overlap guard blocked the read. Leave the game unobstructed.';
        if(d.reason==='picker_cancelled')problem='No dedicated window was confirmed.';
      },
      onCue:cue=>{
        if(!valid())return;
        emit('cue',{phase:cue.phase,source:cue.method});
        if(shapeCheck&&sampling&&cue.method==='window'&&cue.phase==='ended')closeCueFrames++;
        if(shapeCheck&&sampling&&flight.cue(Date.parse(cue.at),cue.phase,cue.method)){
          shapePairs++;emit('shape_flight_pair',{source:'window',hasStart:true,hasEnd:true});
        }
        if(!sampling||signedPhases.has(last.phase)||Date.parse(cue.at)<Date.parse(last.at)||
            Date.parse(cue.at)<=Date.parse(tracker.previous?.at))return;
        tracker.push({...last,at:cue.at,method:cue.method,phase:cue.phase,historyOnly:cue.phase==='unknown',
          liveFinal:cue.liveFinal??null,rounds:[]});
      }});
  }
  const result=(ok,reason)=>{
    const [outcome,verdict]=shapeCheck?verificationResult({ok,shapeFrames,shapeStarts,closeCueFrames,shapePairs}):[];
    if(shapeCheck)emit('visual_summary',{outcome,shapeFrames,shapeStarts,closeCueFrames,shapePairs});
    return {ok,reason,slot,name:trace?.name,shapeStarts,shapePairs,outcome,verdict,...counts};
  };
  try {
    say('Lane '+slot+'  /  Timing Check   |   Trace only. Archive and checkpoints stay closed.');
    say('Sign in locally if needed. Keep the game restored. Readiness limit '+Math.round(waitMs/1000)+' seconds.');
    stopMonitor=monitor(s=>{session=s;if(!s.ok)revoke();});
    while(!signal?.aborted&&elapsed()-begin<waitMs&&!session.ok)await pause(Math.min(interval,100));
    if(!session.ok)return result(false,'Desktop unavailable. '+session.reason);
    lane=factory({account:id,profile});
    const opened=await bounded(lane.open().then(()=>true),waitMs-(elapsed()-begin));
    if(!opened)return result(false,'The dedicated browser did not open before the deadline.');
    while(!signal?.aborted&&!gaps.complete){
      const left=deadline()-elapsed();
      if(left<=0)break;
      if(!session.ok){hint=session.reason;await pause(Math.min(left,interval));continue;}
      const sample=await bounded(inspect(()=>!ending&&!signal?.aborted&&session.ok&&elapsed()<deadline()
        ?lane.sample({checkOnly:'diagnostic'}):null),left);
      if(!sample){hint='The approved game view did not respond.';break;}
      if(!session.ok)continue;
      if(sample.status==='ready'&&sample.window?.length){
        if(!cleared){
          const accepted=await bounded(Promise.resolve(confirmVisible({remainingMs:left,signal})),left);
          if(!accepted||signal?.aborted)return result(false,'Game visibility was not confirmed. No sampling started.');
          cleared=true;
          // Recheck the approved view after confirmation, not the old sample.
          continue;
        }
        if(!trace){
          mkdirSync(output,{recursive:true,mode:0o700});
          if(lstatSync(output).isSymbolicLink())return result(false,'The diagnostics folder cannot be a link.');
          trace=openTimingTrace(output,{durationMs:durationMs+(manual?frameWaitMs+1000:observe?3000:0),longRun:observe,maxBytes:(observe?8:1)*1024*1024});
          if(shapeCheck)emit('view_check_build',{});
          if(manual){
            emit('user_visible_confirmed',{});
            frameDeadline=elapsed()+frameWaitMs;
            say('Confirmed. Waiting for a fresh game-area frame. diagnostics / '+trace.name);
          }else{
            until=elapsed()+durationMs;
            say('Approved view ready. Running for '+Math.round(durationMs/1000)+' seconds. diagnostics / '+trace.name);
          }
        }
        authorize(sample);
      }else{
        hint=sample.reason||'Waiting for a visible completed history';
        if(stage!==sample.status){stage=sample.status;notify(hint);}
        emit('read_state',{status:sample.status,reason:'unready'});
        if(last||reader)revoke();
        if(!trace&&['blocked','away','disconnected','error'].includes(sample.status))return result(false,hint);
      }
      await pause(Math.min(Math.max(0,deadline()-elapsed()),interval));
    }
    if(signal?.aborted){if(observe)emit('measurement',gaps.view());return result(false,'Check cancelled.');}
    if(!trace)return result(false,'Game view was not ready before the deadline. '+hint);
    if(!sampling)return result(false,'No fresh readable game-area frame arrived after confirmation. The one-minute sample did not start. Send the named diagnostic trace.');
    if(!gaps.complete&&until>elapsed())await pause(Math.ceil(until-elapsed()));
    if(observe){
      const report=gaps.view();
      emit('measurement',report);
      say('Best run '+report.count+'/10. Gaps in ms '+JSON.stringify(report.gapsMs)+'. Median '+(report.medianMs??'unavailable')+'. Range '+JSON.stringify(report.rangeMs));
    }
    
    if(manual)emit('sample_window_end',{source:'window'});
    if(shapeCheck)say('Visual start candidates: '+shapeStarts+'; visual start/close pairs: '+shapePairs+' (trace only; no verified round IDs).');
    return result(true,'Trace finished. Fresh frame signals '+counts.frames+', observed starts '+counts.starts+
      ', observed closes '+counts.closes+'.'+(counts.frames?'':' '+(problem||'No eligible visual frames. Check the game window and Windows capture.')));
  }catch{
    return result(false,!lane?'Windows session check failed.':!lane.context&&!trace?'Dedicated browser unavailable. Check Chrome or Edge and the Windows desktop.':'Timing Check interrupted. Check the game window and local diagnostics folder.');
  }finally{
    ending=true;trace?.close();stopMonitor?.();revoke();
    let released=!lane;
    try{if(lane)released=await bounded(lane.close().then(()=>true),13000);await bounded(closingReader,2500);}catch{}
    if(released){
      try{rmSync(temp,{recursive:true,force:true,maxRetries:3});}
      catch{say('Windows still holds the temporary check profile. Close the diagnostic window.');}
    }else say('Close the remaining temporary diagnostic window. Release could not be verified.');
  }
}
