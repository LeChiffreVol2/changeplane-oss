# Compare two rollout samples locally

For a complete local exercise from PR review through correction and a simulated rollback, see [runtime operations](runtime-operations.md). The [signed exercise](runtime-assurance.md) adds feature flags, latency targets, exception groups and producer verification.

Use this command when an operator has two OpenTelemetry OTLP/JSON trace exports for an instrumented service. It needs Node, the two files, their full Git revisions and an exact operation name. The comparison runs locally with no external API, subscription or model call.

```sh
changeplane rollout search production search.retry "$BASE_SHA" before.json "$HEAD_SHA" after.json
```

Each file contains a single OTLP export request with `resourceSpans`. Resources must identify the same selected `service.name` and `deployment.environment.name`, plus a `service.version` equal to the selected Git SHA for that file. The operation argument matches the span name exactly. Supply comparable traffic windows and sampling settings. File size is bounded at 4 MiB and each operation sample at 10,000 spans. The report includes aggregate counts, error fractions, nearest-rank latency percentiles, exception groups, revisions and a digest of the operator's selection. Raw attributes, exception messages and request data stay out of the report. The export files themselves remain under the operator's control.

At least 20 observations per revision are required. An increase of five percentage points in spans with error status, a p95 above 1.5 times baseline with at least 10 ms absolute growth, or a [new exception group](runtime-assurance.md#watch-an-slo-and-a-feature-flag) flags an investigation. These are initial engineering thresholds. Missing data, sampling bias and a different traffic mix limit the inference. The export's revision is a producer declaration. A GitHub merge, deployment identity or causal regression requires separate evidence. The command exits 0 when no threshold was crossed, 1 for investigation and 2 for inadequate or invalid input.

## Capture selected asynchronous Node operations

An application may explicitly wrap an asynchronous operation with the dependency-free local sensor. Use fixed operation names. The sensor records duration, parent span and error status in process memory. It never reads function arguments, results or exception text. A full buffer drops new observations and continues running the callback.

```js
import { createRuntimeSensor } from './community/runtime-sensor.js';

const sensor = createRuntimeSensor({ service: 'search', environment: 'production', revision: process.env.RELEASE_SHA });
const result = await sensor.observe('search.retry', performSearch);
const batch = sensor.drain();
// batch.export is OTLP/JSON. The operator controls local persistence and retention.
// batch.droppedOperations reports observations omitted since the previous drain.
```

## Read aggregates through a coding client

Configure the existing read-only stdio MCP server with the repository scope and `CHANGEPLANE_ENABLE_ROLLOUT=1`. Set `CHANGEPLANE_ROLLOUT_BASE_FILE` and `CHANGEPLANE_ROLLOUT_HEAD_FILE` to absolute operator-owned export files. Set `CHANGEPLANE_ROLLOUT_SERVICE`, `CHANGEPLANE_ROLLOUT_ENVIRONMENT`, `CHANGEPLANE_ROLLOUT_OPERATION`, `CHANGEPLANE_ROLLOUT_BASE_SHA` and `CHANGEPLANE_ROLLOUT_HEAD_SHA` to the same selectors as the CLI. Keep the exports outside checkouts writable by contributors. The resulting `changeplane_rollout({})` tool takes no file paths or selectors from the model. Enabling this tool lets the chosen client receive the aggregates.

The source format is documented in the [OpenTelemetry OTLP specification](https://opentelemetry.io/docs/specs/otlp/).

## Map a PR locally

Run the trusted ChangePlane CLI from a target checkout after committing your change. The first command uses only local Git and Node. It reads cached refs and committed files with no GitHub API, Actions job, fetch, model key or package install.

```sh
changeplane impact --git --format text
changeplane impact --git origin/main refs/pull/42/head
changeplane impact --git "$PRE_MERGE_BASE_SHA" "$PR_HEAD_SHA" --format text
```

From the ChangePlane source or extracted bundle, use `node bin/changeplane.js impact --git --format text`. Set `CHANGEPLANE_IMPACT_CHECKOUT` to point at another trusted checkout. Run `node --test community/impact.test.js` for offline exercises with disposable local repositories.

The default comparison uses the cached `origin/HEAD` and local `HEAD`. A checkout without that remote ref falls back to local `main`. For a different trusted default, the operator can set `CHANGEPLANE_IMPACT_DEFAULT_REF=refs/heads/trunk`. Choose this ref independently of the proposed changes. A cached pull ref must already exist. Branch names, full refs and full 40-character Git commit IDs work. For historical replay use the default branch tip at review time and the original PR head. The selected base must be the trusted tip or within the latest 10,000 commits of its first-parent history.

The diff starts at the unique merge base. The report binds the exact base, head, merge base, diff, policy and mapping. It includes both paths of a detected rename. Git can present a heavily edited move as a deletion and addition. Both paths still get checked. Uncommitted edits are outside this comparison. Verify the live PR revision independently when you need fresh GitHub evidence.

### Read the map

- `files`, `protectedFiles` and `criticalPaths` show the committed change and the paths needing attention. Protection uses the selected default-branch version of `.changeplane.json`, including `evidence.protectedPaths`. Built-in evidence protections also apply in a repository awaiting setup.
- `dependents` shows potential importers with a path back to the change through `via`. `suggestedTests` lists candidate tests for local inspection. Single-line relative JS/TS imports, re-exports, literal dynamic imports and `require` calls in the trusted base supply hints. Aliases, generated code, computed imports, new dependencies and unsupported languages need manual review. The scan can miss a connection or match text in a comment. It runs neither application code nor tests.
- `watch` suggests operations from reviewed rules and literal `sensor.observe('name', …)` calls in trusted JS/TS files. A matching importer can surface an operation even when the changed file itself has no direct mapping. `unmappedPaths` and `gaps` preserve missing evidence. Confirm source hints and conflicting mappings with the owner.

### Reuse a reviewed mapping

For stable names across languages, prepare `changeplane/impact.json` in a reviewed configuration PR. The comparison reads the version committed at the trusted base. The proposed PR cannot change its own map. This optional file uses exact repository paths or terminal `/**` rules.

```json
{
  "schemaVersion": 1,
  "criticalPaths": ["billing/**"],
  "operations": [
    { "name": "search.retry", "path": "src/retry.ts" },
    { "name": "search.request", "path": "src/request.ts" },
    { "name": "search.root", "path": "src/entry/**", "critical": true }
  ]
}
```

Choose static operation names safe to show to reviewers. Multiple distinct path rules for one name require disambiguation. Names can also be used as `operation` in [outcome checks](#check-an-issue-against-runtime-evidence) after delivery.

### Add an optional runtime sample

```sh
changeplane impact --git --traces search production "$DEPLOYED_SHA" production.json --format text
```

Use an OTLP/JSON export or the full local sensor drain. The selector fixes the service, environment and deployed revision independently of the PR head. The report shows aggregate calls, errors, known direct neighbors and missing samples. A critical observed caller also prompts review. Exact repository-relative `code.file.path` or legacy `code.filepath` attributes can identify changed files and importers even without a mapping. Unlisted operation names stay private. Absolute host paths and conflicting source attributes are ignored. A missing link leaves usage uncertain.

| Result | Exit | Meaning |
| --- | --- | --- |
| `MAPPED` | 0 | The selected paths have mappings. Inspect the suggested operations and tests. |
| `PARTIAL` | 1 | Resolve coverage gaps or collect matching samples. |
| `REVIEW_REQUIRED` | 1 | Ask the owner to review protected or critical changes, affected critical operations or ambiguous links. |
| `UNAVAILABLE` | 2 | Check the local revisions, configuration and input limits. |

These results are advisory and grant no approval, Guard, repair or merge authority. JSON includes full details. Text abbreviates long lists. The diff accepts up to 3,000 files. Each trusted configuration file is bounded to 64,000 bytes. The map supports 100 operation rules and 100 critical paths. The optional source scan is bounded to 50,000 tracked files, 500 dependent paths and 100 sensor names. The runtime reader keeps its 4 MiB and 10,000 selected span limits.

For opt-in read-only MCP, set `CHANGEPLANE_ENABLE_IMPACT=1`, `CHANGEPLANE_REPOSITORY=OWNER/REPO` and an absolute `CHANGEPLANE_IMPACT_CHECKOUT`. Its GitHub origin must match the configured repository. The operator can pin `CHANGEPLANE_IMPACT_BASE` and `CHANGEPLANE_IMPACT_HEAD`. For optional traces set `CHANGEPLANE_IMPACT_SERVICE`, `CHANGEPLANE_IMPACT_ENVIRONMENT`, `CHANGEPLANE_IMPACT_RUNTIME_SHA` and an absolute `CHANGEPLANE_IMPACT_TRACE_FILE` outside writable checkouts. The client calls `changeplane_impact({})` and receives repository-relative paths, operation labels, revisions and aggregate observations. Treat filenames as untrusted data.

## Investigate the impact of changed paths

```sh
changeplane impact search production "$DEPLOYED_SHA" production.json change.json
```

The operator supplies a local change description containing the proposed `headSha` (full Git SHA), `changedPaths` (an array of exact repository paths) and `operations` (an array of objects with a static `name` and source `path`). Include both sides of a rename. For the selected deployed revision the report counts spans, errors and direct caller/callee pairs among the mapped operations. It reports missing parents and the number of unmapped changed paths. Zero samples leave usage unknown. Source mapping and deployment identity are operator supplied. Only names selected by the operator are returned.

## Check an issue against runtime evidence

For retries that cross traces, an independent store snapshot, per-intent callback deadlines or webhook delivery identity, use [result inventories](result-inventories.md). This is a separate opt-in check format on the same outcome and signed monitor readers. The default trace contract below stays unchanged.

Run the synthetic retry case from the source or extracted bundle with Node. This exercises the local sensor and compares two implementations without a GitHub account.

```sh
node examples/factory-retry/outcome.mjs
```

The first run sends two successful requests per pair of clicks and flags the limit of one. The second uses the shared pending request. Each run covers 20 pairs. The issue and commit identifiers are synthetic. Timing comes from your machine.

For a real issue, use the [team operator](repository-lifecycle.md#verify-delivery-and-accept-the-result) to save the JSON report privately once all its PRs have merged. This first command reads GitHub. Keep these files in an operator-controlled directory outside writable checkouts.

```sh
changeplane team delivery OWNER/REPO 42 > delivery.json
```

Review the report and copy its `digest` into `checks.json`. Select the earlier full SHA and the static span names for this service. The candidate is always the report's `baseSha`, the default-branch revision observed at delivery. Confirm independently that it was deployed. An export for a different build will leave missing samples.

```json
{
  "deliveryDigest": "REPLACE_WITH_THE_DELIVERY_DIGEST",
  "service": "search",
  "environment": "production",
  "baseline": "REPLACE_WITH_THE_PREVIOUS_40_CHARACTER_GIT_SHA",
  "checks": [
    {
      "task": "web",
      "criterion": 0,
      "operation": "search.retry",
      "maxDirectCalls": { "operation": "search.request", "limit": 1 }
    },
    {
      "task": "api",
      "criterion": 0,
      "operation": "search.lookup",
      "maxErrorFraction": 0.01,
      "maxP95Ms": 250
    }
  ]
}
```

Use one check per mapped task and zero-based criterion. Choose at least one limit meaningful to that criterion. The example values are illustrative. Direct-call checks suit flows where each parent should have at least one selected child in the same service and trace. A missing child leaves a coverage gap. A single parent over its positive integer limit warrants investigation. Error fraction (0–1) and p95 (positive milliseconds) limits apply after 20 candidate spans. The ordinary relative rollout thresholds above also apply. Equality with an absolute limit is allowed.

```sh
changeplane outcome delivery.json checks.json before.json after.json --format text
```

The four local inputs are limited to 4 MiB each. Use OTLP exports with at most 10,000 selected spans per revision across all operations. The full Node sensor drain object also works and preserves `droppedOperations`. A positive drop count marks coverage incomplete. Plain exports lack this counter. Use comparable windows and verify sampling independently.

| Result | Exit | Next action |
| --- | --- | --- |
| `INVESTIGATE` | 1 | Reproduce the flagged behavior for the linked task. Other gaps remain visible. |
| `INCOMPLETE` | 2 | Review unmapped criteria or collect more evidence for the selected revisions. |
| `NO_SIGNAL_OBSERVED` | 0 | Check the actual user behavior and review fresh delivery evidence before acceptance. |
| `UNAVAILABLE` | 2 | Correct invalid input or refresh a mismatched delivery and recheck the mapping. |

Omit `--format text` for structured JSON. To share the same evidence through the read-only MCP server, set `CHANGEPLANE_REPOSITORY`, `CHANGEPLANE_ENABLE_OUTCOME=1` and absolute paths in `CHANGEPLANE_OUTCOME_DELIVERY_FILE`, `CHANGEPLANE_OUTCOME_CHECKS_FILE`, `CHANGEPLANE_OUTCOME_BEFORE_FILE` and `CHANGEPLANE_OUTCOME_AFTER_FILE`. The client calls `changeplane_outcome({})`. It receives identifiers, operator-selected labels, limits and aggregates. Keep sensitive values out of labels.

The digest checks consistency of a local snapshot. Files are unauthenticated. Multiple PRs may contribute to an observation. Establishing a causal link, verifying the deployed revision and accepting delivery require separate evidence. The command performs no external reads or writes.
