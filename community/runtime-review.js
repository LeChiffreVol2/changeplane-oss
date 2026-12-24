import { inspectGitImpact } from './impact.js';
import { assessRule, limitSignals, sampleGaps } from './outcome.js';
import { compareMeasurements, measureOperations, readBoundedJson, runtimeSample } from './rollout.js';
import { CollectionError } from './transport.js';

export function migrationPaths(files) {
  const paths = new Set(files.flatMap(file => file.previousPath ? [file.previousPath, file.path] : [file.path]));
  return [...paths].filter(path => /(?:^|\/)(?:migrations?|alembic\/versions|db\/changesets?)(?:\/|$)|(?:^|\/)schema\.(?:sql|prisma|rb)$|\.migration\.[^/]+$/iu.test(path));
}

// A deployed sample describes exposure. Only a second, exact-head sample can
// provide observations about the proposed code. Neither is CI evidence.
export function reviewRuntime({ traces, candidateFile, ...git }) {
  if (!traces?.file) throw new CollectionError('INPUT_INVALID');
  const sample = readBoundedJson(traces.file, { noFollow: true });
  const impact = inspectGitImpact({ ...git, traces: { ...traces, sample } });
  const { binding, watch, runtime } = impact;
  const { service, environment, revision } = runtime;
  if (revision === binding.headSha) throw new CollectionError('REVIEW_BASELINE_INVALID');
  const selection = { service, environment };
  const rules = watch.map(item => ({ operation: item.name, ...item.limits }));
  const first = runtimeSample(sample);
  const second = candidateFile ? runtimeSample(readBoundedJson(candidateFile, { noFollow: true })) : null;
  const before = measureOperations({ ...selection, revision }, rules, first.document);
  const after = second && measureOperations({ ...selection, revision: binding.headSha }, rules, second.document);
  const comparisons = after && compareMeasurements(selection, rules, before, after);
  const dropped = { baseline: first.dropped, candidate: second?.dropped ?? null };
  const gaps = new Set(impact.gaps);
  if (!rules.length) gaps.add('NO_WATCHED_OPERATIONS');
  const findings = watch.map(({ name, ...mapping }, i) => {
    const baseline = before[i];
    const existingSignals = limitSignals(rules[i], baseline);
    const result = comparisons ? assessRule(rules[i], {}, comparisons[i], dropped)
      : { operation: name, baseline, candidate: null, signals: [], gaps: sampleGaps(rules[i], baseline, 'BASELINE') };
    for (const gap of result.gaps) gaps.add(gap);
    const callers = runtime.directCalls.filter(edge => edge.callee === name).map(edge => ({
      operation: edge.caller, samples: edge.samples, critical: runtime.operations.some(op => op.name === edge.caller && op.critical),
    }));
    return { ...mapping, ...result, existingSignals, callers };
  });
  const reversibilityReview = migrationPaths(impact.files);
  const ciReview = impact.ci && impact.ci.decision !== 'EVIDENCE_SATISFIED';
  const decision = findings.some(item => item.signals.length) ? 'INVESTIGATE'
    : ciReview || reversibilityReview.length || impact.decision === 'REVIEW_REQUIRED' || findings.some(item => item.existingSignals.length) ? 'REVIEW_REQUIRED'
    : gaps.size ? 'INCOMPLETE' : !second ? 'CONTEXT_ONLY' : 'NO_SIGNAL_OBSERVED';
  const nextAction = {
    INVESTIGATE: 'Reproduce the flagged operation on this PR head and compare it with the existing behavior.',
    REVIEW_REQUIRED: ciReview ? 'Resolve the saved PR evidence findings and recheck the exact head.'
      : reversibilityReview.length ? 'Have the owner verify migration compatibility and a recovery plan.'
      : 'Ask the owner to inspect protected paths, critical flows, ambiguous links and existing limit violations.',
    INCOMPLETE: 'Resolve the missing mappings or samples before relying on this review.',
    CONTEXT_ONLY: 'Exercise the watched operations on this PR head and supply its trace export.',
    NO_SIGNAL_OBSERVED: 'Review the suggested tests and independent CI evidence for this head.',
  }[decision];
  return {
    kind: 'changeplane.runtime-review', decision, nextAction,
    binding: { ...binding, service, environment, deployedSha: revision, candidateSupplied: Boolean(second) },
    findings, droppedOperations: dropped, gaps: [...gaps], protectedFiles: impact.protectedFiles,
    files: impact.files, reversibilityReview, ci: impact.ci ?? null,
    unmappedPaths: impact.unmappedPaths, criticalPaths: impact.criticalPaths, suggestedTests: impact.suggestedTests,
    criticalNeighbors: runtime.operations.filter(op => op.critical && !watch.some(item => item.name === op.name)),
    authority: { ...impact.authority, rollbackAuthorized: false },
    limitation: 'Operator-selected samples. Existing traffic cannot establish PR behavior, deployment identity or causality. CI and human review remain separate.',
  };
}
