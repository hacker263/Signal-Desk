// A proposal only. The normal recorder also requires continuous close and independent History proof.
export class ShapeStart {
  constructor(){this.reset();}
  reset(){this.last=null;this.waitCount=0;this.waitAt=null;this.pending=null;}
  push(at,phase){
    if(!Number.isSafeInteger(at)||!['waiting','dark','flying','other'].includes(phase)){this.reset();return;}
    if(this.last&&(at<=this.last.at||at-this.last.at>500))this.reset();
    const prior=this.last;
    this.last={at,phase};
    if(this.pending){
      const priorCandidate=this.pending;
      this.pending=null;this.waitAt=null;
      if(phase==='flying')return {bracketMs:priorCandidate.bracketMs,confirmationMs:at-priorCandidate.at};
    }
    if(phase==='waiting'){
      this.waitCount=prior?.phase==='waiting'?this.waitCount+1:1;
      if(this.waitCount>=3)this.waitAt=at;
    }else{
      this.waitCount=0;
      if(phase==='other'||(this.waitAt!==null&&at-this.waitAt>1650))this.waitAt=null;
      if(phase==='flying'&&this.waitAt!==null&&['waiting','dark'].includes(prior?.phase))
        this.pending={bracketMs:at-prior.at,at};
    }
  }
}
