# Inspect one issue through its PRs and a release

Use the local reader to identify who needs to act when CI, merge records, deployment data and user-visible behavior disagree. The command reads a pinned snapshot of one issue with 1–20 tasks. It never polls GitHub, downloads a commit, starts a model, updates the repository, changes a flag or calls a deployment provider. The separate notification option remains limited to the two-task case and can contact an existing local Codex client. For a shorter exercise or a fresh GitHub read, see [automated verification](automated-verification.md).

## Run the exercise

To interrupt and resume an actual on-device model session on a supported Mac, use the [local agent trial](factory-native.md). The exercise below uses simulated client events and also covers post-merge evidence.

Use Node 22.18+ and Git from the trusted checkout or an extracted community bundle.

```sh
node examples/factory-retry/factory.mjs
```

To inspect the intermediate files, supply a new directory in a private location. The example below uses a POSIX shell. Start in the runtime root.

```sh
root="$(mktemp -d)/retry"
node examples/factory-retry/factory.mjs "$root"
CHANGEPLANE_FACTORY_TRUST_FILE="$root/operator.json" \
CHANGEPLANE_RUNTIME_TRUST_FILE="$root/runtime.json" \
CHANGEPLANE_STATE_DIR="$root/state" \
CHANGEPLANE_IMPACT_CHECKOUT="$root/checkout" \
node bin/changeplane.js factory "$root/evidence" --format text
```

Expect **HELD** and exit 1. The owner has not accepted the delivery. Omit `--format text` for JSON. Exit 0 means the evidence can be reviewed. Exit 2 means invalid or unavailable evidence. No exit status grants approval. The example records expire in one hour. Generate a new exercise to repeat it later.

The [producer example](../examples/factory-retry/factory.mjs) creates real Git objects, two PR branches and a later correction branch in temporary storage. It exercises the existing team transitions and CI evaluator. The [independent scenario](../examples/factory-retry/holdout.mjs) rejects a broken implementation and checks the combined fixture after a rejection and another click. The alternate fast path then duplicates a request even with successful responses. The original signal stays visible after the correction.

PR numbers, authorizations, client receipts, CI, clock windows, traffic and deployments are synthetic. The example signs records with disposable keys in a single process. Only built-in fixture sources run. The scenario subprocess is a demonstration for these trusted inputs. Run arbitrary code in a separate isolated job with no reader credentials, private evidence or signing keys. Never reuse the example keys, notification destination or pin files.

## Supply a real snapshot

Begin with the [operator workflow](repository-lifecycle.md) and an existing accepted plan. The reader expects local exports prepared by the operator. A repository export, client event bridge, independent verifier and provider adapters are separate responsibilities. No credentials are needed by the reader. Keep the trusted ChangePlane installation independent of the checkout under inspection.

| Input | Contents and owner |
| --- | --- |
| `CHANGEPLANE_IMPACT_CHECKOUT` | Absolute root of a trusted local Git checkout with the matching GitHub origin and complete history. Select the cached default branch with `CHANGEPLANE_IMPACT_DEFAULT_REF` if needed. |
| `CHANGEPLANE_FACTORY_TRUST_FILE` | Absolute operator-owned JSON file outside the checkout and evidence directory. Never let an agent, PR, exporter or snapshot update its own pins. |
| `CHANGEPLANE_STATE_DIR` | Pre-existing absolute private directory, mode 0700 on Unix, outside the evidence and checkout. Use the same durable directory across restarts. |
| `CHANGEPLANE_RUNTIME_TRUST_FILE` | Separate absolute [signed inventory policy](runtime-assurance.md#require-an-independently-signed-deployment-inventory) for rollout and correction samples. |
| `DIR/case.json` | Operator-assembled repository observation described below. The command checks its canonical digest against the external pin before and after evaluation. |
| `DIR/rollout` and optional `DIR/fix` | [Signed deployment, delivery, checks and numbered OTLP inputs](runtime-operations.md). The original incident stays immutable. |

Use the example directory as a field-level reference. Derive every trusted value independently. A snapshot hash checks consistency. Its authenticity depends on the operator's collection and pinning process.

1. Preserve the accepted team export as `team`, including the plan, original task scopes, owners, workspace IDs, branches, generations and PR references. The reader reports missing workspaces and unbound PRs before attempting any notification. Each task needs a distinct PR, workspace and thread destination on the same client. Scopes must be pairwise disjoint. All tasks use the accepted base. Hash assignments in normalized plan order (ascending task ID). The reader does not infer missing assignments or resurrect archived tasks. The release exercise below still uses two PRs.
2. Add `schemaVersion` 1, `repository`, `issue`, `observedAtMs`, `defaultSha` and `access`. Record `current` only after rechecking access and current issue, policy, PR and branch state. Values `unknown`, `revoked` and `rate_limited` hold the run. Follow the provider retry interval. Save exact head check arrays under `ci[taskId]` using the [saved check format](runtime-assurance.md#replay-saved-prs-before-changing-review-policy). The reader recomputes changed paths and reads the policy from the trusted base. A test merge or merge group does not count as an individual PR head.
3. Keep `started[taskId]` and `client[taskId]` receipts from a trusted runner as described below. Retain the original request across updates. When both PRs merge, add `delivery` from the trusted team delivery command. The reader requires the exact merged PR heads as fast-forward commits or second parents of ordinary merges on the cached default history. Squash and rebase merges, missing commits and changed controls need separate reconciliation.
4. Add `release` as independent records arrive. Set `rollout` to true when a complete signed rollout directory exists. A correction has `incidentDigest`, `pullRequest`, `owner`, `headSha`, `mergeCommitSha`, `checks`, `release` and `rollout` in `correction`. It requires a different PR and fresh ancestry from the original delivery. The two supported tips are the exact delivery base and the corrective merge. A later unrelated tip requires fresh evidence.
5. Pin `schemaVersion` 1, positive `epoch`, `maxAgeSeconds` from 1 to 86400, `planDigest`, a per-task `threads` map of existing UUIDs, `assignmentDigest` over the sorted array of [assignment objects](../community/factory-client.js), and the SHA-256 `scenarioDigest` of the separately reviewed test. Add `keys` for the five roles below, `rulesDigest` over the original checks, `runtimeTrustDigest` over the independent runtime policy, then `snapshotDigest` over the approved case. Use [fingerprint](../community/monitor.js) on decoded JSON for all canonical digests. Replace the snapshot atomically and publish its reviewed pin last. Protect the clock, keys and directories from rollback and unauthorized writes.

## Distinguish notification, acknowledgement and execution

The read-only command never dispatches a notice. For a separately authorized diagnosis of a failed PR, the operator can enable `allowNotify: true` in the pin, configure the [trusted existing Codex executable](agent-continuation.md#notify-the-existing-codex-task), then run `changeplane factory DIR --notify TASK`. It requires a matching started receipt, open task, pending exact-head handoff and a diagnosable failed check with no other scope or evidence failures. The fixed message contains a request ID and asks for a fresh check. This optional client action can consume the client's own quota. Keep it disabled for offline work. Do not run a second watcher for that task.

- The reader exclusively creates and flushes an intent file before invoking the native queue. A second marker records successful queue submission. One intent is allowed per repository, issue identity and task in the same state directory. No timer grants another writer.
- A crash or uncertain response leaves the request reserved. Read the original client and recover a signed acknowledgement. Never delete an intent to retry blindly. A missing or damaged state directory, changed thread, changed policy or revoked key requires manual reconciliation. Independent machines do not share a lock.
- A native queue result means only queued. The runner attests `started`, `acknowledged` and `executed` separately. The reader correlates receipts by the request digest, checks ordering by signed timestamps and acknowledgement digest, and confirms the result only when its SHA equals the current descendant. The reader accepts identical duplicate receipts. A moved branch by itself does not prove execution.
- The native Codex queue command supplies no signed execution receipt. Without an independently integrated runner the evidence remains missing. This implementation does not start a new agent or expose a notification or acceptance tool over MCP.

## Producer contract

Each role has a dedicated Ed25519 public JWK `x` encoded as unpadded base64url. Use a different key for the runtime producer. The producer signs [factoryBytes(role, record)](../community/factory-proof.js) outside the reader. Supply `{record, signature}` using an unpadded base64url signature. Records contain `subject` and Unix milliseconds `atMs`. The reference producer shows each exact subject. Protect role separation operationally. Different keys alone do not demonstrate separate operators.

| Role | Subject and contents |
| --- | --- |
| client | Start binds the issue, epoch, plan, assignment, thread digest and original head. The acknowledgement and execution add the stored request ID and failed head to the subject. Execution includes `ackDigest` and `resultSha`. |
| build | The release subject binds epoch, repository ID, plan and delivery digests, combined Git SHA, artifact SHA-256 and incident digest or null. |
| verifier | Release subject plus scenario digest. Ordered `results` list every task and zero-based criterion with an explicit boolean `met`. A missing result cannot count. |
| deployment | Release subject plus exact deployment object, service, environment and target. Match an independent deployment log to the signed inventory. |
| traffic | Deployment subject plus inventory and rules digests. Align every reported `startMs`, `endMs` and `trafficPercent` with the independent window log. A partial final exposure cannot show a clean full rollout. |

## Interpret the report

After a corrective merge, keep the original `delivery` unchanged for the incident. Supply a fresh `currentDelivery` from the trusted team delivery command at the corrective revision and the corresponding current team export. Only a matching complete operator receipt for that exact delivery can show current human acceptance. This does not attest to production health.

Read `merged`, `deployed`, `observedOutcome` and `humanAcceptance` separately. A false flag means the reader has not established that fact. Compare each release's scenario and sampled outcome. A new signal may warrant investigation even with missing traffic evidence. Check `trafficObserved`, gaps, owner and the next action. A clean sample cannot prove causality. A receipt on the earlier revision stays historical after a correction. Use the existing trusted operator commands for acceptance and separate issue closure. Maintenance suggestions remain local and include stable IDs for deduplication.

Run `node --test community/factory.test.js` for the interruption, changed-head, receipt, role and recovery cases. See the [comparison and live qualification criteria in Thai](research/factory-evidence-th.md).
