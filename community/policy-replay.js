import { join } from 'node:path';
import { matchesPathRule } from '../src/lib/changeplane.js';
import { inspectGitImpact, pathRule } from './impact.js';
import { fingerprint } from './monitor.js';
import { readBoundedJson, operationName, runtimeLabel } from './rollout.js';
import { migrationPaths, reviewRuntime } from './runtime-review.js';
import { CollectionError } from './transport.js';

const requireInput = ok => { if (!ok) throw new CollectionError('REPLAY_INVALID'); };
const fields = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).every(key => keys.includes(key));
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);

function validateRules(rules) {
  requireInput(fields(rules, ['manualPaths', 'manualOperations', 'maxChangedFiles', 'maxDeployedErrorFraction', 'maxDeployedP95Ms']));
  for (const [key, valid] of [['manualPaths', pathRule], ['manualOperations', operationName]]) {
    if (Object.hasOwn(rules, key)) requireInput(Array.isArray(rules[key]) && rules[key].length <= 100 && rules[key].every(valid));
  }
  const { maxChangedFiles: files, maxDeployedErrorFraction: errors, maxDeployedP95Ms: latency } = rules;
  if (files !== undefined) requireInput(Number.isSafeInteger(files) && files >= 1 && files <= 3000);
  if (errors !== undefined) requireInput(Number.isFinite(errors) && errors >= 0 && errors <= 1);
  if (latency !== undefined) requireInput(Number.isFinite(latency) && latency > 0);
}

function extraReasons(report, rules) {
  const reasons = [];
  const paths = report.files.flatMap(file => file.previousPath ? [file.previousPath, file.path] : [file.path]);
  if (paths.some(path => rules.manualPaths?.some(rule => matchesPathRule(path, rule)))) reasons.push('MANUAL_PATH');
  if (report.files.length > rules.maxChangedFiles) reasons.push('FILE_COUNT');
  const operations = report.findings ?? report.watch.map(item => ({ operation: item.name }));
  if (operations.some(item => rules.manualOperations?.includes(item.operation)
    || item.callers?.some(caller => rules.manualOperations?.includes(caller.operation)))) reasons.push('MANUAL_OPERATION');
  if (operations.some(item => item.baseline?.errorFraction > rules.maxDeployedErrorFraction)) reasons.push('DEPLOYED_ERROR_BUDGET');
  if (operations.some(item => item.baseline?.p95Ms > rules.maxDeployedP95Ms)) reasons.push('DEPLOYED_LATENCY_BUDGET');
  return reasons;
}

// Both lanes are reviewer triage only. Local snapshots can be stale. A draft
// can request more scrutiny, never remove an existing reason or edit policy.
function replayOne(directory, entry, git, rules) {
  const { pullRequest, baseSha: base, headSha: head, ci, runtime } = entry;
  const options = { ...git, base, head, ci };
  const report = runtime ? reviewRuntime({ ...options, traces: { ...runtime, file: join(directory, pullRequest + '.before.json') },
    candidateFile: runtime.hasCandidate ? join(directory, pullRequest + '.head.json') : undefined }) : inspectGitImpact(options);
  const reasons = new Set(report.gaps);
  if (!report.ci) reasons.add('CI_MISSING');
  else if (report.ci.decision !== 'EVIDENCE_SATISFIED') {
    reasons.add(report.ci.decision === 'BLOCKED' ? 'CI_BLOCKED' : 'CI_REVIEW_REQUIRED');
    for (const code of report.ci.reasons) reasons.add(code);
  }
  if (!runtime) reasons.add('RUNTIME_MISSING');
  if (report.decision !== 'NO_SIGNAL_OBSERVED' && runtime) reasons.add('RUNTIME_' + report.decision);
  if (report.protectedFiles.length) reasons.add('PROTECTED_PATH');
  if (report.criticalPaths.length || (report.findings ?? report.watch).some(item => item.critical)
    || report.criticalNeighbors?.length) reasons.add('CRITICAL_FLOW_OR_PATH');
  if (migrationPaths(report.files).length) reasons.add('REVERSIBILITY_REVIEW');
  for (const finding of report.findings ?? []) {
    for (const signal of [...finding.existingSignals, ...finding.signals]) reasons.add(signal);
  }
  const proposedReasons = extraReasons(report, rules);
  const current = reasons.size ? 'MANUAL_REVIEW' : 'STANDARD_REVIEW';
  return { pullRequest, binding: report.binding, ci: report.ci ?? null, runtimeDecision: runtime ? report.decision : null,
    current, proposed: proposedReasons.length ? 'MANUAL_REVIEW' : current,
    reasons: [...reasons], proposedReasons, evidenceDigest: fingerprint(report) };
}

export function replayPolicy(directory, git = {}) {
  const input = readBoundedJson(join(directory, 'cases.json'), { noFollow: true });
  requireInput(fields(input, ['schemaVersion', 'cases', 'proposed']) && input.schemaVersion === 1
    && Array.isArray(input.cases) && input.cases.length > 0 && input.cases.length <= 20);
  const { proposed = {} } = input;
  validateRules(proposed);
  const ids = new Set();
  for (const entry of input.cases) {
    requireInput(fields(entry, ['pullRequest', 'baseSha', 'headSha', 'ci', 'runtime'])
      && Number.isSafeInteger(entry.pullRequest) && entry.pullRequest > 0 && !ids.has(entry.pullRequest)
      && sha(entry.baseSha) && sha(entry.headSha));
    ids.add(entry.pullRequest);
    const { runtime } = entry;
    if (runtime !== undefined) requireInput(fields(runtime, ['service', 'environment', 'revision', 'hasCandidate'])
      && runtimeLabel(runtime.service) && runtimeLabel(runtime.environment) && sha(runtime.revision) && typeof runtime.hasCandidate === 'boolean');
  }
  const cases = input.cases.map(entry => replayOne(directory, entry, git, proposed));
  if (new Set(cases.map(item => item.binding.trustedTip)).size !== 1) throw new CollectionError('EVIDENCE_CHANGED');
  const manual = cases.filter(item => item.current === 'MANUAL_REVIEW').length;
  const proposedManual = cases.filter(item => item.proposed === 'MANUAL_REVIEW').length;
  return {
    kind: 'changeplane.policy-replay', decision: 'REPLAYED', rulesDigest: fingerprint(proposed),
    summary: { total: cases.length, manual, proposedManual, additionalReviews: proposedManual - manual },
    cases, authority: { advisory: true, guardPublished: false, approvalAuthorized: false, mergeAuthorized: false,
      repairAuthorized: false, policyActivated: false },
    nextAction: 'Compare each routing reason with the original human decision before proposing a policy change.',
    limitation: 'Historical local snapshots only. Both lanes require human review. Nothing was posted or activated.',
  };
}
