// A window contains completed rounds, newest first. IDs stay strings throughout.
const MAX_WINDOW = 25;
const FRESH_MS = 5_000;
const MAX_SKEW_MS = 2_500;
const SAMPLE_GAP_MS = 1_250;
// A closed flight may wait briefly for its new completed chip, then much longer
// for an official card. Extending proof time must not extend a boundary bracket.
const CHIP_WAIT_MS = 3_000;
export const TIMING_PROOF_TTL_MS = 90_000;

function epoch(s) {
  if (typeof s !== 'string' ||
      !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(s)) return NaN;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === s.slice(0, 19)
    ? ms : NaN;
}

function readWindow(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const window = [], seen = new Set();
  for (const row of rows.slice(0, MAX_WINDOW)) {
    const id = row?.id ?? null, value = row?.value;
    if (typeof value !== 'string' || !/^[1-9]\d{0,8}\.\d{2}$/.test(value)) return null;
    if (id !== null) {
      if (typeof id !== 'string' || !/^\d{4,20}$/.test(id) || seen.has(id)) return null;
      seen.add(id);
    }
    window.push({id, value});
  }
  return window;
}

// Positive offset means the right window has newer observations at its head.
function measure(left, right, offset) {
  const first = Math.max(0, -offset);
  const last = Math.min(left.length, right.length - offset);
  const overlap = last - first;
  const values = new Set();
  const mismatches = [];
  let ids = 0, idConflicts = 0, valueMatches = 0, run = 0, longestRun = 0;
  for (let i = first; i < last; i++) {
    const j = i + offset, a = left[i], b = right[j];
    const valueAgrees = a.value === b.value;
    const idConflict = a.id !== null && b.id !== null && a.id !== b.id;
    if (valueAgrees) {
      valueMatches++;
      longestRun = Math.max(longestRun, ++run);
    } else run = 0;
    if (idConflict) idConflicts++;
    if (valueAgrees && !idConflict) {
      values.add(a.value);
      if (a.id !== null && a.id === b.id) ids++;
    } else {
      const field = idConflict ? valueAgrees ? 'id' : 'id and value' : 'value';
      mismatches.push({leftIndex: i, rightIndex: j, field});
    }
  }
  return {offset, overlap, matches: overlap - mismatches.length, ids, idConflicts,
    contradictions: mismatches.length, distinct: values.size, mismatches,
    longestRun, valueMatches};
}

function align(left, right) {
  const offsets = [];
  for (let offset = 1 - left.length; offset < right.length; offset++)
    offsets.push(measure(left, right, offset));
  const index = new Map();
  for (let i = 0; i < left.length; i++)
    if (left[i].id !== null) index.set(left[i].id, i);
  const anchors = [];
  for (let j = 0; j < right.length; j++) {
    const i = index.get(right[j].id);
    if (i !== undefined)
      anchors.push({id: right[j].id, leftIndex: i, rightIndex: j, offset: j - i,
        agrees: left[i].value === right[j].value});
  }
  return {offsets, anchors};
}

function strong(row) {
  return row.contradictions === 0 &&
    (row.ids >= 2 || (row.overlap >= 8 && row.distinct >= 5));
}

const wide = rows => rows.length >= 8 && new Set(rows.map(x => x.value)).size >= 5;

/**
 * Compare visible histories only. For continuity, left must be the checkpoint
 * and right must be fresh. Never use a failed continuation as a new feed ID.
 */
export function compare(left, right, {now = new Date().toISOString(), continuity = false} = {}) {
  const a = readWindow(left?.window), b = readWindow(right?.window);
  const t = epoch(now), ta = epoch(left?.at), tb = epoch(right?.at);
  const pair = Number.isFinite(ta) && Number.isFinite(tb);
  const result = {
    at: Number.isFinite(t) ? now : null, continuity: !!continuity,
    leftAt: Number.isFinite(ta) ? left.at : null, rightAt: Number.isFinite(tb) ? right.at : null,
    skewMs: pair ? Math.abs(ta - tb) : null,
    left: a ?? [], right: b ?? [], offset: 0, overlap: 0, matches: 0, contradictions: 0,
    ids: 0, idConflicts: 0, mismatches: [], anchors: [], alternatives: []
  };
  const unclear = reason => ({...result, verdict: 'unclear', reason});
  if (!a || !b) return unclear('Both windows need valid completed results and unique round IDs where present.');
  if ((!continuity && left.status != null && left.status !== 'ready') ||
      (right.status != null && right.status !== 'ready'))
    return unclear('Only active rendered observations can represent live windows.');
  if (!pair || !Number.isFinite(t) || t < ta || t < tb)
    return unclear('Observation times are missing or ahead of the comparison clock.');
  if (t - tb > FRESH_MS || (!continuity && t - ta > FRESH_MS))
    return unclear('A live window is more than five seconds old.');
  if (continuity && ta > tb) return unclear('The candidate predates the checkpoint.');
  if (!continuity && result.skewMs > MAX_SKEW_MS)
    return unclear('The live observations are more than 2.5 seconds apart.');

  const {offsets, anchors} = align(a, b);
  result.anchors = anchors;
  const anchored = new Set(anchors.map(x => x.offset));
  const candidates = offsets.filter(x => !anchored.size || anchored.has(x.offset))
    .sort((x, y) => y.ids - x.ids || y.valueMatches - x.valueMatches ||
      x.contradictions - y.contradictions || Math.abs(x.offset) - Math.abs(y.offset));
  const sufficient = candidates.filter(strong);
  // For incompatible histories, compare head to head rather than presenting
  // a coincidental one-element edge match as the principal evidence.
  const best = sufficient[0] ?? (!anchors.length && candidates[0].valueMatches < 3
    ? offsets[a.length - 1] : candidates[0]);
  Object.assign(result, best);
  result.alternatives = candidates
    .filter(x => x !== best && (x.ids || x.valueMatches >= 3))
    .slice(0, 4).map(({offset, overlap, matches, ids, contradictions}) =>
      ({offset, overlap, matches, ids, contradictions}));
  if (anchors.some(x => !x.agrees))
    return unclear('A shared round ID carries conflicting final multipliers.');
  if (anchored.size > 1)
    return unclear('Shared round IDs disagree about the order or shift.');
  if (anchors.length && best.contradictions)
    return unclear('Other results contradict the shared round ID alignment.');
  if (sufficient.length > 1) return unclear('Multiple shifts fit the visible results.');
  if (sufficient.length === 1) {
    if (continuity && best.offset < 0)
      return unclear('The candidate is behind the checkpoint.');
    const reason = best.ids >= 2
      ? `${best.ids} shared round IDs agree across ${best.overlap} ordered results.`
      : `${best.overlap} ordered results agree, including ${best.distinct} distinct values.`;
    return {...result, verdict: 'same', reason};
  }
  if (continuity)
    return unclear('Too little unambiguous checkpoint overlap to transfer ownership.');
  if (anchors.length) return unclear('A shared ID alone cannot establish history identity.');
  if (!wide(a) || !wide(b))
    return unclear('Too few distinct completed results to compare the two histories.');
  if (offsets.some(x => x.longestRun >= 3 ||
      (x.valueMatches >= 3 && x.valueMatches * 2 >= x.overlap)))
    return unclear('Partial ordered matches or contradictory IDs leave the shift unresolved.');
  return {...result, verdict: 'different',
    reason: 'Diverse recent windows disagree across all substantial shifts and have no shared round IDs.'};
}

// Only associate an observed boundary with the immediately next result. An
// official anchor can link adjacent samples of *one* window, even if too short
// for comparing accounts. Never use this shortcut to transfer ownership.
export function step(left, right) {
  const {offsets, anchors} = align(left, right);
  if (anchors.length) {
    const shift = anchors[0].offset;
    if (anchors.some(x => !x.agrees || x.offset !== shift)) return null;
    return offsets[shift + left.length - 1].contradictions === 0 ? shift : null;
  }
  const exact = offsets.filter(x => !x.contradictions && x.overlap >= 5 && x.distinct >= 4);
  return exact.length === 1 ? exact[0].offset : null;
}

const bracket = (previous, current) => ({
  from: previous.at, to: current.at,
  provenance: `Browser display ${previous.phase} to ${current.phase}` + (previous.method||current.method ? ` via ${previous.method||'DOM'} / ${current.method||'DOM'}` : '')
});

/**
 * Only this account's current observer owns these candidates; nothing pending
 * is restored across pause, restart, navigation, lane replacement or handoff.
 * A card retry and a history-only round are not the same thing.
 */
export class Timing {
  constructor() { this.reset(); }
  setPilotObserver(sink) { this.pilotObserver=typeof sink==='function'?sink:null;this.pilotClose=null; }
  setGapObserver(sink) { this.gapObserver=sink; this.candidate=null; }
  breakRun() { this.candidate=null;this.gapObserver?.(null); }
  setTrace(sink) { this.trace=typeof sink==='function'?sink:null; }
  mark(event,details) { this.trace?.(event,details); }
  reset(reason='uninitialized') {
    this.breakRun();
    this.clearEvidence(reason);
  }
  clearEvidence(reason){
    this.mark('reset',{reason,held:this.held?.length??0});
    this.previous = null;
    this.lastObservedClose = null;
    this.pilotClose = null;
    this.start = null;
    this.pending = null;
    this.held = [];
    this.strip = null;
    this.stripTime = -Infinity;
    this.notes = [];
  }
  drainObservations() { return this.notes.splice(0); }
  note(p,reason,id=null,category='strip_changed') {
    this.mark('withheld',{reason:category,hasStart:!!p.start,hasEnd:!!p.end,finalRead:p.liveFinal!=null});
    if (this.notes.length>=MAX_WINDOW) this.notes.shift();
    this.notes.push({reason, id, value:p.value??p.liveFinal??null,
      evidence:{kind:'unmatched-live-observation',start:p.start,end:p.end,liveFinal:p.liveFinal??null,
        chipAt:p.chipAt??null,chipValue:p.value??null}});
  }
  // A delayed DOM result may contain the very first post-exit chip. Allow
  // that placement only on this pending flight and after the observed exit,
  // without rewinding either phase, or a more recent *changed* history.
  confirmPast(sample) {
    const rounds = this.clean(sample), w = readWindow(sample?.window), t = epoch(sample?.at);
    if (w && Number.isFinite(t) && sample.status==='ready') {
      if(this.pending && this.pending.time<=t && t>=this.stripTime &&
         step(this.pending.baseline,w)===1) this.advance(w,t,sample.at);
      this.confirm(rounds,w,t);
    }
    return rounds;
  }
  clean(sample) {
    return (sample?.rounds??[]).map(r=>{
      const evidence={...r.evidence}; delete evidence.timingLink;
      return {...r,evidence,start:null,end:null};
    });
  }
  confirm(rounds,w,t) {
    if(!rounds.length) return;
    this.mark('proof',{cards:rounds.length,held:this.held.length});
    let matched=0;
    for (const p of [...this.held]) {
      const pos = step(p.pinned,w);
      if (t<p.chipTime || t-p.time>TIMING_PROOF_TTL_MS || pos==null || pos<0 || pos>=w.length) continue;
      const matches=rounds.filter(r=>r.evidence.index===pos);
      if (!matches.length) continue;
      matched++;
      this.held.splice(this.held.indexOf(p),1);
      const r=matches[0], entry=w[pos], proved=epoch(r.at);
      if (matches.length!==1 || r.proof!=='visible-card' || !/^\d{4,20}$/.test(r.id) ||
          typeof r.id!=='string' || entry.value!==p.value || r.value!==p.value ||
          (entry.id!==null && entry.id!==r.id) || (p.id!==null && p.id!==r.id) ||
          r.evidence.cardId!==r.id || r.evidence.cardValue!==r.value ||
          p.baseline.some(x=>x.id===r.id) || !Number.isFinite(proved) || proved<t ||
          proved-p.time>TIMING_PROOF_TTL_MS) {
        this.note(p,'Official card did not uniquely confirm the observed flight',r.id,'card_mismatch');
        continue;
      }
      r.start=p.start; r.end=p.end;
      if(p.claim){p.claim.cardId=r.id;p.claim.value=r.value;}
      this.mark('timing_linked',{index:pos,hasStart:!!p.start,hasEnd:!!p.end,finalRead:p.liveFinal!=null,backfill:!!r.backfill});
      r.evidence.timingLink={method:'observed-boundaries/ordered-chip/card-v1',
        chipAt:p.chipAt,chipValue:p.value,liveFinal:p.liveFinal??null,index:pos,cardId:r.id};
    }
    if(!matched)this.mark('reject',{source:'history',reason:'seek',cards:rounds.length,held:this.held.length});
  }
  advance(window,time,at) {
    const shift=this.strip?step(this.strip,window):null;
    // Never carry a pending positional claim across a discontinuous strip.
    if (shift!==0 && shift!==1) {
      this.breakRun();this.pilotClose=null;
      for (const p of this.held) this.note(p,'Visible history changed before the flight could be confirmed');
      this.held=[];
    }
    if(shift!==0) this.stripTime=time;
    this.strip=window;
    this.held=this.held.filter(p=>{
      if(time-p.time<=TIMING_PROOF_TTL_MS && shift===0) return true;
      const pos=step(p.pinned,window);
      if(time-p.time<=TIMING_PROOF_TTL_MS && pos!=null && pos>=0 && pos<window.length) return true;
      this.note(p,'Observed flight expired or left visible history before confirmation',null,'expired'); return false;
    });
    const p=this.pending;
    if(!p) return;
    if (time-p.time>CHIP_WAIT_MS || (shift!==0 && shift!==1)) {
      this.breakRun();this.pending=null;
      this.note(p,'Observed exit could not be associated with a unique new completed result',null,time-p.time>CHIP_WAIT_MS?'chip_timeout':'strip_changed'); return;
    }
    if (step(p.baseline,window)!==1 || shift!==1) return;
    this.pending=null;
    if (p.liveFinal!=null && p.liveFinal!==window[0].value) {
      this.breakRun();this.note({...p,value:window[0].value,chipAt:at},'Final shown on the flight differs from the new history result',null,'final_mismatch'); return;
    }
    if (this.held.length>=MAX_WINDOW) this.held.shift();
    this.mark('chip_pinned',{hasStart:!!p.start,hasEnd:!!p.end,finalRead:p.liveFinal!=null});
    if(p.claim)p.claim.pinned=true;
    this.held.push({...p,id:window[0].id,value:window[0].value,pinned:window,
      chipAt:at,chipTime:time});
  }
  push(sample) {
    const rounds=this.clean(sample), window=readWindow(sample?.window), time=epoch(sample?.at);
    if (!window || !Number.isFinite(time) || sample.status!=='ready' ||
        (!sample.historyOnly && !['waiting','flying','ended'].includes(sample.phase))) {
      this.reset('unready'); return rounds;
    }
    const prior=this.previous;
    if (sample.historyOnly) {
      // Polling history is not itself a missing OCR frame. An explicit
      // unreadable camera frame inside a candidate gap invalidates that run.
      if(sample.method && this.candidate)this.breakRun();
      if(!prior || time<prior.time || time-prior.time>SAMPLE_GAP_MS) { this.reset('clock_gap'); return rounds; }
      this.advance(window,time,sample.at);
      this.confirm(rounds,window,time);
      return rounds;
    }
    const curr={at:sample.at,time,phase:sample.phase,window,method:sample.method};
    if(!prior || time<=prior.time || time-prior.time>SAMPLE_GAP_MS) {
      this.reset(!prior?'uninitialized':time<=prior.time?'out_of_order':'clock_gap'); this.previous=curr; this.strip=window; this.stripTime=time; return rounds;
    }
    this.previous=curr;
    const shift=step(prior.window,window);
    const source=curr.method??'dom';
    const consistent=(prior.method??'dom')===source;
    if(!consistent||![0,1].includes(shift)||(curr.phase==='flying'&&shift!==0))this.breakRun();
    if(this.candidate&&source!==this.candidate.source)this.breakRun();
    if (curr.phase==='flying') {
      // A new flight before the previous flight's chip was seen is not
      // evidence of which flight a later chip belongs to.
      if(this.pending) this.note(this.pending,'A new flight began before an identifiable completed chip appeared',null,'next_flight');
      this.pending=null;
      if(prior.phase==='waiting' && shift===0){
        this.start=bracket(prior,curr); this.mark('observed_start',{phase:curr.phase,source:sample.method??'dom'});
        const c=this.candidate;
        if(c&&consistent&&c.claim.pinned&&step(c.baseline,window)===1&&
           prior.time>=c.time&&time>c.time){
          this.gapObserver?.({source,consecutive:true,claim:c.claim,nextStart:this.start,
            gapMs:c.observed?time-c.time:null,closedAt:c.observed?c.time:null});
        }else if(c)this.breakRun();
        this.candidate=null;
        const close=this.pilotClose;
        if(close&&close.source===(curr.method??'dom')&&step(close.baseline,window)===1&&
           Date.parse(this.start.from)>=Date.parse(close.to)){
          const lower=Math.max(0,Date.parse(this.start.from)-Date.parse(close.to));
          const upper=Date.parse(this.start.to)-Date.parse(close.from);
          this.pilotObserver?.({lower,upper});
        }
      }
      else if(prior.phase!=='flying'||shift!==0) {this.start=null;this.breakRun();}
      this.pilotClose=null;
    } else {
      if(prior.phase==='flying') {
        this.pending={time,start:this.start,end:curr.phase==='ended'?bracket(prior,curr):null,baseline:prior.window,
          liveFinal:sample.phase==='ended' ? sample.liveFinal??null : null};
        if(consistent&&[0,1].includes(shift)&&this.gapObserver){
          const claim={};
          this.pending.claim=claim;
          this.candidate={observed:curr.phase==='ended',time,source,baseline:prior.window,claim};
        }else this.breakRun();
        if(curr.phase==='ended'){
          this.lastObservedClose=this.pending.end?.to??null;
          if(this.pilotObserver&&this.pending.end&&[0,1].includes(shift)&&(prior.method??'dom')===(curr.method??'dom'))
            this.pilotClose={...this.pending.end,baseline:prior.window,source:curr.method??'dom'};
          this.mark('observed_end',{phase:curr.phase,source:sample.method??'dom',hasStart:!!this.start,
            finalRead:this.pending.liveFinal!=null});
        }
      } else if(prior.phase==='waiting' && curr.phase==='ended') {
        this.breakRun();this.pilotClose=null;
        this.pending=null;
      }
      this.start=null;
    }
    this.advance(window,time,sample.at);
    this.confirm(rounds,window,time);
    return rounds;
  }
}
