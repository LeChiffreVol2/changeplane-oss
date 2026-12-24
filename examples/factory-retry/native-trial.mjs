// Optional operator-only qualification. Only scratch Git objects and the
// two built-in tasks are supported. No credential, remote or repository input.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { tmpdir, devNull } from 'node:os';
import { fileURLToPath } from 'node:url';
import { canonical } from '../../community/core.js';
import { assignment } from '../../community/factory-client.js';
import { digest, factoryBytes, positive, requireCase, same, sha } from '../../community/factory-proof.js';
import { nativeTurn, privateDigest } from '../../community/factory-native.js';
import { atomicFile, flushPath, recoveryLog, withRecoveryLock } from '../../community/factory-recovery.js';
import { advanceCampaign, gitCommand, publishMerge, runtimeDigest, syncRepository } from './native-recovery.mjs';
import { inspectFactory } from '../../community/factory.js';
import { fingerprint } from '../../community/monitor.js';
import { issueRevision } from '../../community/repository-issue.js';
import { readBoundedJson } from '../../community/rollout.js';
import { emptyTeam, transitionTeam, issuePlanDigest } from '../../community/team.js';
import { admit, exercise, holdout } from './native-checks.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = path => readBoundedJson(path, { noFollow: true });
const write = (path, body) => writeFileSync(path, body, { flag: 'wx', mode: 0o600, flush: true });
function syncOperator(root) {
  const fd = openSync(join(root, 'operator'), 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function save(path, value) {
  const tmp = path + '.next';
  write(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}
const ids = ['api', 'web'];
const pr = { api: 1, web: 2 };
const branch = id => 'changeplane/work/' + id + '-1';
const ref = id => 'refs/pull/' + pr[id] + '/head';
const issue = { number: 1, title: 'Retry temporary failures without concurrent duplicates', criteria: {
  api: 'Only status codes 408, 429, 500, 502, 503 and 504 are retryable.',
  web: 'Share one pending request and allow retry after success or rejection.',
} };
export function syntheticIssue() {
  return { id: 1, number: issue.number, title: issue.title, body: Object.values(issue.criteria).join('\n'),
    labels: [], state: 'open', repository_url: 'https://api.github.com/repos/example/local-retry' };
}
const git = (cwd, ...args) => gitCommand(cwd, args);

function prepare(root, binary, publicKey) {
  requireCase(isAbsolute(root) && isAbsolute(binary) && lstatSync(binary).isFile());
  mkdirSync(root, { mode: 0o700 });
  const dir = name => { const path = join(root, name); mkdirSync(path, { mode: 0o700 }); return path; };
  const cwd = dir('checkout');
  dir('state'); dir('evidence'); dir('tests'); dir('operator');
  for (const id of ids) dir('client-' + id);
  git(cwd, 'init', '-q', '-b', 'main');
  // Identity metadata for the offline reader only. Transport permits local files only.
  git(cwd, 'remote', 'add', 'origin', 'https://github.com/example/local-retry.git');
  git(cwd, 'remote', 'set-url', '--push', 'origin', devNull);
  save(join(cwd, '.changeplane.json'), { team: { enabled: true, maxActive: 2 },
    protectedPaths: { requireApproval: ['issue.json'], block: ['secrets/**'] },
    evidence: { requiredChecks: [{ name: 'Behavior', appSlug: 'local-harness' }] } });
  save(join(cwd, 'issue.json'), issue);
  git(cwd, 'add', '--', 'issue.json', '.changeplane.json');
  git(cwd, 'commit', '-qm', 'Local issue #1 and independent policy');
  const baseSha = git(cwd, 'rev-parse', 'HEAD');
  const plan = { issue: 1, issueId: 1, issueRevision: issueRevision(syntheticIssue()), baseSha, policySha: baseSha, tasks: ids };
  const tasks = ids.map(id => ({ id, title: issue.title + ' ' + id, paths: [id + '.mjs'], issue: 1,
    issueRevision: plan.issueRevision, acceptanceCriteria: [issue.criteria[id]] }));
  let team = transitionTeam(emptyTeam(1), { action: 'plan', tasks });
  plan.digest = issuePlanDigest(1, plan, team.tasks);
  team.issuePlans.push(plan);
  const threads = {};
  for (const id of ids) {
    const owner = 'local-' + id;
    team = transitionTeam(team, { action: 'claim', task: id, owner }, plan);
    team = transitionTeam(team, { action: 'workspace', task: id, owner, workspaceId: randomUUID() });
    threads[id] = randomUUID();
    const checkout = dir('writer-' + id);
    git(cwd, 'clone', '-q', '--no-hardlinks', '--local', cwd, checkout);
    git(checkout, 'switch', '-qc', branch(id));
  }
  const keys = { client: publicKey.export({ format: 'jwk' }).x };
  // No one can issue deployment receipts with these discarded keys.
  for (const role of ['verifier', 'build', 'deployment', 'traffic']) {
    keys[role] = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x;
  }
  const pin = { schemaVersion: 1, epoch: 1, maxAgeSeconds: 900, planDigest: plan.digest, threads,
    keys, scenarioDigest: hash(holdout), allowNotify: true };
  const snapshot = { schemaVersion: 1, repository: 'example/local-retry', issue: 1, team, defaultSha: baseSha,
    access: 'current', ci: {}, started: {}, client: { api: [], web: [] } };
  return { pin, snapshot, deadline: Date.now() + 900_000, binaryDigest: privateDigest(binary, 20_000_000),
    tasks: {}, notices: 0, runs: [], stopped: [] };
}

function paths(root) {
  return { cwd: join(root, 'checkout'), directory: join(root, 'evidence'),
    stateDirectory: join(root, 'state'), trustFile: join(root, 'operator', 'pin.json') };
}
function publish(options, state) {
  state.snapshot.observedAtMs = Date.now();
  state.pin.snapshotDigest = fingerprint(state.snapshot);
  save(join(options.directory, 'case.json'), state.snapshot);
  save(options.trustFile, state.pin);
}

function localHead(root, id, head, base) {
  const cwd = join(root, 'checkout'), worker = join(root, 'writer-' + id);
  requireCase(git(cwd, 'rev-parse', 'refs/heads/main') === base
    && git(cwd, 'rev-parse', 'refs/heads/' + branch(id)) === head
    && git(worker, 'symbolic-ref', '--short', 'HEAD') === branch(id)
    && git(worker, 'rev-parse', 'HEAD') === head && !git(worker, 'status', '--porcelain')
    && git(cwd, 'rev-parse', ref(id)) === head);
}

function commit(root, id, proposal, old, { deadline, snapshot: { defaultSha: base } }) {
  const worker = join(root, 'writer-' + id), cwd = join(root, 'checkout');
  const file = id + '.mjs';
  if (old) localHead(root, id, old, base);
  else requireCase(git(cwd, 'rev-parse', 'refs/heads/main') === base
    && git(worker, 'symbolic-ref', '--short', 'HEAD') === branch(id)
    && git(worker, 'rev-parse', 'HEAD') === base && !git(worker, 'status', '--porcelain'));
  const code = admit(id, proposal);
  requireCase(Date.now() < deadline);
  if (old && git(worker, 'show', old + ':' + file) === code.trimEnd()) return old;
  const tmp = join(worker, file + '.next');
  write(tmp, code);
  renameSync(tmp, join(worker, file));
  git(worker, 'add', '--', file);
  git(worker, 'commit', '-qm', 'Local issue #1 ' + id + (old ? ' revision' : ' proposal'), '--', file);
  const head = git(worker, 'rev-parse', 'HEAD');
  requireCase(git(worker, 'diff-tree', '--name-only', '-r', '--no-commit-id', head) === file);
  git(cwd, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', worker,
    'refs/heads/' + branch(id) + ':refs/heads/' + branch(id));
  git(cwd, 'update-ref', ref(id), head, old ?? '0'.repeat(40));
  localHead(root, id, head, base);
  return head;
}

function testHead(root, id, headSha, state) {
  const code = git(join(root, 'checkout'), 'show', headSha + ':' + id + '.mjs');
  const failure = exercise({ [id]: code }, join(root, 'tests'));
  state.snapshot.ci[id] = [{ name: 'Behavior', source: 'local-harness', status: 'completed', headSha,
    conclusion: failure ? 'failure' : 'success' }];
  state.tasks[id].failure = failure;
  state.tasks[id].revisions.push({ headSha, sourceDigest: hash(code + '\n'), failure });
  return failure;
}

function ownerKey(root, pin) {
  const path = join(root, 'operator', 'client.pem');
  const file = lstatSync(path);
  requireCase(file.isFile() && file.size < 1024 && !(file.mode & 0o077));
  const key = createPrivateKey(readFileSync(path));
  requireCase(createPublicKey(key).export({ format: 'jwk' }).x === pin.keys.client);
  return key;
}
const receipt = (key, record) => ({ record, signature: sign(null, factoryBytes('client', record), key).toString('base64url') });
const clientDir = (root, id) => join(root, 'client-' + id);

async function begin(root, binary, turn, durable, volume) {
  const { privateKey: key, publicKey } = generateKeyPairSync('ed25519');
  const state = prepare(root, binary, publicKey);
  const { pin, snapshot, deadline } = state;
  const options = paths(root);
  for (const id of ids) {
    const job = { task: id, attempt: 0, thread: pin.threads[id], checkpoint: null, failure: null,
      requestId: fingerprint([pin.planDigest, id, pin.threads[id]]) };
    const run = await turn({ binary, directory: clientDir(root, id), job, deadline });
    const headSha = commit(root, id, run.proposal, null, state);
    state.runs.push({ task: id, attempt: 0, pid: run.pid, checkpoint: run.checkpoint });
    snapshot.team = transitionTeam(snapshot.team, { action: 'bind', task: id, pullRequest: pr[id] }, { headSha });
    const task = snapshot.team.tasks.find(item => item.id === id);
    const subject = { repositoryId: 1, issueId: 1, issue: 1, planDigest: pin.planDigest, epoch: pin.epoch, ...assignment(task, job.thread) };
    snapshot.started[id] = receipt(key, { subject, event: 'started', atMs: Date.now(), headSha });
    state.tasks[id] = { checkpoint: run.checkpoint, revisions: [] };
    if (testHead(root, id, headSha, state)) {
      task.handoff = { id: fingerprint(snapshot.ci[id]), headSha, baseSha: snapshot.defaultSha,
        outcome: 'INSPECT_FAILURE_EVIDENCE', status: 'pending' };
    }
  }
  requireCase(state.tasks.web.failure === 'DUPLICATE_REQUEST');
  pin.assignmentDigest = fingerprint(snapshot.team.tasks.map(task => assignment(task, pin.threads[task.id])));
  publish(options, state);
  for (const id of ids) {
    const item = state.tasks[id];
    if (!item.failure) continue;
    const report = await inspectFactory({ ...options, notifyTask: id }, { notify: async ({ thread, message }) => {
      const requestId = /Request ([a-f0-9]{64})\./u.exec(message)?.[1];
      requireCase(thread === pin.threads[id] && requestId);
      item.job = { task: id, attempt: 1, thread, checkpoint: item.checkpoint, requestId, failure: item.failure };
      write(join(clientDir(root, id), 'request.json'), JSON.stringify(item.job));
      state.notices++;
    } });
    const client = report.tasks.find(task => task.task === id).client;
    requireCase(client.queued && client.requestId === item.job.requestId);
    const subject = { ...snapshot.started[id].record.subject, headSha: client.originalHead, requestId: client.requestId };
    const stopped = await turn({ binary, directory: clientDir(root, id), job: item.job, interrupt: true, deadline }, () => {
      const ack = receipt(key, { subject, event: 'acknowledged', atMs: Date.now() });
      snapshot.client[id].push(ack);
      publish(options, state);
    });
    requireCase(stopped.signal === 'SIGKILL' && stopped.checkpoint === item.checkpoint);
    state.stopped.push({ task: id, ...stopped });
  }
  pin.allowNotify = false;
  publish(options, state);
  const report = await inspectFactory(options);
  for (const { task } of state.stopped) {
    requireCase(report.tasks.find(item => item.task === task).client.status === 'ACKNOWLEDGED');
  }
  const paused = { status: 'PAUSED_AFTER_ACK', deadline, notices: state.notices, stopped: state.stopped, tasks: report.tasks };
  write(join(root, 'paused.json'), JSON.stringify(paused, null, 2) + '\n');
  const seal = lock => {
    if (lock) {
      state.durable = { version: 2, root: fingerprint(realpathSync(root)), lease: lock.identity,
        runtime: runtimeDigest(), paused: fingerprint(paused), ...(volume ? { volume: volume.id } : {}) };
      for (const id of ids) {
        flushPath(join(clientDir(root, id), 'session.json'));
        flushPath(clientDir(root, id));
        syncRepository(join(root, 'writer-' + id));
      }
      syncRepository(options.cwd);
      flushPath(options.directory);
      flushPath(options.stateDirectory);
      flushPath(root);
      flushPath(dirname(root));
    }
    write(join(root, 'operator', 'paused.json'), JSON.stringify({ state,
      signature: sign(null, Buffer.from(canonical(state)), key).toString('base64url') }));
    write(join(root, 'operator', 'client.pem'), key.export({ type: 'pkcs8', format: 'pem' }));
    syncOperator(root);
    if (lock) {
      lock.sync();
      recoveryLog(root, lock, state, true, false, undefined, volume).append('READY', state, {}, key);
    }
  };
  if (durable) await withRecoveryLock(root, true, seal);
  else seal();
  return paused;
}

async function resume(root, binary, turn, stage, fault, expected, volume) {
  requireCase(isAbsolute(root) && isAbsolute(binary) && lstatSync(root).isDirectory() && !(lstatSync(root).mode & 0o077));
  const options = paths(root);
  const { state, signature } = json(join(root, 'operator', 'paused.json'));
  const { pin, snapshot, deadline } = state;
  requireCase(verify(null, Buffer.from(canonical(state)), createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: pin.keys.client }, format: 'jwk' }), Buffer.from(signature, 'base64url')));
  if (state.durable) {
    requireCase(turn === nativeTurn && state.durable.version === 2
      && state.durable.root === fingerprint(realpathSync(root)) && state.durable.runtime === runtimeDigest()
      && state.durable.paused === fingerprint(json(join(root, 'paused.json')))
      && state.binaryDigest === privateDigest(binary, 20_000_000) && pin.scenarioDigest === hash(holdout));
    return withRecoveryLock(root, false, async lock => {
      const campaign = fingerprint(state);
      requireCase(same(lock.identity, state.durable.lease)
        && (stage !== 'restart' || expected === campaign)
        && same({ state, signature }, json(join(root, 'operator', 'paused.json'))));
      const log = recoveryLog(root, lock, state, false, stage === 'status', fault, volume);
      const pem = join(root, 'operator', 'client.pem');
      if (log.current.phase === 'SEALED') {
        const result = json(join(root, 'result.json'));
        requireCase(log.current.detail.result === fingerprint(result)
          && (result.status !== 'LOCAL_BEHAVIOR_OBSERVED'
            || log.current.detail.bundle === privateDigest(join(root, 'local-issue.bundle'))));
      }
      if (stage === 'status') {
        const { phase, atMs } = log.current;
        const complete = phase === 'SEALED';
        const inWindow = Date.now() >= atMs && Date.now() < deadline;
        const active = ['IN_FLIGHT', 'STREAMING'].includes(phase);
        return { status: complete ? 'SEALED' : inWindow ? 'CHECKPOINT_FOUND' : 'HELD', phase, atMs, deadline,
          campaign, pendingRepair: log.pending, notices: state.notices,
          attemptsReserved: log.history.filter(h => h.phase === 'IN_FLIGHT').length,
          responsible: 'local operator', nextAction: complete ? 'Read the recorded trial result. The campaign is closed.'
            : !inWindow ? 'Inspect the clock and original deadline. Leave the repository unchanged.'
            : active ? 'Use recover. The unfinished attempt counts and its incomplete output will be discarded.'
            : 'Use recover to recheck the original assignment and Git state before continuing.' };
      }
      if (log.current.phase === 'SEALED') {
        if (lstatSync(pem, { throwIfNoEntry: false })) {
          ownerKey(root, pin);
          unlinkSync(pem);
          syncOperator(root);
          lock.sync();
        }
        if (stage === 'restart') return { status: 'ALREADY_SEALED', campaign };
        throw new Error('CAMPAIGN_SEALED');
      }
      log.guard();
      requireCase(stage === 'recover' || stage === 'restart' || log.history.length === 1);
      const key = ownerKey(root, pin);
      const context = { root, options, binary, anchor: state, lock, log, key, fault, receipt, localHead, testHead };
      const finalState = await advanceCampaign(context);
      const result = await finish(root, finalState, context);
      const bundle = result.status === 'LOCAL_BEHAVIOR_OBSERVED' ? privateDigest(join(root, 'local-issue.bundle')) : null;
      lock.sync();
      log.append('SEALED', finalState, { result: fingerprint(result), bundle }, key);
      fault?.('SEALED');
      unlinkSync(pem);
      syncOperator(root);
      lock.sync();
      return result;
    });
  }
  requireCase(stage === 'resume' && !fault);
  requireCase(state.binaryDigest === privateDigest(binary, 20_000_000) && Date.now() < deadline && pin.scenarioDigest === hash(holdout)
    && same(pin, json(options.trustFile)) && same(snapshot, json(join(options.directory, 'case.json'))));
  const report = await inspectFactory(options);
  const key = ownerKey(root, pin);
  for (const id of ids) {
    const item = state.tasks[id];
    const directory = clientDir(root, id);
    requireCase(privateDigest(join(directory, 'session.json')) === item.checkpoint);
    localHead(root, id, item.revisions[0].headSha, snapshot.defaultSha);
    if (item.failure) {
      const client = report.tasks.find(task => task.task === id).client;
      requireCase(client.status === 'ACKNOWLEDGED' && client.requestId === item.job.requestId
        && same(item.job, json(join(directory, 'request.json'))));
    }
  }
  // One owner per checkpoint. A second crash during generation has an
  // unknown effect and must never cause a second automatic invocation.
  write(join(root, 'operator', 'resume.claim'), fingerprint(state));
  unlinkSync(join(root, 'operator', 'client.pem'));
  syncOperator(root);
  for (const id of ids) {
    const item = state.tasks[id];
    if (!item.failure) continue;
    const task = snapshot.team.tasks.find(task => task.id === id);
    const [ack] = snapshot.client[id];
    for (let attempt = 1; item.failure && attempt <= 2; attempt++) {
      localHead(root, id, task.headSha, snapshot.defaultSha);
      requireCase(state.binaryDigest === privateDigest(binary, 20_000_000));
      const job = { ...item.job, attempt, checkpoint: item.checkpoint, failure: item.failure };
      const run = await turn({ binary, directory: clientDir(root, id), job, deadline });
      requireCase(run.pid !== state.stopped.find(entry => entry.task === id).pid);
      state.runs.push({ task: id, attempt, pid: run.pid, restored: item.checkpoint, checkpoint: run.checkpoint });
      item.checkpoint = run.checkpoint;
      try { admit(id, run.proposal); }
      catch {
        // Rejected syntax still consumed an attempt. Never place those bytes
        // in a checkout or send an invented test failure back to the model.
        state.runs.at(-1).rejected = 'UNSUPPORTED_MODULE';
        item.failure = 'INVALID_RESULT';
        continue;
      }
      task.headSha = commit(root, id, run.proposal, task.headSha, state);
      testHead(root, id, task.headSha, state);
    }
    task.handoff = null;
    if (task.headSha !== ack.record.subject.headSha) {
      snapshot.client[id].push(receipt(key, { event: 'executed', atMs: Date.now(), subject: ack.record.subject,
        ackDigest: fingerprint(ack.record), resultSha: task.headSha }));
    }
  }
  for (const task of snapshot.team.tasks) localHead(root, task.id, task.headSha, snapshot.defaultSha);
  publish(options, state);
  return finish(root, state);
}

async function finish(root, state, context) {
  const { pin, snapshot, deadline } = state;
  const options = paths(root);
  const final = await inspectFactory(options);
  let integration = null;
  if (final.tasks.length === ids.length && final.tasks.every(task => !state.tasks[task.task].failure
    && task.ci.decision === 'EVIDENCE_SATISFIED'
    && (!state.tasks[task.task].job || task.client.agentExecutionConfirmed))) {
    const { cwd } = options;
    const heads = ids.map(id => git(cwd, 'rev-parse', ref(id)));
    requireCase(same(heads, final.tasks.map(task => task.headSha)));
    const testSha = publishMerge(cwd, heads, context);
    const modules = Object.fromEntries(ids.map(id => [id, git(cwd, 'show', testSha + ':' + id + '.mjs')]));
    for (const id of ids) requireCase(hash(modules[id] + '\n') === state.tasks[id].revisions.at(-1).sourceDigest);
    const failure = exercise(modules, join(root, 'tests'));
    requireCase(git(cwd, 'rev-parse', 'main') === snapshot.defaultSha && Date.now() < deadline);
    integration = { testSha, heads, scenarioDigest: pin.scenarioDigest, failure };
  }
  const result = { status: integration && !integration.failure ? 'LOCAL_BEHAVIOR_OBSERVED' : 'HELD',
    kind: 'changeplane.local-agent-trial', issue: 1, planDigest: pin.planDigest, baseSha: snapshot.defaultSha,
    binaryDigest: state.binaryDigest, notices: state.notices, stopped: state.stopped, runs: state.runs,
    tasks: final.tasks.map(item => ({ ...item, revisions: state.tasks[item.task].revisions })),
    integration, authority: final.authority, merged: final.merged, deployed: final.deployed,
    observedOutcome: final.observedOutcome, humanAcceptance: final.humanAcceptance,
    gaps: final.gaps, responsible: final.responsible, nextAction: final.nextAction,
    limitation: 'Local issue and PR refs, guided synthetic retry problem, on-device proposals and local checks only.' };
  if (context) {
    result.recovery = { version: 2, history: context.log.history, deadline,
      interrupted: state.runs.filter(run => run.rejected === 'INTERRUPTED').length };
    const exhausted = final.tasks.filter(task => state.tasks[task.task].failure);
    if (exhausted.length) {
      result.responsible = exhausted[0].owner;
      result.nextAction = 'Inspect the two consumed attempts with the task owner. The campaign cannot restart.';
      result.gaps = [...exhausted.map(task => ({ code: 'ATTEMPTS_EXHAUSTED', task: task.task,
        owner: task.owner, nextAction: result.nextAction })), ...result.gaps.filter(gap => gap.code !== 'ACKNOWLEDGED')];
    }
    context.log.guard();
  }
  if (result.status === 'LOCAL_BEHAVIOR_OBSERVED') {
    const target = join(root, 'local-issue.bundle');
    const temp = target + '.' + randomUUID();
    gitCommand(options.cwd, ['bundle', 'create', temp, 'refs/heads/main',
      ref('api'), ref('web'), 'refs/changeplane/test-merge/1'], context);
    flushPath(temp);
    if (context && lstatSync(target, { throwIfNoEntry: false })) {
      requireCase(privateDigest(target) === privateDigest(temp));
      unlinkSync(temp);
    } else renameSync(temp, target);
    flushPath(root);
  }
  const output = join(root, 'result.json');
  if (context && lstatSync(output, { throwIfNoEntry: false })) requireCase(same(result, json(output)));
  else atomicFile(output, JSON.stringify(result, null, 2) + '\n', context?.fault, 'RESULT');
  context?.fault?.('RESULT');
  return result;
}

function verifyTurns(task, before, runs, stopped) {
  const turns = runs.filter(run => run.task === task.task);
  const initial = task.revisions[0];
  requireCase(turns.length >= 1 && turns.length <= 3 && positive(turns[0].pid)
    && turns[0].attempt === 0 && digest(turns[0].checkpoint) && !turns[0].rejected
    && turns.filter(run => !run.rejected).length === task.revisions.length
    && task.client.startConfirmed && before.client.startConfirmed && before.ci.testedHead === initial.headSha);
  if (!initial.failure) {
    requireCase(turns.length === 1 && before.client.status === 'NO_REQUEST' && same(before.client, task.client)
      && same(before.ci, task.ci));
    return;
  }
  const stop = stopped.find(event => event.task === task.task);
  requireCase(stop?.signal === 'SIGKILL' && positive(stop.pid) && stop.checkpoint === turns[0].checkpoint
    && turns.length > 1 && before.client.status === 'ACKNOWLEDGED' && before.ci.decision === 'REVIEW_REQUIRED'
    && before.client.originalHead === initial.headSha && digest(before.client.requestId)
    && before.client.queued && before.client.acknowledged && !before.client.executed
    && !before.client.descendantObserved && !before.client.agentExecutionConfirmed
    && same(task.client, { ...before.client, status: 'EXECUTION_MATCHED', descendantObserved: true,
      executed: true, agentExecutionConfirmed: true }) && task.headSha !== initial.headSha);
  for (let n = 1; n < turns.length; n++) {
    const turn = turns[n];
    if (turn.rejected === 'INTERRUPTED') {
      requireCase(turn.attempt === n && n === 1 && n < turns.length - 1 && (positive(turn.pid) || turn.pid === null)
        && turn.restored === turns[0].checkpoint && turn.checkpoint === turn.restored);
      continue;
    }
    requireCase(turn.attempt === n && positive(turn.pid) && turn.pid !== stop.pid && digest(turn.checkpoint)
      && turn.restored === turns[n - 1].checkpoint && turn.checkpoint !== turn.restored
      && (turn.rejected === undefined || (turn.rejected === 'UNSUPPORTED_MODULE' && n < turns.length - 1)));
  }
}

// Recheck a trusted local trial in an empty Git object store. A replay can
// validate recorded behavior and graph consistency, never model authorship.
export function replayTrial(directory) {
  const root = resolve(directory);
  const result = json(join(root, 'result.json')), paused = json(join(root, 'paused.json'));
  const bundle = join(root, 'local-issue.bundle');
  const stat = lstatSync(bundle);
  requireCase(stat.isFile() && stat.size <= 1_000_000 && result.kind === 'changeplane.local-agent-trial'
    && result.status === 'LOCAL_BEHAVIOR_OBSERVED' && result.issue === 1 && result.merged === false
    && result.deployed === false && result.humanAcceptance === 'PENDING' && result.authority?.advisory === true
    && Object.entries(result.authority).every(([key, value]) => key === 'advisory' || value === false)
    && digest(result.planDigest) && digest(result.binaryDigest)
    && result.integration?.failure === null && result.integration.scenarioDigest === hash(holdout)
    && paused.status === 'PAUSED_AFTER_ACK' && same(paused.stopped, result.stopped)
    && result.notices === paused.notices && result.notices === result.stopped.length && result.notices >= 1
    && result.tasks.length === 2 && paused.tasks.length === 2 && result.runs.length <= 6
    && result.runs.every(run => ids.includes(run.task)) && result.tasks[1].revisions[0].failure === 'DUPLICATE_REQUEST'
    && same(result.stopped.map(stop => stop.task), result.tasks.filter(t => t.revisions[0].failure).map(t => t.task)));
  const lost = result.runs.filter(run => run.rejected === 'INTERRUPTED');
  if (lost.length || result.recovery) {
    const { version, history, deadline, interrupted } = result.recovery;
    requireCase([1, 2].includes(version) && deadline === paused.deadline && interrupted === lost.length
      && history.length <= 40 && history[0].phase === 'READY' && history.at(-1).phase === 'FINALIZING'
      && history.filter(h => h.phase === 'IN_FLIGHT').length === result.runs.length - 2
      && history.filter(h => h.phase === 'INTERRUPTED').length === interrupted
      && history.filter(h => h.phase === 'GENERATED').length === result.runs.length - 2 - interrupted
      && history.every((h, i) => h.sequence === i && digest(h.digest) && h.atMs >= (history[i-1]?.atMs ?? deadline - 900_000)
        && h.atMs <= deadline));
  }
  const cwd = mkdtempSync(join(tmpdir(), 'changeplane-native-replay-'));
  try {
    git(cwd, 'init', '-q', '--bare');
    git(cwd, 'bundle', 'verify', bundle);
    const references = new Map(git(cwd, 'bundle', 'unbundle', bundle).split('\n').map(line => line.split(' ').reverse()));
    const { heads, testSha } = result.integration;
    requireCase(sha(testSha) && sha(result.baseSha) && heads.length === 2 && heads.every(sha)
      && references.size === 4 && references.get('refs/heads/main') === result.baseSha
      && references.get('refs/changeplane/test-merge/1') === testSha
      && same(JSON.parse(git(cwd, 'show', result.baseSha + ':issue.json')), issue)
      && git(cwd, 'rev-list', '--parents', '-n', '1', testSha) === [testSha, ...heads].join(' ')
      && git(cwd, 'merge-tree', '--write-tree', ...heads) === git(cwd, 'rev-parse', testSha + '^{tree}'));
    const modules = {};
    for (const [i, id] of ids.entries()) {
      const task = result.tasks[i], before = paused.tasks[i], head = heads[i];
      requireCase(task.task === id && before.task === id && task.pullRequest === pr[id] && before.pullRequest === pr[id]
        && task.headSha === head && references.get(ref(id)) === head && task.ci.testedHead === head
        && task.ci.decision === 'EVIDENCE_SATISFIED' && before.headSha === task.revisions[0].headSha
        && task.revisions.length >= 1 && task.revisions.length <= 3 && task.revisions.at(-1).failure === null);
      verifyTurns(task, before, result.runs, result.stopped);
      let previous = result.baseSha;
      for (const revision of task.revisions) {
        const current = revision.headSha;
        requireCase(sha(current) && (current === previous || (
          git(cwd, 'rev-list', '--parents', '-n', '1', current) === current + ' ' + previous
          && git(cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', current) === id + '.mjs')));
        const source = git(cwd, 'show', current + ':' + id + '.mjs');
        requireCase(hash(source + '\n') === revision.sourceDigest && exercise({ [id]: source }, cwd) === revision.failure);
        previous = current;
      }
      modules[id] = git(cwd, 'show', testSha + ':' + id + '.mjs');
      requireCase(previous === head && hash(modules[id] + '\n') === task.revisions.at(-1).sourceDigest);
    }
    requireCase(exercise(modules, cwd) === null);
    return { status: 'LOCAL_BEHAVIOR_REPLAYED', heads, testSha, notifications: result.notices,
      limitation: 'Rechecked local Git and behavior only. Process and model identity are recorded observations.' };
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

export async function restartTrial(root, binary, campaign) {
  requireCase(digest(campaign));
  return resume(root, binary, nativeTurn, 'restart', undefined, campaign);
}

// VM-only Retry rehearsal. The guest initiates every boot and owns the
// journal. The host retains the isolated model, signing key and Git clones.
export async function bootTrial(root, binary, volume) {
  requireCase(isAbsolute(root) && isAbsolute(binary) && digest(volume.id));
  if (!volume.records.length) {
    requireCase(!lstatSync(root, { throwIfNoEntry: false }));
    await begin(root, binary, nativeTurn, true, volume);
  }
  const campaign = JSON.parse(volume.records[0]).body.origin;
  requireCase(digest(campaign));
  return resume(root, binary, nativeTurn, 'restart', undefined, campaign, volume);
}

export async function runTrial(stage, root, binary, turn = nativeTurn, fault) {
  requireCase(['start', 'start-durable', 'resume', 'recover', 'status'].includes(stage) && isAbsolute(root) && isAbsolute(binary));
  if (stage.startsWith('start')) return begin(root, binary, turn, stage === 'start-durable');
  return resume(root, binary, turn, stage, fault);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const replay = process.argv[2] === 'replay';
    if (process.argv.length !== (replay ? 4 : 5)) throw new Error();
    process.umask(0o077);
    const result = replay ? replayTrial(process.argv[3]) : await runTrial(...process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    if (result.status === 'HELD') process.exitCode = 1;
  } catch (error) {
    console.error(error?.message === 'NATIVE_TURN_UNAVAILABLE' ? 'Native agent unavailable or checkpoint rejected.'
      : 'Local trial held. Inspect the original journal, deadline and Git heads. Only durable trials support recover.');
    process.exitCode = 2;
  }
}
