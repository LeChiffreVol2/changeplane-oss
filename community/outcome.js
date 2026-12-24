import { deliveryCriteria, summarize } from './outcome-core.js';
import { createHash } from 'node:crypto';
import { canonical } from './core.js';
import { deliveryDigest } from './team.js';
import { prepareEffects } from './effects.js';
import { compareMeasurements, measureOperations, minimumSamples, operationName, readBoundedJson, runtimeLabel, runtimeSample } from './rollout.js';
import { CollectionError } from './transport.js';

const positive = value => Number.isSafeInteger(value) && value > 0;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const fields = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => allowed.includes(key));
function requireInput(condition, code = 'OUTCOME_RULE_INVALID') {
  if (!condition) throw new CollectionError(code);
}

export function validateLimits(operation, limits) {
  requireInput(fields(limits, ['maxDirectCalls', 'maxErrorFraction', 'maxP95Ms', 'latencySlo', 'flag'])
    && Object.keys(limits).length > 0);
  const { maxDirectCalls, maxErrorFraction, maxP95Ms, latencySlo, flag } = limits;
  if (flag !== undefined) requireInput(typeof flag === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(flag));
  if (latencySlo !== undefined) requireInput(fields(latencySlo, ['percentile', 'maxMs'])
    && [90, 95, 99, 100].includes(latencySlo.percentile) && Number.isFinite(latencySlo.maxMs) && latencySlo.maxMs > 0
    && !(latencySlo.percentile === 95 && maxP95Ms !== undefined));
  if (maxDirectCalls !== undefined) {
    requireInput(fields(maxDirectCalls, ['operation', 'limit']) && operationName(maxDirectCalls.operation)
      && maxDirectCalls.operation !== operation && positive(maxDirectCalls.limit) && maxDirectCalls.limit <= 10_000);
  }
  if (maxErrorFraction !== undefined) requireInput(Number.isFinite(maxErrorFraction) && maxErrorFraction >= 0 && maxErrorFraction <= 1);
  if (maxP95Ms !== undefined) requireInput(Number.isFinite(maxP95Ms) && maxP95Ms > 0);
}

export function limitSignals(rule, sample) {
  if (rule.effect) return sample.signals;
  const signals = [];
  if (sample.spans >= minimumSamples) {
    if (rule.maxErrorFraction !== undefined && sample.errorFraction > rule.maxErrorFraction) signals.push('ERROR_LIMIT_EXCEEDED');
    if (rule.maxP95Ms !== undefined && sample.p95Ms > rule.maxP95Ms) signals.push('LATENCY_LIMIT_EXCEEDED');
  }
  const slo = rule.latencySlo;
  if (slo && (slo.percentile === 100 || sample.spans >= (slo.percentile === 99 ? 100 : minimumSamples))
    && sample['p' + slo.percentile + 'Ms'] > slo.maxMs) signals.push('LATENCY_SLO_EXCEEDED');
  if (sample.flag) signals.push(...sample.flag.signals.map(signal => 'FLAG_ON_' + signal));
  // A single observed counterexample warrants investigation even with sparse traffic.
  if (sample.directCalls?.parentsOverLimit > 0) signals.push('DIRECT_CALL_LIMIT_EXCEEDED');
  return signals;
}

export function sampleGaps(rule, sample, prefix) {
  const gaps = [];
  if (sample.spans < (rule.latencySlo?.percentile === 99 ? 100 : minimumSamples)) gaps.push(prefix + '_SAMPLES_MISSING');
  if (sample.spansWithDroppedEvents) gaps.push(prefix + '_EXCEPTION_EVENTS_DROPPED');
  if (sample.child?.spansWithDroppedEvents) gaps.push(prefix + '_CHILD_EXCEPTION_EVENTS_DROPPED');
  if (sample.directCalls?.parentsWithCalls < sample.spans) gaps.push(prefix + '_CHILD_LINKS_MISSING');
  if (sample.flag && prefix === 'CANDIDATE') {
    if (sample.flag.off.spans < minimumSamples) gaps.push('FLAG_OFF_SAMPLES_MISSING');
    if (sample.flag.on.spans < minimumSamples) gaps.push('FLAG_ON_SAMPLES_MISSING');
    if (sample.flag.unassigned || sample.flag.droppedAttributes) gaps.push('FLAG_ASSIGNMENTS_INCOMPLETE');
  }
  return gaps;
}

export function assessRule(rule, reference, comparison, dropped) {
  const { baseline, candidate, newExceptions } = comparison;
  const signals = [...comparison.signals, ...limitSignals(rule, candidate)];
  const gaps = [];
  if (dropped.baseline > 0) gaps.push('BASELINE_SENSOR_DROPS');
  if (dropped.candidate > 0) gaps.push('CANDIDATE_SENSOR_DROPS');
  gaps.push(...sampleGaps(rule, baseline, 'BASELINE'), ...sampleGaps(rule, candidate, 'CANDIDATE'));
  return { ...reference, ...rule, baseline, candidate, signals, newExceptions,
    ...(rule.maxDirectCalls ? { newChildExceptions: comparison.newChildExceptions } : {}), gaps };
}

// Pin the original delivery, criteria and baseline once across rollout windows.
export function prepareOutcome(delivery, plan, before, repository, baselineWindow) {
  const remaining = deliveryCriteria(delivery, repository, delivery && deliveryDigest(delivery));
  requireInput(fields(plan, ['deliveryDigest', 'service', 'environment', 'baseline', 'checks', 'effectPolicy'])
    && runtimeLabel(plan.service) && runtimeLabel(plan.environment) && sha(plan.baseline) && plan.baseline !== delivery.baseSha
    && Array.isArray(plan.checks) && plan.checks.length > 0 && plan.checks.length <= remaining.size);
  requireInput(plan.deliveryDigest === delivery.digest, 'OUTCOME_DELIVERY_INVALID');
  const effects = Object.hasOwn(plan, 'effectPolicy');
  const references = plan.checks.map(rule => {
    requireInput(fields(rule, effects ? ['task', 'criterion', 'operation', 'effect']
      : ['task', 'criterion', 'operation', 'maxDirectCalls', 'maxErrorFraction', 'maxP95Ms', 'latencySlo', 'flag'])
      && typeof rule.task === 'string' && Number.isSafeInteger(rule.criterion) && rule.criterion >= 0 && operationName(rule.operation));
    const { task, criterion, operation, ...limits } = rule;
    if (!effects) validateLimits(operation, limits);
    const key = rule.task + ':' + rule.criterion;
    const reference = remaining.get(key);
    requireInput(remaining.delete(key));
    return reference;
  });
  const { service, environment, baseline } = plan;
  const binding = { repositoryId: delivery.repositoryId, issue: delivery.issue, deliveryDigest: delivery.digest,
    rulesDigest: createHash('sha256').update(canonical(plan)).digest('hex'), service, environment, baseline, candidate: delivery.baseSha };
  if (effects) {
    const heads = new Map();
    for (const task of delivery.tasks) {
      const revision = task.headSha + task.mergeCommitSha;
      requireInput(!heads.has(task.pullRequest) || heads.get(task.pullRequest) === revision, 'OUTCOME_DELIVERY_INVALID');
      heads.set(task.pullRequest, revision);
    }
    const pinned = structuredClone(plan);
    Object.assign(binding, { issueRevision: delivery.issueRevision, planDigest: delivery.planDigest, policySha: delivery.policySha });
    return prepareEffects(pinned, binding, before, baselineWindow, (items, dropped) => {
      const checks = items.map((item, i) => ({ ...references[i], ...item }));
      return summarize(binding, remaining, checks, dropped, { minimumIntents: minimumSamples }, pinned.effectPolicy);
    });
  }
  const first = runtimeSample(before);
  const measurements = measureOperations({ service, environment, revision: baseline, window: baselineWindow }, plan.checks, first.document);
  function measure(after, window, revision) {
    const second = runtimeSample(after);
    const samples = measureOperations({ service, environment, revision, window }, plan.checks, second.document);
    const comparisons = compareMeasurements({ service, environment }, plan.checks, measurements, samples);
    const dropped = { baseline: first.dropped, candidate: second.dropped };
    return assessOutcome({ ...binding, candidate: revision }, plan, references, remaining, comparisons, dropped);
  }
  function observe(after, window, revision = delivery.baseSha) {
    requireInput(sha(revision) && revision !== baseline);
    return measure(after, window, revision);
  }
  // A restored artifact shares the old SHA. Require a separate, later window.
  function observeRestored(after, window) {
    requireInput(baselineWindow && window?.startMs >= baselineWindow.endMs);
    return measure(after, window, baseline);
  }
  return { binding, observe, observeRestored };
}

function assessOutcome(binding, plan, references, remaining, comparisons, dropped) {
  const checks = plan.checks.map((rule, index) => assessRule(rule, references[index], comparisons[index], dropped));
  return summarize(binding, remaining, checks, dropped, comparisons[0].thresholds);
}

export function inspectOutcome(delivery, plan, before, after, repository) {
  return prepareOutcome(delivery, plan, before, repository).observe(after);
}

export function readOutcome(files, repository, trustFile) {
  const [delivery, plan, before, after] = files.map(file => readBoundedJson(file));
  if (plan?.effectPolicy && trustFile !== undefined) throw new CollectionError('RUNTIME_SIGNATURE_INVALID');
  return inspectOutcome(delivery, plan, before, after, repository);
}
