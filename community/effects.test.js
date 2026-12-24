import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { effectToken } from './effects.js';
import { readIncident } from './incident.js';
import { openRollout, readMonitor, observeCorrection, observeRestoration } from './monitor.js';
import { inspectOutcome, prepareOutcome } from './outcome.js';
import { runRollbackDrill } from './rollback-drill.js';
import { deliveryDigest } from './team.js';
import { binding, fixture, opaque, signedFixture, split } from '../examples/factory-retry/effect-fixtures.mjs';
import { exercise } from '../examples/factory-retry/effect-exercise.mjs';

const rejected = { code: 'OUTCOME_EFFECT_INVALID' };
function rebind([d,p,b,a]) {
  d.digest = p.deliveryDigest = deliveryDigest(d);
  b.binding = binding(d,p,p.baseline);
  a.binding = binding(d,p,d.baseSha);
  return [d,p,b,a];
}
function signed(t, inputs) {
  const root = mkdtempSync(join(tmpdir(), 'changeplane-effects-test-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const { directory, trustFile } = signedFixture(root, inputs);
  return [directory,inputs[0].repository,trustFile];
}

test('synthetic result inventories meet every expected scenario and paired regression target', async () => {
  const result = await exercise();
  assert.equal(result.ids,36);
  assert.equal(result.focalJobs,200);
  assert.ok(result.scenarios >= 86);
  assert.deepEqual(result.pairs.map(p => [p.type,p.normal,p.faulty]), ['A','P','C','D','T'].map(t => [t,20,20]));
  assert.deepEqual(result.scores,{ missed:0, falseAlerts:0, incomplete:0, insufficientReportedClean:0 });
  assert.equal(/private-marker|@example\.invalid|privateKey|traceId|"signature":/u.test(JSON.stringify(result)), false);
});

test('operator tokens use explicit domains and structured scope boundaries', () => {
  const secret = Buffer.alloc(32,1);
  const sample = effectToken(secret,'intent','account','message');
  assert.equal(sample,effectToken(secret,'intent','account','message'));
  assert.notEqual(sample,effectToken(secret,'attempt','account','message'));
  assert.notEqual(sample,effectToken(secret,'intent','accountmessage'));
  assert.notEqual(sample,effectToken(Buffer.alloc(32,2),'intent','account','message'));
  assert.throws(() => effectToken(Buffer.alloc(4),'attempt','x'), rejected);
  assert.throws(() => effectToken(secret,'attempt',''), rejected);
});

test('valid zero requires independent, complete finality and never follows from an ACK', () => {
  for (const change of [
    (s,w) => { w.dropped = 1; }, (s,w) => { w.closed = false; },
    s => { s.observations.complete = false; }, s => { s.observations = null; },
    s => { s.observations.rows.shift(); }, s => { s.intents = null; },
  ]) {
    const inputs = fixture('P',{ fault:'zero' });
    const w = inputs[3].windows[0];
    change(w.streams[0],w);
    assert.equal(inspectOutcome(...inputs).decision,'INCOMPLETE');
  }
  const sample = fixture('T',{ fault:'duplicate' });
  sample[3].windows[0].dropped = 1;
  assert.equal(inspectOutcome(...sample).decision,'INVESTIGATE');
  assert.deepEqual(inspectOutcome(...sample).checks[0].gaps,['CANDIDATE_SENSOR_DROPS']);
});

test('a copied observation is distinct from a second result and a conflicting receipt is rejected', () => {
  const sample = fixture('P');
  const destination = sample[3].windows[0].streams[0].observations;
  destination.rows.push({ ...destination.rows[0], id:opaque('resampled',1) });
  destination.count++;
  assert.equal(inspectOutcome(...sample).checks[0].candidate.results,20);
  const receipt = fixture('D');
  const results = receipt[3].windows[0].streams[0].observations;
  results.rows.push({ ...results.rows[0], id:opaque('resampled',1), value:opaque('other',1) });
  results.count++;
  assert.throws(() => inspectOutcome(...receipt), rejected);
});

test('a known baseline problem is reported separately from a repaired candidate', () => {
  const sample = fixture('P');
  const rows = sample[2].windows[0].streams[0].observations;
  rows.rows.push({ ...rows.rows[0], id:opaque('other',1), value:opaque('extra',2) });
  rows.count++;
  const report = inspectOutcome(...sample);
  assert.equal(report.decision,'NO_SIGNAL_OBSERVED');
  assert.equal(report.checks[0].baseline.violations,1);
  assert.equal(report.checks[0].candidate.violations,0);
});

test('only a ready delivery with a coherent PR identity and an explicitly selected policy can be measured', () => {
  const sample = fixture('C');
  sample[0].readyForAcceptance = false;
  assert.throws(() => inspectOutcome(...sample), { code:'OUTCOME_DELIVERY_INVALID' });
  sample[0].readyForAcceptance = true;
  sample[0].tasks[1].pullRequest = sample[0].tasks[0].pullRequest;
  assert.throws(() => inspectOutcome(...rebind(sample)), { code:'OUTCOME_DELIVERY_INVALID' });
  for (const mutate of [
    p => { delete p.effectPolicy; }, p => { delete p.checks[0].effect; },
    p => { p.checks[0].maxP95Ms = 900; }, p => { p.checks[0].effect.limit = 0; },
    p => { p.checks[0].effect.scopes = []; }, p => { p.checks[0].effect.kind = 'unknown'; },
    p => { p.effectPolicy.candidate.startMs--; }, p => { p.effectPolicy.trust = 'unknown'; },
  ]) {
    const s = fixture('T');
    mutate(s[1]);
    assert.throws(() => inspectOutcome(...s), { code:'OUTCOME_RULE_INVALID' });
  }
});

test('limits are configurable and changing a caller plan after prepare cannot change the selected rules', () => {
  const [d,p,b,a] = fixture('A',{ fault:'burst',children:3, delay:1001 });
  p.checks[0].effect.limit = 3;
  p.checks[1].effect.maxMs = 1001;
  rebind([d,p,b,a]);
  const reader = prepareOutcome(d,p,b);
  p.checks[0].effect.limit = 1;
  assert.equal(reader.observe(a).decision,'NO_SIGNAL_OBSERVED');
  assert.throws(() => reader.observe(a,undefined,d.tasks[0].headSha), rejected);
  assert.throws(() => inspectOutcome(d,p,b,a), rejected);
});

test('24 windows, 64 approved scopes and 40 criteria are hard bounds', () => {
  const inputs = fixture('T');
  const [d,p,b,a] = inputs;
  for (const sample of [b,a]) {
    const [w] = sample.windows;
    const end = w.endMs;
    w.endMs -= 23;
    for (let i = 23; i > 0; i--) {
      const part = structuredClone(w);
      part.startMs = end-i;
      part.endMs = end-i+1;
      for (const source of ['intents','attempts','observations']) {
        part.streams[0][source] = { complete:true, count:0, rows:[] };
      }
      sample.windows.push(part);
    }
  }
  const scopes = p.checks[0].effect.scopes;
  for (let i = 1; i < 64; i++) scopes.push(opaque('scope',i));
  assert.equal(inspectOutcome(...rebind(inputs)).decision,'NO_SIGNAL_OBSERVED');
  scopes.push(opaque('scope',65));
  assert.throws(() => inspectOutcome(...rebind(inputs)), { code:'OUTCOME_RULE_INVALID' });
  p.checks[0].effect.scopes = scopes.slice(0,1);
  for (let i = 1; i < 41; i++) {
    const task = 'other-' + i;
    if (i % 20 === 0) {
      d.tasks.push({ ...d.tasks[0], task, pullRequest:100+i, acceptanceCriteria:['Measure a result.'] });
    } else {
      d.tasks.at(-1).acceptanceCriteria.push('Another measurable result.');
    }
    p.checks.push({ ...p.checks[0], task:d.tasks.at(-1).task, criterion:i%20, operation:task });
    if (i === 39) assert.equal(inspectOutcome(...rebind(inputs)).coverage.total,40);
  }
  assert.throws(() => inspectOutcome(...rebind(inputs)), { code:'OUTCOME_RULE_INVALID' });
});

test('a signed identity collision across time slices is handed off without authorizing rollback or corrections', t => {
  const inputs = fixture('D',{ signed:true, fault:'collision',endMs:Date.now()-500 });
  // Move one whole event and its receipts into the second slice.
  const stream = inputs[3].windows[0].streams[0];
  const intent = stream.intents.rows[1].id;
  const attempts = new Set(stream.attempts.rows.filter(row => row.intent === intent).map(r => r.id));
  for (const source of ['intents','attempts','observations']) {
    for (const row of stream[source].rows) {
      if (row.id === intent || row.intent === intent || attempts.has(row.attempt)) row.atMs += 8100;
    }
  }
  split(inputs[3]);
  const args = signed(t,inputs);
  const original = openRollout(...args);
  const [dir,repo,trust] = args;
  assert.deepEqual(readMonitor(...args),original.report);
  assert.equal(original.report.latestChecks[0].candidate.violations,2);
  assert.equal(original.report.alerts[0].signal,'DELIVERY_ID_REUSED');
  assert.equal(readIncident(dir,undefined,repo,trust).decision,'HANDOFF_READY');
  assert.equal(runRollbackDrill(dir,undefined,trust).decision,'HOLD');
  assert.throws(() => observeCorrection(dir,original,'x'), { code:'OUTCOME_RULE_INVALID' });
  assert.throws(() => observeRestoration(dir,original,'x',{}), { code:'OUTCOME_RULE_INVALID' });
});

test('signed windows reject wrong deployment, gaps and policy substitution', t => {
  const sample = fixture('P',{ signed:true, endMs:Date.now()-500 });
  split(sample[3]);
  sample[3].windows.pop();
  const args = signed(t,sample);
  assert.equal(readMonitor(...args).decision,'INCOMPLETE');
  const checks = join(args[0],'checks.json');
  const data = JSON.parse(readFileSync(checks));
  data.checks[0].effect.limit = 2;
  writeFileSync(checks,JSON.stringify(data));
  assert.throws(() => readMonitor(...args), { code:'RUNTIME_SIGNATURE_INVALID' });
  const revised = fixture('P',{ signed:true, endMs:Date.now()-500 });
  revised[3].binding.revision = 'f'.repeat(40);
  assert.throws(() => readMonitor(...signed(t,revised)), rejected);
});
