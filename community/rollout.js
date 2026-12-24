import { minimumSamples } from './portable.js';
import { parseSourceData } from './evidence.js';
import { openSync, closeSync, fstatSync, readSync, constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { normalizeRepoPath } from '../src/lib/changeplane.js';
import { CollectionError } from './transport.js';

const limit = 4 * 1024 * 1024;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
export const runtimeLabel = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/u.test(value);
export const operationName = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 160
  && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value);
const requireInput = value => { if (!value) throw new CollectionError('INPUT_INVALID'); };
const exceptionTypes = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'AggregateError']);
export { minimumSamples };

// Read from the checked descriptor. Refuse special files and bound growing files.
export function readBoundedJson(path, { sha256, noFollow = false } = {}) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (noFollow ? constants.O_NOFOLLOW ?? 0 : 0));
    const stat = fstatSync(fd);
    requireInput(stat.isFile() && stat.size > 0 && stat.size <= limit);
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    requireInput(offset === stat.size);
    if (sha256 && createHash('sha256').update(bytes.subarray(0, offset)).digest('hex') !== sha256) {
      throw new CollectionError('EVIDENCE_CHANGED');
    }
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,offset));
    const value=JSON.parse(text);
    // Preserve fractional OTLP metrics. Effect inventories and plans have
    // integer-only fields and must also reject duplicate members.
    if ((value?.binding && Array.isArray(value.windows)) || value?.effectPolicy) return parseSourceData(text);
    return value;
  } catch (error) {
    if (error instanceof CollectionError) throw error;
    throw new CollectionError('INPUT_INVALID');
  }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function runtimeSample(input) {
  if (!input || !Object.hasOwn(input, 'droppedOperations')) return { document: input, dropped: null };
  requireInput(Number.isSafeInteger(input.droppedOperations) && input.droppedOperations >= 0
    && !Object.hasOwn(input, 'resourceSpans'));
  return { document: input.export, dropped: input.droppedOperations };
}

// Restrict source hints to exact repository paths already in the impact map.
// Raw deployment paths and span names must not become new output labels.
function sampledSource(span, paths) {
  if (!paths || !Array.isArray(span?.attributes)) return null;
  let path;
  for (const attribute of span.attributes) {
    if (attribute?.key !== 'code.file.path' && attribute?.key !== 'code.filepath') continue;
    const value = attribute.value?.stringValue;
    if (typeof value !== 'string' || path !== undefined && path !== value) return null;
    path = value;
  }
  return paths.has(path) ? path : null;
}

// Keep only a fixed vocabulary and the boolean values of explicitly watched flags.
function spanContext(span, flags) {
  const exceptions = new Set(), assignments = new Map();
  requireInput(span.events === undefined || Array.isArray(span.events));
  for (const event of span.events ?? []) {
    if (event?.name !== 'exception') continue;
    requireInput(event.attributes === undefined || Array.isArray(event.attributes));
    const values = (event.attributes ?? []).filter(a => a?.key === 'exception.type');
    const type = values.length === 1 ? values[0].value?.stringValue : null;
    exceptions.add(exceptionTypes.has(type) ? type : 'Other');
  }
  if (flags.size && span.attributes !== undefined) {
    requireInput(Array.isArray(span.attributes));
    for (const attribute of span.attributes) {
      const flag = flags.get(attribute?.key);
      if (!flag) continue;
      const value = attribute.value?.boolValue;
      requireInput(!assignments.has(flag) && typeof value === 'boolean' && Object.keys(attribute.value).length === 1);
      assignments.set(flag, value);
    }
  }
  for (const count of [span.droppedEventsCount, span.droppedAttributesCount]) {
    requireInput(count === undefined || Number.isSafeInteger(count) && count >= 0);
  }
  return { exceptions, assignments, missingEvents: span.droppedEventsCount > 0, missingAttributes: span.droppedAttributesCount > 0 };
}

function* selectedSpans(document, selection, revision) {
  requireInput(Array.isArray(document?.resourceSpans));
  const identities = new Set();
  for (const group of document.resourceSpans) {
    const attributes = group?.resource?.attributes;
    requireInput(Array.isArray(attributes));
    const labels = new Map();
    for (const item of attributes) {
      if (!['service.name', 'service.version', 'deployment.environment.name'].includes(item?.key)) continue;
      requireInput(!labels.has(item.key) && typeof item.value?.stringValue === 'string');
      labels.set(item.key, item.value.stringValue);
    }
    if (labels.get('service.name') !== selection.service || labels.get('service.version') !== revision
      || labels.get('deployment.environment.name') !== selection.environment) continue;
    const deployment = selection.window?.deployment;
    if (deployment) {
      for (const [key, value] of [['changeplane.deployment.id', deployment.id],
        ['changeplane.deployment.generation', String(deployment.generation)], ['changeplane.artifact.sha256', deployment.artifactSha256]]) {
        const found = attributes.filter(item => item?.key === key);
        if (found.length !== 1 || found[0].value?.stringValue !== value || Object.keys(found[0].value).length !== 1) {
          throw new CollectionError('MONITOR_DEPLOYMENT_INVALID');
        }
      }
    }
    requireInput(Array.isArray(group.scopeSpans));
    for (const scope of group.scopeSpans) {
      requireInput(Array.isArray(scope?.spans));
      for (const span of scope.spans) {
        const sourcePath = sampledSource(span, selection.sourcePaths);
        if (!selection.operations.has(span?.name) && !sourcePath) continue;
        requireInput(typeof span.traceId === 'string' && /^[a-f0-9]{32}$/iu.test(span.traceId) && !/^0+$/u.test(span.traceId)
          && typeof span.spanId === 'string' && /^[a-f0-9]{16}$/iu.test(span.spanId) && !/^0+$/u.test(span.spanId));
        const key = (span.traceId + span.spanId).toLowerCase();
        requireInput(!identities.has(key) && identities.size < 10_000);
        identities.add(key);
        for (const time of [span.startTimeUnixNano, span.endTimeUnixNano]) {
          requireInput(typeof time === 'string' && /^[0-9]{1,20}$/u.test(time) && BigInt(time) <= 18446744073709551615n);
        }
        const nanos = BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano);
        if (selection.window) {
          const { startMs, endMs } = selection.window;
          if (BigInt(span.startTimeUnixNano) < BigInt(startMs) * 1_000_000n
            || BigInt(span.endTimeUnixNano) >= BigInt(endMs) * 1_000_000n) throw new CollectionError('MONITOR_WINDOW_INVALID');
        }
        const code = span.status?.code === undefined ? 0 : span.status.code;
        requireInput(nanos >= 0n && [0, 1, 2].includes(code));
        const parent = span.parentSpanId;
        requireInput(parent == null || parent === '' || typeof parent === 'string' && /^[a-f0-9]{16}$/iu.test(parent));
        yield { operation: span.name, sourcePath, key, parent: parent && !/^0+$/u.test(parent) ? (span.traceId + parent).toLowerCase() : null,
          durationMs: Number(nanos) / 1e6, failed: code === 2,
          ...(selection.flags ? spanContext(span, selection.flags) : {}) };
      }
    }
  }
}
function summarize(spans, revision) {
  const durations = spans.map(span => span.durationMs).sort((a, b) => a - b);
  const percentile = p => durations.length ? durations[Math.ceil(durations.length * p / 100) - 1] : null;
  const errors = spans.filter(span => span.failed).length;
  const buckets = new Map();
  for (const span of spans) {
    for (const type of span.exceptions) {
      const group = buckets.get(type) ?? { type, affected: 0, onSuccessfulSpans: 0 };
      group.affected++;
      if (!span.failed) group.onSuccessfulSpans++;
      buckets.set(type, group);
    }
  }
  return { revision, spans: durations.length, errors, errorFraction: durations.length ? errors / durations.length : null,
    p90Ms: percentile(90), p95Ms: percentile(95), p99Ms: percentile(99), p100Ms: percentile(100),
    exceptionGroups: [...buckets.values()].sort((a, b) => a.type < b.type ? -1 : a.type > b.type ? 1 : 0),
    spansWithDroppedEvents: spans.filter(span => span.missingEvents).length };
}

function compareSamples({ service, environment, operation }, before, after) {
  const signals = [];
  const comparable = Math.min(before.spans, after.spans) >= minimumSamples;
  const newExceptions = [];
  if (comparable) {
    if (20 * (after.errors * before.spans - before.errors * after.spans) >= before.spans * after.spans) signals.push('ERROR_RATE_INCREASE');
    if (after.p95Ms > before.p95Ms * 1.5 && after.p95Ms - before.p95Ms >= 10) signals.push('P95_LATENCY_INCREASE');
    for (const group of after.exceptionGroups) {
      if (group.affected >= 5 && group.affected * 20 >= after.spans && !before.exceptionGroups.some(item => item.type === group.type)) {
        newExceptions.push(group.type);
      }
    }
    if (newExceptions.length) signals.push('NEW_EXCEPTION_GROUP');
  }
  const decision = signals.length ? 'INVESTIGATE' : !comparable || before.spansWithDroppedEvents || after.spansWithDroppedEvents
    ? 'INSUFFICIENT_SAMPLES' : 'NO_THRESHOLD_CROSSED';
  return { kind: 'changeplane.rollout-comparison', source: 'operator-supplied-otlp', decision,
    selectionDigest: createHash('sha256').update(JSON.stringify([service, environment, operation])).digest('hex'),
    baseline: before, candidate: after, signals, newExceptions, thresholds: { minimumSpansPerRevision: minimumSamples, errorFractionIncrease: 0.05,
      minimumNewExceptionSpans: 5, minimumNewExceptionFraction: 0.05,
      latencyMultiplierAbove: 1.5, minimumLatencyIncreaseMs: 10 },
    authority: { advisory: true, guardPublished: false, deployAuthorized: false, rollbackAuthorized: false } };
}

// Join only spans in the selected service, environment, revision and trace.
// An unmatched child cannot be attributed to a particular parent operation.
function directCalls(parents, children, limit, revision) {
  const counts = new Map(parents.map(span => [span.key, 0]));
  const successful = new Set(parents.filter(parent => !parent.failed).map(span => span.key));
  const linked = [];
  let failuresUnderSuccessfulParents = 0;
  for (const child of children) {
    if (!counts.has(child.parent)) continue;
    counts.set(child.parent, counts.get(child.parent) + 1);
    linked.push(child);
    if (child.failed && successful.has(child.parent)) failuresUnderSuccessfulParents++;
  }
  const observed = [...counts.values()].filter(count => count > 0);
  return { child: { ...summarize(linked, revision), failuresUnderSuccessfulParents },
    directCalls: { parentsWithCalls: observed.length, maximum: observed.length ? Math.max(...observed) : null,
      parentsOverLimit: observed.filter(count => count > limit).length } };
}

// Scan each export once across all rules, including the duplicate identity check.
export function measureOperations({ service, environment, revision, window }, rules, document) {
  requireInput(runtimeLabel(service) && runtimeLabel(environment) && sha(revision));
  const operations = new Set(), flags = new Map();
  for (const { operation, maxDirectCalls, flag } of rules) {
    requireInput(typeof operation === 'string' && operation.trim().length > 0
      && operation.length <= 160 && !/[\u0000-\u001f\u007f]/u.test(operation));
    operations.add(operation);
    if (maxDirectCalls) operations.add(maxDirectCalls.operation);
    if (flag) flags.set('changeplane.flag.' + flag, flag);
  }
  const groups = new Map([...operations].map(name => [name, { spans: [] }]));
  for (const span of selectedSpans(document, { service, environment, operations, window, flags }, revision)) {
    groups.get(span.operation).spans.push(span);
  }
  for (const group of groups.values()) group.summary = summarize(group.spans, revision);
  return rules.map(({ operation, maxDirectCalls, flag }) => {
    const result = { ...groups.get(operation).summary };
    if (flag) {
      const spans = groups.get(operation).spans;
      const cohort = enabled => summarize(spans.filter(span => span.assignments.get(flag) === enabled), revision);
      const off = cohort(false), on = cohort(true);
      const { signals, newExceptions } = compareSamples({ service, environment, operation }, off, on);
      result.flag = { name: flag, off, on, signals, newExceptions, unassigned: spans.length - off.spans - on.spans,
        droppedAttributes: spans.filter(span => span.missingAttributes).length };
    }
    if (maxDirectCalls) {
      const { operation: child, limit } = maxDirectCalls;
      Object.assign(result, directCalls(groups.get(operation).spans, groups.get(child).spans, limit, revision));
    }
    return result;
  });
}

export function compareMeasurements({ service, environment }, rules, before, after) {
  return rules.map(({ operation, maxDirectCalls }, i) => {
    const comparison = compareSamples({ service, environment, operation }, before[i], after[i]);
    if (maxDirectCalls) {
      const child = compareSamples({ service, environment, operation: maxDirectCalls.operation }, before[i].child, after[i].child);
      comparison.signals.push(...child.signals.map(signal => 'CHILD_' + signal));
      comparison.newChildExceptions = child.newExceptions;
    }
    return comparison;
  });
}

export function compareOperations({ service, environment, baseline, candidate }, rules, baseExport, candidateExport) {
  requireInput(baseline !== candidate);
  const before = measureOperations({ service, environment, revision: baseline }, rules, baseExport);
  const after = measureOperations({ service, environment, revision: candidate }, rules, candidateExport);
  return compareMeasurements({ service, environment }, rules, before, after);
}
export function compareRollout(selection, baseExport, candidateExport) {
  return compareOperations(selection, [{ operation: selection.operation }], baseExport, candidateExport)[0];
}

// A changed-file mapping is supplied by the operator. Count direct calls only
// when both parent and child appear in the same trace and selected resource.
export function inspectRuntimeImpact({ service, environment, revision }, document, change) {
  requireInput(runtimeLabel(service) && runtimeLabel(environment) && sha(revision) && sha(change?.headSha)
    && Array.isArray(change.changedPaths) && change.changedPaths.length > 0 && change.changedPaths.length <= 3000
    && Array.isArray(change.operations) && change.operations.length > 0 && change.operations.length <= 100);
  const exactPath = value => typeof value === 'string' && value.length <= 300 && normalizeRepoPath(value) === value;
  requireInput(change.changedPaths.every(exactPath));
  const paths = new Set(change.changedPaths), ops = new Map();
  for (const item of change.operations) {
    requireInput(exactPath(item?.path) && runtimeLabel(item.name) && !ops.has(item.name));
    ops.set(item.name, { name: item.name, changed: paths.has(item.path), samples: 0, errors: 0 });
  }
  const calls = sampleRuntimeCalls({ service, environment, revision }, document, ops);
  const mapped = new Set(change.operations.map(item => item.path));
  return { kind: 'changeplane.runtime-impact', source: 'operator-supplied-otlp', headSha: change.headSha,
    sampledRevision: revision, operations: [...ops.values()], ...calls,
    unmappedChangedPathCount: [...paths].filter(path => !mapped.has(path)).length,
    coverage: 'sampled', authority: { advisory: true, approvalAuthorized: false, mergeAuthorized: false } };
}

// Populate only the named counters supplied by the operator. The span graph
// stays local and only aggregate counts and links leave this function.
export function sampleRuntimeCalls({ service, environment, revision }, document, ops, sourcePaths) {
  requireInput(runtimeLabel(service) && runtimeLabel(environment) && sha(revision));
  const byId = new Map(), edges = new Map(), sources = new Map();
  for (const span of selectedSpans(document, { service, environment, operations: ops, sourcePaths }, revision)) {
    const operation = ops.get(span.operation);
    if (span.sourcePath) {
      const item = sources.get(span.sourcePath) ?? { path: span.sourcePath, samples: 0, errors: 0, names: new Set(), unlistedSamples: 0 };
      item.samples++;
      if (span.failed) item.errors++;
      if (operation) item.names.add(span.operation);
      else item.unlistedSamples++;
      sources.set(span.sourcePath, item);
    }
    if (!operation) continue;
    byId.set(span.key, span);
    operation.samples++;
    if (span.failed) operation.errors++;
  }
  let missingParents = 0;
  for (const span of byId.values()) {
    if (!span.parent) continue;
    const parent = byId.get(span.parent);
    if (!parent) { missingParents++; continue; }
    const key = JSON.stringify([parent.operation, span.operation]);
    const edge = edges.get(key) ?? { caller: parent.operation, callee: span.operation, samples: 0 };
    edge.samples++;
    edges.set(key, edge);
  }
  const calls = { directCalls: [...edges.values()], missingParents };
  if (sourcePaths) calls.sourceMatches = [...sources.values()].map(item => ({ ...item, names: [...item.names].sort() }));
  return calls;
}
