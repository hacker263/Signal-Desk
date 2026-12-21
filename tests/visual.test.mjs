import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as sleep} from 'node:timers/promises';
import {allowsNativeFrame,sameNativeGeometry,buildVisual,geometry,parseCue,readCrop,startVisual,canvasReadGeometry} from '../src/visual.mjs';

const exec=promisify(execFile);
const allowed={rect:{x:30,y:40,width:710,height:400},viewport:{width:960,height:750,dpr:1}};
const onWindows={skip:process.platform!=='win32'?'Windows-only OCR checks':false,timeout:60000};
const fixtureUrl='http://127.0.0.1:41012/provider';

test('visual geometry refuses invalid or partial surfaces before capture',()=>{
  assert.deepEqual(geometry(allowed),[30,40,710,400,960,750,1]);
  for(const change of [{x:-1},{y:-1},{height:20},{width:931},{height:711},{x:NaN},{width:'400'}])
    assert.equal(geometry({...allowed,rect:{...allowed.rect,...change}}),null);
  for(const dpr of [0,6,Infinity,'1',NaN,undefined])
    assert.equal(geometry({...allowed,viewport:{...allowed.viewport,dpr}}),null);
  assert.equal(geometry(null),null);
});

test('timing bridge rejects late, duplicate, expired, future and unknown protocol data',()=>{
  const now=1797685200500, at=now-100;
  const cue='cue '+at+' flying';
  assert.deepEqual(parseCue(cue,now,at-1,now-200),{phase:'flying',at:new Date(at).toISOString()});
  assert.equal(parseCue(cue,now,at,now-200),null);
  assert.equal(parseCue(cue,now,at-1,now-2300),null);
  assert.equal(parseCue(cue,now,at-1,now+1),null);
  assert.equal(parseCue(cue,now+720,at-1,now-300),null);
  assert.equal(parseCue(cue,at-1,at-2,now-301),null);
  assert.equal(parseCue(cue+' extra',now,at-1,now-200),null);
  assert.equal(parseCue('cue '+at+' 1.23',now,at-1,now-200),null);
  assert.equal(parseCue('cue '+at+' unknown',now,at-1,now-200).phase,'unknown');
});

test('detached-surface reader refuses a covered, tainted or changed canvas and never modifies the game',()=>{
  // Minimal DOM stand-in supplies pixels only, without touching a real browser.
  const run=new Function('location','document','innerWidth','innerHeight','el','expected',
    'return ('+readCrop.toString()+')(el,expected);');
  let covered=false,tainted=false,draws=0;
  const el={isConnected:true,tagName:'CANVAS',closest:()=>null,checkVisibility:()=>true,
    width:710,height:400,getBoundingClientRect:()=>({width:710,height:400,left:30,top:40,right:740,bottom:440})};
  const document=el.ownerDocument={
    querySelector:()=>null,querySelectorAll:()=>[],elementFromPoint:()=>covered?{}:el,
    createElement:name=>{
      assert.equal(name,'canvas');
      return {getContext:()=>({
        drawImage:input=>{assert.equal(input,el);draws++;},
        getImageData:(x,y,w,h)=>{
          if(tainted)throw Object.assign(Error('no pixels'),{name:'SecurityError'});
          return {data:new Uint8ClampedArray(w*h*4).fill(255)};
        }
      })};
    }
  };
  const read=(url=fixtureUrl)=>run({href:url},document,960,750,el,{url:fixtureUrl,width:710,height:400});
  assert.equal(read('https://example.invalid'),null);
  covered=true;
  assert.equal(read(),null);assert.equal(draws,0);
  covered=false;tainted=true;
  assert.deepEqual(read(),{unavailable:true});assert.equal(draws,1);
  tainted=false;
  const result=read();
  assert.equal(result.red,false);assert.equal(result.height,256);assert.equal(result.width,582);
  assert.equal(Buffer.byteLength(result.bytes,'base64'),result.width*result.height);
  assert.equal(el.width,710);assert.equal(el.height,400);
});

test('scaled iframe raw canvas uses frame-local size without relaxing hit testing',()=>{
  const target={local:{width:710,height:400}},screenBox=[30,40,639,360,960,750,1];
  const dims=canvasReadGeometry(target,screenBox);
  assert.deepEqual(dims,{width:710,height:400});
  assert.deepEqual(canvasReadGeometry({},screenBox),{width:639,height:360});
  assert.equal(canvasReadGeometry({local:{width:9,height:400}},screenBox),null);
  const run=new Function('location','document','innerWidth','innerHeight','el','expected',
    'return ('+readCrop.toString()+')(el,expected);');
  let obstruction=true,panelVisible=false;
  const el={isConnected:true,tagName:'CANVAS',closest:()=>null,checkVisibility:()=>true,
    width:710,height:400,getBoundingClientRect:()=>({width:710,height:400,left:30,top:40,right:740,bottom:440})};
  const document=el.ownerDocument={querySelector:()=>null,querySelectorAll:()=>[{checkVisibility:()=>panelVisible}],
    elementFromPoint:()=>obstruction?{}:el,createElement:()=>({
    getContext:()=>({drawImage:()=>{},getImageData:(x,y,w,h)=>({data:new Uint8ClampedArray(w*h*4).fill(255)})})
  })};
  const check=expected=>run({href:fixtureUrl},document,960,750,el,{url:fixtureUrl,diagnostics:true,...expected});
  assert.deepEqual(check({width:639,height:360}),{rejected:'canvas_geometry'});
  assert.deepEqual(check(dims),{rejected:'canvas_overlap'});
  obstruction=false;assert.ok(check(dims).bytes);
  panelVisible=true;assert.deepEqual(check(dims),{rejected:'canvas_overlay'});
});

test('profile lacking ownership marker never starts a visual reader',async t=>{
  const profile=await mkdtemp(join(tmpdir(),'Viator-private-test-'));
  t.after(()=>rm(profile,{recursive:true,force:true}));
  const statuses=[];
  let called=false;
  const stop=startVisual({profile,...allowed,visualTarget:async()=>{called=true;},onStatus:s=>statuses.push(s)});
  await stop.closed;
  assert.equal(called,false);assert.equal(statuses.at(-1).ok,false);
  assert.equal(statuses.at(-1).reason.includes(profile),false);
});

test('Windows local OCR synthetic cue matrix and native availability probe',onWindows,async t=>{
  const helper=await buildVisual();t.after(helper.cleanup);
  const options={timeout:15000,maxBuffer:4096,windowsHide:true};
  const selection=await exec(helper.exe,['window-selection-selftest'],options);
  assert.equal(selection.stdout.trim(),'window selection pass');
  const profile=await exec(helper.exe,['profile-selftest'],options);
  assert.equal(profile.stdout.trim(),'profile argv pass');
  const probe=await exec(helper.exe,['probe'],options).catch(e=>({stdout:e.stdout}));
  assert.match(probe.stdout.trim(),/^(supported|unavailable (?:access|graphics|runtime))$/);
  t.diagnostic('Windows Graphics Capture support probe: '+probe.stdout.trim());
  const report=await exec(helper.exe,['selftest'],options).catch(e=>({stdout:e.stdout}));
  if(report.stdout.trim()==='unavailable ocr')return t.skip('Windows English OCR unavailable');
  const matches=report.stdout.trim().split(/\r?\n/).map(line=>/^fixture (\d) (waiting|flying|ended|unknown) (\d+)$/.exec(line));
  assert.ok(matches.every(Boolean));
  t.diagnostic('OCR fixture duration per frame (ms): '+matches.map(m=>m[3]).join(', '));
  assert.deepEqual(matches.map(m=>m[2]),['waiting','flying','ended','unknown','unknown','flying','flying','flying']);
});

test('Windows native focus reads small explicit boundaries but not numbers or lookalike phrases',onWindows,async t=>{
  const helper=await buildVisual();t.after(helper.cleanup);
  const result=await exec(helper.exe,['small-boundary-selftest'],{timeout:15000,maxBuffer:4096,windowsHide:true}).catch(e=>({stdout:e.stdout}));
  if(result.stdout.trim()==='unavailable ocr')return t.skip('Windows English OCR unavailable');
  assert.deepEqual(result.stdout.trim().split(/\r?\n/),[
    'small 0 ended','small 1 waiting','small 2 unknown','small 3 waiting','small 4 unknown'
  ]);
});

test('Windows fixture bridge sends grayscale pixels to OCR once at a time and revokes on wrong frame',onWindows,async t=>{
  const profile=await mkdtemp(join(tmpdir(),'Viator-OCR-fixture-'));
  t.after(()=>rm(profile,{recursive:true,force:true}));
  await writeFile(join(profile,'.flight-recorder-account'),'flight-recorder:fixture:1');
  let wrong=false,active=0,peak=0,calls=0;
  const blank=Buffer.alloc(320*100).toString('base64');
  const frame={page:()=>({url:()=>fixtureUrl.replace('/provider','/game')}),isDetached:()=>false,
    url:()=>wrong?'https://example.invalid/':fixtureUrl};
  const canvas={evaluate:async()=>{
    calls++;active++;peak=Math.max(peak,active);await sleep(180);active--;
    return {at:Date.now(),width:320,height:100,red:true,bytes:blank};
  }};
  const cues=[],statuses=[];
  const stop=startVisual({...allowed,profile,visualTarget:async()=>({frame,canvas}),
    onCue:c=>{cues.push(c);wrong=true;},onStatus:x=>statuses.push(x)});
  const refresh=setInterval(()=>stop.update(allowed),500);
  const timeout=setTimeout(()=>stop(),25000);
  try {await stop.closed;}
  finally {clearTimeout(timeout);clearInterval(refresh);await stop();}
  if(statuses.some(s=>s.reason==='English Windows OCR is unavailable.'))return t.skip('Windows English OCR unavailable');
  assert.equal(peak,1);assert.equal(calls,1);assert.equal(cues.length,1);
  assert.deepEqual(Object.keys(cues[0]).sort(),['at','method','phase']);
  assert.equal(cues[0].phase,'unknown');assert.equal(cues[0].method,'canvas');
  assert.match(statuses.at(-1).reason,/did not match/);
  assert.ok(!JSON.stringify(statuses).includes('example.invalid'));
});


test('a fresh authorization does not resurrect Windows frames captured before revocation',()=>{
  const t=1797685200000;
  assert.equal(allowsNativeFrame(t+180,t+220,t+200,t+190),false);
  assert.equal(allowsNativeFrame(t+190,t+220,t+200,t+190),false);
  assert.equal(allowsNativeFrame(t+205,t+220,t+200,t+190),true);
  assert.equal(allowsNativeFrame(t+205,t+220,null,t+190),false);
  assert.equal(allowsNativeFrame(t+2201,t+2201,t+200,t+190),false);
});


test('native authorization refuses a moved stage, missing bounds, or new DPI',()=>{
  const original=geometry(allowed);
  assert.equal(sameNativeGeometry(original,allowed),true);
  assert.equal(sameNativeGeometry(original,{...allowed,rect:{...allowed.rect,y:45}}),false);
  assert.equal(sameNativeGeometry(original,{...allowed,rect:null}),false);
  assert.equal(sameNativeGeometry(original,{...allowed,viewport:{...allowed.viewport,dpr:1.25}}),false);
});
