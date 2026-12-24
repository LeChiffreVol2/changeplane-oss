// Reviewer-owned exercise, outside the synthetic Git checkout.
import assert from 'node:assert/strict';

export async function checkRetry(makeRetry, retryable, verifyRetry) {
  assert.equal(retryable(429), true);
  assert.equal(retryable(503), true);
  assert.equal(retryable(401), false);
  assert.equal(retryable(400), false);
  let calls = 0;
  const retry = makeRetry(async () => {
    calls++;
    if (calls === 1) throw new Error('synthetic rejection');
    return calls;
  });
  const pair = await Promise.allSettled([retry(), retry()]);
  assert.deepEqual(pair.map(item => item.status), ['rejected', 'rejected']);
  assert.equal(calls, 1);
  assert.equal(await retry(), 2);
  assert.equal(await retry(), 3);
  const scenario = await verifyRetry(makeRetry, { seed: 71, extra: 8 });
  assert.equal(scenario.failure, null);
}
