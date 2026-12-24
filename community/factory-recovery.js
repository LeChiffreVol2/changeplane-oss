// Local operator journal for a bounded, tool-free proposal campaign. The
// OS owns the lock. A timeout, PID or reboot never grants another writer.
import { execFileSync } from 'node:child_process';
import { createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canonical } from './core.js';
import { fingerprint } from './monitor.js';
import { requireCase, same } from './factory-proof.js';

export function flushPath(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function atomicFile(path, bytes, fault, point) {
  const temp = join(dirname(path), '.pending-' + randomUUID());
  const fd = openSync(temp, 'wx', 0o600);
  try {
    const data = Buffer.from(bytes);
    const split = fault ? Math.floor(data.length / 2) : 0;
    if (split) {
      writeFileSync(fd, data.subarray(0, split));
      fault(point + '_PARTIAL');
    }
    writeFileSync(fd, data.subarray(split));
    // Persist file data before publishing its name, including on macOS.
    if (process.platform === 'darwin') barrier(fd);
    else fsyncSync(fd);
    fault?.(point + '_SYNCED');
  } finally { closeSync(fd); }
  renameSync(temp, path);
  fault?.(point + '_RENAMED');
  flushPath(dirname(path));
}

// Node has no built-in flock or macOS full media flush. The isolated helper
// acts on the inherited open file description. It never sees model data.
function barrier(fd, acquire = false) {
  const code = [
    'import fcntl, os, sys',
    ...(acquire ? ['fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)'] : []),
    'os.fsync(3)',
    'if sys.platform == "darwin": fcntl.fcntl(3, fcntl.F_FULLFSYNC)',
  ].join('\n');
  execFileSync('python3', ['-I', '-S', '-c', code], {
    env: { PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 5000,
  });
}

export function privateFolder(path) {
  const stat = lstatSync(path);
  requireCase(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077));
}

export async function withRecoveryLock(root, create, action) {
  privateFolder(root);
  const dir = join(root, 'operator');
  privateFolder(dir);
  const path = join(dir, 'lease');
  const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK
    | (create ? constants.O_EXCL | constants.O_CREAT : 0), 0o600);
  try {
    const stat = fstatSync(fd);
    requireCase(stat.isFile() && stat.size === 0 && stat.nlink === 1 && !(stat.mode & 0o077) && stat.uid === process.getuid());
    barrier(fd, true);
    // Device numbers can change after a remount. Check the current device
    // while holding the descriptor, and pin the file across boots.
    const identity = [stat.ino, stat.birthtimeMs];
    const check = () => {
      const file = lstatSync(path);
      requireCase(file.isFile() && file.nlink === 1 && file.dev === stat.dev && file.size === 0
        && !(file.mode & 0o077) && file.uid === stat.uid && same(identity, [file.ino, file.birthtimeMs]));
    };
    return await action({ fd, identity, check, sync: () => { check(); barrier(fd); } });
  } finally { closeSync(fd); }
}

const transitions = {
  NEW: ['READY'],
  READY: ['IN_FLIGHT', 'FINALIZING'],
  IN_FLIGHT: ['STREAMING', 'GENERATED', 'INTERRUPTED'],
  STREAMING: ['GENERATED', 'INTERRUPTED'],
  INTERRUPTED: ['READY'],
  GENERATED: ['APPLYING', 'READY'],
  APPLYING: ['READY'],
  FINALIZING: ['SEALED'],
  SEALED: [],
};

const number = sequence => String(sequence).padStart(3, '0') + '.json';
const signedBytes = body => Buffer.from(canonical({ domain: 'changeplane.local-recovery.v2', body }));
const maxRecord = 256 * 1024;
function readCopy(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    requireCase(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid()
      && !(stat.mode & 0o077) && stat.size <= maxRecord);
    const data = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < data.length) {
      const count = readSync(fd, data, n, data.length - n);
      if (!count) break;
      n += count;
    }
    requireCase(n === stat.size);
    return data.subarray(0, n);
  } finally { closeSync(fd); }
}

const prefix = (data, expected) => data === null || expected.subarray(0, data.length).equals(data);
const encode = value => Buffer.from(JSON.stringify(value));

// Two independently published copies, then two high-water marks. A committed
// prefix may be reconstructed only from the complete signed sibling. Never
// select an older valid record over a damaged tail or conflicting bytes.
export function recoveryLog(root, lock, anchor, create = false, readOnly = false, fault, volume) {
  // A trial bound to a VM must never silently fall back to a host journal.
  const external = Object.hasOwn(anchor.durable, 'volume');
  requireCase(external === Boolean(volume) && (!external || (anchor.durable.volume === volume.id
    && /^[a-f0-9]{64}$/u.test(volume.id) && Array.isArray(volume.records) && volume.records.length <= 40)));
  const operator = join(root, 'operator');
  const dirs = external ? [] : ['journal', 'replica'].map(name => join(operator, name));
  const cursors = ['cursor.json', 'witness.json'].map(name => join(operator, name));
  for (const dir of dirs) {
    if (create) mkdirSync(dir, { mode: 0o700 });
    privateFolder(dir);
    requireCase(lstatSync(dir).dev === lstatSync(operator).dev);
  }
  if (create) flushPath(operator);
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: anchor.pin.keys.client }, format: 'jwk' });
  const origin = fingerprint(anchor);
  let previous = origin, phase = 'NEW', sequence = 0, current, timestamp = anchor.snapshot.observedAtMs;
  const history = [];
  function accept(record) {
    const { body, signature } = record;
    requireCase(/^[a-zA-Z0-9_-]{86}$/u.test(signature) && Buffer.from(signature, 'base64url').toString('base64url') === signature
      && body.origin === origin && body.previous === previous && body.sequence === sequence
      && transitions[phase].includes(body.phase) && body.atMs >= timestamp && body.atMs <= anchor.deadline
      && body.state.deadline === anchor.deadline && body.state.binaryDigest === anchor.binaryDigest
      && verify(null, signedBytes(body), publicKey, Buffer.from(signature, 'base64url')));
    current = body;
    timestamp = body.atMs;
    phase = body.phase;
    previous = fingerprint(record);
    history.push({ sequence, phase, atMs: timestamp, digest: previous });
    sequence++;
  }
  function advance() {
    for (const [i, path] of cursors.entries()) {
      atomicFile(path, encode(history.at(-1)), fault, phase + (i ? '_WITNESS' : '_CURSOR'));
    }
    lock.sync();
  }
  const names = [...new Set(dirs.flatMap(dir => readdirSync(dir)))]
    .filter(name => !/^\.pending-[a-f0-9-]{36}$/u.test(name)).sort();
  const count = external ? volume.records.length : names.length;
  requireCase(count <= 40 && (create ? count === 0 : count > 0));
  if (external) {
    for (const bytes of volume.records) {
      requireCase(Buffer.isBuffer(bytes) && bytes.length <= maxRecord);
      const record = JSON.parse(bytes);
      requireCase(encode(record).equals(bytes));
      accept(record);
    }
  }
  const repairs = [];
  for (const name of names) {
    requireCase(name === number(sequence));
    const paths = dirs.map(dir => join(dir, name));
    const copies = paths.map(readCopy);
    const full = copies.find(bytes => bytes && copies.every(other => prefix(other, bytes)));
    requireCase(full);
    const record = JSON.parse(full);
    requireCase(encode(record).equals(full));
    accept(record);
    for (const [i, copy] of copies.entries()) {
      if (!copy?.equals(full)) repairs.push({ path: paths[i], copy, full });
    }
  }
  let refresh = false;
  if (!create && !external) {
    const candidates = history.slice(-2).map(encode);
    const heads = cursors.map(readCopy);
    requireCase(heads.some(h => candidates.some(c => c.equals(h ?? Buffer.alloc(0))))
      && heads.every(h => candidates.some(c => prefix(h, c))));
    refresh = heads.some(h => !h?.equals(candidates.at(-1)));
  }
  function guard() {
    lock.check();
    const now = Date.now();
    requireCase(now >= timestamp && now < anchor.deadline && sequence < 40);
  }
  const pending = { records: repairs.length, cursors: refresh };
  if (external && !create && !readOnly) {
    if (phase !== 'SEALED') guard();
    volume.confirm();
  }
  if (!readOnly && (repairs.length || refresh)) {
    guard();
    for (const { path, copy, full } of repairs) {
      const existing = readCopy(path);
      requireCase(existing === null ? copy === null : copy && existing.equals(copy));
      atomicFile(path, full, fault, 'REPAIR');
    }
    lock.sync();
    if (refresh) advance();
  }
  return {
    pending,
    get current() { return current; },
    get history() { return history.slice(); },
    guard,
    append(next, state, detail, key) {
      guard();
      requireCase(!readOnly);
      const paths = dirs.map(dir => join(dir, number(sequence)));
      requireCase(paths.every(path => !lstatSync(path, { throwIfNoEntry: false })));
      const body = JSON.parse(JSON.stringify({ origin, previous, sequence, phase: next, atMs: Date.now(), state, detail }));
      const record = { body, signature: sign(null, signedBytes(body), key).toString('base64url') };
      accept(record);
      const bytes = encode(record);
      requireCase(bytes.length <= maxRecord);
      if (external) {
        lock.sync();
        volume.persist(bytes);
        return;
      }
      for (const [i, path] of paths.entries()) {
        atomicFile(path, bytes, fault, next + (i ? '_REPLICA' : '_PRIMARY'));
      }
      lock.sync();
      advance();
    },
  };
}
