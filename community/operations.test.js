import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExercise } from '../examples/factory-retry/operations.mjs';
import { canonical } from './core.js';
import { readMonitor, followMonitor } from './monitor.js';
import { readIncident } from './incident.js';
import { runRollbackDrill, simulatedWriter, reconcileDrill } from './rollback-drill.js';
import { assessRollbackIntent } from './rollback-intent.js';
import { callAssessmentTool } from './mcp.js';

const read = (dir, file) => JSON.parse(readFileSync(join(dir, file)));
const write = (dir, file, data) => {
  const bytes = JSON.stringify(data);
  writeFileSync(join(dir, file), bytes);
  return createHash('sha256').update(bytes).digest('hex');
};
const publish = (dir, record) => {
  write(dir, 'next.json', record);
  renameSync(join(dir, 'next.json'), join(dir, 'deployment.json'));
};
const cli = (...args) => spawnSync(process.execPath, ['bin/changeplane.js', ...args], { encoding: 'utf8' });
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'changeplane-rollout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return createExercise(root);
}
function alterSample(directory, record, index, edit) {
  const file = (index + 1) + '.json';
  const sample = read(directory, file);
  const resource = sample.resourceSpans[0];
  edit(resource.scopeSpans[0].spans, resource.resource.attributes);
  record.windows[index].sha256 = write(directory, file, sample);
  publish(directory, record);
}
const coalesce = spans => {
  const seen = new Set();
  for (const span of [...spans]) {
    if (span.name !== 'search.request') continue;
    if (seen.has(span.traceId)) spans.splice(spans.indexOf(span), 1);
    seen.add(span.traceId);
  }
};

test('offline exercise groups repeated failures, retains the first alert and rechecks the same rules on a new artifact', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network'); });
  const { directory, fix, record, correctionRecord } = await fixture(t);
  const report = readMonitor(directory);
  assert.equal(report.decision, 'INVESTIGATE');
  assert.equal(report.binding.deployment.artifactSha256, record.candidate.artifactSha256);
  assert.equal(report.windows.length, 2);
  assert.equal(report.latestChecks[0].candidate.directCalls.parentsOverLimit, 20);
  assert.deepEqual(report.alerts, [{ window: 1, task: 'web', criterion: 0, operation: 'search.retry',
    pullRequest: 4, signal: 'DIRECT_CALL_LIMIT_EXCEEDED' }]);
  const incident = readIncident(directory);
  assert.equal(incident.decision, 'HANDOFF_READY');
  assert.equal(incident.handoffs[0].owner, 'web-team');
  assert.equal(incident.handoffs[0].observations.length, 2);
  assert.equal(incident.handoffs[0].headSha, record.candidate.gitSha);
  assert.match(incident.handoffs[0].reproduce[0], /search.request/);
  const result = readIncident(directory, fix);
  assert.equal(result.decision, 'CORRECTION_OBSERVED');
  assert.equal(result.correction.pullRequest, 5);
  assert.equal(result.correction.binding.candidate, correctionRecord.candidate.gitSha);
  assert.equal(result.correction.binding.rulesDigest, report.binding.rulesDigest);
  assert.equal(result.correction.latestChecks[0].candidate.directCalls.maximum, 1);
  assert.equal(result.authority.acceptanceAuthorized, false);
  assert.equal(result.authority.sourceWriteAuthorized, false);
  assert.equal(result.authority.agentLaunched, false);
  assert.doesNotMatch(JSON.stringify(result), /traceId|spanId|Two pending retries|example\/retry/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('monitor waits for a first window, tracks partial traffic, preserves history and holds a drill after a quiet latest window', async t => {
  const { directory, record } = await fixture(t);
  publish(directory, { ...record, windows: [] });
  assert.equal(readMonitor(directory).decision, 'AWAITING_SAMPLES');
  assert.equal(readIncident(directory).decision, 'INCOMPLETE');
  publish(directory, { ...record, windows: record.windows.slice(0, 1) });
  assert.deepEqual(readMonitor(directory).gaps, ['PARTIAL_TRAFFIC']);
  assert.equal(runRollbackDrill(directory).reason, 'INSUFFICIENT_HEALTH_EVIDENCE');
  alterSample(directory, record, 1, coalesce);
  const later = readMonitor(directory);
  assert.equal(later.decision, 'INVESTIGATE');
  assert.equal(later.windows[1].decision, 'NO_SIGNAL_OBSERVED');
  assert.equal(runRollbackDrill(directory).reason, 'NO_CURRENT_SIGNAL');
  alterSample(directory, record, 0, coalesce);
  assert.equal(readMonitor(directory).decision, 'NO_SIGNAL_OBSERVED');
  assert.equal(readIncident(directory).decision, 'NO_INCIDENT_OBSERVED');
  assert.throws(() => readIncident(directory, directory), { code: 'MONITOR_CORRECTION_INVALID' });
  record.windows.length = 1;
  publish(directory, record);
  assert.equal(readMonitor(directory).decision, 'INCOMPLETE');
});

test('inventory pins the issue delivery, exact candidate, artifact identities, non-overlapping windows and raw export checksums', async t => {
  const { directory, record } = await fixture(t);
  for (const change of [
    r => { r.deliveryDigest = '0'.repeat(64); }, r => { r.candidate.gitSha = '1'.repeat(40); },
    r => { r.candidate.generation = r.baseline.generation; }, r => { r.candidate.id = r.baseline.id; },
    r => { r.candidate.artifactSha256 = r.baseline.artifactSha256; }, r => { r.repositoryId++; },
    r => { r.environment = 'other'; }, r => { r.owners.unrelated = 'team'; }, r => { r.file = '../other.json'; },
  ]) {
    const copy = structuredClone(record);
    change(copy); publish(directory, copy);
    assert.throws(() => readMonitor(directory), { code: 'MONITOR_DEPLOYMENT_INVALID' });
  }
  for (const change of [
    r => { r.windows[0].startMs = r.candidate.activatedAtMs - 1; }, r => { r.windows[1].startMs--; },
    r => { r.windows[1].sha256 = r.windows[0].sha256; }, r => { r.windows[0].trafficPercent = 0; },
    r => { r.windows[1].endMs = Date.now() + 60_000; }, r => { r.before.endMs = r.candidate.activatedAtMs + 1; },
    r => { r.windows[0].startMs += 10; }, r => { r.windows[0].endMs = r.windows[0].startMs + 6; },
  ]) {
    const copy = structuredClone(record);
    change(copy); publish(directory, copy);
    assert.throws(() => readMonitor(directory), { code: 'MONITOR_WINDOW_INVALID' });
  }
  publish(directory, record);
  write(directory, '2.json', { secret: 'private-marker' });
  assert.throws(() => readMonitor(directory), { code: 'EVIDENCE_CHANGED' });
  const invalid = cli('monitor', directory);
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr, /private-marker|changeplane-rollout-/);
});

test('correction cannot substitute a different incident, target, old deployment or repeated PR', async t => {
  const { directory, fix, record, correctionRecord } = await fixture(t);
  for (const change of [
    r => { r.incidentDigest = '0'.repeat(64); }, r => { r.targetId = 'different'; }, r => { r.repositoryId++; },
    r => { r.candidate.generation--; }, r => { r.candidate.gitSha = record.baseline.gitSha; },
    r => { r.candidate.activatedAtMs = record.windows[1].startMs; }, r => { r.pullRequest = 4; },
    r => { r.candidate.artifactSha256 = record.candidate.artifactSha256; }, r => { r.checks = []; },
  ]) {
    const copy = structuredClone(correctionRecord);
    change(copy); publish(fix, copy);
    assert.throws(() => readIncident(directory, fix), { code: 'MONITOR_CORRECTION_INVALID' });
  }
  publish(fix, correctionRecord);
  const plan = read(directory, 'checks.json');
  plan.checks[0].maxP95Ms = 100;
  write(directory, 'checks.json', plan);
  assert.throws(() => readIncident(directory, fix), { code: 'MONITOR_CORRECTION_INVALID' });
});

test('a partial, sparse, wrong-revision or regressing corrected release never resolves the investigation', async t => {
  const { directory, fix, correctionRecord } = await fixture(t);
  const original = read(fix, '1.json');
  const reset = () => write(fix, '1.json', original);
  correctionRecord.windows[0].trafficPercent = 30;
  publish(fix, correctionRecord);
  assert.equal(readIncident(directory, fix).decision, 'INCOMPLETE');
  correctionRecord.windows[0].trafficPercent = 100;
  alterSample(fix, correctionRecord, 0, spans => { spans.length = 2; });
  assert.equal(readIncident(directory, fix).decision, 'INCOMPLETE');
  reset();
  alterSample(fix, correctionRecord, 0, (_, attrs) => { attrs.find(a => a.key === 'service.version').value.stringValue = 'f'.repeat(40); });
  assert.equal(readIncident(directory, fix).decision, 'INCOMPLETE');
  reset();
  alterSample(fix, correctionRecord, 0, spans => { spans.find(s => s.name === 'search.retry').status.code = 2; });
  const result = readIncident(directory, fix);
  assert.equal(result.decision, 'SIGNALS_REMAIN');
  assert.equal(result.correction.alerts[0].signal, 'ERROR_RATE_INCREASE');
});

test('bounded directory follow emits appended windows once and does not issue repeated alerts', async t => {
  const { directory, record } = await fixture(t);
  publish(directory, { ...record, windows: [] });
  const observed = [];
  await followMonitor(directory, 1, report => {
    observed.push([report.windows.length, report.newAlerts.length]);
    if (report.windows.length < 2) {
      publish(directory, { ...record, windows: record.windows.slice(0, report.windows.length + 1) });
    }
  });
  assert.deepEqual(observed, [[0, 0], [1, 1], [2, 0]]);
});

test('synchronous manifest replacements are reconciled before waiting for watcher delivery', async t => {
  const { directory, record } = await fixture(t);
  publish(directory, { ...record, windows: [] });
  const seen = [];
  const session = followMonitor(directory, 1, report => {
    seen.push(report.windows.length);
    if (report.windows.length === 0) publish(directory, { ...record, windows: record.windows.slice(0, 1) });
    if (report.windows.length === 1) publish(directory, record);
  });
  // No timers or filesystem watcher callbacks can run between these turns.
  await Promise.resolve();
  await Promise.resolve();
  const beforeIO = [...seen];
  await session;
  assert.deepEqual(beforeIO, [0, 1, 2]);
  assert.deepEqual(seen, beforeIO);
});

test('directory follow stops on a truncated or substituted deployment history', async t => {
  const { directory, record } = await fixture(t);
  await assert.rejects(followMonitor(directory, 1, () => publish(directory, { ...record, windows: [] })),
    { code: 'EVIDENCE_CHANGED' });
});

test('changing a reviewed limit mid-session stops follow before emitting a new window', async t => {
  const { directory, record } = await fixture(t);
  const plan = read(directory, 'checks.json');
  publish(directory, { ...record, windows: [] });
  let published = 0;
  await assert.rejects(followMonitor(directory, 1, () => {
    published++;
    plan.checks[0].maxDirectCalls.limit = 2;
    write(directory, 'checks.json', plan);
    publish(directory, record);
  }), { code: 'EVIDENCE_CHANGED' });
  assert.equal(published, 1);
});

test('CLI and fixed read-only MCP tools return the same evidence with no client paths or rollback authority', async t => {
  const { directory, fix } = await fixture(t);
  const config = { CHANGEPLANE_ENABLE_MONITOR: '1', CHANGEPLANE_ENABLE_INCIDENT: '1', CHANGEPLANE_MONITOR_DIR: directory,
    CHANGEPLANE_CORRECTION_DIR: fix, CHANGEPLANE_REPOSITORY: 'example/retry' };
  const mcp = (name, args = {}, overrides = {}) => callAssessmentTool('changeplane_' + name, args, { ...config, ...overrides });
  for (const [name, options, code] of [['monitor', [], 1], ['incident', ['--correction', fix], 0]]) {
    const result = cli(name, directory, ...options);
    assert.equal(result.status, code, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), await mcp(name));
    assert.match(cli(name, directory, ...options, '--format', 'text').stdout, /PR #4/);
    await assert.rejects(mcp(name, { directory: fix }), { code: 'INPUT_INVALID' });
    await assert.rejects(mcp(name, {}, { CHANGEPLANE_REPOSITORY: 'another/project' }), { code: 'OUTCOME_DELIVERY_INVALID' });
    await assert.rejects(mcp(name, {}, { CHANGEPLANE_MONITOR_DIR: 'relative' }), { code: 'INPUT_INVALID' });
    await assert.rejects(mcp(name, {}, { ['CHANGEPLANE_ENABLE_' + name.toUpperCase()]: '0' }), { code: 'INPUT_INVALID' });
  }
  await assert.rejects(mcp('rollback_drill'), { code: 'INPUT_INVALID' });
  assert.equal(cli('rollback-drill', directory).status, 2);
  assert.equal(cli('monitor', directory, '--follow', '3601').status, 2);
  assert.equal(cli('incident', directory).status, 1);
  const drill = cli('rollback-drill', directory, '--simulate');
  assert.equal(drill.status, 0, drill.stderr);
  const result = JSON.parse(drill.stdout);
  assert.equal(result.decision, 'DRILL_COMPLETED');
  assert.equal(result.incidentDigest, readIncident(directory).incidentDigest);
  assert.equal(result.authority.rollbackAuthorized, false);
  assert.equal(result.health, 'HEALTH_UNKNOWN');
  assert.doesNotMatch(drill.stdout, /privateKey|signature|nonce|operatorKey/);
});

test('a rollback drill separates restoration from health using a later window on the exact original artifact', async t => {
  const { directory, health, healthRecord, record } = await fixture(t);
  const result = cli('rollback-drill', directory, '--simulate', '--health', health);
  assert.equal(result.status, 0, result.stderr);
  const drill = JSON.parse(result.stdout);
  assert.equal(drill.health, 'HEALTH_RECOVERED');
  assert.equal(drill.measurement.binding.candidate, record.baseline.gitSha);
  assert.equal(drill.measurement.latestChecks[0].candidate.directCalls.maximum, 1);
  assert.equal(drill.measurement.binding.deployment.generation, record.candidate.generation + 1);
  for (const change of [
    r => { r.candidate.artifactSha256 = '0'.repeat(64); }, r => { r.candidate.generation++; },
    r => { r.candidate.activatedAtMs = record.windows.at(-1).endMs; }, r => { r.incidentDigest = 'a'.repeat(64); },
  ]) {
    const copy = structuredClone(healthRecord);
    change(copy); publish(health, copy);
    assert.throws(() => runRollbackDrill(directory, health), { code: 'MONITOR_DEPLOYMENT_INVALID' });
  }
  publish(health, { ...healthRecord, windows: [] });
  assert.equal(runRollbackDrill(directory, health).health, 'HEALTH_UNKNOWN');
  healthRecord.windows[0].trafficPercent = 5;
  publish(health, healthRecord);
  assert.equal(runRollbackDrill(directory, health).decision, 'INCOMPLETE');
  healthRecord.windows[0].trafficPercent = 100;
  alterSample(health, healthRecord, 0, spans => { spans.find(s => s.name === 'search.retry').status.code = 2; });
  const failed = runRollbackDrill(directory, health);
  assert.equal(failed.health, 'ROLLBACK_FAILED');
  assert.equal(failed.decision, 'DRILL_FAILED');
  assert.equal(failed.authority.rollbackAuthorized, false);
});

function subject({ publicKey, privateKey } = generateKeyPairSync('ed25519'), nonce = 'd'.repeat(32)) {
  const scope = { repositoryId: 9, environment: 'test', targetId: 'api' };
  const policy = { ...scope, enabled: true, halted: false, operatorKey: publicKey, epoch: 2, policySha: 'a'.repeat(40) };
  const from = { id: 'new', gitSha: 'b'.repeat(40), artifactSha256: 'b'.repeat(64) };
  const to = { id: 'old', gitSha: 'c'.repeat(40), artifactSha256: 'c'.repeat(64) };
  const grant = { ...scope, audience: 'changeplane.rollback.v1', nonce, epoch: 2, policySha: policy.policySha,
    generation: 3, from, to, evidenceDigest: 'e'.repeat(64), issuedAtMs: 1000, expiresAtMs: 3000 };
  const envelope = { grant, signature: sign(null, Buffer.from(canonical(grant)), privateKey).toString('base64url') };
  return { policy, envelope, nowMs: 1500,
    snapshot: { ...scope, generation: 3, rollbackCompatible: true, current: from, knownGood: to },
    evidence: { ...scope, generation: 3, subject: from, regression: true, digest: grant.evidenceDigest, observedAtMs: 999 } };
}

test('independent simulated writer checks the signed grant at submission and reconciles a lost reply without retrying', () => {
  for (const edit of [
    s => { s.policy.halted = true; }, s => { s.policy.enabled = false; }, s => { s.policy.epoch++; },
    s => { s.snapshot.generation++; }, s => { s.snapshot.rollbackCompatible = false; },
    s => { s.nowMs = 3000; }, s => { s.evidence.regression = false; }, s => { s.envelope.signature = 'a'.repeat(86); },
  ]) {
    const input = subject();
    const preflight = assessRollbackIntent(input);
    assert.equal(preflight.disposition, 'ELIGIBLE_FOR_CD_CHECK');
    edit(input);
    const writer = simulatedWriter();
    assert.equal(writer.submit(input).disposition, 'HOLD');
    assert.equal(writer.lookup(preflight.nonce, preflight.grantDigest).reason, 'UNKNOWN_OPERATION');
  }
  const keys = generateKeyPairSync('ed25519');
  const input = subject(keys), writer = simulatedWriter();
  const preflight = assessRollbackIntent(input);
  writer.submit(input);
  assert.equal(writer.submit(subject(keys, 'f'.repeat(32))).reason, 'OPERATION_IN_FLIGHT');
  const receipt = writer.lookup(preflight.nonce, preflight.grantDigest);
  assert.equal(receipt.disposition, 'REQUEST_ACCEPTED');
  assert.equal(receipt.generation, 4);
  assert.deepEqual(writer.submit(input), receipt);
  assert.equal(input.snapshot.generation, 4);
  input.envelope.grant.expiresAtMs++;
  assert.equal(writer.submit(input).reason, 'NONCE_CONFLICT');
  assert.equal(writer.lookup(preflight.nonce, 'other').reason, 'NONCE_CONFLICT');
  const active = { operationId: receipt.operationId, generation: receipt.generation, artifact: receipt.artifact, activatedAtMs: 5000 };
  const health = { ...active, startMs: 5000, endMs: 6000, healthy: true };
  assert.equal(reconcileDrill(receipt, { ...active, generation: 5 }, health), 'DEPLOYMENT_UNCONFIRMED');
  assert.equal(reconcileDrill(receipt, active), 'HEALTH_UNKNOWN');
  assert.equal(reconcileDrill(receipt, active, { ...health, startMs: 4000 }), 'HEALTH_UNKNOWN');
  assert.equal(reconcileDrill(receipt, active, { ...health, healthy: false }), 'ROLLBACK_FAILED');
  assert.equal(reconcileDrill(receipt, active, health), 'HEALTH_RECOVERED');
});
