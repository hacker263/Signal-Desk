// Relative, manually annotated cue samples from the two complete rounds in
// the supplied screen recording. No images or real round IDs are included.
// This replays the production association engine, not the Windows image reader.
import assert from 'node:assert/strict';
import {Timing} from '../src/match.mjs';
const base=Date.UTC(2000,0,1);
const at=time=>new Date(base+time).toISOString();
let visible=['1.03','1.49','2.14','1.62','3.40','1.80','7.03','4.11'].map((value,i)=>({id:String(60100-i),value}));
const timing=new Timing();
const send=(ms,phase,rounds=[])=>timing.push({phase,at:at(ms),status:'ready',historyOnly:phase==='unknown',window:visible,rounds});
const rounds=[
 {pre:7250,open:8375,flying:[8625,8875,9250,9500,9750,10000,10250,10500,10750],close:11000,value:'1.24'},
 {pre:18750,open:19875,flying:[20125,20375,20625,20875,21125,21375,21625,21875],close:22000,value:'1.19'}
];
for(const [i,r] of rounds.entries()){
 send(r.pre,'waiting');send(r.pre+400,'unknown');send(r.open,'flying');
 for(const ms of r.flying)send(ms,'flying');
 send(r.close,'ended');
 const row={id:String(60101+i),value:r.value};
 visible=[row,...visible.slice(0,-1)];
 const [verified]=send(r.close+250,'ended',[{...row,proof:'visible-card',cardTime:'12:00:00',at:at(r.close+280),
   evidence:{index:0,cardId:row.id,cardValue:row.value}}]);
 assert.deepEqual([verified.start.from,verified.start.to],[at(r.pre),at(r.open)]);
 assert.deepEqual([verified.end.from,verified.end.to],[at(r.flying.at(-1)),at(r.close)]);
 assert.equal(verified.evidence.timingLink.liveFinal,null);
 console.log('PASS cue replay: '+r.value+'×, start '+r.pre+'–'+r.open+' ms; close '+r.flying.at(-1)+'–'+r.close+' ms, relative to clip.');
}
