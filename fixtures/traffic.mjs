// Fixed test data only. No remote endpoints, page access or live persistence.
import {Engine} from '../src/engine.mjs';
import {Store} from '../src/store.mjs';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
const values = {
  A:['1.07','2.84','1.36','8.10','3.77','15.40','1.01','2.05','1.25','3.12','11.60','1.45','1.00','1.94','7.89','2.31','1.59','4.70','1.26','3.69','6.21','1.67','18.40','1.89','3.28'],
  B:['5.32','1.13','2.18','6.28','9.17','1.18','22.53','4.13','1.42','2.14','1.09','1.90','1.81','6.17','2.10','13.73','1.33','4.18','3.04','1.44','1.57','1.71','1.93','1.29','2.59'],
  C:['4.35','2.96','1.21','7.22','8.52','4.43','3.65','3.56','2.79','8.93','2.13','1.76','4.91','1.38','1.14','7.56','1.98','36.16','1.56','2.01','1.66','3.32','6.71','1.78','1.50']
};
export const history = (lane,offset=0) => values[lane].map((_,i)=>({
  value:values[lane][((i-offset)%25+25)%25],id:String(({A:412560,B:823080,C:710000})[lane]+offset-i)
}));
export const round = (item,at,index=0,backfill=false) => ({...item,at,proof:'visible-card',backfill,cardTime: new Date(Date.parse(at)+7200000).toISOString().slice(11,19),
  evidence:{index,cardId:item.id,cardValue:item.value,fixture:true}});
export function packet(at,lane,offset=0,{phase='waiting',count=0,backfill=false}={}) {
  const window=history(lane,offset);
  return {at,phase,status:'ready',window,reason:'Fixture • rendered history',observations:[],rounds:window.slice(0,count).map((x,i)=>round(x,at,i,i>0||backfill))};
}
export function trace(store,{at='2026-12-18T21:59:55.000Z',capture=()=>{}}={}) {
  let now=Date.parse(at); const clock=()=>new Date(now).toISOString();
  const system=new Engine(store,{clock,mode:'replay',resume:false});
  function send(id,lane,offset,options={},advance=120) {
    now+=advance;system.receive(id,packet(clock(),lane,offset,options));
  }
  system.startAll();system.take();system.control('enableStandby','3');
  const mark=label=>capture(label,system.view());
  mark('Opening two isolated accounts');
  send('1','A',0,{count:9,backfill:true}); send('2','B',0,{count:9,backfill:true});
  mark('Distinct histories confirmed');
  for(let i=0;i<3;i++){
    send('1','A',i,{phase:'waiting'},280);send('2','B',i,{phase:'waiting'});
    send('1','A',i,{phase:'flying'},250);send('2','B',i,{phase:'flying'});
    send('1','A',i+1,{phase:'ended',count:1},310);send('2','B',i+1,{phase:'ended',count:1});
    mark('Both accounts recorded a new final');
  }
  system.control('pause','2');system.take();system.released('2',true);system.take();
  mark('Account 2 released for manual use');
  send('1','A',3);send('3','A',3,{count:1,backfill:true});
  mark('Account 3 duplicates the reference');
  send('1','A',3,{},1000);send('3','B',4,{count:2,backfill:true});
  mark('Account 3 takes over lane B');
  system.control('resume','2');
  mark('Account 2 returns as standby');
  send('1','A',3,{phase:'flying'});send('1','A',4,{phase:'ended',count:1},520);
  send('3','B',4);store.flush();
  mark('Both histories covered after recovery');
  return system;
}
export function makeReplay() {
  const dir=mkdtempSync(join(tmpdir(),'FlightDeck-replay-'));
  const frames=[];
  const store=new Store(dir),engine=trace(store,{capture:(label,view)=>{
    view.health.memoryMB=null;view.health.freeGB=null;
    frames.push({...view,label,role:'viewer'});
  }});
  const view=()=>{
    const last=frames.at(-1);
    return {...last,frames:frames.map(f=>({...f,hours:last.hours}))};
  };
  return {store,engine,view,close(){store.close();rmSync(dir,{recursive:true,force:true});}};
}
