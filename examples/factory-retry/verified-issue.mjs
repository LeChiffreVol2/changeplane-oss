// A closed local exercise. Never import a customer checkout or execute a
// proposal in this process. Only the bounded retry harness evaluates code.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { factoryBytes, openCase, requireCase, same } from '../../community/factory-proof.js';
import { inspectFactory } from '../../community/factory.js';
import { reviewIssue } from '../../community/factory-review.js';
import { fingerprint } from '../../community/monitor.js';
import { inventoryBytes } from '../../community/runtime-trust.js';
import { createRuntimeSensor } from '../../community/runtime-sensor.js';
import { operateTeam } from '../../community/team-github.js';
import { readBoundedJson } from '../../community/rollout.js';
import { exercise } from './native-checks.mjs';
import { gitCommand } from './native-recovery.mjs';
import { replayTrial, runTrial, syntheticIssue } from './native-trial.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = path => readBoundedJson(path, { noFollow: true });
const save = (path, data) => {
  const bytes = JSON.stringify(data);
  writeFileSync(path, bytes, { mode: 0o600, flag: 'wx', flush: true });
  return hash(bytes);
};
const file = data => {
  const body = Buffer.from(JSON.stringify(data));
  return { type: 'file', encoding: 'base64', size: body.length, content: body.toString('base64') };
};

// Serve local Git observations through the very same GET-only verification
// code used on GitHub. Transport, plan approval and merge authority are simulated.
function localReads(snapshot, git) {
  const { team, repository, defaultSha } = snapshot;
  const repo = { full_name: repository, id: team.repositoryId, default_branch: 'main' };
  const revision = fingerprint(team).slice(0, 40);
  const root = '/repos/' + repository;
  return { repository, root, async request(method, path) {
    requireCase(method === 'GET' && path.startsWith(root));
    const key = path.slice(root.length);
    if (!key) return repo;
    if (key === '/issues/1') return syntheticIssue();
    if (key === '/commits/main') return { sha: defaultSha };
    if (key === '/contents/.changeplane.json?ref=' + defaultSha) return file(JSON.parse(git('show', defaultSha + ':.changeplane.json')));
    if (key === '/git/ref/heads/changeplane/team-state') return { ref: 'refs/heads/changeplane/team-state', object: { type: 'commit', sha: revision } };
    if (key === '/contents/team.json?ref=' + revision) return file(team);
    if (key === '/git/commits/' + revision) return { tree: { sha: revision } };
    for (const task of team.tasks) {
      if (key === '/pulls/' + task.pullRequest) return { number: task.pullRequest, id: task.pullRequest + 100,
        state: 'closed', merged: true, merge_commit_sha: task.mergeCommitSha,
        head: { sha: task.headSha, ref: task.branch, repo }, base: { sha: defaultSha, ref: 'main', repo } };
      if (key === '/compare/' + task.mergeCommitSha + '...' + defaultSha) {
        git('merge-base', '--is-ancestor', task.mergeCommitSha, defaultSha);
        return { status: task.mergeCommitSha === defaultSha ? 'identical' : 'ahead' };
      }
    }
    throw new Error('UNEXPECTED_LOCAL_READ');
  } };
}

async function simulateRelease(options, snapshot, pin, git, regression) {
  const dir = join(options.directory, 'rollout');
  mkdirSync(dir, { mode: 0o700 });
  const { delivery, defaultSha: gitSha } = snapshot;
  const modules = Object.fromEntries(['api', 'web'].map(id => [id, git('show', gitSha + ':' + id + '.mjs') + '\n']));
  requireCase(exercise(modules, dir) === null);
  const artifactSha256 = hash(JSON.stringify(modules));
  const keys = {};
  for (const role of ['build', 'verifier', 'deployment', 'traffic', 'sensor']) {
    const pair = generateKeyPairSync('ed25519');
    keys[role] = pair.privateKey;
    if (role !== 'sensor') pin.keys[role] = pair.publicKey.export({ format: 'jwk' }).x;
    else keys.public = pair.publicKey.export({ format: 'jwk' }).x;
  }
  const signed = (role, record) => ({ record, signature: sign(null, factoryBytes(role, record), keys[role]).toString('base64url') });
  const scope = { repositoryId: delivery.repositoryId, targetId: 'retry', service: 'search', environment: 'local' };
  const baseline = snapshot.team.issuePlans[0].baseSha;
  const start = Date.now();
  const previous = { id: 'fixture-1', generation: 1, gitSha: baseline, activatedAtMs: start - 200,
    artifactSha256: hash(git('show', baseline + ':issue.json')) };
  const candidate = { id: 'fixture-2', generation: 2, gitSha, artifactSha256, activatedAtMs: start };
  const rules = { deliveryDigest: delivery.digest, service: scope.service, environment: scope.environment, baseline, checks: [
    { task: 'api', criterion: 0, operation: 'api.classify', maxErrorFraction: 0 },
    { task: 'web', criterion: 0, operation: 'search.retry', maxDirectCalls: { operation: 'search.request', limit: 1 } },
  ] };
  pin.rulesDigest = fingerprint(rules);
  // A controlled synthetic downstream retry duplicates a request even when
  // the exact combined source passed. No assertion about real user traffic.
  async function sample(deployment, filename, startMs, duplicate) {
    const sensor = createRuntimeSensor({ ...scope, deployment, revision: deployment.gitSha });
    for (let i = 0; i < 24; i++) {
      await sensor.observe('api.classify', async () => true);
      await sensor.observe('search.retry', async () => {
        await sensor.observe('search.request', async () => true);
        if (duplicate) await sensor.observe('search.request', async () => true);
      });
    }
    const batch = sensor.drain();
    for (const span of batch.export.resourceSpans[0].scopeSpans[0].spans) {
      span.startTimeUnixNano = String(BigInt(startMs + 1) * 1_000_000n);
      span.endTimeUnixNano = String(BigInt(startMs + 4) * 1_000_000n);
    }
    return { startMs, endMs: startMs + 10, sha256: save(join(dir, filename), batch) };
  }
  const record = { schemaVersion: 1, ...scope, candidate, baseline: previous, deliveryDigest: delivery.digest,
    owners: Object.fromEntries(snapshot.team.tasks.map(t => [t.id, t.owner])),
    before: await sample(previous, 'before.json', start - 100, false),
    windows: [{ ...await sample(candidate, '1.json', start, regression), trafficPercent: 100 }] };
  await delay(12);
  const issuedAtMs = Date.now(), epoch = pin.epoch;
  const bytes = inventoryBytes({ role: 'rollout', epoch, issuedAtMs, rulesDigest: pin.rulesDigest, record });
  save(join(dir, 'delivery.json'), delivery);
  save(join(dir, 'checks.json'), rules);
  save(join(dir, 'deployment.json'), { record, issuedAtMs, signature: sign(null, bytes, keys.sensor).toString('base64url') });
  const runtime = { schemaVersion: 1, publicKey: keys.public, ...scope, epoch, maxAgeSeconds: pin.maxAgeSeconds,
    subjects: { rollout: { deployment: candidate, minimumWindows: 1, prefixDigest: fingerprint(record) } } };
  save(options.runtimeTrustFile, runtime);
  pin.runtimeTrustDigest = fingerprint(runtime);
  const subject = { epoch, repositoryId: delivery.repositoryId, planDigest: pin.planDigest,
    deliveryDigest: delivery.digest, gitSha, artifactSha256, incidentDigest: null };
  const target = { ...subject, ...scope, deployment: candidate };
  snapshot.release = { artifactSha256, build: signed('build', { subject, atMs: start }),
    verifier: signed('verifier', { subject: { ...subject, scenarioDigest: pin.scenarioDigest }, atMs: start,
      results: delivery.tasks.map(t => ({ task: t.task, criterion: 0, met: true })) }),
    deployment: signed('deployment', { subject: target, atMs: start }),
    traffic: signed('traffic', { subject: { ...target, rulesDigest: pin.rulesDigest, inventoryDigest: fingerprint(record) },
      atMs: issuedAtMs, windows: [{ startMs: start, endMs: start + 10, trafficPercent: 100 }] }) };
  snapshot.rollout = true;
}

export async function verifiedIssue(origin, binary, root, regression = true) {
  requireCase([origin, binary, root].every(isAbsolute));
  const status = await runTrial('status', origin, binary);
  requireCase(status.status === 'SEALED' && status.notices === 1);
  const replay = replayTrial(origin);
  const input = { cwd: join(origin, 'checkout'), stateDirectory: join(origin, 'state'), directory: join(origin, 'evidence'),
    trustFile: join(origin, 'operator', 'pin.json') };
  const original = openCase(input);
  const snapshot = structuredClone(original.snapshot), pin = structuredClone(original.pin);
  const initial = await inspectFactory(input);
  const result = json(join(origin, 'result.json'));
  requireCase(snapshot.repository === 'example/local-retry' && snapshot.team.repositoryId === 1
    && result.planDigest === pin.planDigest && result.baseSha === snapshot.defaultSha && result.recovery?.interrupted === 1
    && same(replay.heads, initial.tasks.map(t => t.headSha)) && initial.tasks[1].client.agentExecutionConfirmed);
  const paused = json(join(origin, 'operator', 'paused.json')).state.snapshot;
  snapshot.synthetic = true;
  snapshot.failedCi = { web: paused.ci.web };
  mkdirSync(root, { mode: 0o700 });
  const dir = name => { const target = join(root, name); mkdirSync(target, { mode: 0o700 }); return target; };
  const options = { cwd: dir('checkout'), directory: dir('evidence'), stateDirectory: dir('state'),
    trustFile: join(root, 'operator.json'), runtimeTrustFile: join(root, 'runtime.json') };
  for (const name of readdirSync(input.stateDirectory)) {
    requireCase(/^factory-[a-f0-9]{64}\.(intent|queued)$/u.test(name));
    save(join(options.stateDirectory, name), json(join(input.stateDirectory, name)));
  }
  const git = (...args) => gitCommand(options.cwd, args);
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/example/local-retry.git');
  git('remote', 'set-url', '--push', 'origin', 'disabled');
  git('bundle', 'unbundle', join(origin, 'local-issue.bundle'));
  for (const task of snapshot.team.tasks) {
    const tree = git('merge-tree', '--write-tree', snapshot.defaultSha, task.headSha);
    task.mergeCommitSha = git('commit-tree', tree, '-p', snapshot.defaultSha, '-p', task.headSha, '-m', 'Simulated GitHub merge');
    task.state = 'merged';
    snapshot.defaultSha = task.mergeCommitSha;
  }
  requireCase(git('rev-parse', snapshot.defaultSha + '^{tree}') === git('rev-parse', replay.testSha + '^{tree}'));
  git('update-ref', 'refs/heads/main', snapshot.defaultSha, '0'.repeat(40));
  const api = localReads(snapshot, git);
  snapshot.delivery = await operateTeam({ api, command: { action: 'delivery', issue: snapshot.issue } });
  requireCase(snapshot.delivery.readyForAcceptance && !snapshot.delivery.confirmed);
  await simulateRelease(options, snapshot, pin, git, regression);
  const team = await operateTeam({ api, command: { action: 'verify', issue: snapshot.issue,
    signedRollout: { directory: join(options.directory, 'rollout'), trustFile: options.runtimeTrustFile } } });
  save(join(options.directory, 'verification.json'), team);
  snapshot.observedAtMs = Date.now();
  pin.snapshotDigest = fingerprint(snapshot);
  pin.review = { evidence: 'synthetic', verificationDigest: fingerprint(team), recoveries: ['web'] };
  save(join(options.directory, 'case.json'), snapshot);
  save(options.trustFile, pin);
  original.recheck();
  const report = await reviewIssue(options);
  return { options, api, report };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 5) throw new Error();
    const { report } = await verifiedIssue(...process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = 1; // Synthetic evidence always needs review.
  } catch {
    console.error('Exercise held. Check the original sealed trial, runtime and exact heads.');
    process.exitCode = 2;
  }
}
