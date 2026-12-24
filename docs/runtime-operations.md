# Review a change and follow its release locally

For saved CI evidence, historical policy replay, exception groups, flag comparisons and opt-in signed inventories, follow the [signed offline exercise](runtime-assurance.md).

Run the offline exercise from the source root or an extracted community bundle with Node 22.18+ and Git. It creates a temporary Git repository, runs the retry sensor, exercises all four stages, then removes its temporary files.

```sh
node examples/factory-retry/operations.mjs
```

Two overlapping clicks produce two successful requests in the proposed version. The exercise reports one alert across two rollout windows, prepares a handoff for the web team and checks the correction against the original limits. The rollback drill uses the original incident as a separate scenario. Git commits and observed call counts come from the exercise. Issue, PR, owner, deployment, timestamp, duration and traffic data are synthetic.

To keep the inputs for inspection, supply a new directory. The following commands work from the same runtime root. Exit 1 is expected for the first three findings.

```sh
node examples/factory-retry/operations.mjs retry-case
export CHANGEPLANE_IMPACT_CHECKOUT="$PWD/retry-case/checkout"
BASE=$(git -C "$CHANGEPLANE_IMPACT_CHECKOUT" rev-parse main)
node bin/changeplane.js runtime-review search local "$BASE" retry-case/rollout/before.json --candidate retry-case/rollout/1.json --format text
node bin/changeplane.js monitor retry-case/rollout --format text
node bin/changeplane.js incident retry-case/rollout --format text
node bin/changeplane.js incident retry-case/rollout --correction retry-case/fix --format text
node bin/changeplane.js rollback-drill retry-case/rollout --simulate --format text
node bin/changeplane.js rollback-drill retry-case/rollout --simulate --health retry-case/restored --format text
unset CHANGEPLANE_IMPACT_CHECKOUT
```

The commands read local files and cached Git objects. They use no GitHub requests or Actions, hosted service, external model, third-party dependency or provider credential. A separate initial [team delivery](repository-lifecycle.md#verify-delivery-and-accept-the-result) read for a real issue uses GitHub API requests. Reuse its private snapshot for local experiments. Recheck live state separately before human acceptance. Keep trusted runtime, policies and operator files outside PR-writable directories. No command publishes a Check, repairs source, approves work, merges a PR or deploys an artifact.

## M3 · Review a PR with deployed context

```sh
changeplane runtime-review SERVICE ENVIRONMENT DEPLOYED_SHA before.json [BASE [HEAD]] [--candidate head.json]
```

The [impact map](runtime-signals.md#map-a-pr-locally) selects operations, candidate tests, dependents and protected files from local Git. The deployed revision is independent of the selected Git base and must differ from the PR head. Use comparable OTLP/JSON samples for the same service and environment. An optional head sample must identify the exact PR head through `service.version`. A mismatched revision leaves a coverage gap.

For an explicit behavior limit, add `limits` to a reviewed operation in `changeplane/impact.json` on the trusted default branch. Use the same absolute limits as [issue outcome](runtime-signals.md#check-an-issue-against-runtime-evidence). The example requires at most one request per retry.

```json
{
  "schemaVersion": 1,
  "operations": [
    {
      "name": "search.retry",
      "path": "src/retry.mjs",
      "limits": { "maxDirectCalls": { "operation": "search.request", "limit": 1 } }
    }
  ]
}
```

The review shows direct callers, critical neighbors, p95, error counts, existing limit violations and separate findings on the proposed revision. An ambiguous mapping requires owner review and suppresses that rule's absolute limits. Relative thresholds still apply when both samples are present. A single duplicate can warrant investigation. The default p95 and error checks need 20 samples per applicable revision. See [other percentiles and flags](runtime-assurance.md#watch-an-slo-and-a-feature-flag) for their coverage rules. Baseline-only context cannot establish what happened on a PR head. This local calculation is separate from the BYOK model review and Guard.

## M4 · Watch local rollout windows

```sh
changeplane monitor DIR
changeplane monitor DIR --follow 300
```

Use one operator-controlled directory per rollout. The reusable exercise creates a complete example. These files are required.

| File | Source |
| --- | --- |
| `delivery.json` | Saved issue delivery with all linked PRs merged and its digest intact |
| `checks.json` | Reviewed [outcome limits](runtime-signals.md#check-an-issue-against-runtime-evidence) bound to that digest, up to 40 checks |
| `before.json` | Baseline OTLP export or full sensor drain |
| `1.json`, `2.json`, … | One immutable OTLP export or drain per completed window in order |
| `deployment.json` | Operator inventory, written last by atomic replacement in the same directory |

Prepare the inventory independently of the trace producer, using the target's delivery records. The example uses placeholders for full lowercase 40-character Git SHAs and 64-character SHA-256 digests. For trace hashes use the exact bytes on disk, including any trailing newline. Use the digest of the actual immutable deployed artifact for each `artifactSha256`.

```json
{
  "schemaVersion": 1,
  "repositoryId": 7,
  "service": "search",
  "environment": "local",
  "targetId": "retry",
  "deliveryDigest": "DELIVERY_DIGEST",
  "owners": { "web": "web-team" },
  "baseline": {
    "id": "release-1", "generation": 1, "gitSha": "BASELINE_SHA",
    "artifactSha256": "FIRST_ARTIFACT_HASH", "activatedAtMs": 1700000000000
  },
  "candidate": {
    "id": "release-2", "generation": 2, "gitSha": "DELIVERY_BASE_SHA",
    "artifactSha256": "SECOND_ARTIFACT_HASH", "activatedAtMs": 1700000020000
  },
  "before": { "startMs": 1700000001000, "endMs": 1700000011000, "sha256": "BEFORE_FILE_HASH" },
  "windows": [
    { "startMs": 1700000021000, "endMs": 1700000031000, "trafficPercent": 10, "sha256": "FIRST_WINDOW_HASH" },
    { "startMs": 1700000031000, "endMs": 1700000041000, "trafficPercent": 100, "sha256": "SECOND_WINDOW_HASH" }
  ]
}
```

The baseline SHA must match the checks. The candidate SHA must match the delivery's default-branch revision. Both deployments require different IDs, revisions and artifact digests, with increasing positive generations and activation times. A same-source redeploy needs separate investigation. Owner aliases are optional and operator supplied. Use short non-sensitive labels for aliases, target and deployment IDs.

Timestamps are integer Unix milliseconds. Each selected span must start and end within its window, from the inclusive start to the exclusive end. Windows must already have ended, follow activation and never overlap. The baseline window must finish before or at candidate activation. Input limits are 4 MiB per file, 10,000 selected spans per export and 24 candidate windows. Use non-overlapping exports with comparable instrumentation and sampling. The monitor does not infer traffic between windows.

Start with an empty `windows` array to wait for samples. Append descriptors in order and publish each new numbered file before replacing the inventory. Follow mode runs for 1–3600 seconds. It watches directory events, falling back to local file metadata checks if native watching is unavailable. It reuses measured windows, refuses rewritten history and rechecks inputs at timeout. Each update emits a complete JSON line with `newAlerts` for that session. A restart replays local history. Consumers persisting notifications across sessions should deduplicate by deployment, window, criterion and signal.

Repeated violations across consecutive windows generate one alert per task, criterion and signal. A quiet later sample leaves earlier signals visible. Partial latest traffic, sparse observations, drops and unmapped criteria prevent a clear comparison. File hashes and deployment metadata provide consistency checks. They cannot authenticate the producer, establish rollout completeness or prove the cause of a regression.

Use [signed inventories](runtime-assurance.md#require-an-independently-signed-deployment-inventory) to verify the producer key and pin previously observed windows. Confirm active traffic separately.

## M5 · Hand off an incident and recheck a correction

```sh
changeplane incident DIR
changeplane incident DIR --correction FIX_DIR
```

Each flagged criterion produces one handoff with the original PR, head, merge revision, owner alias if supplied, observed limits, counts and reproduction steps. Check the assignment and scope before sharing it. The operator decides whether to open a correction task. The command runs no agent and never grants write authority.

For a separately observed correction, keep the original directory intact and put the new numbered samples and a new `deployment.json` in `FIX_DIR`. Reuse the same scope fields `schemaVersion`, `repositoryId`, `service`, `environment` and `targetId`. Add precisely these fields.

| Field | Meaning |
| --- | --- |
| `incidentDigest` | Digest returned by the original incident command |
| `pullRequest`, `headSha` | Distinct correction PR and its exact head |
| `candidate` | New deployment record with a later generation and activation at or after the last original window ends |
| `windows` | Completed samples of the separately deployed correction, in the same format |

The original baseline, delivery and limits stay pinned. A changed incident needs a new review. A correction with missing coverage stays incomplete. New or persistent signals remain visible. A clean comparison means the selected problem was absent from those samples. Verify PR ancestry and delivery independently. Other PRs or unrelated commits may contribute to a release.

## M6 · Rehearse rollback

```sh
changeplane rollback-drill DIR --simulate [--health HEALTH_DIR]
```

This explicit operator command runs an in-memory scenario for the latest window. It holds if the current window has no signal, coverage is incomplete or the baseline violates a limit. It simulates operator enrollment, compatibility, a previously healthy baseline, an ephemeral Ed25519 signing key and a clock one second after the observed window. It exercises the [signed preflight](adr/0010-operator-owned-rollback-controller.md), halt, generation change and lookup after a lost reply. The simulated writer reserves one generation and rejects conflicting nonces or competing requests. No grant or key is exported. A simulated active artifact reports `HEALTH_UNKNOWN` until separately measured. The tests cover recovered, failed and uncertain health.

To rehearse health verification, supply a separate directory of numbered observations and a `deployment.json` containing the five scope fields, `incidentDigest`, `candidate` and `windows`. Use the original baseline ID, SHA and artifact digest, the incident generation plus one, and a new activation time at least three seconds after the incident window ends. This models the clock and activation delay of this drill. The exercise's `restored` directory shows a complete example. The same limits apply to the later samples. Full coverage without signals produces simulated `HEALTH_RECOVERED`. Missing coverage leaves health unknown. Any observed violation reports `ROLLBACK_FAILED` and ends the exercise without a second request.

The simulator has no persistent state, real enrollment, live incident feed, external writer fencing or provider transport. Its result cannot authorize an actual rollback. Provider integration and live qualification remain separate work.

## Results and client access

| Exit | Decisions |
| --- | --- |
| 0 | `NO_SIGNAL_OBSERVED`, `NO_INCIDENT_OBSERVED`, `CORRECTION_OBSERVED`, `DRILL_COMPLETED`, `REPLAYED` |
| 1 | `CONTEXT_ONLY`, `REVIEW_REQUIRED`, `INVESTIGATE`, `HANDOFF_READY`, `SIGNALS_REMAIN`, `HOLD`, `DRILL_FAILED` |
| 2 | `INCOMPLETE`, `AWAITING_SAMPLES`, `UNAVAILABLE` or invalid input |

Use `--format text` for a human summary. For opt-in read-only stdio MCP set `CHANGEPLANE_REPOSITORY=OWNER/REPO` and choose individual tools below. Each accepts only `{}`. The client can see revision identifiers, trusted labels, paths, task and owner aliases and aggregate observations. Treat filenames and samples as untrusted. No rollback tool is registered.

| Tool | Operator configuration |
| --- | --- |
| `changeplane_runtime_review` | `CHANGEPLANE_ENABLE_RUNTIME_REVIEW=1` and the [impact checkout and trace settings](runtime-signals.md#add-an-optional-runtime-sample). Optional absolute `CHANGEPLANE_RUNTIME_REVIEW_CANDIDATE_FILE` and `CHANGEPLANE_RUNTIME_REVIEW_CI_FILE`. |
| `changeplane_monitor` | `CHANGEPLANE_ENABLE_MONITOR=1` and absolute `CHANGEPLANE_MONITOR_DIR`. Each call reads one snapshot. |
| `changeplane_incident` | `CHANGEPLANE_ENABLE_INCIDENT=1` and absolute `CHANGEPLANE_MONITOR_DIR`. Optional absolute `CHANGEPLANE_CORRECTION_DIR`. |
