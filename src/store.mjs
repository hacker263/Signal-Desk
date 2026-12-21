// The journal is authoritative. Hour files are rebuildable views of a committed revision.
import { DatabaseSync } from 'node:sqlite';
import { TIMING_PROOF_TTL_MS } from './match.mjs';
import {roundArchiveDay,orderVisibleRounds} from '../public/round-order.mjs';
import {archiveDayPreview,HISTORY_RECOVERY,isArchiveBoundary,roundArchive} from './round-export.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, statfsSync, existsSync, openSync, writeSync, fsyncSync, closeSync, renameSync } from 'node:fs';
import { resolve, join } from 'node:path';

const zone = 'Africa/Johannesburg';
const hourPattern = /^\d{4}-\d\d-\d\dT\d\d$/;
const validId = x => typeof x === 'string' && /^\d{4,20}$/.test(x);
const validValue = x => typeof x === 'string' && /^[1-9]\d{0,8}\.\d{2}$/.test(x);
const kinds = ['rounds', 'events', 'gaps', 'observations', 'conflicts'];
const json = JSON.stringify;
const MiB = 1024 * 1024;

function utc(input) {
  if (typeof input !== 'string' || !/^20\d{2}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(input))
    throw new TypeError('Expected an ISO UTC observation time with seconds');
  const ms = Date.parse(input);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== input.slice(0, 19))
    throw new TypeError('Invalid observation time');
  const fraction = (input.split('.')[1]?.slice(0, -1) ?? '').padEnd(3, '0');
  return input.slice(0, 19) + '.' + fraction + 'Z';
}

// Store all sampling digits. Compare a fixed-width representation, including
// for two observations inside the same millisecond.
function order(at) { return at.slice(0, -1).padEnd(29, '0'); }
function stamp(source, account, at) {
  if (typeof source !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(source))
    throw new TypeError('Expected a source alias');
  if (account != null && (typeof account !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,19}$/.test(account)))
    throw new TypeError('Expected an account alias');
  at = utc(at);
  // SAST is UTC+02:00 for the supported recording dates. Never use the host's clock zone.
  const localAt = new Date(Date.parse(at) + 7_200_000).toISOString().slice(0, 19) + at.slice(19, -1) + '+02:00';
  return {source, account:account ?? null, at, zone, localDate:localAt.slice(0, 10), localAt, hour:localAt.slice(0, 13)};
}
function safeText(text, max=512) {
  if (typeof text !== 'string') return '';
  if (/https?:\/\/|\b(?:authorization|password|cookie|secret|token|passcode|bearer)\s*[:= ]\s*\S/i.test(text))
    return '[redacted]';
  return text.replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, max);
}
// Only structured observer evidence belongs here. Neither URLs nor raw browser
// output nor login artifacts are part of the recorder contract.
function scrub(x, depth=0) {
  if (depth > 12) return null;
  if (x == null || typeof x === 'number' || typeof x === 'boolean') return x;
  if (typeof x === 'string') return safeText(x, 1024);
  if (Array.isArray(x)) return x.slice(0, 128).map(v => scrub(v, depth + 1));
  if (typeof x !== 'object') return null;
  const out = Object.create(null);
  for (const [k,v] of Object.entries(x).slice(0,128)) {
    if (/pass(word|code)|cookie|storageState|authorization|secret|token|credential|sessionId|user(name)?$|e-?mail|phone|profile|url|html|image|screenshot|^raw$|^__proto__$/i.test(k)) continue;
    out[k] = scrub(v, depth + 1);
  }
  return out;
}
function bounded(x, max=128*1024) {
  const data = json(x);
  if (typeof data !== 'string' || Buffer.byteLength(data) > max) throw new RangeError('Record too large or invalid');
  return data;
}
function windowData(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.slice(0, 25).map(x => ({id:validId(x?.id) ? x.id : null, value:validValue(x?.value) ? x.value : null}));
}
function bracket(range, at) {
  if (!range || !safeText(range.provenance).trim()) return null;
  let from, to;
  try { from = utc(range.from); to = utc(range.to); } catch { return null; }
  if (order(from) > order(to) || order(to) > order(at)) return null;
  return {from, to, provenance:safeText(range.provenance, 120), uncertaintyMs:Date.parse(to) - Date.parse(from) +
    (Number(order(to).slice(23)) - Number(order(from).slice(23))) / 1e6};
}
// The History card is the official result, not a source of start or end time.
function linkedTiming(row, snapshot, at) {
  const v=row.evidence?.timingLink, e=bracket(row.end??row.start,at);
  const strict=v?.method==='observed-boundaries/ordered-chip/card-v2';
  if (!v || !e || (!strict&&v.method!=='observed-boundaries/ordered-chip/card-v1') ||
      v.cardId!==row.id || v.chipValue!==row.value || (v.liveFinal!=null&&v.liveFinal!==row.value) ||
      !Number.isInteger(v.index) || v.index<0 || v.index>=snapshot.length ||
      v.index!==row.evidence.index || snapshot[v.index].value!==row.value ||
      (snapshot[v.index].id!==null && snapshot[v.index].id!==row.id)) return false;
  try {
    const chipAt=order(utc(v.chipAt));
    if(strict){
      const s=bracket(row.start,at),close=bracket(row.end,at);
      if(!s||!close||order(s.to)>order(close.from)||s.uncertaintyMs<=0||s.uncertaintyMs>500||
        close.uncertaintyMs<=0||close.uncertaintyMs>500||row.backfill||row.evidence.stableReads!==2||
        row.evidence.stripVerified!==true||row.evidence.expected!==row.value||v.index!==0||snapshot[0].id!==row.id||
        chipAt>order(at)||Date.parse(v.chipAt)-Date.parse(close.to)>2000||
        order(close.to)>chipAt||order(utc(v.stripCheckedAt))<order(at)||
        v.stripCheckedAt!==row.evidence.stripCheckedAt||Date.parse(v.stripCheckedAt)-Date.parse(close.to)>4500)return false;
      const ordered=validId(v.priorId)&&v.priorId!==row.id&&v.unchangedAfterClose&&v.readFrom&&
        order(utc(v.unchangedAfterClose))>order(close.to)&&order(utc(v.readFrom))>order(utc(v.unchangedAfterClose))&&
        order(utc(v.readFrom))<=chipAt;
      return v.liveFinal===row.value||!!ordered;
    }
    return order(e.to)<=chipAt && chipAt<=order(at) && Date.parse(at)-Date.parse(e.to)<=TIMING_PROOF_TTL_MS;
  } catch { return false; }
}
function roundIssue(row, source) {
  if (!validId(row?.id)) return 'Missing or malformed official round ID';
  if (!validValue(row?.value)) return 'Missing or malformed final multiplier';
  if (row.proof !== 'visible-card' || row.evidence?.cardId !== row.id || row.evidence?.cardValue !== row.value)
    return 'Card proof does not match both the official ID and final';
  if (source.startsWith('unmatched-')) return 'Unmatched history, ownership unconfirmed';
  return null;
}
function observed(row, when, window, reason) {
  return {...when, reason:safeText(reason) || 'Unverified observation', id:validId(row?.id) ? row.id : null,
    value:validValue(row?.value) ? row.value : null, evidence:scrub(row?.evidence ?? {}), window};
}
function fingerprint(record) { return createHash('sha256').update(record).digest('hex'); }

const schema = `
  CREATE TABLE IF NOT EXISTS evidence (
    seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, source TEXT NOT NULL, at TEXT NOT NULL,
    hour TEXT NOT NULL, record_key TEXT NOT NULL, open INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL CHECK(json_valid(data)), UNIQUE(kind,source,record_key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS newest ON evidence(kind,at DESC,seq DESC);
  CREATE INDEX IF NOT EXISTS lane_recent ON evidence(source,at DESC,seq DESC) WHERE kind='rounds';
  CREATE INDEX IF NOT EXISTS hour_records ON evidence(hour,kind,at,seq);
  CREATE UNIQUE INDEX IF NOT EXISTS open_gap ON evidence(source) WHERE open=1;
  -- Derived lookup only. It can be rebuilt entirely from evidence.
  CREATE TABLE IF NOT EXISTS round_archive_index (
    seq INTEGER PRIMARY KEY, day TEXT NOT NULL, verified_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS archive_day_latest ON round_archive_index(day,verified_at DESC);
  CREATE TABLE IF NOT EXISTS round_archive_days (
    day TEXT PRIMARY KEY
  ) STRICT;
  CREATE TABLE IF NOT EXISTS hours (
    hour TEXT PRIMARY KEY, revision INTEGER NOT NULL, exported INTEGER NOT NULL DEFAULT 0,
    count INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX IF NOT EXISTS pending ON hours(hour) WHERE revision!=exported;
  CREATE TABLE IF NOT EXISTS counters (
    kind TEXT NOT NULL, source TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(kind,source)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS session_receipts (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, source TEXT NOT NULL,
    first_seq INTEGER NOT NULL, through_seq INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS recovery (
    key TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data))
  ) STRICT;
  PRAGMA user_version = 1;
`;

export class Store {
  #db;
  #queries = new Map();
  #closed = false;
  #archiveView = new Map();
  #dayPreviews = new Map();
  constructor(dir, { minFreeBytes=256*MiB }={}) {
    if (!Number.isSafeInteger(minFreeBytes) || minFreeBytes < 0) throw new RangeError('Invalid disk reserve');
    this.dir = resolve(dir);
    this.exportDir = join(this.dir, 'exports');
    this.minFreeBytes = minFreeBytes;
    mkdirSync(this.exportDir, {recursive:true});
    const db = this.#db = new DatabaseSync(join(this.dir, 'flight.sqlite'));
    try {
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (version !== 0 && version !== 1) throw new Error('Unsupported recorder database version');
      db.exec('PRAGMA busy_timeout=1200; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=256; PRAGMA journal_size_limit=8388608;');
      if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') throw new Error('Local WAL storage unavailable');
      this.#tx(() => {
        db.exec(schema);
        // A Review 4 database has no lookup yet. Also catch up if an older
        // build ran against this journal before the current process opened it.
        const {seq}=this.#q('SELECT COALESCE(MAX(seq),0) AS seq FROM round_archive_index').get();
        if(seq&&!this.#q('SELECT day FROM round_archive_days LIMIT 1').get()){
          db.exec('INSERT OR IGNORE INTO round_archive_days(day) SELECT DISTINCT day FROM round_archive_index');
        }
        const query=this.#q("SELECT seq,data FROM evidence WHERE seq>? AND kind='rounds' ORDER BY seq LIMIT 512");
        let cursor=seq;
        for(let batch; (batch=query.all(cursor)).length; cursor=batch.at(-1).seq){
          for(const row of batch)this.#indexRound(row.seq,JSON.parse(row.data));
        }
      });
    } catch (error) { db.close(); throw error; }
  }
  #q(sql) {
    if (!this.#queries.has(sql)) this.#queries.set(sql, this.#db.prepare(sql));
    return this.#queries.get(sql);
  }
  #tx(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.#db.exec('COMMIT');
      return out;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw error;
    }
  }
  freeBytes() {
    const {bsize, bavail} = statfsSync(this.dir);
    return bsize * bavail;
  }
  #guard(reserve=this.minFreeBytes) {
    if (this.freeBytes() < reserve)
      throw Object.assign(new Error('Disk reserve reached. Recording suspended. Free space on the recorder drive.'), {code:'LOW_DISK'});
  }
  #indexRound(seq,round,previousDay=null) {
    const day=roundArchiveDay(round);
    this.#q(`INSERT INTO round_archive_index(seq,day,verified_at) VALUES(?,?,?)
      ON CONFLICT(seq) DO UPDATE SET day=excluded.day`).run(seq,day,order(round.at));
    this.#q('INSERT OR IGNORE INTO round_archive_days(day) VALUES(?)').run(day);
    if(previousDay&&day!==previousDay)this.#q(`DELETE FROM round_archive_days WHERE day=? AND
      NOT EXISTS(SELECT 1 FROM round_archive_index WHERE day=?)`).run(previousDay,previousDay);
  }
  #dirty(hour, rounds=0) {
    this.#archiveView.clear();
    this.#q('INSERT INTO hours(hour,revision,count) VALUES(?,1,?) ON CONFLICT(hour) DO UPDATE SET revision=revision+1,count=count+excluded.count')
      .run(hour, rounds);
  }
  #insert(kind, record, key, open=0) {
    const data = bounded(record);
    const {changes,lastInsertRowid} = this.#q('INSERT INTO evidence(kind,source,at,hour,record_key,open,data) VALUES(?,?,?,?,?,?,?) ON CONFLICT(kind,source,record_key) DO NOTHING')
      .run(kind, record.source, order(record.at), record.hour, key ?? fingerprint(data), open, data);
    if (!changes) return null;
    if (kind==='rounds')this.#indexRound(lastInsertRowid,record);
    if(kind==='rounds'||kind==='gaps'||kind==='events'&&isArchiveBoundary(record))this.#dayPreviews.clear();
    this.#dirty(record.hour, kind === 'rounds' ? 1 : 0);
    this.#q('INSERT INTO counters(kind,source,n) VALUES(?,?,1) ON CONFLICT(kind,source) DO UPDATE SET n=n+1').run(kind, record.source);
    return lastInsertRowid;
  }
  #save(key, data) {
    this.#q('INSERT INTO recovery(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data WHERE recovery.data!=excluded.data')
      .run(key, bounded(scrub(data), MiB));
  }
  saveState(state) {
    this.#guard();
    this.#save('_state', state);
  }
  loadState() { return JSON.parse(this.#q('SELECT data FROM recovery WHERE key=\'_state\'').get()?.data ?? 'null'); }
  checkpoints() {
    return Object.fromEntries(this.#q('SELECT key,data FROM recovery WHERE key!=\'_state\'').all().map(r => [r.key,JSON.parse(r.data)]));
  }
  getRound(source,id) {
    const row = this.#q('SELECT data FROM evidence WHERE kind=\'rounds\' AND source=? AND record_key=?').get(source,id);
    return row ? JSON.parse(row.data) : null;
  }
  commit({source, account, at, window=[], rounds=[], observations=[], events=[], checkpoint, headSequence, captureSession, state}) {
    this.#guard();
    if (![rounds,observations,events].every(a => Array.isArray(a) && a.length <= 128))
      throw new RangeError('Expected at most 128 entries per batch type');
    const base = stamp(source,account,at), snapshot = windowData(window);
    const when = row => row?.at ? stamp(source, account, row.at) : base;
    const result = {inserted:0, conflicts:0, duplicates:0};
    return this.#tx(() => {
      for (const row of rounds) {
        const time = when(row);
        const issue = roundIssue(row,source);
        if (issue) {
          this.#insert('observations', observed(row, time, snapshot, issue));
          continue;
        }
        const linked=linkedTiming(row,snapshot,time.at);
        const allowed=row.evidence?.timingLink ? linked : !row.backfill;
        let start = allowed ? bracket(row.start,time.at) : null;
        let end = allowed ? bracket(row.end,time.at) : null;
        if (start && end && order(start.to) > order(end.to)) start = end = null;
        if ((row.start && !start) || (row.end && !end))
          this.#insert('observations', observed(row,time,snapshot,'Timing withheld because the bracket was invalid or the record was backfilled'));
        const cardTime = typeof row.cardTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?$/.test(row.cardTime)
          ? row.cardTime : null;
        const position=snapshot.findIndex(item=>item.id===row.id&&item.value===row.value);
        const feedSequence=Number.isSafeInteger(headSequence)&&headSequence>=snapshot.length&&position>=0?
          headSequence-position:null;
        let sessionFields={};
        if(Number.isSafeInteger(captureSession?.firstSeq)&&captureSession.firstSeq>=0){
          try{
            const captureStartedAt=utc(captureSession.startedAt);
            if(order(captureStartedAt)<=order(time.at))
              sessionFields={captureStartedAt,captureStartSeq:captureSession.firstSeq};
          }catch{}
        }
        const record = {...time, ...sessionFields, ...(feedSequence===null?{}:{feedSequence}), id:row.id, value:row.value, proof:row.proof, backfill:!!row.backfill,
          start, end, cardTime, cardTimeMeaning:cardTime ? 'unclassified' : null,
          evidence:scrub(row.evidence), window:snapshot};
        const first = this.getRound(source,row.id);
        if (!first) {
          this.#insert('rounds',record,row.id);
          result.inserted++;
        } else if (first.value === row.value) {
          // Do not rewrite the first proof, change its source, or inflate counts.
          // Only supplement a previously untimed ID from the SAME account.
          if(linked && end && !first.start && !first.end && first.account===account &&
             order(end.to)<=order(first.at) && order(first.at)<=order(time.at)) {
            // Capture the durable order of this amendment. A receipt with a
            // sequence at or below this fence already existed, even when its
            // end and this proof share a clock value or the clock moved back.
            const {n:fence}=this.#q('SELECT COALESCE(MAX(seq),0) AS n FROM session_receipts').get();
            const enriched={...first,start,end,evidence:{...first.evidence,timingLink:record.evidence.timingLink,
              timingConfirmedAt:time.at,timingConfirmedAfterReceiptSeq:fence}};
            const {seq}=this.#q("UPDATE evidence SET data=? WHERE kind='rounds' AND source=? AND record_key=? RETURNING seq")
              .get(bounded(enriched),source,row.id);
            this.#indexRound(seq,enriched,roundArchiveDay(first));
            this.#dayPreviews.clear();
            this.#dirty(first.hour);
          }
          result.duplicates++;
        } else {
          const conflict = {...record, originalValue:first.value, originalAt:first.at, originalAccount:first.account,
            reason:'Different final for an existing official ID'};
          if (this.#insert('conflicts', conflict, json([row.id,row.value,account]))) result.conflicts++;
          else result.duplicates++;
        }
      }
      for (const obs of observations) this.#insert('observations', observed(obs,when(obs),snapshot,obs?.reason));
      for (const event of events) {
        const record = {...when(event), type:safeText(event.type,64), message:safeText(event.message),
          evidence:scrub(event.evidence ?? {}), window:snapshot};
        this.#insert('events',record);
      }
      if (checkpoint !== undefined) this.#save(source, checkpoint);
      if (state !== undefined) this.#save('_state', state);
      return result;
    });
  }
  #openGap(source) { return this.#q('SELECT seq,data FROM evidence WHERE source=? AND open=1').get(source); }
  gapOpen(source, at, reason, account) {
    // Reserve a small emergency write path to report the low-disk outage itself.
    this.#guard(Math.min(this.minFreeBytes, MiB));
    const time = stamp(source,account,at);
    return this.#tx(() => {
      const current = this.#openGap(source);
      if (current) return current.seq;
      const gap = {...time,start:time.at,end:null,reason:safeText(reason),resolution:null,missed:null};
      const id = this.#insert('gaps',gap,time.at,1);
      if (id === null) return this.#q('SELECT seq FROM evidence WHERE kind=\'gaps\' AND source=? AND record_key=?').get(source,time.at).seq;
      this.#q('UPDATE evidence SET data=? WHERE seq=?').run(json({...gap,id}),id);
      return id;
    });
  }
  gapClose(source, at, reason, missed=null) {
    this.#guard();
    if (missed !== null && (!Number.isSafeInteger(missed) || missed < 0)) throw new RangeError('Invalid missed count');
    return this.#tx(() => {
      const row = this.#openGap(source);
      if (!row) return null;
      const gap = JSON.parse(row.data), end = utc(at);
      if (order(end) < order(gap.start)) throw new RangeError('Outage end precedes its start');
      Object.assign(gap, {end, resolution:safeText(reason), missed});
      this.#q('UPDATE evidence SET data=?,open=0 WHERE seq=?').run(json(gap),row.seq);
      this.#dayPreviews.clear();
      this.#dirty(gap.hour);
      this.#insert('events',{...stamp(source,gap.account,end),type:'gap_closed',message:gap.resolution,evidence:{gap}});
      return row.seq;
    });
  }
  recent(limit=80) {
    const n = Math.max(1,Math.min(500,Math.floor(limit) || 80));
    const result = {};
    const counts = {bySource:{}};
    for (const kind of kinds) {
      counts[kind] = 0;
      result[kind] = this.#q('SELECT data FROM evidence WHERE kind=? ORDER BY at DESC,seq DESC LIMIT ?')
        .all(kind,n).map(r => JSON.parse(r.data));
    }
    for (const {kind,source,n} of this.#q('SELECT kind,source,n FROM counters').all()) {
      counts[kind] += n;
      if (kind === 'rounds') counts.bySource[source] = n;
    }
    return {...result,counts};
  }
  recentForLane(source,limit=64) {
    const n=Math.max(1,Math.min(100,Math.floor(limit)||64));
    return this.#q("SELECT data FROM evidence WHERE kind='rounds' AND source=? ORDER BY at DESC,seq DESC LIMIT ?")
      .all(source,n).map(r=>JSON.parse(r.data));
  }
  recordsForDay(day,{summaryOnly=false}={}) {
    const low=day+'T00', high=new Date(Date.parse(day)+86400000).toISOString().slice(0,10)+'T23';
    const recent=this.#q(summaryOnly?
      `SELECT kind,data FROM evidence WHERE hour BETWEEN ? AND ? AND
        (kind IN ('gaps','rounds') OR kind='events' AND (
          json_extract(data,'$.type')='session_start' OR json_extract(data,'$.type')='control'
          AND json_extract(data,'$.message') IN ('Start requested','Resume requested'))) ORDER BY at,seq`:
      'SELECT kind,data FROM evidence WHERE hour BETWEEN ? AND ? ORDER BY at,seq').all(low,high);
    const older=this.#q(`SELECT kind,data FROM evidence WHERE hour < ? AND
      ((kind='gaps' AND (open=1 OR json_extract(data,'$.end') >= ?)) OR
       (kind='events' AND (json_extract(data,'$.type')='session_start' OR json_extract(data,'$.type')='control' AND json_extract(data,'$.message') IN
       ('Start requested','Resume requested')) AND seq IN (SELECT MAX(seq) FROM evidence WHERE hour < ?
        AND kind='events' AND (json_extract(data,'$.type')='session_start' OR json_extract(data,'$.type')='control' AND json_extract(data,'$.message') IN
        ('Start requested','Resume requested')) GROUP BY json_extract(data,'$.account')))) ORDER BY at,seq`)
      .all(low,new Date(Date.parse(day)-7200000).toISOString().slice(0,19),low);
    const records=Object.fromEntries(kinds.map(k=>[k,[]]));
    for(const row of [...older,...recent])records[row.kind].push(JSON.parse(row.data));
    return records;
  }
  receiptCursor() {return this.#q('SELECT COALESCE(MAX(seq),0) AS n FROM evidence').get().n;}
  saveSessionReceipt(source,{firstSeq,startedAt},when,reason) {
    if(!/^[AB](?:-\d+)?$/.test(source)||!Number.isSafeInteger(firstSeq)||firstSeq<0||
       !['stopped','paused','shutdown','new-history'].includes(reason))throw new TypeError('Invalid session receipt');
    const start=utc(startedAt), end=utc(when);
    if(order(end)<order(start))throw new RangeError('Receipt closed before it started');
    this.#guard();
    return this.#tx(()=>{
      const through=this.receiptCursor();
      const counts=this.#q(`SELECT count(*) AS rounds,
        sum(CASE WHEN json_type(data,'$.start')='object' AND json_type(data,'$.end')='object' THEN 1 ELSE 0 END) AS timed,
        sum(CASE WHEN json_extract(data,'$.backfill')=1 THEN 1 ELSE 0 END) AS backfilled,
        sum(CASE WHEN json_extract(data,'$.backfill')=1 AND json_extract(data,'$.evidence.historyRecovery') IN (?,?)
          THEN 1 ELSE 0 END) AS recovered
        FROM evidence WHERE kind='rounds' AND source=? AND seq>? AND seq<=?`)
        .get(HISTORY_RECOVERY.checkpoint,HISTORY_RECOVERY.held,source,firstSeq,through);
      const open=this.#q("SELECT data FROM evidence WHERE kind='gaps' AND source=? AND open=1").get(source);
      const gap=open?JSON.parse(open.data):null;
      const receipt={id:randomUUID(),source,startedAt:start,endedAt:end,reason,
        rounds:counts.rounds,timed:counts.timed??0,backfilled:counts.backfilled??0,
        recoveredFromHistory:counts.recovered??0,openGaps:gap?1:0,openGap:gap?{from:gap.start}:null};
      this.#q('INSERT INTO session_receipts(id,source,first_seq,through_seq,data) VALUES (?,?,?,?,?)')
        .run(receipt.id,source,firstSeq,through,json(receipt));
      return receipt;
    });
  }
  sessionReceipts(limit=6) {
    return this.#q('SELECT data FROM session_receipts ORDER BY seq DESC LIMIT ?')
      .all(Math.max(1,Math.min(48,Math.floor(limit)||6))).map(x=>JSON.parse(x.data));
  }
  sessionReceiptExport(id) {
    const row=this.#q('SELECT seq,source,first_seq,through_seq,data FROM session_receipts WHERE id=?').get(id);
    if(!row)return null;
    const receipt=JSON.parse(row.data);
    const rounds=this.#q("SELECT data FROM evidence WHERE kind='rounds' AND source=? AND seq>? AND seq<=? ORDER BY seq")
      .all(row.source,row.first_seq,row.through_seq).map(x=>{
        const item=JSON.parse(x.data);
        const fence=item.evidence?.timingConfirmedAfterReceiptSeq;
        const legacyAmendment=item.evidence?.timingConfirmedAt;
        const amendedAfterReceipt=Number.isSafeInteger(fence)?row.seq<=fence:
          legacyAmendment&&order(legacyAmendment)>order(receipt.endedAt);
        return amendedAfterReceipt?{...item,start:null,end:null}:item;
      });
    return {receipt,rounds};
  }
  archiveDayPreview(day) {
    if(this.#dayPreviews.has(day))return this.#dayPreviews.get(day);
    const records=this.recordsForDay(day,{summaryOnly:true});
    const data=archiveDayPreview(roundArchive(day,records),records.rounds);
    if(this.#dayPreviews.size>=8)this.#dayPreviews.delete(this.#dayPreviews.keys().next().value);
    this.#dayPreviews.set(day,data);
    return data;
  }
  archiveOverview(limit=3660) {
    limit=Math.max(1,Math.min(3660,Math.floor(limit)||3660));
    if(this.#archiveView.has(limit))return this.#archiveView.get(limit);
    const days=this.#q(`SELECT day FROM (
      SELECT DISTINCT substr(hour,1,10) AS day FROM hours
      UNION
      SELECT day FROM round_archive_days
    ) ORDER BY day DESC LIMIT ?`).all(limit).map(r=>r.day);
    const latest=this.#q('SELECT verified_at FROM round_archive_index WHERE day=? ORDER BY verified_at DESC LIMIT 1');
    const lastSaved=Object.fromEntries(days.map(day=>{
      const verified=latest.get(day)?.verified_at;
      return [day,verified?verified+'Z':null];
    }));
    const result={archiveDays:days,archiveLastSaved:lastSaved};
    this.#archiveView.set(limit,result);
    return result;
  }
  days(limit=3660) {return this.archiveOverview(limit).archiveDays;}
  hours(limit=168) {
    return this.#q('SELECT * FROM hours ORDER BY hour DESC LIMIT ?').all(Math.max(1,Math.min(10000,Math.floor(limit)||168)))
      .map(({hour,count,revision,exported}) => ({hour,count,revision,dirty:revision!==exported,json:hour+'.json',csv:hour+'.csv'}));
  }
  flush(limit=8) {
    const rows = this.#q('SELECT hour FROM hours WHERE revision!=exported ORDER BY hour LIMIT ?').all(Math.max(1,Math.min(256,Math.floor(limit)||8)));
    return rows.map(({hour}) => this.flushHour(hour));
  }
  flushHour(hour,{force=false}={}) {
    if (!hourPattern.test(hour)) throw new TypeError('Invalid SAST hour');
    const row = this.#q('SELECT * FROM hours WHERE hour=?').get(hour);
    if (!row) return null;
    const path = join(this.exportDir,hour);
    if (!force && row.revision === row.exported && existsSync(path+'.json') && existsSync(path+'.csv')) return hour;
    this.#guard();
    if (row.revision === row.exported) this.#q('UPDATE hours SET exported=0 WHERE hour=?').run(hour);
    const out = new StagedFile(path+'.json'), csv = new StagedFile(path+'.csv');
    try {
      const meta = {schemaVersion:1, hour, revision:row.revision, zone, count:row.count};
      out.append(json(meta).slice(0,-1));
      csv.append(fields.join(',')+'\r\n');
      for (const kind of kinds) {
        out.append(',\n"'+kind+'":[');
        let first = true;
        const query=this.#q('SELECT data FROM evidence WHERE hour=? AND kind=? ORDER BY at,seq');
        let records=query.iterate(hour,kind);
        if(kind==='rounds'){
          const hourRounds=query.all(hour,kind);
          const decoded=hourRounds.map(({data})=>JSON.parse(data));
          // Preserve legacy file order when no feed sequence was observed.
          if(decoded.some(r=>Number.isSafeInteger(r.feedSequence)))
            records=orderVisibleRounds(decoded).map(r=>({data:json(r)}));
          else records=hourRounds;
        }
        for (const {data} of records) {
          out.append((first ? '\n' : ',\n')+data);
          first = false;
          csv.append(csvRow(kind.slice(0,-1),data,row.revision));
        }
        out.append(']');
        this.#guard();
      }
      out.append('}\n');
      out.sync(); csv.sync();
      out.publish(); csv.publish();
      this.#q('UPDATE hours SET exported=? WHERE hour=? AND revision=?').run(row.revision,hour,row.revision);
      return hour;
    } finally { out.close(); csv.close(); }
  }
  close() {
    if (!this.#closed) {
      this.#db.close();
      this.#closed = true;
    }
  }
}

class StagedFile {
  #fd;
  #buffer = '';
  constructor(path) { this.path = path; this.tmp = path+'.partial'; }
  append(text) {
    this.#buffer += text;
    if (this.#buffer.length >= 65536) this.#write();
  }
  #write() {
    this.#fd ??= openSync(this.tmp,'w',0o600);
    const bytes = Buffer.from(this.#buffer);
    for (let pos=0; pos<bytes.length;) {
      const written = writeSync(this.#fd,bytes,pos,bytes.length-pos);
      if (!written) throw new Error('Unable to write complete archive');
      pos += written;
    }
    this.#buffer = '';
  }
  sync() { this.#write(); fsyncSync(this.#fd); this.close(); }
  close() { if (this.#fd !== undefined) { closeSync(this.#fd); this.#fd = undefined; } }
  publish() { renameSync(this.tmp,this.path); }
}
const fields = ['kind','revision','source','account','at','localDate','localAt','zone','roundId','value','proof','backfill',
  'startFrom','startTo','startProvenance','endFrom','endTo','endProvenance','cardTime','cardTimeMeaning',
  'gapStart','gapEnd','missed','reason','resolution','type','message','recordJson'];
function cell(value) {
  const text = String(value ?? '');
  return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text.replaceAll('"','""') + '"';
}
function csvRow(kind, data, revision) {
  const r = JSON.parse(data);
  return [kind,revision,r.source,r.account,r.at,r.localDate,r.localAt,r.zone,kind==='gap'?null:r.id,r.value,r.proof,r.backfill,
    r.start?.from,r.start?.to,r.start?.provenance,r.end?.from,r.end?.to,r.end?.provenance,r.cardTime,r.cardTimeMeaning,
    kind==='gap'?r.start:null,kind==='gap'?r.end:null,r.missed,r.reason,r.resolution,r.type,r.message,data].map(cell).join(',')+'\r\n';
}
