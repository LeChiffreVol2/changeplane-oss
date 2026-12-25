import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn,spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { collectEvidence, displayEvidence, parseData } from './evidence.js';
import { boundedFile, importSources, publishSnapshot,readSource } from './evidence-cli.js';
import { sourceExample } from './evidence-samples.js';
import { exportFixture } from '../examples/factory-retry/evidence-run.mjs';
import { inspectOutcome } from './outcome.js';

const key=Buffer.alloc(32,41);
const collect=x=>collectEvidence(x,key);
const clean='NO_SIGNAL_OBSERVED',gap='INCOMPLETE',flag='INVESTIGATE';
const scratch=t=>{
  const dir=mkdtempSync(join(tmpdir(),'cp-raw-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
};
test('EC01 EC02 EC11 independent destination outcomes and four retries across all raw input families',async()=>{
  for(const type of 'APCDT') for(const [variant,expected] of [['fixed',clean],['duplicate',flag],['missing',gap],['stale',null]]) {
    const x=await sourceExample(type,variant);
    if(!expected) {await assert.rejects(collect(x)); continue;}
    const out=await collect(x);
    assert.equal(out.report.decision,expected);
    assert.deepEqual(out.report,inspectOutcome(...out.values));
    assert.equal(out.report.authority.acceptanceAuthorized,false);
  }
  for(const [variant,code] of [['zero','EXPECTED_RESULT_ABSENT'],['duplicate','RESULT_LIMIT_EXCEEDED'],['fixed',null],['ack',null]]) {
    const result=displayEvidence(await collect(await sourceExample('P',variant)));
    const c=result.checks[0];
    assert.equal(c.attempts,c.intents+3);
    assert.equal(c.acknowledged,c.intents);
    assert.deepEqual(c.signals,code?[code]:[]);
    assert.equal(result.decision,code?flag:variant==='fixed'?clean:gap);
  }
});
test('EC03 EC04 mapped aliases, stable scopes, different IDs and no expressions',async()=>{
  const input=await sourceExample('D','fixed');
  const a=await collect(input);
  const rows=a.values[3].windows[0].streams[0].intents.rows;
  assert.equal(rows.length,new Set(rows.map(r=>r.id)).size);
  assert.equal(new Set(rows.map(r=>r.scope)).size,2);
  assert.equal(a.report.decision,clean);
  for(const modify of [
    c=>{c.unit='s';},c=>{c.version=2;},c=>{c.mapping.intents.id='eval()';},
    c=>{c.mapping.intents.seq=c.mapping.intents.id;},c=>{c.lanes.east=c.lanes.west;},
  ]) {
    const x=structuredClone(input);modify(x.contract);await assert.rejects(collect(x));
  }
  assert.throws(()=>parseData('{"version":1,"version":2}'));
  const bad=await sourceExample('P','schema');
  await assert.rejects(collect(bad),e=>e.field==='columns' && e.row===1 && e.code==='SOURCE_MAPPING');
  const s=input.pages[2].streams[0];
  s.attempts=s.attempts.replace('"received":false','"received":"false"');
  await assert.rejects(collect(input),{code:'SOURCE_MAPPING'});
});
test('EC05 EC06 full page or both feeds lost, sequence gaps, overlap, open interval, partial traffic and delayed closure',async()=>{
  const x=await sourceExample('P','fixed');
  const digest=(await collect(x)).evidenceDigest;
  for(const edit of [v=>v.pages.pop(),v=>{v.ledger=null;},v=>{v.pages[2].streams=[];},
    v=>{v.pages[3].closed=false;},v=>{v.pages[2].traffic=15;},v=>{v.pages[2].dropped=1;},
    v=>{v.pages[2].streams[0].observations.splice(3,1);},v=>{v.pages[3].streams[0].observations.pop();}]) {
    const input=structuredClone(x);edit(input);
    const missing=await collect(input);
    assert.equal(missing.report.decision,gap);
    assert.notEqual(missing.evidenceDigest,digest);
  }
  const duplicate=await sourceExample('P','duplicate');duplicate.ledger=null;
  assert.equal((await collect(duplicate)).report.decision,flag);
  assert.equal((await collect(x)).evidenceDigest,digest);
  x.pages[3].startMs--;
  await assert.rejects(collect(x));
});
test('EC07 repeats, reorder and duplicate sequence with conflicting data',async()=>{
  const x=await sourceExample('P','fixed');
  const stable=(await collect(x)).evidenceDigest;
  for(const page of x.pages) {
    const s=page.streams[0];
    s.observations.reverse();
    s.attempts=s.attempts.split('\n').reverse().join('\n');
    if(s.observations[0]) s.observations.push({...s.observations[0]});
  }
  x.pages.reverse(); x.ledger.reverse();
  assert.equal((await collect(x)).evidenceDigest,stable);
  const list=x.pages[0].streams[0].observations;
  list.at(-1).foreignKey='different';
  await assert.rejects(collect(x),{code:'SOURCE_CONFLICT'});
});
test('EC08 EC09 exact pinned issue, artifact, target, generation and trust',async()=>{
  for(const change of [x=>{x.pages[3].artifact='a'.repeat(64);},x=>{x.pages[3].generation++;},
    x=>{x.pages[3].build='build7';},x=>{x.contract.delivery.tasks[0].mergeCommitSha='a'.repeat(40);},
    x=>{x.contract.delivery.planDigest='a'.repeat(64);},x=>{x.contract.delivery.policySha='b'.repeat(40);},
    x=>{x.contract.targetId='different';},x=>{x.contract.trust='signed';},x=>{x.contract.checks[0].limit=5;},
    x=>{x.contract.delivery.issue++;},x=>{x.contract.delivery.tasks[0].acceptanceCriteria[0]='Another criterion';}]) {
    const x=await sourceExample('P','fixed');change(x);
    await assert.rejects(collect(x));
  }
});
test('EC07 atomic publication after actual interrupted write and concurrent writers, original immutable',async t=>{
  const root=scratch(t),src=join(root,'source');
  exportFixture(src,await sourceExample('P','fixed'));
  const original=readFileSync(join(src,'contract.json'));
  const uri=new URL('./evidence-cli.js',import.meta.url).href;
  const out=await collect(readSource(src));
  const code='import {publishSnapshot} from '+JSON.stringify(uri)+';import {readFileSync} from "node:fs";'+
    'const [dir,id,mode]=process.argv.slice(1);publishSnapshot(dir,[JSON.parse(readFileSync(0))],id,()=>{if(mode==="cut")process.kill(process.pid,"SIGKILL")});';
  const opts={env:{},timeout:8000};
  const data=JSON.stringify(out.values);
  const argv=['--input-type=module','-e',code,root,out.evidenceDigest];
  const partial=spawnSync(process.execPath,[...argv,'cut'],{...opts,input:data});
  assert.equal(partial.signal,'SIGKILL');
  assert.ok(!readdirSync(root).includes(out.evidenceDigest));
  const writers=Array.from({length:2},async()=>{
    const child=spawn(process.execPath,[...argv,'run'],opts);
    child.stdin.end(data);
    assert.deepEqual(await once(child,'exit'),[0,null]);
  });
  await Promise.all(writers);
  const results=await Promise.all([importSources([src],key,root),importSources([src],key,root)]);
  assert.deepEqual(results[0],results[1]);
  assert.deepEqual(readFileSync(join(src,'contract.json')),original);
  const dest=join(root,out.evidenceDigest);
  assert.equal(readdirSync(dest).length,5);
  writeFileSync(join(dest,'before.json'),'{}');
  assert.throws(()=>publishSnapshot(root,[out.values],out.evidenceDigest),{code:'EVIDENCE_CHANGED'});
});
test('EC10 limits, symlinks, marker redaction and paths',async t=>{
  const root=scratch(t),file=join(root,'source'),link=join(root,'link');
  writeFileSync(file,Buffer.alloc(4194304));
  assert.equal(boundedFile(file).length,4194304);
  writeFileSync(file,Buffer.alloc(4194305));
  assert.throws(()=>boundedFile(file),{code:'COLLECTION_LIMIT'});
  symlinkSync(file,link);
  assert.throws(()=>boundedFile(link));
  const x=await sourceExample('P','fixed');
  const row=x.pages[3].streams[0].observations[0];
  row.id='private-marker';
  await assert.rejects(collect(x),{code:'SOURCE_MAPPING'});
  delete row.id; row.eventKey='private-marker';
  const packet=await collect(x);
  assert.ok(!JSON.stringify(packet).includes('private-marker'));
  const src=join(root,'snapshot');
  exportFixture(src,x);
  const y=readSource(src);
  y.pages[0].streams[0].intents='../../private';
  await assert.rejects(collect(y));
  const bytes=JSON.stringify(x);
  assert.ok(parseData(bytes.padEnd(4194304)));
  assert.throws(()=>parseData(bytes.padEnd(4194305)));
  const total=x.pages.flatMap(p=>p.streams).reduce((n,s)=>n+s.intents.split('\n').filter(Boolean).length+
    s.attempts.split('\n').filter(Boolean).length+s.observations.length,0);
  const list=x.pages[3].streams[0].observations;
  for(let i=total;i<10000;i++) list.push(row);
  assert.equal((await collect(x)).report.decision,clean);
  list.push(row);
  await assert.rejects(collect(x),{code:'COLLECTION_LIMIT'});
});
test('EC12 ON05 a visible fault outranks three uncovered criteria',async()=>{
  for(const [v,c,d] of [['partial',1,gap],['partialBad',1,flag],['fixed',4,clean]]) {
    const result=displayEvidence(await collect(await sourceExample('C',v)));
    assert.equal(result.coverage.covered,c);
    assert.equal(result.decision,d);
    assert.deepEqual(result.checks.map(x=>x.pr),[31,31,32,32]);
    assert.equal(result.checks.filter(x=>x.gaps.length).length,4-c);
  }
});

test('EC10 normalized artifacts omit provider receipts and reject unreviewed metadata',async t=>{
  const root=scratch(t),src=join(root,'source');
  const input=await sourceExample('P','fixed');
  input.contract.delivery.receipt={account:'private-marker'};
  const {fingerprint}=await import('./evidence.js');
  const pin=await fingerprint(input.contract);
  for(const page of [...input.pages,...input.ledger]) page.contractHash=pin;
  exportFixture(src,input);
  const result=await importSources([src],key,root);
  const snapshot=join(root,result.snapshot.identity);
  for(const file of readdirSync(snapshot))
    assert.ok(!readFileSync(join(snapshot,file),'utf8').includes('private-marker'));
  for(const edit of [d=>d.extra=true,d=>d.tasks[0].extra=true,d=>d.tasks[0].owner='private-marker']){
    const x=structuredClone(input);
    edit(x.contract.delivery);
    await assert.rejects(collect(x),{code:'SOURCE_SCHEMA'});
  }
});

import { suggestMapping, reviewEvidence, reviewLines, fingerprint } from './evidence.js';
import { collectLocal, localSession } from './effects.js';

test('mapping uses every row without reading the answer from the contract or returning private labels',async()=>{
  const raw=await sourceExample('P','fixed');
  const draft=suggestMapping({pages:raw.pages});
  assert.deepEqual(draft.mapping,raw.contract.mapping);
  assert.equal(draft.suggested,18);
  assert.equal(draft.total,18);
  assert.equal(draft.status,'REVIEW_REQUIRED');
  assert.equal(draft.decision,undefined);
  const last=raw.pages.at(-1).streams[0].observations.at(-1);
  last['private-marker']='secret-value';
  const bad=suggestMapping(raw);
  assert.equal(bad.suggested,11);
  assert.ok(bad.gaps.every(g=>g.reason==='INCONSISTENT'));
  assert.doesNotMatch(JSON.stringify(bad),/private-marker|secret-value/);
  assert.throws(()=>suggestMapping({pages:Array(49).fill(raw.pages[0])}),{code:'COLLECTION_LIMIT'});
});
test('empty, unknown, extra and ambiguous columns require intervention',async()=>{
  const raw=await sourceExample('P','fixed');
  for(const page of raw.pages) {
    const stream=page.streams[0];
    stream.intents=null;
    stream.attempts=stream.attempts.replaceAll('traceRef','privateField');
    for(const row of stream.observations) row.id='hidden';
  }
  const d=suggestMapping(raw);
  assert.deepEqual(new Set(d.gaps.map(g=>g.reason)),new Set(['AMBIGUOUS','EMPTY','UNKNOWN','EXTRA']));
  assert.equal(d.mapping.observations.id,undefined);
  assert.doesNotMatch(JSON.stringify(d),/hidden|privateField/);
});
test('Node and WebCrypto packets, counters, pseudonyms and digests agree for every source family',async()=>{
  for(const family of 'APCDT') {
    const raw=await sourceExample(family,'duplicate',3);
    const packet=await collectLocal(raw,key);
    assert.deepEqual(packet,await collect(raw));
    assert.notEqual(packet.evidenceDigest,(await collectLocal(raw,Buffer.alloc(32,2))).evidenceDigest);
  }
});
test('session recomputes changed pages and periods, never shares mutable caller data or previous decisions',async()=>{
  const x=await sourceExample('P','fixed'),pin=await fingerprint(x.contract);
  const session=localSession(key);
  async function check(input,expected,counts) {
    const {work,...packet}=await session.read(input,pin);
    assert.deepEqual(packet,await collect(input));
    assert.equal(packet.report.decision,expected);
    assert.deepEqual([work.reusedPages,work.normalizedPages,work.reusedPeriods],counts);
    return packet;
  }
  const first=await check(x,clean,[0,4,0]);
  assert.throws(()=>{first.values[2].windows[0].streams[0].intents.rows[0].id='changed';},TypeError);
  first.values[2].windows.length=0;
  first.report.checks[0].candidate.signals.push('INJECTED');
  x.pages.reverse(); x.ledger.reverse();
  await check(x,clean,[4,0,2]);
  x.pages.push(structuredClone(x.pages[0]));
  await check(x,clean,[4,0,2]);
  x.pages.pop();
  x.ledger[0].counts.operation0.observations++;
  await check(x,gap,[3,1,1]);
  x.ledger[0].counts.operation0.observations--;
  await check(x,clean,[3,1,1]);
  const removed=x.pages.shift();
  await check(x,gap,[3,0,1]);
  x.pages.unshift(removed);
  await check(x,clean,[3,1,1]);
  await check(await sourceExample('P','duplicate'),flag,[3,1,1]);
  session.close();
  await assert.rejects(session.read(x,pin),{code:'SESSION_UNAVAILABLE'});
});
test('mixed hits and changed pages preserve cross-page ID uniqueness in either order',async()=>{
  for(const reverse of [true,false]) {
    const x=await sourceExample('P','fixed'),pin=await fingerprint(x.contract);
    const session=localSession(key);
    await session.read(x,pin);
    const a=x.pages[2].streams[0].observations[0],b=x.pages[3].streams[0].observations[0];
    b.partition=a.partition;b.eventKey=a.eventKey;
    if(reverse) x.pages.reverse();
    await assert.rejects(session.read(x,pin),{code:'SOURCE_CONFLICT'});
    await assert.rejects(session.read(x,pin),{code:'SESSION_UNAVAILABLE'});
  }
});
test('changed contract, policy, target, scope, revision, source or count cannot inherit a clean result',async()=>{
  const x=await sourceExample('P','fixed'),pin=await fingerprint(x.contract);
  for(const edit of [
    y=>y.contract.delivery.tasks[0].headSha='d'.repeat(40),y=>y.contract.checks[0].limit=3,
    y=>y.contract.environment='other',y=>y.contract.targetId='other',y=>y.contract.lanes.east[0]='elsewhere',
    y=>y.pages[1].generation++,y=>y.ledger[1].artifact='c'.repeat(64),y=>y.ledger[2].counts.operation0.intents--,
    y=>y.pages[0].streams[0].intents+='\n{}',y=>y.contract.trust='signed',
  ]) {
    const session=localSession(key);
    const y=structuredClone(x);edit(y);
    await session.read(x,pin);
    await assert.rejects(session.read(y,pin));
  }
  const session=localSession(key);
  const active=session.read(x,pin);
  await assert.rejects(session.read(x,pin),{code:'SESSION_UNAVAILABLE'});
  const newer=await sourceExample('P','fixed',2);
  await active;
  await assert.rejects(session.read(newer,await fingerprint(newer.contract)),{code:'EVIDENCE_CHANGED'});
});
test('review preserves gaps alongside signals, exact heads, merge commits, owners and changed counts',async()=>{
  const before=displayEvidence(await collect(await sourceExample('C','fixed')));
  const after=displayEvidence(await collect(await sourceExample('C','partialBad')));
  const review=reviewEvidence(after,before);
  assert.deepEqual([review.signalCount,review.gapCount,review.changed],[1,3,4]);
  assert.deepEqual(review.items.map(i=>i.priority),['INVESTIGATE','INCOMPLETE','INCOMPLETE','INCOMPLETE']);
  for(const i of review.items) for(const k of ['head','merge','owner','criterion','pr','signals','gaps'])
    assert.deepEqual(i[k],after.checks[i.index][k]);
  const mixed=await sourceExample('P','duplicate');mixed.ledger=null;
  assert.equal(reviewEvidence(displayEvidence(await collect(mixed))).items[0].actions.length,2);
  assert.throws(()=>reviewEvidence(after,{...before,revision:'b'.repeat(40)}),{code:'EVIDENCE_CHANGED'});
});
test('CLI emits bounded proposal without a contract, requires a pin for refresh and refuses incompatible options',async t=>{
  const root=scratch(t),a=join(root,'start'),b=join(root,'end');
  const x=await sourceExample('P','fixed'),y=await sourceExample('P','duplicate');
  exportFixture(a,x);exportFixture(b,y);
  const pin=await fingerprint(x.contract);
  const cli=(code,...args)=>{
    const p=spawnSync(process.execPath,['bin/changeplane.js','import-evidence',a,...args],{encoding:'utf8',env:{PATH:process.env.PATH}});
    assert.equal(p.status,code,p.stderr);
    assert.doesNotMatch(p.stdout+p.stderr,/job0|team1|example\/local/);
    return p.stdout||p.stderr;
  };
  const r=JSON.parse(cli(1,'--refresh',b,'--pin',pin));
  assert.equal(r.previous.decision,clean);
  assert.equal(r.decision,flag);
  assert.equal(r.review.changed,1);
  assert.equal(r.work.reusedPages,3);
  assert.equal(r.authority.acceptanceAuthorized,false);
  assert.match(cli(0,'--review','--format','text'),/Head [a-f0-9]{40} · Merge [a-f0-9]{40}/);
  for(const args of [['--refresh',b],['--refresh',b,'--pin','0'.repeat(64)],['--review','--export',root],['--suggest-mapping','--pair',b]])
    assert.equal(JSON.parse(cli(2,...args)).decision,'UNAVAILABLE');
  rmSync(join(a,'contract.json'));
  assert.deepEqual(JSON.parse(cli(1,'--suggest-mapping')).mapping,x.contract.mapping);
  assert.equal(JSON.parse(cli(2,'--review')).decision,'UNAVAILABLE');
});

import { inspectSource } from './effects.js';

async function compareSummary(x) {
  const pin=await fingerprint(x.contract);
  const {kind,evidenceDigest,...expected}=displayEvidence(await collectLocal(x,key));
  const actual=inspectSource(x,pin);
  assert.deepEqual(actual,{...expected,kind:'changeplane.local-observation'});
  assert.doesNotMatch(JSON.stringify(actual),/job0|example\/local|team1|worker1|evidenceDigest|snapshot/);
  return actual;
}

test('stateless reduction preserves every public detail across families and mixed gaps',async()=>{
  for(const type of 'APCDT') for(const variant of ['fixed','duplicate','missing','ack','late','partialBad','zero']) {
    const x=await sourceExample(type,variant,4);
    const before=JSON.stringify(x);
    const report=await compareSummary(x);
    assert.equal(before,JSON.stringify(x));
    assert.equal(report.authority.acceptanceAuthorized,false);
    report.checks[0].signals.push('injected');
    assert.ok(!inspectSource(x,report.contractHash).checks[0].signals.includes('injected'));
  }
});
test('scoped links, lost controls, reordered retries and independent counts survive reduction',async()=>{
  const x=await sourceExample('D','fixed');
  x.pages.reverse();
  x.ledger.reverse();
  for(const p of x.pages) {
    const stream=p.streams[0];
    if(stream.attempts) stream.attempts=stream.attempts.split('\n').reverse().join('\r\n')+'\r\n';
    stream.observations.reverse();
    if(stream.observations.length) stream.observations.push({...stream.observations[0]});
  }
  x.pages.push(structuredClone(x.pages[0]));
  assert.equal((await compareSummary(x)).decision,clean);
  x.ledger[0].counts.operation0.intents++;
  assert.equal((await compareSummary(x)).decision,gap);
  x.pages.pop();
  x.pages[0].dropped=1;
  x.pages[2].traffic=90;
  x.ledger=null;
  assert.equal((await compareSummary(x)).decision,gap);
});
test('both import paths reject hidden columns, duplicate JSON keys, wrong sources and cross-page identity conflicts',async()=>{
  const input=await sourceExample('P','fixed');
  const pin=await fingerprint(input.contract);
  for(const edit of [
    s=>{s.intents=s.intents.replace('"position":1','"position":0,"position":1');},
    s=>{s.intents=s.intents.replace('"position":1','"posit\\u0069on":0,"position":1');},
    s=>{s.attempts=s.attempts.replace('"received":false','"received":{},"received":false');},
    s=>{s.intents+='\n{}';},
    s=>{s.attempts=s.attempts.replace('"received":false','"received":null');},
    s=>{s.observations.at(-1).secret='hidden';},
    s=>{s.observations.at(-1).recordType='receipt';},
    s=>{s.observations.at(-1).eventKey='x/y';},
    s=>{s.observations.at(-1).partition='unmapped';},
    s=>{s.observations.at(-1).ordinal=10000;},
    s=>{s.observations.push({...s.observations[0],eventKey:'other'});},
    (s,x)=>{x.pages.push({...x.pages[2],traffic:1});},
    (s,x)=>{x.pages[3].streams[0].observations[0].eventKey=s.observations[0].eventKey;
      x.pages[3].streams[0].observations[0].partition=s.observations[0].partition;},
    (s,x)=>{x.ledger[2].generation++;},
    (s,x)=>{x.ledger.push(x.ledger[0]);},
    (s,x)=>{x.pages[2].revision=x.pages[0].revision;},
  ]) {
    const x=structuredClone(input);
    edit(x.pages[2].streams[0],x);
    assert.throws(()=>inspectSource(x,pin),error=>typeof error.code==='string',String(edit));
    await assert.rejects(collectLocal(x,key),String(edit));
  }
});
test('summary is pin-bound, local-only, and bounded even for replayed source data',async()=>{
  const input=await sourceExample('A','fixed'),pin=await fingerprint(input.contract);
  assert.throws(()=>inspectSource(input),{code:'EVIDENCE_CHANGED'});
  for(const edit of [c=>{c.delivery.tasks[0].headSha='1'.repeat(40);},c=>{c.trust='signed';},
    c=>{c.lanes.west=c.lanes.east;},c=>{c.checks[0].limit=10001;},c=>{c.periods[0].endMs=c.periods[1].endMs;}]) {
    const x=structuredClone(input);
    edit(x.contract);
    assert.throws(()=>inspectSource(x,pin),{code:'EVIDENCE_CHANGED'});
    const updated=await fingerprint(x.contract);
    for(const p of [...x.pages,...x.ledger]) p.contractHash=updated;
    assert.throws(()=>inspectSource(x,updated));
  }
  const s=input.pages[0].streams[0];
  s.attempts=Array(10001).fill(s.attempts.split('\n')[0]).join('\n');
  assert.throws(()=>inspectSource(input,pin),{code:'COLLECTION_LIMIT'});
  s.attempts='ก'.repeat(1400000);
  assert.throws(()=>inspectSource(input,pin),{code:'COLLECTION_LIMIT'});
});
test('summary CLI rereads local evidence and refuses signed trust, wrong pin, snapshots and ambiguous options',async t=>{
  const root=join(scratch(t),'input');
  const x=await sourceExample('C','duplicate');
  exportFixture(root,x);
  const pin=await fingerprint(x.contract);
  const run=(env,...args)=>spawnSync(process.execPath,['bin/changeplane.js','import-evidence',root,'--summary',...args],
    {encoding:'utf8',env:{PATH:process.env.PATH,...env}});
  const args=['--pin',pin];
  const initial=run({},...args);
  assert.equal(initial.status,1,initial.stderr);
  assert.deepEqual(JSON.parse(initial.stdout),inspectSource(x,pin));
  for(const proc of [run({}),run({},'--pin','0'.repeat(64)),run({},...args,'--export',root),
    run({CHANGEPLANE_RUNTIME_TRUST_FILE:'denied'},...args)]) {
    assert.equal(proc.status,2);
    assert.equal(proc.stdout,'');
    assert.equal(JSON.parse(proc.stderr).decision,'UNAVAILABLE');
  }
});
import { chmodSync, linkSync, renameSync, unlinkSync } from 'node:fs';
import { hash } from 'node:crypto';
import { deliveryHash, parseSourceData } from './evidence.js';
import { captureSource, verifyContext } from './evidence-cli.js';

test('source reread binds exact bytes, optional absence and directory identity',async t=>{
  const x=await sourceExample('P','fixed');
  const path=join(scratch(t),'input');
  exportFixture(path,x);
  const ledger=join(path,'ledger.json');
  const original=readFileSync(ledger);
  const snapshot=captureSource(path);
  snapshot.verify();
  const changed={code:'EVIDENCE_CHANGED'};
  const spaced=Buffer.concat([Buffer.from(' '),original]);
  writeFileSync(ledger,spaced);
  assert.throws(snapshot.verify,changed);
  const second=captureSource(path);
  writeFileSync(ledger,Buffer.concat([original,Buffer.from(' ')]));
  assert.deepEqual(readSource(path),second.input);
  assert.throws(second.verify,changed);
  unlinkSync(ledger);
  assert.throws(second.verify,changed);
  const missing=captureSource(path);
  missing.verify();
  writeFileSync(ledger,original);
  assert.throws(missing.verify,changed);
  const current=captureSource(path);
  renameSync(path,path+'-old');
  exportFixture(path,x);
  assert.throws(current.verify,changed);
  const leaf=captureSource(path);
  unlinkSync(ledger);
  symlinkSync(join(path+'-old','ledger.json'),ledger);
  assert.throws(leaf.verify,changed);
});

test('dense and sparse sequence numbers keep exact repeats and reject conflicting rows',async()=>{
  const x=await sourceExample('P','fixed');
  const rows=x.pages[2].streams[0].observations;
  const pin=await fingerprint(x.contract);
  const first=rows[0];
  rows.push({...first});
  rows.reverse();
  assert.equal((await compareSummary(x)).decision,clean);
  x.ledger[2].counts.operation0.observations=9999;
  rows[0].ordinal=first.ordinal=9999;
  const report=await compareSummary(x);
  assert.equal(report.decision,gap);
  assert.equal(report.counters[1].duplicates,1);
  rows[0].eventKey='conflict';
  assert.throws(()=>inspectSource(x,pin),{code:'SOURCE_CONFLICT'});
  await assert.rejects(collectLocal(x,key),{code:'SOURCE_CONFLICT'});
});

test('distinct results promote once and keep ownership of first, second and repeated objects',async()=>{
  const x=await sourceExample('P','fixed');
  const s=x.pages[2].streams[0], rows=s.observations;
  const [a,b,c]=rows.filter(r=>r.partition==='east' && r.recordType==='result');
  const counts=x.ledger[2].counts.operation0;
  x.contract.checks[0].constraints={uniqueResult:true};
  for(const other of [b,c,a,c]) {
    const ordinal=++counts.observations;
    rows.push({...a,ordinal,eventKey:'also'+ordinal,objectRef:other.objectRef});
  }
  await repin(x);
  const r=await compareSummary(x);
  assert.deepEqual(r.checks[0].signals,['RESULT_LIMIT_EXCEEDED','RESULT_SHARED_BY_INTENTS']);
  assert.equal(r.checks[0].violations,3);
  assert.equal(r.checks[0].results,r.checks[0].intents+2);
});

test('stream number screening still rejects lossy forms after unrelated ordinary records',async()=>{
  const x=await sourceExample('P','fixed');
  const s=x.pages[2].streams[0], original=s.intents;
  const pin=await fingerprint(x.contract);
  for(const v of ['2e0','2E+0','2.00000000000000001','-0','-0e0','2e-500']) {
    s.intents=original.replace('"position":2,','"position": \t'+v+',');
    assert.notEqual(original,s.intents);
    assert.throws(()=>inspectSource(x,pin),{code:'SOURCE_MAPPING',row:2});
    await assert.rejects(collectLocal(x,key),{code:'SOURCE_MAPPING',row:2});
  }
});

async function repin(input) {
  const pin=await fingerprint(input.contract);
  for(const p of [...input.pages,...input.ledger]) p.contractHash=pin;
  return pin;
}

test('strict source parsing rejects rounded IDs and counts before JSON decoding hides them',async t=>{
  for(const value of ['1.00000000000000001','-0','1e0','0.1','99999999999999999']) {
    assert.throws(()=>parseSourceData('{"line":'+value+'}'),{code:'SOURCE_SCHEMA'});
  }
  assert.equal(parseSourceData('{"field":"1.001e2"}').field,'1.001e2');
  const data=await sourceExample('P','fixed');
  const dir=join(scratch(t),'source');
  exportFixture(dir,data);
  const file=join(dir,'ledger.json');
  writeFileSync(file,JSON.stringify(data.ledger).replace('"generation":1','"generation":1.00000000000000001'));
  assert.throws(()=>readSource(dir),{code:'SOURCE_SCHEMA'});
  const s=data.pages[2].streams[0];
  s.intents=s.intents.replace('"position":2,','"position":2.00000000000000001,');
  const pin=await fingerprint(data.contract);
  assert.throws(()=>inspectSource(data,pin),{code:'SOURCE_MAPPING'});
  await assert.rejects(collect(data),{code:'SOURCE_MAPPING'});
});

test('one delivery has a single head and merge per PR even for unmapped criteria',async()=>{
  for(const field of ['headSha','mergeCommitSha']) {
    const x=await sourceExample('C','fixed');
    const d=x.contract.delivery;
    d.tasks.push({...d.tasks[0],task:'other',[field]:'d'.repeat(40)});
    d.digest=await deliveryHash(d);
    const pin=await repin(x);
    assert.throws(()=>inspectSource(x,pin),{code:'OUTCOME_DELIVERY_INVALID'});
    await assert.rejects(collect(x),{code:'OUTCOME_DELIVERY_INVALID'});
  }
});

test('async imports own their original task fields and rows across the first yield',async()=>{
  const x=await sourceExample('C','fixed');
  const expected=await collect(x);
  const run=collect(x);
  x.contract.delivery.tasks[0].headSha='d'.repeat(40);
  x.pages.pop();
  assert.deepEqual(await run,expected);
});

test('replays require the exact private snapshot inventory and exclusive file ownership',async t=>{
  const p=await collect(await sourceExample('P','fixed'));
  for(const pair of [false,true]) for(const edit of ['mode','link','extra']) {
    const dir=scratch(t);
    const save=()=>publishSnapshot(dir,pair?[p.values,p.values]:[p.values],p.evidenceDigest);
    assert.deepEqual(save(),save());
    const path=join(dir,p.evidenceDigest,pair?'1':'','checks.json');
    if(edit==='mode') chmodSync(path,0o644);
    if(edit==='link') linkSync(path,join(dir,'other'));
    if(edit==='extra') writeFileSync(path+'.tmp','synthetic');
    assert.throws(save,{code:edit==='extra'?'EVIDENCE_CHANGED':'SESSION_UNAVAILABLE'});
  }
});

test('strict cardinality separates a shared object from a reread and a distinct tenant',async()=>{
  const x=await sourceExample('P','fixed',3);
  const c=x.contract.checks[0];
  c.constraints={uniqueResult:true,minPerScope:10,requireAttempt:true};
  await repin(x);
  const all=x.pages.slice(2).flatMap(p=>p.streams[0].observations).filter(r=>r.recordType==='result');
  const [a,b]=all.filter(r=>r.partition==='east');
  assert.ok(all.some(r=>r.partition==='west' && r.objectRef===a.objectRef));
  assert.equal((await compareSummary(x)).decision,clean);
  a.objectRef=b.objectRef;
  const result=await compareSummary(x);
  assert.deepEqual(result.checks[0].signals,['RESULT_SHARED_BY_INTENTS']);
  assert.equal(result.checks[0].violations,2);
  const packet=await collect(x);
  assert.deepEqual(inspectOutcome(...packet.values),packet.report);
  delete c.constraints.uniqueResult;
  await repin(x);
  assert.equal((await compareSummary(x)).decision,clean);
  c.constraints.minPerScope=11;
  await repin(x);
  const report=await compareSummary(x);
  assert.equal(report.decision,gap);
  assert.ok(report.checks[0].gaps.includes('CANDIDATE_SCOPE_SAMPLES_MISSING'));
});

test('attempt and sample constraints are independent per criterion, enforced on refresh',async()=>{
  const x=await sourceExample('A','fixed');
  x.contract.checks[1].constraints={requireAttempt:true};
  const pin=await repin(x);
  const session=localSession(key);
  await session.read(x,pin);
  x.pages[2].streams[0].attempts='';
  x.ledger[2].counts.operation0.attempts=0;
  const r=await compareSummary(x);
  assert.deepEqual(r.coverage,{covered:1,total:2});
  assert.deepEqual(r.checks[1].gaps,['CANDIDATE_ATTEMPTS_MISSING_FOR_INTENT']);
  assert.equal((await session.read(x,pin)).report.decision,gap);
  session.close();
  for(const option of [{},{unknown:true},{requireAttempt:false},{minPerScope:0},{minPerScope:1.5},
    {minPerScope:10001},{uniqueResult:true},null]) {
    x.contract.checks[1].constraints=option;
    const changed=await repin(x);
    assert.throws(()=>inspectSource(x,changed),{code:'OUTCOME_RULE_INVALID'});
    await assert.rejects(collect(x),{code:'OUTCOME_RULE_INVALID'});
  }
});

async function contextFixture(round=0) {
  const input=await sourceExample('C','fixed',1,'primary',round);
  const d=input.contract.delivery;
  const pin=await fingerprint(input.contract);
  const policy=JSON.parse(readFileSync('examples/community/policy.json','utf8'));
  const pulls=d.tasks.map(t=>({
    number:t.pullRequest,mergeCommitSha:t.mergeCommitSha,ancestorOf:d.baseSha,
    snapshot:{schemaVersion:1,baseSha:input.contract.periods[0].revision,headSha:t.headSha,currentHeadSha:t.headSha,
      plannedPaths:['src/order.js'],files:[{path:'src/order.js'}],
      checks:[{name:'Behavior',source:'github-actions',status:'completed',conclusion:'success',
        headSha:t.headSha,workflowPath:'.github/workflows/ci.yml'}]},
  }));
  return {input,pin,context:{version:1,observedMs:Date.now(),contractHash:pin,repositoryId:d.repositoryId,
    baseSha:d.baseSha,policySha:d.policySha,policy,pulls}};
}
test('context requires all PRs, policy, ancestry, scope, freshness and unambiguous current CI',async()=>{
  const {input,pin,context}=await contextFixture();
  const now=context.observedMs;
  assert.equal(verifyContext(input,pin,context,now+300000).pullRequests,2);
  for(const change of [
    c=>c.observedMs++,c=>c.observedMs-=300001,c=>c.repositoryId++,c=>c.policySha='a'.repeat(40),
    c=>c.baseSha='a'.repeat(40),c=>c.contractHash='d'.repeat(64),c=>c.pulls.pop(),
    c=>c.pulls[0]=c.pulls[1],c=>c.pulls[1].ancestorOf=null,c=>c.pulls[1].mergeCommitSha='b'.repeat(40),
    c=>c.policy.evidence.requiredChecks=[],(_,s)=>s.files[0].path='other.js',(_,s)=>s.plannedPaths=null,
    (_,s)=>s.checks=[],(_,s)=>s.checks.push(s.checks[0]),(_,s)=>s.currentHeadSha='a'.repeat(40),
    (_,s)=>s.checks[0].headSha='a'.repeat(40),(_,s)=>s.checks[0].conclusion='failure',
    (_,s)=>s.checks[0].status='queued',(_,s)=>s.policy={},(_,s)=>s.files[0].path=s.plannedPaths[0]='tests/x.js',
  ]) {
    const candidate=structuredClone(context);
    change(candidate,candidate.pulls[0].snapshot);
    assert.throws(()=>verifyContext(input,pin,candidate,now),{code:'RUNTIME_CI_INVALID'},String(change));
  }
});

test('CLI rejects substituted context, never echoes source fields and offers a zero-setup exercise',async t=>{
  const {input,pin,context}=await contextFixture();
  const dir=scratch(t),src=join(dir,'input'),path=join(dir,'state.json');
  exportFixture(src,input);
  const run=(...args)=>spawnSync(process.execPath,['bin/changeplane.js','import-evidence',...args],
    {env:{},encoding:'utf8',timeout:6000});
  const example=run('--example');
  assert.equal(example.status,0);
  assert.deepEqual(JSON.parse(example.stdout).items.map(r=>r.decision),[flag,clean,gap,flag,flag,flag,flag]);
  const write=()=>{const data=JSON.stringify(context);writeFileSync(path,data);return hash('sha256',data);};
  const args=[src,'--summary','--pin',pin,'--context',path];
  const original=write();
  const result=run(...args,original);
  assert.equal(result.status,0,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.context.live,false);
  assert.equal(report.review.items.length,4);
  assert.equal(report.authority.acceptanceAuthorized,false);
  context.pulls[0].snapshot.checks=[];
  const changed=write();
  for(const p of [run(...args,original),run(...args,changed),run(...args),run('--example','extra')]) {
    assert.equal(p.status,2);
    assert.equal(p.stdout,'');
    assert.doesNotMatch(p.stderr,/order\.js|local\/|example\/|team1/);
  }
});
test('normalized inventory reader rejects ambiguous numbers, duplicate members and invalid UTF-8',async t=>{
  const {readBoundedJson}=await import('./rollout.js');
  const file=join(scratch(t),'sample.json');
  for(const body of [
    '{"binding":{},"windows":[],"dropped":1e-400}',
    '{"binding":{},"windows":[],"\\u0077indows":[]}',
    '{"effectPolicy":{},"limit":1.0000000000000001}',
    Buffer.concat([Buffer.from('{"name":"'),Buffer.from([255]),Buffer.from('"}')]),
  ]) {
    writeFileSync(file,body);
    assert.throws(()=>readBoundedJson(file));
  }
  writeFileSync(file,'{"latency":0.5}');
  assert.equal(readBoundedJson(file).latency,0.5);
});
test('review brief keeps mixed gaps, scopes, exact revisions and outstanding human work',async()=>{
  const before=displayEvidence(await collect(await sourceExample('C','fixed')));
  const after=displayEvidence(await collect(await sourceExample('C','partialBad')));
  const review=reviewEvidence(after,before);
  assert.deepEqual(review.routes.map(r=>r.indexes),[[0,1],[2,3]]);
  assert.equal(review.items.every(i=>i.change==='NEW_FINDING'),true);
  assert.ok(reviewEvidence(before,after).items.every(i=>i.change==='RECHECK'));
  assert.ok(reviewEvidence(after,after).items.every(i=>i.change===null));
  assert.match(review.limitation,/Human acceptance is pending/);
  for(const k of ['head','merge','owner','criterion','type','pr']) {
    const other=structuredClone(before);other.checks[1][k]='foreign';
    assert.throws(()=>reviewEvidence(after,other),{code:'EVIDENCE_CHANGED'});
  }
  const mixed=await sourceExample('P','duplicate'); mixed.ledger=null;
  const report=displayEvidence(await collect(mixed));
  const both=reviewEvidence(report);
  assert.deepEqual(both.routes[0].attention,[0]);
  const lines=reviewLines(both).join('\n');
  for(const text of [...both.items[0].gaps,...both.items[0].signals,...both.items[0].actions])
    assert.ok(lines.includes(text));
  assert.doesNotMatch(lines,/job0|team1|example\/local/);
  for(const [key,value] of [['owner','Repository owner'],['head','c'.repeat(40)],['merge','e'.repeat(40)]]) {
    const next=structuredClone(before);
    next.checks[1][key]=value;
    assert.equal(reviewEvidence(next).routes.length,3);
  }
  before.checks[1].criterion=before.checks[0].criterion;
  const brief=reviewLines(reviewEvidence(before));
  assert.equal(brief.filter(s=>s.startsWith('Head ')).length,2);
  assert.ok(brief.some(s=>s.startsWith('[1] [2] Review')));
  assert.equal(brief.filter(s=>s.includes('Criterion ')).length,4);
});

test('compact byte limit counts multibyte metadata, escapes, repeated pages and optional streams',async()=>{
  for(const mode of ['metadata','lines','repeated','missing']) {
    const x=await sourceExample('P','fixed');
    const stream=x.pages[0].streams[0];
    if(mode==='repeated') x.pages.push(structuredClone(x.pages[0]));
    if(mode==='missing') stream.observations=null;
    if(mode==='metadata') x.contract.delivery.receipt='ก\\\n"'.repeat(1000);
    const pin=await fingerprint(x.contract);
    for(const p of [...x.pages,...x.ledger]) p.contractHash=pin;
    const amount=4194304-Buffer.byteLength(JSON.stringify(x));
    stream.attempts+=' '.repeat(amount);
    if(mode==='repeated') {
      // The padding belongs to a distinct page. Keep both replayed pages identical.
      stream.attempts=stream.attempts.trimEnd();
      x.pages[1].streams[0].attempts+=' '.repeat(4194304-Buffer.byteLength(JSON.stringify(x)));
    }
    assert.equal(Buffer.byteLength(JSON.stringify(x)),4194304);
    assert.equal(inspectSource(x,pin).decision,mode==='missing'?gap:clean);
    x.pages[1].streams[0].attempts+=' ';
    assert.throws(()=>inspectSource(x,pin),{code:'COLLECTION_LIMIT'});
  }
});

test('summary preserves lane isolation and rejects malformed observation payloads before returning a decision',async()=>{
  const raw=await sourceExample('P','fixed');
  const pin=await fingerprint(raw.contract);
  const r=raw.pages[0].streams[0].observations[0];
  const original=r.eventKey;
  r.eventKey='a'.repeat(128);
  assert.equal(inspectSource(raw,pin).decision,clean);
  for(const value of ['a'.repeat(129),'ผิด','x/y','\u0001','"','\\',{}]) {
    r.eventKey=value;
    assert.throws(()=>inspectSource(raw,pin),{code:'SOURCE_MAPPING'});
  }
  r.eventKey=original;
  assert.equal(inspectSource(raw,pin).decision,clean);
});
test('initial focus indexes all gaps and signals, including overlaps and changes on refresh',async()=>{
  const issue=displayEvidence(await collect(await sourceExample('C','partialBad')));
  const fixed=displayEvidence(await collect(await sourceExample('C','fixed')));
  const brief=reviewEvidence(issue);
  assert.deepEqual(brief.focus,{total:4,flagged:[1],missing:[2,3,4],first:{position:1,pr:31,owner:'Service owner'},recheck:[]});
  assert.equal(reviewLines(brief)[0],'Start with PR #31 · Service owner · Flagged [1] · Missing evidence [2] [3] [4]');
  assert.deepEqual(reviewEvidence(fixed,issue).focus.recheck,[1,2,3,4]);
  const clean=reviewEvidence(fixed);
  assert.equal(clean.focus.first,null);
  assert.match(reviewLines(clean)[0],/Flagged none · Missing evidence none/);
  issue.checks[3].signals=['RESULT_LIMIT_EXCEEDED'];
  issue.checks[0].signals=[];
  const focus=reviewEvidence(issue).focus;
  assert.deepEqual(focus.flagged,[4]);
  assert.deepEqual(focus.missing,[2,3,4]);
  assert.equal(focus.first.position,4);
  assert.equal(focus.first.pr,32);
});
import {pinnedReturns,returnReview,returnLines,historyLimit} from './return-review.js';

async function priorRows(input,positions=[[1],[1,3]]) {
  let history=null;
  for(const [i,variant] of ['duplicate','ack'].entries()) {
    const raw=await sourceExample('C',variant,1,'primary',i);
    const result=inspectSource(raw,await fingerprint(raw.contract));
    history=await returnReview(raw.contract,result,history,positions[i],raw.contract.periods[1].endMs+100);
  }
  const pin=await fingerprint(input.contract);
  return {history,current:inspectSource(input,pin),pin};
}

test('two returns show a reappearing flag, unrelated gaps and original positions without changing any decision',async()=>{
  const input=await sourceExample('C','partialBad',1,'primary',2);
  const {history,current}=await priorRows(input);
  const original=structuredClone(current);
  const bytes=Buffer.from(JSON.stringify(history));
  const pinned=await pinnedReturns(bytes,hash('sha256',bytes));
  const out=await returnReview(input.contract,current,pinned);
  assert.deepEqual(current,original);
  assert.equal(out.returns,2);
  assert.deepEqual(out.items.map(i=>i.today),['FLAG_RETURNED','MISSING_EVIDENCE','MISSING_EVIDENCE','MISSING_EVIDENCE']);
  assert.deepEqual(out.outside,[2,4]);
  assert.deepEqual(out.items[0].turns,[1,2]);
  assert.match(returnLines(out).join(' '),/flag → gap → flag/u);
  assert.equal(out.items.length,current.checks.length);
  assert.equal(current.authority.acceptanceAuthorized,false);
  const next=await returnReview(input.contract,current,pinned,[1,2]);
  assert.equal(next.rounds.length,3);
  assert.equal(next.rounds[2].revision,current.revision);
  assert.doesNotMatch(JSON.stringify(next),/authority|acceptanceCriteria|Repository owner|orderId|example\/local/u);
  await assert.rejects(returnReview(input.contract,current,next));
});

test('unchanged scope is required and no attested row can skip a new finding',async()=>{
  const input=await sourceExample('C','duplicate',1,'primary',2);
  const {history,current}=await priorRows(input,[[2],[2]]);
  for(const r of history.rounds) r.rows[0].state=r.rows[3].state='observed';
  const out=await returnReview(input.contract,current,history);
  assert.equal(out.items[0].today,'NEW_FLAG');
  assert.deepEqual(out.outside,[1]);
  assert.equal(out.items.find(x=>x.position===3).today,'RECHECK');
  assert.equal(out.items.find(x=>x.position===4).today,'REVIEW');
  for(const mutate of [
    c=>c.delivery.repositoryId++, c=>c.delivery.issueId++, c=>c.delivery.issueRevision='b'.repeat(64),
    c=>c.delivery.tasks[0].owner='Release owner', c=>c.delivery.tasks[0].acceptanceCriteria[0]='Altered task',
    c=>c.delivery.planDigest='f'.repeat(64), c=>c.checks.reverse(), c=>c.checks[0].limit++,
    c=>c.lanes.east[0]='teamX', c=>c.environment='changed', c=>c.mapping.intents.seq='different',
  ]) {
    const c=structuredClone(input.contract);
    mutate(c);
    await assert.rejects(returnReview(c,{...current,contractHash:await fingerprint(c)},history));
  }
});

test('reject substituted, reordered, replayed, expanded and ambiguous histories',async()=>{
  const input=await sourceExample('C','fixed',1,'primary',2);
  const {history,current}=await priorRows(input);
  for(const mutate of [
    h=>h.scope='a'.repeat(64),h=>h.rounds.reverse(),h=>h.rounds.shift(),h=>h.rounds=[],
    (h,x)=>x.generation=5,(h,x)=>x.returnedAtMs=x.startMs,(h,x)=>x.number=1,
    (h,x)=>x.contractHash=current.contractHash,(h,x)=>x.revision=current.revision,
    (h,x)=>x.rows[0].head=current.checks[0].head,(h,x)=>x.rows.pop(),(h,x)=>x.rows[0].state='approved',
    (h,x)=>x.rows[0].pr+=40, (h,x)=>x.extra='private', (h,x)=>x.positions=[2,2],(h,x)=>x.positions=[],
    (h,x)=>x.positions=[5],(h,x)=>x.positions=[1.5],(h,x)=>x.rows[3].merge='b'.repeat(40),
    (h,x)=>x.startMs=h.rounds[0].returnedAtMs, (h,x)=>x.returnedAtMs=Date.now()+300000,
    h=>h.rounds=Array(21).fill(h.rounds[0]),
  ]) {
    const h=structuredClone(history);
    mutate(h,h.rounds[1]);
    await assert.rejects(returnReview(input.contract,current,h),{code:'EVIDENCE_CHANGED'},String(mutate));
  }
  const text=JSON.stringify(history);
  await assert.rejects(pinnedReturns(Buffer.from(text+' '),hash('sha256',text)));
  for(const body of ['{"version":1,'+text.slice(1),text+' '.repeat(historyLimit),'null']) {
    await assert.rejects(pinnedReturns(Buffer.from(body),hash('sha256',body)));
  }
});

test('CLI history is operator-only, locally pinned and still checks every current head and CI',async t=>{
  const {input,context}=await contextFixture(2);
  const {history,pin}=await priorRows(input);
  context.contractHash=pin;
  const dir=scratch(t),source=join(dir,'source'),file=join(dir,'history'),ctx=join(dir,'ctx');
  exportFixture(source,input);
  const save=(name,o)=>{
    const bytes=JSON.stringify(o);
    writeFileSync(name,bytes,{mode:0o600});
    return hash('sha256',bytes);
  };
  const previous=save(file,history);
  const run=(args=[],guard=true,env={})=>spawnSync(process.execPath,['bin/changeplane.js','import-evidence',source,
    '--summary','--pin',pin,...(guard?['--context',ctx,save(ctx,context)]:[]),...args],{encoding:'utf8',timeout:5000,env});
  const options=['--returns',file,previous];
  const result=run(options);
  assert.equal(result.status,0,result.stderr);
  const summary=JSON.parse(result.stdout);
  assert.equal(summary.review.returns.returns,2);
  assert.equal(summary.review.returns.items.length,4);
  assert.deepEqual(summary.checks,JSON.parse(run().stdout).checks);
  assert.match(run([...options,'--format','text']).stdout,/2 prior returns/u);
  for(const args of [['--record-return','2'],[...options,'--record-return','1,4']]) {
    const recorded=run(args);
    assert.equal(recorded.status,1,recorded.stderr);
    const ledger=JSON.parse(recorded.stdout);
    assert.equal(ledger.rounds.length,args.length===2?1:3);
    assert.equal(ledger.rounds.at(-1).contractHash,pin);
    assert.equal(ledger.decision,undefined);
  }
  const deny=r=>{assert.equal(r.status,2,r.stdout);assert.equal(r.stdout,'');};
  deny(run(options,false));
  deny(run(options,true,{CHANGEPLANE_RUNTIME_TRUST_FILE:'disabled'}));
  for(const args of [['--returns',file,'a'.repeat(64)],['--returns',file],['--record-return','2,2'],
    ['--record-return','0'],['--record-return','1,7'],['--record-return','1','--format','text']]) deny(run(args));
  if(process.platform!=='win32') {
    chmodSync(file,0o644);deny(run(options));chmodSync(file,0o600);
  }
  context.pulls[1].snapshot.checks[0].conclusion='failure';
  deny(run(options));deny(run(['--record-return','1']));
  assert.equal(hash('sha256',readFileSync(file)),previous);
});

import {mkdirSync,realpathSync} from 'node:fs';
import {storedReview} from './return-store.js';
import {privateRoot} from './evidence-cli.js';
import {readReturnLog} from './return-review.js';

test('compact source parsing preserves duplicate, escaped-key, integer and depth checks',()=>{
  for(const v of ['{"a":1,"a":2}','{"a":1,"\\u0061":2}','{"a":[1.0]}','1e0','[-0]',
    '1e+21','[0.1]','{"constructor":1}','{"x":{"__proto__":0}}','['.repeat(25)+']'.repeat(25)]) {
    for(const text of [v,' \n'+v+'\n']) assert.throws(()=>parseSourceData(text));
  }
  for(const v of ['{"a":9007199254740991}', '{"a":"-3.4e1","1":" text "}', '[1, null, true]', '[]']) {
    assert.deepEqual(parseSourceData(v),JSON.parse(v));
  }
});

async function autoFixture(t,i,dir) {
  const {input,context,pin}=await contextFixture(i);
  const source=join(dir,'input'+i),file=join(dir,'ci'+i);
  const now=input.contract.periods[1].endMs+100;
  context.observedMs=now;
  exportFixture(source,input);
  const args=(store,...extra)=>{
    const body=JSON.stringify(context);
    writeFileSync(file,body,{mode:0o600});
    return ['--import','data:text/javascript,Date.now%3D()%3D%3E'+now,'bin/changeplane.js','import-evidence',
      source,'--summary','--pin',pin,'--context',file,hash('sha256',body),'--return-store',store,...extra];
  };
  const run=(...options)=>spawnSync(process.execPath,args(...options),{encoding:'utf8',timeout:6000,env:{}});
  return {input,context,now,pin,source,run,args};
}
const savePositions=['--record-return','1,4'];
function refused(p) {
  assert.equal(p.status,2,p.stderr);
  assert.equal(p.stdout,'');
  assert.doesNotMatch(p.stderr,/example\/local|entry\.json|private-marker/u);
}
test('automatic return store reads all revisions, rejects lost tails and retries the exact request once',async t=>{
  const dir=realpathSync(scratch(t)),root=join(dir,'private-marker');
  mkdirSync(root,{mode:0o700});
  for(let i=0;i<=4;i++) {
    const {run,context,source}=await autoFixture(t,i,dir);
    const view=run(root);
    if(i===0) refused(view);
    else {
      assert.equal(view.status,0,view.stderr);
      const {review,checks,authority}=JSON.parse(view.stdout);
      assert.equal(checks.length,4);
      assert.equal(review.returns.returns,i);
      assert.equal(authority.acceptanceAuthorized,false);
    }
    if(i===4) {
      context.pulls[1].snapshot.checks[0].conclusion='failure';
      refused(run(root,...savePositions));
      assert.equal(readdirSync(root).length,8);
      break;
    }
    const saved=run(root,...savePositions);
    assert.equal(saved.status,1,saved.stderr);
    const receipt=JSON.parse(saved.stdout);
    assert.equal(receipt.round,i+1);
    assert.equal(receipt.replayed,false);
    assert.equal(receipt.decision,undefined);
    assert.equal(JSON.parse(run(root,...savePositions).stdout).replayed,true);
    refused(run(root,'--record-return','1'));
    refused(run(root));
    const path=join(source,'contract.json');
    writeFileSync(path,readFileSync(path,'utf8')+' ');
    refused(run(root,...savePositions));
    assert.equal(readdirSync(root).length,2*(i+1));
  }
  renameSync(join(root,'round-04'),join(dir,'lost'));
  const last=await autoFixture(t,5,dir);
  refused(last.run(root));
  refused(last.run(root,...savePositions));
});

test('no store writes to a checkout, linked or shared directories, or out of scope',async t=>{
  const dir=realpathSync(scratch(t)),root=join(dir,'private-marker'),link=join(dir,'link');
  const a=await autoFixture(t,0,dir);
  mkdirSync(root,{mode:0o700});symlinkSync(root,link);
  for(const p of [link,'relative',join(dir,'missing')]) refused(a.run(p,...savePositions));
  chmodSync(root,0o755);refused(a.run(root,...savePositions));chmodSync(root,0o700);
  mkdirSync(join(dir,'.git'));
  refused(a.run(root,...savePositions));renameSync(join(dir,'.git'),join(dir,'old'));
  assert.deepEqual(readdirSync(root),[]);
  assert.equal(a.run(root,...savePositions).status,1);
  const b=await autoFixture(t,1,dir);
  const path=join(root,'round-01','entry.json');
  const saved=readFileSync(path);
  const other=join(dir,'copy');
  linkSync(path,other);refused(b.run(root));unlinkSync(other);
  renameSync(path,other);symlinkSync(other,path);refused(b.run(root));unlinkSync(path);
  writeFileSync(path,Buffer.concat([saved,Buffer.from(' ')]),{mode:0o600});
  refused(b.run(root));refused(b.run(root,...savePositions));
  assert.equal(readdirSync(root).length,2);
});

test('real competing CLI writers publish one immutable round',async t=>{
  const dir=realpathSync(scratch(t)),root=join(dir,'private-marker');
  mkdirSync(root,{mode:0o700});
  const a=await autoFixture(t,0,dir);
  const args=a.args(root,'--record-return','1');
  const writes=await Promise.all(['1','2','3','4'].map(async p=>{
    const proc=spawn(process.execPath,[...args.slice(0,-1),p],{env:{},timeout:8000,stdio:'ignore'});
    return (await once(proc,'exit'))[0];
  }));
  assert.deepEqual(writes.sort(),[1,2,2,2]);
  assert.equal(readdirSync(root).length,2);
  const b=await autoFixture(t,1,dir);
  assert.equal(b.run(root).status,0);
});

test('an interrupted commit never silently downgrades to old history and can resume only the same return',async t=>{
  const raw=await sourceExample('C','duplicate');
  const current=inspectSource(raw,await fingerprint(raw.contract));
  for(const cut of ['prepared','published','sealed']) {
    const root=realpathSync(scratch(t));
    const args={root,contract:raw.contract,current,positions:[1],input:'e'.repeat(64),privateRoot,boundedFile,
      verify(){},now:raw.contract.periods[1].endMs+100};
    await assert.rejects(storedReview({...args,stage:name=>{if(name===cut)throw Error('cut');}}),/cut/u);
    if(cut==='published') {
      await assert.rejects(storedReview({...args,positions:null}));
      await assert.rejects(storedReview({...args,input:'f'.repeat(64)}));
    }
    const receipt=await storedReview(args);
    assert.equal(receipt.replayed,cut!=='prepared');
    assert.equal(readdirSync(root).length,2);
    const read=name=>readFileSync(join(root,name,'entry.json'));
    assert.equal((await readReturnLog(readdirSync(root),read)).pin,receipt.pin);
    await assert.rejects(readReturnLog([...readdirSync(root),'other'],read));
  }
});

test('a noninteractive process cannot answer the operator prompt or combine it with a recorded return',async t=>{
  const dir=realpathSync(scratch(t)),root=join(dir,'private-marker');
  mkdirSync(root,{mode:0o700});
  const a=await autoFixture(t,0,dir);
  refused(a.run(root,'--ask-return','--format','text'));
  refused(a.run(root,...savePositions,'--ask-return'));
  assert.deepEqual(readdirSync(root),[]);
});

test('a paused operator must recheck the same evidence and store before publishing',async t=>{
  const root=realpathSync(scratch(t));
  const raw=await sourceExample('C','duplicate');
  const current=inspectSource(raw,await fingerprint(raw.contract));
  const args={root,contract:raw.contract,current,positions:null,input:'e'.repeat(64),
    privateRoot,boundedFile,verify(){},now:raw.contract.periods[1].endMs+100};
  assert.equal(await storedReview({...args,choose:async view=>{assert.equal(view,null);return null;}}),null);
  let stale=false;
  await assert.rejects(storedReview({...args,choose:async()=>{stale=true;return [1];},
    verify(){if(stale)throw Error('expired');}}),/expired/u);
  assert.deepEqual(readdirSync(root),[]);
  await assert.rejects(storedReview({...args,choose:async()=>{
    await storedReview({...args,positions:[2]});
    return [1];
  }}));
  const file=JSON.parse(readFileSync(join(root,'round-01','entry.json')));
  assert.deepEqual(file.round.positions,[2]);
});

test('CLI rehearses two synthetic returns from any directory without leaving files',t=>{
  const dir=scratch(t);
  const run=(...args)=>spawnSync(process.execPath,[join(process.cwd(),'bin/changeplane.js'),'import-evidence','--example','returns',...args],
    {encoding:'utf8',timeout:6000,cwd:dir,env:{HOME:dir,TMPDIR:dir}});
  const output=run();
  assert.equal(output.status,0,output.stderr);
  const {kind,review,steps}=JSON.parse(output.stdout);
  assert.equal(kind,'changeplane.synthetic-returns');
  assert.deepEqual(steps.map(s=>[s.decision,s.coverage.covered]),[[flag,4],[gap,1],[flag,4]]);
  assert.equal(new Set(steps.map(s=>s.revision)).size,3);
  assert.deepEqual(review.outside,[1]);
  assert.equal(review.items[0].today,'FLAG_RETURNED');
  const text=run('--format','text');
  assert.match(text.stdout,/Synthetic returns and CI only/);
  assert.match(text.stdout,/2 prior returns/);
  assert.match(text.stdout,/RESULT_LIMIT_EXCEEDED/);
  refused(run('--record-return','2'));
  assert.deepEqual(readdirSync(dir),[]);
});

test('private returns distinguish conflicts, invalid input, exact receipt and a newer review',async t=>{
  const dir=realpathSync(scratch(t)),store=join(dir,'private-marker');
  mkdirSync(store,{mode:0o700});
  const a=await autoFixture(t,0,dir);
  const expectCode=(result,code)=>{
    refused(result);
    assert.equal(JSON.parse(result.stderr).code,code);
  };
  expectCode(a.run(store),'RETURN_STORE_EMPTY');
  expectCode(a.run(store,'--last-return'),'RETURN_STORE_EMPTY');
  expectCode(a.run(dir+'-missing'),'RETURN_FOLDER_INVALID');
  const piped=a.run(store,'--ask-return','--format','text');
  refused(piped);
  assert.match(piped.stderr,/RETURN_TERMINAL_REQUIRED/u);
  for(const p of ['2,1','1, 1','5','0','1,','1, 2 3','  ','1,\n2','01,2','+1','1.0',' '.repeat(257)+'1'])
    expectCode(a.run(store,'--record-return',p),'RETURN_POSITIONS_INVALID');
  const badArgs=a.args(store,'--record-return','1');
  badArgs[badArgs.indexOf('--pin')+1]=hash('sha256',readFileSync(join(a.source,'contract.json')));
  expectCode(spawnSync(process.execPath,badArgs,{env:{},encoding:'utf8'}),'CONTRACT_PIN_INVALID');
  assert.deepEqual(readdirSync(store),[]);
  const first=a.run(store,'--record-return','1, 4');
  assert.equal(first.status,1,first.stderr);
  const receipt=JSON.parse(first.stdout);
  assert.deepEqual(receipt.positions,[1,4]);
  const retry=a.run(store,...savePositions,'--format','text');
  assert.match(retry.stdout,/replayed · No new round · \[1\] \[4\]/u);
  assert.ok(retry.stdout.includes(receipt.pin));
  expectCode(a.run(store),'RETURN_ALREADY_RECORDED');
  expectCode(a.run(store,'--record-return','3'),'RETURN_CONFLICT');
  refused(a.run(store,'--last-return',...savePositions));
  const read=a.run(store,'--last-return');
  assert.equal(read.status,1,read.stderr);
  assert.deepEqual(JSON.parse(read.stdout),{...receipt,readOnly:true});
  assert.equal(readdirSync(store).length,2);
  const b=await autoFixture(t,1,dir);
  refused(b.run(store,'--last-return'));
  assert.equal(b.run(store).status,0);
  const checks=a.context.pulls[0].snapshot.checks;
  a.context.pulls[0].snapshot.checks=[];
  expectCode(a.run(store,'--last-return'),'RUNTIME_CI_INVALID');
  a.context.pulls[0].snapshot.checks=checks;
  const seal=join(store,'seal-01-'+receipt.pin);
  renameSync(seal,join(dir,'held'));
  refused(a.run(store,'--last-return'));
  assert.deepEqual(readdirSync(store),['round-01']);
});

test('reject reused build IDs even with fresh contract pins and matching producer ledgers',async()=>{
  const input=await sourceExample('C','fixed',1,'primary',2);
  const {history,current}=await priorRows(input);
  const old=structuredClone(history);
  for(const round of old.rounds) delete round.buildPin;
  const legacy=await returnReview(input.contract,current,old);
  assert.match(returnLines(legacy).join(' '),/Verify distinct builds independently/);
  const hybrid=structuredClone(history);
  delete hybrid.rounds[1].buildPin;
  await assert.rejects(returnReview(input.contract,current,hybrid));
  for(const build of ['build0','build1','build1-round-1']) {
    const changed=structuredClone(input);
    changed.contract.periods[1].build=build;
    const pin=await fingerprint(changed.contract);
    for(const row of [...changed.pages,...changed.ledger]) {
      row.contractHash=pin;
      if(row.index===1) row.build=build;
    }
    const result=inspectSource(changed,pin);
    for(const positions of [null,[1]])
      await assert.rejects(returnReview(changed.contract,result,history,positions),{code:'RETURN_BUILD_REUSED'});
  }
});

test('pre-upgrade sealed receipts can be read and retried without rewriting their bytes',async t=>{
  const dir=realpathSync(scratch(t)),store=join(dir,'private-marker');
  mkdirSync(store,{mode:0o700});
  const a=await autoFixture(t,0,dir);
  const saved=JSON.parse(a.run(store,...savePositions).stdout);
  const path=join(store,'round-01','entry.json');
  const old=JSON.parse(readFileSync(path));
  delete old.round.buildPin;
  const bytes=JSON.stringify(old)+'\n';
  const pin=hash('sha256',bytes);
  writeFileSync(path,bytes);
  renameSync(join(store,'seal-01-'+saved.pin),join(store,'seal-01-'+pin));
  for(const args of [['--last-return'],savePositions]) {
    const r=a.run(store,...args);
    assert.equal(r.status,1,r.stderr);
    assert.equal(JSON.parse(r.stdout).pin,pin);
  }
  const b=await autoFixture(t,1,dir);
  assert.equal(JSON.parse(b.run(store).stdout).review.returns.legacyBuilds,true);
  assert.equal(b.run(store,...savePositions).status,1);
  assert.equal(readFileSync(path,'utf8'),bytes);
});

test('a losing writer cleaning its stage cannot strand the winner between publication and sealing',async t=>{
  const input=await sourceExample('C','duplicate');
  const current=inspectSource(input,await fingerprint(input.contract));
  for(const event of ['discard','promote','unsafe','missing-round','unknown','denied']) {
    const dir=realpathSync(scratch(t)),root=join(dir,'store');
    mkdirSync(root,{mode:0o700});
    let target,triggered=false;
    const args={root,current,contract:input.contract,positions:[1],input:'a'.repeat(64),
      now:input.contract.periods[1].endMs+1,boundedFile,verify(){},
      stage(phase) {
        if(phase!=='published') return;
        target=join(root,event==='unknown'?'.pending-wrong-length':event==='missing-round'?'round-01':'.pending-abcdef');
        if(event!=='missing-round') mkdirSync(target,{mode:0o700});
      },
      privateRoot(path) {
        if(path===target && !triggered) {
          triggered=true;
          if(event==='denied') throw Object.assign(new Error(),{code:'EACCES'});
          if(event==='unsafe') chmodSync(target,0o755);
          else renameSync(target,event==='promote'?join(root,'round-02'):join(dir,'discarded'));
        }
        privateRoot(path);
      }};
    if(event==='discard') {
      const result=await storedReview(args);
      assert.equal(result.round,1);
      assert.deepEqual(readdirSync(root).sort(),['round-01','seal-01-'+result.pin]);
    } else {
      await assert.rejects(storedReview(args));
      assert.equal(readdirSync(root).some(name=>name.startsWith('seal-')),false);
    }
    assert.equal(triggered,true);
  }
});

test('focused examples isolate one fault under the same synthetic CI, a correction and missing evidence',()=>{
  for (const [focus,signal] of [['webhook','DELIVERY_ID_CHANGED'],['callback','COMPLETION_DELAY_EXCEEDED'],['sync','RESULT_LIMIT_EXCEEDED']]) {
    const run=format=>spawnSync(process.execPath,['bin/changeplane.js','import-evidence','--example',focus,'--format',format],
      {encoding:'utf8',env:{},timeout:10000});
    const json=run('json'), text=run('text');
    assert.equal(json.status,0,json.stderr);
    assert.equal(text.status,0,text.stderr);
    const {items}=JSON.parse(json.stdout);
    assert.deepEqual(items.map(r=>r.decision),['INVESTIGATE','NO_SIGNAL_OBSERVED','INCOMPLETE']);
    assert.deepEqual(items[0].signals,[signal]);
    assert.ok(items[2].gaps.length>0);
    assert.equal(new Set(items.map(r=>r.ci.heads[0])).size,1);
    for(const row of items) {
      assert.ok(row.ci.synthetic && !row.ci.live && row.ci.pullRequests===1);
      assert.equal(row.ci.conclusion,'success');
      if(focus==='webhook') {
        assert.deepEqual(row.sender,{events:21,totalAttempts:63,attemptsPerEvent:3,retriesPerEvent:2});
        assert.ok(text.stdout.includes('3 attempts including 2 retries'));
      } else assert.ok(!Object.hasOwn(row,'sender'));
      assert.match(row.ci.heads[0],/^[a-f0-9]{40}$/);
      assert.ok(text.stdout.includes(row.decision));
    }
    assert.ok(text.stdout.includes(signal) && text.stdout.includes('Synthetic CI'));
  }
});

test('focused examples reject extra input and preserve runtime trust requirements',()=>{
  for (const [params,env] of [[['webhook','--export','private-marker'],{}],[['toString'],{}],
    [['callback','sync'],{}],[['webhook'],{CHANGEPLANE_RUNTIME_TRUST_FILE:'private-marker'}]]) {
    const call=spawnSync(process.execPath,['bin/changeplane.js','import-evidence','--example',...params],{encoding:'utf8',env,timeout:10000});
    assert.equal(call.status,2);
    assert.doesNotMatch(call.stderr+call.stdout,/private-marker|synthetic-examples/);
  }
});

test('retry permalinks reproduce the same individual cases and reject ambiguous selectors',()=>{
  const run=(...args)=>spawnSync(process.execPath,['examples/verify-retry.mjs',...args],{encoding:'utf8',env:{},timeout:10000});
  const all=JSON.parse(run('--json').stdout);
  assert.deepEqual(all.map(r=>r.orders),[2,1,null]);
  for(const row of all) {
    assert.deepEqual(JSON.parse(run('--case',row.variant,'--json').stdout),[row]);
    assert.equal(run('--case',row.variant).stdout.split('CI success').length,2);
  }
  for(const args of [['--case'],['--case','private-marker'],['--case','ack','--case','fixed'],['--json','--json'],['--other']]) {
    const result=run(...args);
    assert.equal(result.status,2);
    assert.equal(result.stdout,'');
    assert.doesNotMatch(result.stderr,/private-marker/);
  }
});
