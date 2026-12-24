import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { signedExercise } from '../examples/factory-retry/signed-operations.mjs';
import { createRuntimeSensor } from './runtime-sensor.js';
import { inventoryBytes } from './runtime-trust.js';
import { readMonitor, followMonitor, openRollout, observeCorrection } from './monitor.js';
import { readIncident } from './incident.js';
import { runRollbackDrill } from './rollback-drill.js';
import { callAssessmentTool } from './mcp.js';
import { inspectOutcome, validateLimits } from './outcome.js';
import { compareRollout, measureOperations } from './rollout.js';

const json = path => JSON.parse(readFileSync(path));
const publish = (file, value) => {
  const body = JSON.stringify(value);
  writeFileSync(file + '.next', body);
  renameSync(file + '.next', file);
  return createHash('sha256').update(body).digest('hex');
};
const invalid = { code: 'RUNTIME_SIGNATURE_INVALID' };
const expired = { code: 'RUNTIME_SIGNATURE_EXPIRED' };

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'changeplane-pinned-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const keys = generateKeyPairSync('ed25519');
  const f = await signedExercise(root, keys);
  const { directory, trustFile, rulesDigest, policy } = f;
  const file = join(directory, 'deployment.json');
  const envelope = (record, role = 'rollout', issuedAtMs = Date.now()) => {
    const bytes = inventoryBytes({ role, epoch: policy.epoch, rulesDigest, record, issuedAtMs });
    return { record, issuedAtMs, signature: sign(null, bytes, keys.privateKey).toString('base64url') };
  };
  const read = () => readMonitor(directory, 'example/retry', trustFile);
  const cli = (...args) => spawnSync(process.execPath, ['bin/changeplane.js', ...args], {
    env: { PATH: process.env.PATH, CHANGEPLANE_RUNTIME_TRUST_FILE: trustFile }, encoding: 'utf8' });
  return { ...f, file, read, cli, envelope };
}

test('signed issue windows expose a slow outlier, silent exceptions and a flag regression hidden by aggregate metrics', async t => {
  const { read, cli, directory, fix, health, trustFile } = await setup(t);
  const report = read(), [check] = report.latestChecks;
  assert.equal(report.provenance.producerVerified, true);
  assert.equal(report.authority.rollbackAuthorized, false);
  assert.equal(check.candidate.p95Ms, 5);
  assert.equal(check.candidate.p99Ms, 5);
  assert.equal(check.candidate.p100Ms, 250);
  assert.equal(check.candidate.errorFraction, 0.01);
  assert.equal(check.candidate.flag.on.errorFraction, 0.05);
  assert.equal(check.candidate.flag.off.errorFraction, 0);
  assert.deepEqual(check.candidate.exceptionGroups, [{ type: 'TypeError', affected: 5, onSuccessfulSpans: 4 }]);
  assert.deepEqual(check.newExceptions, ['TypeError']);
  assert.ok(!check.signals.includes('ERROR_RATE_INCREASE'));
  for (const signal of ['LATENCY_SLO_EXCEEDED', 'DIRECT_CALL_LIMIT_EXCEEDED', 'FLAG_ON_ERROR_RATE_INCREASE', 'NEW_EXCEPTION_GROUP']) {
    assert.ok(check.signals.includes(signal));
    assert.equal(report.alerts.filter(item => item.signal === signal).length, 1);
  }
  const incident = readIncident(directory, fix, undefined, trustFile);
  assert.equal(incident.decision, 'CORRECTION_OBSERVED');
  assert.equal(incident.correction.provenance.producerVerified, true);
  assert.equal(incident.handoffs[0].observations[0].newExceptions[0], 'TypeError');
  assert.equal(incident.handoffs[0].observations[0].candidate.flag.on.spans, 20);
  assert.equal(runRollbackDrill(directory, health, trustFile).health, 'HEALTH_RECOVERED');
  assert.doesNotMatch(JSON.stringify(incident), /private-marker|traceId|spanId|publicKey|privateKey|signature"|exception.message/);
  const result = cli('monitor', directory);
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout), report);
  assert.match(cli('incident', directory, '--format', 'text').stdout, /Verified inventory[\s\S]*p100 250[\s\S]*ON 1\/20[\s\S]*TypeError/);
  const config = { CHANGEPLANE_REPOSITORY: 'example/retry', CHANGEPLANE_ENABLE_MONITOR: '1', CHANGEPLANE_ENABLE_INCIDENT: '1',
    CHANGEPLANE_MONITOR_DIR: directory, CHANGEPLANE_CORRECTION_DIR: fix, CHANGEPLANE_RUNTIME_TRUST_FILE: trustFile };
  assert.deepEqual(await callAssessmentTool('changeplane_incident', {}, config), incident);
  await assert.rejects(callAssessmentTool('changeplane_monitor', { trustFile: 'other' }, config), { code: 'INPUT_INVALID' });
  await assert.rejects(callAssessmentTool('changeplane_monitor', {}, { ...config, CHANGEPLANE_RUNTIME_TRUST_FILE: 'relative' }), invalid);
});

test('a signer cannot cross operator scope, generation, artifact, epoch, minimum sequence or key pins', async t => {
  const { policy, trustFile, directory, read } = await setup(t);
  for (const change of [
    p => p.epoch++, p => p.repositoryId++, p => { p.service = 'other'; }, p => { p.environment = 'other'; },
    p => { p.targetId = 'other'; }, p => p.subjects.rollout.deployment.generation++,
    p => { p.subjects.rollout.deployment.artifactSha256 = '1'.repeat(64); },
    p => { p.subjects.rollout.minimumWindows = 3; }, p => { p.secret = 'private-marker'; },
    p => { p.publicKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x; },
  ]) {
    const modified = structuredClone(policy);
    change(modified);
    publish(trustFile, modified);
    assert.throws(read, invalid);
  }
  const inside = join(directory, 'pin.json');
  publish(inside, policy);
  assert.throws(() => readMonitor(directory, undefined, inside), invalid);
});

test('an independently pinned prefix survives restart and rejects a re-signed fork with the same number of windows', async t => {
  const { record, file, envelope, policy, trustFile, read } = await setup(t);
  const first = { ...record, windows: record.windows.slice(0, 1) };
  publish(file, envelope(first));
  policy.subjects.rollout.prefixDigest = read().binding.inventoryDigest;
  publish(trustFile, policy);
  assert.equal(read().windows.length, 1);
  publish(file, envelope(record));
  assert.equal(read().windows.length, 2);
  const fork = structuredClone(record);
  fork.windows[0].trafficPercent = 15;
  publish(file, envelope(fork));
  assert.throws(read, invalid);
  publish(file, envelope({ ...first, windows: [] }));
  assert.throws(read, invalid);
});

test('follow-up measurement must revalidate the original incident and producer pins', async t => {
  const { record, file, envelope, fix, directory, policy, trustFile } = await setup(t);
  const original = openRollout(directory, undefined, trustFile);
  const incident = readIncident(directory, undefined, undefined, trustFile);
  const observe = () => observeCorrection(fix, original, incident.incidentDigest);
  const digest = original.report.binding.inventoryDigest;
  policy.subjects.rollout.prefixDigest = digest;
  policy.subjects.rollout.minimumWindows = 2;
  publish(trustFile, policy);
  assert.equal(observe().decision, 'NO_SIGNAL_OBSERVED');
  delete policy.subjects.rollout;
  publish(trustFile, policy);
  assert.throws(observe, invalid);
  publish(file, envelope({ ...record, windows: record.windows.slice(0, 1) }));
  assert.throws(observe, { code: 'EVIDENCE_CHANGED' });
});

test('unsigned downgrade, wrong roles, altered evidence, expired and future copies fail before use', async t => {
  const { record, directory, fix, read, cli, file, envelope, policy, trustFile } = await setup(t);
  assert.throws(() => readMonitor(directory), invalid);
  const signed = json(file);
  for (const value of [record, { ...signed, extra: true }, { ...signed, signature: 'x'.repeat(86) },
    { ...signed, record: { ...record, owners: { web: 'private-marker' } } }, envelope(record, 'restoration')]) {
    publish(file, value);
    assert.throws(read, invalid);
  }
  const failure = cli('monitor', directory);
  assert.equal(failure.status, 2);
  assert.doesNotMatch(failure.stderr, /private-marker|changeplane-pinned-|[A-Za-z0-9_-]{86}/);
  for (const time of [Date.now() + 60_000, record.windows.at(-1).endMs - 1]) {
    publish(file, envelope(record, 'rollout', time));
    assert.throws(read, expired);
  }
  publish(file, signed);
  publish(trustFile, { ...policy, maxAgeSeconds: 10 });
  assert.throws(read, expired);
  publish(trustFile, policy);
  const correction = join(fix, 'deployment.json');
  publish(correction, json(correction).record);
  assert.throws(() => readIncident(directory, fix, undefined, trustFile), invalid);
  const checks = join(directory, 'checks.json'), plan = json(checks);
  plan.checks[0].latencySlo.maxMs++;
  publish(checks, plan);
  assert.throws(read, invalid);
});

test('even a newly signed export for the right SHA must identify the pinned artifact and generation', async t => {
  const { record, directory, read, file, envelope } = await setup(t);
  const path = join(directory, '1.json'), sample = json(path);
  for (const key of ['changeplane.deployment.id', 'changeplane.deployment.generation', 'changeplane.artifact.sha256']) {
    const modified = structuredClone(sample);
    modified.export.resourceSpans[0].resource.attributes.find(item => item.key === key).value.stringValue = 'other';
    record.windows[0].sha256 = publish(path, modified);
    publish(file, envelope(record));
    assert.throws(read, { code: 'MONITOR_DEPLOYMENT_INVALID' });
  }
  publish(path, sample);
  assert.throws(read, { code: 'EVIDENCE_CHANGED' });
});

test('a signed follow session refuses an unsigned append and verifies reissued inventory on every new window', async t => {
  const { file, record, envelope, directory, trustFile } = await setup(t);
  const initial = { ...record, windows: record.windows.slice(0, 1) };
  publish(file, envelope(initial));
  const counts = [];
  await followMonitor(directory, 1, report => {
    counts.push(report.windows.length);
    if (report.windows.length === 1) publish(file, envelope(record));
  }, trustFile);
  assert.deepEqual(counts, [1, 2]);
  publish(file, envelope(initial));
  await assert.rejects(followMonitor(directory, 1, () => publish(file, record), trustFile), invalid);
});

test('sensor ignores object payloads, bounds context and keeps async flag assignments separate', async () => {
  const sensor = createRuntimeSensor({ service: 'api', environment: 'test', revision: 'a'.repeat(40) });
  const hostile = new Proxy({}, { get() { throw new Error('private-marker'); }, getPrototypeOf() { throw new Error('private-marker'); } });
  assert.equal(sensor.recordException(hostile), false);
  assert.equal(sensor.markFailed(), false);
  await Promise.all([true, false].map(enabled => sensor.observe('lookup', async () => {
    await Promise.resolve();
    assert.equal(sensor.recordFlag('fast', enabled), true);
    if (enabled) {
      assert.equal(sensor.recordFlag('fast', false), false);
      for (let i = 0; i < 5; i++) sensor.recordException(hostile);
    } else sensor.markFailed();
  })));
  const batch = sensor.drain(), spans = batch.export.resourceSpans[0].scopeSpans[0].spans;
  const on = spans.find(item => item.attributes[0].value.boolValue);
  assert.equal(on.events.length, 4);
  assert.equal(on.droppedEventsCount, 1);
  assert.equal(on.droppedAttributesCount, 1);
  assert.equal(on.events[0].attributes[0].value.stringValue, 'Other');
  assert.equal(on.status.code, 1);
  assert.equal(spans.find(item => item !== on).status.code, 2);
  assert.doesNotMatch(JSON.stringify(batch), /private-marker/);
});

test('unknown labels stay private, missing cohorts and event loss remain gaps and invalid SLO rules fail', async t => {
  const { directory } = await setup(t);
  const load = file => json(join(directory, file));
  const delivery = load('delivery.json'), plan = load('checks.json'), before = load('before.json'), after = load('1.json');
  const parents = after.export.resourceSpans[0].scopeSpans[0].spans.filter(span => span.name === 'search.retry');
  for (const parent of parents) {
    for (const event of parent.events ?? []) event.attributes[0].value.stringValue = 'private-marker';
  }
  parents[0].attributes = [];
  parents[0].droppedEventsCount = 1;
  const report = inspectOutcome(delivery, plan, before, after);
  assert.doesNotMatch(JSON.stringify(report), /private-marker/);
  assert.equal(report.checks[0].newExceptions[0], 'Other');
  for (const gap of ['CANDIDATE_EXCEPTION_EVENTS_DROPPED', 'FLAG_ASSIGNMENTS_INCOMPLETE', 'FLAG_ON_SAMPLES_MISSING']) {
    assert.ok(report.checks[0].gaps.includes(gap));
  }
  parents[1].attributes.push(parents[1].attributes[0]);
  assert.throws(() => inspectOutcome(delivery, plan, before, after), { code: 'INPUT_INVALID' });
  for (const invalid of [{ flag: '../other' }, { latencySlo: { percentile: 80, maxMs: 2 } },
    { latencySlo: { percentile: 99, maxMs: 0 } }, { maxP95Ms: 5, latencySlo: { percentile: 95, maxMs: 6 } }]) {
    assert.throws(() => validateLimits('op', invalid), { code: 'OUTCOME_RULE_INVALID' });
  }
});

test('only a directly linked child failure is attributed to the watched parent, even when a fallback succeeds', async t => {
  const { directory } = await setup(t);
  const load = file => json(join(directory, file));
  const before = load('before.json'), after = structuredClone(before);
  const delivery = load('delivery.json'), plan = load('checks.json');
  const resource = after.export.resourceSpans[0];
  resource.resource.attributes.find(item => item.key === 'service.version').value.stringValue = delivery.baseSha;
  const children = resource.scopeSpans[0].spans.filter(span => span.name === 'search.request');
  for (const child of children.slice(0, 5)) {
    child.status.code = 2;
    child.events = [{ name: 'exception', attributes: [{ key: 'exception.type', value: { stringValue: 'RangeError' } }] }];
  }
  const [check] = inspectOutcome(delivery, plan, before, after).checks;
  assert.equal(check.candidate.errors, 0);
  assert.equal(check.candidate.child.failuresUnderSuccessfulParents, 5);
  assert.deepEqual(check.newChildExceptions, ['RangeError']);
  assert.deepEqual(check.signals, ['CHILD_ERROR_RATE_INCREASE', 'CHILD_NEW_EXCEPTION_GROUP']);
  children[0].parentSpanId = 'f'.repeat(16);
  const [incomplete] = inspectOutcome(delivery, plan, before, after).checks;
  assert.equal(incomplete.candidate.child.errors, 4);
  assert.deepEqual(incomplete.gaps, ['CANDIDATE_CHILD_LINKS_MISSING']);
});

test('at the sensor capacity work still runs, data stays bounded and percentile comparisons retain the outlier', async () => {
  const selection = { service: 'api', environment: 'local', operation: 'lookup', baseline: '1'.repeat(40), candidate: '2'.repeat(40) };
  const sensor = createRuntimeSensor({ ...selection, revision: selection.baseline, capacity: 10_000 });
  let calls = 0;
  for (let i = 0; i < 10_001; i++) await sensor.observe(selection.operation, () => ++calls);
  const batch = sensor.drain();
  assert.equal(calls, 10_001);
  assert.equal(batch.droppedOperations, 1);
  const [sample] = measureOperations({ ...selection, revision: selection.baseline }, [selection], batch.export);
  assert.equal(sample.spans, 10_000);
  const after = structuredClone(batch.export);
  after.resourceSpans[0].resource.attributes.find(item => item.key === 'service.version').value.stringValue = selection.candidate;
  const spans = after.resourceSpans[0].scopeSpans[0].spans;
  spans[0].endTimeUnixNano = String(BigInt(spans[0].startTimeUnixNano) + 10_000_000_000n);
  assert.ok(compareRollout(selection, batch.export, after).candidate.p100Ms >= 10_000);
  spans.push({ ...spans[0], traceId: 'f'.repeat(32), spanId: 'f'.repeat(16) });
  assert.throws(() => compareRollout(selection, batch.export, after), { code: 'INPUT_INVALID' });
});
