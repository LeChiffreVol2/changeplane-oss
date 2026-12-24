// One synthetic issue with two independent Git branches, one failed check,
// a separate post-merge correction and independent disposable signer roles.
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { emptyTeam, transitionTeam, issuePlanDigest, deliveryDigest } from '../../community/team.js';
import { assignment } from '../../community/factory-client.js';
import { factoryBytes } from '../../community/factory-proof.js';
import { inspectFactory } from '../../community/factory.js';
import { fingerprint } from '../../community/monitor.js';
import { inventoryBytes } from '../../community/runtime-trust.js';
import { createRuntimeSensor } from '../../community/runtime-sensor.js';
import { readIncident } from '../../community/incident.js';
import { holdout } from './native-checks.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const load = url => readFileSync(new URL(url, import.meta.url), 'utf8');
const source = { api: load('src/api.mjs'), web: load('src/retry.mjs') };
const earlier = { api: 'export const retryable = status => status === 503;\n', web: source.web + '// Previous retry\n' };
const fast = source.web.replace('makeRetry(request) {', "makeRetry(request, mode) { if (mode === 'fast') return request;");
const broken = 'export const makeRetry = request => request;\n';
const env = { PATH: process.env.PATH, TMPDIR: tmpdir(), SystemRoot: process.env.SystemRoot,
  GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '' };
const checks = (headSha, conclusion = 'success') => [{ name: 'Behavior', source: 'github-actions',
  workflowPath: '.github/workflows/ci.yml', headSha, status: 'completed', conclusion }];
const save = (path, value) => {
  const bytes = JSON.stringify(value);
  const stage = path + '.tmp';
  writeFileSync(stage, bytes, { flag: 'wx', mode: 0o600 });
  renameSync(stage, path);
  return hash(bytes);
};

function history(cwd) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Example', '-c', 'user.email=example@example.test',
    '-c', 'core.hooksPath=' + devNull, '-c', 'commit.gpgSign=false', ...args], { cwd, env, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/example/retry.git');
  const commit = (name, content) => {
    writeFileSync(join(cwd, name), content);
    git('add', '-A');
    git('commit', '-qm', 'Synthetic ' + name);
    return git('rev-parse', 'HEAD');
  };
  save(join(cwd, '.changeplane.json'), JSON.parse(load('../community/policy.json')));
  writeFileSync(join(cwd, 'api.mjs'), earlier.api);
  const baseline = commit('web.mjs', earlier.web);
  git('switch', '-qc', 'changeplane/work/api-1');
  const api = commit('api.mjs', source.api);
  git('switch', '-qc', 'changeplane/work/web-1', 'main');
  const web = commit('web.mjs', broken);
  const revise = () => commit('web.mjs', fast);
  const merge = branch => {
    git('switch', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Synthetic merge', branch);
    return git('rev-parse', 'HEAD');
  };
  const correct = () => {
    git('switch', '-qc', 'correction');
    const headSha = commit('web.mjs', source.web);
    return { headSha, mergeCommitSha: merge('correction'), checks: checks(headSha), pullRequest: 6, owner: 'web-team' };
  };
  // Never evaluate a blob selected by a user. Verify exact known fixture
  // bytes and materialize only the reviewed example implementation.
  const artifact = (sha, webSource, apiSource = source.api) => {
    for (const [file, expected] of [['api.mjs', apiSource], ['web.mjs', webSource]]) {
      if (git('rev-parse', sha + ':' + file) !== createHash('sha1').update('blob ' + Buffer.byteLength(expected) + '\0' + expected).digest('hex')) {
        throw new Error('Unexpected synthetic source');
      }
    }
    return apiSource + '\n' + webSource;
  };
  return { baseline, api, web, revise, merge, correct, artifact };
}

function verifyArtifact(bytes) {
  const input = bytes + '\n' + holdout + `
    try { await checkRetry(makeRetry, retryable, verifyRetry); }
    catch (error) { if (error.code === 'ERR_ASSERTION') process.exit(42); throw error; }
  `;
  const child = spawnSync(process.execPath, ['--permission', '--input-type=module', '-'],
    { env: {}, input, timeout: 5000, maxBuffer: 8192 });
  if (child.error || child.signal || ![0, 42].includes(child.status)) throw new Error('Scenario harness unavailable');
  return child.status === 0;
}

export async function factoryExercise(root) {
  const [cwd, directory, stateDirectory] = ['checkout', 'evidence', 'state'].map(name => {
    const path = join(root, name);
    mkdirSync(path, { mode: 0o700 });
    return path;
  });
  const options = { cwd, directory, stateDirectory, trustFile: join(root, 'operator.json'),
    runtimeTrustFile: join(root, 'runtime.json') };
  const roles = ['client', 'verifier', 'build', 'deployment', 'traffic', 'sensor'];
  const keys = Object.fromEntries(roles.map(role => [role, generateKeyPairSync('ed25519')]));
  const publicKey = role => keys[role].publicKey.export({ format: 'jwk' }).x;
  const signed = (role, record) => ({ record, signature: sign(null, factoryBytes(role, record), keys[role].privateKey).toString('base64url') });
  const git = history(cwd);
  const { baseline } = git;
  const base = { baseSha: baseline, policySha: baseline };
  const plan = { issue: 1, issueId: 101, issueRevision: fingerprint('synthetic issue'), ...base, tasks: ['api', 'web'] };
  const contracts = plan.tasks.map(id => ({ id, title: 'Retry ' + id, issue: plan.issue, issueRevision: plan.issueRevision,
    paths: [id + '.mjs'], acceptanceCriteria: [id === 'api' ? 'Classify temporary failures.' : 'Coalesce retries and release after rejection.'] }));
  let team = transitionTeam(emptyTeam(7), { action: 'plan', tasks: contracts });
  plan.digest = issuePlanDigest(7, plan, team.tasks);
  team.issuePlans.push(plan);
  for (const task of plan.tasks) {
    const owner = task + '-team';
    team = transitionTeam(team, { action: 'claim', task, owner }, base);
    team = transitionTeam(team, { action: 'workspace', task, owner, workspaceId: randomUUID() });
    team = transitionTeam(team, { action: 'bind', task, pullRequest: task === 'web' ? 4 : 5 }, { headSha: git[task] });
  }
  const threads = { api: randomUUID(), web: randomUUID() };
  const pin = { schemaVersion: 1, epoch: 1, maxAgeSeconds: 3600, planDigest: plan.digest, threads,
    assignmentDigest: fingerprint(team.tasks.map(task => assignment(task, threads[task.id]))),
    scenarioDigest: hash(holdout), keys: Object.fromEntries(roles.slice(0, -1).map(role => [role, publicKey(role)])),
    allowNotify: true };
  const snapshot = { schemaVersion: 1, repository: 'example/retry', issue: 1, team, defaultSha: baseline,
    access: 'current', ci: { api: checks(git.api), web: checks(git.web, 'failure') }, client: { web: [] } };
  snapshot.started = Object.fromEntries(team.tasks.map(task => [task.id, signed('client', {
    subject: { repositoryId: 7, issueId: plan.issueId, issue: plan.issue, planDigest: plan.digest, epoch: pin.epoch,
      ...assignment(task, threads[task.id]) }, event: 'started', atMs: Date.now(), headSha: task.headSha })]));
  const web = team.tasks[1];
  web.handoff = { id: fingerprint(snapshot.ci.web), headSha: git.web, baseSha: baseline, outcome: 'INSPECT_FAILURE_EVIDENCE', status: 'pending' };
  function publish() {
    snapshot.observedAtMs = Date.now();
    pin.snapshotDigest = fingerprint(snapshot);
    save(join(directory, 'case.json'), snapshot);
    save(options.trustFile, pin);
  }
  const runtime = { schemaVersion: 1, publicKey: publicKey('sensor'), repositoryId: 7, targetId: 'retry',
    service: 'search', environment: 'local', epoch: 1, maxAgeSeconds: 3600, subjects: {} };
  save(options.runtimeTrustFile, runtime);
  publish();
  const inspect = () => inspectFactory(options);
  const notify = send => inspectFactory({ ...options, notifyTask: 'web' }, { notify: send });
  function acknowledge() {
    const file = readdirSync(stateDirectory).find(name => name.endsWith('.intent'));
    const intent = JSON.parse(readFileSync(join(stateDirectory, file)));
    const subject = { requestId: fingerprint(intent), ...intent.binding, headSha: intent.headSha };
    const ack = { subject, event: 'acknowledged', atMs: Date.now() };
    snapshot.client.web.push(signed('client', ack));
    publish();
  }
  function execute() {
    const ack = snapshot.client.web[0].record;
    web.headSha = git.revise();
    web.handoff = null;
    snapshot.ci.web = checks(web.headSha);
    snapshot.client.web.push(signed('client', { subject: ack.subject, event: 'executed', atMs: Date.now(),
      ackDigest: fingerprint(ack), resultSha: web.headSha }));
    publish();
  }
  function merge() {
    for (const task of team.tasks) {
      task.state = 'merged';
      task.mergeCommitSha = git.merge(task.branch);
    }
    snapshot.defaultSha = web.mergeCommitSha;
    const delivery = { kind: 'changeplane.issue-delivery', repository: snapshot.repository, repositoryId: 7,
      issue: plan.issue, issueId: plan.issueId, issueRevision: plan.issueRevision, planDigest: plan.digest,
      baseSha: snapshot.defaultSha, policySha: snapshot.defaultSha, readyForAcceptance: true, confirmed: false, blockers: [],
      tasks: team.tasks.map(({ id: task, state, headSha, pullRequest, mergeCommitSha, acceptanceCriteria }) =>
        ({ task, state, headSha, pullRequest, mergeCommitSha, acceptanceCriteria })) };
    delivery.digest = deliveryDigest(delivery);
    snapshot.delivery = delivery;
    publish();
  }
  // Materialize both artifacts from this exact Git history. The scenario
  // code lives outside the synthetic checkout and runs in a new process.
  const previousBytes = git.artifact(baseline, earlier.web, earlier.api);
  const previous = { id: 'release-1', generation: 1, gitSha: baseline,
    artifactSha256: hash(previousBytes), activatedAtMs: Date.now() - 5000 };
  async function release(correct = false) {
    const { delivery } = snapshot;
    const fix = correct ? { ...git.correct(), incidentDigest: readIncident(join(directory, 'rollout'),
      undefined, snapshot.repository, options.runtimeTrustFile).incidentDigest } : null;
    const gitSha = fix?.mergeCommitSha ?? delivery.baseSha;
    const bytes = git.artifact(gitSha, correct ? source.web : fast);
    const artifactSha256 = hash(bytes);
    const start = Date.now();
    const candidate = { id: correct ? 'release-3' : 'release-2', generation: correct ? 3 : 2, gitSha, artifactSha256, activatedAtMs: start };
    const subject = { epoch: pin.epoch, repositoryId: 7, planDigest: plan.digest,
      deliveryDigest: delivery.digest, gitSha, artifactSha256, incidentDigest: fix?.incidentDigest ?? null };
    const scope = { repositoryId: 7, targetId: 'retry', service: 'search', environment: 'local' };
    const target = { ...subject, service: scope.service, environment: scope.environment, targetId: scope.targetId, deployment: candidate };
    const role = correct ? 'correction' : 'rollout';
    const dir = join(directory, correct ? 'fix' : 'rollout');
    mkdirSync(dir, { mode: 0o700 });
    const rules = { deliveryDigest: delivery.digest, service: scope.service, environment: scope.environment, baseline, checks: [
      { task: 'api', criterion: 0, operation: 'api.classify', maxErrorFraction: 0 },
      { task: 'web', criterion: 0, operation: 'search.retry', maxDirectCalls: { operation: 'search.request', limit: 1 } },
    ] };
    pin.rulesDigest = fingerprint(rules);
    const combined = verifyArtifact(bytes);
    if (!combined) throw new Error('Combined scenario failed');
    async function sample(deployment, file, startMs, mode) {
      const implementation = deployment === previous ? previousBytes : bytes;
      const module = await import('data:text/javascript;base64,' + Buffer.from(implementation).toString('base64'));
      const sensor = createRuntimeSensor({ ...scope, deployment, revision: deployment.gitSha });
      for (let i = 0; i < 24; i++) {
        await sensor.observe('api.classify', () => {
          if (!module.retryable(503) || module.retryable(401)) sensor.markFailed();
        });
        await sensor.observe('search.retry', async () => {
          const retry = module.makeRetry(() => sensor.observe('search.request', async () => 'ok'), mode);
          await Promise.all([retry(), retry()]);
        });
      }
      const batch = sensor.drain();
      for (const span of batch.export.resourceSpans[0].scopeSpans[0].spans) {
        span.startTimeUnixNano = String(BigInt(startMs + 1) * 1_000_000n);
        span.endTimeUnixNano = String(BigInt(startMs + 4) * 1_000_000n);
      }
      return { startMs, endMs: startMs + 10, sha256: save(join(dir, file), batch) };
    }
    const record = { schemaVersion: 1, ...scope, candidate };
    if (correct) Object.assign(record, { incidentDigest: fix.incidentDigest, pullRequest: fix.pullRequest, headSha: fix.headSha });
    else {
      save(join(dir, 'delivery.json'), delivery);
      save(join(dir, 'checks.json'), rules);
      Object.assign(record, { baseline: previous, deliveryDigest: delivery.digest, owners: { api: 'api-team', web: 'web-team' },
        before: await sample(previous, 'before.json', start - 100, 'stable') });
    }
    record.windows = [{ ...await sample(candidate, '1.json', start, 'fast'), trafficPercent: 100 }];
    if (Date.now() < start + 11) await delay(12);
    const issuedAtMs = Date.now();
    const signedBytes = inventoryBytes({ role, epoch: runtime.epoch, issuedAtMs, rulesDigest: pin.rulesDigest, record });
    save(join(dir, 'deployment.json'), { record, issuedAtMs, signature: sign(null, signedBytes, keys.sensor.privateKey).toString('base64url') });
    runtime.subjects[role] = { deployment: candidate, minimumWindows: 1, prefixDigest: fingerprint(record) };
    pin.runtimeTrustDigest = fingerprint(runtime);
    save(options.runtimeTrustFile, runtime);
    const evidence = { artifactSha256,
      build: signed('build', { subject, atMs: start }),
      verifier: signed('verifier', { subject: { ...subject, scenarioDigest: pin.scenarioDigest }, atMs: start,
        results: plan.tasks.map(task => ({ task, criterion: 0, met: combined })) }),
      deployment: signed('deployment', { subject: target, atMs: start }),
      traffic: signed('traffic', { subject: { ...target, rulesDigest: pin.rulesDigest, inventoryDigest: fingerprint(record) },
        atMs: issuedAtMs, windows: record.windows.map(({ startMs, endMs, trafficPercent }) => ({ startMs, endMs, trafficPercent })) }),
    };
    if (fix) snapshot.correction = { ...fix, release: evidence, rollout: true };
    else Object.assign(snapshot, { release: evidence, rollout: true });
    snapshot.defaultSha = gitSha;
    pin.allowNotify = false;
    publish();
  }
  const negativeControl = () => verifyArtifact(source.api + '\n' + broken);
  return { inspect, notify, acknowledge, execute, merge, release, publish, pin, snapshot, options, signed, negativeControl };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3) throw new Error('Use a new directory or omit the argument.');
  const root = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), 'changeplane-factory-'));
  if (process.argv[2]) mkdirSync(root, { mode: 0o700 });
  try {
    const f = await factoryExercise(root);
    if (f.negativeControl()) throw new Error('Negative control missed');
    let notices = 0;
    const send = async () => { notices++; };
    const status = report => report.tasks.find(task => task.task === 'web').client.status;
    console.log('Synthetic issue and CI · broken retry rejected by independent test');
    console.log('Original client (simulated)', status(await f.notify(send)));
    f.acknowledge();
    console.log('Reopen local state', status(await f.inspect()));
    f.execute();
    console.log('Updated PR', status(await f.inspect()), '· notices', notices);
    f.merge();
    await f.release();
    const original = await f.inspect();
    console.log('Combined scenario', original.original.verified, '· sampled outcome', original.observedOutcome);
    await f.release(true);
    const result = await f.inspect();
    console.log('Correction observed', result.correctionObserved, '· human acceptance', result.humanAcceptance);
    console.log('Synthetic builds, deployments, traffic and keys. No real agent, GitHub or CD request.');
  } finally {
    if (!process.argv[2]) rmSync(root, { recursive: true, force: true });
  }
}
