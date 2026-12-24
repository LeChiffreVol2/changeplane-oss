// Exercise the same retry control and Node sensor used by the local fixtures.
// The issue, PRs and SHA values in this example are synthetic.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { makeRetry } from './src/retry.mjs';
import { createRuntimeSensor } from '../../community/runtime-sensor.js';
import { deliveryDigest } from '../../community/team.js';
import { inspectOutcome } from '../../community/outcome.js';
import { formatReport } from '../../community/output.js';

const service = 'search', environment = 'local';
const baseline = 'a'.repeat(40);

async function capture(revision, coalesce) {
  const sensor = createRuntimeSensor({ service, environment, revision });
  for (let i = 0; i < 20; i++) {
    await sensor.observe('search.retry', async () => {
      const request = () => sensor.observe('search.request', async () => 'ok');
      const retry = coalesce ? makeRetry(request) : request;
      await Promise.all([retry(), retry()]);
    });
  }
  return sensor.drain().export;
}

export async function retryExample(fixed) {
  const candidate = (fixed ? 'c' : 'b').repeat(40);
  const delivery = {
    kind: 'changeplane.issue-delivery', repository: 'example/retry', repositoryId: 7,
    issue: 1, issueId: 101, issueRevision: '1'.repeat(64), planDigest: '2'.repeat(64),
    baseSha: candidate, policySha: candidate, readyForAcceptance: true, blockers: [],
    tasks: [{ task: 'web', state: 'merged', pullRequest: 4, headSha: (fixed ? 'e' : 'd').repeat(40),
      mergeCommitSha: candidate, acceptanceCriteria: ['Two pending retries make one request.'] }],
  };
  delivery.digest = deliveryDigest(delivery);
  const plan = { deliveryDigest: delivery.digest, service, environment, baseline,
    checks: [{ task: 'web', criterion: 0, operation: 'search.retry',
      maxDirectCalls: { operation: 'search.request', limit: 1 } }] };
  return [delivery, plan, await capture(baseline, true), await capture(candidate, fixed)];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const fixed of [false, true]) {
    const report = inspectOutcome(...await retryExample(fixed));
    console.log(fixed ? 'Synthetic run with shared requests' : 'Synthetic run with duplicate requests');
    console.log(formatReport(report, 'text'));
  }
}
