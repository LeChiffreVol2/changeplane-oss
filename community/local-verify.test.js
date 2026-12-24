import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { bundle, suite } from '../examples/factory-retry/local-inputs.mjs';
import { invoice, perCorrect, scenarios } from '../examples/factory-retry/local-costs.mjs';
import { faults, mock } from '../examples/factory-retry/local-faults.mjs';
import { verifyLocal, route } from './local-verify.js';
import { digest } from './local-advisor.js';
import { inspectOutcome } from './outcome.js';
import { fixture, binding } from '../examples/factory-retry/effect-fixtures.mjs';
import { limits } from './local-advisor.js';

const cli = fileURLToPath(new URL('../bin/changeplane.js',import.meta.url));
function fresh(t) {
  const path = mkdtempSync(join(tmpdir(),'local-verification-'));
  t.after(() => rmSync(path,{force:true,recursive:true}));
  return path;
}
function run(...args) {
  const result = spawnSync(process.execPath,[cli,'local-verify',...args],{env:{},encoding:'utf8',timeout:10000});
  const text = result.stdout+result.stderr;
  assert.doesNotMatch(text,/private-marker|raw-message|PRIVATE KEY|synthetic-user|@example\.invalid/u);
  return { text,status:result.status };
}

test('local CLI matches both independent outcomes with the original exit codes',t => {
  for (const [options,status] of [[{},0],[{fault:'duplicate'},1],[{only:1},2]]) {
    const root = fresh(t);
    const input = [fixture('C'),fixture('C',options)];
    const [delivery,plan,before,after] = input[1];
    plan.effectPolicy.targetId='second';
    before.binding=binding(delivery,plan,plan.baseline);
    after.binding=binding(delivery,plan,delivery.baseSha);
    const pin = bundle(root,input,status===2);
    const {text,status:actual} = run(root,pin);
    assert.equal(actual,status);
    const data=JSON.parse(text);
    assert.deepEqual(data.reports,input.map(x=>inspectOutcome(...x)));
    assert.equal(data.authority.mergeAuthorized,false);
    assert.equal(data.authority.acceptanceAuthorized,false);
    assert.equal(data.firstFindingMs===null,status!==1);
    const auto=run(root,pin,'--mode','auto','--format','text');
    assert.equal(auto.status,status);
    assert.match(auto.text,/rules · NO_CALIBRATION/u);
    const disabled=JSON.parse(run(root,pin,'--mode','apple').text);
    assert.equal(disabled.selection.fallback,'NOT_INSTALLED_OR_CHANGED');
    assert.deepEqual(disabled.reports,data.reports);
    assert.equal(run(root,pin,'--mode','hosted').status,2);
    assert.equal(run(root,digest('other')).status,2);
  }
});

test('altered plan, delivery, revision, scope, signed trust, changed file, and substitution are refused',async t=>{
  const original=suite(true)[0].inputs;
  for(const change of [
    ([d])=>{d.tasks[0].headSha='a'.repeat(40);},
    ([d])=>{d.issueRevision='a'.repeat(64);},
    ([d])=>{d.planDigest='b'.repeat(64);},
    ([d])=>{d.policySha='a'.repeat(40);},
    ([,p])=>{p.checks[0].effect.limit=3;},
    ([,p])=>{p.effectPolicy.trust='signed';},
    ([,,,a])=>{a.binding.targetId='other';},
    ([,,,a])=>{a.binding.revision='a'.repeat(40);},
  ]){
    const root=fresh(t),inputs=structuredClone(original);
    change(inputs[1]);
    const pin=bundle(root,inputs,false);
    await assert.rejects(verifyLocal(root,pin,{env:{}}));
  }
  const root=fresh(t),pin=bundle(root,original,false);
  await assert.rejects(verifyLocal(root,pin,{env:{CHANGEPLANE_RUNTIME_TRUST_FILE:'required'}}),{code:'RUNTIME_SIGNATURE_INVALID'});
  writeFileSync(join(root,'0','delivery.json'),'private-marker');
  assert.equal(JSON.parse(run(root,pin).text).code,'EVIDENCE_CHANGED');
});

test('advisory attempt faults and interrupted private state',async t=>{
  const rows=await faults(fresh(t));
  assert.equal(rows.length,17);
  for(const row of rows) assert.equal(row.actual,row.expected,row.name);
});

test('bounded auto policy requires compatible development evidence, including slow calls',async t=>{
  const peer=mock('schema');
  const profile={schema:1,helperHash:peer.hash,inline:{selectionMs:[10,11,9],scanMs:[100,90,89]}};
  assert.equal(route('auto',true,profile,peer.hash),'NO_CALIBRATION');
  assert.equal(route('auto',false,profile,digest('update')),'NO_CALIBRATION');
  assert.equal(route('auto',false,profile,peer.hash),'WITHIN_BUDGET');
  const inputs=suite(true)[0].inputs;
  const root=fresh(t),pin=bundle(root,inputs,false);
  const env={CHANGEPLANE_LOCAL_STATE:fresh(t)};
  const result=await verifyLocal(root,pin,{env,profile,peer,mode:'auto'});
  assert.equal(result.selection.fallback,'INVALID_RESPONSE');
  assert.deepEqual(result.reports,inputs.map(x=>inspectOutcome(...x)));
  profile.inline.selectionMs.push(limits.timeoutMs);
  assert.equal(route('auto',false,profile,peer.hash),'RULES_CHEAPER');
  profile.inline.selectionMs=[1,1];
  assert.equal(route('auto',false,profile,peer.hash),'NO_CALIBRATION');
});

test('kill and restart a local controller after claim without renewing its budget',async t=>{
  const state=fresh(t),key=digest('one-request');
  const fixture = new URL('./local-advisor.js',import.meta.url).href;
  const code = 'import {once} from '+JSON.stringify(fixture)+';await once(process.argv[1],process.argv[2],async()=>process.kill(process.pid,"SIGKILL"))';
  const result=spawnSync(process.execPath,['--input-type=module','-e',code,state,key],{env:{},timeout:5000});
  assert.equal(result.signal,'SIGKILL');
  const after=spawnSync(process.execPath,['--input-type=module','-e',code+'.catch(e=>console.log(e.code))',state,key],{env:{},encoding:'utf8',timeout:5000});
  assert.equal(after.stdout.trim(),'SESSION_BUSY');
  assert.equal(readFileSync(join(state,key+'.started'),'utf8'),'1\n');
});

test('synthetic money examples, shared capacity, precision and rejected input',()=>{
  const cases=scenarios();
  assert.equal(cases.length,7);
  for (const c of cases) assert.deepEqual(c.actual,c.expected);
  const jobs=[{sku:'x',runId:'a',seconds:61},{sku:'y',runId:'b',seconds:2}];
  const rate={quota:2,shared:1,perMinute:7,discountBps:5000};
  const bills={jobs,rates:{x:rate,y:{...rate,shared:2}},api:0,machine:0,fixed:4,energy:1,maintenance:0};
  assert.equal(invoice(bills).net,13);
  for (const bad of [{jobs:jobs.concat(jobs)},{fixed:-1},{maintenance:undefined},{energy:0.5},
    {energy:Number.MAX_SAFE_INTEGER},{jobs:[{...jobs[0],seconds:-1}]}]) assert.throws(()=>invoice({...bills,...bad}));
  assert.deepEqual(perCorrect(100,10,5),{started:10,correct:5,micros:20});
  assert.throws(()=>perCorrect(0,1,2));
});
