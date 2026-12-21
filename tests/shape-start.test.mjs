import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ShapeStart} from '../src/shape-start.mjs';
const feed=(s,list)=>list.flatMap(([at,p])=>{const v=s.push(at,p);return v?[v]:[]});
const good=[[0,'waiting'],[150,'waiting'],[300,'waiting'],[450,'dark'],[600,'dark'],[750,'flying'],[900,'flying']];
test('candidate waits for a second live shape and exposes only relative timing',()=>{
 const s=new ShapeStart();
 assert.deepEqual(feed(s,good.slice(0,-1)),[]);
 assert.deepEqual(feed(s,good.slice(-1)),[{bracketMs:150,confirmationMs:150}]);
 assert.deepEqual(feed(s,[[1050,'flying'],[1200,'flying']]),[]);
});
test('late, stale, initially flying or interrupted samples never confirm a candidate',()=>{
 for(const seq of [
  [[0,'flying'],[150,'flying']], [...good.slice(0,3),[900,'flying'],[1050,'flying']],
  [...good.slice(0,3),[450,'other'],...good.slice(4)], [...good.slice(0,-1),[700,'flying']],
  [...good.slice(0,3),...Array.from({length:12},(_,i)=>[450+i*150,'dark']),[2300,'flying'],[2450,'flying']]
 ]) assert.deepEqual(feed(new ShapeStart(),seq),[]);
 const s=new ShapeStart();feed(s,good.slice(0,-1));s.reset();assert.deepEqual(feed(s,good.slice(-1)),[]);
});
