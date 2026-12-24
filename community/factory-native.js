// Optional, operator-owned test client. No model, Git, provider or signing
// credentials are part of this process protocol.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { digest, requireCase } from './factory-proof.js';

export function privateDigest(file, limit = 2_000_000) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const fileInfo = fstatSync(fd);
    requireCase(fileInfo.isFile() && fileInfo.size > 0 && fileInfo.size <= limit);
    return createHash('sha256').update(readFileSync(fd)).digest('hex');
  } finally { closeSync(fd); }
}

export async function nativeTurn({ binary, directory, job, interrupt = false, deadline, lockFd, onProgress }, onReady) {
  requireCase(isAbsolute(binary) && isAbsolute(directory) && digest(job.requestId) && deadline > Date.now());
  const file = join(directory, 'session.json');
  if (job.attempt) requireCase(digest(job.checkpoint) && privateDigest(file) === job.checkpoint);
  const env = Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'LC_CTYPE']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  // A surviving tool-free client keeps the same kernel lock until exit. It
  // inherits only an empty lock file, never the journal or the signing key.
  const stdio = ['pipe', 'pipe', 'ignore'];
  if (lockFd !== undefined) stdio.push(lockFd);
  const child = spawn(binary, [], { cwd: directory, env, stdio });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(fail, Math.min(120_000, Math.max(1, deadline - Date.now())));
    let ready = false, streaming = false, stopped = false, answer, failed = false, body = '', size = 0;
    function fail() {
      failed = true;
      child.kill('SIGKILL');
    }
    child.once('error', fail);
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (failed) return;
      try {
        size += Buffer.byteLength(chunk);
        requireCase(size <= 16_384);
        body += chunk;
        while (body.includes('\n')) {
          const end = body.indexOf('\n');
          const event = JSON.parse(body.slice(0, end));
          body = body.slice(end + 1);
          requireCase(event.thread === job.thread && event.requestId === job.requestId && Date.now() < deadline);
          if (!ready) {
            requireCase(event.event === 'ready' && (event.checkpoint ?? null) === job.checkpoint && !event.proposal);
            ready = true;
            onReady?.(child.pid);
            if (interrupt) {
              requireCase(job.attempt === 1 && child.kill('SIGKILL'));
              stopped = true;
            } else child.stdin.end('generate ' + job.requestId + '\n');
          } else if (event.event === 'generating') {
            requireCase(onProgress && !stopped && !answer && !streaming && Number.isSafeInteger(event.bytes)
              && event.bytes > 0 && event.bytes <= 4096 && !event.proposal);
            streaming = true;
            onProgress({ pid: child.pid, bytes: event.bytes }, () => child.kill('SIGKILL'));
          } else {
            requireCase(!stopped && !answer && event.event === 'proposal' && typeof event.proposal === 'string'
              && event.proposal.length <= 4096 && digest(event.checkpoint) && event.checkpoint !== job.checkpoint);
            answer = event;
          }
        }
      } catch { fail(); }
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      try {
        requireCase(!failed && ready && !body && Date.now() < deadline);
        if (interrupt) {
          requireCase(stopped && !answer && signal === 'SIGKILL' && privateDigest(file) === job.checkpoint);
          resolve({ pid: child.pid, signal, checkpoint: job.checkpoint });
        } else {
          requireCase(code === 0 && !signal && answer && privateDigest(file) === answer.checkpoint);
          resolve({ pid: child.pid, proposal: answer.proposal, checkpoint: answer.checkpoint });
        }
      } catch { reject(new Error('NATIVE_TURN_UNAVAILABLE')); }
    });
    child.stdin.write(JSON.stringify(job) + '\n');
  });
}
