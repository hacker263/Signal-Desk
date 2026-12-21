import {createServer as http} from 'node:http';
import {createServer as https} from 'node:https';
import {readFileSync,createReadStream,existsSync} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {randomBytes,X509Certificate} from 'node:crypto';
import {join} from 'node:path';
import {isIPv4} from 'node:net';
import {dayExportFiles,sessionReceiptFileName,sessionReceiptFiles,zipFiles,exportDayOK} from './round-export.mjs';
import {makeReplay} from '../fixtures/traffic.mjs';

const files={
  '/':['index.html','text/html'], '/deck.js':['deck.js','text/javascript'], '/deck.css':['deck.css','text/css'], '/deck-settings.css':['deck-settings.css','text/css'],
  '/deck-flight.css':['deck-flight.css','text/css'],
  '/fonts/Inter_400Regular.woff':['fonts/Inter_400Regular.woff','font/woff'],
  '/fonts/Inter_700Bold.woff':['fonts/Inter_700Bold.woff','font/woff'],
  '/fonts/SpaceGrotesk_700Bold.woff':['fonts/SpaceGrotesk_700Bold.woff','font/woff'],
  '/airframe.svg':['airframe.svg','image/svg+xml'], '/mark.svg':['mark.svg','image/svg+xml']
};
const secure={
  'Cache-Control':'no-store, private','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
  'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; connect-src 'self'; form-action 'self'",
  'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), display-capture=()'
};
const token=()=>randomBytes(24).toString('base64url');
const cookie=(sid,privateLink)=> (privateLink?'__Host-viator':'viator')+'='+sid+'; Path=/; HttpOnly; SameSite=Strict'+(privateLink?'; Secure':'')+(!sid?'; Max-Age=0':'');
function reply(res,status,payload,headers={}) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',...headers});
  res.end(JSON.stringify(typeof payload==='string'?{ok:status<400,message:payload}:payload));
}
async function body(req) {
  let size=0, chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>2048)throw Error();chunks.push(chunk);}
  const obj=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!obj||Array.isArray(obj)||typeof obj!=='object')throw Error();
  return obj;
}
export function privateAddress(ip) {
  if(!isIPv4(ip))return false;
  const [a,b]=ip.split('.').map(Number);
  return a===10 || a===192&&b===168 || a===172&&b>=16&&b<32 || a===100&&b>=64&&b<128;
}
export function readNetwork(dir) {
  const path=join(dir,'private-network.json');
  if(!existsSync(path))return null;
  const {bind,port=47639,host=bind,enabled,allowControl=false}=JSON.parse(readFileSync(path,'utf8'));
  if(enabled!==true)return null;
  if(!privateAddress(bind)||!Object.values(networkInterfaces()).flat().some(i=>i.address===bind&&!i.internal)||
    !Number.isInteger(port)||port<1024||port>65535||typeof host!=='string'||
    (host!==bind&&(!/^(?=.{1,253}$)[a-z0-9]+[a-z0-9.-]*\.[a-z]{2,}$/i.test(host)||host.includes('..'))))
    throw Error('A local, private IPv4 address and a valid certificate host are required.');
  const cert=readFileSync(join(dir,'private-chain.pem')),key=readFileSync(join(dir,'private-key.pem'));
  const x=new X509Certificate(cert);
  if(!(host===bind?x.checkIP(host):x.checkHost(host)) || x.validFromDate>Date.now()||x.validToDate<Date.now())throw Error('Certificate check failed');
  return {bind,port,host:host.toLowerCase(),tls:{cert,key,minVersion:'TLSv1.2'},allowControl:allowControl===true};
}
function start(server,port,host) {
  server.maxConnections=32;server.requestTimeout=12000;server.headersTimeout=10000;server.keepAliveTimeout=4000;
  server.setTimeout(45000,s=>s.destroy());
  return new Promise((resolve,reject)=>{
    const fail=e=>reject(e);
    server.once('error',fail);
    server.listen({port,host,exclusive:true},()=>{server.removeListener('error',fail);resolve(server.address().port);});
  });
}
function terminate(server) {
  if(!server?.listening)return Promise.resolve();
  return new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
}

// A single pair of listeners owns all leases. Authenticate before state or exports.
// Local bootstrap codes and remote pairing codes have different audiences and are single use.
export class DeckServer {
  constructor({runtime,shutdown,mode='live',review=false}={}) {
    this.runtime=runtime;this.shutdown=shutdown;this.mode=mode;this.review=review&&mode==='replay';
    this.sessions=new Map();this.codes=new Map();this.failures=new Map();this.privateUrl=null;this.networkWarning='';
  }
  async listen(port=47638) {
    this.local=http((req,res)=>this.handle(req,res,false));
    const p=await start(this.local,port,'127.0.0.1');
    this.url='http://127.0.0.1:'+p;
    return this.url;
  }
  async privateListen(network) {
    if(!network)return;
    this.network=network;
    this.remote=https(network.tls,(req,res)=>this.handle(req,res,true));
    const port=await start(this.remote,network.port,network.bind);
    this.privateUrl='https://'+network.host+(port===443?'':':'+port);
  }
  issue(role='operator') {
    this.prune();
    if(this.codes.size>=24)this.codes.delete(this.codes.keys().next().value);
    const code=role==='operator'?token():randomBytes(12).toString('base64url');
    this.codes.set(code,{role,expires:Date.now()+(role==='operator'?90000:120000)});
    return code;
  }
  prune(){
    for(const map of [this.codes,this.sessions,this.failures])for(const [id,v] of map)if(v.expires<=Date.now())map.delete(id);
  }
  session(code,privateLink) {
    const entry=this.codes.get(code);
    if(!entry||entry.expires<=Date.now()||(entry.role==='operator')===privateLink)return null;
    this.codes.delete(code);
    const sid=token();
    if(this.sessions.size>=32)this.sessions.delete(this.sessions.keys().next().value);
    this.sessions.set(sid,{role:entry.role,privateLink,expires:Date.now()+(privateLink?8:24)*3600000});
    return sid;
  }
  replayData() {return this.replay??=makeReplay();}
  async handle(req,res,privateLink) {
    try {
      for(const [k,v] of Object.entries(secure))res.setHeader(k,v);
      const base=privateLink?this.privateUrl:this.url;
      const ip=req.socket.remoteAddress;
      if(!base||req.headers.host!==new URL(base).host||!req.url.startsWith('/')||req.url.startsWith('//')||
        (privateLink&&!privateAddress(ip)&&!(this.network.bind==='127.0.0.1'&&ip==='127.0.0.1')))return reply(res,403,'Access denied.');
      const url=new URL(req.url,base), path=url.pathname;
      if(url.origin!==base)return reply(res,403,'Invalid origin.');
      this.prune();
      if(req.method==='GET'&&Object.hasOwn(files,path)){
        const [filename,type]=files[path];
        const data=readFileSync(new URL('../public/'+filename,import.meta.url));
        res.writeHead(200,{'Content-Type':type.startsWith('font/')?type:type+'; charset=utf-8'});res.end(data);return;
      }
      if(req.method==='GET'&&!privateLink&&path.startsWith('/open/')){
        const sid=this.session(path.slice(6),false);
        res.writeHead(303,{Location:'/',...(sid?{'Set-Cookie':cookie(sid,false)}:{})});res.end();return;
      }
      let content={};
      if(req.method==='POST'){
        if(req.headers.origin!==base||req.headers['x-flight-deck']!=='1'||
          !/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return reply(res,403,'Use the authenticated dashboard.');
        try{content=await body(req);}catch{return reply(res,400,'Invalid request.');}
        if(path==='/api/login') {
          const rate=this.failures.get(ip)??{n:0,expires:Date.now()+60000};
          if(rate.n>=6||this.failures.size>1024)return reply(res,429,'Too many attempts. Wait one minute.');
          const sid=typeof content.code==='string'?this.session(content.code.trim(),privateLink):null;
          if(!sid){rate.n++;this.failures.set(ip,rate);return reply(res,401,'Invalid or expired pairing code.');}
          this.failures.delete(ip);
          return reply(res,200,'Connected.',{'Set-Cookie':cookie(sid,privateLink)});
        }
      } else if(req.method!=='GET')return reply(res,405,'Method not supported.');
      const name=privateLink?'__Host-viator=':'viator=';
      const sid=(req.headers.cookie||'').split(/;\s*/).find(c=>c.startsWith(name))?.slice(name.length);
      const auth=this.sessions.get(sid);
      const demo=this.review&&!privateLink&&req.method==='GET';
      if(!demo&&(!auth||auth.privateLink!==privateLink))return reply(res,401,'Sign in to Flight Deck.');
      const replay=this.mode==='replay'||url.searchParams.get('replay')==='1';
      const role=replay?'viewer':auth.role;
      if(req.method==='POST'){
        if(path==='/api/logout'){this.sessions.delete(sid);return reply(res,200,'Signed out.',{'Set-Cookie':cookie('',privateLink)});}
        if(role==='viewer')return reply(res,403,'This session is read only.');
        if(path==='/api/pair') {
          if(role!=='operator'||!this.privateUrl)return reply(res,403,'Private HTTPS is not enabled.');
          if(!['viewer','remote'].includes(content.role)||content.role==='remote'&&!this.network.allowControl)
            return reply(res,403,'Remote control is disabled on the recorder PC.');
          return reply(res,200,{ok:true,code:this.issue(content.role),message:'Valid once for two minutes.'});
        }
        if(path!=='/api/control')return reply(res,404,'Unknown action.');
        const {action,account}=content;
        if(role==='remote') {
          if(!this.network.allowControl||!['pause','resume'].includes(action)||typeof account!=='string'||!/^\d{1,5}$/.test(account))
            return reply(res,403,'Remote controls are limited to pause and resume.');
          const lane=this.runtime.engine.accounts.find(a=>a.account===account);
          if(!lane?.enabled||lane.halt||!((action==='pause'&&lane.intent==='run'&&!lane.released&&lane.status!=='blocked')||
            (action==='resume'&&lane.status==='paused'&&lane.released)))return reply(res,409,'Review this account on the recorder PC.');
        }
        if(action==='quit') {reply(res,200,'Closing the recorder.');setTimeout(()=>this.shutdown?.(),100);return;}
        if(action==='replay')return reply(res,200,{ok:true,url:'/?replay=1'});
        if(typeof action!=='string'||(action!=='stopAll'&&(typeof account!=='string'||!/^\d{1,5}$/.test(account))))
          return reply(res,400,'Select an account.');
        try{return reply(res,200,await (action==='setAccountName'
          ? this.runtime.control(action,account,content.displayName)
          : this.runtime.control(action,account)));}
        catch(e){return reply(res,409,/^[A-Za-z0-9 .,'-]{1,130}$/.test(e.message)?e.message:'Action unavailable. Check the recorder PC.');}
      }
      if(path==='/api/state'){
        const snapshot=replay?this.replayData().view():this.runtime.view({localNames:role==='operator'&&!privateLink});
        if(!replay&&this.networkWarning&&!snapshot.health.lastError)snapshot.health.lastError=this.networkWarning;
        return reply(res,200,{...snapshot,role,privateUrl:role==='operator'?this.privateUrl:null,
          remoteControl:role==='operator'&&!!this.network?.allowControl});
      }
      const receiptRoute=path.match(/^\/api\/session-receipt\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.zip$/);
      if(receiptRoute){
        const store=replay?this.replayData().store:this.runtime.store;
        const report=store.sessionReceiptExport(receiptRoute[1]);
        if(!report)return reply(res,404,'No saved session receipt.');
        const name=sessionReceiptFileName(report.receipt);
        res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="'+name+'"'});
        res.end(zipFiles(sessionReceiptFiles(report)));return;
      }
      const archivePreview=path.match(/^\/api\/archive\/(20\d\d-\d\d-\d\d)\/preview$/);
      if(archivePreview){
        const day=archivePreview[1];
        if(!exportDayOK(day))return reply(res,400,'Invalid archive date.');
        const store=replay?this.replayData().store:this.runtime.store;
        return reply(res,200,store.archiveDayPreview(day));
      }
      const archive=path.match(/^\/api\/archive\/(20\d\d-\d\d-\d\d)\/(rounds|details|diagnostics)\.zip$/);
      if(archive){
        const [,day,kind]=archive;if(!exportDayOK(day))return reply(res,400,'Invalid archive date.');
        const store=replay?this.replayData().store:this.runtime.store;
        const selected=dayExportFiles(day,kind,store.recordsForDay(day));
        res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="'+
          (replay?'SAMPLE-':'')+'FlightDeck-'+kind+'-'+day+'-SAST.zip"'});
        res.end(zipFiles(selected));return;
      }
      const match=path.match(/^\/api\/export\/(20\d\d-\d\d-\d\dT\d\d)\.(csv|json)$/);
      if(match){
        const [,hour,ext]=match,store=replay?this.replayData().store:this.runtime.store;
        if(!store.flushHour(hour))return reply(res,404,'No observations in this hour.');
        const stream=createReadStream(join(store.exportDir,hour+'.'+ext));
        res.writeHead(200,{'Content-Type':ext==='csv'?'text/csv; charset=utf-8':'application/json',
          'Content-Disposition':'attachment; filename="'+(replay?'SAMPLE-':'')+'FlightDeck-'+hour+'-SAST.'+ext+'"'});
        res.on('close',()=>stream.destroy());stream.on('error',()=>res.destroy());stream.pipe(res);return;
      }
      reply(res,404,'Unknown resource.');
    }catch{if(!res.headersSent)reply(res,503,'Recorder unavailable. Review the host PC.');else res.destroy();}
  }
  async close(){await Promise.all([terminate(this.remote),terminate(this.local)]);this.replay?.close();this.sessions.clear();this.codes.clear();}
}
