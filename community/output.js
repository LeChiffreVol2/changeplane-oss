import { withWorkspace } from '../src/lib/pr-workspace.js';

function formatGitImpact(report) {
  const { binding, files, watch, runtime, suggestedTests, unmappedPaths } = report;
  const lines = [
    `${files.length} changed files · ${watch.length} watched operations · ${report.decision}`,
    report.nextAction,
    `Local diff ${binding.mergeBase} → ${binding.headSha}`,
    `Trusted base ${binding.baseSha}`,
  ];
  function list(title, entries) {
    if (!entries.length) return;
    lines.push(`${title} (${entries.length})`, ...entries.slice(0, 8).map(entry => '  ' + entry));
    if (entries.length > 8) lines.push(`  See JSON for ${entries.length - 8} more.`);
  }
  list('Renamed', files.filter(file => file.previousPath).map(file => `${file.previousPath} → ${file.path}`));
  list('Blocked paths', report.protectedFiles.filter(item => item.reason === 'BLOCKED_PATH').map(item => item.path));
  list('Human approval required', report.protectedFiles.filter(item => item.reason === 'PROTECTED_PATH_REQUIRES_APPROVAL').map(item => item.path));
  list('Critical paths', report.criticalPaths);
  for (const op of watch) {
    const tags = [op.source, op.critical && 'critical', op.ambiguous && 'ambiguous'].filter(Boolean);
    lines.push(`Watch ${op.name} (${tags.join(', ')})`);
    list('  Changed', op.changedPaths);
    list('  Imports affected code', op.dependentPaths);
    if (op.ambiguous) list('  Confirm mapping', [...op.mappingCandidates.rules, ...op.mappingCandidates.hints]);
  }
  if (runtime) {
    lines.push(`Sampled ${runtime.service} (${runtime.environment}) at ${runtime.revision}`);
    list('Source matches', runtime.sourceMatches.map(item =>
      `${item.path} · ${item.samples} spans, ${item.errors} errors, ${item.unlistedSamples} without a known name`));
    list('Operations', runtime.operations.map(op =>
      `${op.name}${op.critical ? ' (critical)' : ''} · ${op.samples} spans, ${op.errors} errors`));
    list('Direct calls', runtime.directCalls.map(edge => `${edge.caller} → ${edge.callee} · ${edge.samples} calls`));
  }
  list('Suggested tests', suggestedTests);
  list('Potential importers', report.dependents.map(item => item.path + ' via ' + item.via));
  list('Without a direct mapping', unmappedPaths);
  list('Coverage gaps', report.gaps);
  return [...lines, report.limitation].join('\n') + '\n';
}

function formatOutcome(report) {
  const { issue, service, environment, baseline, candidate } = report.binding;
  const lines = [
    `Issue #${issue} · ${service} (${environment}) · ${report.decision}`,
    report.nextAction,
    `Sampled revisions ${baseline} → ${candidate}`,
  ];
  if (report.coverage) lines.push(`Criteria covered ${report.coverage.covered}/${report.coverage.total}`);
  for (const check of report.checks) {
    const { task, criterion, pullRequest, operation, maxDirectCalls, baseline: before, candidate: after } = check;
    lines.push(`\n${task}[${criterion}] · PR #${pullRequest} · ${operation}`);
    if (check.effect) {
      lines.push(`  Head ${check.headSha} · merge ${check.mergeCommitSha}`);
      const rule = check.effect.maxMs ? `deadline ${check.effect.maxMs} ms`
        : check.effect.limit ? `1 to ${check.effect.limit} results per intent` : 'one stable delivery ID per event';
      const constraints=check.effect.constraints;
      if (constraints?.minPerScope) lines.push('  Minimum requests per scope '+constraints.minPerScope);
      if (constraints?.uniqueResult) lines.push('  Results must belong to one intent per scope');
      if (constraints?.requireAttempt) lines.push('  Every intent needs an attempt');
      lines.push(`  ${rule} · ${after.measured}/${after.intents} measured · ${before.violations} → ${after.violations} violations · maximum ${after.maximum ?? 'unknown'}${check.effect.maxMs ? ' ms' : ''}`);
    } else lines.push(`  Errors ${before.errors}/${before.spans} → ${after.errors}/${after.spans} · p95 ${before.p95Ms ?? 'unknown'} → ${after.p95Ms ?? 'unknown'} ms`);
    if (maxDirectCalls) {
      lines.push(`  ${maxDirectCalls.operation} calls per parent peaked at ${before.directCalls.maximum ?? 'unknown'} → ${after.directCalls.maximum ?? 'unknown'} (limit ${maxDirectCalls.limit}). ${after.directCalls.parentsOverLimit} over limit.`);
    }
    if (check.maxP95Ms !== undefined) lines.push(`  p95 limit ${check.maxP95Ms} ms`);
    if (check.latencySlo) lines.push(`  p${check.latencySlo.percentile} limit ${check.latencySlo.maxMs} ms · observed ${after['p' + check.latencySlo.percentile + 'Ms'] ?? 'unknown'} ms`);
    if (after.flag) lines.push(`  ${after.flag.name} · ON ${after.flag.on.spans} spans · OFF ${after.flag.off.spans} spans · unassigned ${after.flag.unassigned}`);
    if (check.newExceptions.length) lines.push('  New exception groups · ' + check.newExceptions.join(', '));
    if (check.maxErrorFraction !== undefined) lines.push(`  Error fraction limit ${check.maxErrorFraction}`);
    if (check.signals.length) lines.push('  ' + check.signals.join(', '));
    if (check.gaps.length) lines.push('  ' + check.gaps.join(', '));
  }
  for (const item of report.unmapped) lines.push(`Unmapped criterion ${item.task}[${item.criterion}] · PR #${item.pullRequest}`
    + (report.coverage ? ` · head ${item.headSha} · merge ${item.mergeCommitSha}` : ''));
  return [...lines, '', report.limitation, 'Only the human operator can accept delivery.'].join('\n') + '\n';
}

/** Optional views never replace the complete JSON evidence or confer authority. */
export function formatReport(report, format = 'json') {
  report = withWorkspace(report);
  if (format === 'json') return JSON.stringify(report, null, 2) + '\n';
  if (report.kind === 'changeplane.git-impact' && format === 'text') return formatGitImpact(report);
  if (report.kind === 'changeplane.issue-outcome' && format === 'text') return formatOutcome(report);
  const clean = value => String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu, ' ');
  if (report.kind === 'changeplane.repository-overview' && format === 'text') return [
    'What needs you today?', `Repository: ${report.repository}`,
    `Observed default revision: ${report.binding?.baseSha ?? 'unavailable'}`,
    ...(report.needsAttention ?? []).map(item => `${item.title ?? item.reason ?? item.kind}: ${item.nextAction ?? 'Inspect the linked work.'}`),
    `Issues: ${report.issues?.status}; PR inventory: ${report.pullRequests?.status}; team: ${report.team?.status}`,
    ...(report.selectedIssue ? [`Issue: #${report.selectedIssue.number} ${report.selectedIssue.title}`, `Issue revision: ${report.selectedIssue.revision}`] : []),
    `Maintenance suggestions: ${report.maintenance?.suggestions?.length ?? 0}`,
    'Bounded inventory only. Stored team outcomes require reconciliation; release text is an unpublished draft.',
    'Next: Select an issue, agree acceptance criteria and allowed paths, then have the trusted operator accept the plan.',
  ].map(clean).join('\n') + '\n';
  if (format === 'text' && report.kind === 'changeplane.setup-check') return [
    `ChangePlane prerequisites: ${report.decision}`,
    `Policy revision: ${report.baseSha}`,
    ...(report.checks ?? []).map(check => `${check.id}: ${check.status}`),
    `Next: ${report.nextAction}`,
    ...(report.unverified ?? []).map(item => `Not verified: ${item}`),
    'Prerequisites only. No PR assessment, Guard, repair or merge authority.',
  ].map(clean).join('\n') + '\n';
  if (format === 'text' && report.kind === 'changeplane.setup-plan') return [
    report.decision === 'SELECTION_REQUIRED' ? 'Choose the CI check that matters for this repository.' : 'Review the proposed repository setup.',
    `Next: ${report.nextAction}`, 'Who: Repository owner',
    'Setup only. Assess the PR after the reviewed policy is available.',
    `ChangePlane setup: ${report.decision}`,
    `Default revision: ${report.baseSha ?? 'unavailable'}`,
    ...(report.decision === 'SELECTION_REQUIRED' ? report.candidates ?? [] : []).map(item => `Candidate: ${item.name} | ${item.workflowPath}`),
    ...(report.selectedCheck ? [`Selected: ${report.selectedCheck.name} | ${report.selectedCheck.workflowPath}`] : []),
    ...(report.files ?? []).map(item => `${item.change}: ${item.path}`),
    report.staged ? 'Files staged locally for review. No repository changes.' : 'Plan only. No files or repository changes.',
  ].map(clean).join('\n') + '\n';
  // Keep the supplied binding intact: a policy revision, target revision and diff
  // base have different meanings. In particular, schema 2 has no legacy baseSha.
  const binding = report.binding ?? report.handback?.binding ?? null;
  const revisions = binding?.revisions;
  const summary = {
    schemaVersion: 1, kind: 'changeplane.assessment-summary', decision: report.decision,
    ...(report.onboarding ? { onboarding: report.onboarding, candidates: report.candidates, files: report.files } : {}),
    ...(report.workspace ? { workspace: report.workspace } : {}),
    ...(report.code ? { code: report.code } : {}),
    headSha: revisions?.head ?? report.headSha ?? null,
    currentHeadSha: revisions?.currentHead ?? report.currentHeadSha ?? null,
    baseSha: report.baseSha ?? null,
    binding,
    subjectBinding: report.subjectBinding ?? null,
    claim: report.claim ?? null,
    capabilities: report.capabilities ?? null,
    observation: report.observation ?? null,
    ...(report.wait ? { wait: report.wait } : {}),
    ...(report.feedback ? { feedback: report.feedback, ci: { decision: report.ci.decision, findings: report.ci.findings } } : {}),
    ...(report.pipeline ? { pipeline: report.pipeline, review: report.review, reviewRequest: report.reviewRequest,
      humanReview: report.humanReview, ...(report.session ? { session: report.session } : {}),
      ci: { decision: report.ci.decision, findings: report.ci.findings, nextAction: report.ci.nextAction } } : {}),
    findingCount: report.findings?.length ?? null,
    findings: report.findings ?? [], diagnoses: report.diagnoses ?? [],
    nextAction: report.nextAction, nextActionCode: report.nextActionCode ?? (revisions ? report.nextAction : null),
    authority: report.authority,
    detail: 'Summary only. Use --format json for the complete evidence and handback. Reassess after changes.',
  };
  if (format === 'compact') return JSON.stringify(summary) + '\n';
  if (format !== 'text') throw new Error('USAGE_INVALID');
  return [
    ...(report.workspace ? [report.workspace.title, `PR: ${report.workspace.url}`,
      `Next: ${report.workspace.nextAction}`, `Who: ${report.workspace.owner}`, report.workspace.consequence,
      ...report.workspace.blockers.slice(0, 5).map(item => `Attention: ${item.path ? `${item.path} — ` : ''}${item.message}`),
      ...(report.workspace.blockers.length > 5 ? [`${report.workspace.blockers.length - 5} more findings in the evidence details below.`] : []),
      `Resume: ${report.workspace.actions.resume}`, '', 'Evidence details'] : []),
    `ChangePlane: ${report.decision}`,
    `Assessed revision: ${summary.headSha ?? 'unavailable'}`,
    ...(report.observation?.source === 'provided-snapshot'
      ? [`Current revision: ${summary.currentHeadSha ?? 'unavailable'} (saved file)`,
        'Offline replay only. Check the actual head again with check-local or inspect.',
        ...(report.observation.ignoredChecks ?? []).map(job => `Ignored check on another head · ${job.name} · ${job.headSha}`)]
      : [`Current revision: ${summary.currentHeadSha ?? 'unavailable'}`]),
    ...(binding?.identity ? [`Change request: ${binding.identity.forge} ${binding.identity.origin} repository ${binding.identity.repositoryId} change ${binding.identity.changeId}`,
      `Source repository: ${binding.identity.sourceRepositoryId}`] : []),
    ...(summary.baseSha ? [`Base revision: ${summary.baseSha}`] : []),
    ...[
      ['Policy revision', revisions?.policy ?? binding?.policyRevision],
      ['Current policy revision', revisions?.currentPolicy],
      ['Target revision', revisions?.target ?? binding?.targetRevision],
      ['Current target revision', revisions?.currentTarget],
      ['Merge base', revisions?.mergeBase],
      ['Diff start', revisions?.diffStart],
    ].filter(([, value]) => value != null).map(([label, value]) => `${label}: ${value}`),
    ...(summary.subjectBinding ? [`Subject binding: ${summary.subjectBinding}`] : []),
    ...(summary.claim ? [`Claim: ${summary.claim}`] : []),
    ...(summary.capabilities ? [`Capabilities: ${JSON.stringify(summary.capabilities)}`] : []),
    `Evidence: ${report.observation?.source ?? 'unavailable'}; point-in-time advisory assessment`,
    ...(report.feedback ? [`CI: ${report.ci.decision}`, `GitHub feedback: ${report.feedback.references.length} current comments or active change requests; ${report.feedback.previousReferences.length} older or outdated comments`,
      report.feedback.limitation,
      ...[...report.feedback.references, ...report.feedback.previousReferences].map(item => `Discussion: ${item.url} | reviewed revision: ${item.reviewedHead}`)] : []),
    ...(report.pipeline ? [
      `Pipeline: ${report.pipeline.status}; CI: ${report.ci.decision}`,
      `Review: ${report.review.status}; operator-supplied, unauthenticated advisory data`,
      `Review request: ${report.reviewRequest.id}`,
      `Review engine source: ${report.reviewRequest.compatibleSource}`,
      `Review command (isolated trusted job): ${report.reviewRequest.command.join(' ')}`,
      ...(report.review.coverage ? [`Coverage: ${JSON.stringify(report.review.coverage)}`] : []),
      ...report.review.findings.map(item => `Review finding: ${item.path}:${item.startLine}–${item.endLine} [${item.severity}] ${item.content}`),
      ...(report.humanReview ? [`Human review: ${report.humanReview.receipts.length} current decisions; ${report.humanReview.changesRequested.length} changes requested`,
        `Review in GitHub: ${report.humanReview.reviewUrl}`] : []),
      ...(report.session ? [`Resume session: ${report.session.id}`, `Human review draft: ${report.session.humanReviewPath}`] : []),
    ] : []),
    ...(report.code ? [`Reason: ${report.code}`] : []),
    ...(report.wait ? [`Wait: ${report.wait.outcome}; ${report.wait.inspections} inspections within ${report.wait.secondsRequested} seconds requested`] : []),
    ...((report.findings ?? []).map(item => `Finding: ${item.code}${report.observation?.source === 'provided-snapshot' && item.path ? ' · ' + item.path : ''}`)),
    ...(!report.workspace ? [`Next: ${summary.nextActionCode === 'REOBSERVE_REVISION'
      ? 'Read the current PR revision and workflow attempt, then reassess fresh evidence.'
      : report.message ?? report.nextAction}`] : []),
    'No Guard, repair or merge authority. Use --format json for complete evidence.',
  ].map(clean).join('\n') + '\n';
}
