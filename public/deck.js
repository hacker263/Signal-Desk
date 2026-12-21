let theme='dark', motionEnabled=true;
try {
  if(localStorage.getItem('flight-deck-theme')==='light')theme='light';
  motionEnabled=localStorage.getItem('flight-deck-motion')!=='off';
} catch {}
if(document.documentElement?.dataset)document.documentElement.dataset.theme=theme;
// Flight Deck runs entirely on the recorder. No storage of access codes or evidence in the browser.
const $ = id => document.getElementById(id);
const preview = new URLSearchParams(location.search).get('replay') === '1';
const suffix = preview ? '?replay=1' : '';
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[ch]));
const num = (value, digits=0) => Number.isFinite(value)
  ? value.toLocaleString('en-US', {minimumFractionDigits:digits, maximumFractionDigits:digits}) : '—';
const count = (n, unit) => num(n) + ' ' + unit + (n === 1 ? '' : 's');
// The multiplier color denotes a result band, never the lane or verification status.
function val(value) {
  const number=typeof value==='number' || (typeof value==='string' && /^\d+(?:\.\d+)?$/.test(value)) ?
    Number(value) : NaN;
  if (!Number.isFinite(number) || number<0) return '—';
  const band=number<2 ? 'blue' : number<10 ? 'purple' : 'pink';
  return '<span class="multiplier multiplier-'+band+'">'+esc(value)+'×</span>';
}
const accountName = id => id ? 'Account slot ' + esc(id) : 'Unassigned';
const laneName = id => /^[AB](-[0-9]+)?$/.test(id) ? 'Lane ' + esc(id) : (['system','station'].includes(id) ? 'Recorder' : 'Unmatched');
const tint = id => id?.[0] === 'A' ? 'alpha' : id?.[0] === 'B' ? 'bravo' : 'neutral';
const safeISO = t => typeof t === 'string' && Number.isFinite(Date.parse(t));
const page = () => ({'#overview':'overview','#log':'log','#exports':'exports','#health':'health'})[location.hash] || 'overview';
const timeFormat = opt => new Intl.DateTimeFormat('en-GB', {timeZone:'Africa/Johannesburg', ...opt});
const hms = timeFormat({hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'});
const day = timeFormat({day:'2-digit', month:'short', year:'numeric'});
const shortDay = timeFormat({day:'2-digit', month:'short'});
const clock = t => safeISO(t) ? hms.format(new Date(t)) : '—';
const stamp = (t, fine=false) => {
  if (!safeISO(t)) return 'Unknown';
  const fraction = fine ? (t.match(/\.\d+/)?.[0] || '') : '';
  return day.format(new Date(t)) + ' · ' + clock(t) + fraction + ' SAST';
};
const duration = seconds => {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return Math.floor(seconds) + 's';
  if (seconds < 3600) return Math.floor(seconds/60) + 'm ' + Math.floor(seconds%60) + 's';
  return Math.floor(seconds/3600) + 'h ' + Math.floor(seconds/60%60) + 'm';
};
function age(t) {
  if (!safeISO(t) || !state?.now) return '—';
  if (stale) return clock(t) + ' SAST';
  const diff = Math.max(0, (Date.parse(state.now) - Date.parse(t)) / 1000);
  return diff < 1 ? '<1s ago' : duration(diff) + ' ago';
}

const paths = {
  play:'M7 4v16l13-8Z', pause:'M7 5h2v14H7zM15 5h2v14h-2z',
  stop:'M5 5h14v14H5z', close:'m6 6 12 12M18 6 6 18',
  next:'m9 5 7 7-7 7', arrow:'M4 12h16m-6-6 6 6-6 6', out:'M6 18 18 6M8 6h10v10',
  eye:'M1 12Q12-4 23 12 12 28 1 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  account:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM5.5 18q6.5-9 13 0',
  check:'m5 13 4 4L19 7', verified:'m7 12 3 3 7-7M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  gap:'M12 4 1 21h22L12 4Zm0 6v4m0 3v.3', radio:'M8 8a6 6 0 0 0 0 8M5 5a10 10 0 0 0 0 14m11-3a6 6 0 0 0 0-8m3 11a10 10 0 0 0 0-14m-5 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  swap:'M4 8h16l-4-4m4 12H4l4 4', history:'M3 11a9 9 0 1 1 2 7M3 4v7h7m2-4v5l3 2',
  disk:'M4 7q8-6 16 0v10q-8 6-16 0Zm0 0q8 6 16 0M4 12q8 6 16 0',
  health:'M2 13h5l3-9 5 16 3-7h4', clock:'M12 7v5l4 2m5-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5', file:'M6 3h8l5 5v13H5V3h1Zm8 0v6h5m-10 4h6m-6 4h4',
  inspect:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6', settings:'M4 7h4m4 0h8M4 17h8m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM16 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  more:'M5 12h.2M12 12h.2M19 12h.2', plus:'M12 5v14M5 12h14',
  lock:'M5 10h14v10H5zm3 0V7a4 4 0 0 1 8 0v3m-4 4v2', power:'M12 3v9m-6-6a9 9 0 1 0 12 0',
  logout:'M11 4H4v16h7m-1-8h11m-5-5 5 5-5 5', retry:'M4 11a8 8 0 1 1 2 7M4 4v7h7',
  flight:'M12 3q-2 0-2 3v4l-8 5v2l8-2v4l-3 2h10l-3-2v-4l8 2v-2l-8-5V6q0-3-2-3Z',
  compare:'M3 5h7v14H3zM14 5h7v14h-7z', activity:'M4 5h16M4 12h16M4 19h16', gear:'M10 3h4l.7 3 2 .9 2.7-1.4 2 3.5-2.1 2v2l2.1 2-2 3.5-2.7-1.4-2 .9-.7 3h-4l-.7-3-2-.9-2.7 1.4-2-3.5 2.1-2v-2l-2.1-2 2-3.5 2.7 1.4 2-.9z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'
};
const icon = name => '<svg aria-hidden="true" class="icon i-' + name +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (name==='more' ? 3.5 : 1.8) +
  '" stroke-linecap="round" stroke-linejoin="round"><path d="' + paths[name] + '"/></svg>';

let state, stale = false, busy = false, polling = false, signedOut = false;
let logMode = 'rounds', filter = 'all', laneFilter = 'all', pageNumber = 0, pending, noticeTimer, lastSuccess;
let entries = new Map(), archiveDay = '';
let roundQuery='',timingFilter='all',logOrder='feed',roundFocus=false;
const completeTiming=r=>hasBoundary(r?.start)&&hasBoundary(r?.end);
const timeOfCue=b=>hasBoundary(b)?clock(b.to)+'.'+String(new Date(b.to).getUTCMilliseconds()).padStart(3,'0'):'—';
const timingOptions={all:'All timing',full:'Fully timed',missing:'Missing cues',start:'No start',close:'No close',backfill:'Backfilled'};
function matchesRound(r){
  const text=roundQuery.trim().toLowerCase();
  const testID=text.startsWith('#'),testValue=/[x×]$/.test(text);
  const key=text.replace(/^#/,'').replace(/[x×]$/,'');
  const matches=!text||(!testValue&&String(r.id).includes(key))||
    (!testID&&(testValue?Number(key)===Number(r.value):String(r.value).includes(key)));
  return matches&&({all:true,full:completeTiming(r),missing:!completeTiming(r),start:!hasBoundary(r.start),
    close:!hasBoundary(r.end),backfill:r.backfill})[timingFilter];
}
function timingSummary(){
  const recent=state.rounds??[],n=recent.length;
  if(!n)return '';
  const full=recent.filter(completeTiming).length, proportion=Math.round(full/n*100);
  return '<div class="coverage-summary" aria-label="Timing for the '+n+' recent verified rounds">'+
    '<svg class="coverage-meter" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="18"/>'+
    '<circle cx="24" cy="24" r="18" pathLength="100" stroke-dasharray="'+proportion+' 100"/></svg>'+
    '<div><span class="eyebrow">Recent rounds</span><div class="stat-links">'+
    [['full',full,'fully timed'],['missing',n-full,'missing cues']].map(([key,value,title])=>
      '<button type="button" data-do="timed" data-type="'+key+'"><b>'+num(value)+'</b> '+title+'</button>').join('')+
    '</div></div></div>';
}
function orderedFeed(source){
  const rank=new Map((state.roundOrder??[]).map((key,index)=>[key,index]));
  return state.rounds.filter(r=>r.source===source).sort((a,b)=>
    (rank.get(source+':'+a.id)??Infinity)-(rank.get(source+':'+b.id)??Infinity));
}
function statusTracks(){
  return '<div class="health-grid status-tracks">'+state.lanes.map(lane=>{
    const a=acc(lane.account), recent=orderedFeed(lane.source).slice(0,16).reverse();
    const key=liveTimingKey(a), name=laneName(lane.source), timed=recent.filter(completeTiming).length;
    const saving=stale?'Offline':!a?'Unassigned':recoveryStatus(a)?.label??
      (a.status==='ready'?(a.proofStalled?'Proof stalled':lane.covered&&a.proofFresh!==false?'Saving':'Awaiting a card'):accountState(a));
    const guidance=stale?'Reconnect to see current activity.':recoveryStatus(a)?.next||
      (!a?'Waiting for an account.':a.status==='stopped'?'Start this lane on Overview.':
      a.status==='paused'?'Resume from Overview when you’re ready.':a.proofStalled?'Check the History window for a new completed card.':
      key==='no-frames'?'Restore the game window. History can still save while timing waits.':
      key==='working'?'Only matched screen cues are attached to a verified round.':liveTimingLabels[key][1]);
    return '<section class="panel track '+tint(lane.source)+'" data-k="track-'+esc(lane.source)+'">'+
      '<header class="section-head"><h2>'+name+'</h2>'+(a?optionsButton(a):'')+'</header>'+
      '<div class="track-content"><div class="capture-states"><span>History <b>'+esc(saving)+'</b></span><span>Live timing <b>'+
      esc(liveTimingLabels[key][0])+'</b></span></div><p>'+esc(guidance)+'</p>'+
      (recent.length?'<div class="track-label"><span>Fully timed · '+timed+' of '+recent.length+'</span><small>Newest →</small></div>'+
      '<div class="cue-track" role="group" aria-label="'+name+' timing in feed order">'+recent.map(r=>{
        const id=remember('round',r),text='Round #'+esc(r.id)+' · '+valText(r.value)+' · '+timingLabel(r);
        return '<button class="cue-mark" data-k="cue-'+id+'" data-do="inspect" data-entry="'+id+'" title="'+text+'" aria-label="'+text+'">'+
          '<i class="'+(hasBoundary(r.start)?'seen':'')+'"></i><i class="'+(hasBoundary(r.end)?'seen':'')+'"></i></button>';
      }).join('')+'</div><small>Start above · Close below · Filled marks show observed cues</small>':
      '<small>No verified rounds in this view</small>')+'</div></section>';
  }).join('')+'</div>';
}
function valText(v){return esc(v)+'×';}
const operator = () => state?.role === 'operator' && !preview && state.mode !== 'replay';
const remote = () => state?.role === 'remote' && !preview && state.mode !== 'replay';
const fixture = () => state.mode !== 'live' || preview;
const controlsDisabled = () => stale || busy ? ' disabled' : '';
const acc = id => state.accounts.find(a => a.account === id);
// Names are local labels, not history identifiers. A saved record must never
// pick up the name of the *current* observer after a handoff or rename.
const labelFor = item => operator() && item?.displayName ? esc(item.displayName) : accountName(item?.account);
const currentLabel = id => labelFor(acc(id) ?? {account:id});
const hasBoundary = b => safeISO(b?.from) && safeISO(b?.to) && Date.parse(b.from)<=Date.parse(b.to);
function timingLabel(r) {
  const start=hasBoundary(r?.start), end=hasBoundary(r?.end);
  if (start && end) return 'Verified with timing';
  if (start || end) return start ? 'Verified · start only' : 'Verified · end only';
  return 'Verified without timing';
}
const reasons = {
  stopped:'Stopped', paused:'Paused', starting:'Starting', waiting:'Waiting', ready:'Observing',
  login:'Sign in', blocked:'Needs your attention', stalled:'Stalled', away:'Returning to Aviator', disconnected:'Disconnected',
  duplicate:'Duplicate', unmatched:'Unmatched', standby:'Standby', releasing:'Releasing', error:'Error'
};
function recoveryStatus(a){
  if(stale||!a)return null;
  if(a.status==='unmatched')return {label:'Feed confirmation pending',next:
    a.reason?.replace(/^Feed confirmation pending\.\s*/,'')||'Checking the original History cards. Keep the game visible.'};
  if(a.status==='stalled')return {label:'View interrupted',next:'Restore the game view. The recorder will recheck the original History.'};
  if(a.status==='duplicate')return {label:'Duplicate',next:'The other lane is saving this feed. This lane will recheck its original History.'};
  if(a.automaticRecheck)return {label:'Rechecking',next:'Leave the dedicated window open if it is still visible. The recorder is checking again.'};
  if(a.unknownRelease)return {label:'Needs your attention',next:'Check that the dedicated window is closed, then confirm release.'};
  if(a.status==='login')return {label:'Sign in required',next:'Sign in on the dedicated window, then choose Retry.'};
  if(a.status==='blocked'||a.status==='error')return {label:'Needs your attention',
    next:a.status==='error'&&!a.released?'Check the dedicated window and finish Stop before trying to reconnect.':
      'Check the dedicated window. When Aviator is visible again and any verification is complete, choose Retry.'};
  return null;
}
const accountState=a=>stale?'Offline':recoveryStatus(a)?.label??reasons[a?.status]??'Unknown';
function tone(a) {
  if (stale || !a) return '';
  if (['error','blocked','disconnected'].includes(a.status)) return 'red';
  if (['login','stalled','away','unmatched','duplicate'].includes(a.status)) return 'gold';
  if (a.status === 'ready') return a.proofStalled ? 'gold' : 'mint';
  return '';
}

// Preserve focused controls and scroll positions through every poll. No server string
// enters a template without escaping. Row keys keep a selected moment stable as new ones arrive.
function syncChildren(node, template) {
  const keyed = new Map(Array.from(node.children).filter(el=>el.dataset.k).map(el=>[el.dataset.k,el]));
  let old = node.firstChild;
  for (const child of [...template.childNodes]) {
    const key = child.dataset?.k;
    if (key && keyed.has(key) && old !== keyed.get(key)) {
      node.insertBefore(keyed.get(key), old);
      old = keyed.get(key);
    }
    if (!old || old.nodeName !== child.nodeName || old.dataset?.k !== key) {
      node.insertBefore(child, old);
      continue;
    }
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.nodeValue !== old.nodeValue) old.nodeValue = child.nodeValue;
    } else if (child.nodeType === Node.ELEMENT_NODE && !old.isEqualNode(child)) {
      // Expanded explanations are local UI state, independent of polling.
      if(old.tagName==='DETAILS'&&old.open)child.open=true;
      if(old.id==='roundSearch'&&old.value!==roundQuery)old.value=roundQuery;
      for (const attr of Array.from(old.attributes)) {
        if (!child.hasAttribute(attr.name)) old.removeAttribute(attr.name);
      }
      for (const attr of Array.from(child.attributes)) {
        if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name,attr.value);
      }
      syncChildren(old,child);
    }
    old = old.nextSibling;
  }
  while (old) {
    const next = old.nextSibling;
    old.remove();
    old = next;
  }
}
function paint(id, html) {
  const fragment = document.createElement('template');
  fragment.innerHTML = html;
  syncChildren($(id),fragment.content);
}

function notify(message, error=false) {
  clearTimeout(noticeTimer);
  $('notice').textContent = message;
  $('notice').classList.toggle('error',error);
  noticeTimer = setTimeout(() => { $('notice').textContent = ''; }, error ? 9000 : 5500);
}
const action = (verb, id, label, symbol, cls='') => '<button class="' + cls +
  '" data-do="action" data-action="' + verb + '" data-account="' + esc(id) +
  '" data-k="control-' + verb + '-' + esc(id) + '"' + controlsDisabled() + '>' + icon(symbol) + label + '</button>';
const optionsButton = a => '<button class="square" data-do="account" data-account="' + esc(a.account) +
  '" aria-label="Manage ' + currentLabel(a.account) + '" title="Account details">' + icon('more') + '</button>';

function reloadSwitch(a) {
  if (!operator() || !a?.enabled) return '';
  const id=esc(a.account), on=!!a.allowReload;
  return '<div class="reload-row"><button class="reload-switch" role="switch" aria-label="Duplicate reload for account ' +
    id + '" aria-checked="' + on + '" data-do="action" data-action="toggleReload" data-account="' + id +
    '" data-k="reload-switch-' + id + '"' + controlsDisabled() + '><span>Duplicate reload</span>' +
    '<span class="reload-track" aria-hidden="true"></span><span class="reload-state">' +
    (on?'On':'Off') + '</span></button></div>';
}

function accountControls(a, extra=false) {
  if (!a) return '';
  const {account:id,status,enabled} = a;
  if (a.unknownRelease) return (operator()?action('confirmClosed',id,'Check release','inspect','primary'):'') + (!extra?optionsButton(a):'');
  if (a.preparing) return (operator()?(['blocked','login'].includes(status)?action('retry',id,'Retry','retry'):'')+action('stop',id,'Cancel setup','stop'):'') + (!extra?optionsButton(a):'');
  const canPause = !['paused','releasing','standby','stopped'].includes(status) &&
    (!remote() || (!a.reviewRequired && !a.released && !['blocked','error'].includes(status)));
  let out = '';
  if ((operator() || remote()) && enabled) {
    if (status === 'paused') {
      if (a.released && !a.reviewRequired) out += action('resume',id,'Resume','play','primary');
    } else if (operator() && status === 'stopped') {
      out += action('start',id,'Start','play','primary');
    } else if (operator() && ['login','blocked','error','disconnected'].includes(status)) {
      out += action('retry',id,'Retry','retry','primary');
      if (extra) out += action('pause',id,'Pause','pause');
    } else if (canPause) {
      out += action('pause',id,'Pause','pause');
    }
    if (operator() && status !== 'releasing' && (canPause || status==='paused')) {
      out += action('stop',id,'Stop','stop','stop');
    }
  }
  if (operator() && status === 'unmatched' && a.candidateFor && state.comparison?.verdict==='different')
    out += action('newLog',id,'New log','plus');
  if (!extra) out += optionsButton(a);
  return out;
}

const liveTimingLabels={
  working:['Working','A live phase was detected recently. A round is only marked timed when its observed cues are matched to that round.'],
  'no-frames':['No fresh frames','The Windows reader has no fresh frame result; History may still save completed rounds.'],
  waiting:['Waiting for a cue','The recorder has not recognized a recent live phase. History can still be verified.'],
  unavailable:['Unavailable','Live timing is unavailable. See the visual reader status below.'],
  inactive:['Not observing','This lane is not currently reading live timing.'],
  offline:['Offline','The dashboard cannot confirm the recorder’s current status.']
};
const liveTimingKey=a=>stale?'offline':(Object.hasOwn(liveTimingLabels,a?.liveTiming)?a.liveTiming:'inactive');
function frameAgeLabel(at){
  if(!safeISO(at))return 'No fresh frame yet';
  const late=fixture()||!archiveClockAnchor?0:Math.max(0,Date.now()-archiveClockAnchor);
  const ms=Math.max(0,Date.parse(state.now)+late-Date.parse(at));
  if(ms<1000)return 'Frame <1s ago';
  if(ms<60000)return 'Frame '+Math.floor(ms/1000)+'s ago';
  if(ms<3600000)return 'Frame '+Math.floor(ms/60000)+'m ago';
  return 'Frame '+Math.floor(ms/3600000)+'h ago';
}
function updateFrameAges(){
  if(!state||stale)return;
  for(const el of document.querySelectorAll('[data-frame-at]')) {
    const label=frameAgeLabel(el.dataset.frameAt);
    if(el.textContent!==label)el.textContent=label;
  }
}
function timingIndicator(a,source){
  if(!a)return '';
  const key=liveTimingKey(a),label=liveTimingLabels[key][0];
  return '<button type="button" class="timing-indicator" data-k="timing-'+esc(source)+'" data-do="account" data-account="'+
    esc(a.account)+'" data-timing="'+key+'" aria-label="Live timing for '+laneName(source)+': '+label+'; open details">'+
    icon('health')+'<span>Live timing</span><b>'+label+'</b>'+
    (safeISO(a.lastFreshFrameAt)&&!stale
      ?'<small class="timing-frame-age" data-frame-at="'+esc(a.lastFreshFrameAt)+'" title="'+esc(stamp(a.lastFreshFrameAt,true))+'">'+esc(frameAgeLabel(a.lastFreshFrameAt))+'</small>':'')+
    '</button>';
}
function observedTimes(r){
  const cell=(label,b)=>'<span>'+label+' <b>'+timeOfCue(b)+'</b></span>';
  return '<div class="observed-times" title="First visible cues in SAST. Open the round to see observation intervals.">'+
    cell('Start',r.start)+cell('Close',r.end)+'</div>';
}
function renderLane(lane) {
  const {source, account:id} = lane;
  const a = acc(id);
  const rank=new Map((state.roundOrder??[]).map((key,i)=>[key,i]));
  const recent = state.laneRecents?.[source] ?? state.rounds.filter(item=>item.source===source).sort((a,b)=>
    (rank.get(a.source+':'+a.id)??0)-(rank.get(b.source+':'+b.id)??0));
  const last = recent[0], status = a?.status;
  const statusText = stale ? 'Offline' : !a ? 'Unassigned' :
    recoveryStatus(a)?.label ?? ((a.proofStalled && status==='ready') ? 'Proof stalled' : (status==='ready' && lane.covered && a.proofFresh!==false) ? (fixture()?'Simulated':'Recording') : status==='duplicate' ? 'Duplicate history' : reasons[status] || 'Unknown');
  const waiting = !last && (!a ? 'No active account' : status === 'stopped' ? 'Ready to start' :
    status === 'login' ? 'Sign in on the PC' : status === 'paused' ? 'Recording paused' : 'Awaiting evidence');
  const hint = stale ? 'Last confirmed state' : recoveryStatus(a)?.next ?? (
    status === 'paused' ? (a.released ? 'Released for manual use' : 'Release not confirmed') :
    status === 'ready' && a?.proofStalled ? 'No recent verification. Check this account.' :
    status === 'ready' && a?.proofFresh===false ? 'Observing, but no fresh verified round.' :
    status === 'ready' && !lane.covered ? 'Waiting for a verified round on this lane.' :
    status === 'login' ? 'Use the dedicated browser, then retry.' :
    status === 'stopped' ? (operator()?'Start to open the dedicated browser.':'Waiting for the operator.') :
    !a ? 'No writer assigned.' : (a.reason && status !== 'ready') ? a.reason :
    !last ? 'No verified rounds yet.' : '');
  const rkey = last ? remember('round',last) : '';
  return '<article class="lane ' + tint(source) + '" data-k="lane-' + esc(source) + '">' +
    '<div class="lane-terrain" aria-hidden="true"></div>'+aircraftGraphic('airframe') +
    '<header><h2><span class="lane-id" aria-hidden="true">' + esc(source[0]) + '</span>' + laneName(source) +
    '</h2><div class="owner"><span title="' + accountName(id) + '">' + currentLabel(id) + '</span>' +
    (a && !a.displayName && operator() && !fixture() ? '<button class="text-link name-link" data-do="name-account" data-k="name-account-' +
      esc(id) + '" data-account="' + esc(id) + '" aria-label="Name account in ' + laneName(source) + '"' +
      controlsDisabled() + '>Name account</button>' : '') + '</div><span class="status ' + tone(a) +
    '"><i></i>' + statusText + '</span></header>' +
    '<div class="reading" data-size="'+(String(last?.value??'').length>7?'long':'normal')+'">' +
    (last ? '<button data-do="inspect" data-entry="' + rkey + '" class="round-link" title="Inspect newest round">' +
      '<span class="eyebrow">Newest round</span><strong data-k="round-' + rkey + '">' + val(last.value) + '</strong>' +
      '<span class="mono">#' + esc(last.id) + ' <span>·</span> ' + '<span class="verified-at">Saved '+esc(clock(last.at))+'</span>' + '</span></button>'
      : '<div class="no-round"><span class="eyebrow">Newest round</span><strong>—</strong><span>' + waiting + '</span></div>') +
    '</div>' + (last ? '<div class="proof-line">' + icon('verified') + '<span>' +
      timingLabel(last) + '</span><span class="proof-stamp" title="' + stamp(last.at,true) + '">' +
      esc(clock(last.at)) + ' SAST</span></div>' : '') +
    (last?observedTimes(last):'')+
    (hint && recent.length>1?'<div class="lane-guidance reason '+tone(a)+'">'+esc(hint)+'</div>':'')+
    '<div class="lane-monitor">'+timingIndicator(a,source)+'</div>'+
    '<div class="recent-strip">' +
    (recent.length>1?'<span class="earlier">Previous</span>'+recent.slice(1,6).map(r => {
        const key = remember('round',r);
        return '<button data-k="prev-' + key + '" data-do="inspect" data-entry="' + key + '" title="Round #' +
          esc(r.id) + ' · ' + esc(r.cardTime?.slice(0,8) ?? 'Verified ' + stamp(r.at)) + '">' + val(r.value) + '</button>';
      }).join('') : hint?'<span class="reason '+tone(a)+'">'+esc(hint)+'</span>':'<span>No earlier rounds in this view</span>') + '</div>' +
    '<div class="lane-foot"><button class="total" data-do="lane" data-source="' + esc(source) + '">' +
    '<strong>' + num(state.counts.bySource?.[source] ?? 0) + '</strong> verified ' + icon('next') + '</button>' +
    '<div class="controls">' + accountControls(a) + '</div></div>' + reloadSwitch(a) + '</article>';
}

function tray() {
  const others = state.accounts.filter(a=>!state.lanes.some(l=>l.account===a.account));
  return others.map(a => {
    const available = ['standby','stopped'].includes(a.status);
    let buttons = '';
    if (operator() && available) {
      buttons = (a.enabled ? action('prepareStandby',a.account,'Set up sign-in','account') + action('disableStandby',a.account,'Disable standby','stop') :
        action('enableStandby',a.account,'Enable standby','plus')) + optionsButton(a);
    } else buttons = accountControls(a);
    const detail = stale ? 'State unknown' : a.status === 'paused' ?
      (a.released ? 'Released for manual use' : 'Release not confirmed') :
      (!a.enabled && available) ? 'Standby disabled' :
      (a.status==='standby' ? 'Ready for a handoff' : a.reason || 'No assigned lane');
    return '<div class="tray" data-k="tray-' + esc(a.account) + '">' + icon('flight') +
      '<strong>' + currentLabel(a.account) + '</strong><span class="status ' + tone(a) + '"><i></i>' +
      accountState(a) + '</span>' +
      '<span class="tray-detail">' + esc(recoveryStatus(a)?.next??detail) + '</span><div class="controls">' + buttons + '</div>' + reloadSwitch(a) + '</div>';
  }).join('');
}


const verdict = c => ({
  same:'Same visible history', different:'Different visible histories', unclear:'History comparison unclear'
})[c?.verdict] || 'Waiting for evidence';
const kindInfo = {
  round:['verified','Verified round'],event:['swap','Event'],gap:['gap','Coverage gap'],
  observation:['eye','Unverified observation'],conflict:['gap','Conflicting evidence']
};
const titleCase = value => String(value || 'Event').replace(/[_-]/g,' ').replace(/^\w/,x=>x.toUpperCase());
function remember(kind, data) {
  const key = encodeURIComponent([kind,data.at,data.source,data.account,data.type,data.id,data.value,
    data.message || data.reason].join('|'));
  entries.set(key,{kind,data});
  return key;
}
function timeline() {
  return ['round','event','gap','observation','conflict'].flatMap(kind=>
    (state[kind+'s'] || []).map(data=>({kind,data}))).sort((a,b)=>Date.parse(b.data.at)-Date.parse(a.data.at));
}
function moment({kind,data:r}, mode='overview') {
  const key = remember(kind,r);
  const isRound = kind==='round', event = kind==='event', journal=mode==='activity';
  const heading = isRound ? 'Round #' + esc(r.id) + (journal ? ' verified' : '') : event ? esc(titleCase(r.type)) :
    kind==='gap' ? journal ? 'Coverage gap' : r.end ? 'Gap ended' : 'Open gap' : esc(kindInfo[kind][1]);
  const basis=mode==='rounds' ? state.roundClock?.[r.source+':'+r.id] : null;
  const hasClock=!!basis && basis.orderedBy!=='verification-only' && safeISO(basis.sortTime);
  const time=mode==='rounds' ? logOrder==='saved'?r.at:hasClock ? basis.sortTime : null : r.at;
  const sourceLabel={
    'history-clock':'History clock',
    'observed-start':'Start observed',
    'observed-close':'Close observed'
  }[basis?.orderedBy];
  const detail = isRound ? (r.backfill?'Backfilled · ':'') + labelFor(r) +
    (mode==='rounds'?' · '+(logOrder==='saved'?'Verified at':hasClock?sourceLabel:'Round time unknown'):journal?' · Verification time':'') :
    esc(event ? r.message : r.reason);
  const value = isRound || (r.value!=null && r.value!=='') ? val(r.value) : kind==='gap' ?
    (r.end ? duration((Date.parse(r.end)-Date.parse(r.start))/1000) : 'Open') : '';
  const ico = event && /recover|closed|restored/.test(r.type) ? 'check' : kindInfo[kind][0];
  const timeText=safeISO(time)?'<time datetime="' + esc(time) + '" title="' + stamp(time,true) + '">' + clock(time) + '<small>' +
    shortDay.format(new Date(time)) + '</small></time>' :
    '<span class="log-clock-unknown" title="No verified History clock or live timing">—</span>';
  return '<button class="moment ' + tint(r.source) + ' ' + kind + '" data-do="inspect" data-k="event-' +
    key + '" data-entry="' + key + '">' + timeText + '<span class="marker">' +
    icon(ico) + '</span><span class="alias">' + laneName(r.source) + '</span><span class="subject"><b>' + heading +
    '</b><small>' + detail + '</small>' + (isRound&&mode==='rounds'?observedTimes(r):'') + '</span><strong class="result">' + value + '</strong>' + icon('next') + '</button>';
}
const tabs = {all:'All',round:'Rounds',event:'Changes',gap:'Gaps',observation:'Unverified',conflict:'Conflicts'};
const activityLabels={...tabs,round:'Verifications',event:'Events'};
function filterButtons(full) {
  const opts = full ? Object.keys(tabs) : ['all','round','event','gap'];
  return '<div class="filters" role="group" aria-label="Activity type">' + opts.map(k =>
    '<button data-do="filter" data-k="tab-' + k + '" data-filter="' + k + '" aria-pressed="' +
    (k===(full?filter:quickFilter)) + '">' + (full?activityLabels:tabs)[k] + '</button>').join('') + '</div>';
}
let quickFilter = 'all';
function activity() {
  const all=timeline(), rows=all.filter(({kind})=>quickFilter==='all'||kind===quickFilter);
  const body=rows.length?rows.slice(0,7).map(item=>moment(item)).join(''):
    empty(all.length?'No matching activity':'No activity yet',
      all.length?'Choose a different filter to see more records.':'Verified rounds, handoffs and gaps will appear here.','history');
  return '<section class="panel timeline" aria-label="Shared timeline"><div class="section-head">' +
    '<h2>Shared timeline</h2>' + filterButtons(false) + '</div><div class="moments">' + body + '</div>' +
    '<a class="more-link" href="#log">Open flight log ' + icon('arrow') + '</a></section>';
}
function roundTimeline(){
  const rank=new Map((state.roundOrder??state.roundTimelineOrder??[]).map((key,i)=>[key,i]));
  const rows=(state.rounds??[]).map(data=>({kind:'round',data}));
  if(logOrder==='saved')return rows.sort(journalNewest);
  if(logOrder==='clock'){
    const time=r=>{
      const clock=state.roundClock?.[r.source+':'+r.id];
      return clock?.orderedBy!=='verification-only'&&safeISO(clock?.sortTime)?Date.parse(clock.sortTime):-Infinity;
    };
    return rows.sort(({data:a},{data:b})=>time(b)-time(a));
  }
  return rows.sort(({data:a},{data:b})=>
    (rank.get(a.source+':'+a.id)??Infinity)-(rank.get(b.source+':'+b.id)??Infinity)||
    Date.parse(b.at)-Date.parse(a.at));
}
// Canonical evidence is UTC; preserve ordering within a millisecond.
const journalKey=t=>String(t??'').replace(/(?:\.([0-9]+))?Z$/,(_,fraction='')=>'.'+fraction.padEnd(9,'0'));
function journalNewest(a,b) {
  const left=journalKey(a.data.at),right=journalKey(b.data.at);
  return left<right?1:left>right?-1:0;
}
const reconnectExpanded=new Set();
const restoredGap='History continuity restored. Unseen times and unrecovered rounds remain unknown.';
function reconnectEpisodes(records) {
  const recognized=records.filter(({kind,data:g})=>kind==='gap'&&/^([AB])(?:-\d+)?$/.test(g.source??'')&&
    g.id!=null&&g.account!=null&&safeISO(g.start)&&g.at===g.start&&
    (g.end===null||safeISO(g.end)&&journalKey(g.end)>=journalKey(g.start)));
  function inGap(g,t){
    const at=journalKey(t);
    return safeISO(t)&&at>=journalKey(g.start)&&(g.end===null||at<=journalKey(g.end));
  }
  function overlaps(a,b){
    return a.source===b.source&&
      (a.end===null||journalKey(a.end)>=journalKey(b.start))&&
      (b.end===null||journalKey(b.end)>=journalKey(a.start));
  }
  const consumed=new Set(),episodes=[];
  for(const gapRow of recognized){
    const g=gapRow.data;
    if(recognized.some(other=>other!==gapRow&&overlaps(other.data,g)))continue;
    const events=records.filter(({kind,data:e})=>kind==='event'&&e.source===g.source&&e.account===g.account&&inGap(g,e.at));
    const retries=events.filter(x=>x.data.type==='reconnect');
    const ending=events.filter(({data:e})=>e.type==='gap_closed'&&e.at===g.end&&e.evidence?.gap?.id===g.id&&
      e.evidence.gap.source===g.source&&e.evidence.gap.start===g.start&&e.evidence.gap.end===g.end&&
      e.evidence.gap.resolution===g.resolution&&e.message===g.resolution);
    // A capped recent-activity window can lose either end of an episode. In that
    // case retain the original records instead of implying a verified link.
    if(!retries.length||(g.end!==null&&ending.length!==1))continue;
    const members=[gapRow,...retries,...ending].sort(journalNewest);
    for(const member of members)consumed.add(member);
    episodes.push({kind:'reconnect-summary',data:{...g,at:members[0].data.at},members,
      confirmed:g.end!==null&&g.resolution===restoredGap});
  }
  return [...records.filter(item=>!consumed.has(item)),...episodes].sort(journalNewest);
}
function reconnectMoment(item) {
  const g=item.data,key='reconnect-'+encodeURIComponent([g.source,g.id,g.start].join('|'));
  const expanded=reconnectExpanded.has(key);
  const grouped=item.members.filter(member=>filter==='all'||filter===member.kind);
  const status=item.confirmed?'Continuity confirmed':g.end?'Gap closed · continuity unconfirmed':'Open gap · continuity unconfirmed';
  const elapsed=g.end?duration((Date.parse(g.end)-Date.parse(g.start))/1000):'';
  return '<div class="reconnect-episode '+tint(g.source)+'" data-k="'+key+'">'+
    '<button type="button" class="reconnect-summary" data-do="reconnect-expand" data-k="'+key+'-toggle" data-reconnect="'+key+
    '" aria-expanded="'+expanded+'" aria-controls="'+key+'-records">'+
    '<span class="reconnect-glyph">'+icon(item.confirmed?'verified':'retry')+'</span>'+
    '<span class="reconnect-title"><b>'+laneName(g.source)+' reconnect</b><small>'+stamp(g.start)+'</small></span>'+
    '<span class="reconnect-status '+(item.confirmed?'reconnect-confirmed':'')+'"><b>'+status+'</b>'+
    (elapsed?'<small>'+esc(elapsed)+' recorded gap</small>':'')+'</span>'+
    '<span class="reconnect-chevron">'+icon('next')+'</span></button>'+
    '<div id="'+key+'-records" class="reconnect-records" aria-label="Reconnect evidence"'+(expanded?'':' hidden')+'>'+
    (item.confirmed?'<p>Continuity was verified. Unseen times and unrecovered rounds remain unknown.</p>':'')+
    grouped.map(member=>moment(member,'activity')).join('')+'</div></div>';
}
function roundTools(n){
  const active=roundQuery||timingFilter!=='all'||laneFilter!=='all';
  const select=(id,caption,options,value)=>'<label class="select-label"><span class="sr-only">'+caption+'</span><select id="'+id+'" aria-label="'+caption+'">'+
    Object.entries(options).map(([k,label])=>'<option value="'+k+'"'+(value===k?' selected':'')+'>'+label+'</option>').join('')+'</select></label>';
  return '<div class="round-tools" data-k="round-tools"><label class="round-search">'+icon('inspect')+
    '<input type="search" id="roundSearch" autocomplete="off" maxlength="48" placeholder="Round ID or multiplier" aria-label="Search recent rounds" value="'+esc(roundQuery)+'"></label>'+
    select('timingFilter','Timing and recovery',timingOptions,timingFilter)+
    select('logOrder','Round order',{feed:'Feed order',clock:'Round time',saved:'Verified time'},logOrder)+
    '<span class="round-count" role="status">'+num(n)+' of '+num(state.rounds.length)+' recent rounds</span>'+
    '<button type="button" class="text-link" data-do="reset-search"'+(active?'':' hidden')+'>Clear filters</button></div>';
}
function logSections(){
  const isRounds=logMode==='rounds', all=timeline(), eligible=isRounds?roundTimeline():reconnectEpisodes(all);
  const rows=eligible.filter(({kind,data,members})=>(isRounds||filter==='all'||filter===kind||
    members?.some(member=>member.kind===filter)) &&
    (laneFilter==='all'||data.source===laneFilter)&&(!isRounds||matchesRound(data)));
  const pageSize=24,n=Math.max(1,Math.ceil(rows.length/pageSize)),current=Math.min(pageNumber,n-1);
  const body=rows.length?rows.slice(current*pageSize,(current+1)*pageSize)
    .map(item=>item.kind==='reconnect-summary'?reconnectMoment(item):moment(item,logMode)).join(''):
    empty(eligible.length?'No matching records':isRounds?'No verified rounds yet':'No activity yet',
      eligible.length?'Choose a different history or filter.':isRounds?'Verified results will appear here.':'Verifications, recovery events and gaps will appear here.','history');
  const choices=[...new Set(['all',...state.lanes.map(l=>l.source),...all.map(x=>x.data.source).filter(Boolean),
    ...(laneFilter==='all'?[]:[laneFilter])])];
  const ranges=isRounds
    ?logOrder==='saved'?'Sorted by the time each card was verified. A recovered round can appear here after newer rounds.':logOrder==='feed'?'Feed order preserves late cards in their verified position within each lane. Times are shown in SAST.':'Newest round clock first (SAST): the History clock as displayed, or an observed start or close if no History clock was saved. The History clock is not a verified start or close. Rounds without timing appear last.'
    :'Newest journal entry first (SAST). A round appears here when the recorder verifies it, even if it played earlier. Reconnect summaries can be expanded to see the original evidence.';
  const modes='<div class="log-modes" role="group" aria-label="Flight Log view">'+
    [['rounds','Rounds'],['activity','Recorder Activity']].map(([k,label])=>
      '<button data-do="log-mode" data-mode="'+k+'" data-k="log-mode-'+k+'" aria-pressed="'+
      (logMode===k)+'" aria-controls="logRecords">'+label+'</button>').join('')+'</div>';
  return '<section class="panel timeline flight-log" aria-label="Flight Log records">' +
    '<div class="log-toolbar">'+modes+'<label class="select-label">History <select id="laneFilter">' + choices.map(source=>
      '<option value="' + esc(source) + '"' + (laneFilter===source?' selected':'') + '>' +
      (source==='all'?'All histories':laneName(source)+(tint(source)==='neutral'?' · '+esc(source):''))+'</option>').join('')+
    '</select></label></div>'+(isRounds?roundTools(rows.length):'')+
    '<details class="log-basis" data-k="basis-'+logMode+'"><summary>'+ (isRounds?
      (logOrder==='feed'?'About feed order':logOrder==='saved'?'About verification times':'About round times'):'About recorder activity')+'</summary><p>'+ranges+'</p></details>' +
    (!isRounds?'<div class="log-filters">'+filterButtons(true)+'</div>':'')+
    '<div class="moments" id="logRecords" aria-label="'+(isRounds?'Round chronology':'Recorder activity by journal time')+'">'+body+'</div>'+
    (n>1?'<div class="pagination"><button data-do="prev"'+(!current?' disabled':'')+
      '>Previous</button><span>'+(current+1)+' / '+n+'</span><button data-do="next"'+
      (current>=n-1?' disabled':'')+'>Next</button></div>':'')+'</section>';
}

function empty(title,help,symbol) {
  return '<div class="empty">' + icon(symbol) + '<strong>' + title + '</strong><p>' + help + '</p></div>';
}
function healthContent(full=false) {
  const h = state.health;
  const rows = [
    ['Recorder memory',h.memoryMB==null?'—':num(h.memoryMB)+' MiB'],['Disk free',h.freeGB==null?'—':num(h.freeGB,1)+' GiB'],
    ['Capture queue',num(h.queue)+' / '+num(h.capacity)],['Uptime',duration(h.uptimeSec)]
  ];
  const totals = [['Verified',state.counts.rounds,'round'],['Unverified',state.counts.observations,'observation'],
    ['Recorded gaps',state.counts.gaps,'gap'],['Conflicts',state.counts.conflicts,'conflict']];
  return '<section class="panel health"><div class="section-head"><h2>Recorder health</h2>' +
    (full ? icon('health') : '<a class="icon-link" href="#health" aria-label="View recorder health">' + icon('out') + '</a>') +
    '</div><div class="telemetry"><div class="tele-row label-row"><span>Source</span><span>Reads/s</span>' +
    '<span>Last read</span><span>Verified</span></div>' + state.accounts.filter(a=>full || a.source ||
      state.lanes.some(l=>l.account===a.account)).map(a=>{
        const source = state.lanes.find(l=>l.account===a.account)?.source;
        return '<div class="tele-row ' + tint(source) + '"><b>' +
          (source ? laneName(source) : currentLabel(a.account)) + '</b><span>' + (stale?'—':num(a.rate,1)) +
          '</span><span title="' + stamp(a.lastSampleAt,true) + '">' + esc(age(a.lastSampleAt)) +
          '</span><span title="' + stamp(a.lastVerifiedAt,true) + '">' + esc(age(a.lastVerifiedAt)) + '</span></div>';
      }).join('') + '</div><dl class="metrics">' + rows.map(([key,v]) =>
        '<div><dt>' + key + '</dt><dd>' + v + '</dd></div>').join('') + '</dl>' +
    (h.lastError ? '<div class="warning">' + icon('gap') + '<span>Last error<br>' + esc(h.lastError) + '</span></div>' :
      (full?'<p class="muted">No error reported by the recorder.</p>':'')) + '</section>' +
    '<section class="panel totals"><div class="section-head"><h2>Evidence</h2>' +
    '<a class="icon-link" href="#exports" aria-label="Open flight exports">' + icon('download') + '</a></div>' +
    totals.map(([title,v,k])=>'<button data-do="show" data-filter="' + k + '">' + title +
      '<b>' + num(v) + '</b>' + icon('next') + '</button>').join('') + '</section>';
}

function measurement(p){
  const seconds=n=>Number.isFinite(n)?(n/1000).toFixed(3)+' s':'—';
  const values=p.gapsMs??[];
  const summary=p.status==='complete'?'Complete':p.status==='running'?'Measuring':'Stopped';
  return '<section class="panel timing-pilot"><div><div class="eyebrow">'+laneName(p.lane)+' · '+summary+'</div>'+
    '<b>'+p.count+' of '+p.target+' clean transitions</b><p class="muted">Close to next start · first visible cues</p>'+
    (values.length?'<details><summary>Individual gaps</summary><p class="mono">'+values.map(seconds).join(' · ')+'</p></details>':'')+'</div>'+
    '<div><div class="pilot-lights" aria-hidden="true">'+Array.from({length:p.target},(_,i)=>'<i'+(i<p.count?' class="lit"':'')+'></i>').join('')+'</div>'+
    '<p class="muted pilot-stats">Median '+seconds(p.medianMs)+(p.rangeMs?' · Range '+p.rangeMs.map(seconds).join(' to '):'')+'</p>'+
    (p.breaks&&!p.gapsMs?.length?'':'<small class="muted">Best consecutive run · '+p.current+' current</small>')+
    '</div></section>';
}
function timingPilotStrip(){return state.timingPilot?measurement(state.timingPilot):'';}
function transitionPanels(){
  return state.transitions?.length?'<div class="health-grid runs">'+state.transitions.map(measurement).join('')+'</div>':'';
}
function archiveDownload(path){
  return stale?' aria-disabled="true"':' href="/api/'+path+suffix+'"';
}
function sessionReceiptCard(){
  const receipts=(state.sessionReceipts??[]).filter(r=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.id));
  if(!receipts.length)return '';
  const latest=[...new Map([...receipts].reverse().map(r=>[r.source[0],r])).values()]
    .sort((a,b)=>Date.parse(b.endedAt)-Date.parse(a.endedAt)).slice(0,2);
  const reason={stopped:'Stopped',paused:'Paused',shutdown:'Recorder closed','new-history':'History separated'};
  return '<section class="panel session-receipts" aria-labelledby="receiptTitle"><div class="section-head">'+
    '<div><h2 id="receiptTitle">Session receipts</h2><p class="muted">What each lane captured before it stopped.</p></div>'+icon('file')+'</div>'+
    '<div class="receipt-grid">'+latest.map(r=>'<article class="receipt-lane" data-k="receipt-'+esc(r.id)+'"><div class="receipt-label"><b>'+
      laneName(r.source)+'</b><span>'+esc(reason[r.reason]??'Ended')+'</span></div>'+
      '<p class="receipt-time">'+esc(stamp(r.startedAt))+' → '+esc(stamp(r.endedAt))+'</p>'+
      '<dl class="receipt-counts">'+[['Rounds saved',r.rounds],['Fully timed',r.timed],
        ['Recovered from History',r.recoveredFromHistory],['Gaps still open',r.openGaps??(r.openGap?1:0)]]
      .map(([label,n])=>'<div><dt>'+label+'</dt><dd>'+(Number.isSafeInteger(n)?num(n):'<small>Not tracked</small>')+'</dd></div>').join('')+'</dl>'+
      '<div class="receipt-foot"><span class="'+(r.openGap?'receipt-gap':'')+'">'+
      (r.openGap?'Gap still open at stop':'No gap open at stop')+'</span>'+
      '<a class="button" download'+archiveDownload('session-receipt/'+esc(r.id)+'.zip')+'>'+
      icon('download')+'Export session</a></div></article>').join('')+
    '</div><p class="receipt-note muted">Fully timed means both start and close were observed. Recovery counts only confirmed History recovery, not ordinary catch-up. Open gaps do not indicate how many rounds were missed.</p></section>';
}
function overview() {
  const count = stale ? null : state.coverage;
  const stopped = !state.accounts.some(a=>!['stopped','standby','paused'].includes(a.status));
  const issues = state.accounts.filter(a=>(a.status==='ready' && a.proofStalled) || ['blocked','login','error','disconnected','stalled','away','unmatched','duplicate'].includes(a.status));
  const title = stale ? 'Recorder offline' : count===2 ? 'Both histories covered' :
    count===1 ? 'One history covered' : stopped ? 'Recording idle' : 'No confirmed coverage';
  const c = state.comparison;
  const summary = stale ? 'Last update ' + stamp(state.now) : stopped && !count ?
    (operator()?'Start each lane to observe its visible history.':'Waiting for a lane to start.') : verdict(c);
  return '<section class="lead" data-k="overview"><div class="heading"><div class="eyebrow">History coverage ' +
    '<span class="coverage">' + num(count) + ' / 2</span><span class="segments" aria-hidden="true">' +
    state.lanes.map(l=>'<i title="' + laneName(l.source) + '" class="' + tint(l.source) +
      (!stale && l.covered ? ' present' : '') + '"></i>').join('') + '</span></div>' +
    '<h1>' + title + '</h1><div class="lead-sub">' + summary +
    (!stale && c && !stopped ? '<button data-do="compare" class="text-link">Inspect evidence ' + icon('out') + '</button>':'') +
    '</div></div><div class="overview-tools">'+timingSummary()+'<div class="lead-actions">' +
    (operator() && !stale && !fixture() ? action('replay','','View replay','history') : '') +
    (operator() ? action('stopAll','','Stop all','stop','stop global') : '') + '</div></div></section>' +
    ((!stale && (issues.length || state.health.lastError)) ?
      '<div class="attention">' + icon('gap') + '<span>' + (state.health.lastError ?
        esc(state.health.lastError) : issues.map(a=>currentLabel(a.account)+' · '+(a.proofStalled && a.status==='ready'?'Proof stalled':accountState(a))).join(' &nbsp; / &nbsp; ')) +
        '</span><a href="#health">Details ' + icon('next') + '</a></div>' : '') +
    '<div class="airspace"><div class="lanes">' + state.lanes.map(renderLane).join('') + '</div>' + tray() +
    '</div>' + timingPilotStrip() + sessionReceiptCard() + '<div class="board">' + activity() + '<aside>' + healthContent() + '</aside></div>';
}

let archiveClockAnchor=0;
function freshness(saved){
  const host=Date.parse(state.now);
  if(!safeISO(saved))return 'No verified rounds saved';
  const age=Math.max(0,host-Date.parse(saved)+(fixture()||!archiveClockAnchor?0:Math.max(0,Date.now()-archiveClockAnchor)));
  const seconds=Math.floor(age/1000);
  const elapsed=seconds<1?'just now':seconds<60?seconds+'s ago':seconds<3600?Math.floor(seconds/60)+'m ago':Math.floor(seconds/3600)+'h ago';
  return 'Last round saved · '+elapsed;
}
function updateArchiveClock(){
  const text=$('archiveFreshness');
  if(text?.dataset.live==='1'&&state&&!stale)text.textContent=freshness(text.dataset.at);
}
let archivePreviewState=null;
function previewKey(day){
  // Replay downloads describe the complete fixture, not the playback cursor.
  if(preview||state.mode==='replay')return 'replay/archive/'+day;
  const sastDate=at=>safeISO(at)?new Date(Date.parse(at)+7200000).toISOString().slice(0,10):null;
  const relevant=(state.gaps??[]).filter(g=>{
    const start=sastDate(g.start),end=sastDate(g.end);
    return start&&start<=day&&(!end||end>=day);
  }).map(g=>[g.source,g.start,g.end]);
  return JSON.stringify([state.archiveLastSaved?.[day]??null,relevant,
    (state.rounds??[]).map(r=>[r.source,r.id,completeTiming(r)])]);
}
function archivePreview(current){
  const item=archivePreviewState?.day===current?archivePreviewState:null;
  const data=item?.data,failed=item?.error;
  const pending=!stale&&!failed&&(!data||item.key!==previewKey(current)||item.pending);
  const retry=failed&&!stale?'<button type="button" data-do="retry-archive-preview">Retry preview</button>':'';
  const status=stale ? data?'Last loaded preview · recorder offline':'Preview unavailable while the recorder is offline' :
    failed ? data?'Last loaded preview · couldn’t refresh':'Couldn’t load the day preview' :
    pending ? data?'Updating preview…':'Loading day preview…' : '';
  const totals=(data?.lanes??[]).reduce((n,r)=>({rounds:n.rounds+r.rounds,timed:n.timed+r.timed,recovered:n.recovered+r.recovered}),
    {rounds:0,timed:0,recovered:0});
  const summary='<div class="archive-summary"><div><b>'+num(totals.rounds)+'</b> saved</div><div><b>'+num(totals.timed)+
    '</b> fully timed</div><div><b>'+num(totals.recovered)+'</b> recovered</div></div>';
  const rows=(data?.lanes??[]).map(r=>
    '<tr><th scope="row">'+(/^([AB])(-[0-9]+)?$/.test(r.lane)?laneName(r.lane):esc(r.lane))+'</th>'+
      '<td>'+num(r.rounds)+'</td><td>'+num(r.timed)+'</td><td>'+num(r.recovered)+'</td><td>'+num(r.sessions)+'</td><td>'+num(r.gaps)+
      (r.openGaps?'<small>'+num(r.openGaps)+' open</small>':'')+'</td></tr>').join('');
  return '<section class="archive-preview" aria-labelledby="archivePreviewTitle" data-preview-day="'+esc(current)+'">'+
    '<div class="archive-preview-head"><h3 id="archivePreviewTitle">Day preview</h3>'+retry+'</div>'+
    '<p class="archive-preview-status" role="status"'+(status?'':' hidden')+'>'+status+'</p>'+
    (rows?summary+'<table aria-label="Archive counts by lane"><thead><tr><th scope="col">Lane</th><th scope="col">Saved</th><th scope="col">Timed</th><th scope="col">Recovered</th>'+
      '<th scope="col">Sessions</th><th scope="col">Gaps</th></tr></thead><tbody>'+rows+'</tbody></table>'+
      '<p class="archive-preview-note">Timed rounds have both screen cues. Recovered rounds came from verified History after an interruption. A gap can span several rounds.</p>':
      data?'<p class="archive-preview-note">No saved rounds, sessions or recorded gaps for this date.</p>':'')+'</section>';
}
function refreshArchivePreview(){
  const day=$('deck').querySelector('.archive-preview')?.dataset?.previewDay;
  if(!day||stale||!state||signedOut||document.hidden)return;
  const key=previewKey(day);
  if(archivePreviewState?.day!==day)archivePreviewState={day};
  const item=archivePreviewState;
  if(item.pending||item.key===key&&(item.data||item.error)||
    item.loadedAt&&Date.now()-item.loadedAt<6000)return;
  item.pending=true;item.key=key;item.error=false;
  request('archive/'+day+'/preview'+suffix,undefined,5500).then(data=>{
    if(archivePreviewState!==item)return;
    if(data.date!==day||!Array.isArray(data.lanes)||data.lanes.some(r=>!r||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(r.lane)||
      ![r.rounds,r.timed,r.recovered,r.sessions,r.gaps,r.openGaps].every(n=>Number.isSafeInteger(n)&&n>=0)||r.openGaps>r.gaps||r.timed>r.rounds||r.recovered>r.rounds))
      throw Error('Unexpected archive preview');
    item.data=data;
  }).catch(()=>{
    if(archivePreviewState===item)item.error=true;
  }).finally(()=>{
    if(archivePreviewState!==item)return;
    item.pending=false;item.loadedAt=Date.now();
    if(state&&!signedOut&&page()==='exports')render();
  });
}
function exportsView() {
  const days=(state.archiveDays??[...new Set((state.hours??[]).map(x=>x.hour.slice(0,10)))])
    .filter(d=>/^\d{4}-\d\d-\d\d$/.test(d));
  const current=days.includes(archiveDay)?archiveDay:days[0];
  const saved=state.archiveLastSaved?.[current];
  const today=new Date(Date.parse(state.now)+7200000).toISOString().slice(0,10);
  const currentDay=current===today&&!stale;
  const freshnessText=!safeISO(saved)?'No verified rounds saved':currentDay?freshness(saved):'Last round saved · '+stamp(saved);
  const option=(kind,title,desc,caption,glyph)=>'<div class="export-row archive-option archive-'+kind+'" data-k="archive-'+kind+'">'+
    '<span class="file-glyph">'+icon(glyph)+'</span><div><b>'+title+'</b><p class="muted">'+desc+'</p></div>'+
    '<div class="controls"><a class="button" download'+archiveDownload('archive/'+current+'/'+kind+'.zip')+'>'+icon('download')+caption+'</a></div></div>';
  return pageTitle('Flight Deck exports','Choose a day and download only what you need. All dates and times use SAST (UTC+02:00).')+
   '<section class="panel exports"><div class="section-head"><div class="archive-title"><h2>Day archive</h2>'+
   (current?'<span id="archiveFreshness" class="archive-freshness" data-live="'+(currentDay?'1':'0')+'" data-at="'+esc(saved??'')+'"'+
      (safeISO(saved)?' title="'+esc(stamp(saved,true))+'"':'')+'>'+esc(freshnessText)+'</span>':'')+'</div>'+
   (current?'<label class="select-label">Date <select id="archiveDay" aria-label="Archive date">'+days.map(d=>'<option value="'+d+'"'+(current===d?' selected':'')+'>'+d+'</option>').join('')+'</select></label>':'')+
   '</div>'+(current?
     archivePreview(current)+option('rounds','Rounds Only','History date and time, plus the final multiplier. Lane histories stay separate.','Export Rounds Only','file')+
     option('details','Round Details','Official round IDs, observed boundaries and any recorded gaps.','Export Round Details','verified')+
     option('diagnostics','Recorder Logs','Errors, retries and verification evidence for troubleshooting.','Export Diagnostics','history')
     :empty('No archived days','A saved event or round will start the archive.','file'))+
   '</section>'+(!fixture()&&!state.counts?.rounds
     ?'<p class="muted archive-first-run"><b>This recorder has no saved rounds yet.</b> If you opened a new copy, earlier archives stay in the previous recorder folder. This copy doesn’t move or merge them.</p>':'')+
   '<p class="muted">Downloads are grouped by year, month and day. History time is not labeled as start or close. Existing hourly archives stay on disk.</p>';
}
function pageTitle(title,subtitle) {
  return '<div class="lead" data-k="' + page() + '"><div class="heading"><h1>' + title +
    '</h1><p class="lead-sub">' + subtitle + '</p></div></div>';
}
function historyStatus(a){
  const lane=state.lanes.find(l=>l.account===a.account);
  if(!lane||stale)return '';
  const saving=a.status==='ready'&&a.proofFresh?'last saved '+clock(a.lastVerifiedAt)+' SAST':
    a.status==='ready'?'waiting for a verified card':
    a.status==='unmatched'?'on hold for feed confirmation':
    a.status==='paused'||a.status==='stopped'?a.status:'on hold';
  return 'History '+saving+' · Live timing '+liveTimingLabels[liveTimingKey(a)][0]+
    (lane.unresolvedHistory?' · Open gap in History':'')+'. ';
}
function healthView() {
  return pageTitle('Recorder health','A read checks the rendered game. Only a confirmed ID and final count as a verified round.') +
    statusTracks()+transitionPanels()+'<div class="health-grid">' + healthContent(true) + '</div><section class="panel accounts">' +
    '<div class="section-head"><h2>Account sessions</h2>' + icon('lock') + '</div>' +
    state.accounts.map(a=>'<button class="' + tint(state.lanes.find(l=>l.account===a.account)?.source) +
      '" data-do="account" data-account="' + esc(a.account) + '">' +
      '<b>' + currentLabel(a.account) + '</b><span class="status ' + tone(a) + '"><i></i>' +
      accountState(a) + '</span><small>' + esc(historyStatus(a)) +
      esc(recoveryStatus(a)?.next || a.reason || (a.released?'Released':'Release not confirmed')) + '</small>' + icon('next') + '</button>').join('') +
    '</section><section class="panel console"><div class="section-head"><h2>Event console</h2><span class="eyebrow">SAST</span></div>' +
    (state.events.length ? state.events.slice(0,25).map(r=>'<button class="' + tint(r.source) +
      '" data-do="inspect" data-entry="' + remember('event',r) + '"><time>' + clock(r.at) +
      '</time><span>' + esc(r.source) + '</span><b>' + esc(r.type) + '</b><span>' + esc(r.message) + '</span></button>').join('') :
      empty('No diagnostic events','Recorder events will appear here.','activity')) + '</section>';
}

let replayFrames, replayIndex=0, replayTimer;
function pausePlayback(){
  clearInterval(replayTimer);
  replayTimer=null;
}
function frameAt(i) {
  if(!replayFrames)return;
  replayIndex=Math.min(replayFrames.length-1,Math.max(0,i));
  if(replayIndex===replayFrames.length-1)pausePlayback();
  state=replayFrames[replayIndex];
  render();
}
function playbackBar() {
  if(!replayFrames)return '';
  const last=replayFrames.length-1;
  const scrub='<div class="replay-track" role="group" aria-label="Replay moments">'+replayFrames.map((f,i)=>
    '<button data-k="seek-'+i+'" data-do="seek" data-index="'+i+'" class="'+(i<=replayIndex?'reached':'')+
    '" aria-label="Moment '+(i+1)+' · '+esc(f.label)+'" title="'+esc(f.label)+'" aria-pressed="'+(i===replayIndex)+'"><i></i></button>').join('')+'</div>';
  return '<div class="playback"><div class="controls">'+
    '<button data-do="step-back" aria-label="Previous moment"'+(!replayIndex?' disabled':'')+'>‹</button>'+
    '<button data-do="play" class="primary">'+icon(replayTimer?'pause':'play')+(replayTimer?'Pause':replayIndex===last?'Replay':'Play')+'</button>'+
    '<button data-do="step-forward" aria-label="Next moment"'+(replayIndex===last?' disabled':'')+'>›</button></div>'+
    '<span class="moment-label"><b>'+num(replayIndex+1)+' / '+num(last+1)+'</b>'+esc(state.label)+'</span>'+scrub+'</div>';
}
const flyingAircraft=new Map();
const newestCloseSeen=new Map();
const reducedMotion=()=>!!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
function aircraftGraphic(cls){
  const layer=(name,style)=>'<svg class="'+style+'" aria-hidden="true" viewBox="0 0 320 216"><use href="/airframe.svg#'+name+'"/></svg>';
  return '<div class="flight-scene '+(cls==='airframe'?'lane-art':'sample-art')+'" aria-hidden="true">'+
    layer('instruments','instruments')+
    '<svg class="dial" viewBox="0 0 320 216" fill="none" stroke="currentColor">'+
    '<circle class="heading" cx="172" cy="108" r="104" stroke-width="1.5" stroke-dasharray="20 143.36" stroke-dashoffset="10"/>'+
    '<path d="M5 211 Q55 204 92 176 T172 108 L253 0" opacity=".38" stroke-dasharray="4 6"/>'+
    '<path class="runway" d="M5 211 Q55 204 92 176 T172 108 L253 0" stroke-width="2" pathLength="100" stroke-dasharray="10 90"/>'+
    '<path d="M56 104v8m-4-4h8m224 0h8m-4-4v8M172 0v9m0 198v9"/>'+
    '<g class="flight-trails" stroke-linecap="round"><path pathLength="100" d="M142 151C174 114 245 106 305 -100"/>'+
    '<path pathLength="100" d="M178 175C215 123 270 119 320 -94"/></g></svg>'+
    layer('ground-shadow','ground-shadow')+layer('plan',cls)+'</div>';
}
function animateAircraft(plane,key) {
  if(!plane?.animate||!motionEnabled||reducedMotion())return;
  flyingAircraft.get(key)?.cancel();
  const opacity=Number(getComputedStyle(plane).opacity);
  const span=plane.clientWidth || 280;
  // The drawing points 36 degrees east of north. Pitch and bank about its
  // local wing and fuselage axes. The compass stays fixed to the card.
  const leg=(offset,x,y,z,heading,pitch,bank,size,alpha=1)=>({
    transform:'perspective(520px) translate3d('+(x*span)+'px,'+(y*span)+'px,'+z+'px) rotateZ('+heading+
      'deg) rotateX('+pitch+'deg) rotateY('+bank+'deg) rotateZ(-36deg) scale('+size+')',
    offset,opacity:opacity*alpha
  });
  const flight=[
    leg(0,0,0,0,36,0,0,1),
    leg(.13,.013,-.012,3,41,-3,4,1),
    leg(.27,.048,-.046,18,46,-12,19,1.045),
    leg(.39,.128,-.104,23,53,-19,36,1.04),
    leg(.51,.238,-.203,2,44,-24,43,.96),
    leg(.62,.327,-.384,-26,29,-16,22,.83,.96),
    leg(.70,.43,-.62,-80,22,-9,8,.68,.45),
    leg(.78,.532,-.93,-130,18,-5,0,.55,0),
    leg(.79,0,0,0,36,0,0,1,0),
    leg(.85,0,0,0,36,0,0,1,0),
    leg(1,0,0,0,36,0,0,1)
  ];
  const config={duration:1000,easing:'linear'};
  const animation=plane.animate(flight,config);
  const shadow=plane.parentElement?.querySelector('.ground-shadow')?.animate?.([
    {transform:'translate(0,0)',opacity:1,offset:0},
    {transform:'translate(7%,-1%) scale(.94)',opacity:.7,offset:.27},
    {transform:'translate(20%,-5%) scale(.64)',opacity:0,offset:.53},
    {transform:'translate(0,0)',opacity:0,offset:.85},
    {transform:'translate(0,0)',opacity:1,offset:1}
  ],config);
  shadow?.finished.catch(()=>{});
  const trails=plane.parentElement?.querySelector('.flight-trails')?.animate?.([
    {strokeDashoffset:'100',opacity:0},{strokeDashoffset:'99',opacity:0,offset:.12},
    {strokeDashoffset:'81',opacity:.72,offset:.37},{strokeDashoffset:'32',opacity:.36,offset:.61},
    {strokeDashoffset:'-60',opacity:0,offset:.77},{strokeDashoffset:'-100',opacity:0}
  ],config);
  trails?.finished.catch(()=>{});
  const group={cancel(){animation.cancel();shadow?.cancel();trails?.cancel();}};
  flyingAircraft.set(key,group);
  animation.finished.catch(()=>{}).finally(()=>{if(flyingAircraft.get(key)===group)flyingAircraft.delete(key)});
}
function flightAnimation(previous,next,wasOffline) {
  const canPlay=motionEnabled&&!wasOffline&&previous?.mode==='live'&&next.mode==='live'&&!preview&&
    !document.hidden&&page()==='overview'&&!reducedMotion()&&
    !$('panel')?.open&&!$('deckSettings')?.matches?.(':popover-open');
  const host=Date.parse(next.now);
  for(const lane of next.lanes){
    const close=Date.parse(lane.lastObservedClose);
    if(!lane.account||!Number.isFinite(host)||!Number.isFinite(close)||close>host)continue;
    const before=previous?.lanes.find(l=>l.source===lane.source);
    const key=lane.source+':'+lane.account;
    const seen=newestCloseSeen.get(key)??-Infinity;
    if(close<=seen)continue;
    // Consume the observation even while away, offline or on first load. Trust
    // the recorder's explicit close field, not the previous UI poll timestamp.
    newestCloseSeen.set(key,close);
    if(newestCloseSeen.size>64)newestCloseSeen.delete(newestCloseSeen.keys().next().value);
    if(!canPlay||!before?.covered||before.account!==lane.account||!lane.covered||
      close<=Date.parse(before.lastObservedClose)||host-close>3500||host-Date.parse(previous.now)>4500)continue;
    const plane=[...document.querySelectorAll('.lane[data-k]')].find(el=>el.dataset.k==='lane-'+lane.source)?.querySelector('.airframe');
    animateAircraft(plane,key);
  }
}
function cancelFlightMotion(){for(const a of flyingAircraft.values())a.cancel();flyingAircraft.clear()}
window.matchMedia?.('(prefers-reduced-motion: reduce)')?.addEventListener?.('change',event=>{
  if(event.matches)cancelFlightMotion();
  if(state)render();
});
function previewFlightMotion(){
  if(!motionEnabled||reducedMotion()||document.hidden)return;
  animateAircraft($('deckSettings')?.querySelector('.flyaway-sample-plane'),'settings-preview');
}
function deckSettings(){
  const reduced=reducedMotion();
  return '<button type="button" class="settings-gear square" popovertarget="deckSettings" aria-label="Dashboard settings" title="Dashboard settings">'+icon('gear')+'</button>'+
    '<section id="deckSettings" class="deck-settings" popover aria-label="Dashboard settings">'+
      '<header><div><strong>Dashboard settings</strong><p>Preferences for this browser.</p></div><button class="square" popovertarget="deckSettings" popovertargetaction="hide" aria-label="Close settings">'+icon('close')+'</button></header>'+
      '<div class="preference" role="group" aria-label="Theme"><b>Theme</b><div class="theme-options">'+
      ['light','dark'].map(v=>'<button type="button" data-do="theme" data-theme-choice="'+v+'" aria-pressed="'+(theme===v)+'">'+(v==='light'?'Light':'Dark')+'</button>').join('')+
      '</div></div><div class="preference"><div><b>Animations</b>'+(reduced?'<small>Reduced motion is on in your system settings.</small>':'')+'</div>'+
      '<button type="button" class="motion-switch" role="switch" aria-label="Animations" aria-checked="'+motionEnabled+'" data-do="motion"><span aria-hidden="true"></span><b>'+
      (motionEnabled?'On':'Off')+'</b></button></div>'+
      '<div class="flyaway-preview"><div class="flyaway-stage">'+aircraftGraphic('flyaway-sample-plane')+'</div>'+
      '<div><button type="button" class="flyaway-button" data-do="flyaway-preview" aria-describedby="flyawaySampleNote"'+
      (!motionEnabled||reduced?' disabled':'')+'>'+icon('play')+'Preview fly-away</button>'+
      '<small id="flyawaySampleNote">'+(reduced?'Preview paused by system reduced motion.':
        motionEnabled?'Sample only · does not affect recording.':'Turn on animations to preview. Does not affect recording.')+
      '</small></div></div><div class="hotkeys"><b>Keyboard shortcuts</b><div>Find a recent round <kbd>/</kbd></div><div>Review rounds in feed order <kbd>← →</kbd></div><div>Close panel <kbd>Esc</kbd></div></div></section>';
}
function render() {
  if (!state) return;
  if(document.documentElement?.dataset)document.documentElement.dataset.motion=motionEnabled?'on':'off';
  entries = new Map();
  const current = page();
  const role = operator() ? 'Operator' : remote() ? 'Remote control' : 'Read only';
  for (const a of document.querySelectorAll('nav a')) {
    if (a.hash==='#'+current) a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current');
  }
  paint('session','<button class="find-round" data-do="find" aria-label="Find a round" aria-keyshortcuts="Control+k Meta+k /" title="Find a round (Ctrl+K)">'+icon('inspect')+'<span>Find round</span><kbd>Ctrl K</kbd></button><span class="top-time">' + icon('clock') + '<b>' + clock(state.now) +
    '</b> SAST</span><button class="session" data-do="session" aria-label="Session and account options">' +
    icon('account') + '<span>' + role + '</span>' + icon('more') + '</button>' +
    deckSettings());
  paint('mode',fixture() ? '<div class="rehearsal shell"><div class="fixture" role="status">' + icon('history') +
    '<b>' + (preview || state.mode==='replay'?'Replay':'Test fixture') + '</b> · Simulated data' +
    (preview?'<a href="/">Exit replay ' + icon('out') + '</a>':'') + '</div>' + playbackBar() + '</div>' : '');
  $('outage').hidden = !stale;
  if (stale) paint('outage','<div class="shell">' + icon('gap') + '<span>Offline · Showing the last response from ' +
    stamp(state.now) + '. Current activity is unknown.</span><button data-do="refresh">Reconnect</button></div>');
  paint('deck',current==='overview' ? overview() : current==='log' ?
    pageTitle('Flight log','Select a round for timing and card evidence. Recorder Activity shows verifications, gaps and account changes.') + logSections()
    : current==='exports' ? exportsView() : healthView());
  paint('footer','<span>' + icon('lock') + 'Observation only</span><span>Africa/Johannesburg · UTC+02:00</span>');
  if(current==='exports')refreshArchivePreview();
  if(current==='log'&&roundFocus){roundFocus=false;$('roundSearch')?.focus?.();$('roundSearch')?.select?.();}
}


// An inspector always presents a frozen snapshot. Never pair an old result with live data.
const field = (label, content) => '<div><dt>' + label + '</dt><dd>' + content + '</dd></div>';
function openPanel(title, body, wide = false, tag = 'Flight Deck') {
  pending = null;
  const dialog = $('panel');
  dialog.classList.toggle('wide',wide);
  $('dialogContent').innerHTML = '<header class="dialog-head"><div><span class="eyebrow">' + esc(tag) +
    '</span><h2 id="panelTitle">' + esc(title) + '</h2></div><button class="square" aria-label="Close panel" data-do="close">' +
    icon('close') + '</button></header><div id="panelBody">' + body +
    '<p id="panelError" role="alert"></p></div>';
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  dialog.querySelector('[data-do="close"]').focus({preventScroll:true});
}
function closePanel() {
  reviewing=null;
  pending = null;
  if ($('panel').open) $('panel').close();
  $('dialogContent').replaceChildren();
}
function pairTable(left, right, offset=0, names=['Reference','Candidate']) {
  const l = left?.slice(0,25) || [], r = right?.slice(0,25) || [];
  if (!l.length && !r.length) return '';
  const paired = l.length && r.length;
  const shift = paired && Number.isInteger(offset) ? Math.max(-24, Math.min(24,offset)) : 0;
  const cell = (item,index) => item ? '<td><span class="position">' + num(index+1) +
    '</span><span>' + (item.id ? '#'+esc(item.id) : 'ID unknown') + '</span><b>' + val(item.value) + '</b></td>' :
    '<td class="absent">—</td>';
  let rows = '';
  for (let i=Math.min(0,-shift); i<Math.max(l.length, r.length-shift); i++) {
    const a=l[i], b=r[i+shift], aKnown=a?.id!=null, bKnown=b?.id!=null;
    const status = !a || !b ? 'offset' : a.value!==b.value || (aKnown && bKnown && a.id!==b.id) ?
      'conflict' : aKnown && bKnown ? 'verified' : 'values';
    const [symbol,description] = ({
      offset:['·','Outside overlap'],conflict:['≠','Contradiction'],verified:['✓','ID and final agree'],values:['=','Final agrees, ID unconfirmed']
    })[status];
    const middle = '<td class="relation ' + status + '" title="' + description +
      '"><span aria-hidden="true">' + symbol + '</span><span class="sr-only">' + description + '</span></td>';
    rows += '<tr>' + cell(a,i) + (paired ? middle + cell(b,i+shift) : '') + '</tr>';
  }
  return '<div class="window-table"><table><caption>Completed rounds · Newest first</caption><thead><tr><th>' +
    esc(names[0]) + '</th>' + (paired ? '<th aria-label="Agreement"></th><th>' + esc(names[1]) + '</th>' : '') +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' + (paired ?
      '<p class="legend">✓ ID and final agree &nbsp; = Final only &nbsp; ≠ Contradiction &nbsp; · Outside overlap</p>' : '');
}
function evidence(c) {
  if (!c?.verdict) return '';
  const names = c.continuity ? ['Checkpoint','Candidate'] : [c.leftAccount?'Account '+c.leftAccount:'Reference',c.rightAccount?'Account '+c.rightAccount:'Candidate'];
  const shift = Number.isInteger(c.offset) ? (c.offset>0?'+':'')+c.offset : '—';
  return '<section class="comparison"><h3>' + verdict(c) + '</h3><p>' + esc(c.reason) + '</p>' +
    '<dl class="measurements">' + [
      ['Overlap',num(c.overlap)],['Matches',num(c.matches)],['IDs in common',num(c.ids)],
      ['Contradictions',num(c.contradictions)],['Offset',shift],['Skew',Number.isFinite(c.skewMs) ? num(c.skewMs)+' ms' : '—']
    ].map(([k,v])=>field(k,v)).join('') + '</dl><dl class="facts">' + field(names[0], stamp(c.leftAt,true)) +
    field(names[1], stamp(c.rightAt,true)) + '</dl>' +
    (c.offset ? '<p class="muted">' + (c.offset > 0 ? names[1] : names[0]) +
      ' leads by ' + count(Math.abs(c.offset),'position') + ' in this alignment.</p>' : '') +
    pairTable(c.left,c.right,c.offset,names) + '</section>';
}
function boundary(b) {
  if (!b?.from || !b?.to) return 'Unknown';
  return '<span>' + stamp(b.from,true) + '</span><span>to ' + stamp(b.to,true) +
    '</span><small>' + esc(b.provenance) + (Number.isFinite(b.uncertaintyMs) ? ' · ' + num(b.uncertaintyMs)+' ms' : '') + '</small>';
}
function gapDetails(g) {
  return '<h3>' + (g.end?'Coverage gap':'Open gap') + '</h3><dl class="facts">' + field('Start',stamp(g.start,true)) +
    field('End',g.end ? stamp(g.end,true) : 'Open') + field('Missed rounds',Number.isFinite(g.missed) ? num(g.missed) : 'Unknown') +
    field('Reason',esc(g.reason)) + (g.resolution ? field('Resolution',esc(g.resolution)) : '') + '</dl>';
}
// Freeze a lane's evidence and its order together while the reader moves between cards.
let reviewing=null;
function moveEvidence(delta){
  const list=reviewing;
  if(!list||!list.rows[list.index+delta])return;
  list.index+=delta;
  inspect({kind:'round',data:list.rows[list.index]},list);
  const nav=$('evidenceNav');
  const desired=nav?.querySelector?.(delta===1?'[data-do="older"]':'[data-do="newer"]');
  (desired?.disabled?nav.querySelector('button:enabled'):desired)?.focus?.({preventScroll:true});
}
function roundReview(r,session){
  let rows=session?.rows??orderedFeed(r.source);
  if(!session&&page()==='log'&&logMode==='rounds')rows=rows.filter(matchesRound);
  const index=rows.findIndex(x=>x.id===r.id);
  reviewing=index<0?{rows:[r],index:0,events:state.events}:{rows,index,events:session?.events??state.events};
  const span=completeTiming(r)?Date.parse(r.end.to)-Date.parse(r.start.to):null;
  const durationText=span!=null&&span>=0?(span/1000).toFixed(3)+' s':'—';
  const selected=reviewing.index;
  return '<div class="review '+tint(r.source)+'"><div class="review-head">'+
    '<div class="review-value">'+val(r.value)+'</div><div><b>'+timingLabel(r)+'</b><p>'+
    (r.backfill?'Found during catch-up':completeTiming(r)?'Both cues observed on screen':'A missing cue stays blank')+'</p></div></div>'+
    '<div class="review-path"><div><span>First start cue</span><b>'+timeOfCue(r.start)+'</b></div>'+
    '<div class="leg"><span>Between cues</span><b>'+durationText+'</b></div>'+
    '<div><span>First close cue</span><b>'+timeOfCue(r.end)+'</b></div></div>'+
    '<div id="evidenceNav"><button data-do="newer"'+(selected?'':' disabled')+'>← Newer</button><span>'+
    laneName(r.source)+' · '+(selected+1)+' of '+reviewing.rows.length+'</span>'+
    '<button data-do="older"'+(selected===reviewing.rows.length-1?' disabled':'')+'>Older →</button></div></div>';
}
function inspect({kind,data:r},session=null) {
  const review=kind==='round'?roundReview(r,session):'';
  const frozenEvents=kind==='round'?reviewing.events:state.events;
  const c = r.evidence || {};
  const title = kind==='round' ? 'Round #'+r.id : kind==='event' ? titleCase(r.type) : kindInfo[kind][1];
  let body = review+'<div class="context ' + tint(r.source) + '"><b>' + laneName(r.source) + '</b>' + labelFor(r) +
    '</div><dl class="facts">' +
    (r.id && kind!=='gap' ? field('Round ID','#'+esc(r.id)+(kind==='round'?'<button class="copy-id" data-do="copy-id">Copy ID</button>':'')) : '') +
    (r.value!=null && r.value!=='' ? field(kind==='round'?'Verified final':'Displayed final',val(r.value)) : '') +
    (kind==='round'?field('Start observed',boundary(r.start))+field('Close observed',boundary(r.end)):'') +
    (kind!=='round'?field('Observed',stamp(r.at,true)):'') + field('UTC evidence time',esc(r.at)) +
    (kind==='event' ? field('Event',esc(r.message)) : '') +
    (r.reason && kind!=='gap' ? field('Reason',esc(r.reason)) : '') +
    (kind==='conflict'?field('Original final',val(r.originalValue))+field('First seen',stamp(r.originalAt,true))+
      field('Original account',accountName(r.originalAccount)):'') + '</dl>';
  const estimate=kind==='round'&&!r.end?frozenEvents.find(e=>e.type==='estimated_close'&&e.source===r.source&&e.evidence?.roundId===r.id)?.evidence.estimate:c.estimate;
  if(estimate?.kind==='retrospective-estimate')body+='<section class="estimate"><h3>Estimated close window</h3><p>'+
    stamp(estimate.from,true)+' to '+stamp(estimate.to,true)+'</p><p class="muted">Based on '+num(estimate.count)+
    ' consecutive gaps and the next observed start at '+stamp(estimate.nextStart,true)+'. The observed close stays blank.</p></section>';
  if (kind==='gap' || c.gap) body += gapDetails(c.gap || r);
  if (kind==='round' || kind==='conflict') {
    const pairedCard = c.cardId===r.id && c.cardValue===r.value && r.proof==='visible-card';
    body += '<div class="proof-grid"><section><h3>Completed card</h3><dl class="facts">' +
      field('ID',c.cardId ? '#'+esc(c.cardId):'Unknown') + field('Final',val(c.cardValue)) +
      field('Source',r.backfill?'Found during catch-up':'Verified during live capture') +
      field('History time',r.cardTime ? esc(r.cardTime)+' · Unclassified' : 'Not shown')+
      field('Verified at',stamp(r.at,true)) +
      '</dl><p class="proof-note">' + icon(pairedCard?'verified':'gap') +
      (pairedCard?'The ID and final match the same completed card.':'Card proof is incomplete.') + '</p></section>' +
      '<section><h3>Observed boundaries</h3>' +
      (kind==='conflict'?'<dl class="facts">'+field('Start',boundary(r.start))+field('Close',boundary(r.end))+'</dl>':'')+
      '<p class="muted">Only changes seen live establish start or close times. The History clock is shown separately. All observed times come from the screen.</p></section></div>';
  }
  if (c.verdict) {
    body += evidence(c);
    if (c.reference?.verdict) body += '<details><summary>Comparison with the remaining live lane</summary>'+evidence(c.reference)+'</details>';
  } else if (r.window?.length) {
    // Only display a paired comparison if a saved reference actually contains this card.
    const linked = r.id && r.value && frozenEvents.find(e=>{
      const v=e.evidence;
      return v?.verdict && !v.continuity && ['left','right'].some(k=>v[k]?.some(item=>
        item.id===r.id && item.value===r.value) && Math.abs(Date.parse(v[k+'At'])-Date.parse(r.at))<=2500);
    });
    if (linked) body += '<h3>Saved comparison</h3>' + evidence(linked.evidence);
    body += '<details' + (linked ? '' : ' open') + '><summary>Original observation window</summary>' +
      pairTable(r.window,[],0,['Saved history'])+'</details>';
  }
  openPanel(title,body,true,fixture()?'Simulated evidence':'Saved evidence');
}
function accountPanel(id,focusName=false) {
  const a=acc(id);
  if (!a) return;
  const lane=state.lanes.find(l=>l.account===id);
  const release = stale ? 'Unknown' : a.released ? 'Released' : 'Not confirmed';
  const timing=liveTimingLabels[liveTimingKey(a)];
  let body = '<div class="context ' + tint(lane?.source) + '"><b>' + (lane ? laneName(lane.source) : 'Standby') +
    '</b><span class="status ' + tone(a) + '"><i></i>' + accountState(a) + '</span></div>' +
    (recoveryStatus(a)?.next ? '<p class="recovery-next">'+esc(recoveryStatus(a).next)+'</p>':'') +
    (a.reason ? '<p>' + esc(a.reason) + '</p>' : '') +
    '<dl class="facts">' + field('Profile release',release) + field('Last read',stamp(a.lastSampleAt,true)) +
    field('Last verified',stamp(a.lastVerifiedAt,true)) +
    (lane ? field('Last fresh visual frame',safeISO(a.lastFreshFrameAt)?stamp(a.lastFreshFrameAt,true):'Not observed'):'')+
    (lane ? field('Live timing',esc(timing[0])+'<small>'+esc(timing[1])+'</small>'):'')+
    (lane ? field('Checkpoint',stamp(lane.checkpointAt,true)) : '') +
    field('Account label',labelFor(a)) +
    field('Duplicate reload',a.allowReload?'Allowed · '+num(a.reloads)+' of 2 used':'Off') +
    (a.visual?.reason ? field('Visual timing',esc(a.visual.reason)) : '') + '</dl>';
  if (operator() || remote()) {
    body += '<div class="controls">' + accountControls(a,true) + '</div>';
    if (operator() && !lane && ['standby','stopped'].includes(a.status)) body += '<div class="setting">' +
      (a.enabled?action('disableStandby',id,'Disable standby','stop'):action('enableStandby',id,'Enable standby','plus')) + '</div>';
  }
  if (operator()) body += '<form id="accountNameForm" class="account-name-form" data-account="' + esc(id) +
    '"><label for="accountDisplayName">Account display name</label><div><input id="accountDisplayName" type="text" maxlength="48"' +
    ' autocomplete="off" aria-describedby="accountNameHelp" value="' + esc(a.displayName || '') + '"' + controlsDisabled() +
    '><button type="submit"' + controlsDisabled() + '>Save name</button></div><small id="accountNameHelp">' +
    'Local to Flight Deck. Leave blank to clear the nickname.</small></form>';
  openPanel(id ? 'Account slot '+id : 'Account session',body,false,'Account session');
  if (focusName && operator() && !stale) $('accountDisplayName')?.focus?.();
}
// Browser alerts are explicitly armed once per open local dashboard. Never
// replay an old outage on page load, reconnect, or resume after a long pause.
let alertsArmed=false;
const desktopAlerts=()=>window.isSecureContext && typeof window.Notification==='function' &&
  typeof window.Notification.requestPermission==='function' ? window.Notification : null;
function alertSettings(){
  const N=desktopAlerts();
  const blocked=!!N && N.permission==='denied';
  const help=!N ? 'This browser cannot show desktop alerts.' : blocked ?
    'Desktop alerts are blocked in this browser’s site permissions.' :
    'While this dashboard is open, notify when proof stops or the Windows session becomes unavailable.';
  return '<section class="setting"><h3>Desktop alerts</h3><p>'+help+'</p>' + (!N||blocked ? '' :
    '<button type="button" data-do="alerts" aria-pressed="'+alertsArmed+'"'+controlsDisabled()+'>'+
    (alertsArmed?'Turn off alerts':'Enable desktop alerts')+'</button>')+'</section>';
}
async function toggleAlerts(){
  if (!operator() || fixture() || stale || busy || !desktopAlerts()) return;
  if(alertsArmed) alertsArmed=false;
  else {
    const N=desktopAlerts(); let permission=N.permission;
    if(permission==='default') {
      try {permission=await N.requestPermission();} catch {notify('Desktop alerts are not available here.',true);return;}
    }
    if (!operator() || fixture() || stale || !state || signedOut) return;
    alertsArmed=permission==='granted';
  }
  sessionPanel();
}
function notifyTransitions(previous,next,wasOffline){
  const N=desktopAlerts();
  if(!alertsArmed || !N || N.permission!=='granted' || wasOffline || preview ||
    previous?.role!=='operator' || next.role!=='operator' || previous.mode!=='live' || next.mode!=='live') return;
  const last=Date.parse(previous.now), now=Date.parse(next.now);
  // Inactive tabs may tick just once a minute. Do not send stale wake-up alerts.
  if(!Number.isFinite(last)||!Number.isFinite(now)||now<last||now-last>90000) return;
  const emit=(tag,body)=>{try {new N('Flight Deck',{tag:'flight-deck-'+tag,body});} catch {/* In-page alerts still work. */}};
  if(previous.health?.sessionAvailable===true && next.health?.sessionAvailable===false){
    emit('session','The recording session is unavailable. Check Flight Deck on the PC.');return;
  }
  const key=e=>JSON.stringify([e.source,e.account,e.at,e.type]);
  const known=new Set((previous.events||[]).map(key));
  const newlyStalled=(next.accounts||[]).some(a=>a.proofStalled===true &&
    (previous.accounts||[]).find(old=>old.account===a.account)?.proofStalled===false);
  if(newlyStalled || (next.events||[]).some(e=>e.type==='verification_stalled' && !known.has(key(e)) &&
      Date.parse(e.at)>=last && Date.parse(e.at)<=now)){
    emit('verification','A recording lane stopped verifying new rounds. Check Flight Deck.');
  }
}
function sessionPanel() {
  const role = operator() ? 'Local operator' : remote() ? 'Remote pause and resume' : 'Read only';
  let body='<p>' + role + (fixture()?' · Simulated data':'') + '</p>';
  if (operator()) {
    if (!fixture()) body += alertSettings();
    if (!fixture() && state.privateUrl) body+='<section class="setting"><h3>Pair a private device</h3><p>Open the private address on your phone. Use a one-time code to connect.</p>' +
      '<code>' + esc(state.privateUrl) + '</code><div class="controls"><button class="primary" data-do="pair" data-role="viewer"' +
      controlsDisabled() + '>Read only</button>' + (state.remoteControl?'<button data-do="pair" data-role="remote"' + controlsDisabled() + '>Allow pause and resume</button>':'') + '</div></section>';
    body += '<div class="setting"><div class="controls">' + (!fixture()?action('replay','','View replay','history'):'') +
      action('quit','','Shut down recorder','power','stop') + '</div></div>';
  }
  if (!fixture()) body += '<div class="setting"><button data-do="logout">' + icon('logout') + 'Sign out</button></div>';
  else body += '<p>Only simulated evidence is displayed. No live account is connected to this replay.</p>';
  openPanel('Session options',body);
}

function showSignIn(message='') {
  closePanel();
  signedOut=true;alertsArmed=false;
  state=null;archivePreviewState=null;roundQuery='';timingFilter='all';roundFocus=false;laneFilter='all';pageNumber=0;
  entries.clear();
  $('workspace').hidden=$('connection').hidden=true;
  $('deck').replaceChildren();
  $('signIn').hidden=false;
  $('authError').textContent=message;
  $('code').value='';
  $('code').focus();
}
function markOffline() {
  if (signedOut) return;
  stale=true;
  if (state) {
    render();
    if ($('panel').open) {
      $('panelError').textContent='Recorder offline. This snapshot may be out of date.';
      for (const control of $('panel').querySelectorAll('[data-do="action"],[data-do="confirm"],[data-do="pair"]')) control.disabled=true;
    }
  } else {
    $('connectionMessage').textContent='Recorder offline. Check that the PC is awake and connected.';
    $('reconnect').hidden=false;
  }
}
let generation=0;
async function request(path,body,timeout=5500) {
  const post=body!==undefined;
  const res=await fetch('/api/'+path, {
    method:post?'POST':'GET', credentials:'same-origin', redirect:'error', cache:'no-store',
    signal:AbortSignal.timeout(timeout),headers:post?{'Content-Type':'application/json','X-Flight-Deck':'1'}:{},
    body:post?JSON.stringify(body):undefined
  });
  const answer=await res.json().catch(()=>({}));
  if (!res.ok || answer.ok===false) {
    const ex=new Error(answer.message||answer.error||'Request declined. Check the recorder on the PC.');
    ex.status=res.status;throw ex;
  }
  return answer;
}
async function refresh(force=false) {
  if (signedOut || replayFrames || (!force && (polling || busy || (document.hidden && !alertsArmed)))) return;
  const g=++generation;
  polling=true;
  try {
    const next=await request('state'+suffix,undefined,4200);
    if (g!==generation||signedOut) return;
    if (!Array.isArray(next.accounts) || !Array.isArray(next.lanes) || !safeISO(next.now)) throw Error('Unexpected state');
    const wasOffline=stale,previous=state;
    state=next; stale=false;archiveClockAnchor=Date.now();
    if(wasOffline&&archivePreviewState){
      archivePreviewState={day:archivePreviewState.day,data:archivePreviewState.data};
    }
    if(!operator() || fixture()) alertsArmed=false;
    notifyTransitions(previous,next,wasOffline);
    if(next.mode==='replay'&&next.frames?.length) {
      replayFrames=next.frames;replayIndex=replayFrames.length-1;
      state=replayFrames[replayIndex];
    }
    render();
    flightAnimation(previous,next,wasOffline);
    lastSuccess=Date.now();
    $('connection').hidden=$('signIn').hidden=true;
    $('workspace').hidden=false;
    if (wasOffline) {
      if ($('panel').open) closePanel();
      notify('Recorder reconnected. Check current coverage.');
    }
  } catch (error) {
    if (g!==generation) return;
    if (error.status===401) showSignIn();
    else markOffline();
  } finally {
    if (g===generation) polling=false;
  }
}
function confirmAction(verb,id) {
  const confirm={
    confirmClosed:['Confirm window closed?', 'Check that the dedicated game browser for account '+id+' has closed. Confirm only after checking it locally. This records your manual confirmation.','I checked the window','check'],
    pause:['Pause account '+id+'?', 'Capture will checkpoint this account and close its dedicated browser. Wait for release confirmation before signing in elsewhere.','Pause and release','pause'],
    stop:['Stop account '+id+'?', 'Recording will stop for this account. Its saved evidence will remain available.','Stop account','stop'],
    stopAll:['Stop all recording?', 'All dedicated game windows will close. The dashboard will stay open.','Stop all','stop'],
    quit:['Shut down the recorder?', 'The dashboard and all game observers will close. Use the launcher to return.','Shut down','power'],
    newLog:['Open a separate history log?', 'The previous log and its gap will be kept. The current history will start a new log without assuming a match.','Open new log','plus']
  }[verb];
  if (!confirm) return perform(verb,id);
  const [heading,explanation,label,symbol]=confirm;
  openPanel(heading,'<p>' + esc(explanation) + '</p><div class="controls"><button data-do="close">Cancel</button><button class="' +
    (['stop','stopAll','quit'].includes(verb)?'destructive':'primary') + '" data-do="confirm">' + icon(symbol) + esc(label) +
    '</button></div>',false,'Confirm action');
  pending={verb,id};
}
async function perform(verb,id,displayName) {
  if (busy || !state || (stale && verb!=='logout')) return;
  if (!operator() && !(remote() && ['pause','resume'].includes(verb)) && verb!=='logout') return;
  busy=true;
  generation++;
  polling=false;
  if ($('panel').open) {
    $('panelError').textContent=verb==='pause'?'Waiting for profile release…':'Sending request…';
    for(const button of $('panel').querySelectorAll('button:not([data-do="close"])'))button.disabled=true;
  }
  render();
  try {
    if (verb==='logout') {
      await request('logout',{});
      showSignIn();return;
    }
    if (verb==='pair') {
      const pair=await request('pair',{role:id});
      openPanel('One-time access code','<p>Enter this on your private device. Keep the code private.</p><code class="access-code">' +
        esc(pair.code) + '</code><p>' + esc(pair.message || '') + '</p><button data-do="close">Done</button>',false,
        id==='remote'?'Pause and resume':'Read only');
      return;
    }
    const result=await request('control',{action:verb,...(id ? {account:id} : {}),
      ...(verb==='setAccountName' && typeof displayName==='string' ? {displayName} : {})},65000);
    closePanel();
    if (verb==='quit') {
      signedOut=true;state=null;
      $('workspace').hidden=true;$('deck').replaceChildren();
      $('connection').hidden=false;
      $('connectionMessage').textContent='Shutdown requested. Use the launcher to reopen Flight Deck.';
      $('reconnect').hidden=true;
      return;
    }
    if (verb==='replay') {
      // Only the local read-only route is a valid replay destination.
      if (result.url && new URL(result.url,location.href).href!==new URL('/?replay=1',location.href).href)
        throw Error('Unexpected replay route');
      location.assign('/?replay=1');
      return;
    }
    const before=lastSuccess;
    await refresh(true);
    if (!state) return;
    const fresh=!stale && lastSuccess!==before;
    const a=acc(id);
    if (verb==='pause') {
      const released=fresh && a?.released===true && a.status==='paused';
      openPanel(released?'Account '+id+' released':'Release not confirmed',
        '<p>' + (released?'The recorder closed the dedicated browser. You can now use this account manually. Resume when you have finished.':
          'Wait before signing in elsewhere. Check the dedicated account window on the PC and verify its release.') +
        '</p><button class="primary" data-do="close">Done</button>',false,'Manual use');
    } else if (fresh) notify(result.message || 'Recorder updated');
    else notify('Request sent. Current state is unavailable.',true);
  } catch (error) {
    if(error.status===401){showSignIn('Session expired. Connect again.');return;}
    const message=error.status?error.message:'Request could not be confirmed. Check the current state before trying again.';
    if ($('panel').open) $('panelError').textContent=message;
    else notify(message,true);
    if (!error.status) markOffline();
  } finally {
    busy=false;
    if(state)render();
  }
}
$('access').addEventListener('submit',async event=>{
  event.preventDefault();
  const button=event.currentTarget.querySelector('button');
  if (button.disabled)return;
  button.disabled=true;
  const code=$('code').value.trim();
  $('code').value='';
  $('authError').textContent='';
  try {
    await request('login',{code});
    signedOut=false;
    $('signIn').hidden=true;
    $('connection').hidden=false;
    $('connectionMessage').textContent='Connecting to the recorder.';
    await refresh(true);
  } catch(error) {
    $('authError').textContent=error.status ? error.message : 'Recorder unavailable. Check the connection.';
    $('code').focus();
  } finally {button.disabled=false;}
});
function logView(kind='all',source='all') {
  logMode=kind==='round'?'rounds':'activity';
  if(logMode==='activity')filter=kind;
  laneFilter=source;pageNumber=0;roundQuery='';timingFilter='all';
  if(page()!=='log')location.hash='log';else render();
}
document.addEventListener('click',event=>{
  const el=event.target.closest('[data-do]');
  if (!el || el.disabled) return;
  const d=el.dataset;
  if(d.do==='theme'){
    if(!['light','dark'].includes(d.themeChoice))return;
    theme=d.themeChoice;document.documentElement.dataset.theme=theme;
    try{localStorage.setItem('flight-deck-theme',theme)}catch{}
    render();return;
  }
  if(d.do==='motion'){
    motionEnabled=!motionEnabled;
    try{localStorage.setItem('flight-deck-motion',motionEnabled?'on':'off')}catch{}
    if(!motionEnabled)cancelFlightMotion();
    render();return;
  }
  if(d.do==='flyaway-preview')return previewFlightMotion();
  if (d.do==='close')return closePanel();
  if (d.do==='refresh')return refresh(true);
  if (!state || busy) return;
  if(replayFrames && d.do!=='play' && replayTimer){pausePlayback();render();}
  switch (d.do) {
    case 'step-back':frameAt(replayIndex-1);break;
    case 'step-forward':frameAt(replayIndex+1);break;
    case 'play':
      if(!replayFrames)break;
      if(replayTimer){pausePlayback();render();break;}
      replayTimer=setInterval(()=>frameAt(replayIndex+1),2100);
      frameAt(replayIndex===replayFrames.length-1?0:replayIndex);
      break;
    case 'inspect': if(entries.has(d.entry))inspect(entries.get(d.entry));break;
    case 'reconnect-expand':
      if(!/^reconnect-[AB]/.test(d.reconnect??''))break;
      if(reconnectExpanded.has(d.reconnect))reconnectExpanded.delete(d.reconnect);
      else {
        if(reconnectExpanded.size>=100)reconnectExpanded.delete(reconnectExpanded.values().next().value);
        reconnectExpanded.add(d.reconnect);
      }
      render();break;
    case 'compare': openPanel('History comparison',evidence(state.comparison),true,
      (fixture()?'Simulated · ':'')+stamp(state.comparison.at,true));break;
    case 'account':accountPanel(d.account);break;
    case 'name-account':if(operator()&&!stale)accountPanel(d.account,true);break;
    case 'session':sessionPanel();break;
    case 'alerts':toggleAlerts();break;
    case 'action':confirmAction(d.action,d.account);break;
    case 'confirm':if(pending)perform(pending.verb,pending.id);break;
    case 'logout':perform('logout');break;
    case 'pair':perform('pair',d.role);break;
    case 'lane':logOrder='feed';logView('round',d.source);break;
    case 'seek':if(replayFrames&&Number.isInteger(+d.index))frameAt(+d.index);break;
    case 'find':findRound();break;
    case 'older':moveEvidence(1);break;
    case 'newer':moveEvidence(-1);break;
    case 'copy-id':{
      const id=reviewing?.rows[reviewing.index]?.id;
      if(!id||!$('panel').open)break;
      if(!window.navigator?.clipboard?.writeText){el.textContent='Select ID to copy';break;}
      window.navigator.clipboard.writeText(String(id)).then(()=>el.textContent='Copied',()=>el.textContent='Select ID to copy');
      break;
    }
    case 'reset-search':roundFocus=true;logView('round');break;
    case 'timed':
      if(!Object.hasOwn(timingOptions,d.type))break;
      logMode='rounds';laneFilter='all';roundQuery='';timingFilter=d.type;pageNumber=0;
      if(page()!=='log')location.hash='log';else render();break;
    case 'show':logView(d.filter);break;
    case 'retry-archive-preview':archivePreviewState=null;render();break;
    case 'log-mode':
      if(!['rounds','activity'].includes(d.mode)||logMode===d.mode)break;
      logMode=d.mode;pageNumber=0;render();break;
    case 'filter':
      if (page()==='log'){filter=d.filter;pageNumber=0;}else quickFilter=d.filter;
      render();break;
    case 'prev':case 'next':
      pageNumber=Math.max(0,pageNumber+(d.do==='next'?1:-1));render();
      $('deck').querySelector('.timeline')?.scrollIntoView({block:'start'});
      $('deck').querySelector('.moment')?.focus({preventScroll:true});
      break;
  }
});
document.addEventListener('submit',event=>{
  if (event.target.id!=='accountNameForm') return;
  event.preventDefault();
  if (!operator() || stale || busy) return;
  return perform('setAccountName',event.target.dataset.account,$('accountDisplayName').value.trim());
});
function findRound(){
  if(!state||signedOut||$('panel')?.open)return;
  $('deckSettings')?.hidePopover?.();
  if(replayTimer)pausePlayback();
  roundFocus=true;logView('round');
}
document.addEventListener('input',event=>{
  if(event.target.id!=='roundSearch'||event.isComposing)return;
  roundQuery=event.target.value.slice(0,48);pageNumber=0;render();
});
document.addEventListener('keydown',event=>{
  if(!state||signedOut||event.defaultPrevented||event.isComposing||event.repeat)return;
  if($('panel').open){
    if(event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return;
    if(reviewing&&$('evidenceNav')&&['ArrowLeft','ArrowRight'].includes(event.key)){
      event.preventDefault();moveEvidence(event.key==='ArrowLeft'?-1:1);
    }
    return;
  }
  if(event.target.id==='roundSearch'&&event.key==='Enter'){
    event.preventDefault();$('logRecords')?.querySelector('.moment')?.click();return;
  }
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!event.altKey||
    event.key==='/'&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.target.closest('input,textarea,select,[contenteditable]')){
    event.preventDefault();findRound();
  }
});
document.addEventListener('change',event=>{
  if(event.target.id==='timingFilter'){timingFilter=event.target.value;pageNumber=0;render();}
  if(event.target.id==='logOrder'){logOrder=event.target.value;pageNumber=0;render();}
  if(event.target.id==='laneFilter'){laneFilter=event.target.value;pageNumber=0;render();}
  if(event.target.id==='archiveDay'){archiveDay=event.target.value;render();}
});
$('panel').addEventListener('cancel',event=>{event.preventDefault();closePanel();});
$('panel').addEventListener('click',event=>{
  if(event.target!==$('panel'))return;
  const b=$('panel').getBoundingClientRect();
  if(event.clientX<b.left||event.clientX>b.right||event.clientY<b.top||event.clientY>b.bottom)closePanel();
});
window.addEventListener('hashchange',()=>{
  if(!state || location.hash==='#deck')return;
  closePanel();render();
  $('deck').focus({preventScroll:true});window.scrollTo({top:0});
});
document.addEventListener('visibilitychange',()=>{
  if (!document.hidden && !signedOut) {
    if(!replayFrames && state && Date.now()-lastSuccess>7000)markOffline();
    refresh();
  }
});
window.addEventListener('offline',()=>{if(!signedOut&&!replayFrames)markOffline();});
window.addEventListener('online',()=>refresh());
window.addEventListener('pageshow',e=>{if(e.persisted&&!replayFrames){markOffline();refresh(true);}});
setInterval(updateArchiveClock,500);
setInterval(updateFrameAges,500);
setInterval(()=>{
  if(replayFrames)return;
  if (!signedOut && !document.hidden && state && !stale && Date.now()-lastSuccess>7000)markOffline();
  refresh();
},1500);
refresh(true);
