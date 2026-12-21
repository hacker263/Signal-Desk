// These functions execute in the rendered page. No URLs, body text, credentials,
// seed values, screenshots, network data, page globals or HTML leave the page.
export function inspectRendered({ scope, command = 'read', index, expected, expectId, expectedStrip, allowedOrigins, fixturePage }) {
  const visible = el => {
    if (!el?.isConnected || el.closest('[hidden],[aria-hidden=true]')) return false;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0 && r.top < innerHeight && r.left < innerWidth &&
      r.right > 0 && r.bottom > 0)) return false;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const css = getComputedStyle(el);
    return css.visibility === 'visible' && css.display !== 'none' && Number(css.opacity) > 0;
  };
  const find = (css, root = document) => [...root.querySelectorAll(css)].filter(visible);
  const norm = text => String(text || '').trim().replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\s+/g,' ');
  const blocked = reason => ({ status: 'blocked', reason });
  const waiting = reason => ({ status: 'waiting', reason });
  const stripError = reason => ({ status: 'stalled', reason });
  if ((allowedOrigins && (location.protocol!=='https:' || !allowedOrigins.includes(location.origin))) ||
      (fixturePage && location.href!==fixturePage)) return blocked('The rendering origin changed');
  const centered = el => {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  };
  if (!document.body) return waiting('Waiting for a rendered page');
  const copy = document.body.innerText;
  if (/access denied|access (?:is )?blocked|forbidden|too many requests|rate limit exceeded|account (?:suspended|locked|blocked)|you have been blocked|automated traffic|restricted (?:region|country)|not available in your (?:region|country)/i.test(copy)) {
    return blocked('Access restriction. Review the dedicated window');
  }
  if (/captcha|verify (?:that )?you(?:'re| are) (?:a )?human|security verification|verification code|two[ -]factor|multi[ -]factor|one[ -]?time (?:password|code|pin)|enter (?:the |your )?(?:otp|security code)|verify your (?:identity|account)|checking your browser|\b(?:mfa|2fa|otp)\b/i.test(copy) ||
    find('iframe[title*="captcha" i],iframe[src*="captcha" i],iframe[src*="challenges.cloudflare" i],input[autocomplete="one-time-code"]').length) {
    return blocked('Manual verification required. No retry');
  }
  if (/session (?:has )?(?:expired|ended)|game (?:was|is) open(?:ed)? in another|another (?:device|browser) is using/i.test(copy)) {
    return blocked('Session ended or used elsewhere. Check the account');
  }
  const prompts = find('dialog[open],[role="alertdialog"],[role="dialog"],[aria-modal=true],.modal,.modal-content,.modal-dialog,ngb-modal-window,[class*="promotion-modal"],[class*="modal-overlay"]');
  if (scope === 'host') {
    const actions = find('button,[role="button"],a');
    const login = actions.some(el => /^(?:log[ -]?in|sign[ -]?in)$/i.test(norm(el.innerText)));
    const password = find('input[type=password]').length === 1;
    if (prompts.some(p => !p.querySelector('input[type=password]') || !password || !login)) {
      return blocked('Unexpected prompt. Review it locally');
    }
    if (login || password) return { status:'login', reason:'Sign in manually in the dedicated account window' };
    const signed = actions.some(el => /^deposit$/i.test(norm(el.innerText)));
    if (!signed) return waiting('Waiting for sign-in confirmation');
    return { status:'ready', viewport: { width:innerWidth, height:innerHeight, dpr:devicePixelRatio } };
  }
  const cards = find('app-fairness');
  if (cards.length > 1 || prompts.some(p => !cards.some(c => p.contains(c)))) {
    return blocked('Unfamiliar prompt in the game. Review it locally');
  }
  const card = cards[0];
  const strips = find('.payouts-block');
  if (!card && strips.length !== 1) return strips.length ? blocked('More than one visible history') : waiting('Waiting for visible completed rounds');
  const chips = strips.length === 1 ? find(':scope > .payout', strips[0]).slice(0, 128) : [];
  if (!card) {
    // An overflowing carousel can keep invisible chips in layout. Read only
    // the consecutive visible prefix, never skip a covered item in the middle.
    const masked = chips.findIndex(e=>!centered(e));
    if(masked===0)return stripError('The latest history result is covered');
    if(masked>0)chips.length=masked;
  }
  const valueOf = el => {
    const m = norm(el.innerText).match(/^([1-9]\d{0,8}\.\d{2})\s*[x×]$/i);
    return m?.[1] || null;
  };
  const values = chips.map(valueOf);
  if (!card && (!values.length || values.includes(null))) return stripError('History contains an incomplete result');
  if (command === 'inspect' || command === 'close') {
    if (!card) return { status:'absent' };
    const header = find(':scope > .modal-header',card);
    // Only the observed readonly proof and client-seed fields are tolerated; their values are not read.
    const inputs = card.querySelector('input') ? [...card.querySelectorAll('input')] : [];
    const proofInput = '.modal-body > .content-wrapper > .content > .content-part > .value > input.value-input[readonly][type="text"]';
    const clientInput = '.modal-body > .content-wrapper > .content > .content-part.client > div > .value > .seed > input.value-input[readonly][type="text"]';
    const knownInputs = inputs.length === 0 || (inputs.filter(el => el.matches(proofInput)).length === 2 && inputs.filter(el => el.matches(clientInput)).length <= 3 && inputs.every(el => el.matches(proofInput) || el.matches(clientInput)));
    if (header.length !== 1 || !knownInputs || card.querySelector('iframe,form,textarea,a[href] .modal-header,.payouts-block,.bet-list-item')) {
      return blocked('Unexpected completed-round layout');
    }
    // Read only the visible label, result and optional raw clock inside one header.
    // Inspect proof labels for card identity, never the seeds beneath them.
    const labels = find('.modal-body span,.modal-body p,.modal-body label', card).map(el => norm(el.innerText));
    if (!labels.some(x => /^server seed\s*:?$/i.test(x)) ||
        !labels.some(x => /^(?:client seed|combined sha512 hash)\s*:?$/i.test(x))) {
      return waiting('Waiting for completed-round markers');
    }
    const head = header[0];
    const tree = document.createTreeWalker(head,NodeFilter.SHOW_TEXT);
    const pieces = [];
    for (let n; (n=tree.nextNode());) {
      if (n.parentElement.closest('a,button,[role=button],svg') || !visible(n.parentElement)) continue;
      if (norm(n.textContent)) pieces.push(norm(n.textContent));
      if (pieces.length > 14) return blocked('Ambiguous result header');
    }
    const m = norm(pieces.join(' ')).match(/^round\s*#?\s*(\d{4,20})\s+([1-9]\d{0,8}\.\d{2})\s*[x×](?:\s+((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d))?$/i);
    if (!m) return waiting('Round ID and final are not unambiguous');
    const detail = { id:m[1], value:m[2], cardTime:m[3] || null };
    if (command === 'inspect') return { status:'verified', detail };
    const buttons = find('button,[role=button],a',head);
    const close = buttons[0];
    if (detail.id !== expectId || detail.value !== expected || buttons.length !== 1 ||
        !close?.matches('button.close') || close.disabled || close.form ||
        close.closest('a,form,[contenteditable=true]') || close.hasAttribute('formaction') ||
        !centered(close)) return blocked('Please close the result card manually');
    const labelsOnButton = [close.title, close.getAttribute('aria-label'), close.innerText].map(norm).filter(Boolean);
    if (labelsOnButton.some(x => !/^(?:close(?: dialog| round details?)?|dismiss|[x×✕✖])$/i.test(x))) {
      return blocked('Unexpected button in result header');
    }
    // An unlabelled icon is permitted only on the provider's one exact header close control.
    if (!labelsOnButton.length && !close.matches('app-fairness > .modal-header > button.close[type=button]')) {
      return blocked('Unlabelled result control. Review locally');
    }
    close.click();
    return { status:'closed' };
  }
  if (card) return {status:'card', reason:'A completed-round card is already open'};
  if (command === 'open') {
    const chip = chips[index];
    if (!chip || expected !== values[index] || values.join(',') !== expectedStrip ||
        !chip.matches('div.payout,span.payout,button.payout[type=button]') ||
        chip.closest('a,form,[contenteditable=true],.bet-list-item,.bet-controls,[disabled]') ||
        chip.querySelector('a,button,input,select,[role=button]') || !centered(chip) ||
        chip.getAnimations().some(a => a.playState === 'running')) {
      return stripError('History moved or a chip is covered');
    }
    // Revalidate and activate just this DOM node in one turn. Never a screen
    // coordinate. An ignored synthetic activation is a failure, never forced.
    chip.click();
    return { status:'opened' };
  }
  let phase = 'unknown';
  const signals = find('.game-state,.game-status,.game-state-label,.waiting-text,.flew-away,.crash-message,.game-container [role=status]');
  const seen = new Set(), finals = new Set();
  for (const el of signals) {
    const txt = norm(el.innerText);
    if (/^waiting for (?:the )?next round[.!…]*$/i.test(txt)) seen.add('waiting');
    if (/^(?:flying|in flight)[.!…]*$/i.test(txt)) seen.add('flying');
    // The status can place the large multiplier above or below its label.
    // Accept the pair only when both are inside an already approved status
    // container; a separate number elsewhere can be a bet or history chip.
    const end = txt.match(/^(?:flew away|round ended)(?:[.!:… -]+([1-9]\d{0,8}\.\d{2})\s*[x×])?[.!…]*$/i) ??
      txt.match(/^([1-9]\d{0,8}\.\d{2})\s*[x×][.!:… -]+(?:flew away|round ended)[.!…]*$/i);
    if (end) {
      seen.add('ended');
      if(end[1])finals.add(end[1]);
    }
  }
  // Some layouts show their central flight labels without status classes.
  // Exact, rendered text only, kept inside the top-center board and outside
  // history, controls and dialogs. Never infer the phase from a red number.
  const boardLine = /^(?:(?:flew away|round ended)[.!…]*|official partners|spribe|waiting for (?:the )?next round[.!…]*|[1-9]\d{0,8}\.\d{2}\s*[x×])$/i;
  const excluded='a,button,[role=button],form,input,.bet-controls,.bet-list-item,.payouts-block,app-fairness,[role=dialog],dialog,[aria-modal=true]';
  let partner=false, provider=false, exactEnd=false, exactWait=false;
  const liveLabels = new Set();
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let i=0,n;i<6500&&(n=walker.nextNode());i++){
    const txt=norm(n.textContent);
    if(!boardLine.test(txt))continue;
    const el=n.parentElement;
    if(!el||el.closest(excluded)||!visible(el))continue;
    const range=document.createRange();range.selectNodeContents(n);
    const r=range.getBoundingClientRect(), x=(r.left+r.right)/2, y=(r.top+r.bottom)/2;
    if(r.width<12||r.height<8||x<innerWidth*.26||x>innerWidth*.74||y<innerHeight*.10||y>innerHeight*.67)continue;
    const hit=document.elementFromPoint(x,y);
    if(!hit||!(el.contains(hit)||hit.contains(el)))continue;
    if(/^official partners$/i.test(txt))partner=true;
    else if(/^spribe$/i.test(txt))provider=true;
    else if(/^(?:flew away|round ended)[.!…]*$/i.test(txt))exactEnd=true;
    else if(/^waiting for/i.test(txt))exactWait=true;
    else {
      const css=getComputedStyle(el);
      const rgb=css.color.match(/[\d.]+/g)?.slice(0,3).map(Number)??[];
      if(parseFloat(css.fontSize)>=26&&r.height>=20&&rgb.length===3&&Math.min(...rgb)>=224&&
        Math.max(...rgb)-Math.min(...rgb)<=24)liveLabels.add(el);
    }
  }
  if(exactEnd) seen.add('ended');
  if(!exactEnd&&liveLabels.size===1)seen.add('flying');
  if(exactWait||(!exactEnd&&!liveLabels.size&&partner&&provider))seen.add('waiting');
  if (seen.size === 1) phase = [...seen][0];
  const canvases = find('canvas');
  let canvas = false, canvasLocal = null;
  if (canvases.length === 1) {
    const c = canvases[0];
    const r = c.getBoundingClientRect();
    // A sibling text/aircraft overlay can hide canvas hit targets without
    // making the dedicated window crop unsafe. Limit tolerance to the same
    // bounded visible stage; the raw-canvas reader still requires clear hits.
    let stage=c.parentElement;
    for(let i=0;i<2&&stage?.parentElement;i++){
      const parent=stage.parentElement, p=parent.getBoundingClientRect();
      if(parent===document.body||p.width>r.width*1.12||p.height>r.height*1.16)break;
      stage=parent;
    }
    const stageHit=(x,y)=>{
      const hit=document.elementFromPoint(x,y);
      return hit===c||!!(hit&&stage?.contains(hit)&&!hit.closest(excluded));
    };
    canvas = r.width >= 150 && r.height >= 80 && r.left >= 0 && r.top >= 0 &&
      r.right <= innerWidth && r.bottom <= innerHeight && !c.closest('form,.bet-controls,.bet-list-item,.payouts-block') &&
      [0.04,0.5,0.96].every(x => [0.04,0.5,0.96].every(y => stageHit(r.left + r.width*x,r.top + r.height*y)));
    if(canvas)canvasLocal={width:r.width,height:r.height};
  }
  return { status:'ready', values, phase, canvas, canvasLocal, signalCount:Math.min(128,signals.length), liveFinal:phase==='ended'&&finals.size===1?[...finals][0]:null, at:new Date().toISOString() };
}


