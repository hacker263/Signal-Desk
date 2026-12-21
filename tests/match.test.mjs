import test from 'node:test';
import assert from 'node:assert/strict';
import fixture from '../fixtures/matching.json' with {type:'json'};
import {compare} from '../src/match.mjs';

const at = (diff = 0) => new Date(Date.parse(fixture.sampledAt) + diff).toISOString();
const rows = (list, id = null) => list.map((value,i) => ({id:id ? String(id - i) : null,value}));
const a = rows(fixture.left), b = rows(fixture.right);
const history = (window, diff = 0) => ({at:at(diff),window});
const match = (left, right, options) => compare(history(left),history(right,200),{now:at(300),...options});

test('fresh full window matches repeated values by order, independent of capture account', () => {
  const result = match(a, structuredClone(a));
  assert.equal(result.verdict,'same');
  assert.equal(result.offset,0);
  assert.equal(result.matches,25);
  assert.equal(result.contradictions,0);
  assert.equal(result.ids,0);
  assert.equal(result.skewMs,200);
  assert.deepEqual(result.left,a);
  assert.deepEqual(result.right,a);
  assert.equal(result.leftAt,at());
  assert.equal(result.rightAt,at(200));
  assert.equal(result.at,at(300));
  a.push({id:'9999',value:'99.99'});
  assert.equal(match(a,a).left.length,25);
  a.pop();
});

test('every single unambiguous shift up to 17 places is recognized both ways', () => {
  for (let shift=1;shift<=17;shift++) {
    const right = [...b.slice(0,shift), ...a].slice(0,25);
    const forward = match(a,right), backward = match(right,a);
    assert.deepEqual([forward.verdict,forward.offset,forward.overlap],['same',shift,25-shift]);
    assert.deepEqual([backward.verdict,backward.offset,backward.overlap],['same',-shift,25-shift]);
    assert.equal(forward.contradictions,0);
    assert.equal(forward.matches,25-shift);
  }
});

test('insufficient ordered overlap, repeated cycles and constant results remain unresolved', () => {
  for (let shift=18;shift<=22;shift++)
    assert.equal(match(a,[...b.slice(0,shift),...a].slice(0,25)).verdict,'unclear');
  const cycle = [...a.slice(4,9),...a.slice(4,9),...a.slice(4,9)];
  assert.equal(match(cycle, cycle).verdict,'unclear');
  assert.equal(match(Array(25).fill(a[0]),Array(25).fill(a[0])).verdict,'unclear');
  assert.equal(match(a.slice(0,3),a.slice(0,3)).verdict,'unclear');
  assert.equal(match(a.slice(0,7),b.slice(0,7)).verdict,'unclear');
  assert.equal(match(a.slice(0,7),a.slice(0,7)).verdict,'unclear');
});

test('different windows need real disagreement, including shuffled histories', () => {
  const result = match(a,b);
  assert.equal(result.verdict,'different');
  assert.equal(result.contradictions,result.overlap - result.matches);
  assert.equal(result.mismatches.length,result.contradictions);
  for (const {leftIndex,rightIndex,field} of result.mismatches) {
    assert.notEqual(a[leftIndex].value,b[rightIndex].value);
    assert.equal(field,'value');
  }
  assert.equal(match(a,a.toReversed()).verdict,'different');
  assert.equal(match(a,a.with(8,b[5])).verdict,'unclear');
  assert.equal(match(a,rows(fixture.third)).verdict,'different');
});

test('two shared official IDs can resolve a short window, a lone shared ID cannot', () => {
  const x = rows(['1.00','1.00','1.00'],8101);
  const y = rows(['1.00','1.00','1.00'],8102);
  const result = match(x,y);
  assert.equal(result.verdict,'same');
  assert.equal(result.offset,1);
  assert.equal(result.ids,2);
  assert.equal(result.anchors[0].id,'8101');
  assert.equal(match(x.slice(0,1),y).verdict,'unclear');
});

test('IDs remain precise as strings beyond the safe integer limit', () => {
  const x = rows(['1.00','1.00']).map((row,i) => ({...row,id:'1234567890123456789'+i}));
  const result = match(x,x);
  assert.equal(result.ids,2);
  assert.equal(result.anchors.at(-1).id,'12345678901234567891');
});

test('inconsistent official evidence prevents both a merge and a positive split', () => {
  const x = rows(fixture.left,8101);
  const y = x.with(7, {...x[7],value:'7.77'});
  const conflict = match(x,y);
  assert.equal(conflict.verdict,'unclear');
  assert.equal(conflict.anchors.filter(x => !x.agrees).length,1);
  assert.equal(conflict.mismatches[0].field,'value');
  assert.equal(match(x,x.toReversed()).verdict,'unclear');
  assert.equal(match(x,x.with(8,x[4])).verdict,'unclear');
  const idConflict = match(x,x.with(3,{...x[3],id:'99001'}));
  assert.equal(idConflict.verdict,'unclear');
  assert.equal(idConflict.idConflicts,1);
  assert.equal(match(x,rows(fixture.left,9101)).verdict,'unclear');
});

test('time, shape, invalid values, invalid IDs and inactive live input fail closed', () => {
  for (const invalid of [undefined,null,[],a.with(3,{value:0}),a.with(3,{value:'1.222'}),
    a.with(3,{value:'0.50'}),a.with(3,{value:'1.20',id:'round:5010'}),a.with(3,{value:'1.20',id:8005})])
    assert.equal(match(a,invalid).verdict,'unclear');
  for (const time of [undefined,'','2026-02-30T00:00:00Z','2026-12-19 11:30',at(500)])
    assert.equal(compare(history(a),{at:time,window:a},{now:at()}).verdict,'unclear');
  assert.equal(compare(history(a),history(a,2501),{now:at(3300)}).verdict,'unclear');
  assert.equal(match(a,a,{now:at(5001)}).verdict,'unclear');
  assert.equal(compare({...history(a),status:'stalled'},history(b),{now:at()}).verdict,'unclear');
});

test('a duplicate standby, then genuine replacement and later unknown window', () => {
  const now = at(32_000), live = history(a,31_500), checkpoint = history(b);
  const candidate = history([a[10],a[5],...b.slice(0,-2)],31_800);
  assert.equal(compare(live,history(a,31_600),{now}).verdict,'same');
  assert.equal(compare(live,candidate,{now}).verdict,'different');
  assert.equal(compare(checkpoint,candidate,{now}).verdict,'unclear');
  const recovery = compare(checkpoint,candidate,{now,continuity:true});
  assert.equal(recovery.verdict,'same');
  assert.equal(recovery.offset,2);
  assert.equal(recovery.overlap,23);
  const unknown = history(rows(fixture.third),31_800);
  assert.equal(compare(live,unknown,{now}).verdict,'different');
  assert.equal(compare(checkpoint,unknown,{now,continuity:true}).verdict,'unclear');
  assert.equal(compare(checkpoint,history(b,100),{now,continuity:true}).verdict,'unclear');
  assert.equal(compare(candidate,live,{now,continuity:true}).verdict,'unclear');
  assert.equal(compare(candidate,history(b,31_900),{now,continuity:true}).verdict,'unclear');
});
