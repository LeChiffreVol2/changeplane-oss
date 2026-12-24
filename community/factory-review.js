import { join } from 'node:path';
import { inspectFactory, factoryText } from './factory.js';
import { digest, openCase, positive, readCase, requireCase, same, sha } from './factory-proof.js';
import { fingerprint } from './monitor.js';
import { operateTeam, writerDigest } from './team-github.js';

function verifyBinding(team, local, snapshot, pin) {
  const plan = snapshot.team.issuePlans.find(p => p.issue === snapshot.issue);
  const observed = Object.fromEntries(['repositoryId', 'issue', 'issueId', 'issueRevision', 'planDigest', 'issueState',
    'revision', 'baseSha', 'deliveryDigest', 'receiptDigest', 'tasks', 'runtime', 'runtimeEvidence']
    .filter(key => Object.hasOwn(team, key)).map(key => [key, team[key]]));
  requireCase(team.kind === 'changeplane.issue-verification' && team.schemaVersion === 1
    && positive(team.observedAtMs) && team.observedAtMs <= Date.now()
    && Date.now() < team.observedAtMs + pin.maxAgeSeconds * 1000
    && team.observationDigest === fingerprint(observed) && sha(team.revision)
    && team.repositoryId === local.repositoryId && team.issue === local.issue && team.planDigest === local.planDigest
    && team.issueId === plan.issueId && team.issueRevision === plan.issueRevision && team.baseSha === local.defaultSha
    && ['open', 'closed'].includes(team.issueState) && (!snapshot.delivery || team.issueState === snapshot.delivery.issueState)
    && team.tasks.length === local.tasks.length && team.merged === local.tasks.filter(t => t.state === 'merged').length
    && team.deliveryDigest === (local.deliveryDigest ?? null) && team.humanAcceptance === local.humanAcceptance
    && team.receiptDigest === (local.humanAcceptance === 'RECORDED_FOR_DELIVERY' ? fingerprint(plan.receipt) : undefined)
    && team.authority?.advisory === true && Object.entries(team.authority).every(([k, v]) => k === 'advisory' || v === false));
  for (const [index, row] of team.tasks.entries()) {
    const task = local.tasks[index], assignment = snapshot.team.tasks.find(t => t.id === task.task);
    requireCase(row.task === task.task && row.criteria === assignment.acceptanceCriteria.length
      && row.writerDigest === writerDigest(assignment) && row.pullRequest === task.pullRequest
      && row.headSha === task.headSha && row.mergeCommitSha === (task.mergeCommitSha ?? null));
    if (task.state === 'merged') requireCase(row.reason === 'MERGED_ON_DEFAULT_BRANCH'
      || ['RUNTIME_SIGNAL', 'RUNTIME_INCOMPLETE', 'ROLLOUT_COVERAGE_PENDING'].includes(row.reason));
    if (row.ci) requireCase(row.ci.decision === task.ci?.decision);
  }
  const runtime = team.runtimeEvidence;
  if (!snapshot.rollout) {
    requireCase(!runtime && team.runtime === 'UNOBSERVED');
    return;
  }
  const original = local.original;
  requireCase(runtime?.authenticated === true && runtime.expiresAtMs > Date.now()
    && fingerprint(runtime) === original.runtimeEvidenceDigest && team.runtime === original.inventoryDecision);
  for (const row of team.tasks) {
    const flags = [...new Set(runtime.signals.filter(r => r.task === row.task).map(r => r.criterion))];
    requireCase(same(row.flaggedCriteria, flags) && (row.reason === 'RUNTIME_SIGNAL') === Boolean(flags.length));
  }
  if (local.observedOutcome === 'NO_SIGNAL_OBSERVED') {
    const expected = local.humanAcceptance === 'PENDING' ? 'ACCEPTANCE' : 'RECORDED';
    requireCase(team.decision === expected && team.tasks.every(row => row.route === expected
      && row.reason === 'MERGED_ON_DEFAULT_BRANCH' && same(row.incompleteCriteria, [])));
  }
}

function reconcile(local, team, pin) {
  const requested = local.tasks.filter(t => t.client?.requestId);
  const expected = pin.review.recoveries;
  requireCase(expected.every(id => !local.tasks.length || local.tasks.some(t => t.task === id))
    && requested.every(t => expected.includes(t.task)));
  const gaps = [...local.gaps];
  const recoveries = expected.map(id => {
    const task = local.tasks.find(t => t.task === id);
    const c = task?.client;
    const confirmed = Boolean(c?.failureRechecked && c.queued && c.acknowledged && c.executed
      && c.agentExecutionConfirmed && c.descendantObserved && task.ci.decision === 'EVIDENCE_SATISFIED');
    if (!confirmed) gaps.push({ code: 'RECOVERY_INCOMPLETE', task: id, owner: task?.owner ?? 'repository operator',
      nextAction: 'Reconcile the original failure, delivery journal and signed runner receipts. Do not resend.' });
    return { task: id, confirmed, failedHead: c?.originalHead ?? null, currentHead: task?.headSha ?? null };
  });
  if (!team) gaps.push({ code: 'TEAM_VERIFICATION_MISSING', owner: 'repository operator',
    nextAction: 'Collect the current issue verification and independently pin its digest.' });
  if (local.merged && !['NO_SIGNAL_OBSERVED', 'INVESTIGATE'].includes(local.observedOutcome)
    && !gaps.some(g => g.code !== 'HUMAN_REVIEW_REQUIRED')) {
    gaps.push({ code: 'OBSERVATION_INCOMPLETE', owner: 'service owner',
      nextAction: 'Resolve the gaps in the signed observation windows before reviewing acceptance.' });
  }
  const alert = gaps.find(g => g.code === 'RUNTIME_SIGNAL' || g.code === 'SCENARIO_FAILED');
  const missing = gaps.find(g => g.code !== 'HUMAN_REVIEW_REQUIRED');
  const focus = alert ?? missing ?? gaps[0];
  const recommendation = alert ? 'DIAGNOSE' : missing ? 'HOLD' : focus ? 'ACCEPTANCE' : 'RECORDED';
  const observed = {
    repositoryId: local.repositoryId, issue: local.issue, planDigest: local.planDigest,
    defaultSha: local.defaultSha, deliveryDigest: local.deliveryDigest ?? null,
    snapshotDigest: pin.snapshotDigest, observationDigest: team?.observationDigest ?? null,
    evidence: pin.review.evidence, recommendation, recoveries, gaps,
  };
  const recommendedAtMs = Date.now(), recommendationDigest = fingerprint(observed);
  const caseKey = fingerprint([local.repositoryId, local.issue]);
  return { ...local, ...observed, kind: 'changeplane.factory-review', schemaVersion: 1,
    coordinationRevision: team?.revision ?? null, recommendedAtMs, recommendationDigest,
    pilot: { caseKey, evidence: observed.evidence, recommendedAtMs, recommendationDigest, deliveryDigest: observed.deliveryDigest },
    responsible: focus?.owner ?? 'issue owner',
    nextAction: focus?.nextAction ?? 'Review the existing human receipt with the operator.',
    decision: pin.review.evidence === 'synthetic' ? 'EXERCISE' : recommendation,
    limitation: pin.review.evidence === 'synthetic'
      ? 'Simulated plan acceptance, GitHub, build, deployment and traffic. No real release or human delivery receipt.'
      : 'Point-in-time evidence. The operator controls the local trust files. No approval, merge, deployment or issue change.' };
}

// One owner-selected issue. No implicit GitHub fallback, notification,
// repository writes or model calls. Read both sides again around the join.
export async function reviewIssue(options, api) {
  requireCase(options.notifyTask === undefined);
  const { snapshot, pin, recheck } = openCase(options);
  requireCase(['synthetic', 'operator_attested'].includes(pin.review?.evidence) && !snapshot.correction
    && Array.isArray(pin.review.recoveries) && pin.review.recoveries.length <= 20
    && new Set(pin.review.recoveries).size === pin.review.recoveries.length
    && pin.review.recoveries.every(id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(id))
    && (snapshot.failedCi === undefined || (snapshot.failedCi && Object.getPrototypeOf(snapshot.failedCi) === Object.prototype
      && Object.keys(snapshot.failedCi).every(id => pin.review.recoveries.includes(id))))
    && (pin.review.verificationDigest === null || digest(pin.review.verificationDigest))
    && (snapshot.synthetic !== true || pin.review.evidence === 'synthetic')
    && (!options.live || (api && pin.review.evidence === 'operator_attested'))
    && pin.allowNotify === false && (!api || api.repository === snapshot.repository));
  recheck();
  const before = await inspectFactory(options);
  // Access, rate-limit and policy holds must not cause additional reads.
  if (!before.tasks.length) {
    recheck();
    return { ...reconcile(before, null, pin), repositoryObservation: 'MISSING' };
  }
  let team;
  if (api) {
    team = await operateTeam({ api, command: { action: 'verify', issue: snapshot.issue,
      ...(snapshot.rollout ? { signedRollout: { directory: join(options.directory, 'rollout'),
        trustFile: options.runtimeTrustFile } } : {}) } });
  } else if (pin.review.verificationDigest !== null) {
    team = readCase(options.directory, 'verification.json');
    requireCase(fingerprint(team) === pin.review.verificationDigest);
  }
  const local = await inspectFactory(options);
  requireCase(same(before, local), 'EVIDENCE_CHANGED');
  if (team) verifyBinding(team, local, snapshot, pin);
  if (team && !api) requireCase(same(team, readCase(options.directory, 'verification.json')), 'EVIDENCE_CHANGED');
  recheck();
  const result = reconcile(local, team, pin);
  result.repositoryObservation = !team ? 'MISSING' : pin.review.evidence === 'synthetic'
    ? 'SIMULATED' : api ? 'GITHUB_READ' : 'PINNED_EXPORT';
  return result;
}

export function reviewText(report) {
  return [report.evidence + ' · ' + report.recommendation + ' · recovery '
    + report.recoveries.filter(r => r.confirmed).length + '/' + report.recoveries.length,
  factoryText(report)].join('\n');
}
