// Disposable producer for the synthetic checkout only. Real signing belongs
// outside the application and reader, under independent operator control.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntimeSensor } from '../../community/runtime-sensor.js';
import { inventoryBytes } from '../../community/runtime-trust.js';
import { fingerprint, readMonitor } from '../../community/monitor.js';
import { readIncident } from '../../community/incident.js';
import { runRollbackDrill } from '../../community/rollback-drill.js';
import { createExercise } from './operations.mjs';
import { makeRetry } from './src/retry.mjs';
import { replayPolicy } from '../../community/policy-replay.js';

function replace(directory, file, value) {
  const bytes = JSON.stringify(value);
  const temp = join(directory, file + '.tmp');
  writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
  renameSync(temp, join(directory, file));
  return createHash('sha256').update(bytes).digest('hex');
}

async function capture(directory, file, deployment, window, regressed) {
  const sensor = createRuntimeSensor({ deployment, service: 'search', environment: 'local', revision: deployment.gitSha });
  for (let i = 0; i < 100; i++) {
    await sensor.observe('search.retry', async () => {
      sensor.recordFlag('fastRetry', i < 20);
      if (regressed && i < 5) {
        try { throw new TypeError('private-marker'); }
        catch (error) { sensor.recordException(error); }
      }
      if (regressed && i === 0) sensor.markFailed();
      const request = () => sensor.observe('search.request', async () => 'ok');
      const retry = regressed ? request : makeRetry(request);
      await Promise.all([retry(), retry()]);
    });
  }
  const batch = sensor.drain();
  // Fix time and latency to make the percentile boundary deterministic.
  const spans = batch.export.resourceSpans[0].scopeSpans[0].spans;
  let slow = regressed;
  for (const span of spans) {
    const start = BigInt(window.startMs + 1) * 1_000_000n;
    span.startTimeUnixNano = String(start);
    const parent = span.name === 'search.retry';
    span.endTimeUnixNano = String(start + (slow && parent ? 250_000_000n : parent ? 5_000_000n : 1_000_000n));
    if (parent) slow = false;
    for (const event of span.events ?? []) event.timeUnixNano = String(start);
  }
  window.sha256 = replace(directory, file, batch);
}

export async function signedExercise(root, keys = generateKeyPairSync('ed25519')) {
  const fixture = await createExercise(root);
  const { directory, fix, health, record, correctionRecord, healthRecord } = fixture;
  const plan = JSON.parse(readFileSync(join(directory, 'checks.json')));
  Object.assign(plan.checks[0], { latencySlo: { percentile: 100, maxMs: 200 }, flag: 'fastRetry' });
  replace(directory, 'checks.json', plan);
  const rulesDigest = fingerprint(plan);
  const trustFile = join(root, 'producer.json');
  const pin = deployment => ({ deployment, minimumWindows: 1 });
  const policy = {
    schemaVersion: 1, publicKey: keys.publicKey.export({ format: 'jwk' }).x, epoch: 1, maxAgeSeconds: 3600,
    repositoryId: record.repositoryId, service: record.service, environment: record.environment, targetId: record.targetId,
    subjects: { rollout: pin(record.candidate), correction: pin(correctionRecord.candidate), restoration: pin(healthRecord.candidate) },
  };
  replace(root, 'producer.json', policy);
  await capture(directory, 'before.json', record.baseline, record.before, false);
  for (const [dir, role, entry] of [[directory, 'rollout', record], [fix, 'correction', correctionRecord], [health, 'restoration', healthRecord]]) {
    for (const [i, window] of entry.windows.entries()) {
      await capture(dir, (i + 1) + '.json', entry.candidate, window, role === 'rollout');
    }
    if (role !== 'rollout') entry.incidentDigest = readIncident(directory, undefined, undefined, trustFile).incidentDigest;
    const issuedAtMs = Date.now();
    const bytes = inventoryBytes({ role, epoch: policy.epoch, issuedAtMs, rulesDigest, record: entry });
    replace(dir, 'deployment.json', { record: entry, issuedAtMs, signature: sign(null, bytes, keys.privateKey).toString('base64url') });
  }
  // Synthetic CI is green even though this exact head duplicates requests.
  const replay = join(root, 'replay');
  mkdirSync(replay);
  const baseSha = record.baseline.gitSha, headSha = record.candidate.gitSha;
  const ci = { baseSha, headSha, currentHeadSha: headSha, plannedPaths: ['retry.mjs'],
    checks: [{ name: 'Behavior', source: 'github-actions', workflowPath: '.github/workflows/ci.yml',
      headSha, status: 'completed', conclusion: 'success' }] };
  replace(replay, 'ci.json', ci);
  replace(replay, 'cases.json', { schemaVersion: 1, proposed: { manualOperations: ['search.retry'] },
    cases: [{ pullRequest: 4, baseSha, headSha, ci, runtime: { service: record.service, environment: record.environment,
      revision: baseSha, hasCandidate: true } }] });
  replace(replay, '4.before.json', JSON.parse(readFileSync(join(directory, 'before.json'))));
  replace(replay, '4.head.json', JSON.parse(readFileSync(join(directory, '1.json'))));
  return { ...fixture, trustFile, policy, rulesDigest, replay };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3) throw new Error('Supply a new directory or no arguments.');
  const destination = process.argv[2];
  const root = destination ? resolve(destination) : mkdtempSync(join(tmpdir(), 'changeplane-signed-'));
  if (destination) mkdirSync(root, { mode: 0o700 });
  try {
    const { directory, fix, health, trustFile, replay, cwd } = await signedExercise(root);
    const [review] = replayPolicy(replay, { cwd }).cases;
    console.log('Synthetic checks', review.ci.decision, '· runtime routing', review.current);
    const report = readMonitor(directory, undefined, trustFile);
    const [check] = report.latestChecks;
    console.log('Synthetic producer verified', report.provenance.producerVerified);
    console.log('p95 and maximum (ms)', check.candidate.p95Ms, check.candidate.p100Ms);
    console.log('Flag ON and OFF error fractions', check.candidate.flag.on.errorFraction, check.candidate.flag.off.errorFraction);
    console.log('Alerts', report.alerts.map(item => item.signal).join(', '));
    console.log('Correction', readIncident(directory, fix, undefined, trustFile).decision);
    console.log('Simulated rollback', runRollbackDrill(directory, health, trustFile).health);
    if (destination) console.log('Synthetic public pin', trustFile);
  } finally {
    if (!destination) rmSync(root, { recursive: true, force: true });
  }
}
