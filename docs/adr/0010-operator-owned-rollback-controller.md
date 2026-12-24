# Opt-in rollback through the operator's delivery system

Status — design selected 2026-12-10. The repository contains an executable preflight and a simulated CD contract. No hosted route, native provider adapter or deployment credential is installed.

## Operator decision

Only a repository owner can enable this capability through a reviewed default-branch policy. Scope an enrollment to the immutable repository ID, one CD target and one environment. Pin a protected policy revision, monotonically increasing epoch and an independent operator verification key. Disablement, a missing enrollment or the emergency halt stops new rollback requests. Revocation increments the epoch. Read policy and deployment inventory through trusted readers outside the proposing agent. GitHub continues to govern source review and merge.

For the first qualification the operator reviews the incident and signs one rollback grant after the evidence is available. The private signing key stays in the operator's existing secret manager or approval service. Reserve a distinct Ed25519 key and audience for this operation. A model, PR author, trace export, Slack alert, green CI result or branch label cannot issue that grant.

## What the operator approves

The signed, canonical JSON binds a unique 128-bit nonce, repository ID, environment, target, policy SHA and epoch. It also binds the current deployment generation and both deployment identities. Each identity includes a provider deployment ID, full Git SHA and immutable artifact SHA-256. Bind the digest of the verified incident evidence and a validity window of at most 15 minutes. A redeploy of identical source or a rebuilt artifact requires a new grant when the deployment identity changes.

The operator selects the previously verified healthy deployment from trusted CD history. Independently confirm that the exact artifact remains available and the rollback is compatible with the current schema, data migration and configuration. If the provider cannot establish compatibility, hold for manual recovery. Reject unknown fields, arbitrary URLs, shell commands, release names such as “latest”, cross-target grants and stale evidence.

## Execution and reconciliation

1. A trusted evidence reader authenticates its producer and matches a current incident to the exact deployed subject. It computes a digest of the immutable evidence record. Local OTLP summaries can help the operator investigate. An unsigned file alone cannot satisfy this input.
2. The controller reads the current trusted policy, current deployment, last verified healthy artifact and compatibility determination. It runs the signed preflight. Any mismatch produces a hold reason and leaves the running deployment in place.
3. An independently credentialed adapter obtains only the authority to roll back the selected target. At the actual deployment writer, a single durable operation must check halt, epoch, grant expiry, expected current generation and artifact, and consume the scoped nonce together with submission. The operation compares the grant digest on duplicate nonce use. A local lock and two sequential provider calls cannot fence another deployer.
4. An accepted request records its provider operation ID. An interrupted or uncertain response enters reconciliation. Query by the same scoped nonce and digest. If the result is unknown, stop for the operator. Never dispatch another command solely because a local timer expired.
5. Observe the resulting deployment from the CD system. Record the resulting generation, exact artifact, request ID and independently observed health window. Distinguish request accepted, artifact active, health recovered, health unknown and failed rollback. If a rollout is already in flight when the kill switch fires, show its native status and the operator's recovery path. A second rollback requires a separately reviewed grant.
6. Keep redacted receipts with the operator. Identifiers for repository, environment, releases and authorization remain inside the private scope. Public failures expose a request ID and an allowlisted reason. The controller has no source, issue-close, GitHub Check, approval or merge permission.

Provider admission requires an atomic conditional deployment operation or an equivalent documented single-writer mechanism that also fences every external deployment writer. Verify idempotency and durable lookup after connection loss, restart and restore. A provider lacking these guarantees can still supply read-only evidence for a human-operated rollback. Existing operator-owned CD storage and credentials avoid a new ChangePlane database or paid service.

## Qualification

The [local exercise](../runtime-operations.md) runs the same preflight against a synthetic incident and an in-memory writer. Use `node --test community/operations.test.js` for the command, evidence and reconciliation cases. Only the operator CLI exposes the drill. The drill's key, compatibility assumption and simulated clock are disposable and cannot enroll a production target.

Run `node --test business/server/rollback-intent.test.js`. The tests use ephemeral signing keys and simulate generation drift and lost replies. The preflight accepts only a grant eligible for the provider's own final check. Production qualification still requires a separate disposable target, measured recovery, proven signer and adapter isolation, kill-switch and concurrent-writer drills, and proof that an old writer cannot act after restore. No credential or paid resource is needed for the local design tests.
