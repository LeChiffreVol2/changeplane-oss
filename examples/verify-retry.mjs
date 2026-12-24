// Replay one synthetic request. The CLI and the optional JSON view run the same checks.
// This example never opens a repository, sends a request or consumes credentials.
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { assess } from '../community/core.js';
import { sourceExample } from '../community/evidence-samples.js';
import { collectEvidence, displayEvidence } from '../community/evidence.js';

const snapshot = JSON.parse(readFileSync(new URL('./community/satisfied.json', import.meta.url), 'utf8'));
const next = {
  INVESTIGATE: 'The service owner checks for duplicate orders before acceptance.',
  NO_SIGNAL_OBSERVED: 'The reviewer checks whether the sample covers the intended behavior.',
  INCOMPLETE: 'The service owner supplies the missing records and checks again.'
};
const runs = [];
for (const variant of ['duplicate', 'fixed', 'ack']) {
  const input = await sourceExample('P', variant, 71);
  const { headSha } = input.contract.delivery.tasks[0];
  const pr = structuredClone(snapshot);
  pr.headSha = pr.currentHeadSha = pr.checks[0].headSha = headSha;
  pr.files = [{ path: 'src/orders.js' }];
  const assessment = assess(pr);
  // The evaluator checks the whole sample. Zoom in on the same request in each result.
  const result = displayEvidence(await collectEvidence(input, randomBytes(32)));
  const streams = input.pages.filter(page => page.index === 1).flatMap(page => page.streams);
  const attempts = streams.flatMap(s => s.attempts.split('\n').map(line => JSON.parse(line)))
    .filter(a => a.route === 'east' && a.request === 'job0');
  const records = streams.every(s => Array.isArray(s.observations))
    ? streams.flatMap(s => s.observations).filter(o =>
      o.partition === 'east' && o.foreignKey === 'job0' && o.recordType === 'result')
    : null;
  runs.push({
    variant, headSha, check: pr.checks[0].conclusion, assessment: assessment.decision,
    attempts: attempts.length, replies: attempts.filter(a => a.received).length,
    orders: records === null ? null : new Set(records.map(r => r.objectRef)).size,
    outcome: result.decision, next: next[result.decision] ?? 'Stop and inspect the evidence.'
  });
}
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(runs, null, 2));
} else {
  console.log('ChangePlane  /  Synthetic retry  /  One request should save one order');
  console.log('PR evidence  ·  ' + runs[0].assessment + '  ·  ' + runs[0].headSha.slice(0, 8));
  for (const run of runs) {
    const orders = run.orders === null ? 'unknown' : run.orders;
    console.log('\nCI ' + run.check + '  ·  Attempts ' + run.attempts + '  ·  Replies ' + run.replies +
      '  ·  Orders ' + orders + '  →  ' + run.outcome);
    console.log(run.next);
  }
  console.log('\nThese observations describe this sample only. A person accepts delivery. GitHub controls merge.');
}
