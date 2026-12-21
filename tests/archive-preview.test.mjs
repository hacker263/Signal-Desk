import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {DeckServer} from '../src/server.mjs';
import {roundArchive} from '../src/round-export.mjs';

function put(store,source,id,at,cardTime){
  store.commit({source,account:source==='A'?'1':'2',at,rounds:[{
    id,value:'2.15',cardTime,backfill:true,proof:'visible-card',evidence:{cardId:id,cardValue:'2.15'}
  }]});
}
test('archive preview matches the exact projected day, explicit sessions and open or overlapping gaps',()=>{
  const dir=mkdtempSync(join(tmpdir(),'day-preview-'));const store=new Store(dir,{minFreeBytes:0});
  const date='2026-12-20';
  try{
    put(store,'A','3001','2026-12-20T20:25:00Z','22:24:59');
    store.gapOpen('A','2026-12-20T20:30:00Z','A missed span','1');
    store.gapClose('A','2026-12-20T21:30:00Z','A resumed');
    put(store,'A','3002','2026-12-20T22:00:07Z','23:59:58');
    put(store,'B','4001','2026-12-20T22:00:08Z','00:00:03');
    store.gapOpen('B','2026-12-20T21:59:59Z','B open','2');
    store.gapOpen('A','2026-12-20T21:59:58Z','A open','1');
    const preview=store.archiveDayPreview(date);
    assert.deepEqual(preview,{
      date,timezone:'Africa/Johannesburg',lanes:[
        {lane:'A',rounds:2,timed:0,recovered:0,sessions:1,gaps:2,openGaps:1},{lane:'B',rounds:0,timed:0,recovered:0,sessions:0,gaps:1,openGaps:1}
      ]
    });
    const exact=roundArchive(date,store.recordsForDay(date));
    for(const {lane,rounds,sessions,gaps,openGaps} of preview.lanes){
      assert.deepEqual([rounds,sessions,gaps,openGaps],[
        exact.rounds.filter(r=>r.lane===lane).length,exact.sessions.filter(r=>r.lane===lane).length,
        exact.gaps.filter(r=>r.lane===lane).length,exact.gaps.filter(r=>r.lane===lane&&!r.to).length
      ]);
    }
    store.commit({source:'A',account:'1',at:'2026-12-21T12:00:00Z',events:[{type:'retry',message:'Not an archive boundary'}]});
    assert.strictEqual(store.archiveDayPreview(date),preview,'unrelated diagnostics do not trigger projection');
    store.gapClose('B','2026-12-21T12:04:00Z','B closed after midnight');
    assert.equal(store.archiveDayPreview(date).lanes.find(r=>r.lane==='B').openGaps,0);
    assert.equal(store.archiveDayPreview(date).lanes.find(r=>r.lane==='B').gaps,1);
    assert.deepEqual(store.archiveDayPreview('2026-12-18').lanes,[]);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
test('archive preview validates date and returns only aggregate counts after authentication',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'preview-http-'));const store=new Store(dir,{minFreeBytes:0});
  const server=new DeckServer({runtime:{store}});
  try{
    const url=await server.listen(0);
    put(store,'A','3001','2026-12-20T20:25:00Z','22:24:59');
    const path=url+'/api/archive/2026-12-20/preview';
    assert.equal((await fetch(path)).status,401);
    const login=await fetch(url+'/open/'+server.issue(),{redirect:'manual'});
    const cookie=login.headers.get('set-cookie').split(';')[0];
    const response=await fetch(path,{headers:{cookie}});
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{
      date:'2026-12-20',timezone:'Africa/Johannesburg',lanes:[{lane:'A',rounds:1,timed:0,recovered:0,sessions:1,gaps:0,openGaps:0}]
    });
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.equal((await fetch(url+'/api/archive/2026-02-31/preview',{headers:{cookie}})).status,400);
  }finally{await server.close();store.close();rmSync(dir,{recursive:true,force:true});}
});
