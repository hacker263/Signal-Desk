// A checkpoint is a previous observation. Never copy its IDs into a live
// strip. Only BrowserLane can attach an ID to a current visible position.
import {compare} from './match.mjs';

export function checkpointView(store,lane){
  const saved=lane.checkpoint;
  if(!saved||!Number.isSafeInteger(saved.headSequence))return saved;
  if(lane.reference?.saved===saved)return lane.reference.view;
  // A fresh head clears the browser's card cache. A view loss before the
  // next card read must not discard earlier durable, ordered ID proofs.
  const window=saved.window.map(x=>({...x}));
  const conflicts=new Set();
  for(const row of store.recentForLane(lane.source)){
    if(!Number.isSafeInteger(row.feedSequence)||row.proof!=='visible-card'||
       row.evidence?.cardId!==row.id||row.evidence.cardValue!==row.value)continue;
    const i=saved.headSequence-row.feedSequence, slot=window[i];
    if(!slot||conflicts.has(i)||saved.window[i].id)continue;
    if(row.value!==slot.value||(slot.id&&slot.id!==row.id)){slot.id=null;conflicts.add(i);}
    else slot.id=row.id;
  }
  const view={...saved,window};
  lane.reference={saved,view};
  return view;
}

export const confirmed=match=>match?.verdict==='same'&&match.ids>=2;
export const stableCard=r=>r.proof==='visible-card'&&r.evidence?.stableReads===2&&
  r.evidence.stripVerified===true&&r.evidence.cardId===r.id&&r.evidence.cardValue===r.value;

function ids(view){
  const known=view?.window?.filter(x=>x.id!=null).map(x=>x.id)??[];
  if(known.length<2||known.some(id=>typeof id!=='string'||!/^\d{4,20}$/.test(id))||
    new Set(known).size!==known.length)return null;
  return new Set(known);
}

export function disjoint(a,b){
  const left=ids(a),right=ids(b);
  return !!(left&&right&&[...left].every(id=>!right.has(id)));
}

// A possible older alignment can veto a split, but it can never establish
// identity. Give the browser a chance to open both original cards first.
function unresolvedOverlap(old,live){
  for(let offset=0;offset+1<live.length;offset++){
    let unchecked=0;
    for(let i=0;i<old.length&&i+offset<live.length;i++){
      const a=old[i],b=live[i+offset];
      if(a.value!==b.value||(a.id&&b.id&&a.id!==b.id)){unchecked=0;break;}
      if(a.id&&!b.id)unchecked++;
    }
    if(unchecked>=2)return true;
  }
  return false;
}

export function sameCardPosition(r,strip){
  const i=r.evidence?.index;
  return stableCard(r)&&strip[i]?.id===r.id&&strip[i].value===r.value&&
    (!r.context||r.context.window.length===strip.length&&r.context.window.every((x,j)=>
      x.value===strip[j].value&&(!x.id||!strip[j].id||x.id===strip[j].id)));
}

function currentCards(a,rounds){
  const cards=new Map(), strip=a.sample.window;
  for(const r of [...a.pending,...rounds]){
    if(!sameCardPosition(r,strip))continue;
    const {context,...row}=r;
    const evidence={...row.evidence};delete evidence.timingLink;
    cards.set(row.id,{...row,evidence,start:null,end:null,backfill:true});
  }
  return cards;
}

// Repeated samples of the same cached strip do not count as confirmation.
// Require a new independently read head and two re-opened older cards in
// the same order. A change of peer or a break in visibility drops the trial.
export function replacement(a,original,peer,pair,rounds,store,lane,now){
  const old=a.feedTrial, current=a.sample;
  const wait=reason=>({reason:'Feed confirmation pending. '+reason});
  if(!peer){
    a.feedTrial=null;
    return wait('Waiting for a confirmed view on the other lane.');
  }
  if(old?.peer!==peer.source)a.feedTrial=null;
  if(!ids(original))return wait('The original log needs two verified IDs.');
  if(!ids(peer.sample))return wait('Checking the other lane’s official IDs.');
  if(!ids(current))return wait('Checking the original History cards.');
  if(pair.verdict!=='different'||!disjoint(current,original)||!disjoint(current,peer.sample)){
    a.feedTrial=null;
    return wait('The visible IDs do not yet distinguish the feeds.');
  }
  if(unresolvedOverlap(original.window,current.window)){
    a.feedTrial=null;
    return wait('Checking older positions for the original IDs.');
  }
  const evidence=currentCards(a,rounds);
  const prefix=current.window.slice(0,3);
  if(prefix.length<3||!prefix.slice(0,2).every(x=>x.id&&evidence.get(x.id)?.value===x.value))
    return wait('Rechecking the newest official cards.');
  const base=a.feedTrial?.sample;
  const move=base&&compare(base,current,{continuity:true,now});
  if(confirmed(move)&&move.offset===1&&prefix.every(x=>x.id&&evidence.get(x.id)?.value===x.value)&&
     prefix[1].id===base.window[0].id&&prefix[2].id===base.window[1].id){
    // A sparse checkpoint can omit a saved round. A known ID in either
    // log is a reason to withhold a split, never to invent another copy.
    for(const id of ids(current)){
      if(store.getRound(lane.source,id)||store.getRound(peer.source,id)){
        a.feedTrial=null;
        return wait('A verified card already belongs to a recorded feed.');
      }
    }
    return {cards:[...evidence.values()]};
  }
  // Keep the preceding strip while a shifted third card is being read.
  if(!base||base.window[0].id!==prefix[1].id||base.window[0].value!==prefix[1].value||
     prefix[2].id&&prefix[2].id!==base.window[1].id)
    a.feedTrial={peer:peer.source,sample:current};
  return wait('Waiting for an ordered advance in the new History.');
}
