import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retryExample } from '../examples/factory-retry/outcome.mjs';
import { inspectOutcome } from './outcome.js';
import { deliveryDigest } from './team.js';
import { callAssessmentTool } from './mcp.js';

const spans = document => document.resourceSpans[0].scopeSpans[0].spans;
async function fixture(fixed = true) {
  const inputs = await retryExample(fixed);
  // Hold latency constant so the tests isolate the selected behavior.
  for (const document of inputs.slice(2)) {
    for (const span of spans(document)) {
      span.startTimeUnixNano = '1';
      span.endTimeUnixNano = '5000001';
      span.status.message = 'private-marker';
    }
  }
  return inputs;
}

test('detects duplicate successful calls and binds the observation to the task PR and delivered revision', async () => {
  const inputs = await fixture(false);
  const report = inspectOutcome(...inputs);
  assert.equal(report.decision, 'INVESTIGATE');
  assert.equal(report.binding.candidate, inputs[0].baseSha);
  assert.equal(report.binding.deliveryDigest, inputs[0].digest);
  const [check] = report.checks;
  assert.equal(check.pullRequest, 4);
  assert.equal(check.headSha, inputs[0].tasks[0].headSha);
  assert.equal(check.candidate.errors, 0);
  assert.equal(check.baseline.directCalls.maximum, 1);
  assert.deepEqual(check.candidate.directCalls, { maximum: 2, parentsWithCalls: 20, parentsOverLimit: 20 });
  assert.deepEqual(check.signals, ['DIRECT_CALL_LIMIT_EXCEEDED']);
  assert.equal(report.authority.acceptanceAuthorized, false);
  assert.equal(report.authority.repairAuthorized, false);
  assert.doesNotMatch(JSON.stringify(report), /private-marker|Two pending retries|traceId|spanId|example\/retry/);
  const corrected = inspectOutcome(...await fixture());
  assert.equal(corrected.decision, 'NO_SIGNAL_OBSERVED');
  assert.notEqual(corrected.binding.deliveryDigest, report.binding.deliveryDigest);
  assert.equal(corrected.authority.acceptanceAuthorized, false);
});

test('separates absolute criterion limits from relative rollout signals and preserves unmapped work', async () => {
  const [delivery, plan, before, after] = await fixture();
  delivery.tasks.push({ ...delivery.tasks[0], task: 'api', pullRequest: 3, headSha: 'f'.repeat(40),
    acceptanceCriteria: ['Requests complete within the latency budget.'] });
  delivery.digest = plan.deliveryDigest = deliveryDigest(delivery);
  const partial = inspectOutcome(delivery, plan, before, after);
  assert.equal(partial.decision, 'INCOMPLETE');
  assert.equal(partial.unmapped[0].task, 'api');
  plan.checks.push({ task: 'api', criterion: 0, operation: 'search.request', maxErrorFraction: 0, maxP95Ms: 5 });
  assert.equal(inspectOutcome(delivery, plan, before, after).decision, 'NO_SIGNAL_OBSERVED');
  for (const document of [before, after]) spans(document)[0].status.code = 2;
  plan.checks[1].maxP95Ms = 4;
  const report = inspectOutcome(delivery, plan, before, after);
  assert.deepEqual(report.checks[1].signals, ['ERROR_LIMIT_EXCEEDED', 'LATENCY_LIMIT_EXCEEDED']);
  assert.deepEqual(report.checks[0].signals, []);
  spans(before)[0].status.code = 1;
  assert.ok(inspectOutcome(delivery, plan, before, after).checks[1].signals.includes('ERROR_RATE_INCREASE'));
});

test('unrelated traces, missing samples and a different deployment never clear a rule', async () => {
  const inputs = await fixture();
  const after = inputs[3];
  const child = spans(after)[0];
  child.traceId = '9'.repeat(32);
  const partial = inspectOutcome(...inputs);
  assert.equal(partial.decision, 'INCOMPLETE');
  assert.deepEqual(partial.checks[0].gaps, ['CANDIDATE_CHILD_LINKS_MISSING']);
  assert.equal(partial.checks[0].candidate.directCalls.parentsWithCalls, 19);
  after.resourceSpans[0].resource.attributes.find(item => item.key === 'service.version').value.stringValue = inputs[0].tasks[0].headSha;
  const missing = inspectOutcome(...inputs);
  assert.equal(missing.decision, 'INCOMPLETE');
  assert.equal(missing.checks[0].candidate.directCalls.maximum, null);
  const sparse = await fixture(false);
  spans(sparse[3]).splice(3);
  const counterexample = inspectOutcome(...sparse);
  assert.equal(counterexample.decision, 'INVESTIGATE');
  assert.deepEqual(counterexample.checks[0].gaps, ['CANDIDATE_SAMPLES_MISSING']);
});

test('a full sensor drain preserves loss information even when the remaining links look complete', async () => {
  const [delivery, plan, before, after] = await fixture();
  const result = inspectOutcome(delivery, plan, before, { export: after, droppedOperations: 1 });
  assert.equal(result.decision, 'INCOMPLETE');
  assert.deepEqual(result.droppedOperations, { baseline: null, candidate: 1 });
  assert.deepEqual(result.checks[0].gaps, ['CANDIDATE_SENSOR_DROPS']);
  assert.throws(() => inspectOutcome(delivery, plan, before, { export: after, droppedOperations: -1 }), { code: 'INPUT_INVALID' });
});

test('rejects mixed delivery evidence, invalid rules and duplicate identities before reporting', async () => {
  const inputs = await fixture();
  const invalid = (change, code) => {
    const copy = structuredClone(inputs);
    change(...copy);
    assert.throws(() => inspectOutcome(...copy), { code });
  };
  for (const change of [
    delivery => { delivery.tasks[0].headSha = '7'.repeat(40); },
    delivery => { delivery.tasks[0].acceptanceCriteria[0] = 'Changed requirement'; },
    delivery => { delivery.blockers.push({ code: 'TEAM_DELIVERY_PENDING' }); },
    (_, plan) => { plan.deliveryDigest = '7'.repeat(64); },
  ]) invalid(change, 'OUTCOME_DELIVERY_INVALID');
  for (const change of [
    (_, plan) => { plan.checks[0].criterion = 8; },
    (_, plan) => { plan.checks[0].maxDirectCalls.limit = -1; },
    (_, plan) => { plan.checks[0].maxP95Ms = '5'; },
    (_, plan) => { plan.checks[0].unknown = true; },
    (_, plan) => { plan.checks.push(plan.checks[0]); },
    (delivery, plan) => { plan.baseline = delivery.baseSha; },
  ]) invalid(change, 'OUTCOME_RULE_INVALID');
  invalid((_, plan, before) => {
    const [child, parent] = spans(before);
    child.spanId = parent.spanId;
  }, 'INPUT_INVALID');
});

test('CLI and opt-in MCP read only local files, with matching redacted results and meaningful exit codes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'changeplane-outcome-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configuration = { CHANGEPLANE_ENABLE_OUTCOME: '1', CHANGEPLANE_REPOSITORY: 'example/retry' };
  const files = ['DELIVERY', 'CHECKS', 'BEFORE', 'AFTER'].map(key => {
    const path = join(dir, key + '.json');
    configuration['CHANGEPLANE_OUTCOME_' + key + '_FILE'] = path;
    return path;
  });
  const run = (...args) => spawnSync(process.execPath, ['bin/changeplane.js', 'outcome', ...files, ...args], { encoding: 'utf8' });
  const call = (args = {}, overrides = {}) => callAssessmentTool('changeplane_outcome', args, { ...configuration, ...overrides });
  const write = inputs => inputs.forEach((input, index) => writeFileSync(files[index], JSON.stringify(input)));
  write(await fixture(false));
  const result = run();
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), await call());
  assert.match(run('--format', 'text').stdout, /web\[0\] · PR #4[\s\S]*20 over limit/u);
  await assert.rejects(call({ file: 'other' }), { code: 'INPUT_INVALID' });
  await assert.rejects(call({}, { CHANGEPLANE_ENABLE_OUTCOME: '0' }), { code: 'INPUT_INVALID' });
  await assert.rejects(call({}, { CHANGEPLANE_OUTCOME_AFTER_FILE: 'relative' }), { code: 'INPUT_INVALID' });
  await assert.rejects(call({}, { CHANGEPLANE_REPOSITORY: 'other/repo' }), { code: 'OUTCOME_DELIVERY_INVALID' });
  const fixed = await fixture();
  write(fixed);
  assert.equal(run().status, 0);
  spans(fixed[3]).length = 0;
  write(fixed);
  assert.equal(run().status, 2);
  writeFileSync(files[0], 'private-marker');
  const invalid = run();
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr, /private-marker/);
});
