import test from 'node:test';
import assert from 'node:assert/strict';
import fixture from '../fixtures/matching.json' with {type:'json'};
import {Timing} from '../src/match.mjs';

const at = ms => new Date(Date.parse(fixture.sampledAt) + ms).toISOString();
const history = fixture.left.map((value,i) => ({id:String(77000-i),value}));
const chip = {id:'77001',value:'1.00'};
const advance = (items,head = chip) => [head,...items.slice(0,-1)];
const card = (head = chip,afterMs = 500,index = 0) => ({
  id:head.id,value:head.value,at:at(afterMs + 20),proof:'visible-card',cardTime:'14:03:25',
  evidence:{index,cardId:head.id,cardValue:head.value},backfill:false
});
const frame = (ms,phase,window = history,rounds = []) =>
  ({at:at(ms),phase,window,rounds,status:'ready'});
const unknown = round => assert.deepEqual([round.start,round.end],[null,null]);
const launched = () => {
  const timer = new Timing();
  timer.push(frame(0,'waiting'));
  timer.push(frame(150,'flying'));
  return timer;
};

test('1.00× with a delayed result chip preserves the observed brackets and raw card clock', () => {
  const timer = new Timing();
  let results;
  for (const {afterMs,phase,head} of fixture.shortRound)
    results = timer.push(frame(afterMs,phase,head ? advance(history,head) : history,
      head ? [card(head,afterMs)] : []));
  assert.equal(results.length,1);
  const result = results[0];
  assert.deepEqual(result.start,{from:at(0),to:at(90),provenance:'Browser display waiting to flying'});
  assert.deepEqual(result.end,{from:at(90),to:at(190),provenance:'Browser display flying to ended'});
  assert.equal(result.cardTime,'14:03:25');
  assert.equal(result.at,at(340));
  unknown(timer.push(frame(410,'waiting',advance(history),[card()]))[0]);
});

test('mid-flight launch preserves only the observed exit', () => {
  const timer = new Timing();
  timer.push(frame(120,'flying'));
  const [r] = timer.push(frame(650,'ended',advance(history),[card(chip,650)]));
  assert.equal(r.start,null);
  assert.deepEqual([r.end.from,r.end.to],[at(120),at(650)]);
});

test('a sub-1.50× round observed over several samples and a clock boundary', () => {
  const timer = launched();
  const head = {id:'77001',value:'1.27'};
  for (let t=250;t<=1400;t+=50) timer.push(frame(t,'flying'));
  const result = card(head,1460);
  const [r] = timer.push(frame(1460,'ended',advance(history,head),[result]));
  assert.deepEqual([r.start.from,r.start.to],[at(0), at(150)]);
  assert.deepEqual([r.end.from,r.end.to],[at(1400),at(1460)]);
  assert.ok(!Object.hasOwn(result,'start'));
});

test('long legitimate flight has no fixed timeout while sampling remains continuous', () => {
  const timer = launched();
  const head = {id:'77001',value:'223.45'};
  for (let t=1000;t<=90_000;t+=1000) timer.push(frame(t,'flying'));
  const [r] = timer.push(frame(90_125,'ended',advance(history,head),[card(head,90_125)]));
  assert.equal(r.start.from,at(0));
  assert.equal(r.end.from,at(90_000));
  assert.equal(r.end.to,at(90_125));
});

test('freeze, missed frames, backwards clock, hidden phase and session interruption invalidate attribution', () => {
  for (const time of [1401,100,150,10_000])
    unknown(launched().push(frame(time,'ended',advance(history),[card(chip,time)]))[0]);
  for (const status of ['waiting','stalled','login','blocked','disconnected']) {
    const timer = launched();
    timer.push({...frame(230,'flying'),status});
    unknown(timer.push(frame(300,'ended',advance(history),[card()]))[0]);
  }
  const timer = launched();
  timer.push(frame(250,'unknown'));
  unknown(timer.push(frame(350,'ended',advance(history),[card()]))[0]);
  const moved = launched();
  moved.reset();
  unknown(moved.push(frame(350,'ended',advance(history),[card()]))[0]);
});

test('multiple new results and missed starts never inherit another round’s boundary', () => {
  const jumped = advance(advance(history,{id:'78001',value:'1.10'}));
  unknown(launched().push(frame(250,'ended',jumped,[card()]))[0]);
  const timer = new Timing();
  timer.push(frame(0,'waiting'));
  unknown(timer.push(frame(250,'ended',advance(history),[card()]))[0]);
});

test('wrong card pair, stale ID, wrong index and duplicate proof cannot claim timing', () => {
  const c = card();
  for (const invalid of [card(history[0]),card({...chip,value:'1.11'}),
    {...c,proof:'unknown'},card({...chip,id:'12345'}),{...c,evidence:{...c.evidence,cardId:'78003'}},
    {...c,evidence:{...c.evidence,cardValue:'2.45'}},card(chip,500,1)])
    unknown(launched().push(frame(400,'ended',advance(history),[invalid]))[0]);
  const two = launched().push(frame(400,'ended',advance(history),[c,c]));
  two.forEach(unknown);
  const [first,second] = launched().push(frame(400,'ended',advance(history),[c,card(history[0],400,1)]));
  assert.ok(first.start && first.end);
  unknown(second);
});

test('a late History card confirms a previously observed exit even during a later flight', () => {
  const timer = launched();
  const updated = advance(history);
  timer.push(frame(220,'ended',updated));
  const [r] = timer.push(frame(700,'waiting',updated,[card(chip,700)]));
  assert.equal(r.end.to,at(220));
  const late = launched();
  for (const t of [220,1220,2220,3220]) late.push(frame(t,'ended',updated));
  const [delayed]=late.push(frame(3221,'waiting',updated,[{...card(chip,3221),backfill:true}]));
  assert.equal(delayed.end.to,at(220));
  assert.equal(delayed.evidence.timingLink.chipAt,at(220));
  assert.equal(delayed.evidence.timingLink.liveFinal,null);
  const fresh = launched();
  fresh.push(frame(220,'ended',updated));
  fresh.push(frame(350,'waiting',updated));
  assert.equal(fresh.push(frame(400,'flying',updated,[card()]))[0].end.to,at(220));
});

test('head repeat uses the ordered shift and verified card, never value alone', () => {
  const h = history.map(x => ({...x,id:null}));
  const head = {id:'77001',value:h[0].value};
  const timer = new Timing();
  timer.push(frame(0,'waiting',h));
  timer.push(frame(50,'flying',h));
  const [r] = timer.push(frame(120,'ended',advance(h,head),[card(head)]));
  assert.equal(r.start.from,at(0));
  assert.equal(r.end.to,at(120));
  const repeated = Array(25).fill({value:'1.00',id:null});
  timer.reset();
  timer.push(frame(0,'waiting',repeated));
  timer.push(frame(50,'flying',repeated));
  unknown(timer.push(frame(120,'ended',advance(repeated),[card()]))[0]);
});

test('two equal recent multipliers attach to distinct observed positions, in reverse proof order', () => {
  const timer=launched(), h1=advance(history,chip), next={id:'77002',value:chip.value}, h2=advance(h1,next);
  timer.push({...frame(220,'ended',h1),liveFinal:'1.00'});
  timer.push(frame(330,'waiting',h1));
  timer.push(frame(450,'flying',h1));
  timer.push({...frame(560,'ended',h2),liveFinal:'1.00'});
  const [second,first]=timer.push(frame(750,'waiting',h2,
    [card(next,750,0),{...card(chip,750,1),backfill:true}]));
  assert.equal(second.end.to,at(560));
  assert.equal(first.end.to,at(220));
  assert.equal(first.evidence.timingLink.index,1);
  assert.equal(first.evidence.timingLink.liveFinal,'1.00');
});

test('live final disagreement retains separate evidence and does not lend a clock to History', () => {
  const t=launched();
  const [r]=t.push({...frame(400,'ended',advance(history),[card()]),liveFinal:'9.32'});
  unknown(r);
  const [o]=t.drainObservations();
  assert.equal(o.evidence.liveFinal,'9.32');
  assert.equal(o.evidence.chipValue,chip.value);
  assert.equal(o.evidence.end.to,at(400));
  assert.equal(t.drainObservations().length,0);
});

test('late proof uses its pre-cue ordered snapshot without rewriting newer phase; no retroactive boundary', () => {
  const t=launched();
  t.push(frame(250,'ended')); t.push(frame(400,'waiting'));
  const prev=t.previous;
  const [r]=t.confirmPast(frame(300,'unknown',advance(history),[card(chip,460)]));
  assert.equal(r.start.from,at(0)); assert.equal(r.end.to,at(250)); assert.equal(t.previous,prev);
  const t2=launched(); t2.push(frame(500,'ended'));
  unknown(t2.confirmPast(frame(300,'unknown',advance(history),[card(chip,550)]))[0]);
});

test('expiration, missing first chip, frame loss and session reset never invent timing', () => {
  const w=advance(history), t=launched();
  t.push(frame(220,'ended',w));
  for(let n=1220;n<=91220;n+=1000) t.push(frame(n,'waiting',w));
  unknown(t.push(frame(91320,'waiting',w,[card(chip,91320)]))[0]);
  assert.match(t.drainObservations()[0].reason,/expired/);
  const missing=launched();
  for (const n of [220,1220,2220,3220]) missing.push(frame(n,'ended'));
  unknown(missing.push(frame(3221,'waiting',w,[card(chip,3221)]))[0]);
  const reset=launched(); reset.push(frame(220,'ended',w)); reset.reset();
  unknown(reset.confirmPast(frame(230,'unknown',w,[card(chip,240)]))[0]);
  const gap=launched(); gap.push(frame(220,'ended',w));
  unknown(gap.push(frame(2000,'waiting',w,[card(chip,2000)]))[0]);
});

test('an obscured final still preserves the observed close, but a return to waiting never invents it',()=>{
 const first=new Timing(), next=new Timing();
 for(const t of [first,next]){
   t.push(frame(0,'waiting'));
   t.push({...frame(110,'unknown'),historyOnly:true});
   t.push(frame(200,'flying'));
   t.push(frame(750,'flying'));
 }
 const ended=first.push(frame(860,'ended',advance(history),[card(chip,860)]))[0];
 assert.equal(ended.start.to,at(200));assert.equal(ended.end.to,at(860));
 assert.equal(ended.evidence.timingLink.liveFinal,null);
 const missing=next.push(frame(860,'waiting',advance(history),[card(chip,860)]))[0];
 assert.equal(missing.start.to,at(200));assert.equal(missing.end,null);
});

test('dashboard close cue requires a live explicit transition and is cleared on reset',()=>{
  const timer=launched();
  assert.equal(timer.lastObservedClose,null);
  timer.push(frame(230,'ended'));
  assert.equal(timer.lastObservedClose,at(230));
  timer.push(frame(300,'ended',advance(history),[card()]));
  assert.equal(timer.lastObservedClose,at(230));
  timer.reset('navigation');
  timer.push(frame(700,'ended',advance(history),[card()]));
  assert.equal(timer.lastObservedClose,null);
  const noCue=launched();
  noCue.push(frame(230,'waiting',advance(history),[card()]));
  assert.equal(noCue.lastObservedClose,null);
});

test('timing pilot counts a continuous close and its next start exactly once',()=>{
  const timer=launched(), observed=[];
  timer.setPilotObserver(x=>observed.push(x));
  const after=advance(history);
  timer.push(frame(250,'ended',after));timer.push(frame(500,'waiting',after));
  for(let n=1000;n<=8200;n+=1000)timer.push(frame(n,'waiting',after));
  timer.push(frame(8650,'flying',after));timer.push(frame(8800,'flying',after));
  assert.deepEqual(observed,[{lower:7750,upper:8500}]);
});
test('timing pilot excludes a missed boundary, a sampling gap, an extra round and a reload',()=>{
  for(const scenario of ['missing-end','gap','shift','reload','changed-reader']){
    const timer=launched(), observed=[];timer.setPilotObserver(x=>observed.push(x));
    const after=advance(history);
    timer.push(frame(250,scenario==='missing-end'?'waiting':'ended',after));
    if(scenario==='reload')timer.reset('navigation');
    const window=scenario==='shift'?advance(after,{id:'77002',value:'2.00'}):after;
    const read=(ms,phase)=>({...frame(ms,phase,window),...(scenario==='changed-reader'?{method:'window'}:{})});
    const wait=scenario==='gap'?1800:500;
    timer.push(read(wait,'waiting'));timer.push(read(wait+250,'flying'));
    assert.deepEqual(observed,[],scenario);
  }
});
