import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync,writeFileSync,readdirSync,readFileSync,rmSync,mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { inspectSpec } from './factory-spec.js';
import { sourceExample } from './evidence-samples.js';
import { collectEvidence } from './evidence.js';
import { inspectOutcome } from './outcome.js';
import { exportFixture } from '../examples/factory-retry/evidence-run.mjs';
import { shadow,persistReceipt,expireReceipt,verifyReceipt,reconcileShadow,draftRegression,history } from './shadow.js';
import { setupReadiness,guardHealth,salesReadiness } from './readiness.js';
import { withRecoveryLock } from './factory-recovery.js';

const cli=fileURLToPath(new URL('../bin/changeplane.js',import.meta.url));
const key=Buffer.alloc(32,77);
const at=1760000000000;
const options={enabled:true,recordedAt:at};
const scratch=t=>{
  const root=mkdtempSync(join(tmpdir(),'offline-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));return root;
};
const verdict=(e,v,delta=20)=>({id:e.body.id,tag:e.tag,at:e.body.recordedAt+delta,verdict:v});

test('SH01 SH02 SH03 freeze before judgments, decline effects, deduplicate, distinguish deferred and replaced results',async t=>{
  const deny=()=>assert.fail('Unexpected authority');
  t.mock.method(globalThis,'fetch',deny);
  const api=Object.fromEntries(['publish','check','comment','retry','repair','merge','rollback','notify','agent'].map(k=>[k,deny]));
  assert.deepEqual(await shadow({},key),{state:'OFF'});
  const [bad,good,incomplete,prior,absent]=await Promise.all(['duplicate','fixed','missing','fixed','zero'].map(async(v,i)=>
    shadow(await sourceExample('P',v,i===3?2:1),key,{...options,...api})));
  const reviews=[verdict(bad,'issue'),verdict(bad,'issue'),verdict(good,'issue',35),verdict(absent,'defer')];
  const r=reconcileShadow([bad,bad,good,incomplete,prior,absent],reviews,key,bad.body.binding);
  assert.deepEqual(r.counts,{total:5,matched:1,disagreed:1,missed:1,falseAlerts:0,unreviewed:1,missing:1,superseded:1,judged:2});
  assert.deepEqual(r.waits.cardinality,[20,35]);
  assert.equal(reconcileShadow([bad],[verdict(bad,'clear')],key,bad.body.binding).counts.falseAlerts,1);
  assert.throws(()=>verifyReceipt(bad,key,prior.body.binding));
  assert.throws(()=>verifyReceipt({...bad,raw:'private-marker'},key));
  assert.throws(()=>reconcileShadow([bad],[verdict(bad,'issue',-1)],key,bad.body.binding));
  assert.throws(()=>reconcileShadow([bad],[verdict(bad,'issue'),verdict(bad,'clear')],key,bad.body.binding));
  assert.throws(()=>verifyReceipt({...bad,body:{...bad.body,decision:'NO_SIGNAL_OBSERVED'}},key));
  const other=await shadow(await sourceExample('P','duplicate'),key,{...options,cohort:'local'});
  assert.throws(()=>reconcileShadow([other],[],key,bad.body.binding));
});

test('SH04 receipts survive restart and expire by exact scope only',async t=>{
  const dir=scratch(t),entry=await shadow(await sourceExample(),key,options);
  const src=join(dir,'source'),folder=join(dir,'receipts'),secret=join(dir,'test.bin');
  exportFixture(src,await sourceExample());
  mkdirSync(folder,{mode:0o700});writeFileSync(secret,key,{mode:0o600});
  const start=()=>spawnSync(process.execPath,[cli,'offline-review','shadow',src,folder],
    {encoding:'utf8',timeout:10000,env:{CHANGEPLANE_SHADOW_SECRET:secret}});
  const a=start(),b=start();
  assert.equal(a.status,1);assert.equal(a.stdout,b.stdout);
  assert.equal(readdirSync(folder).length,1);
  assert.equal(persistReceipt(folder,entry,key).body.id,entry.body.id);
  assert.equal(readdirSync(folder).length,2);
  assert.throws(()=>expireReceipt(folder,entry,key,at-1));
  expireReceipt(folder,entry,key,at);
  assert.equal(readdirSync(folder).length,1);
  assert.ok(readFileSync(join(src,'contract.json')).length);
});

const pin={account:12,kind:'Organization',repository:14,installation:15,publisher:16,generation:2,keyEpoch:3,
  kindOfRun:'pull_request',revision:'a'.repeat(40)};
const live={...pin,authorized:true,status:'active',rateLimited:false,permissions:true,partial:false,protected:false};
test('ON06 HS01 isolated GitHub App simulation, two account types and a single setup PR',()=>{
  for(const kind of ['User','Organization']) {
    const identity={...pin,kind},provider={...live,kind},prs=[];
    for(let i=0;i<3;i++) {
      const r=setupReadiness(identity,provider,prs);
      assert.equal(r.state,i?'REUSE_SETUP_PR':'PREPARE_SINGLE_PR');
      assert.equal(r.activation,'PAUSED');
      if(!i) prs.push({...identity,pr:7,branch:'setup'});
    }
    assert.equal(prs.length,1);
    assert.equal(setupReadiness(identity,provider,[{...prs[0],installation:42}]).state,'HOLD');
    assert.equal(setupReadiness(identity,provider,[...prs,...prs]).state,'HOLD');
    for(const patch of [{account:33},{repository:81},{installation:91},{keyEpoch:4},{status:'suspended'},
      {status:'revoked'},{authorized:false},{status:'pending'},{permissions:false},{partial:true},{rateLimited:true}]) {
      const r=setupReadiness(identity,{...provider,...patch},prs);
      assert.equal(r.state,'HOLD');assert.equal(r.writes,0);
    }
  }
});

test('HS02 HS03 HS04 stale generation, wrong publisher, lost ACK, rollback and exact ten minute boundary',()=>{
  const start={...pin,sequence:1,at:1,state:'started'};
  const unknown={...pin,sequence:2,at:9,state:'unknown'};
  const finish={...pin,sequence:3,at:30,state:'terminal',reconciled:true,originalPublisher:16};
  const check=(events,other={})=>guardHealth({pin,observed:live,events,now:600001,started:1,scheduler:true,...other});
  assert.equal(check([start,unknown]).age,'AT_LIMIT');
  assert.equal(check([start,unknown],{now:600002}).age,'OVERDUE');
  assert.equal(check([start],{scheduler:false}).reason,'SCHEDULER_MISSING');
  assert.equal(check([start,{...unknown,state:'cancelled'}]).state,'HOLD');
  for(const patch of [{publisher:2},{generation:1},{revision:'a1'},{kindOfRun:'merge_group'}])
    assert.equal(check([{...start,...patch}]).state,'HOLD');
  for(const patch of [{status:'unavailable'},{rateLimited:true},{status:'expired'},{generation:3}])
    assert.equal(check([start],{observed:{...live,...patch}}).state,'HOLD');
  assert.equal(check([{...finish,sequence:1}]).state,'HOLD');
  assert.equal(check([start,{...start,sequence:2},finish]).state,'HOLD');
  assert.equal(check([start,{...start,state:'unknown'},finish]).reason,'CONFLICT');
  assert.equal(check([start,unknown],{paused:false}).rollbackHold,true);
  const rollback={knownGood:'c'.repeat(40),active:'c'.repeat(40),replaced:'d'.repeat(40),disabled:true};
  const restored=check([start,unknown],{rollback});
  assert.equal(restored.reason,'RECONCILE_PRIOR_RELEASE');assert.equal(restored.restartPending,false);
  assert.equal(check([start,unknown,finish],{rollback}).state,'HOLD');
  assert.equal(check([start,unknown],{rollback:{...rollback,disabled:false}}).reason,'VERIFY_ROLLBACK');
  const proof=check([finish,start,unknown,start]);
  assert.equal(proof.state,'RECONCILED');assert.equal(proof.authorized,false);
  assert.equal(check([finish,start,unknown],{observed:{...live,protected:true}}).protected,true);
  for(const patch of [{originalPublisher:17},{reconciled:false},{sequence:5},{at:7}])
    assert.equal(check([start,unknown,{...finish,...patch}]).state,'HOLD');
  const queue=check([{...start,kindOfRun:'merge_group'}],{pin:{...pin,kindOfRun:'merge_group'},
    observed:{...live,kindOfRun:'merge_group'}});
  assert.deepEqual(queue.capabilities,['guard']);
  assert.equal(queue.publish,false);assert.equal(queue.rollbackHold,true);
  assert.equal(check([start,unknown],{paused:false}).activation,'PAUSED');
});

test('CM01 CM02 CM03 CM04 simulated commercial gates never change launch or payment state',()=>{
  const now=new Date('2026-11-01T00:00:00Z'),startedAt='2026-10-01T00:00:00.000Z';
  const record=()=>({id:randomUUID(),evidenceId:randomUUID()});
  const accounts=['Organization','Organization','User'].map(type=>({...record(),type}));
  const installations=Array.from({length:5},(_,i)=>({...record(),accountId:accounts[i%3].id,installedAt:startedAt,
    firstProtectedPrAt:i===4?null:'2026-10-01T00:09:59.999Z'}));
  const ledger={schemaVersion:2,startedAt,accounts,installations,
    coverage:{through:'2026-10-31T00:00:00.000Z',evaluationsComplete:true,costsComplete:true,evidenceId:randomUUID()},
    evaluations:installations.map((site,i)=>({...record(),repositoryId:site.id,startedAt:'2026-10-01T01:00:00.000Z',
      terminalAt:'2026-10-01T01:10:00.000Z',audit:'confirmed',outcome:i<3?'action_required':'pass',customerConfirmedValuable:i<3})),
    payments:accounts.slice(0,2).map(a=>({...record(),accountId:a.id,occurredAt:startedAt,netRevenueUsdCents:500})),
    costs:[{...record(),occurredAt:startedAt,variableCostUsdCents:200}]};
  const r=salesReadiness(ledger,now);
  assert.equal(r.thirtyDays.state,'met');assert.equal(r.thirtyDays.metrics.length,9);
  assert.equal(r.actual,'UNKNOWN');assert.ok(r.reviews.every(item=>item.state==='UNKNOWN'));
  assert.equal(r.sale,'HOLD');assert.ok(Object.values(r.scale).every(x=>!x));
  const wide=salesReadiness(ledger,now,{interviews:20,installations:5,payingOrganizations:2,externalActivations:10,
    medianMs:599999,unassisted:.91,externalEvaluations:10000,falsePasses:0,disputed:.019,terminalIn5m:.99,maxGuardMs:600000,
    payingOrganizationsFourWeeks:5,renewals:3,confirmed:10,margin:.8,standardSupport:true});
  assert.ok(Object.values(wide.scale).every(Boolean));assert.equal(wide.paymentAuthorized,false);
  for(const update of [l=>l.accounts[0].type='User',l=>l.costs[0].variableCostUsdCents++,l=>l.coverage.costsComplete=false,
    l=>l.installations.forEach(r=>r.firstProtectedPrAt='2026-10-01T00:10:00.000Z')]){
    const l=structuredClone(ledger);update(l);assert.notEqual(salesReadiness(l,now).thirtyDays.state,'met');
  }
  assert.throws(()=>salesReadiness({...ledger,payments:[ledger.payments[0],ledger.payments[0]]},now));
  const empty=JSON.parse(readFileSync(new URL('../examples/launch-evidence.template.json',import.meta.url)));
  assert.equal(salesReadiness(empty,now).thirtyDays.state,'not_started');
});

test('RC03 local lock excludes simultaneous operators',async t=>{
  const root=scratch(t);mkdirSync(join(root,'operator'),{mode:0o700});
  await withRecoveryLock(root,true,async()=>{await assert.rejects(withRecoveryLock(root,false,async()=>assert.fail()));});
});

const specPath=name=>fileURLToPath(new URL('../examples/factory-retry/spec-'+name+'.json',import.meta.url));
const parse=v=>inspectSpec(Buffer.from(JSON.stringify(v)));
test('OF01 OF02 OF04 inert versioned subset, semantic draft, gates and deterministic source references',()=>{
  const file=specPath('linear'),bytes=readFileSync(file),raw=JSON.parse(bytes);
  const first=inspectSpec(bytes);
  assert.equal(first.status,'DRAFT');assert.equal(first.accepted,false);
  assert.deepEqual(first,inspectSpec(bytes));
  assert.equal(first.draftDigest,parse(raw).draftDigest);
  assert.notEqual(first.source,parse(raw).source);
  const [read,write]=first.draft.tasks;
  assert.deepEqual(write.dependsOn,[read.stage]);
  assert.equal(read.gates[0].humanRequired,true);
  assert.ok(!JSON.stringify(first).includes('Review materials'));
  for(const version of ['v1alpha1','v1alpha2']){
    const mapped=parse({...raw,schemaVersion:version});
    assert.equal(mapped.draft.version,'Warp '+version);
    assert.notEqual(mapped.draftDigest,first.draftDigest);
  }
  assert.equal(parse({...raw,schemaVersion:0.1}).status,'HOLD');
  assert.equal(inspectSpec(readFileSync(specPath('unsupported'))).issues[0].code,'CYCLE');
  const result=spawnSync(process.execPath,[cli,'offline-review','spec',file],{encoding:'utf8'});
  assert.equal(result.status,0);assert.deepEqual(JSON.parse(result.stdout),first);
});
test('OF03 reject external inputs, references, commands, ambiguous keys, size and graph loss',()=>{
  for(const text of ['&name [*name]','{"a":1,"a":2}','{"__proto__":{}}','{"a":1,"\\u0061":2}',' '.repeat(131073)]){
    assert.equal(inspectSpec(Buffer.from(text)).status,'HOLD');
  }
  for(const patch of [{run:'echo marker'},{prompt:'curl https://local.invalid'},{inputs:'../local'},
    {prompt:'$ENV'},{prompt:'secret reference'},{to:'gone'},{gates:{x:{run:'blocked'}}},{privateFieldMarker:1}]){
    const source=JSON.parse(readFileSync(specPath('linear')));
    Object.assign(source.blueprint.stages.read,patch);
    const result=parse(source);
    assert.equal(result.status,'HOLD');assert.equal(result.executable,false);
    assert.ok(!JSON.stringify(result).includes('privateFieldMarker'));
  }
});
test('RG01 RG02 independent replay for all five families with reorder, stale heads, retries and separated tenants',async()=>{
  for(const type of 'APCDT'){
    const incident=await shadow(await sourceExample(type,'duplicate'),key,options);
    const proposal=draftRegression(incident,key);
    assert.ok(proposal.rules.length>0);
    assert.equal(proposal.source,incident.body.id);
    assert.equal(proposal.rules[0].cases.length,4);
    for(const [variant,expected] of [['duplicate','INVESTIGATE'],['fixed','NO_SIGNAL_OBSERVED'],['missing','INCOMPLETE']]){
      const raw=await sourceExample(type,variant);
      raw.pages.reverse();
      const packet=await collectEvidence(raw,key);
      const check=inspectOutcome(...packet.values);
      assert.equal(check.decision,expected);
      assert.ok(proposal.rules[0].cases.some(c=>c.expected===expected));
    }
    const changed=await sourceExample(type,'stale');
    await assert.rejects(collectEvidence(changed,key));
    assert.throws(()=>draftRegression({...incident,tag:'a'.repeat(64)},key));
  }
});
test('RG03 RG04 dispute, duplicate, superseded, stale and rollback remain review-only',async()=>{
  const [good,bad,other]=await Promise.all(['fixed','duplicate','zero'].map(async variant=>
    shadow(await sourceExample('P',variant),key,options)));
  const current=bad.body.binding;
  assert.throws(()=>draftRegression(good,key));
  const first=draftRegression(bad,key),second=draftRegression(good,key,verdict(good,'issue'));
  assert.equal(second.disputed,true);
  const versions=[first,first,second,draftRegression(other,key)];
  const results=history(versions,current);
  assert.deepEqual(results.map(r=>r.status),['SUPERSEDED','SUPERSEDED','REVIEW_REQUIRED']);
  assert.ok(results.every(r=>!r.active));
  assert.equal(history(versions,current,1)[0].status,'REVIEW_REQUIRED');
  assert.equal(history(versions,{...current,generation:10})[0].status,'STALE');
  assert.throws(()=>history([{...first,canActivate:true}],current));
  assert.throws(()=>history([{...first,approved:true}],current));
  assert.throws(()=>history(versions,current,4));
});
