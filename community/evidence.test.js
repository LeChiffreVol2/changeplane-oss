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
