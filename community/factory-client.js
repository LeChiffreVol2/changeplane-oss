import { closeSync, constants, fsyncSync, lstatSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fingerprint } from './monitor.js';
import { readBoundedJson } from './rollout.js';
import { CollectionError } from './transport.js';
import { digest, exact, positive, requireCase, same, sha, verifyProof } from './factory-proof.js';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
export function assignment(task, thread) {
  requireCase(uuid(thread) && uuid(task.workspaceId) && positive(task.pullRequest) && sha(task.headSha)
    && task.branch && typeof task.owner === 'string' && /^[a-zA-Z0-9._-]{1,80}$/u.test(task.owner)
    && sha(task.policySha) && sha(task.baseSha) && task.generation > 0);
  return { task: task.id, scope: fingerprint(task.paths), workspaceId: task.workspaceId, generation: task.generation,
    owner: task.owner, branch: task.branch, threadDigest: fingerprint(thread), pullRequest: task.pullRequest, policySha: task.policySha };
}

// Exclusive, non-expiring intent before any external effect. A partial file,
// interrupted process or ambiguous queue response cannot trigger a resend.
function persist(path, directory, value) {
  try {
    const fd = openSync(path, 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); }
    finally { closeSync(fd); }
    if (process.platform !== 'win32') {
      const parent = openSync(directory, constants.O_RDONLY);
      try { fsyncSync(parent); } finally { closeSync(parent); }
    }
  } catch (error) {
    throw new CollectionError(error.code === 'EEXIST' ? 'SESSION_BUSY' : 'SESSION_UNAVAILABLE');
  }
}

function saved(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  requireCase(stat.isFile() && stat.size < 8192 && (process.platform === 'win32' || !(stat.mode & 0o077)), 'SESSION_UNAVAILABLE');
  const item = readBoundedJson(path, { noFollow: true });
  requireCase(item && typeof item === 'object', 'SESSION_UNAVAILABLE');
  return item;
}

export function clientProgress({ stateDirectory, pin, snapshot, plan, task, git, ci }) {
  const { repositoryId } = snapshot.team;
  const binding = { repositoryId, issueId: plan.issueId, issue: plan.issue, planDigest: plan.digest, epoch: pin.epoch,
    ...assignment(task, pin.threads[task.id]) };
  const started = snapshot.started?.[task.id];
  if (started) {
    const run = verifyProof(pin, 'client', started, binding);
    requireCase(exact(run, ['subject', 'atMs', 'event', 'headSha']) && run.event === 'started'
      && run.atMs <= snapshot.observedAtMs && sha(run.headSha)
      && git(['merge-base', '--is-ancestor', run.headSha, task.headSha], { missing: true }) !== null, 'FACTORY_PROOF_INVALID');
  }
  const slot = join(stateDirectory, 'factory-' + fingerprint([repositoryId, plan.issueId, task.id]));
  const intent = saved(slot + '.intent'), queued = saved(slot + '.queued');
  const receipts = snapshot.client?.[task.id] ?? [];
  requireCase(Array.isArray(receipts) && receipts.length <= 8);
  const result = { startConfirmed: Boolean(started), queueStatus: 'NONE', queued: false, acknowledged: false, executed: false, descendantObserved: false,
    agentExecutionConfirmed: false, status: 'NO_REQUEST' };
  if (!intent) {
    requireCase(!queued && !receipts.length);
    const handoff = task.handoff;
    const actionable = started && handoff?.status === 'pending' && handoff.headSha === task.headSha
      && handoff.baseSha === snapshot.defaultSha && task.policySha === snapshot.defaultSha
      && ci.reasons.length > 0 && ci.reasons.every(reason => reason === 'EVIDENCE_DIAGNOSIS_REQUIRED')
      && ['blocked', 'review'].includes(task.state);
    if (!actionable) return { result };
    result.status = 'DIAGNOSIS_REQUESTED';
    return { result, dispatch: async (notify, recheck) => {
      const request = { binding, startDigest: fingerprint(started.record), headSha: task.headSha, handoffId: handoff.id, evidence: ci.inputDigest,
        atMs: Date.now(), nonce: randomUUID() };
      const requestId = fingerprint(request);
      recheck();
      persist(slot + '.intent', stateDirectory, request);
      recheck();
      const message = 'ChangePlane diagnosis requested for https://github.com/' + snapshot.repository + '/pull/' + task.pullRequest
        + '. Head ' + task.headSha + '. Request ' + requestId + '. Recheck the current assignment, scope, PR and evidence.'
        + ' Continue only in the already assigned workspace. Stop if any binding has changed. This notice grants no write, approval, repair or merge authority.';
      try { await notify({ thread: pin.threads[task.id], message }); }
      catch { throw new CollectionError('FACTORY_DELIVERY_UNKNOWN'); }
      persist(slot + '.queued', stateDirectory, { requestId });
    } };
  }
  const requestId = fingerprint(intent);
  requireCase(exact(intent, ['binding', 'startDigest', 'headSha', 'handoffId', 'evidence', 'atMs', 'nonce'])
    && started && intent.startDigest === fingerprint(started.record) && started.record.atMs <= intent.atMs
    && same(intent.binding, binding) && sha(intent.headSha) && digest(intent.handoffId) && digest(intent.evidence)
    && uuid(intent.nonce) && positive(intent.atMs) && intent.atMs <= Date.now()
    && (!queued || exact(queued, ['requestId']) && queued.requestId === requestId));
  const subject = { requestId, ...binding, headSha: intent.headSha };
  const events = new Map();
  for (const proof of receipts) {
    const record = verifyProof(pin, 'client', proof, subject);
    const { event } = record;
    requireCase(['acknowledged', 'executed'].includes(event) && record.atMs >= intent.atMs
      && record.atMs <= snapshot.observedAtMs && (!events.has(event) || same(events.get(event), record)), 'FACTORY_PROOF_INVALID');
    events.set(event, record);
  }
  const ack = events.get('acknowledged'), execution = events.get('executed');
  if (ack) requireCase(exact(ack, ['subject', 'atMs', 'event']), 'FACTORY_PROOF_INVALID');
  if (execution) requireCase(ack && exact(execution, ['subject', 'atMs', 'event', 'ackDigest', 'resultSha'])
    && execution.atMs >= ack.atMs && execution.ackDigest === fingerprint(ack) && sha(execution.resultSha), 'FACTORY_PROOF_INVALID');
  const moved = task.headSha !== intent.headSha;
  const descendant = moved && git(['merge-base', '--is-ancestor', intent.headSha, task.headSha], { missing: true }) !== null;
  const confirmed = Boolean(execution && execution.resultSha === task.headSha && descendant);
  return { result: { startConfirmed: true, requestId, originalHead: intent.headSha, requestEvidenceDigest: intent.evidence,
    queueStatus: queued ? 'QUEUED' : 'UNKNOWN',
    queued: Boolean(queued), acknowledged: Boolean(ack),
    executed: Boolean(execution), descendantObserved: descendant, agentExecutionConfirmed: confirmed,
    status: moved && !descendant ? 'HISTORY_CHANGED' : confirmed ? 'EXECUTION_MATCHED'
      : execution ? 'RESULT_UNMATCHED' : ack ? 'ACKNOWLEDGED' : queued ? 'QUEUED' : 'DELIVERY_UNKNOWN' } };
}
