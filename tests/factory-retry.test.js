import assert from 'node:assert/strict';
import test from 'node:test';

test('API makes only transient failures retryable', async () => {
  const { retryable } = await import('../examples/factory-retry/src/api.mjs');
  assert.equal(retryable(503), true);
  assert.equal(retryable(400), false);
});
test('repeated presses share one request and a later press can retry', async () => {
  const { makeRetry } = await import('../examples/factory-retry/src/retry.mjs');
  let requests = 0, finish, fail;
  const retry = makeRetry(() => {
    requests++;
    return new Promise((res, rej) => { finish = res; fail = rej; });
  });
  const one = retry(), two = retry();
  await Promise.resolve();
  assert.equal(requests, 1, 'two presses during one pending request must start exactly one request');
  finish('ok');
  assert.deepEqual(await Promise.all([one, two]), ['ok', 'ok']);
  const next = retry();
  await Promise.resolve();
  assert.equal(requests, 2);
  fail(new Error('temporary'));
  await assert.rejects(next, /temporary/);
  const third = retry();
  await Promise.resolve();
  assert.equal(requests, 3);
  finish('recovered');
  assert.equal(await third, 'recovered');
});
