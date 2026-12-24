// Finite, operator-selected receipts. Never group by time, text, trace,
// HTTP success or the delivery identity under test.
import { canonical, minimumSamples, CollectionError } from './portable.js';

const exact = (o, fields) => o && Object.getPrototypeOf(o) === Object.prototype
  && Object.keys(o).length === fields.length && fields.every(k => Object.hasOwn(o, k));
const token = s => typeof s === 'string' && /^[0-9a-f]{64}$/u.test(s);
const natural = n => Number.isSafeInteger(n) && n >= 0;
const valid = (ok, code = 'OUTCOME_EFFECT_INVALID') => { if (!ok) throw new CollectionError(code); };
const policy = ok => valid(ok, 'OUTCOME_RULE_INVALID');
const timeRange = w => natural(w.startMs) && natural(w.endMs) && w.startMs < w.endMs && w.endMs <= Date.now();
export const effectLimits = Object.freeze({ bytes: 4194304, rows: 10000, windows: 24, checks: 40, scopes: 64 });

function rulesFor(plan) {
  const p = plan.effectPolicy;
  policy(exact(p, ['targetId', 'trust', 'baseline', 'candidate']) && typeof p.targetId === 'string'
    && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u.test(p.targetId) && ['local', 'signed'].includes(p.trust)
    && [p.baseline, p.candidate].every(w => exact(w, ['startMs', 'endMs']) && timeRange(w))
    && p.baseline.endMs <= p.candidate.startMs && plan.checks.length <= effectLimits.checks);
  const rules = new Map();
  for (const { operation, effect } of plan.checks) {
    const kind = effect?.kind;
    const param = { cardinality: 'limit', duration: 'maxMs', identity: null };
    policy(typeof operation === 'string' && /^[a-zA-Z][a-zA-Z0-9._-]{0,79}$/u.test(operation)
      && typeof kind === 'string' && Object.hasOwn(param, kind)
      && exact(effect, ['kind', 'scopes', ...(param[kind] ? [param[kind]] : [])])
      && Array.isArray(effect.scopes) && effect.scopes.length > 0 && effect.scopes.length <= effectLimits.scopes
      && effect.scopes.every(token) && new Set(effect.scopes).size === effect.scopes.length);
    if (param[kind]) policy(Number.isSafeInteger(effect[param[kind]]) && effect[param[kind]] > 0
      && (kind !== 'cardinality' || effect.limit <= effectLimits.rows));
    if (!rules.has(operation)) rules.set(operation, { scopes: new Set(effect.scopes), kinds: new Set() });
    const group = rules.get(operation);
    policy(group.scopes.size === effect.scopes.length && effect.scopes.every(s => group.scopes.has(s))
      && !group.kinds.has(kind));
    group.kinds.add(kind);
  }
  return rules;
}

const sources = ['intents', 'attempts', 'observations'];
function validateRow(source, row, w, rule) {
  const base = ['scope', 'id', 'atMs'];
  valid(row && token(row.scope) && rule.scopes.has(row.scope) && token(row.id) && natural(row.atMs)
    && row.atMs >= w.startMs && row.atMs < w.endMs);
  if (source === 'intents') return valid(exact(row, base));
  if (source === 'attempts') return valid(exact(row, [...base, 'intent', 'trace', 'ack'])
    && (row.intent === null || token(row.intent)) && token(row.trace) && typeof row.ack === 'boolean');
  const fields = [...base, 'kind'];
  if (row.kind === 'receipt') {
    valid(rule.kinds.has('identity') && exact(row, [...fields, 'attempt', 'value'])
      && token(row.attempt) && (row.value === null || token(row.value)));
  } else {
    fields.push('intent');
    valid(token(row.intent));
    if (row.kind === 'result') {
      valid(rule.kinds.has('cardinality') && token(row.value));
      fields.push('value');
    } else valid(row.kind === 'end' || (['callback', 'terminal'].includes(row.kind) && rule.kinds.has('duration')));
    valid(exact(row, fields));
  }
}

const key = (scope, id) => scope + '/' + id;
function collect(files, binding, period, revision, rules) {
  const buckets = new Map();
  for (const name of rules.keys()) buckets.set(name, { gaps: new Set(), intents: new Map(), attempts: new Map(), observations: new Map() });
  const slices = [];
  let rows = 0, bytes = 0, dropped = 0;
  for (const { sample, window } of files) {
    const subject = { ...binding, revision, ...(window?.deployment ? { deployment: window.deployment } : {}) };
    valid(exact(sample, ['schemaVersion', 'binding', 'windows']) && sample.schemaVersion === 1
      && canonical(sample.binding) === canonical(subject) && Array.isArray(sample.windows));
    bytes += new TextEncoder().encode(JSON.stringify(sample)).length;
    valid(bytes <= effectLimits.bytes && slices.length + sample.windows.length <= effectLimits.windows, 'COLLECTION_LIMIT');
    if (window) valid(sample.windows.length === 1 && sample.windows[0]?.startMs === window.startMs
      && sample.windows[0]?.endMs === window.endMs);
    for (const w of sample.windows) {
      valid(exact(w, ['startMs', 'endMs', 'closed', 'dropped', 'streams']) && timeRange(w)
        && w.startMs >= period.startMs && w.endMs <= period.endMs && typeof w.closed === 'boolean'
        && natural(w.dropped) && Array.isArray(w.streams) && w.streams.length <= rules.size);
      slices.push(w);
    }
  }
  const all = reason => { for (const bucket of buckets.values()) bucket.gaps.add(reason); };
  let cursor = period.startMs, last;
  for (const w of slices.sort((a, b) => a.startMs - b.startMs)) {
    // Retransmitting an identical local slice cannot increase sample size.
    // Authentication of numbered monitor files happens before this point.
    const repeated = w.startMs === last?.startMs;
    if (repeated) valid(canonical(last) === canonical(w));
    else {
      valid(w.startMs >= cursor);
      if (w.startMs !== cursor) all('WINDOW_GAP');
      if (!w.closed) all('WINDOW_OPEN');
      if (w.dropped) all('SENSOR_DROPS');
      dropped += w.dropped;
      valid(natural(dropped));
      cursor = w.endMs;
      last = w;
    }
    const missing = new Set(rules.keys());
    for (const stream of w.streams) {
      valid(exact(stream, ['operation', ...sources]) && missing.delete(stream.operation));
      const bucket = buckets.get(stream.operation);
      for (const source of sources) {
        const data = stream[source];
        if (data === null) { bucket.gaps.add(source.toUpperCase() + '_MISSING'); continue; }
        valid(exact(data, ['complete', 'count', 'rows']) && typeof data.complete === 'boolean' && Array.isArray(data.rows)
          && natural(data.count) && data.count <= effectLimits.rows);
        if (!data.complete) bucket.gaps.add(source.toUpperCase() + '_PARTIAL');
        rows += data.rows.length;
        valid(rows <= effectLimits.rows, 'COLLECTION_LIMIT');
        if (repeated) continue;
        const start = bucket[source].size;
        for (const row of data.rows) {
          validateRow(source, row, w, rules.get(stream.operation));
          const id = key(row.scope, row.id);
          const previous = bucket[source].get(id);
          if (previous) valid(canonical(previous) === canonical(row));
          else bucket[source].set(id, row);
        }
        valid(bucket[source].size - start <= data.count);
        if (bucket[source].size - start < data.count) bucket.gaps.add(source.toUpperCase() + '_ROWS_MISSING');
      }
    }
    for (const op of missing) buckets.get(op).gaps.add('STREAM_MISSING');
  }
  if (cursor !== period.endMs) all('WINDOW_GAP');
  return { buckets, dropped };
}

function join(bucket) {
  const jobs = new Map();
  const { gaps, intents, attempts, observations } = bucket;
  for (const [id, row] of intents) jobs.set(id, {
    start: row.atMs, latest: row.atMs, end: null, results: new Set(), attempts: new Map(), deliveries: new Set(),
    callback: null, terminal: null, missingField: false,
  });
  const lookup = (row, intent) => {
    const job = jobs.get(key(row.scope, intent));
    if (!job) { gaps.add('INTENT_LINK_MISSING'); return; }
    valid(row.atMs >= job.start);
    job.latest = Math.max(job.latest, row.atMs);
    return job;
  };
  for (const row of attempts.values()) {
    const job = lookup(row, row.intent);
    if (job) job.attempts.set(row.id, null);
  }
  const owners = new Map();
  for (const row of observations.values()) {
    if (row.kind === 'receipt') {
      const attempt = attempts.get(key(row.scope, row.attempt));
      if (!attempt) { gaps.add('ATTEMPT_LINK_MISSING'); continue; }
      valid(row.atMs >= attempt.atMs);
      const job = lookup(row, attempt.intent);
      if (!job) continue;
      const prior = job.attempts.get(row.attempt);
      valid(!prior || prior.value === row.value);
      job.attempts.set(row.attempt, row);
      if (row.value === null) job.missingField = true;
      else {
        job.deliveries.add(row.value);
        const id = key(row.scope, row.value);
        const owner = owners.get(id);
        if (owner && owner !== job) owner.collision = job.collision = true;
        else owners.set(id, job);
      }
      continue;
    }
    const job = lookup(row, row.intent);
    if (!job) continue;
    if (row.kind === 'result') job.results.add(row.value);
    if (row.kind === 'callback') job.callback = Math.min(job.callback ?? Infinity, row.atMs);
    if (row.kind === 'terminal' || row.kind === 'end') {
      valid(job[row.kind] === null || job[row.kind] === row.atMs);
      job[row.kind] = row.atMs;
    }
  }
  for (const job of jobs.values()) {
    if (job.end !== null) valid(job.latest <= job.end);
    if (job.callback !== null && job.terminal !== null) valid(job.terminal >= job.callback);
  }
  return { jobs, gaps, attempts: attempts.size, acknowledgements: [...attempts.values()].filter(a => a.ack).length };
}

function measure(bucket, effect) {
  const { jobs, gaps: missing, attempts, acknowledgements } = join(bucket);
  const gaps = new Set(missing), signals = new Set();
  let violations = 0, maximum = null, measured = 0, results = 0;
  for (const job of jobs.values()) {
    if (job.end === null) gaps.add('UNFINISHED_INTENTS');
    let violation = false;
    const flag = code => { signals.add(code); violation = true; };
    let value;
    if (effect.kind === 'cardinality') {
      value = job.results.size;
      results += value;
      if (value > effect.limit) flag('RESULT_LIMIT_EXCEEDED');
      // An absent row proves zero only with a closed, complete inventory.
      if (!value && job.end !== null && !missing.size) flag('EXPECTED_RESULT_ABSENT');
      if (!value && (missing.size || job.end === null)) value = undefined;
    } else if (effect.kind === 'duration') {
      if (job.callback === null) gaps.add('CALLBACK_MISSING');
      if (job.terminal === null) gaps.add('TERMINAL_MISSING');
      if (job.callback !== null && job.terminal !== null) {
        value = job.terminal - job.callback;
        if (value > effect.maxMs) flag('COMPLETION_DELAY_EXCEEDED');
      }
    } else {
      if (job.missingField) flag('DELIVERY_FIELD_ABSENT');
      if (job.deliveries.size > 1) flag('DELIVERY_ID_CHANGED');
      if (job.collision) flag('DELIVERY_ID_REUSED');
      if (!job.attempts.size || [...job.attempts.values()].some(x => x === null)) gaps.add('RECEIPTS_MISSING');
      else value = job.deliveries.size;
    }
    if (value !== undefined) { measured++; maximum = Math.max(maximum ?? 0, value); }
    if (violation) violations++;
  }
  if (jobs.size < minimumSamples) gaps.add('SAMPLES_MISSING');
  return { intents: jobs.size, attempts, acknowledgements, measured, maximum, violations,
    ...(effect.kind === 'cardinality' ? { results } : {}), signals: [...signals].sort(), gaps: [...gaps].sort() };
}

export function prepareEffects(plan, binding, before, baselineWindow, finish) {
  const rules = rulesFor(plan);
  const p = plan.effectPolicy;
  const signed = p.trust === 'signed';
  valid(signed ? baselineWindow?.deployment : !baselineWindow, 'RUNTIME_SIGNATURE_INVALID');
  const subject = { ...binding, targetId: p.targetId };
  const first = collect([{ sample: before, window: baselineWindow }], subject, p.baseline, binding.baseline, rules);
  const baseline = plan.checks.map(rule => measure(first.buckets.get(rule.operation), rule.effect));
  function evaluate(files) {
    const second = collect(files, subject, p.candidate, binding.candidate, rules);
    const checks = plan.checks.map((rule, i) => {
      const { scopes, ...effect } = rule.effect;
      const candidate = measure(second.buckets.get(rule.operation), effect);
      return { operation: rule.operation, effect, baseline: baseline[i], candidate, signals: candidate.signals,
        newExceptions: [], gaps: [...baseline[i].gaps.map(g => 'BASELINE_' + g), ...candidate.gaps.map(g => 'CANDIDATE_' + g)] };
    });
    return finish(checks, { baseline: first.dropped, candidate: second.dropped });
  }
  return { binding, effectPolicy: p,
    observe(sample, window, revision = binding.candidate) {
      valid(!signed && !window, 'RUNTIME_SIGNATURE_INVALID');
      valid(revision === binding.candidate);
      return evaluate([{ sample }]);
    },
    observeWindows(files) { valid(signed, 'RUNTIME_SIGNATURE_INVALID'); return evaluate(files); } };
}
