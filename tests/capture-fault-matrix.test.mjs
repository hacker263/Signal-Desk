import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkTiming} from '../src/diagnostic.mjs';
import {packet} from '../fixtures/traffic.mjs';

const lanes=['A','B'];
const scenarios=[
  ['continuous flight',null,1],
  ['target no longer confirmed','target_missing',0],
  ['window switched','window_changed',0],
  ['window resized','capture_geometry_changed',0],
  ['capture permission expired','permit_expired',0],
  ['layout changed','shape_layout_standard',0],
  ['close from a different frame','wrong-frame',0],
  ['close from another capture path','canvas',0],
  ['capture gap','gap',0],
  ['Windows session disconnected','disconnect',0]
];
for(const slot of lanes)for(const [label,fault,expected] of scenarios)
test('Lane '+slot+' / '+label,async t=>{
  const root=mkdtempSync(join(tmpdir(),'Flight-Fault-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const archive=join(root,'.private');mkdirSync(archive);
  const journal=join(archive,'checkpoint.json');writeFileSync(journal,'existing checkpoint');
  let monitor, reports=0, opened=0;
  const output=await checkTiming({
    root,slot,shapeCheck:true,waitMs:250,frameWaitMs:200,durationMs:70,interval:8,say(){},
    confirmVisible:async()=>true,
    monitor:fn=>{monitor=fn;fn({ok:true});return ()=>{};},
    factory:({account})=>({
      open:async()=>{opened++;assert.equal(account,slot==='A'?'1':'2');},
      close:async()=>{},
      sample:async ({checkOnly})=>{
        assert.equal(checkOnly,'diagnostic');
        return {...packet(new Date().toISOString(),slot,0),phase:'unknown',visual:{}};
      }
    }),
    visual:({onShape,onCue,onDiagnosticEvent})=>{
      const emitFrame=(at,shape,phase='unknown',method='window',cueAt=at)=>{
        onShape({at,shape});
        onCue({at:new Date(cueAt).toISOString(),phase,method});
      };
      const work=setTimeout(()=>{
        const at=Date.now()-700;
        for(const [i,shape] of ['waiting','waiting','waiting','flying','flying'].entries())
          emitFrame(at+i*100,shape);
        if(fault==='disconnect')monitor({ok:false,reason:'Session lost'});
        else if(fault&&!['wrong-frame','canvas','gap'].includes(fault))onDiagnosticEvent(fault);
        const close=at+(fault==='gap'?950:500);
        emitFrame(close,'other','ended',fault==='canvas'?'canvas':'window',fault==='wrong-frame'?close-1:close);
        if(!fault)onCue({at:new Date(close).toISOString(),phase:'ended',method:'window'}); // Duplicate cannot create another pair.
        reports++;
      },12);
      const stop=()=>clearTimeout(work);stop.update=()=>{};return stop;
    }
  });
  assert.ok(output.ok,output.reason);
  assert.equal(opened,1);assert.equal(reports,1);
  assert.equal(output.shapeStarts,1);
  // An earlier ignored cue never proves a pair; a later valid same-frame cue
  // would, so these two negative cases intentionally must not include a retry.
  assert.equal(output.shapePairs,expected);
  const rows=readFileSync(join(root,'diagnostics',output.name),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(x=>x.event==='shape_flight_pair').length,expected);
  assert.ok(rows.filter(x=>x.channel).every(x=>x.channel===(slot==='A'?1:2)));
  assert.ok(rows.every(x=>!x.id&&!x.value&&!x.at&&x.event!=='timing_linked'&&x.event!=='transition'));
  assert.deepEqual(readdirSync(archive),['checkpoint.json']);
  assert.equal(readFileSync(journal,'utf8'),'existing checkpoint');
});
