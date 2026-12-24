import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { inspectGitImpact } from './impact.js';
import { callAssessmentTool } from './mcp.js';
import { createRuntimeSensor } from './runtime-sensor.js';
import { reviewRuntime } from './runtime-review.js';
import { replayPolicy } from './policy-replay.js';

const policy = { protectedPaths: { block: ['private/**'], requireApproval: ['critical/**'] },
  evidence: { protectedPaths: ['acceptance/**'], requiredChecks: [
    { name: 'Behavior', appSlug: 'github-actions', workflowPath: '.github/workflows/ci.yml' },
  ] } };
const map = { schemaVersion: 1, operations: [
  { name: 'search.request', path: 'src/request.ts' },
  { name: 'search.retry', path: 'src/retry.ts' },
  { name: 'search.root', path: 'src/entry/**', critical: true },
], criticalPaths: ['billing/**'] };

function repository(t, { mapping = map, configured = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'changeplane-impact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'local repo');
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test',
    '-c', 'core.hooksPath=' + join(root, 'no-hooks'), '-c', 'commit.gpgSign=false', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file, data) => {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'Synthetic change');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  if (configured) write('.changeplane.json', policy);
  if (mapping) write('changeplane/impact.json', mapping);
  write('src/request.ts', 'export const request = () => 1;');
  write('src/retry.ts', "import { request } from './request.js';\nexport const retry = () => sensor.observe('search.retry', request);");
  write('tests/retry.test.ts', "import { retry } from '../src/retry';");
  write('critical/old file.txt', 'original content');
  write('acceptance/case.txt', 'one');
  const base = commit();
  git('switch', '-qc', 'feature');
  const cli = (...args) => spawnSync(process.execPath, [resolve('bin/changeplane.js'), 'impact', ...args],
    { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
  return { root, cwd, git, write, commit, base, cli };
}

async function traces(f, revision, { raw = false } = {}) {
  const sensor = createRuntimeSensor({ service: 'search', environment: 'test', revision });
  await sensor.observe('search.root', () => sensor.observe('search.retry', async () => {
    await sensor.observe('search.request', async () => 'ok');
    await assert.rejects(sensor.observe('privateMarker', async () => { throw new Error('private-marker'); }));
  }));
  const batch = sensor.drain();
  const spans = batch.export.resourceSpans[0].scopeSpans[0].spans;
  for (const span of spans) {
    span.attributes = [{ key: 'code.file.path', value: { stringValue: span.name === 'search.retry' ? 'src/retry.ts' : 'src/request.ts' } },
      { key: 'secret', value: { stringValue: 'private-marker' } }];
  }
  spans.find(span => span.name === 'search.root').attributes = [];
  const file = join(f.root, 'local traces.json');
  writeFileSync(file, JSON.stringify(raw ? batch.export : batch));
  return { service: 'search', environment: 'test', revision, file };
}

test('the installed entry point uses the PR merge base, trusted operations and transitive local test hints', t => {
  const f = repository(t);
  f.write('src/request.ts', 'export const request = () => 2;');
  const head = f.commit();
  f.git('switch', '-q', 'main');
  f.write('unrelated.md', 'main advanced independently');
  const target = f.commit();
  f.git('switch', '-q', 'feature');
  f.write('changeplane/impact.json', 'dirty private-marker');
  f.write('untracked.txt', 'untracked private-marker');
  const result = f.cli('--git');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.decision, 'MAPPED');
  assert.equal(report.binding.headSha, head);
  assert.equal(report.binding.baseSha, target);
  assert.equal(report.binding.mergeBase, f.base);
  assert.deepEqual(report.files, [{ status: 'M', path: 'src/request.ts' }]);
  assert.deepEqual(report.watch.map(op => op.name), ['search.request', 'search.retry']);
  assert.deepEqual(report.watch[1].dependentPaths, ['src/retry.ts']);
  assert.equal(report.watch[1].ambiguous, false);
  assert.deepEqual(report.suggestedTests, ['tests/retry.test.ts']);
  assert.equal(report.dependents[1].depth, 2);
  assert.equal(report.runtime, null);
  assert.equal(report.authority.approvalAuthorized, false);
  assert.doesNotMatch(result.stdout, /private-marker|export const|unrelated/);
  const replay = JSON.parse(f.cli('--git', f.base, head).stdout);
  assert.equal(replay.binding.baseSha, f.base);
  assert.equal(replay.binding.diffDigest, report.binding.diffDigest);
  assert.equal(f.git('rev-parse', 'HEAD'), head);
  assert.match(f.cli('--git', 'main', 'feature', '--format', 'text').stdout, /Watch search\.retry[\s\S]*retry\.test\.ts/u);
});

test('both sides of a rename, deleted files, new evidence controls and blocked paths survive PR policy edits', t => {
  const f = repository(t);
  renameSync(join(f.cwd, 'critical/old file.txt'), join(f.cwd, 'new name.txt'));
  f.git('rm', '-q', 'src/request.ts');
  f.write('acceptance/case.txt', 'changed');
  f.write('private/code.txt', 'new');
  f.write('billing/pay.py', 'new');
  f.write('nested/package.json', '{}');
  f.write('.changeplane.json', '{}');
  f.write('changeplane/impact.json', { schemaVersion: 1, operations: [{ name: 'privateMarker', path: 'new name.txt' }] });
  const first = f.commit();
  const report = inspectGitImpact({ cwd: f.cwd });
  assert.equal(report.decision, 'REVIEW_REQUIRED');
  assert.deepEqual(report.files.find(file => file.status === 'R'),
    { status: 'R', path: 'new name.txt', previousPath: 'critical/old file.txt' });
  assert.ok(report.files.some(file => file.status === 'D' && file.path === 'src/request.ts'));
  assert.ok(report.watch.some(item => item.name === 'search.request'));
  assert.doesNotMatch(JSON.stringify(report), /privateMarker/);
  for (const path of ['critical/old file.txt', 'acceptance/case.txt', '.changeplane.json', 'changeplane/impact.json', 'nested/package.json']) {
    assert.ok(report.protectedFiles.some(item => item.path === path && item.reason === 'PROTECTED_PATH_REQUIRES_APPROVAL'), path);
  }
  assert.ok(report.protectedFiles.some(item => item.reason === 'BLOCKED_PATH' && item.path === 'private/code.txt'));
  assert.deepEqual(report.criticalPaths, ['billing/pay.py']);
  assert.ok(report.unmappedPaths.includes('new name.txt'));
  f.write('other.ts', 'added');
  const latest = f.commit();
  const refreshed = inspectGitImpact({ cwd: f.cwd });
  assert.equal(refreshed.binding.headSha, latest);
  assert.notEqual(refreshed.binding.diffDigest, report.binding.diffDigest);
  assert.equal(inspectGitImpact({ cwd: f.cwd, head: first }).binding.headSha, first);
});

test('without setup, default-tree sensor literals and JS imports are suggestions and unknown files stay visible', t => {
  const f = repository(t, { mapping: null, configured: false });
  f.write('src/request.ts', 'changed');
  f.write('src/other.py', 'unmapped');
  f.commit();
  const result = f.cli('--git');
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.decision, 'PARTIAL');
  assert.equal(report.watch[0].source, 'source-hint');
  assert.equal(report.watch[0].name, 'search.retry');
  assert.ok(report.gaps.includes('NO_REPOSITORY_POLICY'));
  assert.ok(report.unmappedPaths.includes('src/other.py'));
});

test('an empty Git grep is a completed scan, not a missing source index', t => {
  const f = repository(t);
  f.git('switch', '-q', 'main');
  f.write('src/retry.ts', 'export const retry = 1;');
  f.write('tests/retry.test.ts', 'export const testValue = 1;');
  f.commit();
  f.git('switch', '-qc', 'empty-scan');
  f.write('src/retry.ts', 'export const retry = 2;');
  f.commit();
  const result = inspectGitImpact({ cwd: f.cwd });
  assert.deepEqual(result.dependents, []);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.decision, 'MAPPED');
});

test('caller evidence can surface a critical operation, with no raw labels, attributes or unknown telemetry forwarded', async t => {
  const f = repository(t);
  const sample = await traces(f, f.base);
  f.write('src/request.ts', 'changed');
  f.commit();
  const result = f.cli('--git', '--traces', 'search', 'test', f.base, sample.file);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.decision, 'REVIEW_REQUIRED');
  assert.deepEqual(report.runtime.directCalls, [
    { caller: 'search.retry', callee: 'search.request', samples: 1 },
    { caller: 'search.root', callee: 'search.retry', samples: 1 },
  ]);
  assert.ok(report.runtime.operations.some(op => op.name === 'search.root' && op.critical));
  assert.deepEqual(report.runtime.sourceMatches.find(entry => entry.path === 'src/request.ts'),
    { path: 'src/request.ts', samples: 2, errors: 1, names: ['search.request'], unlistedSamples: 1 });
  assert.doesNotMatch(result.stdout, /private-marker|privateMarker|traceId|spanId|attributes/);
  const stale = inspectGitImpact({ cwd: f.cwd, traces: { ...sample, revision: 'f'.repeat(40) } });
  assert.ok(stale.gaps.includes('MISSING_OPERATION_SAMPLES'));
  assert.equal(stale.runtime.directCalls.length, 0);
  assert.equal(stale.runtime.sourceMatches.length, 0);
});

test('ambiguous operation ownership and contradictory OTLP paths require human review', async t => {
  const f = repository(t, { mapping: { schemaVersion: 1, operations: [
    { name: 'search.request', path: 'src/other.ts' },
    { name: 'search.retry', path: 'src/legacy.ts' },
  ] } });
  f.write('src/request.ts', 'changed');
  f.commit();
  const result = inspectGitImpact({ cwd: f.cwd, traces: await traces(f, f.base) });
  assert.equal(result.decision, 'REVIEW_REQUIRED');
  assert.ok(result.gaps.includes('AMBIGUOUS_OPERATION'));
  assert.ok(result.gaps.includes('SOURCE_MAPPING_CONFLICT'));
  assert.equal(result.watch[0].ambiguous, true);
});

test('local references reject untrusted bases, revision expressions and empty or unrelated comparisons', t => {
  const f = repository(t);
  f.write('src/request.ts', 'new');
  f.commit();
  for (const [args, code] of [
    [['feature', 'main'], 'IMPACT_BASE_UNTRUSTED'], [['main', 'main'], 'IMPACT_EMPTY_DIFF'],
    [['main', 'HEAD~1'], 'IMPACT_GIT_UNAVAILABLE'], [['main', 'absent'], 'IMPACT_GIT_UNAVAILABLE'],
    [['main', '--help'], 'INPUT_INVALID'], [['--traces', 'search'], 'INPUT_INVALID'],
  ]) {
    const result = f.cli('--git', ...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.equal(JSON.parse(result.stderr).code, code);
    assert.doesNotMatch(result.stderr, /local repo|fatal:/);
  }
  f.git('switch', '--orphan', 'unrelated');
  f.write('orphan.txt', 'unrelated');
  f.commit();
  assert.throws(() => inspectGitImpact({ cwd: f.cwd }), { code: 'IMPACT_GIT_UNAVAILABLE' });
});

test('a malformed trusted map is unavailable even when the PR replaces it with valid JSON', t => {
  const f = repository(t, { mapping: { schemaVersion: 1, operations: [{ name: 'private-marker', path: '../other' }] } });
  f.write('changeplane/impact.json', map);
  f.commit();
  const result = f.cli('--git');
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stderr).code, 'IMPACT_CONFIG_INVALID');
  assert.doesNotMatch(result.stderr, /private-marker/);
});

test('opt-in MCP is bound to one local origin and fixed files and accepts no client selectors', async t => {
  const f = repository(t);
  f.write('src/request.ts', 'changed');
  f.commit();
  f.git('remote', 'add', 'origin', 'https://github.com/example/local.git');
  const sample = await traces(f, f.base);
  const configuration = { CHANGEPLANE_REPOSITORY: 'example/local', CHANGEPLANE_ENABLE_IMPACT: '1',
    CHANGEPLANE_IMPACT_CHECKOUT: f.cwd, CHANGEPLANE_IMPACT_TRACE_FILE: sample.file, CHANGEPLANE_IMPACT_SERVICE: 'search',
    CHANGEPLANE_IMPACT_ENVIRONMENT: 'test', CHANGEPLANE_IMPACT_RUNTIME_SHA: f.base };
  const call = (args, overrides) => callAssessmentTool('changeplane_impact', args, { ...configuration, ...overrides });
  assert.deepEqual(await call({}), inspectGitImpact({ cwd: f.cwd, traces: sample }));
  await assert.rejects(call({ head: 'main' }), { code: 'INPUT_INVALID' });
  await assert.rejects(call({ path: 'other' }), { code: 'INPUT_INVALID' });
  await assert.rejects(call({}, { CHANGEPLANE_ENABLE_IMPACT: '0' }), { code: 'INPUT_INVALID' });
  await assert.rejects(call({}, { CHANGEPLANE_IMPACT_TRACE_FILE: 'relative' }), { code: 'INPUT_INVALID' });
  await assert.rejects(call({}, { CHANGEPLANE_REPOSITORY: 'different/repo' }), { code: 'IMPACT_REPOSITORY_MISMATCH' });
});

test('cached pull refs use the cached default branch without checkout, fetch, text conversion or provider calls', t => {
  const f = repository(t);
  f.write('src/request.ts', 'changed');
  const head = f.commit();
  f.git('update-ref', 'refs/pull/42/head', head);
  f.git('update-ref', 'refs/remotes/origin/trunk', f.base);
  f.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  f.git('branch', '-D', 'main');
  f.git('remote', 'add', 'origin', 'https://github.com/example/local.git');
  f.git('config', 'diff.external', 'exit 99');
  f.git('config', 'diff.local.textconv', 'exit 99');
  f.write('.gitattributes', '*.ts diff=local');
  f.write('src/request.ts', 'uncommitted');
  const provider = t.mock.method(globalThis, 'fetch', () => { throw new Error('Network request'); });
  const before = f.git('status', '--porcelain');
  const report = inspectGitImpact({ cwd: join(f.cwd, 'src'), head: 'refs/pull/42/head', repository: 'example/local' });
  assert.equal(report.binding.headSha, head);
  assert.equal(report.binding.baseSha, f.base);
  assert.deepEqual(report.files, [{ status: 'M', path: 'src/request.ts' }]);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal(existsSync(join(f.cwd, '.git', 'FETCH_HEAD')), false);
  assert.equal(f.git('status', '--porcelain'), before);
});

test('unlisted telemetry can identify an affected file even without a map, while removed tests are excluded', async t => {
  const f = repository(t, { mapping: null });
  f.write('src/request.ts', 'changed');
  f.git('rm', '-q', 'tests/retry.test.ts');
  f.commit();
  const result = inspectGitImpact({ cwd: f.cwd, traces: await traces(f, f.base) });
  const source = result.runtime.sourceMatches.find(item => item.path === 'src/request.ts');
  assert.equal(source.samples, 2);
  assert.equal(source.unlistedSamples, 2);
  assert.deepEqual(source.names, []);
  assert.deepEqual(result.suggestedTests, []);
  assert.ok(result.gaps.includes('UNCONFIRMED_SENSOR_HINT'));
  assert.doesNotMatch(JSON.stringify(result), /privateMarker|private-marker|search\.request/);
});

test('legacy operator-defined impact still works outside a Git checkout', async t => {
  const f = repository(t);
  const sample = await traces(f, f.base, { raw: true });
  const changeFile = join(f.root, 'change.json');
  writeFileSync(changeFile, JSON.stringify({ headSha: '1'.repeat(40), changedPaths: ['src/request.ts'],
    operations: [{ path: 'src/request.ts', name: 'search.request' }] }));
  const result = spawnSync(process.execPath, [resolve('bin/changeplane.js'), 'impact', 'search', 'test', f.base,
    sample.file, changeFile], { cwd: f.root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).operations, [{ name: 'search.request', changed: true, samples: 1, errors: 0 }]);
});

test('runtime review separates deployed exposure from a head-specific regression and retains trusted limits', async t => {
  const mapping = structuredClone(map);
  mapping.operations[1].limits = { maxDirectCalls: { operation: 'search.request', limit: 1 } };
  const f = repository(t, { mapping });
  f.write('src/retry.ts', 'changed');
  const head = f.commit();
  const capture = async (revision, filename, count) => {
    const sensor = createRuntimeSensor({ service: 'search', environment: 'test', revision });
    for (let i = 0; i < 20; i++) await sensor.observe('search.retry', async () => {
      for (let j = 0; j < count; j++) await sensor.observe('search.request', () => 'private-marker');
    });
    const file = join(f.root, filename);
    writeFileSync(file, JSON.stringify(sensor.drain()));
    return file;
  };
  const file = await capture(f.base, 'base.json', 1);
  const candidateFile = await capture(head, 'head.json', 2);
  const options = { cwd: f.cwd, traces: { service: 'search', environment: 'test', revision: f.base, file } };
  const exposure = reviewRuntime(options);
  assert.equal(exposure.decision, 'CONTEXT_ONLY');
  assert.equal(exposure.findings[0].candidate, null);
  assert.equal(exposure.findings[0].baseline.spans, 20);
  const result = reviewRuntime({ ...options, candidateFile });
  assert.equal(result.decision, 'INVESTIGATE');
  assert.equal(result.binding.headSha, head);
  assert.equal(result.findings[0].candidate.directCalls.parentsOverLimit, 20);
  assert.deepEqual(result.findings[0].existingSignals, []);
  assert.ok(result.findings[0].signals.includes('DIRECT_CALL_LIMIT_EXCEEDED'));
  assert.equal(result.authority.guardPublished, false);
  assert.doesNotMatch(JSON.stringify(result), /private-marker|traceId|spanId/);
  const invoke = (...args) => spawnSync(process.execPath, [resolve('bin/changeplane.js'), 'runtime-review', 'search',
    'test', f.base, file, ...args], { cwd: f.cwd, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(invoke('--candidate', candidateFile).stdout), result);
  assert.match(invoke('--candidate', candidateFile, '--format', 'text').stdout, /peak calls 2/);
  f.git('remote', 'add', 'origin', 'https://github.com/example/local.git');
  const config = { CHANGEPLANE_REPOSITORY: 'example/local', CHANGEPLANE_ENABLE_RUNTIME_REVIEW: '1',
    CHANGEPLANE_IMPACT_CHECKOUT: f.cwd, CHANGEPLANE_IMPACT_TRACE_FILE: file, CHANGEPLANE_IMPACT_SERVICE: 'search',
    CHANGEPLANE_IMPACT_ENVIRONMENT: 'test', CHANGEPLANE_IMPACT_RUNTIME_SHA: f.base,
    CHANGEPLANE_RUNTIME_REVIEW_CANDIDATE_FILE: candidateFile };
  const call = args => callAssessmentTool('changeplane_runtime_review', args, config);
  assert.deepEqual(await call({}), result);
  await assert.rejects(call({ head }), { code: 'INPUT_INVALID' });
  f.write('src/retry.ts', 'next commit');
  f.commit();
  assert.equal(invoke('--candidate', candidateFile).status, 2);
  assert.ok(reviewRuntime({ ...options, candidateFile }).gaps.includes('CANDIDATE_SAMPLES_MISSING'));
  await capture(f.base, 'base.json', 2);
  assert.deepEqual(reviewRuntime(options).findings[0].existingSignals, ['DIRECT_CALL_LIMIT_EXCEEDED']);
  assert.equal(reviewRuntime(options).decision, 'REVIEW_REQUIRED');
});

test('runtime review preserves critical callers, policy and gaps, rejecting invalid trusted limits or a self comparison', async t => {
  const f = repository(t);
  f.write('src/request.ts', 'changed');
  f.write('changeplane/impact.json', { schemaVersion: 1 });
  const head = f.commit();
  const sample = await traces(f, f.base);
  const report = reviewRuntime({ cwd: f.cwd, traces: sample });
  assert.equal(report.decision, 'REVIEW_REQUIRED');
  assert.equal(report.protectedFiles[0].path, 'changeplane/impact.json');
  assert.equal(report.findings[1].callers[0].critical, true);
  assert.ok(report.gaps.includes('BASELINE_SAMPLES_MISSING'));
  assert.throws(() => reviewRuntime({ cwd: f.cwd, traces: { ...sample, revision: head } }), { code: 'REVIEW_BASELINE_INVALID' });
  const bad = repository(t, { mapping: { schemaVersion: 1, operations: [{ ...map.operations[0], limits: { maxErrorFraction: 2 } }] } });
  bad.write('src/request.ts', 'changed');
  bad.commit();
  assert.throws(() => reviewRuntime({ cwd: bad.cwd, traces: sample }), { code: 'IMPACT_CONFIG_INVALID' });
});

test('offline policy replay applies stricter rules without overriding stale CI, missing context or trusted path protections', async t => {
  const f = repository(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network'); });
  f.write('src/retry.ts', 'changed');
  const head = f.commit();
  const evidence = (headSha, currentHeadSha = headSha) => ({
    baseSha: f.base, headSha, currentHeadSha, plannedPaths: ['src/retry.ts'],
    checks: [{ name: 'Behavior', source: 'github-actions', workflowPath: '.github/workflows/ci.yml',
      status: 'completed', conclusion: 'success', headSha }],
  });
  const capture = async (revision, name) => {
    const sensor = createRuntimeSensor({ service: 'search', environment: 'test', revision });
    for (let i = 0; i < 20; i++) await sensor.observe('search.retry', () => 'private-marker');
    const batch = sensor.drain();
    for (const span of batch.export.resourceSpans[0].scopeSpans[0].spans) {
      span.startTimeUnixNano = '1';
      span.endTimeUnixNano = '5000001';
    }
    writeFileSync(join(f.root, name), JSON.stringify(batch));
  };
  const runtime = { service: 'search', environment: 'test', revision: f.base, hasCandidate: true };
  await capture(f.base, '7.before.json');
  await capture(head, '7.head.json');
  f.write('db/migrations/add.sql', 'private-marker');
  f.write('changeplane/impact.json', { schemaVersion: 1, operations: [] });
  const newer = f.commit();
  const cases = [
    { pullRequest: 7, baseSha: f.base, headSha: head, ci: evidence(head), runtime },
    { pullRequest: 8, baseSha: f.base, headSha: newer, ci: evidence(newer, head) },
  ];
  const proposed = { manualOperations: ['search.retry'], manualPaths: ['src/**'], maxDeployedP95Ms: 4 };
  const save = () => writeFileSync(join(f.root, 'cases.json'), JSON.stringify({ schemaVersion: 1, cases, proposed }));
  save();
  const before = f.git('status', '--porcelain');
  const result = replayPolicy(f.root, { cwd: f.cwd });
  assert.deepEqual(result.summary, { total: 2, manual: 1, proposedManual: 2, additionalReviews: 1 });
  assert.equal(result.cases[0].current, 'STANDARD_REVIEW');
  assert.deepEqual(result.cases[0].proposedReasons, ['MANUAL_PATH', 'MANUAL_OPERATION', 'DEPLOYED_LATENCY_BUDGET']);
  for (const reason of ['STALE_HEAD', 'CI_BLOCKED', 'PROTECTED_PATH', 'REVERSIBILITY_REVIEW', 'RUNTIME_MISSING']) {
    assert.ok(result.cases[1].reasons.includes(reason), reason);
  }
  assert.equal(result.authority.policyActivated, false);
  const cli = spawnSync(process.execPath, [resolve('bin/changeplane.js'), 'policy-replay', f.root], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), result);
  assert.doesNotMatch(cli.stdout, /private-marker|traceId|spanId/);
  assert.equal(f.git('status', '--porcelain'), before);
  assert.equal(fetch.mock.callCount(), 0);
  const review = ci => reviewRuntime({ cwd: f.cwd, head, ci, candidateFile: join(f.root, '7.head.json'),
    traces: { ...runtime, file: join(f.root, '7.before.json') } });
  assert.equal(review(evidence(head, newer)).decision, 'REVIEW_REQUIRED');
  assert.throws(() => review(evidence(newer)), { code: 'RUNTIME_CI_INVALID' });
  assert.throws(() => review({ ...evidence(head), policy: { requiredChecks: [] } }), { code: 'RUNTIME_CI_INVALID' });
  proposed.allowMerge = true;
  save();
  assert.throws(() => replayPolicy(f.root, { cwd: f.cwd }), { code: 'REPLAY_INVALID' });
  delete proposed.allowMerge;
  cases.push(cases[0]);
  save();
  assert.throws(() => replayPolicy(f.root, { cwd: f.cwd }), { code: 'REPLAY_INVALID' });
});
