import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareRollout } from './rollout.js';
import { createRuntimeSensor } from './runtime-sensor.js';

const selection = { service: 'search', environment: 'test', operation: 'search.retry',
  baseline: 'a'.repeat(40), candidate: 'b'.repeat(40) };
function sample(revision, count = 20, failures = 0, ms = 5) {
  const resource = { attributes: Object.entries({ 'service.name': 'search', 'service.version': revision,
    'deployment.environment.name': 'test' }).map(([key, stringValue]) => ({ key, value: { stringValue } })) };
  return { resourceSpans: [{ resource, scopeSpans: [{ spans: Array.from({ length: count }, (_, i) => ({
    name: selection.operation, traceId: '1'.repeat(32), spanId: (i + 1).toString(16).padStart(16, '0'),
    startTimeUnixNano: '1', endTimeUnixNano: String(1 + ms * 1e6), status: { code: i < failures ? 2 : 1, message: 'private-marker' },
    attributes: [{ key: 'synthetic-private-marker', value: { stringValue: 'private-marker' } }],
  })) }] }] };
}
test('compares selected samples at the configured revisions and withholds judgement on missing data', () => {
  const base = sample(selection.baseline, 20, 2);
  const candidate = sample(selection.candidate, 20, 3, 16);
  const result = compareRollout(selection, base, candidate);
  assert.deepEqual(result.signals, ['ERROR_RATE_INCREASE', 'P95_LATENCY_INCREASE']);
  assert.equal(result.candidate.p95Ms, 16);
  assert.equal(result.authority.rollbackAuthorized, false);
  assert.ok(!JSON.stringify(result).includes('private-marker'));
  assert.equal(compareRollout(selection, base, base).decision, 'INSUFFICIENT_SAMPLES');
  assert.equal(compareRollout(selection, base, sample(selection.candidate, 19)).decision, 'INSUFFICIENT_SAMPLES');
  assert.equal(compareRollout(selection, base, sample(selection.candidate)).decision, 'NO_THRESHOLD_CROSSED');
  const spans = candidate.resourceSpans[0].scopeSpans[0].spans;
  spans.push(spans[0]);
  assert.throws(() => compareRollout(selection, base, candidate), { code: 'INPUT_INVALID' });
});
test('source CLI compares local exports offline, with distinct outcome exit codes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'changeplane-otlp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = join(dir, 'base.json'), b = join(dir, 'head.json');
  writeFileSync(a, JSON.stringify(sample(selection.baseline)));
  const run = () => spawnSync(process.execPath, ['bin/changeplane.js', 'rollout', selection.service, selection.environment,
    selection.operation, selection.baseline, a, selection.candidate, b], { encoding: 'utf8' });
  for (const [count, failures, exit] of [[20, 0, 0], [20, 1, 1], [0, 0, 2]]) {
    writeFileSync(b, JSON.stringify(sample(selection.candidate, count, failures)));
    const result = run();
    assert.equal(result.status, exit);
    assert.equal(JSON.parse(result.stdout).candidate.spans, count);
  }
  writeFileSync(b, 'private-marker');
  const invalid = run();
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr, /private-marker/);
});
test('opt-in sensor captures parent relationships and errors with bounded storage and no payloads', async () => {
  const sensor = createRuntimeSensor({ ...selection, revision: selection.candidate, capacity: 2 });
  const err = new Error('private-marker');
  await sensor.observe('root', async () => {
    await assert.rejects(sensor.observe('lookup', async () => { throw err; }), value => value === err);
    assert.equal(await sensor.observe('overflow', async () => 'still executed'), 'still executed');
  });
  const report = sensor.drain();
  assert.equal(report.droppedOperations, 1);
  const [child, root] = report.export.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(child.traceId, root.traceId);
  assert.equal(child.parentSpanId, root.spanId);
  assert.equal(child.status.code, 2);
  assert.equal(root.status.code, 1);
  assert.ok(!JSON.stringify(report).includes('private-marker'));
  assert.equal(sensor.drain().export.resourceSpans[0].scopeSpans[0].spans.length, 0);
});
test('MCP reads only the pair of files explicitly configured by the operator', async t => {
  const { callAssessmentTool } = await import('./mcp.js');
  const root = mkdtempSync(join(tmpdir(), 'changeplane-rollout-mcp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const configuration = { CHANGEPLANE_REPOSITORY: 'example/repo', CHANGEPLANE_ENABLE_ROLLOUT: '1',
    CHANGEPLANE_ROLLOUT_BASE_FILE: join(root, 'base'), CHANGEPLANE_ROLLOUT_HEAD_FILE: join(root, 'head'),
    CHANGEPLANE_ROLLOUT_SERVICE: selection.service, CHANGEPLANE_ROLLOUT_ENVIRONMENT: selection.environment,
    CHANGEPLANE_ROLLOUT_OPERATION: selection.operation, CHANGEPLANE_ROLLOUT_BASE_SHA: selection.baseline,
    CHANGEPLANE_ROLLOUT_HEAD_SHA: selection.candidate };
  writeFileSync(configuration.CHANGEPLANE_ROLLOUT_BASE_FILE, JSON.stringify(sample(selection.baseline)));
  writeFileSync(configuration.CHANGEPLANE_ROLLOUT_HEAD_FILE, JSON.stringify(sample(selection.candidate)));
  assert.equal((await callAssessmentTool('changeplane_rollout', {}, configuration)).decision, 'NO_THRESHOLD_CROSSED');
  await assert.rejects(callAssessmentTool('changeplane_rollout', { path: 'other-file' }, configuration), { code: 'INPUT_INVALID' });
  await assert.rejects(callAssessmentTool('changeplane_rollout', {}, { ...configuration, CHANGEPLANE_ENABLE_ROLLOUT: '0' }), { code: 'INPUT_INVALID' });
});
test('impact joins sampled edges on trace and span identity and exposes missing coverage', async () => {
  const { inspectRuntimeImpact } = await import('./rollout.js');
  const input = sample(selection.baseline, 4);
  const spans = input.resourceSpans[0].scopeSpans[0].spans;
  spans[0].name = 'search.root';
  spans[1].parentSpanId = spans[0].spanId;
  spans[2].parentSpanId = spans[0].spanId;
  spans[2].traceId = '2'.repeat(32);
  spans[3].name = 'untrusted-private-marker';
  const change = { headSha: selection.candidate, changedPaths: ['src/retry.mjs', 'other.mjs'],
    operations: [{ path: 'src/root.mjs', name: 'search.root' }, { path: 'src/retry.mjs', name: 'search.retry' }] };
  const report = inspectRuntimeImpact({ ...selection, revision: selection.baseline }, input, change);
  assert.equal(report.operations[1].samples, 2);
  assert.equal(report.operations[1].changed, true);
  assert.equal(report.missingParents, 1);
  assert.deepEqual(report.directCalls, [{ caller: 'search.root', callee: 'search.retry', samples: 1 }]);
  assert.equal(report.unmappedChangedPathCount, 1);
  assert.ok(!JSON.stringify(report).includes('private-marker'));
});
