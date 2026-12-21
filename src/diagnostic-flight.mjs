// A visual association, not round identity or proof. One instance per capture.
// A pair alone must never write an ID, a time or a gap measurement.
const maxFrameGap=500;
export class DiagnosticFlight {
  constructor(){this.reset();}
  reset(){this.last=null;this.pending=false;}
  frame(at,phase,startCandidate=false){
    if(!Number.isSafeInteger(at)||!['waiting','dark','flying','other'].includes(phase)){
      this.reset();return;
    }
    if(this.last&&(at<=this.last.at||at-this.last.at>maxFrameGap))this.reset();
    const prior=this.last;
    // A close caption may produce 'other', but only the corresponding frame's
    // OCR may claim it. An earlier unreadable crop cannot bridge the flight.
    if(prior?.phase!=='flying'||phase==='waiting'||phase==='dark')this.pending=false;
    this.last={at,phase};
    if(startCandidate&&phase==='flying'&&prior?.phase==='flying')this.pending=true;
  }
  cue(at,phase,source){
    if(source!=='window'||this.last?.at!==at)return false;
    if(phase==='waiting'||(this.last.phase==='other'&&phase!=='ended'))this.pending=false;
    if(phase!=='ended')return false;
    const paired=this.pending;
    this.pending=false;
    return paired;
  }
}
