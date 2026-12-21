import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request as http} from 'node:http';
import {request as https} from 'node:https';
import {DeckServer,privateAddress,readNetwork} from '../src/server.mjs';
import {makeReplay} from '../fixtures/traffic.mjs';
const openssl=process.platform==='win32'?['ucrt64','mingw64'].map(d=>join(process.env.ProgramFiles,'Git',d,'bin','openssl.exe')).find(existsSync):'openssl';
function req(base,path,options={}){
  const {cookie,post,ca,headers}=options,origin=new URL(base);
  return new Promise((resolve,reject)=>{
    const runner=ca?https:http;
    const q=runner(new URL(path,origin),{ca,method:post?'POST':'GET',agent:false,
      headers:{...(cookie?{cookie}:{}),...(post?{'Content-Type':'application/json',Origin:base,'X-Flight-Deck':'1'}:{}),...headers}
    },r=>{
      let raw='';r.setEncoding('utf8');
      r.on('data',chunk=>raw+=chunk);
      r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,cookie:r.headers['set-cookie']?.[0]?.split(';')[0],
        data:r.headers['content-type']?.startsWith('application/json')?JSON.parse(raw):raw}));
    });
    q.on('error',reject);q.setTimeout(6000,()=>q.destroy(Error('Test listener timed out')));
    q.end(post?JSON.stringify(post):undefined);
  });
}
async function rig(t){
  const replay=makeReplay(),calls=[];
  const server=new DeckServer({runtime:{engine:replay.engine,store:replay.store,view:opts=>({...replay.engine.view(opts),mode:'fixture'}),
    control:async(action,account,value)=>{if(action==='setAccountName')return replay.engine.control(action,account,value);calls.push({action,account});return 'accepted';}}});
  const url=await server.listen(0);
  t.after(async()=>{await server.close();replay.close();});
  const ticket=server.issue();
  const login=await req(url,'/open/'+ticket);
  assert.equal(login.status,303);assert.equal(login.headers.location,'/');
  assert.match(login.headers['set-cookie'][0],/HttpOnly; SameSite=Strict/);
  assert.equal((await req(url,'/open/'+ticket)).cookie,undefined);
  return {server,url,calls,local:login.cookie};
}
test('no evidence without a session, no mutation on GET, cross-origin or invalid headers',async t=>{
  const {server,url,calls,local:cookie}=await rig(t);
  const post={action:'pause',account:'1'};
  assert.equal((await req(url,'/api/state')).status,401);
  assert.equal((await req(url,'/api/export/2026-12-18T23.json')).status,401);
  assert.equal((await req(url,'/api/state',{cookie,headers:{host:'example.invalid'}})).status,403);
  assert.equal((await req(url,'/api/control',{cookie})).status,404);
  for(const headers of [{Origin:'null'},{Origin:'https://example.invalid'},{'X-Flight-Deck':'0'},{'Content-Type':'text/plain'}])
    assert.equal((await req(url,'/api/control',{cookie,post,headers})).status,403);
  assert.equal((await req(url,'/api/pair',{cookie,post:{role:'viewer'}})).status,403);
  assert.equal((await req(url,'/.private/flight.sqlite',{cookie})).status,404);
  assert.deepEqual(calls,[]);
  assert.equal((await req(url,'/api/control',{cookie,post})).status,200);assert.deepEqual(calls,[post]);
  assert.equal((await req(url,'/api/logout',{cookie,post:{}})).status,200);
  assert.equal((await req(url,'/api/state',{cookie})).status,401);
  const expired=server.issue();server.codes.get(expired).expires=0;
  for(let i=0;i<6;i++)assert.equal((await req(url,'/api/login',{post:{code:expired}})).status,401);
  assert.equal((await req(url,'/api/login',{post:{code:expired}})).status,429);
});
test('local dashboard, playback, attachment exports, role isolation and second worker guard',async t=>{
  const {url,calls,local:cookie}=await rig(t);
  const other=new DeckServer();
  await assert.rejects(other.listen(Number(new URL(url).port)),e=>e.code==='EADDRINUSE');
  await other.close();
  for(const path of ['/','/deck.js','/deck.css','/mark.svg','/airframe.svg']) {
    const page=await req(url,path);assert.equal(page.status,200);
    assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);
    assert.ok(page.data.length>120);
  }
  const main=await req(url,'/api/state',{cookie});assert.equal(main.data.role,'operator');
  const fixture=await req(url,'/api/state?replay=1',{cookie});
  assert.equal(fixture.data.role,'viewer');assert.equal(fixture.data.mode,'replay');
  assert.equal((await req(url,'/api/control?replay=1',{cookie,post:{action:'stopAll'}})).status,403);
  assert.deepEqual(calls,[]);
  for(const {hour,count} of fixture.data.hours){
    const json=await req(url,'/api/export/'+hour+'.json?replay=1',{cookie});
    assert.match(json.headers['content-disposition'],/attachment.*SAMPLE/);assert.equal(json.data.rounds.length,count);
    const csv=await req(url,'/api/export/'+hour+'.csv?replay=1',{cookie});
    assert.equal(csv.data.split('\r\n').filter(x=>x.startsWith('"round"')).length,count);
  }
});
test('remote binding is off by default and rejects public or wildcard addresses',t=>{
  const dir=mkdtempSync(join(tmpdir(),'viator-net-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  assert.equal(readNetwork(dir),null);
  for(const ip of ['0.0.0.0','8.8.8.8','127.0.0.1','100.128.1.1','172.32.0.1','::','localhost']) {
    assert.equal(privateAddress(ip),false);
    writeFileSync(join(dir,'private-network.json'),JSON.stringify({enabled:true,bind:ip}));
    assert.throws(()=>readNetwork(dir));
  }
  for(const ip of ['192.168.1.1','10.1.2.3','172.30.4.1','100.70.5.4'])assert.equal(privateAddress(ip),true);
});
test('TLS loopback device simulation: pairing codes, viewer limits and pause-only control', {skip:!openssl?'Install Git for Windows with its OpenSSL to run the isolated TLS test.':false},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'viator-tls-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const config=join(dir,'fixture.cnf');
  writeFileSync(config,'[req]\ndistinguished_name=dn\nx509_extensions=extensions\nprompt=no\n[dn]\nCN=127.0.0.1\n[extensions]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout','key.pem','-out','cert.pem','-config',config],{cwd:dir,windowsHide:true,stdio:'pipe',timeout:20000});
  const ca=readFileSync(join(dir,'cert.pem')),key=readFileSync(join(dir,'key.pem'));
  const {server,url,local,calls}=await rig(t);
  await server.privateListen({bind:'127.0.0.1',host:'127.0.0.1',port:0,tls:{key,cert:ca},allowControl:false});
  const remote=server.privateUrl;
  const pair=role=>req(url,'/api/pair',{cookie:local,post:{role}});
  const login=code=>req(remote,'/api/login',{ca,post:{code}});
  assert.equal((await pair('remote')).status,403);
  assert.equal((await login(server.issue())).status,401);
  const viewer=(await pair('viewer')).data.code;
  assert.equal((await req(url,'/api/login',{post:{code:viewer}})).status,401);
  const auth=await login(viewer);assert.equal(auth.status,200);assert.match(auth.headers['set-cookie'][0],/__Host-viator=.*Secure/);
  assert.equal((await login(viewer)).status,401);
  assert.equal((await req(remote,'/api/state',{ca,cookie:local})).status,401);
  assert.equal((await req(url,'/api/control',{cookie:local,post:{action:'setAccountName',account:'1',displayName:'Internal Test Alias'}})).status,200);
  assert.match(JSON.stringify((await req(url,'/api/state',{cookie:local})).data),/Internal Test Alias/);
  const view=await req(remote,'/api/state',{ca,cookie:auth.cookie});assert.equal(view.data.role,'viewer');
  assert.doesNotMatch(JSON.stringify(view.data),/Internal Test Alias/);
  const archive=await req(remote,'/api/export/2026-12-18T23.json',{ca,cookie:auth.cookie});
  assert.equal(archive.status,200);assert.doesNotMatch(JSON.stringify(archive.data),/Internal Test Alias/);
  const control=(cookie,action,account='1')=>req(remote,'/api/control',{ca,cookie,post:{action,account}});
  assert.equal((await control(auth.cookie,'pause')).status,403);
  server.network.allowControl=true;
  const {cookie}=await login((await pair('remote')).data.code);
  for(const action of ['quit','retry','start','stop','stopAll','newLog','toggleReload','replay','enableStandby','setAccountName'])
    assert.equal((await control(cookie,action)).status,403);
  assert.equal((await control(cookie,'resume')).status,409);
  assert.equal((await control(cookie,'pause')).status,200);
  assert.equal((await req(remote,'/api/pair',{ca,cookie,post:{role:'viewer'}})).status,403);
  assert.deepEqual(calls,[{action:'pause',account:'1'}]);
  server.network.allowControl=false;assert.equal((await control(cookie,'pause')).status,403);
});
