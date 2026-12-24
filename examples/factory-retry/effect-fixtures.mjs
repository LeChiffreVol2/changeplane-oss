// Synthetic producers. Neither scenario names nor the independent oracle
// travel to the evaluator. All timestamps use a virtual clock.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deliveryDigest } from '../../community/team.js';
import { fingerprint } from '../../community/monitor.js';
import { inventoryBytes } from '../../community/runtime-trust.js';
import { effectToken } from '../../community/effects.js';

const hash = v => createHash('sha256').update(v).digest('hex');
const secret = Buffer.from(hash('synthetic-private-marker'), 'hex');
export const opaque = (purpose, ...ids) => effectToken(secret, purpose, ...ids.map(String));
const width = 200000;
const operations = {
  A: ['child'], P: ['publish'], C: ['stored-replay', 'concurrent-insert', 'telegram-replay', 'line-replay'],
  D: ['delivery'], T: ['mail-sync'],
};

function scopesFor(type, operation, multiple) {
  const scope = (tenant, account, channel, target) => opaque('scope', tenant, account, channel, target);
  const one = scope(1, 1, operation, 1);
  if (!multiple) return [one];
  if (type === 'P') return [one, scope(1, 2, operation, 1)];
  if (type === 'C') return [one, scope(1, 1, operation, 2), scope(1, 1, 'alternate', 1)];
  if (type === 'D') return [one, scope(2, 1, operation, 1), scope(1, 1, operation, 2)];
  return [one, scope(1, 2, operation, 1), scope(2, 1, operation, 1)];
}

function deliveryFor(type, seed) {
  const tasks = (type === 'C' ? ['inbox', 'channels'] : ['work']).map((task, i) => ({
    task, state: 'merged', pullRequest: i + 3, headSha: hash('head' + seed + task).slice(0, 40),
    mergeCommitSha: hash('merge' + seed + task).slice(0, 40),
    acceptanceCriteria: type === 'A' ? ['One child per request.', 'Completion latency is bounded.']
      : type === 'C' ? operations.C.slice(i*2, i*2+2).map(op => 'Store one row for ' + op)
        : ['One durable identity per intended action.'],
  }));
  const baseSha = hash('revision' + seed).slice(0, 40);
  const delivery = { kind: 'changeplane.issue-delivery', repository: 'example/effects', repositoryId: 41,
    issue: 1, issueId: 91, issueRevision: hash('issue' + seed), planDigest: hash('plan' + seed),
    baseSha, policySha: baseSha, readyForAcceptance: true, blockers: [], tasks };
  delivery.digest = deliveryDigest(delivery);
  return delivery;
}

function source() { return { complete: true, rows: [] }; }
function countUnique(source) {
  if (source) source.count = new Set(source.rows.map(r => r.scope + '/' + r.id)).size;
}

// Destination state lives independently of the worker's attempt log.
// The two concurrent tasks both read before either may write.
function destination(previous = []) {
  const store = new Map(previous);
  function insert(id, ts) { if (!store.has(id)) store.set(id, ts); }
  function deliver(ts, duplicates, race) {
    const checkThenWrite = () => {
      const empty = !store.size;
      return n => { if (empty || duplicates) insert(duplicates ? n : 0, ts + n); };
    };
    const first = checkThenWrite();
    const second = race ? checkThenWrite() : null;
    first(0);
    (second ?? checkThenWrite())(1);
  }
  return { insert, deliver, snapshot: () => [...store] };
}

function simulate(type, rule, index, start, opts) {
  const { operation, effect } = rule;
  const stream = { operation, intents: source(), attempts: source(), observations: source() };
  for (let i = 0; i < (opts.count ?? 20); i++) {
    const focus = (opts.index ?? 0) === i && (opts.stream ?? 0) === index;
    const fault = focus ? opts.fault : undefined;
    const scope = effect.scopes[i % effect.scopes.length];
    const occurrence = Math.floor(i / effect.scopes.length);
    const id = (role, ...parts) => opaque(role, start, occurrence, ...parts);
    const intent = id('intent');
    const at = start + 100 + i;
    stream.intents.rows.push({ id: intent, scope, atMs: at });
    const log = (kind, n, atMs, extra = {}) => {
      const row = { id: id('event', kind, n), scope, kind, atMs, ...(kind === 'receipt' ? {} : { intent }), ...extra };
      stream.observations.rows.push(row);
      return row;
    };
    let provider = destination();
    const tries = { A: fault === 'burst' ? opts.children : 1, P: 4, C: 2, D: 3, T: 4 }[type];
    for (let n = 0; n < tries; n++) {
      const attempt = id('attempt', n);
      const offset = type === 'A' && tries > 1 ? Math.floor(n * 150000 / (tries-1))
        : type === 'P' ? Math.floor(n * 17000 / 3) : n * 100;
      const atMs = at + offset + 10;
      // New worker and trace for every retry. Only the final response reaches the publisher.
      stream.attempts.rows.push({ id: attempt, scope, atMs, intent: fault === 'unlinked' ? null : intent,
        trace: id('trace', n), ack: type !== 'P' || n === tries - 1 });
      if (type === 'D') {
        let value = id('delivery');
        if (fault === 'rotate' && n) value = id('delivery', n);
        if (fault === 'absent' && n === 1) value = null;
        if (fault === 'collision') value = opaque('delivery', start, 1);
        log('receipt', n, atMs + 1, { attempt, value });
      } else if (type === 'A' && fault !== 'zero') provider.insert(n, atMs);
      else if (type === 'P' && fault !== 'zero') {
        if (n === 2) provider = destination(provider.snapshot());
        provider.insert(fault === 'duplicate' ? n : 0, atMs);
      } else if (type === 'T' && fault !== 'zero') {
        // The send and first sync race at a read barrier. Only durable
        // store rows survive the restart before resync and repeated upsert.
        if (n === 1) provider.deliver(atMs, fault === 'duplicate', true);
        if (n === 2) provider = destination(provider.snapshot());
        if (n >= 2) provider.insert(0, atMs);
      }
    }
    if (type === 'C') provider.deliver(at + 150, fault === 'duplicate', operation === 'concurrent-insert');
    for (const [n, when] of provider.snapshot()) {
      const row = log('result', n, type === 'T' ? at + 600 : when, { value: id('object', n) });
      if (type === 'P' && opts.repeat) stream.observations.rows.push({ ...row });
    }
    if (type === 'A') {
      const callback = at + 152000;
      if (fault !== 'no-callback') {
        const row = log('callback', 0, callback);
        stream.observations.rows.push({ ...row });
        if (fault !== 'reversed') log('callback', 1, callback + 100);
      }
      if (fault !== 'no-terminal') log('terminal', 0, callback + (focus ? opts.delay ?? 999 : 999));
    }
    if (fault !== 'pending') log('end', 0, at + 190000);
  }
  if (opts.fault === 'ack-only' && index === 0) stream.observations = null;
  if (opts.fault === 'partial' && index === 0) stream.observations.complete = false;
  for (const data of [stream.intents, stream.attempts, stream.observations]) countUnique(data);
  return stream;
}

export function binding(delivery, plan, revision) {
  return { repositoryId: delivery.repositoryId, issue: delivery.issue, deliveryDigest: delivery.digest,
    rulesDigest: fingerprint(plan), service: plan.service, environment: plan.environment,
    baseline: plan.baseline, candidate: delivery.baseSha, issueRevision: delivery.issueRevision,
    planDigest: delivery.planDigest, policySha: delivery.policySha, targetId: plan.effectPolicy.targetId, revision };
}

export function fixture(type, opts = {}) {
  const seed = opts.seed ?? 1;
  const delivery = deliveryFor(type, seed);
  const checks = operations[type].map((operation, i) => ({
    operation, task: delivery.tasks[Math.floor(i/2)].task, criterion: i%2,
    effect: { kind: type === 'D' ? 'identity' : 'cardinality', scopes: scopesFor(type, operation, opts.multiple),
      ...(type === 'D' ? {} : { limit: 1 }) },
  }));
  if (type === 'A') checks.push({ ...checks[0], criterion: 1,
    effect: { kind: 'duration', maxMs: 1000, scopes: checks[0].effect.scopes } });
  const endMs = opts.endMs ?? 1700000000000;
  const candidate = { startMs: endMs - width, endMs };
  const baseline = { startMs: endMs - 2*width, endMs: candidate.startMs };
  const plan = { service: 'synthetic', environment: 'test', deliveryDigest: delivery.digest, checks,
    baseline: hash('before' + seed).slice(0,40), effectPolicy: { trust: opts.signed ? 'signed' : 'local',
      targetId: 'exercise', baseline, candidate } };
  const sample = (period, revision, options) => ({
    schemaVersion: 1, binding: binding(delivery, plan, revision),
    windows: [{ ...period, closed: true, dropped: 0, streams: operations[type].slice(0, options.only ?? 4)
      .map((_, i) => simulate(type, checks[i], i, period.startMs, options)) }],
  });
  return [delivery, plan, sample(baseline, plan.baseline, {}), sample(candidate, delivery.baseSha, opts)];
}

export function split(sample, delta = 8000) {
  const [w] = sample.windows;
  const middle = w.startMs + delta;
  const part = (startMs, endMs) => {
    const slice = { ...structuredClone(w), startMs, endMs };
    for (const stream of slice.streams) for (const key of ['intents', 'attempts', 'observations']) {
      if (stream[key]) stream[key].rows = stream[key].rows.filter(row => row.atMs >= startMs && row.atMs < endMs);
      countUnique(stream[key]);
    }
    return slice;
  };
  sample.windows = [part(w.startMs, middle), part(middle, w.endMs)];
}

export function writeFiles(dir, inputs) {
  return ['delivery', 'checks', 'before', 'after'].map((name, i) => {
    const file = join(dir, name + '.json');
    writeFileSync(file, JSON.stringify(inputs[i]), { mode: 0o600 });
    return file;
  });
}

// Sign the deployment inventory, including every file hash, using an
// ephemeral, synthetic producer. No private key leaves this function.
export function signedFixture(root, inputs) {
  const [delivery, plan, before, after] = structuredClone(inputs);
  const directory = join(root, 'inventory'), trustFile = join(root, 'trust.json');
  mkdirSync(directory, { mode: 0o700 });
  const write = (file, data) => {
    const bytes = JSON.stringify(data);
    writeFileSync(join(directory, file), bytes, { mode: 0o600 });
    return hash(bytes);
  };
  const deployment = (revision, generation, activatedAtMs) => ({ id: 'd' + generation, generation,
    gitSha: revision, artifactSha256: hash(revision), activatedAtMs });
  const { baseline: b, candidate: c, targetId } = plan.effectPolicy;
  const baseline = deployment(plan.baseline, 1, b.startMs);
  const candidate = deployment(delivery.baseSha, 2, c.startMs);
  const record = { schemaVersion: 1, repositoryId: delivery.repositoryId, targetId, service: plan.service,
    environment: plan.environment, deliveryDigest: delivery.digest, baseline, candidate,
    before: { ...b, sha256: write('before.json', { ...before, binding: { ...before.binding, deployment: baseline } }) },
    windows: after.windows.map((w, i) => ({ startMs: w.startMs, endMs: w.endMs, trafficPercent: 100,
      sha256: write((i+1)+'.json', { ...after, binding: { ...after.binding, deployment: candidate }, windows: [w] }) })) };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const epoch = 1, issuedAtMs = c.endMs;
  const bytes = inventoryBytes({ role: 'rollout', epoch, issuedAtMs, rulesDigest: fingerprint(plan), record });
  const signature = sign(null, bytes, privateKey).toString('base64url');
  write('delivery.json', delivery);
  write('checks.json', plan);
  write('deployment.json', { record, issuedAtMs, signature });
  writeFileSync(trustFile, JSON.stringify({ schemaVersion: 1, repositoryId: record.repositoryId,
    targetId, service: plan.service, environment: plan.environment, publicKey: publicKey.export({ format: 'jwk' }).x,
    epoch, maxAgeSeconds: 3600, subjects: { rollout: { deployment: candidate, minimumWindows: record.windows.length } } }),
  { mode: 0o600 });
  return { directory, trustFile };
}
