import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { canonical } from './core.js';
import { fingerprint, openRollout, observeRestoration } from './monitor.js';
import { limitSignals } from './outcome.js';
import { assessRollbackIntent } from './rollback-intent.js';

const held = reason => ({ disposition: 'HOLD', reason });
const identity = ({ id, gitSha, artifactSha256 }) => ({ id, gitSha, artifactSha256 });

// A single synchronous in-memory writer represents the operator's CD boundary.
// There is deliberately no provider interface, command execution or credential input.
export function simulatedWriter() {
  const receipts = new Map();
  let pending = false;
  return {
    submit(input) {
      const { nonce } = input.envelope?.grant ?? {};
      const prior = receipts.get(nonce);
      if (prior) {
        if (prior.grantDigest !== fingerprint(input.envelope.grant)) return held('NONCE_CONFLICT');
        if (prior.envelopeDigest !== fingerprint(input.envelope)) return held('INVALID_SIGNATURE');
        return structuredClone(prior.receipt);
      }
      const check = assessRollbackIntent(input);
      if (check.disposition === 'HOLD') return check;
      // Independent copies of an earlier CD snapshot cannot reserve the same
      // generation under another nonce while this request awaits reconciliation.
      if (pending) return held('OPERATION_IN_FLIGHT');
      const { snapshot } = input;
      if (!Number.isSafeInteger(snapshot.generation + 1)) return held('GENERATION_EXHAUSTED');
      // Admission, nonce consumption and generation reservation share one turn.
      const receipt = {
        disposition: 'REQUEST_ACCEPTED', operationId: 'simulation-' + (receipts.size + 1),
        grantDigest: check.grantDigest, generation: snapshot.generation + 1,
        artifact: structuredClone(snapshot.knownGood),
      };
      receipts.set(nonce, { grantDigest: check.grantDigest, envelopeDigest: fingerprint(input.envelope), receipt });
      pending = true;
      snapshot.generation = receipt.generation;
      return structuredClone(receipt);
    },
    lookup(nonce, grantDigest) {
      const prior = receipts.get(nonce);
      if (!prior) return held('UNKNOWN_OPERATION');
      if (prior.grantDigest !== grantDigest) return held('NONCE_CONFLICT');
      return structuredClone(prior.receipt);
    },
  };
}

export function reconcileDrill(receipt, active, health) {
  if (receipt?.disposition !== 'REQUEST_ACCEPTED' || active?.operationId !== receipt.operationId
    || active.generation !== receipt.generation || canonical(active.artifact) !== canonical(receipt.artifact)) return 'DEPLOYMENT_UNCONFIRMED';
  if (!health || health.operationId !== active.operationId || health.generation !== active.generation
    || canonical(health.artifact) !== canonical(active.artifact) || !Number.isSafeInteger(active.activatedAtMs)
    || !Number.isSafeInteger(health.startMs) || !Number.isSafeInteger(health.endMs)
    || health.startMs < active.activatedAtMs || health.endMs <= health.startMs) return 'HEALTH_UNKNOWN';
  return health.healthy === true ? 'HEALTH_RECOVERED' : health.healthy === false ? 'ROLLBACK_FAILED' : 'HEALTH_UNKNOWN';
}

export function runRollbackDrill(directory, healthDirectory, trustFile) {
  const original = openRollout(directory, undefined, trustFile);
  const { binding, baselineDeployment, gaps, authority, windows, alerts, latestChecks } = original.report;
  const summary = {
    kind: 'changeplane.rollback-drill', binding, authority, gaps, simulation: true, provenance: original.report.provenance,
    limitation: 'In-memory drill with a simulated clock, operator, healthy artifact and compatible schema. No real approval, deployment, provider call or recovery evidence.',
  };
  const hold = reason => ({ ...summary, decision: 'HOLD', reason,
    nextAction: 'No rollback was simulated. Review the latest incident, deployment and coverage with the operator.' });
  const latest = windows.at(-1);
  if (original.prepared.effectPolicy) return hold('EFFECTS_ADVISORY_ONLY');
  if (!latest || latest.decision !== 'INVESTIGATE') return hold('NO_CURRENT_SIGNAL');
  if (gaps.length || latestChecks.some(item => limitSignals(item, item.baseline).length)) return hold('INSUFFICIENT_HEALTH_EVIDENCE');
  const from = identity(binding.deployment), to = identity(baselineDeployment);
  const { repositoryId, environment, targetId } = binding;
  const scope = { repositoryId, environment, targetId };
  const generation = binding.deployment.generation;
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const nowMs = latest.endMs + 1000;
  const evidenceDigest = fingerprint({ binding, alerts });
  const policy = { ...scope, enabled: true, halted: false, epoch: 1, policySha: binding.candidate, operatorKey: publicKey };
  const grant = { ...scope, audience: 'changeplane.rollback.v1', nonce: randomBytes(16).toString('hex'),
    policySha: policy.policySha, epoch: policy.epoch, generation, from, to, evidenceDigest,
    issuedAtMs: nowMs, expiresAtMs: nowMs + 60_000 };
  const envelope = { grant, signature: sign(null, Buffer.from(canonical(grant)), privateKey).toString('base64url') };
  const input = { envelope, policy, nowMs,
    snapshot: { ...scope, generation, current: from, knownGood: to, rollbackCompatible: true },
    evidence: { ...scope, generation, subject: from, regression: true, digest: evidenceDigest, observedAtMs: latest.endMs } };
  const eligible = assessRollbackIntent(input);
  if (eligible.disposition === 'HOLD') return hold(eligible.reason);
  const writer = simulatedWriter();
  const halted = writer.submit({ ...input, policy: { ...policy, halted: true } });
  const stale = writer.submit({ ...input, snapshot: { ...input.snapshot, generation: generation + 1 } });
  if (halted.reason !== 'DISABLED' || stale.reason !== 'DEPLOYMENT_CHANGED_OR_INCOMPATIBLE') return hold('FENCE_FAILED');
  writer.submit(input); // Lose the reply. Only look up the original request.
  const receipt = writer.lookup(eligible.nonce, eligible.grantDigest);
  if (receipt.disposition === 'HOLD') return hold(receipt.reason);
  const active = { operationId: receipt.operationId, generation: receipt.generation, artifact: to, activatedAtMs: nowMs + 2000 };
  const measurement = healthDirectory ? observeRestoration(healthDirectory, original, evidenceDigest, active) : null;
  const healthy = measurement?.decision === 'NO_SIGNAL_OBSERVED' ? true : measurement?.decision === 'INVESTIGATE' ? false : null;
  const health = reconcileDrill(receipt, active, measurement && { ...active, startMs: measurement.startMs, endMs: measurement.endMs, healthy });
  const decision = health === 'ROLLBACK_FAILED' ? 'DRILL_FAILED'
    : measurement && health !== 'HEALTH_RECOVERED' ? 'INCOMPLETE' : 'DRILL_COMPLETED';
  const nextAction = health === 'HEALTH_RECOVERED' ? 'Review the synthetic recovery observations with the operator.'
    : health === 'ROLLBACK_FAILED' ? 'Inspect the restored artifact and remaining signals. No second rollback was requested.'
    : 'Inspect a separate health window for the restored artifact before declaring recovery.';
  return { ...summary, decision, incidentDigest: evidenceDigest, receipt, health, measurement,
    steps: ['SIGNED_PREFLIGHT', 'HALT_BLOCKED', 'STALE_GENERATION_BLOCKED', 'LOST_REPLY_RECONCILED', 'ARTIFACT_ACTIVE', health],
    nextAction };
}
