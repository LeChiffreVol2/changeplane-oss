// Pure preflight for the proposed operator-owned CD controller. No transport,
// credential lookup, deploy command, MCP tool or production route is registered.
import { createHash, verify } from 'node:crypto';
import { canonical } from './core.js';

const audience = 'changeplane.rollback.v1';
const hex = (value, length) => typeof value === 'string' && value.length === length && /^[a-f0-9]+$/u.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const label = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value);
const exact = (object, keys) => object && Object.getPrototypeOf(object) === Object.prototype
  && Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
const deployment = value => exact(value, ['id', 'gitSha', 'artifactSha256'])
  && label(value.id) && hex(value.gitSha, 40) && hex(value.artifactSha256, 64);
const sameDeployment = (a, b) => deployment(a) && deployment(b)
  && a.id === b.id && a.gitSha === b.gitSha && a.artifactSha256 === b.artifactSha256;
const held = reason => ({ disposition: 'HOLD', reason });

// policy, snapshot, evidence and clock come from independent trusted readers.
// A signed grant is insufficient to change the state of a deployment.
export function assessRollbackIntent({ envelope, policy, snapshot, evidence, nowMs }) {
  if (policy?.enabled !== true || policy.halted !== false) return held('DISABLED');
  const grant = envelope?.grant;
  if (!exact(grant, ['audience', 'nonce', 'repositoryId', 'environment', 'targetId', 'policySha', 'epoch',
    'generation', 'from', 'to', 'evidenceDigest', 'issuedAtMs', 'expiresAtMs'])
    || grant.audience !== audience || !hex(grant.nonce, 32) || !positive(grant.repositoryId)
    || !label(grant.environment) || !label(grant.targetId) || !hex(grant.policySha, 40) || !positive(grant.epoch)
    || !positive(grant.generation) || !deployment(grant.from) || !deployment(grant.to)
    || grant.from.id === grant.to.id || grant.from.artifactSha256 === grant.to.artifactSha256
    || !hex(grant.evidenceDigest, 64) || !positive(grant.issuedAtMs) || !positive(grant.expiresAtMs)
    || !exact(envelope, ['grant', 'signature']) || typeof envelope.signature !== 'string'
    || !/^[A-Za-z0-9_-]{86}$/u.test(envelope.signature)) return held('INVALID_GRANT');
  const bytes = Buffer.from(canonical(grant));
  try {
    if (policy.operatorKey?.type !== 'public' || policy.operatorKey.asymmetricKeyType !== 'ed25519'
      || !verify(null, bytes, policy.operatorKey, Buffer.from(envelope.signature, 'base64url'))) return held('INVALID_SIGNATURE');
  } catch { return held('INVALID_SIGNATURE'); }
  if (!positive(nowMs) || grant.expiresAtMs <= grant.issuedAtMs || grant.expiresAtMs - grant.issuedAtMs > 900_000
    || nowMs < grant.issuedAtMs || nowMs >= grant.expiresAtMs) return held('EXPIRED_OR_INVALID_WINDOW');
  const scope = ['repositoryId', 'environment', 'targetId'];
  if (![...scope, 'policySha', 'epoch'].every(key => grant[key] === policy[key])) return held('POLICY_CHANGED');
  if (!snapshot || !scope.every(key => snapshot[key] === grant[key]) || snapshot.generation !== grant.generation
    || !sameDeployment(snapshot.current, grant.from) || !sameDeployment(snapshot.knownGood, grant.to)
    || snapshot.rollbackCompatible !== true) return held('DEPLOYMENT_CHANGED_OR_INCOMPATIBLE');
  if (!evidence || !scope.every(key => evidence[key] === grant[key]) || evidence.generation !== grant.generation
    || !sameDeployment(evidence.subject, grant.from) || evidence.digest !== grant.evidenceDigest
    || evidence.regression !== true || !positive(evidence.observedAtMs) || evidence.observedAtMs > grant.issuedAtMs
    || nowMs - evidence.observedAtMs > 900_000) return held('EVIDENCE_UNAVAILABLE_OR_STALE');
  return { disposition: 'ELIGIBLE_FOR_CD_CHECK', grantDigest: createHash('sha256').update(bytes).digest('hex'),
    nonce: grant.nonce, expectedGeneration: grant.generation, expiresAtMs: grant.expiresAtMs };
}
