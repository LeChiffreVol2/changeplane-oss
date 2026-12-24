import { CollectionError } from './portable.js';
const positive = value => Number.isSafeInteger(value) && value > 0;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const fields = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => allowed.includes(key));
function requireInput(condition, code = 'OUTCOME_RULE_INVALID') {
  if (!condition) throw new CollectionError(code);
}

// The saved digest detects mixing snapshots. It does not authenticate a file
// or establish the current GitHub head, deployment or human acceptance.
export function deliveryCriteria(delivery, repository, expectedDigest) {
  const invalid = 'OUTCOME_DELIVERY_INVALID';
  requireInput(delivery?.kind === 'changeplane.issue-delivery' && delivery.readyForAcceptance === true
    && typeof delivery.repository === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/u.test(delivery.repository)
    && (repository === undefined || delivery.repository.toLowerCase() === repository.toLowerCase())
    && [delivery.repositoryId, delivery.issue, delivery.issueId].every(positive)
    && digest(delivery.issueRevision) && digest(delivery.planDigest)
    && sha(delivery.baseSha) && delivery.policySha === delivery.baseSha
    && Array.isArray(delivery.blockers) && delivery.blockers.length === 0
    && Array.isArray(delivery.tasks) && delivery.tasks.length > 0 && delivery.tasks.length <= 20, invalid);
  const criteria = new Map();
  const revisions = new Map();
  for (const task of delivery.tasks) {
    requireInput(typeof task?.task === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(task.task)
      && task.state === 'merged' && positive(task.pullRequest) && sha(task.headSha) && sha(task.mergeCommitSha)
      && Array.isArray(task.acceptanceCriteria) && task.acceptanceCriteria.length > 0 && task.acceptanceCriteria.length <= 20
      && task.acceptanceCriteria.every(text => typeof text === 'string' && text.length >= 8 && text.length <= 500)
      && !criteria.has(task.task + ':0'), invalid);
    // Even tasks without a mapped criterion must agree on the PR revision.
    const revision = task.headSha + task.mergeCommitSha;
    requireInput(!revisions.has(task.pullRequest) || revisions.get(task.pullRequest) === revision, invalid);
    revisions.set(task.pullRequest, revision);
    task.acceptanceCriteria.forEach((_, criterion) => {
      criteria.set(task.task + ':' + criterion, { task: task.task, criterion, pullRequest: task.pullRequest,
        headSha: task.headSha, mergeCommitSha: task.mergeCommitSha });
    });
  }
  requireInput(delivery.digest === expectedDigest, invalid);
  return criteria;
}

export function summarize(binding, remaining, checks, dropped, thresholds, effectPolicy) {
  const incomplete = remaining.size > 0 || checks.some(check => check.gaps.length > 0);
  const investigate = checks.some(check => check.signals.length > 0);
  const decision = investigate ? 'INVESTIGATE' : incomplete ? 'INCOMPLETE' : 'NO_SIGNAL_OBSERVED';
  const nextAction = {
    INVESTIGATE: 'Reproduce the flagged behavior for the linked task and PR before proposing a fix.',
    INCOMPLETE: remaining.size ? 'Map the remaining criteria or review them manually.'
      : effectPolicy ? 'Collect the missing intent and destination records for the pinned period.'
      : 'Check the selected revisions and collect comparable traces with complete parent and child spans.',
    NO_SIGNAL_OBSERVED: 'Review each criterion against fresh delivery evidence before accepting the work.',
  }[decision];
  return {
    kind: 'changeplane.issue-outcome', source: effectPolicy ? 'local-delivery-and-effects' : 'local-delivery-and-otlp', decision, nextAction,
    binding,
    ...(effectPolicy ? { effectPolicy, coverage: { covered: checks.filter(c => !c.gaps.length).length,
      total: checks.length + remaining.size } } : {}),
    thresholds, droppedOperations: dropped, checks, unmapped: [...remaining.values()],
    authority: { advisory: true, authenticated: false, acceptanceAuthorized: false, guardPublished: false,
      repairAuthorized: false, mergeAuthorized: false, rollbackAuthorized: false },
    limitation: 'Sampled observations only. Task mappings are operator supplied. Deployment identity, causality and current GitHub state require independent verification.',
  };
}
