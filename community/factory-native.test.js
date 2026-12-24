import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTurn, privateDigest } from './factory-native.js';
import { atomicFile, withRecoveryLock } from './factory-recovery.js';
import { reviewIssue } from './factory-review.js';
import { fingerprint } from './monitor.js';
import { verifiedIssue } from '../examples/factory-retry/verified-issue.mjs';
import { loginPlan } from '../examples/factory-retry/native-login.mjs';
import { admit, exercise } from '../examples/factory-retry/native-checks.mjs';
import { bootTrial, replayTrial, runTrial } from '../examples/factory-retry/native-trial.mjs';

const api = 'export function retryable(status) { return [408,429,500,502,503,504].includes(status); }';
const broken = 'export function makeRetry(request) { return request; }';
const unstored = 'export function makeRetry(request) { let pending; return function(){if(!pending) { return Promise.resolve().then(request).finally(()=>{pending=undefined;}); } return pending;}; }';
const fixed = unstored.replace('return Promise', 'pending = Promise');
const hash = value => createHash('sha256').update(value).digest('hex');
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'changeplane-native-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// Predictable protocol peer for CI. The real Swift model runs only on
// explicit operator request. This peer still dies at the actual OS boundary.
function peer(path, wrong = false) {
  const binary = join(path, 'test-client.cjs');
  writeFileSync(binary, '#!' + process.execPath + '\n' + `
    const fs = require('node:fs'), { createHash } = require('node:crypto');
    let job;
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      if (!job) {
        job = JSON.parse(line);
        if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.OPENAI_API_KEY || process.env.FACTORY_TEST_PRIVATE) process.exit(16);
        console.log(JSON.stringify({event:'ready',thread:job.thread,requestId:${wrong ? "'wrong'" : 'job.requestId'},checkpoint:job.checkpoint}));
        return;
      }
      if (line !== 'generate ' + job.requestId) process.exit(17);
      if (job.stream) console.log(JSON.stringify({event:'generating',thread:job.thread,requestId:job.requestId,bytes:8}));
      if (job.stream) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
      const proposal = job.task === 'api' ? ${JSON.stringify(api)} : [${[broken, unstored, fixed].map(item => JSON.stringify(item)).join(',')}][job.attempt];
      const bytes = JSON.stringify({thread:job.thread,proposal});
      fs.writeFileSync('session.json',bytes);
      console.log(JSON.stringify({event:'proposal',thread:job.thread,requestId:job.requestId,proposal,
        checkpoint:createHash('sha256').update(bytes).digest('hex')}));
    });
  `, { mode: 0o700 });
  return binary;
}

test('native retry checks detect the specific broken promise and handler patterns before any repair', t => {
  const cwd = scratch(t);
  assert.equal(exercise({ web: broken }, cwd), 'DUPLICATE_REQUEST');
  assert.equal(exercise({ web: unstored }, cwd), 'PENDING_NOT_STORED');
  assert.equal(exercise({ web: 'export function makeRetry(request) {return Promise.resolve().then(request);}' }, cwd), 'HANDLER_NOT_RETURNED');
  assert.equal(exercise({ api: 'export function retryable(status){return false;}' }, cwd), 'HTTP_CLASSIFICATION');
  assert.equal(exercise({ api, web: fixed }, cwd), null);
  for (const value of ['process.exit(0)', 'import("node:fs")', 'request.constructor()', 'eval()', 'request[pending]', 'globalThis']) {
    assert.throws(() => admit('web', 'export function makeRetry(request){return ' + value + ';}'));
  }
  assert.throws(() => admit('api', broken));
});

test('the peer cannot acknowledge a different request or inherit credentials', { skip: process.platform === 'win32' }, async t => {
  const directory = scratch(t), binary = peer(directory, true);
  const job = { task: 'web', thread: 'local', attempt: 0, requestId: hash('job'), checkpoint: null };
  let acknowledgements = 0;
  await assert.rejects(nativeTurn({ directory, binary, job, deadline: Date.now() + 5000 },
    () => acknowledgements++), /NATIVE_TURN_UNAVAILABLE/);
  assert.equal(acknowledgements, 0);
  assert.equal(existsSync(join(directory, 'session.json')), false);
});

test('native protocol peer dies after ack, refuses tampering and resumes only once on the same local PR', { skip: process.platform === 'win32' }, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'trial');
  process.env.FACTORY_TEST_PRIVATE = 'private-marker';
  t.after(() => { delete process.env.FACTORY_TEST_PRIVATE; });
  const paused = await runTrial('start', root, binary);
  assert.equal(paused.status, 'PAUSED_AFTER_ACK');
  assert.equal(paused.notices, 1);
  assert.equal(paused.stopped[0].signal, 'SIGKILL');
  assert.equal(paused.tasks[1].client.acknowledged, true);
  assert.equal(paused.tasks[1].client.executed, false);
  const checkpoint = join(root, 'client-web', 'session.json');
  const saved = readFileSync(checkpoint);
  writeFileSync(checkpoint, '{}');
  await assert.rejects(runTrial('resume', root, binary));
  assert.equal(existsSync(join(root, 'operator', 'resume.claim')), false);
  writeFileSync(checkpoint, saved);
  const receipt = join(root, 'operator', 'paused.json');
  const bytes = readFileSync(receipt);
  const altered = JSON.parse(bytes);
  altered.state.deadline += 1000;
  writeFileSync(receipt, JSON.stringify(altered));
  await assert.rejects(runTrial('resume', root, binary));
  writeFileSync(receipt, bytes);
  const checkout = join(root, 'checkout');
  const changeBranch = sha => execFileSync('git', ['-C', checkout, 'update-ref', 'refs/heads/changeplane/work/web-1', sha]);
  changeBranch(paused.tasks[0].headSha);
  await assert.rejects(runTrial('resume', root, binary));
  assert.equal(existsSync(join(root, 'operator', 'resume.claim')), false);
  changeBranch(paused.tasks[1].headSha);
  const contenders = await Promise.allSettled([runTrial('resume', root, binary), runTrial('resume', root, binary)]);
  assert.equal(contenders.filter(turn => turn.status === 'rejected').length, 1);
  const final = contenders.find(turn => turn.status === 'fulfilled').value;
  assert.equal(final.status, 'LOCAL_BEHAVIOR_OBSERVED');
  assert.equal(final.runs[2].restored, paused.stopped[0].checkpoint);
  assert.equal(final.tasks[1].client.requestId, paused.tasks[1].client.requestId);
  assert.equal(final.tasks[1].client.agentExecutionConfirmed, true);
  assert.deepEqual(final.tasks[1].revisions.map(item => item.failure), ['DUPLICATE_REQUEST', 'PENDING_NOT_STORED', null]);
  assert.deepEqual(final.integration.heads, final.tasks.map(task => task.headSha));
  assert.equal(final.merged, false);
  assert.equal(final.observedOutcome, 'UNOBSERVED');
  assert.equal(final.responsible, 'repository reviewer');
  assert.deepEqual(final.gaps.map(gap => gap.code), ['MERGE_PENDING']);
  assert.equal(existsSync(join(root, 'operator', 'client.pem')), false);
  assert.equal(readdirSync(join(root, 'state')).length, 2);
  assert.doesNotMatch(JSON.stringify(final), /private-marker|transcript|privateKey|proposal"|workspaceId/);
  const after = privateDigest(checkpoint);
  await assert.rejects(runTrial('resume', root, binary));
  assert.equal(privateDigest(checkpoint), after);
  assert.equal(replayTrial(root).testSha, final.integration.testSha);
  for (const mutate of [
    result => { result.runs[2].restored = hash('different-session'); },
    result => result.integration.heads.reverse(),
    result => result.runs.pop(),
    result => { result.tasks[1].client.executed = false; },
    result => { result.authority.mergeAuthorized = true; },
    result => { result.humanAcceptance = 'ACCEPTED'; },
  ]) {
    const modified = structuredClone(final);
    mutate(modified);
    writeFileSync(join(root, 'result.json'), JSON.stringify(modified));
    assert.throws(() => replayTrial(root));
  }
});

test('legacy clients cannot be retried or assigned to a second writer after interruption', { skip: process.platform === 'win32' }, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'lost');
  await runTrial('start', root, binary);
  let attempts = 0;
  const lost = async () => { attempts++; throw new Error('Interrupted'); };
  await assert.rejects(runTrial('resume', root, binary, lost), /Interrupted/);
  await assert.rejects(runTrial('resume', root, binary, lost));
  assert.equal(attempts, 1);
  assert.equal(existsSync(join(root, 'operator', 'resume.claim')), true);
  assert.equal(existsSync(join(root, 'operator', 'client.pem')), false);
});

test('rejected proposals consume the original two attempts and cannot publish integration evidence', { skip: process.platform === 'win32' }, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'exhausted');
  const paused = await runTrial('start', root, binary);
  const invalid = async input => ({ ...await nativeTurn(input), proposal: 'export function makeRetry(){return globalThis;}' });
  const result = await runTrial('resume', root, binary, invalid);
  assert.equal(result.status, 'HELD');
  assert.equal(result.integration, null);
  assert.equal(result.tasks[1].client.executed, false);
  assert.equal(result.tasks[1].headSha, paused.tasks[1].headSha);
  assert.deepEqual(result.runs.filter(turn => turn.rejected).map(turn => turn.attempt), [1, 2]);
  assert.equal(existsSync(join(root, 'local-issue.bundle')), false);
  await assert.rejects(runTrial('resume', root, binary));
});

const posix = { skip: process.platform === 'win32' };
test('a rejected VM handshake closes a stalled guest immediately without exposing its input', posix, t => {
  const temp = scratch(t);
  const driver = fileURLToPath(new URL('../examples/factory-retry/vm/run.py', import.meta.url));
  // Stand in for a guest still blocked in its console read after the worker exits.
  writeFileSync(join(temp, 'host'), '#!/bin/sh\necho "CP private-guest-data"\nexec sleep 15\n', { mode: 0o700 });
  const result = spawnSync('python3', ['-I', '-B', '-c', [
    'import runpy, sys',
    'boot = runpy.run_path(sys.argv[1])["boot"]',
    'try: boot("0"*64, "NEW", "STREAMING")',
    'except RuntimeError as error: print(error)',
  ].join('\n'), driver], { cwd: temp, encoding: 'utf8', timeout: 8000 });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), 'Recovery held at NEW (handshake, validation, 0 acknowledged). No automatic retry.');
  assert.equal(result.stderr, '');
});

test('a volume-bound trial verifies the signed prefix before repair and cannot fall back to host state', posix, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'vm');
  const id = hash('private disk');
  const saved = [];
  let confirmations = 0;
  const boot = (changes = {}) => bootTrial(root, binary, {
    id, records: saved, confirm: () => { confirmations++; },
    persist(bytes) {
      const { phase, detail } = JSON.parse(bytes).body;
      if (phase === 'STREAMING' && detail.attempt === 1) throw new Error('lost first copy');
      saved.push(bytes);
      if (phase === 'GENERATED') throw new Error('lost acknowledgement');
    },
    ...changes,
  });
  await assert.rejects(boot(), /NATIVE_TURN_UNAVAILABLE/u);
  assert.equal(confirmations, 1);
  assert.equal(JSON.parse(saved.at(-1)).body.phase, 'IN_FLIGHT');
  assert.equal(existsSync(join(root, 'operator', 'journal')), false);
  await assert.rejects(runTrial('recover', root, binary));
  await assert.rejects(boot({ id: hash('different disk') }));
  await assert.rejects(boot({ records: [] }));
  const bad = JSON.parse(saved[1]);
  bad.body.detail.attempt = 2;
  await assert.rejects(boot({ records: [saved[0], Buffer.from(JSON.stringify(bad))] }));
  assert.equal(confirmations, 1);
  await assert.rejects(boot(), /lost acknowledgement/u);
  assert.equal(JSON.parse(saved.at(-1)).body.phase, 'GENERATED');
  const result = await boot();
  assert.equal(result.status, 'LOCAL_BEHAVIOR_OBSERVED');
  assert.equal(result.recovery.interrupted, 1);
  assert.equal(result.runs.length, 4);
  assert.equal(result.tasks[1].revisions.length, 2);
  const n = saved.length;
  assert.equal((await boot()).status, 'ALREADY_SEALED');
  assert.equal(saved.length, n);
  assert.equal(replayTrial(root).notifications, 1);
});

const read = path => JSON.parse(readFileSync(path));
const cursor = root => join(root, 'operator', 'cursor.json');
const latest = root => join(root, 'operator', 'journal', String(read(cursor(root)).sequence).padStart(3, '0') + '.json');

test('interrupted private file publication exposes only the old or the complete new bytes', posix, t => {
  const dir = scratch(t), path = join(dir, 'record.json');
  const original = Buffer.from('{"revision":1}'), next = Buffer.from('{"revision":2,"data":"ตัวอย่าง"}');
  atomicFile(path, original);
  for (const [point, code] of [['PARTIAL', 'ENOSPC'], ['SYNCED', 'EIO'], ['RENAMED', 'EIO']]) {
    assert.throws(() => atomicFile(path, next, event => {
      if (event === 'FILE_' + point) throw Object.assign(new Error('simulated storage error'), { code });
    }, 'FILE'), { code });
    assert.deepEqual(readFileSync(path), point === 'RENAMED' ? next : original);
  }
});

function crash(root, binary, point, stage = 'recover') {
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('../examples/factory-retry/native-crash.mjs', import.meta.url)),
    stage, root, binary, point], { timeout: 30_000, env: { PATH: process.env.PATH, TMPDIR: tmpdir() }, encoding: 'utf8' });
  assert.equal(child.signal, 'SIGKILL', point + ' ' + child.stderr);
}

test('cold start after process death during streaming, Git writes and evidence publication uses one repair commit', posix, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'durable');
  const paused = await runTrial('start-durable', root, binary);
  crash(root, binary, 'STREAMING', 'resume');
  assert.equal(read(cursor(root)).phase, 'STREAMING');
  const status = await runTrial('status', root, binary);
  assert.equal(status.attemptsReserved, 1);
  assert.equal(status.phase, 'STREAMING');
  assert.equal(status.deadline, paused.deadline);
  await assert.rejects(runTrial('resume', root, binary));
  crash(root, binary, 'GENERATED');
  assert.equal(read(latest(root)).body.detail.attempt, 2);
  const session = join(root, read(latest(root)).body.detail.session, 'session.json');
  const checkpoint = privateDigest(session);
  for (const phase of ['APPLYING', 'SOURCE', 'WRITER', 'REFS', 'CHECKED', 'SNAPSHOT', 'MERGE', 'RESULT']) {
    crash(root, binary, phase);
    assert.equal(privateDigest(session), checkpoint);
  }
  const prior = privateDigest(join(root, 'result.json'));
  const result = await runTrial('recover', root, binary);
  assert.equal(prior, privateDigest(join(root, 'result.json')));
  assert.equal(result.status, 'LOCAL_BEHAVIOR_OBSERVED');
  assert.equal(result.recovery.deadline, paused.deadline);
  assert.equal(result.recovery.interrupted, 1);
  assert.equal(result.notices, 1);
  assert.equal(result.runs[2].rejected, 'INTERRUPTED');
  assert.equal(result.runs[2].partialBytes, 8);
  assert.equal(result.runs[3].restored, paused.stopped[0].checkpoint);
  assert.equal(result.tasks[1].revisions.length, 2);
  assert.equal(result.tasks[1].client.requestId, paused.tasks[1].client.requestId);
  assert.equal(result.tasks[1].client.agentExecutionConfirmed, true);
  assert.equal(read(cursor(root)).phase, 'SEALED');
  assert.equal((await runTrial('status', root, binary)).status, 'SEALED');
  assert.equal(existsSync(join(root, 'operator', 'client.pem')), false);
  await assert.rejects(runTrial('recover', root, binary));
  assert.equal(replayTrial(root).testSha, result.integration.testSha);
  const altered = structuredClone(result);
  altered.recovery.history.splice(3, 1);
  writeFileSync(join(root, 'result.json'), JSON.stringify(altered));
  await assert.rejects(runTrial('status', root, binary));
  assert.throws(() => replayTrial(root));
});

test('two lost generations exhaust the same deadline and never create a third turn or a new PR head', posix, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'lost-twice');
  const paused = await runTrial('start-durable', root, binary);
  crash(root, binary, 'IN_FLIGHT', 'resume');
  crash(root, binary, 'STREAMING');
  const held = await runTrial('recover', root, binary);
  assert.equal(held.status, 'HELD');
  assert.equal(held.recovery.interrupted, 2);
  assert.equal(held.gaps[0].code, 'ATTEMPTS_EXHAUSTED');
  assert.equal(held.responsible, 'local-web');
  assert.equal(held.recovery.deadline, paused.deadline);
  assert.equal(held.tasks[1].headSha, paused.tasks[1].headSha);
  assert.equal(held.tasks[1].client.executed, false);
  assert.equal(held.integration, null);
  assert.equal(held.notices, 1);
  await assert.rejects(runTrial('recover', root, binary));
});

test('login resumes a single campaign across interrupted data, metadata and seal writes', posix, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'cold & offline');
  const paused = await runTrial('start-durable', root, binary);
  const start = await runTrial('status', root, binary);
  const { plist, args } = loginPlan(root, binary, start.campaign);
  assert.match(plist, /cold &amp; offline/);
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key><false\/>/);
  assert.doesNotMatch(plist, /StartInterval|WatchPaths|client.pem|GH_TOKEN|OPENAI_API_KEY/);
  if (process.platform === 'darwin') {
    const path = join(temp, 'item.plist');
    writeFileSync(path, plist);
    assert.deepEqual(JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path])).ProgramArguments, args);
  }
  const login = (argv = args) => spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: 30_000,
    env: { GH_TOKEN: 'must-not-pass', OPENAI_API_KEY: 'must-not-pass' } });
  assert.equal(login([...args.slice(0, -1), 'f'.repeat(64)]).status, 2);
  await withRecoveryLock(root, false, async () => assert.equal(login().status, 2));
  assert.equal(read(cursor(root)).sequence, 0);
  for (const point of ['SESSION_PARTIAL', 'IN_FLIGHT_PRIMARY_PARTIAL', 'IN_FLIGHT_PRIMARY_SYNCED']) {
    crash(root, binary, point);
    assert.equal((await runTrial('status', root, binary)).attemptsReserved, 0);
  }
  crash(root, binary, 'IN_FLIGHT_CURSOR_PARTIAL');
  const interrupted = await runTrial('status', root, binary);
  assert.equal(interrupted.attemptsReserved, 1);
  assert.equal(interrupted.pendingRepair.cursors, true);
  assert.equal(read(cursor(root)).phase, 'READY');
  crash(root, binary, 'GENERATED_REPLICA_PARTIAL');
  const generated = await runTrial('status', root, binary);
  assert.equal(generated.phase, 'GENERATED');
  assert.equal(generated.attemptsReserved, 2);
  assert.deepEqual(generated.pendingRepair, { records: 1, cursors: true });
  crash(root, binary, 'REPAIR_PARTIAL');
  assert.deepEqual((await runTrial('status', root, binary)).pendingRepair, generated.pendingRepair);
  for (const point of ['APPLYING_WITNESS_PARTIAL', 'SOURCE_PARTIAL', 'SOURCE_PUBLISHED', 'INDEX',
    'SNAPSHOT_PARTIAL', 'PIN_PARTIAL', 'RESULT_PARTIAL', 'SEALED_WITNESS_PARTIAL']) crash(root, binary, point);
  const output = join(root, 'result.json'), sealed = privateDigest(output);
  assert.equal((await runTrial('status', root, binary)).pendingRepair.cursors, true);
  for (let i = 0; i < 2; i++) {
    const done = login();
    assert.equal(done.status, 0, done.stderr);
    assert.equal(JSON.parse(done.stdout).status, 'ALREADY_SEALED');
    assert.equal(privateDigest(output), sealed);
  }
  assert.equal(existsSync(join(root, 'operator', 'client.pem')), false);
  const result = read(output);
  assert.equal(result.recovery.deadline, paused.deadline);
  assert.equal(result.recovery.interrupted, 1);
  assert.equal(result.tasks[1].client.requestId, paused.tasks[1].client.requestId);
  assert.equal(result.tasks[1].revisions.length, 2);
  assert.equal(result.notices, 1);
  assert.equal(replayTrial(root).testSha, result.integration.testSha);
  writeFileSync(join(root, 'local-issue.bundle'), 'corrupt');
  assert.equal(login().status, 2);
});

test('a fresh login repairs a torn signed copy, never steals a Git lock and refuses conflicting cursors', posix, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'boot');
  const paused = await runTrial('start-durable', root, binary);
  const { campaign } = await runTrial('status', root, binary);
  const { args } = loginPlan(root, binary, campaign);
  const login = () => spawnSync(args[0], args.slice(1), { encoding: 'utf8', timeout: 30_000 });
  crash(root, binary, 'STREAMING');
  const journal = latest(root), bytes = readFileSync(journal);
  const saved = readFileSync(cursor(root)), witness = join(root, 'operator', 'witness.json');
  writeFileSync(journal, bytes.subarray(0, 75));
  writeFileSync(cursor(root), saved.subarray(0, 24));
  writeFileSync(witness, saved.subarray(0, 24));
  assert.equal(login().status, 2);
  writeFileSync(witness, saved);
  writeFileSync(cursor(root), JSON.stringify({ ...JSON.parse(saved), sequence: 39 }));
  assert.equal(login().status, 2);
  writeFileSync(cursor(root), saved.subarray(0, 24));
  const now = Date.now;
  try {
    Date.now = () => paused.deadline + 1;
    await assert.rejects(runTrial('recover', root, binary));
    assert.equal(readFileSync(journal).length, 75);
  } finally { Date.now = now; }
  const lock = join(root, 'writer-web', '.git', 'index.lock');
  writeFileSync(lock, 'unknown writer');
  assert.equal(login().status, 2);
  assert.equal(readFileSync(lock, 'utf8'), 'unknown writer');
  assert.equal(read(cursor(root)).phase, 'STREAMING');
  renameSync(lock, join(temp, 'operator-reconciled'));
  const done = login();
  assert.equal(done.status, 0, done.stderr);
  assert.equal(JSON.parse(done.stdout).status, 'LOCAL_BEHAVIOR_OBSERVED');
  assert.equal(JSON.parse(login().stdout).status, 'ALREADY_SEALED');
  assert.deepEqual(readFileSync(journal), bytes);
  assert.deepEqual(readFileSync(cursor(root)), readFileSync(witness));
  assert.equal(replayTrial(root).notifications, 1);
});

test('macOS arm and disarm operate exclusively on the exact item in a disposable home',
  { skip: process.platform !== 'darwin' }, async t => {
    const home = realpathSync(scratch(t)), binary = peer(home), root = join(home, 'issue');
    mkdirSync(join(home, 'Library'), { mode: 0o700 });
    await runTrial('start-durable', root, binary);
    const { campaign } = await runTrial('status', root, binary);
    const script = fileURLToPath(new URL('../examples/factory-retry/native-login.mjs', import.meta.url));
    // Mock only the account home inside a fresh subprocess. The Node write
    // permission independently restricts the installer to the scratch lab.
    const command = action => spawnSync(process.execPath, [
      '--permission', '--allow-fs-read=*', '--allow-fs-write=' + home, '--allow-child-process', '--input-type=module', '-e',
      `import os from 'node:os';
       import { syncBuiltinESMExports } from 'node:module';
       import { pathToFileURL } from 'node:url';
       const account = os.userInfo();
       os.userInfo = () => ({ ...account, homedir: process.env.HOME });
       syncBuiltinESMExports();
       await import(pathToFileURL(process.argv[1]));`,
      script, action, root, binary, ...(action === 'arm' ? [] : [campaign]),
    ], { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8', timeout: 15_000 });
    const armed = command('arm');
    assert.equal(armed.status, 0, armed.stderr);
    assert.equal(JSON.parse(armed.stdout).campaign, campaign);
    const path = join(home, 'Library', 'LaunchAgents', 'io.changeplane.retry.' + campaign + '.plist');
    const saved = readFileSync(path);
    assert.equal(command('arm').status, 2);
    assert.deepEqual(readFileSync(path), saved);
    writeFileSync(path, 'operator change');
    assert.equal(command('disarm').status, 2);
    assert.equal(readFileSync(path, 'utf8'), 'operator change');
    writeFileSync(path, saved);
    assert.equal(command('disarm').status, 0);
    assert.equal(existsSync(path), false);
    assert.equal((await runTrial('status', root, binary)).attemptsReserved, 0);
  });

test('recovery rejects lock contention, clock drift, torn history, lost tail, binary drift and unexpected worktree bytes', posix, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'protect');
  const paused = await runTrial('start-durable', root, binary);
  const original = readFileSync(binary);
  writeFileSync(binary, 'changed');
  await assert.rejects(runTrial('resume', root, binary));
  writeFileSync(binary, original);
  await withRecoveryLock(root, false, async () => {
    await assert.rejects(runTrial('resume', root, binary));
  });
  const now = Date.now;
  try {
    Date.now = () => paused.deadline + 1;
    await assert.rejects(runTrial('recover', root, binary));
    Date.now = () => paused.deadline - 1_000_000;
    await assert.rejects(runTrial('recover', root, binary));
  } finally { Date.now = now; }
  assert.equal(read(cursor(root)).sequence, 0);
  crash(root, binary, 'APPLYING', 'resume');
  const file = latest(root), before = readFileSync(file);
  const twin = file.replace('/journal/', '/replica/');
  writeFileSync(file, before.subarray(0, 48));
  assert.equal((await runTrial('status', root, binary)).pendingRepair.records, 1);
  assert.equal(readFileSync(file).length, 48);
  writeFileSync(file, Buffer.from('damaged'));
  await assert.rejects(runTrial('recover', root, binary));
  writeFileSync(file, before.subarray(0, 48));
  writeFileSync(twin, before.subarray(0, 32));
  await assert.rejects(runTrial('recover', root, binary));
  writeFileSync(twin, before);
  const altered = JSON.parse(before);
  altered.body.state.notices++;
  writeFileSync(file, JSON.stringify(altered));
  await assert.rejects(runTrial('recover', root, binary));
  writeFileSync(file, before);
  renameSync(file, join(temp, 'missing'));
  assert.equal((await runTrial('status', root, binary)).pendingRepair.records, 1);
  renameSync(twin, join(temp, 'missing-replica'));
  await assert.rejects(runTrial('recover', root, binary));
  renameSync(join(temp, 'missing'), file);
  renameSync(join(temp, 'missing-replica'), twin);
  // A power loss can leave the signed successor durable before the cursor.
  const saved = read(cursor(root));
  const prior = read(join(root, 'operator', 'journal', String(saved.sequence - 1).padStart(3, '0') + '.json'));
  const { sequence, phase, atMs } = prior.body;
  writeFileSync(cursor(root), JSON.stringify({ sequence, phase, atMs, digest: fingerprint(prior) }));
  assert.equal((await runTrial('status', root, binary)).phase, 'APPLYING');
  assert.equal(read(cursor(root)).sequence, sequence);
  const source = join(root, 'writer-web', 'web.mjs'), code = readFileSync(source);
  writeFileSync(source, 'manual change');
  await assert.rejects(runTrial('recover', root, binary));
  assert.equal(readFileSync(source, 'utf8'), 'manual change');
  assert.deepEqual(read(cursor(root)), saved);
  writeFileSync(source, code);
  const result = await runTrial('recover', root, binary);
  assert.equal(result.status, 'LOCAL_BEHAVIOR_OBSERVED');
  assert.equal(result.recovery.interrupted, 0);
  assert.deepEqual(result.tasks[1].revisions.map(r => r.failure), ['DUPLICATE_REQUEST', 'PENDING_NOT_STORED', null]);
});

test('one sealed recovery binds fresh team state, both PRs and the signed release without granting authority', posix, async t => {
  const temp = scratch(t), binary = peer(temp), root = join(temp, 'issue');
  await runTrial('start-durable', root, binary);
  crash(root, binary, 'STREAMING', 'resume');
  const recovered = await runTrial('recover', root, binary);
  const alert = await verifiedIssue(root, binary, join(temp, 'regression'));
  const { report, options, api } = alert;
  assert.equal(report.decision, 'EXERCISE');
  assert.equal(report.repositoryObservation, 'SIMULATED');
  await assert.rejects(reviewIssue({ ...options, live: true }, api));
  assert.equal(report.recommendation, 'DIAGNOSE');
  assert.equal(report.responsible, 'local-web');
  assert.equal(report.observedOutcome, 'INVESTIGATE');
  assert.equal(report.humanAcceptance, 'PENDING');
  assert.equal(report.merged && report.deployed && report.original.trafficObserved && report.original.verified, true);
  assert.deepEqual(report.tasks.map(t => t.headSha), recovered.integration.heads);
  assert.ok(report.tasks.every(t => t.ci.decision === 'EVIDENCE_SATISFIED'));
  assert.equal(report.recoveries[0].confirmed, true);
  assert.equal(report.tasks[1].client.requestId, recovered.tasks[1].client.requestId);
  assert.equal(report.handoffs[0].pullRequest, 2);
  assert.equal(report.authority.acceptanceAuthorized, false);
  assert.equal(report.authority.mergeAuthorized, false);
  assert.doesNotMatch(JSON.stringify(report), /workspaceId|privateKey|repository_url|resourceSpans|example\/local-retry/);
  const reads = [];
  const direct = await reviewIssue(options, { ...api, async request(method, path) {
    reads.push(method);
    return api.request(method, path);
  } });
  assert.equal(direct.recommendationDigest, report.recommendationDigest);
  assert.ok(reads.length > 1 && reads.every(method => method === 'GET'));
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/changeplane.js', import.meta.url)),
    'factory', '--review', options.directory, '--format', 'text'], { encoding: 'utf8', env: {
    PATH: process.env.PATH, TMPDIR: tmpdir(), CHANGEPLANE_STATE_DIR: options.stateDirectory,
    CHANGEPLANE_RUNTIME_TRUST_FILE: options.runtimeTrustFile, CHANGEPLANE_FACTORY_TRUST_FILE: options.trustFile,
    CHANGEPLANE_IMPACT_CHECKOUT: options.cwd,
  } });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /synthetic · DIAGNOSE · recovery 1\/1/u);
  const quiet = await verifiedIssue(root, binary, join(temp, 'quiet'), false);
  assert.equal(quiet.report.recommendation, 'ACCEPTANCE');
  assert.equal(quiet.report.decision, 'EXERCISE');
  assert.equal(quiet.report.humanAcceptance, 'PENDING');
  assert.equal(quiet.report.observedOutcome, 'NO_SIGNAL_OBSERVED');
  assert.equal(quiet.report.pilot.caseKey, report.pilot.caseKey);
  assert.notEqual(quiet.report.pilot.recommendationDigest, report.pilot.recommendationDigest);

  const pin = read(options.trustFile), path = join(options.directory, 'verification.json');
  const verify = read(path);
  const persist = (path, value) => writeFileSync(path, JSON.stringify(value));
  // Even re-pinning a report from another delivery cannot join the two.
  const different = read(join(quiet.options.directory, 'verification.json'));
  persist(path, different);
  persist(options.trustFile, { ...pin, review: { ...pin.review, verificationDigest: fingerprint(different) } });
  await assert.rejects(reviewIssue(options));
  const repin = changed => {
    persist(path, changed);
    persist(options.trustFile, { ...pin, review: { ...pin.review, verificationDigest: fingerprint(changed) } });
  };
  for (const change of [
    v => { v.runtimeEvidence.signals[0].window++; },
    v => { v.tasks[0].writerDigest = v.tasks[1].writerDigest; },
    v => { v.issueState = 'closed'; },
    v => { v.observedAtMs -= pin.maxAgeSeconds * 1000; },
  ]) {
    const changed = structuredClone(verify);
    change(changed);
    const { repositoryId, issue, issueId, issueRevision, planDigest, issueState, revision, baseSha,
      deliveryDigest, tasks, runtime, runtimeEvidence } = changed;
    changed.observationDigest = fingerprint({ repositoryId, issue, issueId, issueRevision, planDigest, issueState,
      revision, baseSha, deliveryDigest, tasks, runtime, runtimeEvidence });
    repin(changed);
    await assert.rejects(reviewIssue(options), { code: 'FACTORY_BINDING_INVALID' });
  }
  persist(path, verify);
  persist(options.trustFile, pin);
  await assert.rejects(reviewIssue(options, { ...api, request: async (method, path) => {
    const value = await api.request(method, path);
    if (path.endsWith('/issues/1')) value.title = 'changed goal';
    return value;
  } }), { code: 'TEAM_ISSUE_CHANGED' });
  await assert.rejects(reviewIssue(options, { ...api, request: async (method, path) => {
    const value = await api.request(method, path);
    if (path.endsWith('/pulls/2')) value.head.sha = 'b'.repeat(40);
    return value;
  } }));
  const casePath = join(options.directory, 'case.json'), snapshot = read(casePath);
  const replaceSnapshot = modified => {
    persist(casePath, modified);
    persist(options.trustFile, { ...pin, snapshotDigest: fingerprint(modified) });
  };
  replaceSnapshot({ ...snapshot, access: 'rate_limited' });
  const limited = await reviewIssue(options, { ...api, request: () => assert.fail('unexpected network request') });
  assert.equal(limited.recommendation, 'HOLD');
  assert.equal(limited.gaps[0].code, 'RATE_LIMITED');
  replaceSnapshot({ ...snapshot, failedCi: { wrong: snapshot.ci.web } });
  await assert.rejects(reviewIssue(options));
  replaceSnapshot({ ...snapshot, failedCi: { web: snapshot.ci.web } });
  await assert.rejects(reviewIssue(options));
  replaceSnapshot({ ...snapshot, failedCi: {} });
  assert.ok((await reviewIssue(options)).gaps.some(g => g.code === 'RECOVERY_INCOMPLETE'));
  replaceSnapshot(snapshot);
  const missing = read(quiet.options.trustFile);
  missing.review.verificationDigest = null;
  persist(quiet.options.trustFile, missing);
  assert.equal((await reviewIssue(quiet.options)).recommendation, 'HOLD');
  // Simulate an existing repository receipt without running any command
  // that accepts a criterion. The reader must agree on its attribution.
  const quietPath = join(quiet.options.directory, 'case.json'), recorded = read(quietPath);
  const { digest, baseSha, policySha } = recorded.delivery;
  const receipt = { digest, baseSha, policySha, confirmedBy: 'synthetic-reviewer',
    acceptedCriteria: [{ task: 'api', criterion: 0 }, { task: 'web', criterion: 0 }] };
  recorded.team.issuePlans[0].receipt = receipt;
  Object.assign(recorded.delivery, { confirmed: true, confirmationRequired: false, receipt });
  persist(quietPath, recorded);
  persist(quiet.options.trustFile, { ...missing, snapshotDigest: fingerprint(recorded) });
  const withReceipt = { ...quiet.api, async request(method, path) {
    const value = await quiet.api.request(method, path);
    if (path.includes('/contents/team.json?')) {
      const bytes = Buffer.from(JSON.stringify(recorded.team));
      return { ...value, size: bytes.length, content: bytes.toString('base64') };
    }
    return value;
  } };
  const completed = await reviewIssue(quiet.options, withReceipt);
  assert.equal(completed.recommendation, 'RECORDED');
  assert.equal(completed.decision, 'EXERCISE');
  assert.equal(completed.authority.acceptanceAuthorized, false);
  receipt.confirmedBy = 'different-reviewer';
  await assert.rejects(reviewIssue(quiet.options, withReceipt), { code: 'FACTORY_BINDING_INVALID' });
  await assert.rejects(reviewIssue({ ...options, notifyTask: 'web' }));
});
