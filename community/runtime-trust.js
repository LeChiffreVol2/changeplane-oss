import { createHash, createPublicKey, verify } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { canonical } from './core.js';
import { readBoundedJson } from './rollout.js';
import { CollectionError } from './transport.js';

const scope = ['repositoryId', 'targetId', 'service', 'environment'];
const roles = ['rollout', 'correction', 'restoration'];
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const requireTrust = condition => { if (!condition) throw new CollectionError('RUNTIME_SIGNATURE_INVALID'); };
const decode = (value, size) => {
  requireTrust(typeof value === 'string' && value.length === Math.ceil(size * 4 / 3));
  const bytes = Buffer.from(value, 'base64url');
  requireTrust(bytes.length === size && bytes.toString('base64url') === value);
  return bytes;
};

// The producer signs these bytes outside the reader. No signing key or
// executable callback is accepted by the CLI or MCP.
export function inventoryBytes({ role, epoch, issuedAtMs, rulesDigest, record }) {
  return Buffer.from(canonical({ audience: 'changeplane.runtime-inventory.v1', role, epoch, issuedAtMs, rulesDigest, record }));
}

export function unpackInventory(payload, trustFile) {
  if (trustFile === undefined) {
    requireTrust(!Object.hasOwn(payload ?? {}, 'signature') && !Object.hasOwn(payload ?? {}, 'record'));
    return payload;
  }
  requireTrust(exact(payload, ['record', 'issuedAtMs', 'signature']));
  return payload.record;
}

export function verifyInventory({ directory, payload, trustFile, role, rulesDigest }) {
  if (trustFile === undefined) return { producerVerified: false };
  try {
    requireTrust(isAbsolute(trustFile) && roles.includes(role));
    const path = relative(realpathSync(directory), realpathSync(trustFile));
    requireTrust(path.startsWith('..' + sep) || isAbsolute(path));
    const policy = readBoundedJson(trustFile, { noFollow: true });
    const { record, issuedAtMs, signature } = payload;
    requireTrust(exact(policy, ['schemaVersion', ...scope, 'publicKey', 'epoch', 'maxAgeSeconds', 'subjects'])
      && policy.schemaVersion === 1 && scope.every(key => policy[key] === record[key])
      && Number.isSafeInteger(policy.epoch) && policy.epoch > 0
      && Number.isSafeInteger(policy.maxAgeSeconds) && policy.maxAgeSeconds >= 1 && policy.maxAgeSeconds <= 86400
      && policy.subjects && Object.keys(policy.subjects).every(key => roles.includes(key)));
    const pin = policy.subjects[role];
    const pinnedPrefix = pin?.prefixDigest !== undefined;
    requireTrust(exact(pin, ['deployment', 'minimumWindows', ...(pinnedPrefix ? ['prefixDigest'] : [])])
      && canonical(pin.deployment) === canonical(record.candidate)
      && Array.isArray(record.windows) && record.windows.length <= 24 && Number.isSafeInteger(pin.minimumWindows)
      && pin.minimumWindows >= 0 && pin.minimumWindows <= record.windows.length);
    // The operator can checkpoint an accepted inventory between runs. A
    // longer history must include that exact record as an immutable prefix.
    if (pinnedPrefix) {
      const prefix = { ...record, windows: record.windows.slice(0, pin.minimumWindows) };
      requireTrust(createHash('sha256').update(canonical(prefix)).digest('hex') === pin.prefixDigest);
    }
    const keyBytes = decode(policy.publicKey, 32);
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: policy.publicKey }, format: 'jwk' });
    const bytes = inventoryBytes({ role, epoch: policy.epoch, issuedAtMs, rulesDigest, record });
    requireTrust(verify(null, bytes, key, decode(signature, 64)));
    const observedAtMs = record.windows.at(-1)?.endMs ?? record.candidate.activatedAtMs;
    const expiresAtMs = observedAtMs + policy.maxAgeSeconds * 1000;
    const now = Date.now();
    if (!Number.isSafeInteger(issuedAtMs) || issuedAtMs < observedAtMs || issuedAtMs > now || now >= expiresAtMs) {
      throw new CollectionError('RUNTIME_SIGNATURE_EXPIRED');
    }
    return { producerVerified: true, role, keyId: createHash('sha256').update(keyBytes).digest('hex'),
      epoch: policy.epoch, issuedAtMs, expiresAtMs };
  } catch (error) {
    if (error instanceof CollectionError && error.code === 'RUNTIME_SIGNATURE_EXPIRED') throw error;
    throw new CollectionError('RUNTIME_SIGNATURE_INVALID');
  }
}
