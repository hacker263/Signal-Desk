// No web requests, page screenshots, monitor capture, disk frames or OCR text.
// The caller retains exclusive control of the browser and revokes its permit.
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join,resolve,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdtemp,readFile,lstat,rm,rmdir} from 'node:fs/promises';
import {createInterface} from 'node:readline';

const exec=promisify(execFile);
const source=fileURLToPath(new URL('../tools/visual.cs',import.meta.url));
const lifetime=2000;
const phases=/^cue (\d{13}) (waiting|flying|ended|unknown)(?: ([1-9]\d{0,8}\.\d{2}))?$/;
const fixtures=/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/provider$/;
const gameHosts=new Set(['https://www.betway.co.za','https://betway.co.za']);
const maxBytes=640*320;

export async function buildVisual() {
  if(process.platform!=='win32')throw Error('Windows OCR is unavailable');
  const root=process.env.SystemRoot;
  const fx=join(root,'Microsoft.NET','Framework64','v4.0.30319');
  const dir=await mkdtemp(join(tmpdir(),'FlightDeck-OCR-'));
  const exe=join(dir,'visual.exe');
  const cleanup=async()=>{
    await rm(exe,{force:true,maxRetries:2}).catch(()=>{});
    await rmdir(dir).catch(()=>{});
  };
  try {
    const args=['/nologo','/target:exe','/optimize+','/unsafe','/platform:x64','/out:'+exe,
      ...['System.Runtime.WindowsRuntime','System.Runtime.InteropServices.WindowsRuntime','System.Drawing','System.Windows.Forms','System.Management','System.Runtime']
        .map(name=>'/r:'+join(fx,name+'.dll')),
      ...['Foundation','Graphics','Media','Storage','Globalization','System']
        .map(name=>'/r:'+join(root,'System32','WinMetadata','Windows.'+name+'.winmd')),source];
    await exec(join(fx,'csc.exe'),args,{cwd:dir,windowsHide:true,timeout:18000,maxBuffer:16384});
    return {exe,cleanup};
  } catch {
    await cleanup(); throw Error('Windows visual helper could not compile');
  }
}

// Validate both CSS-space bounds and the device pixel ratio. A bad viewport
// cannot become a default rectangle. A resize invalidates in-flight work.
export function geometry(v) {
  if(!v?.rect||!v?.viewport)return null;
  const {x,y,width:w,height:h}=v.rect;
  const {width:vw,height:vh,dpr}=v.viewport;
  const values=[x,y,w,h,vw,vh,dpr];
  if(!values.every(Number.isFinite)||x<0||y<0||w<150||h<80||x+w>vw||y+h>vh||
     dpr<0.5||dpr>5||vw*dpr>8192||vh*dpr>4320)return null;
  return values;
}

export function parseCue(line,now,last,permitAt) {
  const m=phases.exec(line);
  if(!m)return null;
  const at=Number(m[1]);
  if(at<=last||at<permitAt-250||at>now||now-at>600||now-permitAt>lifetime||now<permitAt)return null;
  if(m[3]&&m[2]!=='ended')return null;
  return {at:new Date(at).toISOString(),phase:m[2],...(m[3]?{liveFinal:m[3]}:{})};
}

async function profileKind(profile) {
  if(typeof profile!=='string'||!isAbsolute(profile)||resolve(profile)!==profile)return null;
  const dir=await lstat(profile);
  if(!dir.isDirectory()||dir.isSymbolicLink())return null;
  const path=join(profile,'.flight-recorder-account'),file=await lstat(path);
  if(!file.isFile()||file.isSymbolicLink()||file.size>80)return null;
  return /^flight-recorder:(live|fixture):[1-9]\d{0,4}$/.exec(await readFile(path,'utf8'))?.[1]??null;
}

function checkTarget(target,kind) {
  try {
    const {frame,canvas}=target;
    if(!canvas||frame.isDetached())return false;
    const host=new URL(frame.page().url()),game=new URL(frame.url());
    if(host.username||host.password||game.username||game.password)return false;
    if(kind==='fixture')return fixtures.test(game.href)&&host.href===game.origin+'/game';
    return kind==='live'&&gameHosts.has(host.origin)&&
      host.pathname.replace(/\/$/,'')==='/lobby/casino-games/game/aviator'&&
      game.origin==='https://aviator-next.spribegaming.com';
  } catch {return false;}
}

// Called by Playwright on exactly the operator's trusted frame canvas. Copy
// from the canvas into a separate off-DOM surface. Never call getContext on
// the game element, draw over the game, or try to read a tainted canvas.
export function readCrop(el,expected) {
  const reject=reason=>expected.diagnostics?{rejected:reason}:null;
  if(location.href!==expected.url||!el?.isConnected||el.tagName!=='CANVAS'||el.ownerDocument!==document)
    return reject('canvas_source');
  // A mounted but hidden History panel is not an overlay. Continue to fail
  // closed for actual dialogs, sign-in controls and any canvas hit obstruction.
  const fairness=[...document.querySelectorAll('app-fairness')];
  if(el.closest('form,.bet-controls,.bet-list-item,.payouts-block,[hidden],[aria-hidden=true]')||
     document.querySelector('dialog[open],[aria-modal=true],input[type=password]')||
     fairness.some(panel=>panel.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false))
    return reject('canvas_overlay');
  if(!el.checkVisibility?.({opacityProperty:true,visibilityProperty:true}))return reject('canvas_hidden');
  const r=el.getBoundingClientRect();
  if(Math.abs(r.width-expected.width)>1||Math.abs(r.height-expected.height)>1||r.left<0||r.top<0||
     r.right>innerWidth||r.bottom>innerHeight||el.width<150||el.height<80||el.width>8192||el.height>4320)return reject('canvas_geometry');
  for(const x of [0.1,0.5,0.9])for(const y of [0.2,0.5,0.8])
    if(document.elementFromPoint(r.left+x*r.width,r.top+y*r.height)!==el)return reject('canvas_overlap');
  const sw=el.width*0.82, sh=el.height*0.64, ratio=Math.min(1,640/sw,320/sh);
  const width=Math.floor(sw*ratio),height=Math.floor(sh*ratio);
  if(width<80||height<36)return reject('canvas_geometry');
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  try {
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx)return reject('canvas_context');
    const at=Date.now();
    ctx.drawImage(el,el.width*0.09,el.height*0.18,sw,sh,0,0,width,height);
    const pixels=ctx.getImageData(0,0,width,height).data, gray=new Uint8Array(width*height);
    let red=0,white=0;
    for(let i=0,j=0;i<pixels.length;i+=4,j++) {
      const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
      if(pixels[i+3]<128)continue;
      if(r>150&&g<105&&b<140)red++;
      if(r>185&&g>185&&b>185)white++;
      gray[j]=Math.max(r,g,b);
    }
    pixels.fill(0);
    if(white<60&&red<60){gray.fill(0);return {at,blank:true};}
    let raw='';
    for(let start=0;start<gray.length;start+=8192)
      raw+=String.fromCharCode(...gray.subarray(start,start+8192));
    gray.fill(0);
    return {at,width,height,red:red>white/4||white<60,bytes:btoa(raw)};
  } catch(error) {
    return error?.name==='SecurityError'?{unavailable:true}:reject('canvas_context');
  } finally {canvas.width=0;canvas.height=0;}
}

// Window capture uses CSS coordinates in the main page. Raw canvas checks
// run in the provider frame and must use that frame's own measured dimensions.
export function canvasReadGeometry(target,topLevel) {
  const local=target?.local;
  if(local&&[local.width,local.height].every(Number.isFinite)&&local.width>=150&&local.height>=80&&local.width<=8192&&local.height<=4320)
    return {width:local.width,height:local.height};
  if(local)return null;
  return {width:topLevel[2],height:topLevel[3]};
}
const canvasReasons=new Set(['canvas_source','canvas_overlay','canvas_hidden','canvas_geometry','canvas_overlap','canvas_context']);
const nativeReasons={
  'unavailable graphics':'capture_graphics','unavailable profile':'capture_profile','unavailable window':'capture_window',
  'unavailable window enumeration':'capture_window_enumeration','unavailable window missing':'capture_window_missing',
  'unavailable window hidden':'capture_window_hidden','unavailable window ambiguous':'capture_window_ambiguous',
  'unavailable window minimized':'capture_window_minimized',
  'unavailable size':'capture_size','unavailable item':'capture_item','unavailable device':'capture_device',
  'unavailable pool':'capture_pool','unavailable session':'capture_session','unavailable access':'capture_access'
};
// A Windows driver timestamp is used for UI freshness only, never as a timing cue.
export function freshFrameAt(at,previous,now){
  return Number.isSafeInteger(at)&&at>0&&Number.isFinite(now)&&at<=now&&now-at<=650&&at>previous;
}
export function sameNativeGeometry(approved,visual){
  const current=geometry(visual);
  return !!current&&current.every((v,i)=>Math.abs(v-approved[i])<=(i===6?0.01:0.5));
}
export function allowsNativeFrame(at,now,permitAt,revokedAt=-Infinity){
  return Number.isSafeInteger(at)&&permitAt!==null&&now>=permitAt&&now-permitAt<=lifetime&&at>revokedAt;
}

export function startVisual({preview=false,official=false,onShape,profile,rect,viewport,visualTarget,targetBusy,onCue,onStatus,onDiagnostic,onDiagnosticEvent,onFreshFrame}) {
  let permit,stopped=false,helper,worker,channel,mode,kind,timer,generation=0;
  let last=-1,lastStatus='',pending=null,reading=false,ready=false,launched=0,lastReply=0;
  let choosing=false,retries=0,recovery=false,action,expired=false,closedResolve,lastFrameAt=0,nativePermitAt=null,revokedAt=-Infinity;
  const closed=new Promise(resolve=>closedResolve=resolve);
  const diagnosticAt=new Map();
  function diagnostic(reason,phase){
    onDiagnosticEvent?.(reason);
    const now=Date.now(),key=mode+':'+reason+':'+(phase??'');
    if(now-(diagnosticAt.get(key)??-Infinity)<900)return;
    diagnosticAt.set(key,now);
    onDiagnostic?.({reason,source:mode,phase});
  }
  const revokeNative=()=>{nativePermitAt=null;revokedAt=Date.now();};
  const canUseFrame=(at,now)=>mode!=='window'||allowsNativeFrame(at,now,nativePermitAt,revokedAt);
  function publishFrame(at,now=Date.now()){
    if(!ready||recovery||!valid(now)||!canUseFrame(at,now)||!freshFrameAt(at,lastFrameAt,now))return;
    lastFrameAt=at;
    onFreshFrame?.({at:new Date(at).toISOString()});
  }
  function status(ok,reason) {
    if(stopped||lastStatus===reason)return;
    lastStatus=reason;
    onStatus?.({ok,reason});
  }
  function valid(now=Date.now()) {
    return !!permit&&now>=permit.at&&now-permit.at<=lifetime&&!stopped;
  }
  function halt() {
    if(stopped)return closed;
    stopped=true;permit=null;nativePermitAt=null;generation++;
    clearInterval(timer);channel?.close();
    if(worker) {
      worker.stdin.end('q\n');
      const target=worker;
      const kill=setTimeout(()=>{if(target.exitCode===null)target.kill();},1200);
      kill.unref();
      target.once('close',()=>clearTimeout(kill));
    } else if(!action)finish();
    return closed;
  }
  function finish() {
    clearInterval(timer);
    const cleanup=helper?.cleanup();
    Promise.resolve(cleanup).finally(closedResolve);
  }
  function fail(reason) {status(false,reason);halt();}
  function write(line) {
    if(!worker||worker.stdin.destroyed||worker.stdin.writableEnded||worker.stdin.writableNeedDrain)return false;
    worker.stdin.write(line+'\n');return true;
  }
  async function sendPermit() {
    if(!ready||mode!=='window'||!valid()||reading||targetBusy?.())return;
    reading=true;
    const token=generation, permission=permit;
    try {
      const target=await visualTarget();
      if(!valid()||generation!==token||Date.now()-permission.at>lifetime){diagnostic('permit_expired');return;}
      if(!target){
        if(targetBusy?.())diagnostic('target_busy');
        else {revokeNative();diagnostic('target_missing');status(false,'Cannot verify the current game window.');}
        return;
      }
      if(!checkTarget(target,kind)){diagnostic('invalid_target');fail('Visual source did not match the dedicated game.');return;}
      if(!sameNativeGeometry(permission.values,target.visual)){
        revokeNative();diagnostic('capture_geometry_changed');status(false,'Game view changed. Waiting for fresh visual timing.');
        return;
      }
      const sent=write([permission.at,...permission.values].join(' '));
      if(sent)nativePermitAt=permission.at;
      diagnostic(sent?'permit_sent':'queue_busy');
    } catch { if(valid()&&generation===token){revokeNative();diagnostic('target_check_failed');status(false,'Cannot verify the current game window.');} }
    finally {reading=false;}
  }
  function update(v) {
    if(stopped)return;
    const values=geometry(v);
    if(!values) {
      if(permit){diagnostic('capture_geometry_changed');generation++;permit=null;revokeNative();if(mode==='window'&&ready)write('s');}
      return;
    }
    const key=values.join(' ');
    if(permit?.key!==key) {
      generation++;
      if(permit){revokeNative();diagnostic('capture_geometry_changed');}
      if(permit&&mode==='window'&&ready){
        // Re-check the dedicated HWND against the new approved viewport.
        recovery=true;write('q');
      }
    }
    permit={values,key,at:Date.now()};
    expired=false;
    void sendPermit();
  }
  halt.update=update;halt.closed=closed;
  update({rect,viewport});
  function result(line) {
    if(stopped)return;
    if(mode==='window' && line==='diag picker_open'){
      choosing=true;launched=Date.now();diagnostic('capture_window_ambiguous');diagnostic('picker_open');
      status(false,'Choose the dedicated game window in the Flight Deck picker.');return;
    }
    if(mode==='window' && line==='diag picker_confirmed'){
      choosing=false;launched=Date.now();diagnostic('picker_confirmed');return;
    }
    if(line==='unavailable selection'){
      diagnostic('picker_cancelled');fail('No window confirmed. Restore the game and restart this lane.');return;
    }
    const shape=line.match(/^shape (\d{13}) (waiting|dark|flying|other)$/);
    if(shape){
      const at=Number(shape[1]),now=Date.now();
      if(typeof onShape==='function'&&mode==='window'&&ready&&!recovery&&valid(now)&&canUseFrame(at,now)&&at<=now&&now-at<=750&&at>=permit.at-250)
        onShape({at,shape:shape[2]});
      return;
    }
    const nativeFrame=line.match(/^diag frame_accepted (\d{13})$/);
    if(nativeFrame){
      if(mode==='window'){diagnostic('frame_accepted');publishFrame(Number(nativeFrame[1]));}
      return;
    }
    const stage=line.match(/^diag (await_permit|capture_started|no_frame|frame_size_changed|frame_stale|ocr_complete|permit_expired|window_changed|shape_layout_wide|shape_layout_standard)$/);
    if(stage){
      diagnostic(stage[1]);
      if(['window_changed','frame_size_changed','permit_expired'].includes(stage[1])){recovery=true;revokeNative();}
      return;
    }
    if(line==='ready '+mode) {
      diagnostic('worker_ready');ready=true;lastReply=Date.now();void sendPermit();
      status(false,mode==='window'?'Waiting for a fresh window cue':'Window capture unavailable. Checking the game canvas.');
      return;
    }
    if(line.startsWith('unavailable ')) {
      diagnostic(line==='unavailable ocr'?'ocr_unavailable':Object.hasOwn(nativeReasons,line)?nativeReasons[line]:'capture_unavailable');
      if(mode==='window'&&!ready&&line!=='unavailable ocr'&&line!=='unavailable access')return; // independent, origin-clean canvas path
      fail(line==='unavailable ocr'?'English Windows OCR is unavailable.':
        line==='unavailable access'?'Windows denied access to visual capture.':'Visual reader unavailable. Timing may be unknown.');
      return;
    }
    if(!ready||recovery||!phases.test(line))return;
    const now=Date.now();
    lastReply=now;
    const wait=pending;
    pending=null;
    if(!valid(now)||!canUseFrame(Number(line.split(' ')[1]),now))return;
    if(mode==='canvas'&&(!wait||wait.generation!==generation||wait.at!==Number(line.split(' ')[1])))return;
    const cue=parseCue(line,now,last,mode==='canvas'?wait.permitAt:permit.at);
    if(!cue){diagnostic('cue_rejected');return;}
    diagnostic('cue_parsed',cue.phase);
    last=Date.parse(cue.at);
    if(cue.phase==='unknown')status(false,'Rendered timing cue is unclear.');
    else status(true,mode==='window'?'Game window OCR':'Game canvas OCR');
    onCue?.({...cue,method:mode});
  }
  async function read() {
    if(reading||!valid()||pending||!ready||mode!=='canvas')return;
    reading=true;
    const token=generation, permission=permit;
    try {
      const target=await visualTarget();
      if(!target){diagnostic('target_missing');return;}
      if(token!==generation||!valid()){diagnostic('permit_expired');return;}
      if(!checkTarget(target,kind)){diagnostic('invalid_target');fail('Visual source did not match the dedicated game.');return;}
      const dims=canvasReadGeometry(target,permission.values);
      if(!dims){diagnostic('canvas_geometry');return;}
      diagnostic('canvas_read');
      const data=await target.canvas.evaluate(readCrop,{url:target.frame.url(),...dims,diagnostics:true},{timeout:450});
      if(!valid()||token!==generation||!data||!checkTarget(target,kind)){diagnostic('canvas_rejected');return;}
      if(data.rejected){diagnostic(canvasReasons.has(data.rejected)?data.rejected:'canvas_rejected');return;}
      if(data.unavailable){diagnostic('canvas_protected');fail('The game canvas is protected. Visual timing is unavailable.');return;}
      const {at,width,height,red,bytes}=data;
      if(!Number.isSafeInteger(at)||at<=last||at<permission.at||at>Date.now()||Date.now()-at>500)return;
      if(data.blank) {
        diagnostic('canvas_blank');last=at;lastReply=Date.now();
        status(false,'Game canvas is blank or unreadable.');
        onCue?.({at:new Date(at).toISOString(),phase:'unknown',method:'canvas'});
        return;
      }
      if(!Number.isInteger(width)||!Number.isInteger(height)||width<80||height<36||width>640||height>320||
         typeof red!=='boolean'||typeof bytes!=='string'||bytes.length>4*Math.ceil(maxBytes/3)||
         !/^[a-zA-Z0-9+/]+={0,2}$/.test(bytes)||Buffer.byteLength(bytes,'base64')!==width*height)return;
      publishFrame(at);
      if(write([at,width,height,red?1:0,bytes].join(' ')))pending={at,generation:token,permitAt:permission.at};
    } catch { if(valid())status(false,'Rendered canvas changed. Waiting for a fresh cue.'); }
    finally { reading=false; }
  }
  function tick() {
    const now=Date.now();
    if(!ready)diagnostic('worker_not_ready');
    if(!ready&&now-launched>(choosing?33500:9000)){fail('Windows OCR did not start in time.');return;}
    if(!valid(now)) {
      if(!expired){expired=true;generation++;revokeNative();if(mode==='window'&&ready)write('s');}
      diagnostic('permit_expired');status(false,'Visual permit expired. Waiting for a trusted game view.');return;
    }
    if(!ready)return;
    if(pending&&now-pending.at>3500){fail('Windows OCR took too long.');return;}
    if(now-lastReply>2250){diagnostic('no_reply');status(false,'No fresh game pixels. Timing may be unknown.');}
    if(mode==='canvas')void read();else void sendPermit();
  }
  function launch(method) {
    if(stopped){finish();return;}
    mode=method;choosing=false;recovery=false;ready=false;nativePermitAt=null;launched=Date.now();lastReply=launched;
    const args=method==='window'?[official?'official':typeof onShape==='function'?'shape':preview?'preview':'window',profile,...permit.values.slice(4).map(String)]:['canvas'];
    const child=worker=spawn(helper.exe,args,{windowsHide:true,stdio:['pipe','pipe','ignore']});
    child.stdin.on('error',()=>{});
    channel=createInterface({input:child.stdout,crlfDelay:Infinity});
    channel.on('line',result);
    child.once('error',()=>fail('Windows visual reader could not start.'));
    child.once('close',()=>{
      worker=null;channel.close();clearInterval(timer);
      if(!stopped)diagnostic('worker_closed');
      if(!stopped&&mode==='window'&&ready&&recovery&&valid()&&retries++<3){
        generation++;ready=false;
        diagnostic('window_recheck');status(false,'Window changed. Confirm the restored game if prompted.');
        launch('window');return;
      }
      if(!stopped&&mode==='window'&&!ready&&!choosing){launch('canvas');return;}
      if(!stopped){status(false,'Visual reader closed. Timing may be unknown.');stopped=true;}
      finish();
    });
    timer=setInterval(tick,160);timer.unref();
  }
  action=(async()=>{
    try {
      if(!permit||typeof visualTarget!=='function'||!(kind=await profileKind(profile))) {
        fail('Visual reader requires a designated profile and a valid canvas.');return;
      }
      if(stopped)return;
      helper=await buildVisual();
      if(stopped)return;
      // Fixtures intentionally exercise the origin-clean canvas path. They
      // cannot instruct the helper to capture an arbitrary native window.
      launch(kind==='fixture'?'canvas':'window');
    } catch {diagnostic('runtime_exception');fail('Visual timing unavailable. Check the local compiler and Windows OCR.');}
    finally {action=null;if(stopped&&!worker)finish();}
  })();
  return halt;
}
