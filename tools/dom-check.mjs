// Render only the artificial fixture, using the exact same DOM observer as BrowserLane.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { html, render } from '../fixtures/browser.mjs';
import { inspectRendered } from '../src/browser-dom.mjs';

function check() {
  const result = document.getElementById('result');
  const checks = document.getElementById('checks');
  const rows = Array.from({length:25}, (_,i)=>({id:String(10000-i), value:(1+i/25).toFixed(2),cardTime:'23:59:59'}));
  let passed = 0, total = 0;
  function assert(name,condition){
    total++;
    const line=document.createElement('li');
    line.className=condition?'pass':'fail';
    line.textContent=(condition?'PASS  ':'FAIL  ')+name;
    checks.append(line);
    if(condition)passed++;
  }
  try {
    const host=document.getElementById('stage').contentWindow;
    const game=host.document.querySelector('iframe').contentWindow;
    function sample(mode,phase='waiting'){
      for(const el of game.document.querySelectorAll('dialog')) el.remove();
      game.render({game:true,mode,rows,phase});
      return game.inspect({scope:'game'});
    }
    function open(mode,extra={}) {
      const first=sample(mode);
      return game.inspect({scope:'game',command:'open',expected:first.values?.[0],expectedStrip:first.values?.join(','),index:0,...extra});
    }
    const inspect=()=>game.inspect({scope:'game',command:'inspect'});
    const close=(id='10000')=>game.inspect({scope:'game',command:'close',expected:'1.00',expectId:id});
    for(const [mode,status] of Object.entries({login:'login','unknown-login':'waiting',blocked:'blocked',mfa:'blocked',denied:'blocked',prompt:'blocked',ready:'ready'})){
      host.render({game:false,mode,rows});
      assert('Host '+mode,host.inspect({scope:'host'}).status===status);
    }
    const first=sample('ready');
    assert('One visible strip with 25 completed results',first.status==='ready'&&first.values?.length===25);
    for(const phase of ['waiting','flying','ended','unknown'])
      assert('Rendered phase '+phase,sample('ready',phase).phase===phase);
    sample('ready','unknown');
    const stage=game.document.createElement('div');
    stage.style.cssText='position:absolute;top:29%;height:50%;left:12%;width:76%;display:flex;flex-flow:column;justify-content:flex-start;align-items:center;gap:4px';
    const board=game.document.createElement('canvas');
    board.style.cssText='position:absolute;width:100%;height:100%;inset:0';
    stage.append(board);game.document.body.append(stage);
    const line=(text,styles='')=>{
      const row=game.document.createElement('div');
      row.style.cssText='position:relative;text-align:center;color:white;'+styles;
      row.textContent=text;stage.append(row);return row;
    };
    const partner=line('OFFICIAL PARTNERS'), provider=line('SPRIBE');
    const read=()=>game.inspect({scope:'game'});
    assert('Waiting slate without a status class',read().phase==='waiting');
    provider.remove();assert('Partner label alone is not waiting',read().phase==='unknown');
    partner.remove();
    const live=line('1.00×','font-size:58px');
    assert('Large white live value without a status class',read().phase==='flying');
    assert('Noninteractive stage overlay still permits window crop',read().canvas===true);
    live.style.color='#ff2828';
    assert('Red number alone cannot end a round',read().phase==='unknown');
    live.remove();
    const end=line('FLEW AWAY!');
    assert('End label works before the final number is readable',read().phase==='ended'&&read().liveFinal===null);
    end.remove();
    const control=game.document.createElement('button');
    control.style.cssText='position:relative;font-size:58px;color:white';
    control.textContent='1.00×';stage.append(control);
    assert('An interactive multiplier is not a flight cue',read().phase==='unknown');
    stage.remove();
    assert('Changed history refuses interaction',open('ready',{expectedStrip:'4.54'}).status!=='opened');
    assert('Covered chip refuses interaction',open('overlay').status!=='opened');
    assert('Only one scoped result opens',open('ready').status==='opened');
    const found=inspect();
    assert('One ID, 1.00 final and raw clock from the same card',
      found.status==='verified'&&found.detail.id==='10000'&&found.detail.value==='1.00'&&found.detail.cardTime==='23:59:59');
    assert('Wrong card refuses close',close('9999').status==='blocked');
    assert('Expected card dismisses',close().status==='closed'&&inspect().status==='absent');
    open('no-id');
    assert('No ID stays unverified',inspect().status!=='verified');
    open('two-results');
    assert('Two finals stay unverified',inspect().status!=='verified');
    open('bad-close');
    assert('Unknown control not clicked',close().status==='blocked'&&game.document.querySelector('dialog')?.open);
    assert('Session ended',sample('ended').status==='blocked');
    assert('In-game verification',sample('game-blocked').status==='blocked');
    sample('ready');
  } catch {
    assert('Local fixture could not be inspected',false);
  }
  result.className=total===passed?'pass':'fail';
  result.textContent=passed+' / '+total+' rendered checks passed';
  document.title=result.textContent+' | Flight Recorder fixture';
}

const documentBody = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Flight Recorder · Local fixture</title>'+
  '<style>body{background:#0d1722;color:#d3e5f3;font:16px system-ui;margin:24px}'+
  'h1{font-size:24px}h2{font-size:20px}.pass{color:#9fe3c6}.fail{color:#ff9875}'+
  'iframe{width:765px;height:480px;border:1px solid #2e4962}ol{columns:2;max-width:1100px;padding-left:28px}li{padding:2px;break-inside:avoid}</style>'+
  '<h1>Flight Recorder · Local browser test</h1><p>Simulated cards only. No live account, background or browser-launch test.</p>'+
  '<h2 id="result">Testing the visible card reader…</h2><ol id="checks"></ol>'+
  '<iframe id="stage" title="Simulated observation" src="/game"></iframe><script src="/check.js"></script></html>';

export async function startDOMCheck(port=0) {
  if(!Number.isInteger(port)||port<0||port>65535) throw Error('Invalid local port');
  const routes=new Map([
    ['/',documentBody],
    ['/game',html(false,'Fixture host')],
    ['/provider',html(true,'Simulated game')],
    ['/runtime.js','window.inspect='+inspectRendered.toString()+';\nwindow.render='+render.toString()+';'],
    ['/check.js','window.addEventListener("load",'+check.toString()+',{once:true});']
  ]);
  const server=createServer((req,res)=>{
    if(req.headers.host!=='127.0.0.1:'+server.address().port || req.method!=='GET'||!routes.has(req.url)){
      res.writeHead(404).end();return;
    }
    res.writeHead(200,{'Cache-Control':'no-store','Content-Type':req.url.endsWith('.js')?'text/javascript; charset=utf-8':'text/html; charset=utf-8',
      'Content-Security-Policy':"default-src 'self'; frame-ancestors 'self'; style-src 'self' 'unsafe-inline'; form-action 'none'; connect-src 'none'",
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    res.end(routes.get(req.url));
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
  return {url:'http://127.0.0.1:'+server.address().port+'/',close(){server.close();server.closeAllConnections();}};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const fixture=await startDOMCheck(Number(process.argv[2]||0));
  console.log('Local rendered checks available for five minutes at '+fixture.url);
  setTimeout(fixture.close,300000).unref();
}
