import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { retrySchedules, verifyRetry } from './retry-scenarios.js';
import { checkFactory, earlyClear } from './factory-check.js';
import { exercise } from '../examples/factory-retry/native-checks.mjs';

test('bounded enumeration covers every pause sequence of length one to three and both settlements', () => {
  const paths = retrySchedules(1, 0, 3);
  assert.equal(paths.length, 78);
  assert.equal(new Set(paths.map(p => JSON.stringify(p))).size, 78);
  assert.equal(paths.filter(p => p.fail).length, 39);
  assert.deepEqual(retrySchedules(71, 32), retrySchedules(71, 32));
  assert.notDeepEqual(retrySchedules(71, 32), retrySchedules(72, 32));
  for (const args of [[0], [-1], [0x100000000], [1, 129], [1, 0.1], [1, 0, 4]]) {
    assert.throws(() => retrySchedules(...args), RangeError);
  }
});

test('automated verifier detects each seeded fault for the intended reason', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network'));
  const report = await checkFactory();
  assert.equal(report.decision, 'CONTROLS_PASSED');
  assert.equal(report.reference.passed, 110);
  assert.equal(report.detected, 5);
  assert.ok(report.mutations.every(m => m.detected && m.counterexample));
  assert.equal(report.authority.acceptance, false);
  assert.match(report.sourceDigest, /^[0-9a-f]{64}$/u);
});

test('early unlock fails both isolated PR and integration checks even with successful responses', async () => {
  const r = await verifyRetry(earlyClear);
  assert.equal(r.passed, 2);
  assert.deepEqual(r.counterexample, { pauses: ['microtask'], fail: false });
  const web = 'export ' + earlyClear.toString().replace('earlyClear', 'makeRetry');
  const api = 'export function retryable(status){return [408,429,500,502,503,504].includes(status)}';
  assert.equal(exercise({ web }, tmpdir()), 'DUPLICATE_REQUEST');
  assert.notEqual(exercise({ api, web }, tmpdir()), null);
});

test('abnormal exits and timed out cases do not silently count as completed checks', async () => {
  const stalled = request => () => { request(); return new Promise(() => {}); };
  const stuck = request => { let result; return () => result ??= stalled(request)(); };
  const result = await verifyRetry(stuck, { timeoutMs: 100 });
  assert.equal(result.failure, 'TIMEOUT');
  assert.equal(result.passed, 0);
  assert.equal((await verifyRetry(() => { throw new Error('hidden'); })).failure, 'HANDLER_ERROR');
  await assert.rejects(verifyRetry(earlyClear, { timeoutMs: 0 }), RangeError);
});

test('self-test CLI is reproducible without credentials and rejects notification and invalid seeds', () => {
  const run = (...args) => spawnSync(process.execPath, [resolve('bin/changeplane.js'), 'factory', '--self-test', ...args],
    { cwd: tmpdir(), env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, encoding: 'utf8' });
  const ok = run('--seed', '4294967295', '--format', 'text');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /110\/110.*5\/5/u);
  for (const args of [['--notify', 'web'], ['--seed', '0'], ['--seed', '4294967296'], ['--seed', '1.2']]) {
    assert.equal(run(...args).status, 2);
  }
});
