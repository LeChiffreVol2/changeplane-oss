# Review saved checks and signed rollout evidence offline

A release can pass all saved CI checks and still fail an issue criterion. Use the local replay to see which changes need a closer look. After delivery, use a signed inventory to check who supplied the measurements and exactly which build they describe.

## Try the complete exercise

From the trusted source root or extracted bundle, run the following command with Node 22.18+ and Git. It uses temporary local files, disposable Ed25519 keys and a synthetic repository. It needs no GitHub token, Actions, database, external model or npm install.

```sh
node examples/factory-retry/signed-operations.mjs
```

The exercise uses a real asynchronous retry control and sensor with synthetic issue, CI, deployment, latency and traffic data. Each candidate window has 100 parent operations. Five report a caught TypeError. One marks failure and takes 250 ms. The other 99 take 5 ms. The error fraction is 1% overall and 5% with the flag on. The p95 stays at 5 ms. Every pair of overlapping retries also sends an extra request. The signed correction and the separate rollback drill exercise the original limits.

Supply a **new** directory to keep the files for inspection. These commands assume a POSIX shell in the runtime root. Investigation exits 1. The example trust file expires one hour after the last simulated observation.

```sh
node examples/factory-retry/signed-operations.mjs retry-case
CHANGEPLANE_IMPACT_CHECKOUT="$PWD/retry-case/checkout" node bin/changeplane.js policy-replay retry-case/replay --format text
export CHANGEPLANE_RUNTIME_TRUST_FILE="$PWD/retry-case/producer.json"
node bin/changeplane.js monitor retry-case/rollout --format text
node bin/changeplane.js incident retry-case/rollout --correction retry-case/fix --format text
node bin/changeplane.js rollback-drill retry-case/rollout --simulate --health retry-case/restored --format text
unset CHANGEPLANE_RUNTIME_TRUST_FILE
```

Keep the public key and trust file for a real deployment under independent operator control. Never adopt the exercise key or accept a policy bundled with untrusted evidence.

## Replay saved PRs before changing review policy

`changeplane policy-replay DIR` reads `DIR/cases.json` and the same [local checkout and cached default ref](runtime-signals.md#map-a-pr-locally) as the impact command. Use 1–20 distinct positive PR numbers. For the example below save the deployment export as `7.before.json` and the head export as `7.head.json` alongside the cases. Only use the exact full lowercase Git SHAs at the time of the review.

```json
{
  "schemaVersion": 1,
  "proposed": {
    "manualPaths": ["payments/**"],
    "manualOperations": ["search.retry"],
    "maxChangedFiles": 8,
    "maxDeployedP95Ms": 200,
    "maxDeployedErrorFraction": 0.01
  },
  "cases": [{
    "pullRequest": 7,
    "baseSha": "BASE_SHA",
    "headSha": "HEAD_SHA",
    "ci": {
      "baseSha": "BASE_SHA",
      "headSha": "HEAD_SHA",
      "currentHeadSha": "HEAD_SHA",
      "plannedPaths": ["src/retry.mjs"],
      "checks": [{
        "name": "Behavior",
        "source": "github-actions",
        "workflowPath": ".github/workflows/ci.yml",
        "headSha": "HEAD_SHA",
        "status": "completed",
        "conclusion": "success"
      }]
    },
    "runtime": {
      "service": "search",
      "environment": "local",
      "revision": "DEPLOYED_SHA",
      "hasCandidate": true
    }
  }]
}
```

Each case recomputes the committed diff and uses the policy and mapping at the selected trusted default-branch base. The shared evaluator checks the planned scope, evidence controls and exact check identities. Omit `ci` or `runtime` to show missing evidence. Set `hasCandidate` to false for deployed context alone. The replay routes these cases to manual review. An invalid snapshot, mismatched base or head, untrusted history or missing declared file stops the run. No Git fetch, PR comment or rerun occurs.

`STANDARD_REVIEW` and `MANUAL_REVIEW` both require a person. The proposed rules can add manual reviews only. The summary counts routing changes. Exit 0 means the simulation completed. An unchanged result never grants approval. The comparison is historical and does not certify live CI or activate a policy. Check how each decision compares with the original reviewer and the later rollout.

For a single [runtime review](runtime-operations.md#m3--review-a-pr-with-deployed-context), set `CHANGEPLANE_RUNTIME_REVIEW_CI_FILE` to an operator-controlled file containing just the `ci` object. The optional read-only MCP review tool requires an absolute path. A migration directory, common schema filename or migration suffix always requests a reversibility review. This filename heuristic misses migrations embedded in arbitrary application code. Review the actual schema, data and compatibility independently.

## Watch an SLO and a feature flag

Add the following fields to an existing [outcome check](runtime-signals.md#check-an-issue-against-runtime-evidence) or the `limits` of a reviewed impact operation. All three can be used together.

```json
{
  "latencySlo": { "percentile": 100, "maxMs": 200 },
  "flag": "fastRetry",
  "maxDirectCalls": { "operation": "search.request", "limit": 1 }
}
```

- Latency uses nearest rank. Choose 90, 95, 99 or 100. A value equal to the limit is allowed. A p100 counterexample is reported even for a sparse window. Coverage requires 20 observations per revision, or 100 for p99. Do not set both a p95 SLO and `maxP95Ms`.
- Flag comparisons use the parent span's boolean attribute `changeplane.flag.fastRetry`. ON and OFF come from the same service, environment, revision and window. Both groups need at least 20 samples. Missing assignments or dropped attributes leave gaps. Duplicate or malformed selected values reject the input. The comparison applies the ordinary relative error and p95 rules and the new exception rule below. Check for selection bias before attributing a regression to the flag. No flag is switched.
- An exception group is counted once per affected span. A class absent in the baseline that occurs in at least five spans and at least 5% of comparable candidate spans triggers investigation. Counts on spans without an error status remain visible. The reader only reports a fixed set of JavaScript exception names and groups other types as `Other`. This can combine unrelated errors. The group is an investigation lead.
- Direct child measurements join exact parent and child IDs in one trace. They expose errors under parents without error status and compare the linked children's p95, error rate and exception groups. Missing child links, sensor drops or dropped exception events preserve coverage gaps. Reports exclude raw IDs, bodies, stack traces, messages and arbitrary attributes. Keep source exports private.

The opt-in [Node sensor](runtime-signals.md#capture-selected-asynchronous-node-operations) supports the following calls inside an observed operation. Use only reviewed, low-cardinality operation names and flag keys.

```js
const sensor = createRuntimeSensor({ service, environment, revision, deployment });
await sensor.observe('search.retry', async () => {
  sensor.recordFlag('fastRetry', enabled);
  try {
    return await sensor.observe('search.request', request);
  } catch (error) {
    sensor.recordException(error);
    if (!fallbackAvailable) sensor.markFailed();
    return fallback();
  }
});
```

A rejected observed callback records its exception class and propagates the original failure. Call `recordException` explicitly inside a catch block when the caller handles the exception. `markFailed()` records a business failure even if the callback resolves. The sensor retains at most four events and four flag assignments per span. Instrumentation does not inspect function arguments, response objects or exception text. Drain to operator-controlled storage. Watch for capacity drops, out-of-window operations and incomplete traces.

## Require an independently signed deployment inventory

The [rollout directory layout](runtime-operations.md#m4--watch-local-rollout-windows) still applies. Unsigned snapshots remain available for local experiments and are labeled accordingly. To require signed inventory for `monitor`, `incident`, `rollback-drill` and the opt-in monitor and incident MCP tools, set `CHANGEPLANE_RUNTIME_TRUST_FILE` in the operator's process environment. Give an absolute path outside the evidence directories and writable checkouts. The model cannot supply this parameter. Keep the setting in the operator's launch configuration. Other commands, including PR replay, make no signed-deployment claim.

1. Use a separate trusted process to obtain the deployed Git commit, immutable artifact digest, deployment ID, generation, target and activation time. Confirm independently which artifact is serving requests. Configure the Node sensor with the corresponding `deployment` object. For other exporters, add three string resource attributes beside the existing service, version and environment — `changeplane.deployment.id`, `changeplane.deployment.generation` (decimal) and `changeplane.artifact.sha256`. Signed comparisons check these on every matching resource, including the baseline.
2. Pin a dedicated producer public key and the expected release in the operator's trust file. Use the Ed25519 public JWK's base64url `x` value. The example below shows the shape. Add `correction` or `restoration` to `subjects` only when the exact follow-up identity is known. Each uses the same shape as `rollout`.
3. The independent producer signs the reviewed record including the exact SHA-256 hashes of every export. Write the exports first. Atomically replace `deployment.json` last with the envelope below. The manifest must remain append-only within a follow session. A signed follow-up references the original signed incident digest. Use separate keys for deployment evidence and rollback approvals.
4. To preserve reviewed history across restarts, set the subject's `minimumWindows` to the independently confirmed window count and its optional `prefixDigest` to that same report's `binding.inventoryDigest`. Update both together in the trust file. A longer inventory must reproduce the pinned record when truncated to this count. A count alone cannot distinguish two histories of equal length. The reader never advances the pin itself.
5. On key revocation, stop the reader, replace the trusted key, increase the epoch, refresh the release pins and restart. A correction or restoration rechecks the incident inventory and its pins before returning measurements.

```json
{
  "schemaVersion": 1,
  "repositoryId": 7,
  "targetId": "retry",
  "service": "search",
  "environment": "local",
  "publicKey": "PUBLIC_JWK_X",
  "epoch": 1,
  "maxAgeSeconds": 3600,
  "subjects": {
    "rollout": {
      "deployment": {
        "id": "release-2",
        "generation": 2,
        "gitSha": "DELIVERY_BASE_SHA",
        "artifactSha256": "ARTIFACT_SHA256",
        "activatedAtMs": 1700000020000
      },
      "minimumWindows": 1
    }
  }
}
```

The envelope has exactly `{ record, issuedAtMs, signature }`. The record is the original inventory object. For the producer, use the pure `inventoryBytes` helper from [runtime-trust.js](../community/runtime-trust.js) with `{ role, epoch, issuedAtMs, rulesDigest, record }`. The role is `rollout`, `correction` or `restoration`. Compute `rulesDigest` with `fingerprint` from [monitor.js](../community/monitor.js) on the reviewed original checks object. Sign those bytes with Ed25519 outside the reader and encode the signature as unpadded base64url. The [synthetic producer](../examples/factory-retry/signed-operations.mjs) shows the interoperable encoding and file order. Its local key generation is solely for the exercise.

A valid signature covers a domain-separated representation of the decoded JSON. Freshness uses the last completed window, or activation before the first sample. `maxAgeSeconds` is 1–86400. Re-signing an old observation cannot extend its lifetime. The reader checks the expected role, key, scope, epoch, minimum window count, exact build, rule digest and sample hashes. An expired, swapped, unsigned or invalid record in strict mode fails closed. A signed envelope without a pin is rejected.

`provenance.producerVerified` confirms that the pinned key signed this local inventory. The authority fields remain false. Signatures cannot establish that the producer is truthful, that all traffic was sampled or that the deployment is still active. A valid older prefix can be replayed within the configured age and sequence limits. Keep the trust file, clock and producer independently controlled. No real deployment action is enabled.

## Before operational use

Run `node --test community/runtime-trust.test.js community/impact.test.js community/operations.test.js` on the intended host. Exercise a key rotation, stale generation, expired inventory, interrupted file publication, loss of sensor events and a rollback drill. Compare against known release records. Measure memory, latency, drops and alert quality at the intended workload. Keep the reader advisory until live qualification with the operator's own producer and service is complete.
