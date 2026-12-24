import { createPublicKey, verify } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { canonical } from './core.js';
import { fingerprint } from './monitor.js';
import { readBoundedJson } from './rollout.js';
import { CollectionError } from './transport.js';

export const requireCase = (condition, code = 'FACTORY_BINDING_INVALID') => {
  if (!condition) throw new CollectionError(code);
};
export const sha = value => typeof value === 'string' && /^[0-9a-f]{40}$/u.test(value);
export const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
export const positive = value => Number.isSafeInteger(value) && value > 0;
export const same = (left, right) => canonical(left) === canonical(right);
export const exact = (object, fields) => object && Object.getPrototypeOf(object) === Object.prototype
  && fields.length === Object.keys(object).length && fields.every(key => Object.hasOwn(object, key));

export function readCase(directory, name) {
  return readBoundedJson(join(directory, name), { noFollow: true });
}

function outside(parent, path) {
  const delta = relative(realpathSync(parent), realpathSync(path));
  return delta.startsWith('..' + sep) || isAbsolute(delta);
}

const roles = ['client', 'verifier', 'build', 'deployment', 'traffic'];
function decode(value, size) {
  requireCase(typeof value === 'string' && value.length === Math.ceil(size * 4 / 3), 'FACTORY_PROOF_INVALID');
  const bytes = Buffer.from(value, 'base64url');
  requireCase(bytes.length === size && bytes.toString('base64url') === value, 'FACTORY_PROOF_INVALID');
  return bytes;
}

// Independent producers sign one domain and role. No private key is loaded by the reader.
export function factoryBytes(role, record) {
  return Buffer.from(canonical({ audience: 'changeplane.factory.v1', role, record }));
}

export function verifyProof(pin, role, proof, subject) {
  try {
    const { record, signature } = proof;
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pin.keys[role] }, format: 'jwk' });
    requireCase(exact(proof, ['record', 'signature']) && same(record.subject, subject)
      && positive(record.atMs) && record.atMs <= Date.now()
      && verify(null, factoryBytes(role, record), key, decode(signature, 64)));
    return record;
  } catch { throw new CollectionError('FACTORY_PROOF_INVALID'); }
}

// An operator refreshes the exact snapshot pin independently of the writer.
// A timestamp supplied by a PR or a newer Git object cannot advance this pin.
export function openCase({ directory, trustFile, stateDirectory, cwd, runtimeTrustFile }) {
  requireCase([trustFile, stateDirectory, cwd].every(path => typeof path === 'string' && isAbsolute(path)));
  for (const path of [directory, stateDirectory, cwd]) requireCase(lstatSync(path).isDirectory());
  requireCase(outside(cwd, directory));
  requireCase(process.platform === 'win32' || !(lstatSync(stateDirectory).mode & 0o077));
  for (const path of [stateDirectory, trustFile, ...(runtimeTrustFile ? [runtimeTrustFile] : [])]) {
    requireCase(isAbsolute(path) && outside(directory, path) && outside(cwd, path));
  }
  const load = () => readBoundedJson(trustFile, { noFollow: true });
  const pin = load();
  const snapshot = readCase(directory, 'case.json');
  requireCase(pin.schemaVersion === 1 && positive(pin.epoch) && positive(pin.maxAgeSeconds) && pin.maxAgeSeconds <= 86400
    && digest(pin.planDigest) && digest(pin.scenarioDigest)
    && exact(pin.keys, roles) && new Set(Object.values(pin.keys)).size === roles.length
    && snapshot.schemaVersion === 1 && positive(snapshot.observedAtMs) && sha(snapshot.defaultSha)
    && positive(snapshot.issue) && positive(snapshot.team?.repositoryId)
    && typeof snapshot.repository === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/u.test(snapshot.repository)
    && ['current', 'rate_limited', 'revoked', 'unknown'].includes(snapshot.access)
    && fingerprint(snapshot) === pin.snapshotDigest);
  for (const key of Object.values(pin.keys)) decode(key, 32);
  const fresh = () => snapshot.observedAtMs <= Date.now() && Date.now() < snapshot.observedAtMs + pin.maxAgeSeconds * 1000;
  function recheck() {
    requireCase(same(pin, load()) && fingerprint(readCase(directory, 'case.json')) === pin.snapshotDigest && fresh(), 'EVIDENCE_CHANGED');
  }
  return { pin, snapshot, fresh, recheck };
}
