# Check the result of a retried operation

Run the synthetic exercise in a trusted checkout or extracted community package with Node 22.18 or later.

```sh
node examples/factory-retry/effect-exercise.mjs
```

The [exercise](../examples/factory-retry/effect-exercise.mjs) uses a virtual clock and separate [intent, worker and destination records](../examples/factory-retry/effect-fixtures.mjs). It checks CLI and read-only MCP results, signed inventories and invalid inputs. Its JSON includes each expected and actual decision, per-criterion counts, 100 independent fault injections and their 100 repaired controls. Each focal case includes background traffic to meet the sample floor. The benchmark reports elapsed time in milliseconds and the peak resident size of the whole exercise process in KiB. The examples never contact a provider.

## Inspect a single delivery

Use a fresh, acceptance-ready issue delivery and the operator's reviewed rules. The evaluator rejects unmerged tasks, stale delivery digests and inconsistent PR revisions. For work in progress, use the existing read-only team status and PR views. A local outcome cannot certify current repository state.

```sh
node bin/changeplane.js outcome delivery.json checks.json before.json after.json --format text
```

Omit the format option for JSON. The existing [outcome MCP configuration](runtime-signals.md#check-an-issue-against-runtime-evidence) selects four absolute paths. The tool accepts no file, key or policy arguments. Both readers report the same task, zero-based criterion, PR, head and merge revision. Coverage counts criteria with complete observations on both revisions, including criteria with violations. A scope with one measured criterion out of four stays at 1/4. Review the remaining gaps independently. Mapping a criterion to a PR does not establish causation.

To create a private example on disk, choose a new directory outside source control. This example produces evidence for a race on the first write.

```sh
umask 077
dir="$(mktemp -d)"
node --input-type=module - "$dir" <<'JS'
import { fixture, writeFiles } from './examples/factory-retry/effect-fixtures.mjs';
writeFiles(process.argv[2], fixture('C', { stream: 1, fault: 'duplicate' }));
JS
node bin/changeplane.js outcome "$dir/delivery.json" "$dir/checks.json" "$dir/before.json" "$dir/after.json" --format text
```

The example returns exit 1. Use the following decisions when reading the report.

| Decision | Exit | Meaning |
| --- | ---: | --- |
| NO_SIGNAL_OBSERVED | 0 | Full declared coverage with no observed violation on the candidate. Human review is still required. |
| INVESTIGATE | 1 | At least one specific candidate violation, even with sparse traffic. Check gaps too. |
| INCOMPLETE | 2 | A missing source, incomplete period, drop, unfinished intent, insufficient sample or missing criterion prevents a normal result. |
| UNAVAILABLE | 2 | Malformed, conflicting, excessive, unsigned where required or out-of-scope evidence was rejected. CLI errors go to stderr. |

## Configure the trusted policy

Use one evidence format per plan. To turn this feature off, remove `effectPolicy`, restore the original OTLP checks and supply the matching OTLP exports. Refresh signed inventory and rule digests after changing any policy. Mixing effect and span rules is rejected. No receipts are inferred from existing traces.

```js
const plan = {
  deliveryDigest: delivery.digest, service, environment, baseline: baselineSha,
  effectPolicy: { trust: 'local', targetId, baseline: beforePeriod, candidate: afterPeriod },
  checks: [
    { task: 'worker', criterion: 0, operation: 'run', effect: { kind: 'cardinality', limit: 1, scopes } },
    { task: 'worker', criterion: 1, operation: 'run', effect: { kind: 'duration', maxMs: 1000, scopes } },
    { task: 'notify', criterion: 0, operation: 'dispatch', effect: { kind: 'identity', scopes: endpointScopes } }
  ]
};
```

Periods have integer UTC epoch milliseconds `startMs` inclusive and `endMs` exclusive. They are finite, in the past and non-overlapping. The baseline ends before or at candidate start. Use safe public labels beginning with a letter for each operation, followed by letters, digits, dots, underscores or hyphens, up to 80 characters. Each operation has one scope allowlist and at most one instance of each rule. Identify separate experiments such as stored replay and concurrent first delivery by their own operations.

- **cardinality** requires at least one distinct destination object and at most `limit` per intent. Use 1 for a child job, schedule occurrence, saved message or final CRM row. Re-reading a row does not increase cardinality. A complete zero is a violation. Absence in an incomplete inventory cannot prove zero.
- **duration** checks the interval between the first valid callback and the terminal transition for each intent. Only delays strictly above `maxMs` trigger the signal. Supply comparable timestamps from one clock. A reversed interval invalidates the input.
- **identity** requires each independently identified event to use one delivery identity across attempts and forbids sharing it with another event inside the same scope and operation. A receiver-confirmed missing field is a violation. A missing receipt or missing event link is a gap.

## Produce the two evidence files

The operator must instrument or export the authoritative intent registry, attempt history and independent destination inventory. A successful HTTP response, SQL write log, provider ACK or send count cannot substitute for destination state. For sync workloads emit the final snapshot after all writers settle. For concurrent delivery tests use a controlled read barrier before releasing both writers. No production connector, database or polling service is installed.

The [producer helper](../community/effects.js) derives opaque 64-character lowercase hexadecimal identifiers with HMAC-SHA-256. Supply a private random key of at least 32 bytes outside ChangePlane. Namespace identifiers by repository, service, environment, revision and collection period. Keep them stable across adjacent slices of the same period. For scope tokens include the repository, service, environment, collection pair, tenant, account, channel, inbox and destination as applicable. Use separate purposes for intent, attempt, trace, observation, destination object and delivery tokens. The original event identity must be independent of the delivery identity being tested. A recurring schedule needs an occurrence identity. Never join using message text or timing proximity.

```js
import { effectToken } from './community/effects.js';
import { fingerprint } from './community/monitor.js';

const scope = effectToken(key, 'scope', ...scopeParts);
const intent = effectToken(key, 'intent', ...periodParts, occurrence);
const binding = {
  repositoryId: delivery.repositoryId, issue: delivery.issue, deliveryDigest: delivery.digest,
  issueRevision: delivery.issueRevision, planDigest: delivery.planDigest, policySha: delivery.policySha,
  rulesDigest: fingerprint(plan), service: plan.service, environment: plan.environment,
  baseline: plan.baseline, candidate: delivery.baseSha, targetId: plan.effectPolicy.targetId,
  revision: delivery.baseSha
};
const sample = { schemaVersion: 1, binding, windows: [
  { startMs, endMs, closed: true, dropped: 0, streams: [
    { operation: 'run', intents, attempts, observations }
  ] }
] };
```

For the baseline use `revision: plan.baseline`. Supply every selected operation in each slice, including explicit empty inventories for slices with no activity. Use `null` for a missing source. A present source has exactly `{ complete, count, rows }`. The producer declares the independent expected number of unique evidence rows in that source and slice. Count unique pairs of scope and evidence ID before transport. Omitted rows give a coverage gap. An excess of unique rows or conflicting copies is invalid. Set `closed` only when the period has ended and report any known sensor loss in the nonnegative integer `dropped`.

Every row carries `scope`, `id` and integer `atMs` in the enclosing slice. The row ID is stable within its operation, scope and source. The following columns are the only additional fields.

| Source | Additional fields | Meaning |
| --- | --- | --- |
| intents | none | The row ID is the intended action, even if no effect was created. |
| attempts | intent, trace, ack | Opaque original intent and trace tokens plus a Boolean ACK. Use a null intent if the link was lost. |
| observations | kind=result, intent, value | An independent destination object token in value. |
| observations | kind=callback or terminal, intent | A valid callback or the terminal transition specified by the observer. |
| observations | kind=receipt, attempt, value | A receiver observation linked to an attempt. Use a null value only when absence of the field was verified. |
| observations | kind=end, intent | The producer confirms finality after all related events, including for a confirmed zero. |

The evaluator discards exact repeats, sorts time slices, joins across contiguous slices and checks all events against intent and closure times. It rejects conflicting intervals and incompatible source fields. Incomplete windows and orphan records remain visible. A known violation can coexist with a gap. Baseline violations are reported separately.

## Require a signed producer

Set `effectPolicy.trust` to `signed` before computing the rules digest. Use the existing [signed inventory flow](runtime-operations.md) with `CHANGEPLANE_RUNTIME_TRUST_FILE` pointing outside the inventory directory. Run `node bin/changeplane.js monitor DIR --format text` or the opt-in `changeplane_monitor({})` with the operator's pinned monitor directory and repository. The saved checks, before file and numbered candidate files must match the signed manifest. Each signed file contains one window matching its descriptor exactly. Add `binding.deployment` with the full matching baseline or candidate deployment descriptor. Both its artifact and generation are checked. Pin minimum windows and the accepted prefix when available.

The monitor checks the complete bounded candidate prefix on each read. Earlier files are constituents of one observation. Only the last window carries the aggregate findings and coverage. An unfinished prefix cannot return a clean decision. A signed issue verification can consume this monitor evidence. The signature authenticates the producer inventory only. Actual deployment, traffic, data completeness and acceptance require separate evidence. The four-file reader rejects signed plans, and the monitor rejects unsigned effect plans. Corrections and restorations need a newly bound plan and delivery. Rollback drills hold on these advisory checks. No finding triggers publication, repair, retry, approval, merge, rollback or issue closure.

## Bounds and disposal

Use up to 40 checks, 64 scopes per operation, 24 slices per period and 10,000 input rows per period across all sources, including repeats. At least 20 unique intended actions per operation per period are required for complete coverage. The file limit is 4 MiB. The combined numbered candidate files also have a 4 MiB limit. No matching index persists after a read. The CLI and MCP return counts, policy labels, rule limits, revision references, signals and gaps. Keep secrets, message bodies, user identifiers and raw provider IDs out of all files and labels. Store operator exports locally with restricted permissions. Remove the files and retire collection keys under the operator's retention policy after review. The exercise uses disposable keys and removes temporary evidence on normal exit.
