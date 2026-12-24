// Recovery is deliberately limited to the two disposable Git workspaces
// and the trusted, tool-free native client. No provider calls or remote refs.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeTurn, privateDigest } from '../../community/factory-native.js';
import { atomicFile, flushPath, privateFolder } from '../../community/factory-recovery.js';
import { requireCase, same, sha } from '../../community/factory-proof.js';
import { inspectFactory } from '../../community/factory.js';
import { fingerprint } from '../../community/monitor.js';
import { readBoundedJson } from '../../community/rollout.js';
import { admit, exercise } from './native-checks.mjs';

const json = file => readBoundedJson(file, { noFollow: true });
const client = (root, id) => join(root, 'client-' + id);
const writer = (root, id) => join(root, 'writer-' + id);
const branch = id => 'refs/heads/changeplane/work/' + id + '-1';
const ref = id => 'refs/pull/' + (id === 'web' ? 2 : 1) + '/head';
const taskFor = (state, id) => state.snapshot.team.tasks.find(t => t.id === id);

export function runtimeDigest() {
  return fingerprint(['native-recovery.mjs', 'native-trial.mjs', 'native-login.mjs', 'native-checks.mjs', 'holdout.mjs',
    ...['core', 'factory', 'factory-native', 'factory-proof', 'factory-client', 'factory-recovery',
      'factory-release', 'monitor', 'rollout', 'impact-git', 'team', 'retry-scenarios'].map(name => '../../community/' + name + '.js')]
    .map(name => privateDigest(fileURLToPath(new URL(name, import.meta.url)))));
}

// Git flushes object data, but a new object can also create a directory.
// These are small private trial repositories, never consumer checkouts.
export function syncRepository(cwd) {
  const gitDir = join(cwd, '.git');
  const device = lstatSync(cwd).dev;
  let remaining = 512;
  function walk(path, depth) {
    const stat = lstatSync(path);
    requireCase(--remaining >= 0 && depth <= 12 && stat.dev === device && !stat.isSymbolicLink());
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) {
        requireCase(!name.endsWith('.lock'));
        walk(join(path, name), depth + 1);
      }
    } else requireCase(stat.isFile() && stat.size <= 2_000_000);
    flushPath(path);
  }
  requireCase(lstatSync(gitDir).isDirectory());
  walk(cwd, 0);
}

// Fixed commit dates make the object ID reproducible after an interruption.
// Git inherits the same lease while it can still be changing local refs.
export function gitCommand(cwd, args, context, input) {
  const env = { PATH: process.env.PATH, TMPDIR: tmpdir(), GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  const stdio = [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'];
  if (context) {
    context.log.guard();
    stdio.push(context.lock.fd);
    env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = '@' + Math.floor(context.log.current.atMs / 1000) + ' +0000';
  }
  return execFileSync('git', ['--no-replace-objects', '-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false',
    '-c', 'commit.gpgSign=false', '-c', 'core.fsync=all', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
    '-c', 'user.name=Local qualification', '-c', 'user.email=local@example.test', ...args],
  { cwd, env, stdio, input, encoding: 'utf8', timeout: 10_000, maxBuffer: 128_000 }).trimEnd();
}

export function publishMerge(cwd, heads, context) {
  const run = (...args) => gitCommand(cwd, args, context);
  const tree = run('merge-tree', '--write-tree', ...heads);
  const testSha = run('commit-tree', tree, '-p', heads[0], '-p', heads[1], '-m', 'Local test merge only');
  const target = 'refs/changeplane/test-merge/1';
  const existing = run('for-each-ref', '--format=%(objectname)', target);
  if (existing) requireCase(context && existing === testSha);
  else run('update-ref', target, testSha, '0'.repeat(40));
  if (context) syncRepository(cwd);
  context?.fault?.('MERGE');
  return testSha;
}

// Compute the next Git object without touching a worktree, index or ref.
function candidate(context, state, id, code) {
  const cwd = writer(context.root, id), old = taskFor(state, id).headSha, file = id + '.mjs';
  const run = (args, input) => gitCommand(cwd, args, context, input);
  const blob = run(['hash-object', '-w', '--stdin'], code);
  const prior = run(['rev-parse', old + ':' + file]);
  requireCase(sha(blob) && sha(prior));
  let head = old;
  if (blob !== prior) {
    const entries = run(['ls-tree', old]).split('\n');
    const pos = entries.indexOf('100644 blob ' + prior + '\t' + file);
    requireCase(pos >= 0);
    entries[pos] = '100644 blob ' + blob + '\t' + file;
    const tree = run(['mktree'], entries.join('\n') + '\n');
    head = run(['commit-tree', tree, '-p', old, '-m', 'Local issue #1 ' + id + ' revision']);
    requireCase(sha(head) && run(['diff-tree', '-r', '--name-only', '--no-commit-id', head]) === file);
  }
  const failure = exercise({ [id]: code }, join(context.root, 'tests'));
  syncRepository(cwd);
  return { id, old, head, prior, blob, failure };
}

function reconcile(context, state, change) {
  const { root, options, fault } = context;
  const { id, old, head, prior, blob } = change;
  const cwd = writer(root, id), file = id + '.mjs';
  const worker = (...args) => gitCommand(cwd, args, context);
  const repo = (...args) => gitCommand(options.cwd, args, context);
  const current = worker('rev-parse', 'HEAD');
  const branchHead = repo('rev-parse', branch(id)), prHead = repo('rev-parse', ref(id));
  const allowed = [old, head];
  requireCase(taskFor(state, id).headSha === old && sha(head) && allowed.includes(current)
    && repo('rev-parse', 'refs/heads/main') === state.snapshot.defaultSha
    && allowed.includes(branchHead) && allowed.includes(prHead)
    && worker('symbolic-ref', 'HEAD') === branch(id) && worker('rev-parse', head + ':' + file) === blob
    && !worker('status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude)' + file));
  if (head === old) return;
  requireCase(worker('rev-list', '--parents', '-n', '1', head) === head + ' ' + old
    && worker('diff-tree', '-r', '--name-only', '--no-commit-id', head) === file);
  const target = join(cwd, file);
  const stat = lstatSync(target);
  requireCase(stat.isFile() && stat.nlink === 1 && stat.size <= 4097 && !(stat.mode & 0o111));
  const disk = worker('hash-object', '--no-filters', file);
  const index = worker('ls-files', '--stage', '--', file);
  const entry = oid => '100644 ' + oid + ' 0\t' + file;
  requireCase([prior, blob].includes(disk) && [entry(prior), entry(blob)].includes(index));
  // Only exact old and new bytes are reconcilable. The temporary file lives
  // outside the checkout so interruption cannot dirty a second path.
  if (disk === prior) {
    const temp = join(root, 'operator', 'source-' + randomUUID());
    atomicFile(temp, worker('cat-file', 'blob', blob) + '\n', fault, 'SOURCE');
    requireCase(worker('hash-object', '--no-filters', temp) === blob && worker('hash-object', '--no-filters', file) === prior);
    renameSync(temp, target);
    fault?.('SOURCE_PUBLISHED');
    flushPath(cwd);
    flushPath(join(root, 'operator'));
  }
  fault?.('SOURCE');
  if (index === entry(prior)) worker('update-index', '--cacheinfo', '100644,' + blob + ',' + file);
  fault?.('INDEX');
  if (current === old) worker('update-ref', branch(id), head, old);
  requireCase(!worker('status', '--porcelain'));
  fault?.('WRITER');
  if (branchHead === old || prHead === old) {
    repo('fetch', '-q', '--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', cwd, branch(id));
    requireCase(repo('rev-parse', head + ':' + file) === blob);
    const transaction = ['start', 'verify refs/heads/main ' + state.snapshot.defaultSha,
      'update ' + branch(id) + ' ' + head + ' ' + branchHead,
      'update ' + ref(id) + ' ' + head + ' ' + prHead, 'prepare', 'commit', ''];
    gitCommand(options.cwd, ['update-ref', '--stdin'], context, transaction.join('\n'));
  }
  fault?.('REFS');
  context.localHead(root, id, head, state.snapshot.defaultSha);
  syncRepository(cwd);
  syncRepository(options.cwd);
}

function checkContext(context, state, applying) {
  const { anchor, root, options, binary, log } = context;
  log.guard();
  requireCase(privateDigest(binary, 20_000_000) === anchor.binaryDigest && runtimeDigest() === anchor.durable.runtime);
  if (log.current.phase !== 'FINALIZING') {
    requireCase(same(json(options.trustFile), anchor.pin) && same(json(join(options.directory, 'case.json')), anchor.snapshot));
  }
  for (const task of state.snapshot.team.tasks) {
    const id = task.id, item = state.tasks[id];
    privateFolder(writer(root, id));
    privateFolder(client(root, id));
    if (id !== applying) context.localHead(root, id, task.headSha, state.snapshot.defaultSha);
    if (item.job) requireCase(same(json(join(client(root, id), 'request.json')), item.job));
    requireCase(privateDigest(join(client(root, id), 'session.json')) === anchor.tasks[id].checkpoint);
    if (item.session) {
      privateFolder(join(root, item.session));
      requireCase(privateDigest(join(root, item.session, 'session.json')) === item.checkpoint);
    }
  }
}

async function generate(context, state, id, attempt) {
  const { root, log, lock, binary, key, fault } = context;
  const item = state.tasks[id];
  const session = 'turn-' + randomUUID();
  const directory = join(root, session);
  mkdirSync(directory, { mode: 0o700 });
  const from = item.session ? join(root, item.session) : client(root, id);
  atomicFile(join(directory, 'session.json'), readFileSync(join(from, 'session.json')), fault, 'SESSION');
  flushPath(root);
  const job = { ...item.job, attempt, checkpoint: item.checkpoint, failure: item.failure, stream: true,
    interrupted: state.runs.some(run => run.task === id && run.rejected === 'INTERRUPTED') };
  const detail = { id, attempt, session, restored: item.checkpoint, requestId: job.requestId };
  log.append('IN_FLIGHT', state, detail, key);
  fault?.('IN_FLIGHT');
  const run = await nativeTurn({ binary, directory, job, deadline: state.deadline, lockFd: lock.fd,
    onProgress: (event, stop) => {
      log.append('STREAMING', state, { ...detail, ...event }, key);
      fault?.('STREAMING', stop);
    } });
  requireCase(log.current.phase === 'STREAMING' && run.pid === log.current.detail.pid);
  flushPath(join(directory, 'session.json'));
  flushPath(directory);
  log.append('GENERATED', state, { ...log.current.detail, ...run }, key);
  fault?.('GENERATED');
}

function consume(state, detail, rejected) {
  const { id, attempt, restored, pid, checkpoint, session } = detail;
  const item = state.tasks[id];
  requireCase(restored === item.checkpoint && detail.requestId === item.job.requestId
    && attempt === state.runs.filter(run => run.task === id).length && attempt <= 2);
  const run = { task: id, attempt, pid: pid ?? null, restored, checkpoint: checkpoint ?? restored };
  if (rejected) run.rejected = rejected;
  if (detail.bytes) run.partialBytes = detail.bytes;
  state.runs.push(run);
  if (checkpoint) {
    item.checkpoint = checkpoint;
    item.session = session;
  }
}

function finalize(context, state) {
  const { key, receipt, log } = context;
  const atMs = Date.now();
  for (const task of state.snapshot.team.tasks) {
    const [ack] = state.snapshot.client[task.id];
    if (!ack) continue;
    task.handoff = null;
    if (task.headSha !== ack.record.subject.headSha) {
      state.snapshot.client[task.id].push(receipt(key, { event: 'executed', atMs, subject: ack.record.subject,
        ackDigest: fingerprint(ack.record), resultSha: task.headSha }));
    }
  }
  state.snapshot.observedAtMs = atMs;
  state.pin.snapshotDigest = fingerprint(state.snapshot);
  log.append('FINALIZING', state, {}, key);
}

// Replay one signed boundary at a time. An incomplete inference burns one
// slot. A confirmed output is read from the journal and never regenerated.
export async function advanceCampaign(context) {
  const { log, root, options, anchor, key, fault } = context;
  privateFolder(options.directory);
  privateFolder(options.stateDirectory);
  privateFolder(join(root, 'tests'));
  for (const dir of [options.cwd, writer(root, 'api'), writer(root, 'web')]) {
    privateFolder(dir);
    syncRepository(dir);
  }
  if (log.current.phase !== 'FINALIZING') {
    const report = await inspectFactory(options);
    for (const task of report.tasks) {
      const job = anchor.tasks[task.task].job;
      if (job) requireCase(task.client.status === 'ACKNOWLEDGED' && task.client.requestId === job.requestId);
    }
    requireCase(report.tasks.length === 2);
  }
  while (true) {
    const { phase, detail } = log.current;
    const state = structuredClone(log.current.state);
    checkContext(context, state, phase === 'APPLYING' ? detail.id : null);
    if (phase === 'FINALIZING') {
      const pair = [[join(options.directory, 'case.json'), anchor.snapshot, state.snapshot],
        [options.trustFile, anchor.pin, state.pin]];
      for (const [path, before, after] of pair) {
        const value = json(path);
        requireCase(same(value, before) || same(value, after));
      }
      for (const [path, before, after] of pair) {
        log.guard();
        if (same(json(path), before)) atomicFile(path, JSON.stringify(after), fault,
          path === options.trustFile ? 'PIN' : 'SNAPSHOT');
        requireCase(same(json(path), after));
        if (path !== options.trustFile) fault?.('SNAPSHOT');
      }
      return state;
    }
    if (phase === 'READY') {
      const id = Object.keys(state.tasks).find(name => state.tasks[name].failure
        && state.runs.filter(run => run.task === name).length < 3);
      if (!id) finalize(context, state);
      else await generate(context, state, id, state.runs.filter(run => run.task === id).length);
    } else if (phase === 'IN_FLIGHT' || phase === 'STREAMING') {
      log.append('INTERRUPTED', state, detail, key);
    } else if (phase === 'INTERRUPTED') {
      consume(state, detail, 'INTERRUPTED');
      log.append('READY', state, {}, key);
    } else if (phase === 'GENERATED') {
      requireCase(privateDigest(join(root, detail.session, 'session.json')) === detail.checkpoint);
      let code;
      try { code = admit(detail.id, detail.proposal); } catch {
        consume(state, detail, 'UNSUPPORTED_MODULE');
        state.tasks[detail.id].failure = 'INVALID_RESULT';
        log.append('READY', state, {}, key);
        continue;
      }
      const change = candidate(context, state, detail.id, code);
      log.append('APPLYING', state, { ...detail, ...change }, key);
      fault?.('APPLYING');
    } else if (phase === 'APPLYING') {
      requireCase(privateDigest(join(root, detail.session, 'session.json')) === detail.checkpoint);
      reconcile(context, state, detail);
      consume(state, detail);
      taskFor(state, detail.id).headSha = detail.head;
      requireCase(context.testHead(root, detail.id, detail.head, state) === detail.failure);
      log.append('READY', state, {}, key);
      fault?.('CHECKED');
    } else throw new Error('RECOVERY_HELD');
  }
}
