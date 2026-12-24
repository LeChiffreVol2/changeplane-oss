import { canonical } from './core.js';
import { createHash } from 'node:crypto';
import { normalizeRepoPath } from '../src/lib/changeplane.js';

export const TEAM_REF = 'changeplane/team-state';
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(value);
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const text = (value, max = 160) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const active = task => ['active', 'review', 'blocked'].includes(task.state);
export class TeamError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function requireTeam(condition, code = 'TEAM_INPUT_INVALID') {
  if (!condition) throw new TeamError(code);
}
function scope(paths) {
  requireTeam(Array.isArray(paths) && paths.length > 0 && paths.length <= 100);
  return [...new Set(paths.map(path => {
    requireTeam(text(path, 300));
    const prefix = path.endsWith('/**'), bare = prefix ? path.slice(0, -3) : path;
    requireTeam(!/[*?\[\]]/u.test(bare) && normalizeRepoPath(bare) === bare && !bare.split('/').includes('.git'));
    return bare + (prefix ? '/**' : '');
  }))].sort();
}
function compareScopePaths(left, right) {
  for (let index = 0; index < Math.min(left.parts.length, right.parts.length); index++) {
    if (left.parts[index] !== right.parts[index]) return left.parts[index] < right.parts[index] ? -1 : 1;
  }
  return left.parts.length - right.parts.length;
}
// Validation owns normalization. Compile each validated scope once per operation;
// segment ordering keeps a directory and all its descendants together, even when
// a sibling such as "src/api-client" sorts before "src/api/file" as a raw string.
function compileScope(paths) {
  return paths.map(value => {
    const prefix = value.endsWith('/**'), path = prefix ? value.slice(0, -3) : value;
    return { path, prefix, parts: path.split('/') };
  }).sort(compareScopePaths);
}
function compiledScopesOverlap(left, right) {
  let a = 0, b = 0;
  while (a < left.length && b < right.length) {
    const first = left[a], second = right[b];
    if (first.path === second.path || first.prefix && second.path.startsWith(first.path + '/')
      || second.prefix && first.path.startsWith(second.path + '/')) return true;
    if (compareScopePaths(first, second) < 0) a++;
    else b++;
  }
  return false;
}
export function scopesOverlap(left, right) {
  return compiledScopesOverlap(compileScope(scope(left)), compileScope(scope(right)));
}
export function emptyTeam(repositoryId) {
  requireTeam(Number.isSafeInteger(repositoryId) && repositoryId > 0);
  return { schemaVersion: 3, kind: 'changeplane.team', repositoryId, tasks: [], archivedTasks: [], observerCursor: null, issuePlans: [] };
}
export function taskContract(task) {
  return { id: task.id, title: task.title, paths: scope(task.paths), dependsOn: [...(task.dependsOn ?? [])].sort(),
    issue: task.issue ?? null, issueRevision: task.issueRevision ?? null, acceptanceCriteria: task.acceptanceCriteria ?? [] };
}
export function issuePlanDigest(repositoryId, plan, tasks) {
  return createHash('sha256').update(canonical({ repositoryId, issue: plan.issue, issueId: plan.issueId,
    issueRevision: plan.issueRevision, baseSha: plan.baseSha, policySha: plan.policySha,
    tasks: tasks.map(taskContract).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) })).digest('hex');
}
// Live delivery and offline readers must bind exactly the same evidence.
export function deliveryDigest({ repositoryId, issue, issueId, issueRevision, planDigest, baseSha, policySha, tasks, blockers }) {
  return createHash('sha256').update(canonical({
    repositoryId, issue, issueId, issueRevision, planDigest, baseSha, policySha, tasks, blockers,
  })).digest('hex');
}
function normalizeTask(task) {
  requireTeam(task && id(task.id) && text(task.title) && ['planned', 'active', 'review', 'blocked', 'merged', 'cancelled'].includes(task.state)
    && Array.isArray(task.dependsOn) && task.dependsOn.length <= 30 && task.dependsOn.every(id)
    && new Set(task.dependsOn).size === task.dependsOn.length && Number.isSafeInteger(task.generation) && task.generation >= 0
    && (task.owner === null || text(task.owner, 80))
    && (task.baseSha === null || sha(task.baseSha))
    && (task.headSha === null || sha(task.headSha))
    && (task.policySha === null || sha(task.policySha))
    && (task.pullRequest === null || Number.isSafeInteger(task.pullRequest) && task.pullRequest > 0)
    && (task.issue === null || Number.isSafeInteger(task.issue) && task.issue > 0)
    && (task.workspaceId === null || typeof task.workspaceId === 'string' && /^[a-f0-9-]{36}$/u.test(task.workspaceId))
    && (task.branch === null || task.branch === `changeplane/work/${task.id}-${task.generation}`)
    && (task.outcome === null || text(task.outcome, 100)), 'TEAM_STATE_INVALID');
  const mergeCommitSha = task.mergeCommitSha ?? null;
  const issueRevision = task.issueRevision ?? null, acceptanceCriteria = task.acceptanceCriteria ?? [];
  requireTeam(issueRevision === null || task.issue !== null && digest(issueRevision), 'TEAM_STATE_INVALID');
  requireTeam(Array.isArray(acceptanceCriteria) && acceptanceCriteria.length <= 20
    && acceptanceCriteria.every(value => text(value, 500) && value.trim() === value && value.length >= 8)
    && new Set(acceptanceCriteria).size === acceptanceCriteria.length, 'TEAM_ACCEPTANCE_REQUIRED');
  requireTeam(issueRevision === null || acceptanceCriteria.length > 0, 'TEAM_ACCEPTANCE_REQUIRED');
  requireTeam(mergeCommitSha === null || task.state === 'merged' && sha(mergeCommitSha), 'TEAM_STATE_INVALID');
  const handoff = task.handoff ?? null;
  requireTeam(handoff === null || typeof handoff === 'object'
    && /^[a-f0-9]{64}$/u.test(handoff.id) && sha(handoff.headSha) && sha(handoff.baseSha)
    && text(handoff.outcome, 100) && ['pending', 'acknowledged'].includes(handoff.status), 'TEAM_STATE_INVALID');
  requireTeam(task.state === 'planned' || task.state === 'cancelled' || (task.generation > 0 && task.owner && task.baseSha && task.policySha && task.branch), 'TEAM_STATE_INVALID');
  return { id: task.id, title: task.title, paths: scope(task.paths), dependsOn: [...task.dependsOn].sort(),
    state: task.state, generation: task.generation, owner: task.owner, baseSha: task.baseSha, policySha: task.policySha,
    branch: task.branch, headSha: task.headSha, pullRequest: task.pullRequest, issue: task.issue, workspaceId: task.workspaceId, outcome: task.outcome,
    mergeCommitSha, issueRevision, acceptanceCriteria: [...acceptanceCriteria],
    handoff: handoff && { id: handoff.id, headSha: handoff.headSha, baseSha: handoff.baseSha, outcome: handoff.outcome, status: handoff.status } };
}

/** A durable terminal receipt, not authenticated merge evidence or writer fencing. */
export function archiveReceipt(input) {
  const task = normalizeTask(input);
  requireTeam(['merged', 'cancelled'].includes(task.state), 'TEAM_ARCHIVE_NOT_TERMINAL');
  if (task.state === 'merged') requireTeam(sha(task.mergeCommitSha) && sha(task.headSha)
    && Number.isSafeInteger(task.pullRequest) && task.pullRequest > 0, 'TEAM_ARCHIVE_EVIDENCE_REQUIRED');
  else requireTeam(task.generation === 0 && task.owner === null && task.baseSha === null && task.policySha === null
    && task.branch === null && task.headSha === null && task.pullRequest === null && task.workspaceId === null,
  'TEAM_ARCHIVE_NOT_TERMINAL');
  requireTeam(task.handoff === null, 'TEAM_ARCHIVE_NOT_TERMINAL');
  return task;
}

export function teamDependency(state, taskId) {
  return state.tasks.find(task => task.id === taskId) ?? state.archivedTasks?.find(task => task.id === taskId);
}

export function validateTeam(input, repositoryId = input?.repositoryId) {
  requireTeam([1, 2, 3].includes(input?.schemaVersion) && input.kind === 'changeplane.team'
    && Number.isSafeInteger(repositoryId) && repositoryId > 0 && input.repositoryId === repositoryId
    && Array.isArray(input.tasks) && input.tasks.length <= 200
    && (input.observerCursor == null || id(input.observerCursor)), 'TEAM_STATE_INVALID');
  const tasks = input.tasks.map(normalizeTask);
  const cached = input.archivedTasks ?? [];
  requireTeam(Array.isArray(cached) && cached.length <= 6000, 'TEAM_STATE_INVALID');
  const archivedTasks = cached.map(archiveReceipt), archived = new Map(archivedTasks.map(task => [task.id, task]));
  const byId = new Map(tasks.map(task => [task.id, task]));
  requireTeam(byId.size === tasks.length && archived.size === archivedTasks.length
    && archivedTasks.every(task => !byId.has(task.id)), 'TEAM_STATE_INVALID');
  const visiting = new Set(), done = new Set();
  function visit(task) {
    requireTeam(!visiting.has(task.id), 'TEAM_DEPENDENCY_CYCLE');
    if (done.has(task.id)) return;
    visiting.add(task.id);
    for (const dependency of task.dependsOn) {
      requireTeam(byId.has(dependency) || archived.has(dependency), 'TEAM_DEPENDENCY_MISSING');
      if (byId.has(dependency)) visit(byId.get(dependency));
    }
    visiting.delete(task.id); done.add(task.id);
  }
  tasks.forEach(visit);
  const plans = input.issuePlans ?? [];
  requireTeam(Array.isArray(plans) && plans.length <= 200 && new Set(plans.map(plan => plan?.issue)).size === plans.length, 'TEAM_STATE_INVALID');
  const issuePlans = plans.map(plan => {
    requireTeam(Number.isSafeInteger(plan?.issue) && plan.issue > 0 && Number.isSafeInteger(plan.issueId) && plan.issueId > 0
      && digest(plan.issueRevision) && digest(plan.digest) && sha(plan.baseSha) && sha(plan.policySha)
      && Array.isArray(plan.tasks) && plan.tasks.length > 0 && plan.tasks.length <= 20
      && plan.tasks.every(id) && new Set(plan.tasks).size === plan.tasks.length, 'TEAM_STATE_INVALID');
    const receipt = plan.receipt ?? null;
    requireTeam(receipt === null || digest(receipt.digest) && text(receipt.confirmedBy, 80)
      && sha(receipt.baseSha) && sha(receipt.policySha) && Array.isArray(receipt.acceptedCriteria)
      && receipt.acceptedCriteria.length > 0 && receipt.acceptedCriteria.length <= 1000
      && receipt.acceptedCriteria.every(item => plan.tasks.includes(item?.task)
        && Number.isSafeInteger(item.criterion) && item.criterion >= 0 && item.criterion < 20)
      && new Set(receipt.acceptedCriteria.map(item => `${item.task}:${item.criterion}`)).size === receipt.acceptedCriteria.length,
    'TEAM_STATE_INVALID');
    return { issue: plan.issue, issueId: plan.issueId, issueRevision: plan.issueRevision,
      tasks: [...plan.tasks].sort(), digest: plan.digest, baseSha: plan.baseSha, policySha: plan.policySha,
      receipt: receipt && { digest: receipt.digest, confirmedBy: receipt.confirmedBy,
        acceptedCriteria: receipt.acceptedCriteria.map(({ task, criterion }) => ({ task, criterion })),
        baseSha: receipt.baseSha, policySha: receipt.policySha } };
  });
  return { schemaVersion: 3, kind: 'changeplane.team', repositoryId, tasks, archivedTasks, observerCursor: input.observerCursor ?? null, issuePlans };
}

/** Load immutable file receipts before planning; transitions retain only referenced receipts. */
export function hydrateTeam(input, receipts = []) {
  const state = validateTeam(input);
  requireTeam(Array.isArray(receipts) && receipts.length <= 6000, 'TEAM_CAPACITY');
  for (const value of receipts) {
    const receipt = archiveReceipt(value), existing = teamDependency(state, receipt.id);
    requireTeam(!existing || canonical(existing) === canonical(receipt), 'TEAM_ARCHIVE_IMMUTABLE');
    requireTeam(!state.tasks.some(task => task.id === receipt.id), 'TEAM_ARCHIVE_IMMUTABLE');
    if (!existing) state.archivedTasks.push(receipt);
  }
  requireTeam(state.archivedTasks.length <= 6000, 'TEAM_CAPACITY');
  return validateTeam(state);
}

/** Shared scheduling metadata, not a lock on arbitrary Git writers or merge authority. */
export function transitionTeam(input, command, context = {}) {
  const state = validateTeam(input), tasks = state.tasks;
  requireTeam(command && typeof command === 'object');
  const task = tasks.find(item => item.id === command.task);
  if (command.action === 'plan') {
    requireTeam(Array.isArray(command.tasks) && command.tasks.length > 0 && command.tasks.length <= 50);
    requireTeam(command.tasks.every(item => item && typeof item === 'object'));
    requireTeam(new Set([...tasks.map(task => task.id), ...command.tasks.map(task => task.id)]).size <= 200, 'TEAM_CAPACITY');
    for (const item of command.tasks) {
      requireTeam(!state.archivedTasks.some(task => task.id === item.id), 'TEAM_TASK_ARCHIVED');
      const accepted = state.issuePlans.find(plan => plan.issue === item.issue);
      requireTeam(!accepted || accepted.tasks.includes(item.id), 'TEAM_ISSUE_PLAN_IMMUTABLE');
      const proposed = { id: item.id, title: item.title, paths: scope(item.paths), dependsOn: item.dependsOn ?? [],
        state: 'planned', generation: 0, owner: null, baseSha: null, policySha: null, branch: null,
        headSha: null, pullRequest: null, issue: item.issue ?? null, issueRevision: item.issueRevision ?? null,
        acceptanceCriteria: item.acceptanceCriteria ?? [], workspaceId: null, outcome: null };
      const existing = tasks.find(task => task.id === item.id);
      if (existing) requireTeam(canonical(taskContract(existing)) === canonical(taskContract(proposed)), 'TEAM_CONTRACT_IMMUTABLE');
      else tasks.push(proposed);
    }
  } else {
    requireTeam(task, 'TEAM_TASK_MISSING');
    if (command.action === 'claim') {
      requireTeam(task.state === 'planned', 'TEAM_ALREADY_CLAIMED');
      requireTeam(text(command.owner, 80) && sha(context.baseSha) && sha(context.policySha));
      requireTeam(!task.dependsOn.some(dependency => teamDependency(state, dependency)?.state === 'cancelled'), 'TEAM_DEPENDENCY_CANCELLED');
      requireTeam(task.dependsOn.every(dependency => teamDependency(state, dependency)?.state === 'merged'), 'TEAM_DEPENDENCY_PENDING');
      requireTeam(tasks.filter(active).length < (context.maxActive ?? 10), 'TEAM_CAPACITY');
      const claimedScope = compileScope(task.paths);
      requireTeam(!tasks.some(other => active(other) && compiledScopesOverlap(claimedScope, compileScope(other.paths))), 'TEAM_SCOPE_BUSY');
      Object.assign(task, { state: 'active', generation: task.generation + 1, owner: command.owner,
        baseSha: context.baseSha, policySha: context.policySha, outcome: 'START_WORK' });
      task.branch = `changeplane/work/${task.id}-${task.generation}`;
    } else if (command.action === 'workspace') {
      requireTeam(task.state === 'active' && task.workspaceId === null && task.owner === command.owner, 'TEAM_WORKSPACE_RESERVED');
      requireTeam(typeof command.workspaceId === 'string' && /^[a-f0-9-]{36}$/u.test(command.workspaceId));
      task.workspaceId = command.workspaceId;
    } else if (command.action === 'cancel') {
      // A timeout is not proof that a writer stopped. Active reservations never expire.
      requireTeam(task.state === 'planned', 'TEAM_ACTIVE_RESERVATION_HELD');
      task.state = 'cancelled'; task.outcome = 'CANCELLED_BEFORE_START';
    } else if (command.action === 'archive') {
      const receipt = archiveReceipt(task);
      state.archivedTasks.push(receipt);
      tasks.splice(tasks.findIndex(item => item.id === task.id), 1);
    } else if (command.action === 'adopt-policy') {
      requireTeam(active(task), 'TEAM_TASK_NOT_ACTIVE');
      requireTeam(task.owner === command.owner, 'TEAM_OWNER_MISMATCH');
      requireTeam(sha(command.policySha) && command.policySha === context.policySha, 'TEAM_POLICY_CHANGED');
      // Explicitly bind reviewed policy without changing the writer or contract.
      task.policySha = command.policySha;
      task.handoff = null;
      task.outcome = 'REOBSERVE_PR';
    } else if (command.action === 'bind') {
      requireTeam(active(task) && Number.isSafeInteger(command.pullRequest) && command.pullRequest > 0 && sha(context.headSha));
      requireTeam(task.pullRequest === null || task.pullRequest === command.pullRequest, 'TEAM_PR_ALREADY_BOUND');
      requireTeam(!tasks.some(other => other.id !== task.id && other.pullRequest === command.pullRequest), 'TEAM_PR_ALREADY_BOUND');
      Object.assign(task, { pullRequest: command.pullRequest, headSha: context.headSha, state: 'review', outcome: 'REOBSERVE_PR' });
    } else if (command.action === 'observe') {
      requireTeam(active(task) && task.pullRequest !== null && sha(context.headSha));
      requireTeam(['merged', 'review', 'blocked'].includes(context.state) && text(context.outcome, 100));
      Object.assign(task, { state: context.state, outcome: context.outcome, headSha: context.headSha });
      task.mergeCommitSha = context.state === 'merged' ? context.mergeCommitSha ?? null : null;
      const handoff = context.handoff ?? null;
      task.handoff = handoff?.id === task.handoff?.id ? task.handoff : handoff;
    } else if (command.action === 'acknowledge') {
      requireTeam(active(task) && task.owner === command.owner && task.workspaceId !== null
        && task.workspaceId === command.workspaceId, 'TEAM_WORKSPACE_MISMATCH');
      requireTeam(task.handoff?.id === command.handoff && context.handoff?.id === command.handoff,
        'TEAM_HANDOFF_STALE');
      task.handoff.status = 'acknowledged';
    } else throw new TeamError('TEAM_COMMAND_INVALID');
  }
  const referenced = new Set(tasks.flatMap(task => task.dependsOn));
  state.archivedTasks = state.archivedTasks.filter(task => referenced.has(task.id));
  return validateTeam(state);
}

export function teamSummary(input) {
  const state = validateTeam(input);
  const scopes = new Map(state.tasks.map(task => [task.id, compileScope(task.paths)]));
  const reservations = state.tasks.filter(active);
  return { ...state, coordinationOnly: true, mergeAuthority: 'github',
    tasks: state.tasks.map(task => ({ ...task,
      waitingFor: task.dependsOn.filter(id => teamDependency(state, id)?.state !== 'merged'),
      overlaps: reservations.filter(other => other.id !== task.id && compiledScopesOverlap(scopes.get(task.id), scopes.get(other.id))).map(other => other.id),
    })), limitation: 'Coordinates participating clients. Path separation cannot prove semantic independence. GitHub rules and fresh CI still control integration.' };
}
