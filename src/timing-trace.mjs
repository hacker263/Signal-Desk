// Deliberately independent of the trading page, journal and hourly exports.
// Only whitelisted primitive metadata is accepted. Never record arbitrary reasons,
// account labels, card IDs, multipliers, timestamps, DOM, OCR text or pixels.
import {closeSync,openSync,writeSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';

const phases=['waiting','flying','ended','unknown'];
const sources=['dom','window','canvas','history'];
const statuses=['ready','blocked','stalled','waiting','login','disconnected','idle','paused','error'];
const reasons=['unready','unavailable','phase_only','uninitialized','clock_gap','out_of_order',
  'proof_time','strip_changed','chip_timeout','next_flight','final_mismatch','card_mismatch',
  'expired','navigation','lease','seek','missed_start','visible','old_frame','timing_reset',
  'moved_or_covered','no_card','covered_head','no_recent_frame','worker_ready','permit_sent','await_permit',
  'capture_started','no_frame','frame_size_changed','capture_geometry_changed','frame_stale','frame_accepted','ocr_complete',
  'cue_parsed','cue_rejected','invalid_target','target_check_failed','target_missing','target_busy','canvas_read',
  'canvas_rejected','canvas_blank','no_reply','worker_closed','permit_expired','window_changed',
  'queue_busy','ocr_unavailable','capture_unavailable','worker_not_ready','runtime_exception',
  'capture_graphics','capture_profile','capture_window','capture_size','capture_item','capture_device','capture_pool',
  'capture_window_enumeration','capture_window_missing','capture_window_hidden','capture_window_ambiguous','capture_window_minimized',
  'capture_session','capture_access','canvas_source','canvas_overlay','canvas_hidden','canvas_geometry','canvas_overlap',
  'canvas_context','canvas_protected','window_recheck','picker_open','picker_confirmed','picker_cancelled','shape_waiting','shape_dark','shape_flying','shape_other','shape_layout_wide','shape_layout_standard'];
const categories=['start','stop','frame','cue','reject','reset','observed_start','observed_end',
  'chip_pinned','proof','timing_linked','withheld','read_state','visual_state','proof_deferred','visual_path','transition','interruption','measurement','shape_frame','shape_start_candidate','shape_flight_pair','view_check_build','visual_summary','user_visible_confirmed','sample_window_begin','sample_window_end'];
const bool=['finalRead','hasStart','hasEnd','visual','hasWindow','backfill'];
const small=['cards','index','held','signals'];

function packet(lane,event,details) {
  if(!categories.includes(event))return null;
  const row={event};
  const id=String(lane??'');
  if(/^[1-9]\d{0,4}$/.test(id))row.channel=Number(id);
  for(const [key,allowed] of Object.entries({phase:phases,source:sources,status:statuses,reason:reasons}))
    if(allowed.includes(details[key]))row[key]=details[key];
  for(const key of bool)if(typeof details[key]==='boolean')row[key]=details[key];
  for(const key of small)if(Number.isInteger(details[key])&&details[key]>=0&&details[key]<=128)row[key]=details[key];
  if(event==='shape_start_candidate')for(const key of ['bracketMs','confirmationMs'])if(Number.isInteger(details[key])&&details[key]>0&&details[key]<=500)row[key]=details[key];
  if(event==='visual_summary'){
    if(['incomplete','visual_pair_seen','no_shape_frames','no_boundary_cues','no_start_cue',
        'no_close_cue','cues_unpaired'].includes(details.outcome))row.outcome=details.outcome;
    for(const key of ['shapeFrames','shapeStarts','closeCueFrames','shapePairs'])
      if(Number.isSafeInteger(details[key])&&details[key]>=0&&details[key]<=100000)row[key]=details[key];
  }
  if(event==='transition'&&Number.isSafeInteger(details.gapMs)&&details.gapMs>0&&details.gapMs<=120000)row.gapMs=details.gapMs;
  if(event==='measurement'&&Array.isArray(details.gapsMs)&&details.gapsMs.length<=15&&details.gapsMs.every(x=>Number.isSafeInteger(x)&&x>0&&x<=120000)){
    const sorted=[...details.gapsMs].sort((a,b)=>a-b),n=sorted.length;
    row.gapsMs=details.gapsMs;row.count=n;
    row.rangeMs=n?[sorted[0],sorted[n-1]]:null;
    row.medianMs=n?(sorted[(n-1)>>1]+sorted[n>>1])/2:null;
  }
  return row;
}

export function openTimingTrace(dir,{durationMs=120_000,longRun=false,maxBytes=256*1024,now=()=>performance.now()}={}) {
  durationMs=Math.max(10,Math.min(longRun?930_000:180_000,Number.isFinite(durationMs)?durationMs:120_000));
  maxBytes=Math.max(1024,Math.min((longRun?8:1)*1024*1024,Number.isFinite(maxBytes)?maxBytes:256*1024));
  const name='timing-trace-'+randomUUID()+'.jsonl';
  const fd=openSync(join(dir,name),'wx',0o600);
  const start=now();
  let open=true,bytes=0,timer;
  const tell=(row, elapsed)=> {
    const line=JSON.stringify({ms:Math.max(0,Math.round(elapsed)),...row})+'\n';
    const size=Buffer.byteLength(line);
    if(bytes+size>maxBytes)return false;
    writeSync(fd,line);bytes+=size;return true;
  };
  function close(){
    if(!open)return;
    open=false;clearTimeout(timer);
    try{tell({event:'stop'},now()-start);}catch{}
    try{closeSync(fd);}catch{}
  }
  function emit(lane,event,details={}){
    if(!open)return;
    const elapsed=now()-start;
    if(elapsed<0||elapsed>durationMs){close();return;}
    const row=packet(lane,event,details);
    if(row)try{if(!tell(row,elapsed))close();}catch{close();}
  }
  emit(null,'start');
  timer=setTimeout(close,durationMs);timer.unref();
  return {name,emit,close};
}
