import { CollectionError } from './portable.js';
export { CollectionError };
import { setTimeout as delay } from 'node:timers/promises';

const messages = Object.freeze({
  CONTRACT_PIN_INVALID: ['VERIFY_CONTRACT_PIN', 'The contract fingerprint differs. Confirm the canonical JSON fingerprint from the independent reviewer. A file checksum includes formatting and cannot replace it.'],
  RETURN_FOLDER_INVALID: ['CHECK_PRIVATE_FOLDER', 'No record was saved. Use the physical absolute path of an existing owner-only folder outside Git.'],
  RETURN_STORE_EMPTY: ['CHECK_FIRST_RETURN', 'No previous returns found. Confirm this is the right folder. For a first review use --ask-return --format text in a terminal.'],
  RETURN_ALREADY_RECORDED: ['READ_RETURN_RECEIPT', 'This revision was already returned. Use --last-return for the receipt. Compare again on a new revision.'],
  RETURN_CONFLICT: ['RECONCILE_RETURN', 'Different positions were already saved for this revision. Nothing changed. Use --last-return and reconcile the request with the reviewer.'],
  RETURN_POSITIONS_INVALID: ['CHECK_RETURN_POSITIONS', 'Nothing was saved. Enter the bracketed positions once each in increasing order within the displayed range, for example 1,3.'],
  RETURN_BUILD_REUSED: ['CHECK_BUILD_ID', 'A build ID was reused. No comparison was issued. Verify the new build and obtain fresh, independently pinned evidence.'],
  RETURN_TERMINAL_REQUIRED: ['USE_LOCAL_TERMINAL', 'No prompt opened. Use --return-store with --ask-return --format text in a local terminal without pipes or redirection.'],
  RETURN_STORE_INVALID: ['CHECK_RETURN_STORE', 'No decision was issued. Check the private return directory and the latest reviewed revision. After an interrupted save, repeat the same confirmed return before continuing.'],
  SOURCE_SCHEMA: ['REVIEW_EXPORT', 'No conclusion was issued. Check the local schema version, types and period boundaries.'],
  SOURCE_MAPPING: ['REVIEW_MAPPING', 'A column or mapping is inconsistent. No result was issued. Review the indicated field and export the affected rows again.'],
  SOURCE_CONFLICT: ['CHECK_SOURCE_ID', 'Conflicting records were rejected. Reconcile the source identifiers before exporting again.'],
  SOURCE_SEQUENCE: ['CHECK_PAGE', 'The export and independent page ledger disagree. Refresh both for the same period.'],
  LOCAL_ATTEMPT_UNKNOWN: ['CHECK_LOCAL_STATE', 'A previous local suggestion may be unfinished. No retry was issued. Inspect the local worker and use rules only.'],
  FACTORY_DELIVERY_UNKNOWN: ['INSPECT_ASSIGNED_CLIENT', 'The original client may have received this request. Keep its private intent file and inspect that client before taking action. No retry was issued.'],
  FACTORY_BINDING_INVALID: ['RECHECK_FACTORY_BINDING', 'The issue, assignment or evidence does not match the operator pins. Processing stopped. Have the repository owner refresh the trusted snapshot.'],
  FACTORY_PROOF_INVALID: ['RECHECK_FACTORY_PRODUCER', 'A receipt is invalid or bound to another subject. No conclusion was issued. Ask the evidence owner to verify its signer and subject.'],
  FACTORY_HELD: ['INSPECT_FACTORY_STATE', 'This task cannot be notified safely. No new notification was sent. Review the local factory report and original client.'],
  RUNTIME_CI_INVALID: ['CHECK_CACHED_CI', 'Saved CI is stale, inconsistent or missing trusted policy. Refresh the independently pinned context for every PR and required check within five minutes.'],
  REPLAY_INVALID: ['CHECK_REPLAY_INPUT', 'The offline replay is invalid. Use up to 20 distinct local PR cases and only the documented additional review rules.'],
  RUNTIME_SIGNATURE_INVALID: ['VERIFY_INVENTORY_PRODUCER', 'The signed inventory does not match the pinned producer, release or rules. No decision was made. Check the independent trust file and the signed deployment record.'],
  RUNTIME_SIGNATURE_EXPIRED: ['REFRESH_SIGNED_WINDOW', 'The inventory is stale or has an impossible timestamp. Collect a fresh signed observation from the deployment producer.'],
  REVIEW_BASELINE_INVALID: ['CHECK_DEPLOYED_REVISION', 'The deployed SHA matches the proposed head. Select the earlier deployed revision and its trace export.'],
  MONITOR_DEPLOYMENT_INVALID: ['CHECK_DEPLOYMENT', 'Deployment identity or evidence does not match. No action was taken. Check the local deployment inventory against the delivery and checks.'],
  MONITOR_WINDOW_INVALID: ['CHECK_WINDOW', 'Sample windows overlap, repeat or contain out-of-window observations. Re-export separate completed windows for this release.'],
  MONITOR_CORRECTION_INVALID: ['CHECK_CORRECTION', 'The correction does not match the original incident or is not a newer release. Verify its incident digest and deployment identity.'],
  LOCAL_USAGE: ['CHECK_OPTIONS', 'No inspection was made. Use either --remember or --since, never both. See check-local --help.'],
  LOCAL_BASE_UNAVAILABLE: ['CHECK_LOCAL_BASE', 'Cannot read the cached default branch. No review was issued. Confirm the trusted default. If it is trunk, add --default-ref refs/heads/trunk on every run.'],
  LOCAL_BASE_CONFLICT: ['CHECK_LOCAL_BASE', 'The explicit default differs from CHANGEPLANE_IMPACT_DEFAULT_REF. Confirm the trusted default before retrying.'],
  LOCAL_MEMORY_UNAVAILABLE: ['CHECK_LOCAL_MEMORY', 'Private comparison storage is unavailable. Review the entire branch without --remember. Check ownership, permissions and contents of ~/.changeplane-reviews before reuse.'],
  LOCAL_REVIEW_BUSY: ['CHECK_LOCAL_MEMORY', 'Another local review or an interrupted write blocked this update. Repeat without --remember for a full review.'],
  LOCAL_BRANCH_REQUIRED: ['SELECT_BRANCH', 'No branch for --remember. Check out the topic branch or omit --remember to review this commit.'],
  LOCAL_DIRECTORY_INVALID: ['CHECK_DIRECTORY', 'No Git checkout was found at that path. No files were assessed. Pass your project directory to check-local and check that Git is installed.'],
  LOCAL_PRIOR_FORMAT: ['CHECK_PRIOR_SHA', 'No comparison was made. Copy the full 40-character lowercase Head SHA from the previous report into --since.'],
  LOCAL_CI_INVALID: ['CHECK_EXPORT', 'No assessment was made. Supply an independent CI export with baseSha, headSha, observedMs, plannedPaths and checks. See docs/local-pr.md.'],
  LOCAL_POLICY_MISSING: ['CHECK_TRUSTED_POLICY', 'The cached default branch has no reviewed policy. Omit --ci to inspect paths only. See docs/local-pr.md.'],
  LOCAL_CI_EXPIRED: ['REFRESH_EXPORT', 'CI observation time is outside the last five minutes. No assessment was made. Export the current attempt again.'],
  LOCAL_REVISION_CHANGED: ['REFRESH_EXPORT', 'The saved base or head differs from Git. No result was reused. Run check-local without --ci to see the current revisions.'],
  LOCAL_PRIOR_INVALID: ['CHECK_PRIOR', 'The prior commit is unavailable, already in the base, or outside this PR. For a new PR or rebase, omit --since and use a fresh --ci file if needed.'],
  RETURN_REVISION_MISMATCH: ['CHECK_RECEIPT_REVISION', 'The last recorded return is for another revision. Nothing changed. Compare the new revision without --last-return or reopen the original evidence with fresh CI.'],
  IMPACT_GIT_UNAVAILABLE: ['CHECK_LOCAL_HISTORY', 'The local comparison is unavailable. Check both commit names, their shared history and the cached default branch. No fetch was attempted.'],
  IMPACT_BASE_UNTRUSTED: ['SELECT_TRUSTED_BASE', 'The chosen base is outside the local default branch history. Select a trusted first-parent revision for the comparison.'],
  IMPACT_EMPTY_DIFF: ['SELECT_CHANGED_HEAD', 'There are no committed changes since the common ancestor. Select the PR head containing your changes and confirm the cached default branch.'],
  IMPACT_CONFIG_INVALID: ['REVIEW_IMPACT_CONFIG', 'The trusted policy or impact map is invalid. Review .changeplane.json and changeplane/impact.json on the default branch.'],
  IMPACT_REPOSITORY_MISMATCH: ['CHECK_IMPACT_CHECKOUT', 'The local origin does not match the configured repository. Select its trusted checkout.'],
  OUTCOME_DELIVERY_INVALID: ['REFRESH_DELIVERY', 'The saved delivery is incomplete or mismatched. Obtain a fresh team delivery report and review its digest before comparing traces.'],
  OUTCOME_RULE_INVALID: ['CHECK_OUTCOME_RULES', 'Check the measurement limits and map each task and criterion once using the saved delivery report.'],
  OUTCOME_EFFECT_INVALID: ['REFRESH_EFFECTS', 'The result inventory is inconsistent or outside the selected scope. Re-export both periods for the same delivery and policy.'],
  WATCH_CLIENT_UNAVAILABLE: ['CONFIGURE_CODEX_CLIENT', 'Set CHANGEPLANE_CODEX_BIN to the absolute trusted Codex executable with queue support. Read-only onboard remains available.'],
  WATCH_DELIVERY_UNKNOWN: ['INSPECT_NATIVE_QUEUE', 'Delivery to the existing Codex task is uncertain. Inspect its native queue and stop the watcher before clearing the private watch record; no automatic retry was made.'],
  WATCH_STILL_ACTIVE: ['RESUME_EXISTING_WATCH', 'The current watch still has time remaining. Resume it without --renew; its original deadline and notification budget are retained.'],
  REVIEW_RETRY_REQUIRED: ['RETRY_REVIEW_EXPLICITLY', 'A prior review invocation stopped without a receipt. Investigate it, then use follow --run-review --retry-review to permit one bounded retry.'],
  REVIEW_RETRY_NOT_NEEDED: ['FOLLOW_CURRENT_REVIEW', 'The current report is complete or has findings to address. Follow that result; no additional model call was started.'],
  REVIEW_RETRY_EXHAUSTED: ['INSPECT_REVIEW_FAILURE', 'Two review invocations have already been started for this request. Investigate the failure before deliberately replacing the stopped private session. No additional model call was started.'],
  PERMISSION_DENIED: ['CHECK_READ_PERMISSIONS', 'Check read access to the selected repository.'],
  NOT_FOUND: ['CHECK_TARGET_AND_POLICY', 'Check the target and its trusted default-branch policy.'],
  RATE_LIMITED: ['WAIT_FOR_RATE_LIMIT', 'Wait for the provider rate limit before reassessing.'],
  PROVIDER_UNAVAILABLE: ['RETRY_ASSESSMENT', 'Retry when the provider is reachable.'],
  RESPONSE_INVALID: ['INSPECT_PROVIDER_RESPONSE', 'The provider returned an unsupported response.'],
  COLLECTION_LIMIT: ['NARROW_COLLECTION', 'Evidence exceeds the bounded collection limit.'],
  INPUT_INVALID: ['CHECK_INPUT', 'Check the documented input, target and policy.'],
  POLICY_INVALID: ['REVIEW_TRUSTED_POLICY', 'Review the configuration on the trusted default branch.'],
  COLLECTION_INCOMPLETE: ['REOBSERVE_REVISION', 'Some required evidence or target metadata is missing or ambiguous. Reassess after it is available.'],
  EVIDENCE_CHANGED: ['REOBSERVE_REVISION', 'The revision, policy or execution changed during collection. Reassess current state.'],
  WAIT_TIMEOUT: ['REASSESS_CURRENT_PR', 'The bounded wait ended without a settled assessment. Inspect the current PR again when CI progresses.'],
  COLLECTION_CANCELLED: ['REASSESS_WHEN_READY', 'Inspection was cancelled. No assessment was issued; inspect again when ready.'],
  SESSION_UNAVAILABLE: ['CHECK_PRIVATE_SESSION', 'Use an operator-owned private state directory (0700 on Unix). Inspect a corrupt or unsafe session before retrying; no saved result establishes current evidence.'],
  SESSION_BUSY: ['RESUME_EXISTING_SESSION', 'Another process holds this PR session. Resume it, or stop it before removing its stranded lock and retrying.'],
  REVIEW_RUNNER_UNAVAILABLE: ['CONFIGURE_REVIEW_JOB', 'Enable the isolated review runner and your model key in the operator environment, then retry follow --run-review. Read-only inspection remains available.'],
  REVIEW_DOCKER_UNAVAILABLE: ['START_LOCAL_DOCKER', 'The local Docker daemon is unavailable. Start Docker and retry; no model review was started.'],
  REVIEW_IMAGE_UNAVAILABLE: ['BUILD_REVIEW_IMAGE', 'The pinned local review image is missing or has the wrong source label. Build the documented image and configure its immutable ID. No model review was started.'],
  REVIEW_SOURCE_UNAVAILABLE: ['PREPARE_REVIEW_SOURCE', 'The local checkout lacks the requested Git objects or exceeds bounded source scope. Fetch the current PR and trusted default branch, or narrow the PR, then retry. No model review was started.'],
  REVIEW_EXECUTION_UNAVAILABLE: ['INSPECT_REVIEW_JOB', 'The isolated job did not return a bounded report. Check Docker resources and operator model access before a deliberate retry. No complete review was recorded.'],
});
export function unavailable(error) {
  const aliases = { POLICY_INVALID: 'POLICY_INVALID', GITLAB_OBSERVATION_INCOMPLETE: 'COLLECTION_INCOMPLETE',
    GITHUB_LIMIT: 'COLLECTION_INCOMPLETE', FILES_INCOMPLETE: 'COLLECTION_INCOMPLETE', RENAME_INCOMPLETE: 'COLLECTION_INCOMPLETE',
    JOB_AMBIGUOUS: 'COLLECTION_INCOMPLETE', WORKFLOW_AMBIGUOUS: 'COLLECTION_INCOMPLETE',
    EVIDENCE_CHANGED: 'EVIDENCE_CHANGED', FILES_CHANGED: 'EVIDENCE_CHANGED', REVISION_CHANGED: 'EVIDENCE_CHANGED' };
  const legacyCode = typeof error?.message === 'string' ? error.message.split(':', 1)[0] : '';
  const code = error instanceof CollectionError && Object.hasOwn(messages, error.code) ? error.code
    : Object.hasOwn(aliases, legacyCode) ? aliases[legacyCode] : 'INPUT_INVALID';
  const [nextAction, message] = messages[code];
  return { schemaVersion: 1, kind: 'changeplane.collection-outcome', decision: 'UNAVAILABLE',
    code, nextAction, message, ...(error instanceof CollectionError ? { provider: error.provider, status: error.status } : {}),
    authority: { advisory: true, guardPublished: false, repairAuthorized: false, mergeAuthorized: false } };
}

/** Fixed-origin GETs only; retries never imply a CI rerun or mutation permission. */
export function boundedReader({ provider, origin, prefix, headers = {}, fetchImpl = fetch,
  signal, sleep = ms => delay(ms, undefined, { signal }), now = Date.now }) {
  const started = now();
  let requests = 0;
  const fail = (code, status = null) => new CollectionError(code, { provider, status });
  const checkCancelled = () => { if (signal?.aborted) throw fail('COLLECTION_CANCELLED'); };
  const pause = async ms => {
    try { await sleep(ms); } catch (error) { checkCancelled(); throw error; }
    checkCancelled();
  };
  const read = async path => {
    checkCancelled();
    if (typeof path !== 'string' || /[\\\r\n#]/u.test(path)) throw fail('INPUT_INVALID');
    const url = new URL(path, origin);
    if (url.origin !== origin || url.username || url.password || !url.pathname.startsWith(prefix)
      || /(?:^|\/)\.\.(?:\/|$)/u.test(decodeURIComponent(url.pathname))) throw fail('INPUT_INVALID');
    for (let attempt = 0; attempt < 3; attempt++) {
      checkCancelled();
      const remaining = 60_000 - (now() - started);
      if (++requests > 200 || remaining <= 0) throw fail('COLLECTION_LIMIT');
      let response;
      const timeout = AbortSignal.timeout(Math.min(15_000, remaining));
      try { response = await fetchImpl(url.href, { method: 'GET', redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers }); }
      catch {
        checkCancelled();
        if (attempt < 2) { await pause(250 * (attempt + 1)); continue; }
        throw fail('PROVIDER_UNAVAILABLE');
      }
      if (signal?.aborted) { await response.body?.cancel(); checkCancelled(); }
      if (!response.ok) {
        const retryHeader = response.headers.get('retry-after');
        const rateLimited = response.status === 429 || (response.status === 403
          && (retryHeader != null || response.headers.get('x-ratelimit-remaining') === '0'));
        const transient = rateLimited || [502, 503, 504].includes(response.status);
        const reset = response.headers.get('x-ratelimit-reset');
        const delay = retryHeader == null ? rateLimited
          ? reset != null && /^\d+$/u.test(reset) ? Math.max(0, Number(reset) * 1000 - now()) : NaN
          : 250 * (attempt + 1)
          : /^\d+(?:\.\d+)?$/u.test(retryHeader) ? Number(retryHeader) * 1000 : Date.parse(retryHeader) - now();
        await response.body?.cancel();
        if (transient && attempt < 2 && Number.isFinite(delay) && delay >= 0 && delay <= 2000
          && now() - started + delay < 60_000) { await pause(delay); continue; }
        throw fail(rateLimited ? 'RATE_LIMITED' : [401, 403].includes(response.status) ? 'PERMISSION_DENIED'
          : response.status === 404 ? 'NOT_FOUND' : transient ? 'PROVIDER_UNAVAILABLE' : 'RESPONSE_INVALID', response.status);
      }
      const chunks = []; let size = 0;
      try {
        const stream = response.body.getReader();
        for (;;) {
          const { done, value } = await stream.read();
          if (signal?.aborted) { await stream.cancel(); checkCancelled(); }
          if (done) break;
          size += value.byteLength;
          if (size > 4_000_000) { await stream.cancel(); throw fail('COLLECTION_LIMIT'); }
          chunks.push(value);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (error) {
        checkCancelled();
        if (error instanceof CollectionError) throw error;
        throw fail('RESPONSE_INVALID');
      }
    }
  };
  read.budget = () => ({ requestsRemaining: Math.max(0, 200 - requests), millisecondsRemaining: Math.max(0, 60_000 - (now() - started)) });
  return read;
}
