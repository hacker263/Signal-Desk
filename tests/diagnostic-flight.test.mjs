import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DiagnosticFlight} from '../src/diagnostic-flight.mjs';

function started(){
  const f=new DiagnosticFlight();
  f.frame(100,'flying');
  f.frame(250,'flying',true);
  return f;
}

test('continuous shaped flight plus same-frame close pairs once, despite unreadable text mid-flight',()=>{
  const f=started();
  f.cue(250,'unknown','window');
  f.frame(400,'flying');
  f.cue(400,'unknown','window');
  f.frame(550,'other');
  assert.equal(f.cue(550,'ended','window'),true);
  assert.equal(f.cue(550,'ended','window'),false);
});

test('mid-flight, dropped frames, reordered frames, obscured crops and waiting do not invent a pair',()=>{
  for(const [phase,at] of [['flying',751],['flying',200],['dark',400],['waiting',400],['other',400]]){
    const f=started();
    f.frame(at,phase);
    f.frame(900,'other');
    assert.equal(f.cue(900,'ended','window'),false,phase+' at '+at);
  }
  const f=new DiagnosticFlight();
  f.frame(100,'flying');
  f.frame(250,'other');
  assert.equal(f.cue(250,'ended','window'),false);
});

test('close must match the native frame; a window reset or intervening wait ends the pending flight',()=>{
  const f=started();
  f.frame(400,'other');
  assert.equal(f.cue(400,'ended','canvas'),false);
  assert.equal(f.cue(399,'ended','window'),false);
  f.reset();
  f.frame(540,'other');
  assert.equal(f.cue(540,'ended','window'),false);
  const waiting=started();
  waiting.cue(250,'waiting','window');
  waiting.frame(400,'other');
  assert.equal(waiting.cue(400,'ended','window'),false);
});

test('an unknown cue on the potential close frame invalidates the pending flight',()=>{
  const f=started();
  f.frame(400,'other');
  f.cue(400,'unknown','window');
  f.frame(550,'other');
  assert.equal(f.cue(550,'ended','window'),false);
});

test('even without an OCR reply, an other frame cannot bridge to a later flight or close',()=>{
  for(const next of ['flying','other']){
    const f=started();
    f.frame(400,'other');
    f.frame(550,next);
    assert.equal(f.cue(550,'ended','window'),false);
  }
});
