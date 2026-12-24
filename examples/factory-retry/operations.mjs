// Offline exercise with real Git objects and measured request counts. The issue,
// deployments, owners, traffic, window timestamps and durations are synthetic.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliveryDigest } from '../../community/team.js';
import { reviewRuntime } from '../../community/runtime-review.js';
import { readMonitor } from '../../community/monitor.js';
import { readIncident } from '../../community/incident.js';
import { runRollbackDrill } from '../../community/rollback-drill.js';
import { retryExample } from './outcome.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const write = (path, value) => {
  const bytes = JSON.stringify(value);
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  return digest(bytes);
};

function history(cwd, limits) {
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Example', '-c', 'user.email=example@example.test',
    '-c', 'core.hooksPath=' + devNull, '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, TMPDIR: tmpdir(), SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '' } }).trim();
  git('init', '-q', '-b', 'main');
  mkdirSync(join(cwd, 'changeplane'));
  write(join(cwd, '.changeplane.json'), JSON.parse(readFileSync(new URL('../community/policy.json', import.meta.url))));
  write(join(cwd, 'changeplane/impact.json'), { schemaVersion: 1, operations: [{ name: 'search.retry', path: 'retry.mjs', limits }] });
  const shared = readFileSync(new URL('src/retry.mjs', import.meta.url), 'utf8');
  writeFileSync(join(cwd, 'retry.test.mjs'), `import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRetry } from './retry.mjs';
test('overlapping retries share a request', async () => {
  let count = 0;
  const retry = makeRetry(async () => ++count);
  await Promise.all([retry(), retry()]);
  assert.equal(count, 1);
});
`);
  const commit = source => {
    writeFileSync(join(cwd, 'retry.mjs'), source);
    git('add', '-A');
    git('commit', '-qm', 'Synthetic retry behavior');
    return git('rev-parse', 'HEAD');
  };
  const baseline = commit(shared);
  git('switch', '-qc', 'proposed');
  const candidate = commit('export function makeRetry(request) { return request; }\n');
  git('switch', '-qc', 'correction');
  const correction = commit(shared);
  git('switch', '-q', 'proposed');
  return { baseline, candidate, correction };
}

export async function createExercise(root) {
  const directory = join(root, 'rollout'), fix = join(root, 'fix'), cwd = join(root, 'checkout');
  const health = join(root, 'restored');
  mkdirSync(directory);
  mkdirSync(fix);
  mkdirSync(health);
  const [delivery, plan, before, after] = await retryExample(false);
  const [, , , corrected] = await retryExample(true);
  const { baseline, candidate, correction } = history(cwd, { maxDirectCalls: plan.checks[0].maxDirectCalls });
  delivery.baseSha = delivery.policySha = candidate;
  delivery.tasks[0].headSha = delivery.tasks[0].mergeCommitSha = candidate;
  plan.baseline = baseline;
  plan.deliveryDigest = delivery.digest = deliveryDigest(delivery);
  write(join(directory, 'delivery.json'), delivery);
  write(join(directory, 'checks.json'), plan);
  const epoch = Date.now() - 600_000;
  function sample(file, document, revision, offset) {
    const startMs = epoch + offset;
    const resource = document.resourceSpans[0];
    resource.resource.attributes.find(item => item.key === 'service.version').value.stringValue = revision;
    for (const span of resource.scopeSpans[0].spans) {
      span.startTimeUnixNano = String(BigInt(startMs + 1) * 1_000_000n);
      span.endTimeUnixNano = String(BigInt(startMs + 6) * 1_000_000n);
    }
    return { startMs, endMs: startMs + 10_000, sha256: write(file, document) };
  }
  const deploy = (gitSha, generation, offset) => ({ gitSha, generation, id: 'release-' + generation,
    artifactSha256: digest('synthetic artifact ' + gitSha), activatedAtMs: epoch + offset });
  const scope = { schemaVersion: 1, repositoryId: delivery.repositoryId, service: plan.service, environment: plan.environment, targetId: 'retry' };
  const record = { ...scope, deliveryDigest: delivery.digest, owners: { web: 'web-team' },
    baseline: deploy(baseline, 1, 0), candidate: deploy(candidate, 2, 20_000),
    before: sample(join(directory, 'before.json'), before, baseline, 1000),
    windows: [{ ...sample(join(directory, '1.json'), after, candidate, 21_000), trafficPercent: 10 },
      { ...sample(join(directory, '2.json'), (await retryExample(false))[3], candidate, 31_000), trafficPercent: 100 }] };
  write(join(directory, 'deployment.json'), record);
  const { incidentDigest } = readIncident(directory);
  const correctionRecord = { ...scope, incidentDigest, headSha: correction, pullRequest: 5, candidate: deploy(correction, 3, 50_000),
    windows: [{ ...sample(join(fix, '1.json'), corrected, correction, 51_000), trafficPercent: 100 }] };
  write(join(fix, 'deployment.json'), correctionRecord);
  const healthRecord = { ...scope, incidentDigest, candidate: { ...record.baseline, generation: 3, activatedAtMs: epoch + 50_000 },
    windows: [{ ...sample(join(health, '1.json'), (await retryExample(true))[2], baseline, 51_000), trafficPercent: 100 }] };
  write(join(health, 'deployment.json'), healthRecord);
  return { directory, fix, health, cwd, record, correctionRecord, healthRecord };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3) throw new Error('Supply a new directory or no arguments.');
  const destination = process.argv[2];
  const root = destination ? resolve(destination) : mkdtempSync(join(tmpdir(), 'changeplane-operations-'));
  if (destination) mkdirSync(root, { mode: 0o700 });
  try {
    const { directory, fix, health, cwd, record } = await createExercise(root);
    const traces = { service: record.service, environment: record.environment, revision: record.baseline.gitSha, file: join(directory, 'before.json') };
    const review = reviewRuntime({ cwd, traces, candidateFile: join(directory, '1.json') });
    const monitor = readMonitor(directory), incident = readIncident(directory), result = readIncident(directory, fix);
    const drill = runRollbackDrill(directory, health);
    console.log('M3', review.decision, '· peak requests', review.findings[0].baseline.directCalls.maximum, '→', review.findings[0].candidate.directCalls.maximum);
    console.log('M4', monitor.decision, '·', monitor.windows.length, 'windows ·', monitor.alerts.length, 'alert');
    console.log('M5', incident.decision, '·', incident.handoffs[0]?.owner, '· PR #4 → PR #5 ·', result.decision);
    console.log('M6', drill.decision, '·', drill.steps?.join(' → ') ?? drill.reason);
    console.log('Synthetic exercise only. No external calls, deployment or acceptance.');
    if (destination) console.log('Saved under', root);
  } finally {
    if (!destination) rmSync(root, { recursive: true, force: true });
  }
}
