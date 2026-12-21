import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {Engine} from '../src/engine.mjs';

test('Flight Log state keeps canonical round clocks separate from verification order',()=>{
  const dir=mkdtempSync(join(tmpdir(),'flight-log-')),store=new Store(dir,{minFreeBytes:0});
  try{
    const write=(id,at,cardTime)=>store.commit({source:'A',account:'1',at,rounds:[{
      id,value:'1.12',proof:'visible-card',backfill:true,cardTime,evidence:{cardId:id,cardValue:'1.12'}
    }]});
    write('2001','2026-12-20T22:00:30Z','00:00:15');
    write('2002','2026-12-20T22:00:31Z','23:59:45');
    write('2003','2026-12-20T22:00:32Z',null);
    const view=new Engine(store,{clock:()=> '2026-12-20T22:01:00.000Z'}).view();
    assert.deepEqual(view.rounds.map(r=>r.id),['2003','2002','2001']);
    assert.deepEqual(view.roundOrder,['A:2003','A:2001','A:2002']);
    assert.deepEqual(view.roundClock['A:2002'],{sortTime:'2026-12-20T23:59:45+02:00',orderedBy:'history-clock'});
    assert.equal(view.roundClock['A:2003'].orderedBy,'verification-only');
    assert.equal(view.rounds.find(r=>r.id==='2002').at,'2026-12-20T22:00:31.000Z');
    assert.equal(view.rounds.find(r=>r.id==='2002').start,null);
    assert.equal(view.rounds.find(r=>r.id==='2002').end,null);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
