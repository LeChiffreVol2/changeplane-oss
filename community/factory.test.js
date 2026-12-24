import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { factoryExercise } from '../examples/factory-retry/factory.mjs';
import { fingerprint } from './monitor.js';
import { inspectFactory } from './factory.js';
import { deliveryDigest, issuePlanDigest } from './team.js';
import { assignment } from './factory-client.js';
import { randomUUID } from 'node:crypto';

const invalid = { code: 'FACTORY_BINDING_INVALID' };
const proof = { code: 'FACTORY_PROOF_INVALID' };
const held = { code: 'FACTORY_HELD' };
const web = report => report.tasks.find(task => task.task === 'web').client;

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'changeplane-factory-case-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const fixture = await factoryExercise(root);
  const { cwd, stateDirectory, trustFile, runtimeTrustFile, directory } = fixture.options;
  const cli = (...args) => spawnSync(process.execPath, [resolve('bin/changeplane.js'), 'factory', directory, ...args], {
    cwd: root, env: { PATH: process.env.PATH, TMPDIR: tmpdir(), SystemRoot: process.env.SystemRoot,
      CHANGEPLANE_IMPACT_CHECKOUT: cwd, CHANGEPLANE_STATE_DIR: stateDirectory,
      CHANGEPLANE_FACTORY_TRUST_FILE: trustFile, CHANGEPLANE_RUNTIME_TRUST_FILE: runtimeTrustFile }, encoding: 'utf8' });
  async function delivered() {
    await fixture.notify(async () => {});
    fixture.acknowledge();
    fixture.execute();
    fixture.merge();
    await fixture.release();
  }
  return { ...fixture, cli, delivered };
}

function bindPlan(f) {
  const { team, started } = f.snapshot;
  const plan = team.issuePlans[0];
  plan.tasks = team.tasks.map(t => t.id).sort();
  f.pin.planDigest = plan.digest = issuePlanDigest(team.repositoryId, plan, team.tasks);
  f.pin.assignmentDigest = fingerprint(plan.tasks.map(id => assignment(team.tasks.find(t => t.id === id), f.pin.threads[id])));
  for (const task of team.tasks) {
    const record = started[task.id].record;
    started[task.id] = f.signed('client', { ...record, subject: {
      ...record.subject, planDigest: plan.digest, ...assignment(task, f.pin.threads[task.id]),
    } });
  }
  f.publish();
}

test('a single PR can be inspected with no authority to notify or accept', async t => {
  const f = await setup(t);
  f.snapshot.team.tasks.shift();
  for (const obj of [f.snapshot.ci, f.snapshot.started, f.pin.threads]) delete obj.api;
  bindPlan(f);
  const result = await f.inspect();
  assert.equal(result.tasks.length, 1);
  assert.equal(web(result).startConfirmed, true);
  assert.equal(result.authority.acceptanceAuthorized, false);
  await assert.rejects(f.notify(async () => assert.fail('unexpected dispatch')), held);
});

test('every task beyond the first pair needs its own scope, PR, workspace and destination', async t => {
  const f = await setup(t);
  const [api, web] = f.snapshot.team.tasks;
  const extra = { ...structuredClone(api), id: 'extra', branch: 'changeplane/work/extra-1',
    workspaceId: randomUUID(), pullRequest: 6, paths: ['extra.mjs'] };
  f.snapshot.team.tasks.push(extra);
  f.snapshot.started.extra = f.snapshot.started.api;
  f.snapshot.ci.extra = f.snapshot.ci.api;
  f.pin.threads.extra = randomUUID();
  bindPlan(f);
  const report = await f.inspect();
  assert.equal(report.tasks.length, 3);
  assert.notEqual(report.tasks.find(row => row.task === 'extra').ci.decision, 'EVIDENCE_SATISFIED');
  for (const key of ['paths', 'workspaceId', 'pullRequest']) {
    const before = extra[key];
    extra[key] = web[key];
    bindPlan(f);
    await assert.rejects(f.inspect());
    extra[key] = before;
  }
  f.pin.threads.extra = f.pin.threads.api;
  bindPlan(f);
  await assert.rejects(f.inspect(), invalid);
});

test('one issue, two PRs and a separate correction survive restart, duplicate events and a failed independent control', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network'); });
  const f = await setup(t);
  const first = await f.inspect();
  assert.equal(web(first).status, 'DIAGNOSIS_REQUESTED');
  assert.ok(first.tasks.every(task => task.client.startConfirmed));
  assert.equal(first.merged, false);
  assert.equal(f.negativeControl(), false);
  let sends = 0;
  const queued = await f.notify(async ({ thread, message }) => {
    sends++;
    assert.equal(thread, f.pin.threads.web);
    assert.match(message, /pull\/4/);
    assert.doesNotMatch(message, /thread|secret|web\.mjs|api\.mjs|privateKey/i);
  });
  assert.equal(web(queued).queued, true);
  assert.equal(web(queued).acknowledged, false);
  assert.equal(web(queued).agentExecutionConfirmed, false);
  const child = f.cli();
  assert.equal(child.status, 1, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), queued);
  await assert.rejects(f.notify(async () => sends++), held);
  assert.equal(sends, 1);
  f.acknowledge();
  const ack = JSON.parse(f.cli().stdout);
  assert.equal(web(ack).acknowledged, true);
  assert.equal(web(ack).executed, false);
  f.execute();
  const corrected = await f.inspect();
  assert.equal(web(corrected).agentExecutionConfirmed, true);
  assert.equal(web(corrected).descendantObserved, true);
  assert.ok(corrected.tasks.every(task => task.ci.decision === 'EVIDENCE_SATISFIED'));
  f.snapshot.client.web.reverse();
  f.snapshot.client.web.push(f.snapshot.client.web[0]);
  f.publish();
  assert.deepEqual(await f.inspect(), corrected);
  f.merge();
  const merged = await f.inspect();
  assert.equal(merged.merged, true);
  assert.equal(merged.deployed, false);
  assert.equal(merged.observedOutcome, 'UNOBSERVED');
  assert.equal(merged.humanAcceptance, 'PENDING');
  await f.release();
  const incident = await f.inspect();
  assert.equal(incident.deployed, true);
  assert.equal(incident.original.verified, true);
  assert.equal(incident.observedOutcome, 'INVESTIGATE');
  assert.equal(incident.original.criteria[0].observation, 'NO_SIGNAL_OBSERVED');
  assert.equal(incident.handoffs[0].owner, 'web-team');
  assert.deepEqual(incident.handoffs[0].signals, ['DIRECT_CALL_LIMIT_EXCEEDED']);
  assert.equal(incident.maintenance[0].action, 'ADD_REGRESSION_COVERAGE');
  assert.equal(incident.maintenance[0].advisory, true);
  await f.release(true);
  const fix = await f.inspect();
  assert.equal(fix.correction.pullRequest, 6);
  assert.equal(fix.incidentDigest, incident.incidentDigest);
  assert.equal(fix.correctionObserved, true);
  assert.equal(fix.observedOutcome, 'NO_SIGNAL_OBSERVED');
  assert.equal(fix.original.outcome, 'INVESTIGATE');
  assert.equal(fix.decision, 'HELD');
  assert.deepEqual(fix.gaps.map(gap => gap.code), ['HUMAN_REVIEW_REQUIRED']);
  assert.equal(fix.authority.acceptanceAuthorized, false);
  assert.equal(fix.authority.mergeAuthorized, false);
  const text = f.cli('--format', 'text');
  assert.match(text.stdout, /human acceptance PENDING/);
  assert.doesNotMatch(JSON.stringify(fix), /privateKey|traceId|threadDigest|workspaceId|signature"|publicKey/);
  assert.equal(network.mock.callCount(), 0);
});

test('a lost response and concurrent delivery never cause a second writer or a blind resend', async t => {
  const f = await setup(t);
  let sends = 0;
  const send = async () => { sends++; throw new Error('private-marker'); };
  const attempts = await Promise.allSettled([f.notify(send), f.notify(send)]);
  assert.ok(attempts.every(item => item.status === 'rejected'));
  assert.equal(sends, 1);
  const report = await f.inspect();
  assert.equal(web(report).status, 'DELIVERY_UNKNOWN');
  await assert.rejects(f.notify(send), held);
  f.acknowledge();
  assert.equal(web(await f.inspect()).queued, false);
  f.execute();
  assert.equal(web(await f.inspect()).agentExecutionConfirmed, true);
  assert.equal(sends, 1);
});

test('process termination after durable intent and before queue confirmation holds on the next process', async t => {
  const f = await setup(t);
  const file = new URL('./factory.js', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import {inspectFactory} from ' + JSON.stringify(file) + '; await inspectFactory(' +
      JSON.stringify({ ...f.options, notifyTask: 'web' }) + ',{notify:async()=>process.exit(39)});'],
  { env: { PATH: process.env.PATH, TMPDIR: tmpdir(), SystemRoot: process.env.SystemRoot }, encoding: 'utf8' });
  assert.equal(child.status, 39, child.stderr);
  const report = JSON.parse(f.cli().stdout);
  assert.equal(web(report).status, 'DELIVERY_UNKNOWN');
  await assert.rejects(f.notify(async () => assert.fail('second delivery')), held);
  const intent = readdirSync(f.options.stateDirectory).find(name => name.endsWith('.intent'));
  writeFileSync(join(f.options.stateDirectory, intent), '{');
  await assert.rejects(f.notify(async () => assert.fail('corrupt intent')), { code: 'INPUT_INVALID' });
});

test('a descendant alone, execution without acknowledgement and replay for another workspace cannot confirm execution', async t => {
  const f = await setup(t);
  await f.notify(async () => {});
  f.acknowledge();
  f.execute();
  const [ack, execution] = f.snapshot.client.web;
  f.snapshot.client.web = [];
  f.publish();
  const moved = web(await f.inspect());
  assert.equal(moved.descendantObserved, true);
  assert.equal(moved.agentExecutionConfirmed, false);
  f.snapshot.client.web = [execution];
  f.publish();
  await assert.rejects(f.inspect(), proof);
  f.snapshot.client.web = [ack, f.signed('client', { ...execution.record, resultSha: f.snapshot.defaultSha })];
  f.publish();
  const unmatched = web(await f.inspect());
  assert.equal(unmatched.status, 'RESULT_UNMATCHED');
  assert.equal(unmatched.executed, true);
  assert.equal(unmatched.agentExecutionConfirmed, false);
  f.snapshot.client.web = [ack, execution];
  f.snapshot.client.web[0].record.subject.workspaceId = f.snapshot.team.tasks[0].workspaceId;
  f.publish();
  await assert.rejects(f.inspect(), proof);
});

test('rate limits, revocation, stale snapshot, changed plan, thread and pin substitution suspend all notifications', async t => {
  const f = await setup(t);
  const send = async () => assert.fail('unauthorized notice');
  for (const access of ['rate_limited', 'revoked', 'unknown']) {
    f.snapshot.access = access;
    f.publish();
    assert.equal((await f.inspect()).gaps[0].code, access.toUpperCase());
    await assert.rejects(f.notify(send), held);
  }
  f.snapshot.access = 'current';
  f.pin.allowNotify = false;
  f.publish();
  await assert.rejects(f.notify(send), held);
  f.pin.allowNotify = true;
  f.snapshot.observedAtMs -= 4_000_000;
  f.pin.snapshotDigest = fingerprint(f.snapshot);
  writeFileSync(join(f.options.directory, 'case.json'), JSON.stringify(f.snapshot));
  writeFileSync(f.options.trustFile, JSON.stringify(f.pin));
  assert.equal((await f.inspect()).gaps[0].code, 'STALE_SNAPSHOT');
  const task = f.snapshot.team.tasks[1];
  task.paths.push('new.mjs');
  f.publish();
  await assert.rejects(f.notify(send), invalid);
  task.paths.pop();
  f.pin.threads.web = f.pin.threads.api;
  f.publish();
  await assert.rejects(f.inspect(), invalid);
  const inside = join(f.options.directory, 'pin.json');
  writeFileSync(inside, JSON.stringify(f.pin));
  await assert.rejects(inspectFactory({ ...f.options, trustFile: inside }), invalid);
  assert.deepEqual(readdirSync(f.options.stateDirectory), []);
});

test('a changed CI revision, missing start receipt and altered operator snapshot never initiate a handback', async t => {
  const f = await setup(t);
  const send = async () => assert.fail('unauthorized notice');
  const [check] = f.snapshot.ci.web;
  const head = check.headSha;
  check.headSha = f.snapshot.defaultSha;
  f.publish();
  await assert.rejects(f.notify(send), held);
  check.headSha = head;
  delete f.snapshot.started.web;
  f.publish();
  await assert.rejects(f.notify(send), held);
  assert.ok((await f.inspect()).gaps.some(item => item.code === 'START_UNCONFIRMED'));
  writeFileSync(join(f.options.directory, 'case.json'), JSON.stringify({ ...f.snapshot, access: 'private-marker' }));
  const cli = f.cli();
  assert.equal(cli.status, 2);
  assert.doesNotMatch(cli.stderr, /private-marker|changeplane-factory-case-/);
  assert.deepEqual(readdirSync(f.options.stateDirectory), []);
});

test('each independent role is required, scoped and bound to the exact build, scenario and traffic window', async t => {
  const f = await setup(t);
  await f.delivered();
  const release = f.snapshot.release;
  for (const [role, gap] of [['build', 'BUILD_MISSING'], ['verifier', 'VERIFICATION_MISSING'],
    ['deployment', 'DEPLOYMENT_MISSING'], ['traffic', 'TRAFFIC_MISSING']]) {
    const saved = release[role];
    delete release[role];
    f.publish();
    const report = await f.inspect();
    assert.ok(report.gaps.some(item => item.code === gap));
    if (role === 'traffic') assert.equal(report.original.trafficObserved, false);
    if (role === 'deployment') assert.equal(report.deployed, false);
    release[role] = f.signed('client', saved.record);
    f.publish();
    await assert.rejects(f.inspect(), proof);
    release[role] = saved;
  }
  for (const [role, change] of [
    ['verifier', record => { record.subject.scenarioDigest = '2'.repeat(64); }],
    ['build', record => { record.subject.artifactSha256 = '1'.repeat(64); }],
    ['deployment', record => { record.subject.environment = 'elsewhere'; }],
    ['traffic', record => { record.windows[0].trafficPercent = 10; }],
  ]) {
    const saved = release[role];
    const record = structuredClone(saved.record);
    change(record);
    release[role] = f.signed(role, record);
    f.publish();
    await assert.rejects(f.inspect(), proof);
    release[role] = saved;
  }
  const bad = structuredClone(release.verifier.record);
  bad.results[0].met = false;
  release.verifier = f.signed('verifier', bad);
  f.publish();
  const failed = await f.inspect();
  assert.equal(failed.original.verified, false);
  assert.ok(failed.gaps.some(item => item.code === 'SCENARIO_FAILED' && item.task === 'api'));
  f.pin.keys.build = f.pin.keys.client;
  f.publish();
  await assert.rejects(f.inspect(), invalid);
});

test('a repository receipt never overrides an incident or transfers to the correction revision', async t => {
  const f = await setup(t);
  await f.delivered();
  const { delivery, team } = f.snapshot;
  const receipt = { digest: delivery.digest, policySha: delivery.policySha, baseSha: delivery.baseSha, confirmedBy: 'reviewer',
    acceptedCriteria: [{ task: 'api', criterion: 0 }] };
  delivery.confirmed = true;
  team.issuePlans[0].receipt = delivery.receipt = receipt;
  f.publish();
  await assert.rejects(f.inspect(), invalid);
  receipt.acceptedCriteria.push({ task: 'web', criterion: 0 });
  f.publish();
  const report = await f.inspect();
  assert.equal(report.humanAcceptance, 'RECORDED_FOR_DELIVERY');
  assert.equal(report.observedOutcome, 'INVESTIGATE');
  assert.equal(report.decision, 'HELD');
  await f.release(true);
  const fixed = await f.inspect();
  assert.equal(fixed.humanAcceptance, 'EARLIER_REVISION_ONLY');
  assert.equal(fixed.decision, 'HELD');
  const current = structuredClone(delivery);
  current.baseSha = current.policySha = f.snapshot.defaultSha;
  current.digest = deliveryDigest(current);
  f.snapshot.currentDelivery = current;
  f.publish();
  await assert.rejects(f.inspect(), invalid);
  team.issuePlans[0].receipt = current.receipt = { ...receipt, digest: current.digest, baseSha: current.baseSha, policySha: current.policySha };
  f.publish();
  const reviewed = await f.inspect();
  assert.equal(reviewed.humanAcceptance, 'RECORDED_FOR_DELIVERY');
  assert.equal(reviewed.currentDeliveryDigest, current.digest);
  assert.equal(reviewed.decision, 'REVIEW_EVIDENCE');
  assert.equal(reviewed.authority.issueWriteAuthorized, false);
  f.snapshot.correction.checks[0].headSha = delivery.baseSha;
  f.publish();
  const stale = await f.inspect();
  assert.equal(stale.correctionObserved, false);
  f.snapshot.correction.incidentDigest = '8'.repeat(64);
  f.publish();
  await assert.rejects(f.inspect(), proof);
});

test('a changed runtime policy and replaced sensor window are refused on a clean restart', async t => {
  const f = await setup(t);
  await f.delivered();
  const { directory, runtimeTrustFile } = f.options;
  const original = readFileSync(runtimeTrustFile);
  const modified = JSON.parse(original);
  modified.maxAgeSeconds++;
  writeFileSync(runtimeTrustFile, JSON.stringify(modified));
  await assert.rejects(f.inspect(), proof);
  writeFileSync(runtimeTrustFile, original);
  writeFileSync(join(directory, 'rollout', '1.json'), '{}');
  await assert.rejects(f.inspect(), { code: 'EVIDENCE_CHANGED' });
});

test('a later merge containing the first PR in its ancestry cannot replace that PR merge receipt', async t => {
  const f = await setup(t);
  await f.delivered();
  const [api, ui] = f.snapshot.team.tasks;
  api.mergeCommitSha = ui.mergeCommitSha;
  f.publish();
  await assert.rejects(f.inspect(), invalid);
});

test('before PR binding, report the unassigned workspace and the existing writer without notifying another client', async t => {
  const f = await setup(t);
  const [api, ui] = f.snapshot.team.tasks;
  Object.assign(api, { state: 'planned', owner: null, workspaceId: null, pullRequest: null, headSha: null });
  Object.assign(ui, { state: 'active', pullRequest: null, headSha: null, handoff: null });
  delete f.snapshot.started;
  delete f.snapshot.ci;
  delete f.pin.threads;
  delete f.pin.assignmentDigest;
  f.publish();
  const report = await f.inspect();
  assert.deepEqual(report.gaps.map(item => item.code), ['WORKSPACE_MISSING', 'PR_UNBOUND']);
  assert.equal(report.gaps[1].owner, 'web-team');
  assert.match(f.cli('--format', 'text').stdout, /awaiting PR/);
  await assert.rejects(f.notify(async () => assert.fail('second writer')), held);
});

test('changed trusted policy on the default branch stops continuation without creating an intent', async t => {
  const f = await setup(t);
  const { cwd, stateDirectory } = f.options;
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Example', '-c', 'user.email=example@example.test',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=' + join(cwd, 'absent'), ...args],
  { env: { PATH: process.env.PATH, TMPDIR: tmpdir(), SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: '' }, cwd, encoding: 'utf8' }).trim();
  git('switch', '-q', 'main');
  writeFileSync(join(cwd, '.changeplane.json'), '{}');
  git('commit', '-qam', 'Synthetic control change');
  f.snapshot.defaultSha = git('rev-parse', 'HEAD');
  f.publish();
  assert.equal((await f.inspect()).gaps[0].code, 'POLICY_CHANGED');
  await assert.rejects(f.notify(async () => assert.fail('unauthorized notice')), held);
  assert.deepEqual(readdirSync(stateDirectory), []);
});
