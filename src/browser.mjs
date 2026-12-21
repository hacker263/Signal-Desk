import { existsSync } from 'node:fs';
import { mkdir, readdir, lstat, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { inspectRendered } from './browser-dom.mjs';

export const GAME_URL = 'https://www.betway.co.za/lobby/casino-games/game/aviator';
const GAME_PATH = new URL(GAME_URL).pathname;
const HOSTS = new Set(['https://www.betway.co.za','https://betway.co.za']);
const PROVIDERS = new Set(['https://aviator-next.spribegaming.com']);
const WRAPPERS = new Set(['https://launch.spribegaming.com','https://aviaport.spribegaming.com']);
const utc = () => new Date().toISOString();

export function findBrowser() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  for (const suffix of ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']) {
    for (const root of roots) {
      const path = join(root,suffix);
      if (existsSync(path)) return path;
    }
  }
  throw Error('Windows Chrome or Edge was not found');
}

export function trustedPage(url, fixtureUrl) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password) return false;
  return fixtureUrl ? u.href === fixtureUrl : u.protocol === 'https:' && HOSTS.has(u.origin);
}

export function trustedProvider(url, fixtureUrl) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password) return false;
  return fixtureUrl ? u.href === new URL('/provider',fixtureUrl).href : u.protocol === 'https:' && PROVIDERS.has(u.origin);
}

async function ownProfile(path, marker) {
  // Decline familiar personal-profile roots and any linked ancestor. Never
  // repurpose an existing user-data tree, even if a subfolder is empty.
  for (let dir=dirname(path); dir!==dirname(dir); dir=dirname(dir)) {
    const info=await lstat(dir).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
    if (info && (!info.isDirectory() || info.isSymbolicLink() ||
      existsSync(join(dir,'.flight-recorder-account')) || existsSync(join(dir,'Local State')))) throw Error();
  }
  if (/[\\/](?:chrome|chromium|edge|brave-browser)[\\/]user data(?:[\\/]|$)/i.test(path)) throw Error();
  await mkdir(path, {recursive:true, mode:0o700});
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error();
  const file = join(path,'.flight-recorder-account');
  if (!(await readdir(path)).length) await writeFile(file,marker,{flag:'wx',mode:0o600});
  const id = await lstat(file);
  if (!id.isFile() || id.size > 100 || id.isSymbolicLink() || await readFile(file,'utf8') !== marker) throw Error();
}

export async function renderedFrame(frame, page, fixtureUrl) {
  let depth = 0;
  for (let current = frame; current !== page.mainFrame(); current = current.parentFrame()) {
    if (!current || ++depth > 5 || current.isDetached()) return false;
    if (current !== frame) {
      const u = new URL(current.url());
      if (fixtureUrl || u.protocol !== 'https:' || u.username || u.password || (!HOSTS.has(u.origin) && !WRAPPERS.has(u.origin))) return false;
    }
    const el = await current.frameElement();
    try {
      if (!await el.evaluate(e => {
        if (!e.isConnected || e.closest('[hidden],[aria-hidden=true]') ||
            !e.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
        const r = e.getBoundingClientRect();
        const l = Math.max(0,r.left), t = Math.max(0,r.top);
        const w = Math.min(innerWidth,r.right)-l, h = Math.min(innerHeight,r.bottom)-t;
        return w > 70 && h > 40 && document.elementFromPoint(l+w/2,t+h/2) === e;
      })) return false;
    } finally { await el.dispose(); }
  }
  return depth > 0;
}

function shiftCount(prev, next) {
  if (!prev || prev.length < 5) return null;
  const offsets = [];
  for (let n=0; n<=next.length-5; n++) {
    const overlap = prev.slice(0,next.length-n);
    if (new Set(overlap).size >= 4 && overlap.every((value,i) => value === next[i+n])) offsets.push(n);
  }
  return offsets.length === 1 ? offsets[0] : null;
}

const empty = (status,reason) => ({at:utc(),status,reason,phase:'unknown',window:[],rounds:[],observations:[]});
const changed = (a,b) => a.id !== b.id || a.value !== b.value || a.cardTime !== b.cardTime;

export class BrowserLane {
  constructor({account, profile, executablePath, fixtureUrl}) {
    if (!/^[1-9]\d{0,4}$/.test(String(account)) || typeof profile !== 'string' || !profile.trim()) throw Error('Invalid account or dedicated profile');
    if (fixtureUrl && (typeof fixtureUrl!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/game$/.test(fixtureUrl) ||
        Number(fixtureUrl.split(':')[2].split('/')[0])>65535)) throw Error('A fixture must use the local test server');
    this.account = String(account);
    this.profile = resolve(profile);
    this.fixtureUrl = fixtureUrl || null;
    this.executablePath = executablePath || findBrowser();
    this.target = this.fixtureUrl || GAME_URL;
    this.active = false;
    this.seq = 0;
    this.timingEpoch=0;
    this.lastTimingEpoch=null;
    this.reset();
  }

  reset() {
    this.values = null;
    this.ids = [];
    this.attempts = [];
    this.probed = [];
    this.displacedHead = -1;
    this.lastBackfill = 0;
    this.lastProbe = 0;
    this.previousFrame = null;
    this.pendingLive = false;
  }

  async open() {
    if (this.context || this.opening || this.active) throw Error('Browser already in use');
    this.opening = this._start();
    try { await this.opening; }
    finally { this.opening = null; }
  }

  async _start() {
    this.active = true;
    this.halt = null;
    this.failure = null;
    this.deniedAt = null;
    this.returned = false;
    this.observedGame = false;
    this.reset();
    try {
      await ownProfile(this.profile,'flight-recorder:' + (this.fixtureUrl ? 'fixture:' : 'live:') + this.account);
    } catch {
      this.active = false;
      throw Error('Refused a non-recorder, shared or inaccessible profile');
    }
    if (!this.active) return;
    try {
      // Do not inherit Playwright's switches for disabling sandbox, browser
      // prompts, secure keychain, throttling or native window occlusion.
      this.context = await chromium.launchPersistentContext(this.profile, {
        executablePath:this.executablePath, headless:false, chromiumSandbox:true,
        ignoreDefaultArgs:true, acceptDownloads:false, viewport:null, timeout:20000,
        args:['--user-data-dir=' + this.profile, '--remote-debugging-pipe', '--no-first-run',
          '--no-default-browser-check', '--enable-automation', 'about:blank']
      });
    } catch {
      this.active = false;
      throw Error('Dedicated browser could not start. Check its profile and installation');
    }
    if (!this.active) return;
    const pages = this.context.pages();
    if (pages.length > 1) { this.halt = 'Unexpected extra browser tab. Stop this account and review its dedicated profile.'; return; }
    this.page = pages[0] || await this.context.newPage();
    // Inspect the state of this one dedicated window. No CDP network events,
    // target discovery, background throttling overrides or game internals.
    this.windowState = await this.context.newCDPSession(this.page).catch(()=>null);
    this.context.on('page', () => { this.halt = 'Unexpected extra browser tab'; });
    this.context.on('dialog', () => { this.halt = 'Browser prompt requires local review'; });
    this.page.on('crash', () => { this.failure = 'Browser tab stopped responding'; });
    this.navigation = 0;
    this.page.on('framenavigated',frame=>this.onNavigation(frame));
    this.page.setDefaultTimeout(1600);
    await this._navigate();
  }

  onNavigation(frame) {
    const top=frame===this.page?.mainFrame();
    if(top) this.navigation++;
    if(top || frame===this.previousFrame || trustedProvider(frame.url(),this.fixtureUrl)) {
      // Playwright can keep the SAME Frame object after a document reload.
      this.timingEpoch++;
      if(this.busy) this.seq++; // invalidate proof awaiting a response from the previous document
    }
  }

  async _navigate(reload=false) {
    if (!this.active || this.halt) return;
    this.reset();
    try {
      const options = {waitUntil:'domcontentloaded', timeout:22000};
      const response = reload ? await this.page.reload(options) : await this.page.goto(this.target,options);
      const status = response?.status() || 0;
      if ([401,403,407,423,429,451].includes(status)) {
        this.deniedAt = this.navigation; this.halt = 'Access or verification required. No retry';
      }
      else if (status >= 400 && status < 500) {
        this.deniedAt = this.navigation; this.halt = 'Unexpected page response. Review the browser';
      }
      else if (status >= 500) this.failure = 'Game host unavailable';
    } catch {
      this.failure = 'Could not reach the game page';
    }
  }

  current(seq) { return this.active && !this.halt && !this.failure && (!seq || seq === this.seq); }

  async _state() {
    if(!this.windowState)return 'unknown';
    const result=await this.windowState.send('Browser.getWindowForTarget').catch(()=>null);
    return result?.bounds?.windowState || 'unknown';
  }

  _guard(game=false) {
    if (this.fixtureUrl) return {fixturePage:game ? new URL('/provider',this.fixtureUrl).href : this.fixtureUrl};
    return {allowedOrigins:game ? [...PROVIDERS] : [...HOSTS]};
  }

  async _read(seq, allowNavigation=true) {
    if (this.halt) return empty('blocked',this.halt);
    const page = this.page;
    if (!this.current(seq) || !page || page.isClosed()) return empty('disconnected',this.failure || 'Dedicated window is closed');
    if (this.context.pages().length!==1 || this.context.pages()[0]!==page) return empty('blocked','Unexpected browser tab');
    if (!trustedPage(page.url(),this.fixtureUrl)) return empty('blocked','Unexpected account site');
    const state=await this._state();
    if(state==='minimized')return empty('stalled','Dedicated window minimized. Restore it to resume observation');
    if(!['normal','maximized','fullscreen'].includes(state))return empty('stalled','Unable to confirm the dedicated window state');
    const host = await page.evaluate(inspectRendered,{scope:'host',...this._guard()});
    if (host.status !== 'ready') return empty(host.status,host.reason);
    if (!this.fixtureUrl && new URL(page.url()).pathname.replace(/\/$/,'') !== GAME_PATH) {
      if (allowNavigation && !this.observedGame && !this.previousFrame && !this.returned && this.current(seq)) {
        this.returned = true;
        await this._navigate();
        return empty('waiting','Returning to the game after sign-in');
      }
      if (this.observedGame) return empty('away','The dedicated tab left Aviator');
      return empty('blocked','Unexpected page in the dedicated window');
    }
    const candidates = page.frames().filter(f => f !== page.mainFrame() && trustedProvider(f.url(),this.fixtureUrl));
    if (candidates.length > 5) return empty('blocked','Unexpected number of game frames');
    const shown = (await Promise.all(candidates.map(async f => (await renderedFrame(f,page,this.fixtureUrl)) ? f : null))).filter(Boolean);
    if (shown.length > 1) return empty('blocked','Multiple visible games. Capture stopped');
    if (!shown.length) return empty('waiting','Waiting for the approved game frame');
    const frame = shown[0];
    const readFrom=utc();
    const out = await frame.evaluate(inspectRendered,{scope:'game',...this._guard(true)});
    const at = utc();
    if (!this.current(seq) || !trustedPage(page.url(),this.fixtureUrl) || !trustedProvider(frame.url(),this.fixtureUrl)) {
      return empty('blocked',this.halt || 'Game changed during inspection');
    }
    if (out.status==='ready') this.observedGame = true;
    return {...out,at,readFrom,frame,viewport:host.viewport};
  }

  // Recheck the current rendered frame for the optional visual observer. The
  // observer is never handed a tab, desktop rectangle or unrelated canvas.
  async visualTarget({nativeGeometry=false}={}) {
    if (this.busy || !this.current()) return null;
    try {
      const read = await this._read(this.seq,false);
      if (read.status !== 'ready' || !read.canvas || !this.current() || this.busy) return null;
      const canvas = read.frame.locator('canvas:visible');
      if (await canvas.count() !== 1) return null;
      const visual=nativeGeometry?{rect:await canvas.boundingBox({timeout:300}),viewport:read.viewport}:null;
      if(!this.current()||this.busy)return null;
      return {frame:read.frame,canvas,local:read.canvasLocal,...(visual?{visual}:{})};
    } catch { return null; }
  }


  async _inspect(frame, seq, options) {
    if (!this.current(seq) || frame.isDetached() || !trustedPage(this.page.url(),this.fixtureUrl) ||
        !trustedProvider(frame.url(),this.fixtureUrl)) return {status:'blocked',reason:this.halt || 'Game changed'};
    if (options.command==='open' || options.command==='close') {
      if (this.context.pages().length!==1 || (!this.fixtureUrl && new URL(this.page.url()).pathname.replace(/\/$/,'')!==GAME_PATH))
        return {status:'blocked',reason:'Unexpected tab or game path'};
      const host=await this.page.evaluate(inspectRendered,{scope:'host',...this._guard()});
      if (host.status!=='ready' || !['normal','maximized','fullscreen'].includes(await this._state()) ||
          !await renderedFrame(frame,this.page,this.fixtureUrl) ||
          !this.current(seq) || !trustedProvider(frame.url(),this.fixtureUrl) || !trustedPage(this.page.url(),this.fixtureUrl))
        return {status:'blocked',reason:host.reason || 'Game frame is covered or changed'};
    }
    return frame.evaluate(inspectRendered,{scope:'game',...this._guard(true),...options});
  }

  async _proof(frame,seq,index,expected,strip) {
    const opened = await this._inspect(frame, seq, {command:'open',index,expected,expectedStrip:strip});
    if (opened.status !== 'opened') return {reason:opened.reason,blocked:opened.status === 'blocked'};
    const until = Date.now() + 1250;
    let first, detail, why = 'No completed card responded';
    while (this.current(seq) && Date.now() < until) {
      await sleep(first ? 90 : 45);
      const r = await this._inspect(frame,seq,{command:'inspect'});
      if (r.status === 'blocked') return {reason:r.reason,blocked:true};
      if (r.status !== 'verified') {
        if (r.reason) why = r.reason;
        if (first) return {reason:'Completed card changed while reading',blocked:true};
        continue;
      }
      if (first && changed(first,r.detail)) return {reason:'Completed card was unstable',blocked:true};
      if (first) { detail = r.detail; break; }
      first = r.detail;
    }
    if (!detail) return {reason:why,blocked:why !== 'No completed card responded'};
    if (detail.value !== expected) return {reason:'Official card disagrees with selected chip',blocked:true};
    const at = utc();
    // Only dismiss a card we opened and still recognise.
    const host = this.current(seq) && await this.page.evaluate(inspectRendered,{scope:'host',...this._guard()});
    if (host?.status !== 'ready') return {reason:host?.reason || 'Account view changed',blocked:true};
    const closed = await this._inspect(frame,seq,{command:'close',expectId:detail.id,expected});
    const round = {...detail,at,proof:'visible-card',start:null,end:null,
      evidence:{cardId:detail.id,cardValue:detail.value,index,expected,stableReads:2}};
    if (closed.status !== 'closed') return {round,reason:closed.reason || 'Review result card',blocked:true};
    for (let i=0; i<30 && this.current(seq); i++) {
      const check = await this._inspect(frame,seq,{command:'inspect'});
      if (check.status === 'absent') return { round };
      if (check.status === 'blocked') return {round,reason:check.reason,blocked:true};
      if (check.status === 'verified' && changed(detail,check.detail)) return {round,reason:'Completed card changed after close',blocked:true};
      await sleep(50);
    }
    return {round,reason:'Result card is still open. Review locally',blocked:true};
  }

  async _sample(seq,checkOnly=false,onFrame) {
    let view = await this._read(seq);
    const interrupted=view.status!=='ready';
    // The provider may animate the new first chip through another layer.
    // Re-read only the approved display for up to 360 ms. Never click during motion.
    for (let i=0;i<4&&this.current(seq)&&view.status==='stalled'&&
         ['The latest history result is covered','History contains an incomplete result'].includes(view.reason);i++) {
      await sleep(90);
      if (!this.current(seq)) return empty('stalled','Observation ended');
      view=await this._read(seq);
    }
    if (view.status !== 'ready') {
      if (view.status === 'card') return empty('blocked','Review the already-open card locally');
      // A restored view must prove its own IDs, even when every displayed
      // multiplier is identical to the last visible strip.
      this.reset();
      return empty(view.status,view.reason);
    }
    const {frame,at,phase,values,viewport} = view;
    if (checkOnly===true) return {at,status:'ready',phase:'unknown',window:values.map(value=>({value,id:null})),rounds:[],observations:[]};
    const timingReset = (!!this.previousFrame && frame !== this.previousFrame) ||
      (this.lastTimingEpoch!==null && this.lastTimingEpoch!==this.timingEpoch);
    if (timingReset || interrupted || frame !== this.previousFrame) this.reset();
    this.previousFrame = frame;
    this.lastTimingEpoch=this.timingEpoch;
    if (checkOnly==='diagnostic') {
      const sample={at,status:'ready',phase,timingReset,signals:view.signalCount,liveFinal:view.liveFinal??null,
        window:values.map(value=>({value,id:null})),rounds:[],observations:[]};
      return this._withVisual(sample,view,seq);
    }
    const key = values.join(',');
    const now = Date.now();
    const moved = !this.values || this.values.join(',') !== key;
    let slipped=0;
    if (moved) {
      const shift = shiftCount(this.values,values);
      this.pendingLive = shift === 1;
      // Move *work queue hints* only on a unique shift. Never move or invent an
      // official ID. This prevents re-probing the same near-head slots while
      // waiting startup slots roll off the tail.
      const prevDone=this.probed, prevAttempts=this.attempts;
      const aligned=shift!==null;
      if (aligned) slipped=prevDone.slice(Math.max(0,values.length-shift)).filter(v=>!v).length;
      this.displacedHead=aligned && shift>1 ? 1 : aligned && shift>0 && shift<values.length && !prevDone[0] ? shift : -1;
      this.probed=values.map((_,i)=>!!(aligned && i>=shift && prevDone[i-shift]));
      this.attempts=values.map((_,i)=> !aligned || i<shift || i===this.displacedHead ? 0 :
        (prevAttempts[i-shift]??0));
      this.ids = values.map(() => null);
      if(onFrame&&(!aligned||shift===1)&&values.length>1){
        // Re-open the prior head to rebuild two actual, recent ID anchors.
        this.displacedHead=1;this.probed[1]=false;this.attempts[1]=0;
      }
      this.values = values;
      this.lastProbe = now;
    }
    const sample = {at,readFrom:view.readFrom,status:'ready',viewRestored:interrupted,reason:'Visible completed history',phase,timingReset,interrupted,liveFinal:view.liveFinal??null,
      rounds:[],observations:[],window:values.map((value,i) => ({value,id:this.ids[i]}))};
    if(onFrame)await this._withVisual(sample,view,seq);
    const passive=onFrame?.({at,readFrom:view.readFrom,interrupted,visual:sample.visual,status:'ready',phase,timingReset,liveFinal:sample.liveFinal,canvas:!!view.canvas,
      signals:view.signalCount,window:sample.window.map(item=>({...item}))});
    if(passive?.observed)sample.phaseObserved=true;
    if(moved&&passive?.recovering){
      // A card proved while its feed was pending may never have reached
      // SQLite. Once displaced it must be opened again at its new position.
      for(let i=values.length-1;i>0;i--)if(this.probed[i]&&!this.ids[i]){
        this.probed[i]=false;this.attempts[i]=0;
        if(i>=3)this.displacedHead=i;
      }
    }
    let index = -1;
    // Repeated windows can conceal a new identical result. Re-read the head
    // periodically, never fabricate a new round from a repeated multiplier.
    if (now-this.lastProbe > (this.ids[0] ? 15000 : 5000)) index=0;
    else if (!this.ids[0] && this.attempts[0] < 2 && (moved || (passive?.official && this.attempts[0]===0) || now-this.lastProbe > 850)) index=0;
    else if (now-this.lastBackfill > 900) {
      const checking=passive?.recovering===true;
      const eligible=i=>i>0&&i<values.length&&!this.ids[i]&&(!this.probed[i]||checking)&&this.attempts[i]<2;
      const seek=passive?.seek;
      // A known card can locate the next original slot even when a run of
      // repeated multipliers makes the display shift ambiguous. These are
      // scheduling hints only. Every selected slot gets a fresh card proof.
      const found=seek?.findIndex(r=>r.id&&this.ids.includes(r.id))??-1;
      const offset=found>=0?this.ids.indexOf(seek[found].id)-found:
        seek?.length?shiftCount(seek.map(r=>r.value),values):null;
      const anchor=offset===null?-1:seek.findIndex((r,i)=>r.id&&eligible(i+offset));
      if(anchor>=0)index=anchor+offset;
      else if(checking&&[1,2].some(eligible))index=[1,2].find(eligible);
      else if(this.displacedHead>0 && eligible(this.displacedHead)) index=this.displacedHead;
      else {
        // First pass gives every available slot a chance before retrying
        // any one slot. With a confirmed head, protect the oldest slots first.
        const order=values.map((_,i)=>i).filter(eligible);
        if(this.ids[0]) order.reverse();
        index=order.find(i=>this.attempts[i]===0)??order[0]??-1;
      }
    }
    // While a positively observed flight is playing, a card overlay can
    // blind the next live boundary. Unknown phase never blocks recovery.
    if(index>=0 && passive?.deferProof===true && (index!==0||!passive.official||passive.deferHead)) {sample.proofDeferred=true;index=-1;}
    if (index >= 0) {
      if(index===this.displacedHead)this.displacedHead=-1;
      this.attempts[index]++;
      if (index === 0) this.lastProbe=now;
      else this.lastBackfill=now;
      passive?.beginProof?.(index);
      const result = await this._proof(frame,seq,index,values[index],key);
      if(result.round&&!result.blocked&&result.round.evidence?.stableReads===2){
        // A verified card is an official result even if the strip advances
        // during the dialog. Only a verified unchanged strip can carry timing.
        const after=await this._read(seq,false).catch(()=>null);
        const same=after?.status==='ready'&&after.frame===frame&&after.values?.join(',')===key&&
          JSON.stringify(view.viewport)===JSON.stringify(after.viewport)&&this.current(seq);
        let stable=same;
        if(same&&onFrame&&view.canvas){
          const latest=await this._withVisual({status:'ready'},after,seq).catch(()=>({}));
          stable=!!sample.visual&&!!latest.visual&&JSON.stringify(sample.visual)===JSON.stringify(latest.visual);
        }
        result.round.evidence.stripVerified=stable;
        if(stable)result.round.evidence.stripCheckedAt=utc();
        else sample.interrupted=true;
      }
      if (result.round) {
        const round = result.round;
        // Classifies how the card was found, not whether earlier live timing exists.
        round.backfill = !(index===0 && this.pendingLive && this.attempts[index] <= 2);
        if (index === 0) this.pendingLive=false;
        const duplicate = this.ids.findIndex((id,i) => i !== index && id === round.id);
        if (duplicate >= 0) {
          result.reason = 'One official ID appeared at two positions';
          result.blocked = true;
        } else {
          const old = this.ids[index];
          if(old&&old!==round.id){
            // Same multipliers can conceal a completely different feed.
            this.ids.fill(null);this.probed.fill(false);this.attempts.fill(0);
            for(const item of sample.window)item.id=null;
            sample.viewRestored=true;
          }
          this.ids[index] = round.id;
          this.probed[index]=true;
          sample.window[index].id = round.id;
          if (old !== round.id) sample.rounds.push(round);
        }
      }
      if (result.reason) {
        sample.reason = result.reason;
        sample.observations.push({reason:result.reason,value:values[index],index});
      }
      if (result.blocked) {
        sample.status='blocked';
        if (sample.rounds.length) {
          const held = sample.rounds.shift();
          Object.assign(sample.observations.at(-1),{id:held.id,evidence:held.evidence});
        }
      }
    }
    if(slipped) sample.observations.push({reason:'Unverified chips left visible history before their official cards could be read',
      evidence:{unverifiedVisibleSlots:slipped}});
    if(sample.interrupted&&!sample.viewRestored)this.reset();
    return onFrame?sample:this._withVisual(sample,view,seq);
  }

  async _withVisual(sample,view,seq) {
    const {frame,viewport}=view;
    if (sample.status === 'ready' && view.canvas && this.current(seq)) {
      const loc = frame.locator('canvas:visible');
      if (await loc.count() === 1) {
        const rect = await loc.boundingBox({timeout:300}).catch(() => null);
        if (rect && rect.x >= 0 && rect.y >= 0 && rect.x+rect.width <= viewport.width &&
            rect.y+rect.height <= viewport.height) sample.visual={rect,viewport};
      }
    }
    return sample;
  }

  async sample({checkOnly=false,onFrame,refreshCards=false}={}) {
    if (this.halt) return empty('blocked',this.halt);
    if (this.busy) return empty('stalled','Previous read is still pending');
    if(refreshCards)this.reset();
    const seq=++this.seq, timingEpoch=this.timingEpoch;
    let timer;
    const op = this._sample(seq,checkOnly,onFrame).catch(() => {
      if (this.halt) return empty('blocked',this.halt);
      if (this.page?.isClosed() || !this.active) return empty('disconnected','Dedicated window is closed');
      return empty('stalled','Rendered page changed during observation');
    }).finally(() => { if (this.busy===op) this.busy=null; });
    this.busy=op;
    try {
      const result = await Promise.race([op,new Promise(resolve => {
        timer=setTimeout(() => {
          this.seq++;
          resolve(empty(this.halt?'blocked':'stalled',this.halt || 'Game page did not respond in time'));
        },4500);
      })]);
      if (!this.active) return empty('disconnected','Recorder released the window');
      if (this.halt && result.status!=='blocked')return empty('blocked',this.halt);
      if (timingEpoch!==this.timingEpoch && result.status==='ready') return empty('stalled','Game document changed during observation');
      if(result.status!=='ready')this.reset();
      if (result.status === 'blocked') this.halt = result.reason;
      return result;
    } finally { clearTimeout(timer); }
  }

  // A local operator may ask for a new inspection after resolving a prompt.
  // Do not navigate, reload, submit forms or answer the prompt on their behalf.
  async retry() {
    if (!this.active || !this.page || this.page.isClosed() || this.failure || this.busy || this.opening) {
      this.halt='The dedicated window needs local review. Stop and reopen this account.';
      return false;
    }
    if (this.deniedAt!=null && this.deniedAt===this.navigation) return false;
    this.halt=null;
    this.reset();
    const seq=++this.seq;
    let timer;
    try {
      const view = await Promise.race([
        this._read(seq,false).catch(()=>null),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(null),3000);})
      ]);
      if (!this.current(seq) || !view || !['ready','login'].includes(view.status)) {
        this.halt=this.halt || view?.reason || 'Review the dedicated window before resuming';
        return false;
      }
      this.deniedAt=null;
      return true;
    } finally { clearTimeout(timer); }
  }

  // Return only from a signed-in page on the approved host in the same dedicated tab.
  // A second inspection immediately before navigation catches prompts or manual return.
  async returnToGame() {
    if (!this.current() || this.busy || this.opening || !this.observedGame) return false;
    const seq=this.seq, page=this.page, epoch=this.timingEpoch;
    const view=await this._read(seq,false);
    if (view.status==='blocked' && this.current(seq) && this.page===page && this.timingEpoch===epoch) this.halt=view.reason;
    if (view.status!=='away' || !this.current(seq) || this.page!==page || this.timingEpoch!==epoch) return false;
    await this._navigate();
    return this.current();
  }

  async reload({skipIfNotReady=false}={}) {
    if (!this.current() || this.busy || this.opening) throw Error('Cannot reload this account safely');
    const page=this.page, epoch=this.timingEpoch, seq=this.seq;
    const read = await this._read(seq,false).catch(() => null);
    if (read?.status !== 'ready' || !this.current(seq) || this.page!==page || this.timingEpoch!==epoch ||
        !trustedPage(page.url(),this.fixtureUrl) || (!this.fixtureUrl && new URL(page.url()).pathname.replace(/\/$/,'')!==GAME_PATH)) {
      if (read?.status === 'blocked') this.halt = read.reason;
      if(skipIfNotReady)return false;
      throw Error('Reload refused. Check the dedicated window');
    }
    await this._navigate(true);
    if (!this.current()&&!skipIfNotReady) throw Error('Game unavailable after reload');
    return this.current();
  }

  async close() {
    this.active=false;
    this.seq++;
    if (this.opening) await this.opening.catch(() => {});
    const context=this.context;
    if (!context) return;
    const browser=context.browser();
    let timer;
    try {
      await Promise.race([context.close(),new Promise((_,reject) => {
        timer=setTimeout(() => reject(Error()),12000);
      })]);
      if (browser?.isConnected() || context.pages().length || (this.page && !this.page.isClosed())) throw Error();
      this.context=null;
      this.page=null;
      this.windowState=null;
      this.reset();
    } catch {
      throw Error('Browser release not confirmed. Check the dedicated window before using this account');
    } finally { clearTimeout(timer); }
  }
}

