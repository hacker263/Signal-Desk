import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkTiming,verificationResult} from '../src/diagnostic.mjs';
import {BrowserLane} from '../src/browser.mjs';
import {Store} from '../src/store.mjs';
import {Engine} from '../src/engine.mjs';
import {packet} from '../fixtures/traffic.mjs';

const scratch=t=>{
  const root=mkdtempSync(join(tmpdir(),'Flight-Sandbox-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));return root;
};
const opts=(root,sample)=>({root,say(){},interval:8,waitMs:500,durationMs:105,
  factory:()=>({open:async()=>{},close:async()=>{},sample}),
  monitor:fn=>{fn({ok:true});return ()=>{};}});
const archive=dir=>Object.fromEntries(readdirSync(dir,{recursive:true,withFileTypes:true})
  .filter(x=>x.isFile()).map(x=>[join(x.parentPath,x.name),readFileSync(join(x.parentPath,x.name))]));

test('unmatched A runs the full independent clock, writing only a trace beside a byte-identical archive',async t=>{
  const root=scratch(t),dir=join(root,'.private');mkdirSync(dir);
  const db=new Store(dir),e=new Engine(db);
  e.startAll();e.take();const now=()=>new Date().toISOString();
  e.receive('1',packet(now(),'A',0));const original=db.checkpoints().A;
  e.receive('1',packet(now(),'B',8));
  assert.equal(e.get('1').status,'unmatched');assert.deepEqual(db.checkpoints().A,original);
  db.close();mkdirSync(join(dir,'profiles'));writeFileSync(join(dir,'profiles','sentinel'),'untouched');
  const before=archive(dir);
  let n=0;
  const config=opts(root,async ({checkOnly})=>{
    assert.equal(checkOnly,'diagnostic');n++;
    if(n===1)return {status:'login'};
    return {...packet(now(),'B',n>=4?9:8),phase:n===2?'waiting':n===3?'flying':'ended'};
  });
  if(process.env.FULL_MINUTE){config.durationMs=60000;config.interval=175;}
  const result=await checkTiming(config);
  assert.equal(result.ok,true,result.reason);
  assert.equal(result.starts,1);assert.equal(result.closes,1);
  assert.deepEqual(archive(dir),before);
  assert.deepEqual(readdirSync(root).sort(),['.private','diagnostics']);
  assert.deepEqual(readdirSync(join(root,'diagnostics')),[result.name]);
  const rows=readFileSync(join(root,'diagnostics',result.name),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.at(-1).event,'stop');assert.ok(rows.at(-1).ms>=config.durationMs-2);
  assert.ok(rows.every(r=>!r.rounds&&!r.window&&!r.value&&!r.id&&!r.at));
  t.diagnostic('Trace clock '+rows.at(-1).ms+' ms, '+rows.length+' events. All archive bytes preserved.');
});
test('B is isolated and is allowed to finish even when reads stop responding after approval',async t=>{
  const root=scratch(t);let once=true;
  const report=await checkTiming({...opts(root,async()=>{
    if(!once)return new Promise(()=>{});
    once=false;return packet(new Date().toISOString(),'B',0);
  }),slot:'B'});
  assert.ok(report.ok);
  assert.match(readFileSync(join(root,'diagnostics',report.name),'utf8'),/"channel":2/);
  assert.deepEqual(readdirSync(root),['diagnostics']);
});
test('never-ready login and hung reads stop with an actionable reason and no journal',async t=>{
  for(const sample of [async()=>({status:'login',reason:'Sign in locally'}),async()=>new Promise(()=>{})]){
    const root=scratch(t),start=Date.now();
    const result=await checkTiming({...opts(root,sample),waitMs:55});
    assert.equal(result.ok,false);assert.match(result.reason,/deadline/);
    assert.ok(Date.now()-start<2000);assert.deepEqual(readdirSync(root),[]);
  }
});
test('diagnostic branch delivers geometry and phases without scheduling even one proof click',async()=>{
  const lane=new BrowserLane({profile:join(tmpdir(),'dummy'),account:'1',executablePath:'test'});
  lane.active=true;let called=0;lane._proof=async()=>{called++;};
  const rect={x:10,y:12,width:240,height:100};
  const frame={locator:()=>({count:async()=>1,boundingBox:async()=>rect})};
  lane._read=async()=>({at:new Date().toISOString(),status:'ready',canvas:true,frame,viewport:{width:1280,height:720,dpr:1},phase:'flying',values:['2.00','1.10']});
  const s=await lane.sample({checkOnly:'diagnostic'});
  assert.deepEqual(s.visual.rect,rect);assert.equal(s.phase,'flying');assert.equal(called,0);assert.deepEqual(s.rounds,[]);
});

test('visual check waits for operator confirmation and a fresh non-dark crop before starting',async t=>{
  const root=scratch(t),dir=join(root,'.private');mkdirSync(dir);writeFileSync(join(dir,'sentinel'),'keep');
  const events=[];let begin,worker;const time=()=>performance.now();
  t.after(()=>{if(worker)clearTimeout(worker);});
  const report=await checkTiming({...opts(root,async()=>({...packet(new Date().toISOString(),'A',0),visual:{}})),
    shapeCheck:true,durationMs:55,frameWaitMs:150,
    confirmVisible:async()=>{events.push('confirm');assert.deepEqual(readdirSync(root),['.private']);return true;},
    say:x=>{if(x.startsWith('Fresh game-area'))begin=time();},
    visual:({onShape,onFreshFrame})=>{
      events.push('worker');assert.equal(begin,undefined);
      onShape({at:Date.now(),shape:'dark'});assert.equal(begin,undefined);
      worker=setTimeout(()=>{onShape({at:Date.now(),shape:'other'});onFreshFrame();},26);
      const stop=()=>clearTimeout(worker);stop.update=()=>{};return stop;
    }});
  assert.deepEqual(events,['confirm','worker']);
  assert.ok(report.ok,report.reason);assert.ok(time()-begin>=50);
  assert.equal(readFileSync(join(dir,'sentinel'),'utf8'),'keep');
  const rows=readFileSync(join(root,'diagnostics',report.name),'utf8').trim().split('\n').map(JSON.parse);
  const c=rows.find(r=>r.event==='user_visible_confirmed'),a=rows.find(r=>r.event==='sample_window_begin'),b=rows.find(r=>r.event==='sample_window_end');
  assert.ok(a.ms-c.ms>=20&&b.ms-a.ms>=50);
});

test('visual check never starts sampling without confirmation or a readable crop',async t=>{
  for(const approved of [false,true]){
    const root=scratch(t);let workers=0;
    const report=await checkTiming({...opts(root,async()=>({...packet(new Date().toISOString(),'A',0),visual:{}})),
      shapeCheck:true,frameWaitMs:55,confirmVisible:async()=>approved,
      visual:({onShape})=>{workers++;onShape({at:Date.now(),shape:'dark'});const stop=()=>{};stop.update=()=>{};return stop;}});
    assert.equal(report.ok,false);assert.equal(workers,approved?1:0);
    if(!approved){assert.match(report.reason,/not confirmed/);assert.deepEqual(readdirSync(root),[]);}
    else{
      assert.match(report.reason,/did not start/);
      const rows=readFileSync(join(root,'diagnostics',report.name),'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(rows.some(r=>r.event==='sample_window_begin'),false);
    }
  }
});

test('visual check traces only same-window pairs and never opens proof or saves timestamps',async t=>{
  for(const invalidate of [false,true]){
    const root=scratch(t),dir=join(root,'.private');mkdirSync(dir);writeFileSync(join(dir,'sentinel'),'untouched');
    const report=await checkTiming({...opts(root,async()=>({...packet(new Date().toISOString(),'A',0),phase:'unknown',visual:{}})),
      shapeCheck:true,durationMs:100,frameWaitMs:240,confirmVisible:async()=>true,
      visual:({onShape,onCue,onDiagnosticEvent})=>{
        const worker=setTimeout(()=>{
          const now=Date.now();
          const frames=['waiting','waiting','waiting','flying','flying','other'];
          for(const [i,shape] of frames.entries()){
            if(i===5&&invalidate)onDiagnosticEvent('target_missing');
            const at=now-750+i*150;
            onShape({at,shape});
            onCue({at:new Date(at).toISOString(),phase:i===5?'ended':'unknown',method:'window'});
          }
        },15);
        const stop=()=>clearTimeout(worker);stop.update=()=>{};return stop;
      }});
    assert.equal(report.ok,true,report.reason);
    assert.equal(report.shapeStarts,1);
    assert.equal(report.shapePairs,invalidate?0:1);
    assert.equal(readFileSync(join(dir,'sentinel'),'utf8'),'untouched');
    const rows=readFileSync(join(root,'diagnostics',report.name),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(rows.filter(r=>r.event==='shape_flight_pair').length,invalidate?0:1);
    const summary=rows.find(r=>r.event==='visual_summary');
    assert.equal(summary.outcome,invalidate?'cues_unpaired':'visual_pair_seen');
    assert.equal(summary.shapeFrames,6);assert.equal(summary.closeCueFrames,1);
    assert.ok(rows.every(r=>!r.id&&!r.at&&!r.rounds&&r.event!=='timing_linked'&&r.event!=='transition'));
  }
});

test('shape check serializes game reads and target inspections and identifies the build',async t=>{
  const root=scratch(t);
  let active=false, targetChecked=false, targetPromise, sampleRuns=0, worker;
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const exclusive=async result=>{
    assert.equal(active,false,'two browser inspections overlapped');
    active=true;
    try{await wait(12);return result;}finally{active=false;}
  };
  const factory=()=>({open:async()=>{},close:async()=>{},sample:async()=>{
    sampleRuns++;
    return {...await exclusive(packet(new Date().toISOString(),'A',0)),at:new Date().toISOString(),visual:{}};
  },visualTarget:async()=>{
    const target=await exclusive({checked:true});targetChecked=true;return target;
  }});
  t.after(()=>clearTimeout(worker));
  const report=await checkTiming({...opts(root,null),factory,shapeCheck:true,durationMs:100,frameWaitMs:200,
    confirmVisible:async()=>true,visual:({visualTarget,onShape})=>{
      targetPromise=visualTarget();
      worker=setTimeout(()=>onShape({at:Date.now(),shape:'flying'}),30);
      const stop=()=>clearTimeout(worker);stop.update=()=>{};return stop;
    }});
  assert.equal(report.ok,true,report.reason);
  assert.deepEqual(await targetPromise,{checked:true});
  assert.ok(targetChecked&&sampleRuns>2);
  const events=readFileSync(join(root,'diagnostics',report.name),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(r=>r.event==='view_check_build').length,1);
});


test('Windows verification returns an explicit verdict for each stage without implying official proof',()=>{
  const summary={ok:true,shapeFrames:8,shapeStarts:1,closeCueFrames:1,shapePairs:0};
  for(const [overrides,outcome,label] of [
    [{ok:false},'incomplete','INCOMPLETE:'],
    [{shapeFrames:0},'no_shape_frames','FAIL:'],
    [{shapeStarts:0,closeCueFrames:0},'no_boundary_cues','FAIL:'],
    [{shapeStarts:0},'no_start_cue','FAIL:'],
    [{closeCueFrames:0},'no_close_cue','FAIL:'],
    [{},'cues_unpaired','FAIL:'],
    [{shapePairs:1},'visual_pair_seen','PASS:']
  ]){
    const [code,text]=verificationResult({...summary,...overrides});
    assert.equal(code,outcome);assert.ok(text.startsWith(label));
    if(label==='PASS:')assert.match(text,/No official round timestamps saved/);
  }
});
