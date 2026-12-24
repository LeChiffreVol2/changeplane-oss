import { assess } from './core.js';
import { realpathSync } from 'node:fs';
import { localGit, readImpactSnapshot } from './impact-git.js';
import { deliveryDigest, issuePlanDigest, scopesOverlap, validateTeam } from './team.js';
import { fingerprint } from './monitor.js';
import { assignment, clientProgress } from './factory-client.js';
import { digest, exact, openCase, positive, requireCase, same, sha } from './factory-proof.js';
import { inspectReleases } from './factory-release.js';

const authority = { advisory: true, guardPublished: false, approvalAuthorized: false, acceptanceAuthorized: false,
  repairAuthorized: false, mergeAuthorized: false, deployAuthorized: false, issueWriteAuthorized: false };
const clientActions = {
  DIAGNOSIS_REQUESTED: 'Review the failure and notify only the assigned client if authorized.',
  DELIVERY_UNKNOWN: 'Inspect the original client and recover its signed acknowledgement. Do not resend.',
  QUEUED: 'Wait for the existing client to acknowledge this request.',
  ACKNOWLEDGED: 'Resume the existing task in its assigned workspace and obtain the runner result.',
  HISTORY_CHANGED: 'Inspect the changed Git history with the repository owner before continuing.',
  RESULT_UNMATCHED: 'Reconcile the signed execution result with the current PR revision.',
};

function verifyDelivery(delivery, snapshot, plan, tasks, criteria) {
  requireCase(delivery?.kind === 'changeplane.issue-delivery' && delivery.repository === snapshot.repository
    && delivery.repositoryId === snapshot.team.repositoryId && delivery.issue === plan.issue && delivery.issueId === plan.issueId
    && delivery.issueRevision === plan.issueRevision && delivery.planDigest === plan.digest && delivery.readyForAcceptance === true
    && delivery.baseSha === delivery.policySha && sha(delivery.baseSha) && same(delivery.blockers, [])
    && delivery.digest === deliveryDigest(delivery)
    && same(delivery.tasks, tasks.map(({ id: task, acceptanceCriteria, state, pullRequest, headSha, mergeCommitSha }) =>
      ({ task, acceptanceCriteria, state, pullRequest, headSha, mergeCommitSha }))));
  if (!delivery.confirmed) return 'PENDING';
  if (delivery.baseSha !== snapshot.defaultSha && snapshot.currentDelivery) return 'EARLIER_REVISION_ONLY';
  const receipt = plan.receipt;
  requireCase(delivery.confirmed === true && same(receipt, delivery.receipt) && receipt?.digest === delivery.digest
    && delivery.baseSha === receipt.baseSha && delivery.policySha === receipt.policySha
    && same(receipt.acceptedCriteria, criteria.map(({ task, criterion }) => ({ task, criterion }))));
  return delivery.baseSha === snapshot.defaultSha ? 'RECORDED_FOR_DELIVERY' : 'EARLIER_REVISION_ONLY';
}

// Every assessment uses immutable blobs and the reviewed default-branch
// policy. A commit graph observation never identifies the writer.
function inspectOne({ git, snapshot, cwd, defaultRef, gap }, task, checks, base) {
  requireCase(sha(base) && sha(task.headSha) && positive(task.pullRequest) && Array.isArray(checks));
  const { binding, files, policy } = readImpactSnapshot({ cwd, defaultRef, repository: snapshot.repository,
    base, head: task.headSha, skipSourceIndex: true });
  requireCase(binding.trustedTip === snapshot.defaultSha && binding.mergeBase === base);
  const result = assess({ schemaVersion: 1, baseSha: base, headSha: task.headSha, currentHeadSha: task.headSha,
    policy, plannedPaths: task.paths, files, checks });
  const reasons = [...new Set(result.findings.map(item => item.code))];
  if (result.decision !== 'EVIDENCE_SATISFIED') {
    gap('CI_OR_SCOPE_REVIEW', task.owner, 'Resolve the checks and scope findings on this exact PR head.', { task: task.id });
  }
  if (task.state === 'merged') {
    requireCase(sha(task.mergeCommitSha) && git(['merge-base', '--is-ancestor', task.mergeCommitSha, snapshot.defaultSha], { missing: true }) !== null);
    // A prior PR head may be an ancestor of many later merges. Accept a
    // fast-forward or the actual second parent of a two-parent merge only.
    if (task.headSha !== task.mergeCommitSha) {
      const parents = git(['rev-list', '--parents', '-n', '1', task.mergeCommitSha]).trim().split(' ');
      requireCase(parents.length === 3 && parents[2] === task.headSha);
    }
  }
  return { decision: result.decision, inputDigest: result.inputDigest, reasons, testedHead: task.headSha };
}

function maintenance(report) {
  const proposals = report.handoffs.map(({ task, criterion, owner, signals }) => ({
    action: 'ADD_REGRESSION_COVERAGE', task, criterion, owner, signals, incidentDigest: report.incidentDigest,
    nextAction: 'Have the independent reviewer retain a regression scenario for this incident.' }));
  for (const gap of report.gaps.filter(item => ['COVERAGE_MISSING', 'TRAFFIC_MISSING', 'VERIFICATION_MISSING'].includes(item.code))) {
    proposals.push({ ...gap, action: 'REVIEW_EVIDENCE_COVERAGE' });
  }
  return proposals.map(item => ({ ...item, id: fingerprint([report.planDigest, report.defaultSha, item]), advisory: true }));
}

function inspect(options) {
  const { pin, snapshot, fresh, recheck } = openCase(options);
  const { cwd, defaultRef } = options;
  const gaps = [], dispatch = new Map();
  const gap = (code, owner, nextAction, item = {}) => gaps.push({ code, owner, nextAction,
    ...(item.task ? { task: item.task } : {}), ...(item.criterion !== undefined ? { criterion: item.criterion } : {}) });
  const report = { kind: 'changeplane.factory', repositoryId: snapshot.team.repositoryId, issue: snapshot.issue,
    defaultSha: snapshot.defaultSha, planDigest: pin.planDigest, tasks: [], gaps, merged: false,
    deployed: false, observedOutcome: 'UNOBSERVED', humanAcceptance: 'PENDING', handoffs: [], authority,
    limitation: 'Pinned offline observations only. Check live repository state and serving traffic independently. Human decisions remain separate.' };
  const finish = () => {
    report.maintenance = maintenance(report);
    report.decision = gaps.length ? 'HELD' : 'REVIEW_EVIDENCE';
    const priority = gaps.find(item => ['DELIVERY_UNKNOWN', 'HISTORY_CHANGED', 'RESULT_UNMATCHED'].includes(item.code))
      ?? gaps.find(item => clientActions[item.code]) ?? gaps[0];
    report.nextAction = priority?.nextAction ?? 'Review the separate repository receipt and runtime observations with the operator.';
    report.responsible = priority?.owner ?? 'issue owner';
    report.consequence = gaps.length ? 'Unresolved evidence remains. Do not infer readiness or start a replacement writer.'
      : 'Operator review remains required. No write or approval was performed.';
    return { report, dispatch, recheck };
  };
  if (!fresh() || snapshot.access !== 'current') {
    const reason = fresh() ? snapshot.access.toUpperCase() : 'STALE_SNAPSHOT';
    gap(reason, 'repository operator', reason === 'RATE_LIMITED'
      ? 'Wait for the provider retry interval before refreshing the snapshot.'
      : 'Check access and obtain an independently refreshed repository snapshot.');
    return finish();
  }
  const state = validateTeam(snapshot.team);
  const plan = state.issuePlans.find(item => item.issue === snapshot.issue);
  requireCase(plan && plan.digest === pin.planDigest && plan.policySha === plan.baseSha
    && plan.tasks.length >= 1 && plan.tasks.length <= 20 && new Set(plan.tasks).size === plan.tasks.length);
  const tasks = plan.tasks.map(id => state.tasks.find(task => task.id === id));
  requireCase(tasks.every(task => task && task.issue === plan.issue && task.issueRevision === plan.issueRevision
    && (task.owner === null || /^[a-zA-Z0-9._-]{1,80}$/u.test(task.owner)))
    && state.tasks.filter(task => task.issue === plan.issue).length === tasks.length
    && issuePlanDigest(state.repositoryId, plan, tasks) === plan.digest
    && tasks.every((task, i) => tasks.slice(0, i).every(other => !scopesOverlap(task.paths, other.paths))));
  if (tasks.some(task => !task.workspaceId || !task.pullRequest || !task.headSha || ['planned', 'cancelled', 'active'].includes(task.state))) {
    for (const task of tasks) {
      const owner = task.owner ?? 'repository operator';
      report.tasks.push({ task: task.id, owner, state: task.state, pullRequest: task.pullRequest, headSha: task.headSha });
      if (task.state === 'cancelled') gap('TASK_CANCELLED', owner, 'Review the original plan before assigning more work.', { task: task.id });
      else if (!task.workspaceId) gap('WORKSPACE_MISSING', owner, 'Check the existing task claim and reserve its workspace.', { task: task.id });
      else if (!task.pullRequest || !task.headSha || task.state === 'active') {
        gap('PR_UNBOUND', owner, 'Find and bind the existing task PR before considering another writer.', { task: task.id });
      }
    }
    return finish();
  }
  requireCase(digest(pin.assignmentDigest) && exact(pin.threads, plan.tasks) && exact(snapshot.ci, plan.tasks)
    && (!snapshot.client || Object.keys(snapshot.client).every(id => plan.tasks.includes(id)))
    && tasks.every(task => task.baseSha === plan.baseSha && task.policySha === plan.policySha)
    && tasks.every(task => task.dependsOn.every(id => state.tasks.some(other => other.id === id && other.state === 'merged')))
    && new Set(tasks.map(task => task.workspaceId)).size === tasks.length
    && new Set(tasks.map(task => task.pullRequest)).size === tasks.length
    && new Set(Object.values(pin.threads)).size === tasks.length
    && fingerprint(tasks.map(task => assignment(task, pin.threads[task.id]))) === pin.assignmentDigest);
  const git = localGit(cwd);
  requireCase(realpathSync(cwd) === realpathSync(git(['rev-parse', '--show-toplevel']).trim()));
  if (snapshot.defaultSha !== plan.baseSha) {
    const drift = git(['diff-tree', '-r', '--no-commit-id', '--name-only', '-z', '--no-ext-diff', '--no-textconv',
      plan.baseSha, snapshot.defaultSha, '--', '.changeplane.json', '.github/workflows', 'changeplane/impact.json']);
    if (drift) {
      gap('POLICY_CHANGED', 'repository operator', 'Review the changed controls on the default branch and refresh the authorized plan.');
      return finish();
    }
  }
  const criteria = tasks.flatMap(task => task.acceptanceCriteria.map((_, criterion) => ({ task: task.id, criterion, owner: task.owner })));
  const context = { ...options, pin, snapshot, plan, git, gap, criteria };
  for (const task of tasks) {
    const ci = inspectOne(context, task, snapshot.ci[task.id], plan.baseSha);
    const { result: client, dispatch: send } = clientProgress({ ...context, task, ci });
    const failed = snapshot.failedCi?.[task.id];
    if (failed) {
      const prior = inspectOne({ ...context, gap: () => {} }, { ...task, state: 'review', headSha: client.originalHead },
        failed, plan.baseSha);
      requireCase(prior.inputDigest === client.requestEvidenceDigest && prior.decision === 'REVIEW_REQUIRED'
        && same(prior.reasons, ['EVIDENCE_DIAGNOSIS_REQUIRED']), 'FACTORY_PROOF_INVALID');
      client.failureRechecked = true;
    }
    if (!client.startConfirmed) gap('START_UNCONFIRMED', task.owner, 'Obtain the original runner receipt for this workspace.', { task: task.id });
    if (clientActions[client.status]) gap(client.status, task.owner, clientActions[client.status], { task: task.id });
    if (tasks.length === 2 && send && pin.allowNotify === true && ci.decision === 'REVIEW_REQUIRED') dispatch.set(task.id, send);
    report.tasks.push({ task: task.id, owner: task.owner, pullRequest: task.pullRequest, headSha: task.headSha,
      mergeCommitSha: task.mergeCommitSha, state: task.state, client, ci });
  }
  const merged = tasks.every(task => task.state === 'merged');
  if (!merged) {
    requireCase(!snapshot.delivery && !snapshot.currentDelivery && !snapshot.correction && !snapshot.release && !snapshot.rollout);
    gap('MERGE_PENDING', 'repository reviewer', 'Check the outstanding PRs under the repository merge policy.');
  } else if (!snapshot.delivery) {
    gap('DELIVERY_MISSING', 'repository operator', 'Refresh the issue delivery record before evaluating a release.');
  } else {
    const delivery = snapshot.delivery;
    report.humanAcceptance = verifyDelivery(delivery, snapshot, plan, tasks, criteria);
    if (snapshot.currentDelivery) {
      requireCase(snapshot.correction && snapshot.currentDelivery.baseSha === snapshot.defaultSha);
      report.humanAcceptance = verifyDelivery(snapshot.currentDelivery, snapshot, plan, tasks, criteria);
      report.currentDeliveryDigest = snapshot.currentDelivery.digest;
    }
    requireCase(tasks.every(task => git(['merge-base', '--is-ancestor', task.mergeCommitSha, delivery.baseSha], { missing: true }) !== null)
      && (snapshot.correction ? snapshot.defaultSha === snapshot.correction.mergeCommitSha : snapshot.defaultSha === delivery.baseSha));
    report.merged = true;
    report.deliveryDigest = delivery.digest;
    function verifyCorrection(fix) {
      requireCase(positive(fix.pullRequest) && tasks.every(item => item.pullRequest !== fix.pullRequest && item.headSha !== fix.headSha)
        && fix.mergeCommitSha !== delivery.baseSha && typeof fix.owner === 'string' && /^[a-zA-Z0-9._-]{1,80}$/u.test(fix.owner));
      const assessment = inspectOne(context, { ...fix, id: 'correction', state: 'merged', paths: tasks.flatMap(item => item.paths) },
        fix.checks, delivery.baseSha);
      return { pullRequest: fix.pullRequest, owner: fix.owner, headSha: fix.headSha, ci: assessment.decision, reasons: assessment.reasons };
    }
    Object.assign(report, inspectReleases({ ...context, delivery, verifyCorrection }));
    if (report.tasks.some(item => item.ci.decision !== 'EVIDENCE_SATISFIED')) report.correctionObserved = false;
    if (report.humanAcceptance !== 'RECORDED_FOR_DELIVERY') {
      gap('HUMAN_REVIEW_REQUIRED', 'issue owner', 'Review every criterion against fresh delivery evidence in the trusted operator workflow.');
    }
  }
  const ref = defaultRef ?? (git(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/HEAD']).trim() || 'refs/heads/main');
  function revalidate() {
    requireCase(git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).trim() === snapshot.defaultSha, 'EVIDENCE_CHANGED');
    recheck();
  }
  revalidate();
  return { ...finish(), recheck: revalidate };
}

export async function inspectFactory(options, { notify } = {}) {
  const { report, dispatch, recheck } = inspect(options);
  if (options.notifyTask === undefined) return report;
  const send = dispatch.get(options.notifyTask);
  requireCase(send && typeof notify === 'function' && !report.tasks.some(item =>
    ['DELIVERY_UNKNOWN', 'HISTORY_CHANGED', 'RESULT_UNMATCHED'].includes(item.client.status)), 'FACTORY_HELD');
  await send(notify, recheck);
  return inspect(options).report;
}

export function factoryText(report) {
  const lines = ['Issue #' + report.issue + ' · ' + report.decision, report.consequence, report.responsible + ' · ' + report.nextAction,
    'Merged ' + report.merged + ' · deployed ' + report.deployed + ' · observed ' + report.observedOutcome + ' · human acceptance ' + report.humanAcceptance];
  for (const item of report.tasks) {
    if (!item.ci) {
      lines.push(item.task + ' · ' + item.owner + ' · ' + item.state + ' · ' + (item.pullRequest ? 'PR #' + item.pullRequest : 'awaiting PR'));
      continue;
    }
    lines.push(item.task + ' · ' + item.owner + ' · PR #' + item.pullRequest + ' · ' + item.headSha,
      '  CI ' + item.ci.decision + (item.ci.reasons.length ? ' · ' + item.ci.reasons.join(', ') : '')
      + ' · start confirmed ' + item.client.startConfirmed + (item.client.requestId
        ? ' · follow-up ' + item.client.status + ' · queued ' + item.client.queueStatus
          + ' · acknowledged ' + item.client.acknowledged + ' · executed ' + item.client.executed
          + ' · descendant ' + item.client.descendantObserved
        : ' · ' + (item.client.status === 'NO_REQUEST' ? 'no follow-up requested' : item.client.status)));
  }
  for (const release of [report.original, report.correction].filter(Boolean)) {
    lines.push('Release ' + release.gitSha + ' · ' + release.outcome);
    for (const item of release.criteria) lines.push('  ' + item.task + '[' + item.criterion + '] · ' + item.owner + ' · scenario '
      + item.behavior + ' · observed ' + item.observation + (item.signals.length ? ' · ' + item.signals.join(', ') : ''));
  }
  for (const item of report.gaps) lines.push(item.code + ' · ' + item.owner + ' · ' + item.nextAction);
  for (const item of report.maintenance) lines.push('Advisory · ' + item.owner + ' · ' + item.nextAction);
  return [...lines, report.limitation].join('\n') + '\n';
}
