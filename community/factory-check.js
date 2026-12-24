import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifyRetry } from './retry-scenarios.js';
import { makeRetry } from '../examples/factory-retry/src/retry.mjs';

// These controls are fixed, trusted fixture implementations. No input from a
// checkout is evaluated in this process. The expected failure matters: a
// timeout or a broken harness is not a successful mutation check.
export function earlyClear(request) {
  let pending;
  return () => {
    if (!pending) {
      pending = request();
      Promise.resolve().then(() => { pending = undefined; });
    }
    return pending;
  };
}

const controls = [
  ['no coalescing', request => request, 'DUPLICATE_REQUEST'],
  ['early unlock', earlyClear, 'DUPLICATE_REQUEST'],
  ['never unlock', request => {
    let pending;
    return () => pending ??= request();
  }, 'RETRY_AFTER_SETTLEMENT'],
  ['swallowed rejection', request => makeRetry(() => request().catch(() => undefined)), 'RESULT_NOT_SHARED'],
  ['extra request on third click', request => {
    const retry = makeRetry(request);
    let presses = 0;
    return () => ++presses === 3 ? request() : retry();
  }, 'DUPLICATE_REQUEST'],
];

export async function checkFactory(seed = 71) {
  const options = { seed, depth: 3, extra: 32 };
  const reference = await verifyRetry(makeRetry, options);
  const mutations = [];
  for (const [name, make, expected] of controls) {
    const { failure, counterexample } = await verifyRetry(make, options);
    mutations.push({ name, expected, failure, counterexample, detected: expected === failure });
  }
  const detected = mutations.filter(m => m.detected).length;
  const healthy = !reference.failure && detected === mutations.length;
  const hash = createHash('sha256');
  for (const path of ['./retry-scenarios.js', './factory-check.js', '../examples/factory-retry/src/retry.mjs']) {
    hash.update(readFileSync(new URL(path, import.meta.url))).update('\0');
  }
  return { kind: 'changeplane.factory-self-test', schemaVersion: 1, decision: healthy ? 'CONTROLS_PASSED' : 'HELD',
    sourceDigest: hash.digest('hex'), options, reference, detected, mutations,
    authority: { advisory: true, approval: false, acceptance: false, merge: false, deploy: false },
    limitation: 'Synthetic Retry only. No repository, deployment or production outcome was checked.',
    nextAction: healthy ? 'Check an accepted issue with team verify OWNER/REPO ISSUE_NUMBER --format text.'
      : 'Inspect the failed control with the reported seed and schedule before relying on this verifier.' };
}

export function checkText(r) {
  return [
    `Retry · ${r.decision} · seed ${r.options.seed}`,
    `${r.reference.passed}/${r.reference.total} schedules passed · ${r.detected}/${r.mutations.length} seeded faults detected`,
    ...[...(r.reference.failure ? [{ name: 'reference', ...r.reference }] : []), ...r.mutations].map(m => {
      const schedule = m.counterexample;
      const trace = schedule ? ['click', ...schedule.pauses.map(p => p + ' → click')].join(' → ')
        + (schedule.fail ? ' (rejection case)' : ' (success case)') : 'no counterexample';
      return `  ${m.name} · ${m.failure ?? 'MISSED'} · ${trace}`;
    }),
    r.limitation,
    r.nextAction,
  ].join('\n') + '\n';
}
