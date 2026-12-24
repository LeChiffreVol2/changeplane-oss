// The advisor sees two integer summaries only. It cannot address a file,
// invoke a check or supply anything except a bounded permutation index.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { CollectionError } from './transport.js';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const limits = Object.freeze({ timeoutMs: 8000, input: 512, output: 128, requests: 1, concurrency: 1 });
const pin = /^[0-9a-f]{64}$/u;
const failed = reason => ({ choice: null, reason, requests: 0, started: false });

export function applePeer(env) {
  if (process.platform !== 'darwin') return null;
  const file = env.CHANGEPLANE_LOCAL_HELPER;
  const hash = env.CHANGEPLANE_LOCAL_HELPER_SHA256;
  if (!isAbsolute(file ?? '') || !pin.test(hash)) return null;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 4194304 || (stat.mode & 0o022) || digest(readFileSync(file)) !== hash) return null;
    return { command: '/usr/bin/sandbox-exec',
      args: ['-p', '(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)', file], hash };
  } catch { return null; }
}

// The peer must acknowledge the protocol before it receives even the counts.
// Keep listening until exit to reject trailing output, crashes and duplicate frames.
export async function advise(peer, input, { signal, timeoutMs = limits.timeoutMs } = {}) {
  const retry = input === 'RETRY';
  if (!peer) return failed('NOT_INSTALLED_OR_CHANGED');
  if (signal?.aborted) throw new CollectionError('COLLECTION_CANCELLED');
  if (!retry && !(Array.isArray(input) && input.length === 2 && input.every(x =>
    x && Object.keys(x).length === 4 && ['intents','attempts','observations','windows'].every(k =>
      Number.isSafeInteger(x[k]) && x[k] >= (k === 'windows' ? 1 : 0) && x[k] <= (k === 'windows' ? 24 : 10000))))) {
    return failed('INVALID_SUMMARY');
  }
  const line = retry ? input : JSON.stringify(input.map(({ intents, attempts, observations, windows }) =>
    ({ intents, attempts, observations, windows })));
  if (Buffer.byteLength(line) > limits.input) return failed('INVALID_SUMMARY');
  return new Promise(resolve => {
    const child = spawn(peer.command, peer.args, { cwd: '/', env: {}, stdio: 'pipe' });
    let timer, failure, buffer = '', size = 0, ready = false, started = false, requests = 0, response;
    const stop = code => { failure ??= code; child.kill('SIGKILL'); };
    const cancel = () => stop('CANCELLED');
    signal?.addEventListener('abort', cancel, { once:true });
    timer = setTimeout(() => stop('TIMEOUT'), Math.min(timeoutMs,limits.timeoutMs));
    child.on('spawn', () => { started = true; });
    child.on('error', () => stop('PROCESS_FAILED'));
    child.stdin.on('error', () => stop('PROCESS_FAILED'));
    child.stderr.on('data', chunk => { if ((size += chunk.length) > limits.output) stop('OUTPUT_LIMIT'); });
    child.stdout.on('data', chunk => {
      if ((size += chunk.length) > limits.output) return stop('OUTPUT_LIMIT');
      buffer += chunk.toString('utf8');
      while (buffer.includes('\n') && !failure) {
        const at = buffer.indexOf('\n'), frame = buffer.slice(0, at);
        buffer = buffer.slice(at+1);
        if (response !== undefined) return stop('DUPLICATE');
        if (frame === 'UNAVAILABLE' && !ready) return stop('NOT_READY');
        if (frame === 'REFUSED') return stop('REFUSED');
        if (!ready) {
          if (frame !== 'READY system-local-v1') return stop('PROTOCOL_CHANGED');
          ready = true;
          child.stdin.end(line + '\n');
        } else if (frame === 'START' && !requests) requests++;
        else if (requests && /^CHOICE ([0-9]|1[0-5])$/u.test(frame) && (retry || /^CHOICE [01]$/u.test(frame))) {
          response = Number(frame.slice(7));
        } else stop('INVALID_RESPONSE');
      }
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (code !== 0 || buffer || response === undefined) failure ??= 'PROCESS_FAILED';
      resolve({ choice: failure ? null : response, reason: failure ?? 'APPLE_ORDER', requests, started });
    });
  });
}

// Reserve before spawning. A lost controller leaves a hold, never a new
// budget. A known exit consumes this pin even when the suggestion failed.
export async function once(directory, id, run) {
  if (!isAbsolute(directory ?? '') || !pin.test(id)) throw new CollectionError('SESSION_UNAVAILABLE');
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) throw new CollectionError('SESSION_UNAVAILABLE');
  const lock = join(directory, 'busy');
  try { mkdirSync(lock, { mode:0o700 }); } catch { throw new CollectionError('SESSION_BUSY'); }
  function reserve(suffix) {
    const fd = openSync(join(directory, id + suffix), 'wx', 0o600);
    try { writeFileSync(fd, '1\n'); fsyncSync(fd); } finally { closeSync(fd); }
    const parent = openSync(directory, 'r');
    try { fsyncSync(parent); } finally { closeSync(parent); }
  }
  try {
    try { reserve('.started'); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (lstatSync(join(directory, id+'.done')).isFile()) return failed('ALREADY_ATTEMPTED');
      throw new CollectionError('SESSION_BUSY');
    }
    const result = await run();
    reserve('.done');
    return result;
  } catch { throw new CollectionError('LOCAL_ATTEMPT_UNKNOWN'); }
  finally { rmdirSync(lock); }
}
