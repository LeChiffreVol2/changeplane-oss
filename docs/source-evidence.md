# Check one issue from local exports

**[Check your own branch offline](local-pr.md)** from a separate trusted checkout. If your trusted default is trunk, add `--default-ref refs/heads/trunk` every time. For a one-off check use `node bin/changeplane.js check-local "../my-project" --format text`. Without CI expect exit 1. To compare fixes, add `--remember` from the first review on macOS or Linux. Repeat on a new branch with fresh evidence.

Select **Compare both runs** on the [Open Source page](https://changeplane-oss.vercel.app/), then run `node examples/verify-retry.mjs` in your checkout to evaluate the same synthetic records locally. A reply alone cannot verify the number of saved orders. The page displays saved results and takes no input. Human acceptance and merge remain separate.

For your own data, use the local CLI below. Review column names and independent totals. Use only sanitized task labels, role names, repository aliases, criterion text and opaque identifiers. Remove customer text and credentials at source.

## Offline CLI

From a trusted checkout or extracted package with Node 22.18+, run the full source exercise without installing dependencies.

```sh
node examples/factory-retry/evidence-run.mjs
```

To create separate synthetic inputs, including a portable browser.json fixture, use a fresh directory.

```sh
umask 077
root=$(mktemp -d)
node examples/factory-retry/evidence-run.mjs --example "$root/input"
mkdir -m 700 "$root/private"
node bin/changeplane.js import-evidence "$root/input" --export "$root/private" --format text
```

Expect exit 1 for a duplicate. A corrected result returns 0 when sufficiently observed. Missing evidence and invalid input both exit 2 with distinct decisions. Omit --export for memory-only evaluation. To reproduce the same normalized digest across runs, create a separate random 32-byte local file with mode 0600 outside the source directory and point CHANGEPLANE_IMPORT_SECRET at it. Never include it in an export. Without this setting the key is ephemeral. The key pseudonymizes events. It cannot authenticate the producer.

## Check a capture without exporting it

For a local decision with no saved snapshot, use the independent SHA-256 pin of the reviewed contract. Before **each** check confirm current PR heads, required CI, merge ancestry and trusted policy outside this importer.

```sh
node bin/changeplane.js import-evidence "$root/input" --summary --pin "$contractHash" --format text
```

In Node 22.18+, trusted collectors can call `inspectSource(input, contractHash)` from `community/effects.js` synchronously. Pass plain decoded JSON from the bounded reader, never objects with getters or executable hooks. Use `readSource` from `community/evidence-cli.js` for untrusted directory contents. The CLI reads the directory twice and checks that the contents still agree. Keep it immutable while reading. A pin covers the reviewed contract. It cannot establish freshness or prove the origin of a capture.

Each call checks all rows from scratch and discards the temporary joins. The report includes goals, counters, gaps, signals and exact revisions. It has kind `changeplane.local-observation` and no row identifiers, normalized evidence digest, receipt or export. Use the regular HMAC-based import when you need private evidence files, pairing, comparison of normalized digests or independent replay. Use the signed monitor for signed sources. Never substitute a summary for acceptance or merge evidence.

## Reduce setup and repeat work

```sh
node bin/changeplane.js import-evidence "$root/input" --suggest-mapping --format text
node bin/changeplane.js import-evidence "$root/input" --review --format text
node bin/changeplane.js import-evidence "$root/input" --refresh "$next" --pin "$contractHash" --format text
```

- **Suggest** works from pages.json and any referenced source files without a contract. It scans all available rows for consistent, recognized column names. It exposes only known aliases and field diagnostics. Missing sources, collisions, unknown names and schema changes need manual review. Even an exact suggestion returns REVIEW_REQUIRED (exit 1). Check semantics and millisecond units, then bind the mapping in the reviewed contract. No file is changed. Existing page and ledger pins must still match.
- **Review** orders flagged criteria before incomplete and observed ones. Each item retains the PR, head, merge, role, criterion, signal and gap codes, and a next step. Inspect the entire list even after finding the first problem. An owner is a role. Missing owners default to Repository owner. The command never contacts anyone.

  Use `--review --format text` for a single brief. Each group shares a PR, owner role, exact head and merge. Bracketed numbers reference the original check positions, starting at 1. Identical next steps are printed once with every relevant position. The JSON `review.routes` lists zero-based indexes into `checks` and the subset with findings or gaps. An item with both still counts once for attention. A covered criterion can have a confirmed problem. The original evidence and human review remain required.
- **Refresh** compares two captures of one contract. Set `next` to another redacted directory and `contractHash` to the independently reviewed SHA-256 fingerprint. Never take the pin solely from an untrusted export. The decision is for the second capture. Check the previous decision, changed summaries and evidence digests as well. An unchanged summary can hide a change in individual records. Each capture undergoes a full independent outcome check and file reread. An invalid second capture returns UNAVAILABLE, even after a clean first result. Use a fresh session after any revision, deployment, mapping or rule change. Pairing and export are separate commands. On a matching refresh, NEW_FINDING identifies a newly flagged or incomplete item and UPDATED_FINDING means its summary changed while it still needs attention. RECHECK means an earlier signal or gap is no longer observed. Confirm it independently. COUNTS_CHANGED denotes other changes to a clear summary. A missing change label gives no assurance about individual records.
- The Node module `community/effects.js` exposes `localSession(secret)` for trusted long-running collectors. Use a fresh private 32-byte Uint8Array per session. Call `await session.read(input, contractHash)` sequentially with bounded JSON captures and `session.close()` in a finally block. Validate the current heads, trusted policy and required CI externally **before each call**. Stop and discard the session on failure. Keep the returned private packet local. Use displayEvidence to present its bounded summary. Shared normalized windows are immutable. The importer retains only the previous generation in memory and does not persist a cache. It checks every page and ledger boundary, reuses unchanged conversions, recomputes measurements for changed periods and always rebuilds the decision. No signed-monitor, Guard, repair, acceptance or merge authority is available through this path.

## Version 1

- contract.json contains the reviewed, redacted delivery, a local trust mode, two ordered periods in Unix milliseconds, the field mapping and checks. Pin the issue, plan, head and merge commits, task criteria and policy in the delivery. The importer keeps only bound delivery fields in private snapshots and drops provider metadata such as receipt and nextAction. Tasks may contain task, state, pullRequest, headSha, mergeCommitSha, acceptanceCriteria and an optional role (Service owner, Release owner or Repository owner). Remove extra context at source before binding. Treat each scope as a four-element tuple of tenant, account, channel and destination. An intent ID identifies a distinct occurrence within that scope and operation. Never join by time or message content.
- pages.json declares the boundaries and case-sensitive stream names. Use the literal value `file` for any of the three out-of-line sources. For page number i and stream j, both zero-based, supply `i-j-intents.jsonl`, `i-j-attempts.jsonl` and `i-j-observations.json` (a snapshot array). Inline exports use JSONL strings and the same array. Null or an absent referenced file means missing. Empty and independently confirmed means zero rows.
- The mapping lists **only** column aliases. No expressions. seq is a 1-based integer within page, operation and source. lane is a scope alias, id a source record identifier, at an integer millisecond within the half-open page. Attempts reference intent and trace and have a Boolean ack. Observations have kind, link and value. A receipt links to an attempt and carries its delivery ID or null. A result links to an intent and carries the durable object identity. Callback, terminal and end link to an intent and require null values. End closes each occurrence after the final observed event. See [the source generator](../community/evidence-samples.js) for an executable schema.
- ledger.json comes from a separate producer control boundary. Capture counts **before** exporting pages for each period, operation and source. Never derive these from the received extract. The page and control repeat the contract hash, revision, build, artifact and generation. Use fingerprint from community/evidence.js over the reviewed contract. Refresh all bindings when changing it. Always reconcile against an independent source of truth. Local hashes detect mixing and cannot establish that the controls are truthful. Missing pages, absent controls, partial traffic and open intervals prevent a clean conclusion. Compare evidenceDigest and counters across exports for the same contract. Keep distinct revision histories.
- The import accepts up to 4 MiB including inline representation and 10,000 raw rows across both periods, at most 24 windows per period, 40 criteria and 64 scopes per operation. Fixed filenames only. Use private real directories, no links. Keep source files immutable during inspection.

The private output uses a digest directory. A partial stage is never selected. It contains normalized delivery, checks, before and after files for [outcome and read-only MCP](result-inventories.md). Pin the reviewed delivery externally. Keep task metadata sanitized, including in private copies. With `--pair SECOND_SOURCE` use two different targets of one delivery. The printed manifest pin works with [local-verify](local-verification.md). Use monitor with independently pinned trust for signed data. The importer cannot sign data or downgrade a signed plan.

To stop, close the panel or omit the import command. Remove only the generated digest directories you own and interrupted .pending- directories after checking no writer is running. Retire keys according to local retention policy. Keep original exports separate. Existing outcome, monitor and MCP configurations need no migration.
## Start with the outcome

To isolate a webhook retry, run `node bin/changeplane.js import-evidence --example webhook --format text`. Check for `DELIVERY_ID_CHANGED`, then compare the corrected sample and the missing-records case. Substitute `callback` or `sync` for the other focused exercises. Each uses synthetic CI for the same revision. The [example directory](README.md#reproduce-a-failure-offline) links to public reproductions.

Run `node bin/changeplane.js import-evidence --example --format text` in a trusted checkout. The command runs seven synthetic cases in memory and exits zero when the exercise runs successfully. For an individual decision use the source commands above. Check `import-evidence --help` first on older releases.

| Question | Evidence to collect | Check |
| --- | --- | --- |
| Did a retry save two orders? | One request ID across attempts and final store rows | cardinality with limit 1 |
| Did the webhook change identity? | Attempt IDs and independent receiver receipts | identity |
| Did the worker finish on time? | First callback, terminal transition and final closure | duration in milliseconds |
| Did sync merge unrelated messages? | Intent IDs and final objects within each account | cardinality with uniqueResult |
| Did all participating accounts get enough traffic? | Scope inventory and independent counts on both revisions | minPerScope |

Each real source needs an independent control for every period, operation and source. A missing result with a closed and complete inventory differs from a missing inventory. Recheck every outstanding gap even when a violation is visible. Use integer JSON literals for IDs represented as numbers, times, positions and counts. Decimal and exponent forms are rejected on file import. If using the in-memory API, use `parseSourceData` on JSON bytes decoded as strict UTF-8 before passing the result to the evaluator. Precision lost by a third-party decoder cannot be recovered.

## Optional constraints

Set these on a reviewed check in the contract, or on the corresponding `effect` object for a normalized plan. A changed rule requires new pins and fresh producer evidence. The original cardinality rule still allows two independent updates to the same object. Choose the stricter rule only for a workflow where each original request owns a distinct result.

```json
{
  "operation": "orders", "task": "checkout", "criterion": 0,
  "kind": "cardinality", "limit": 1,
  "constraints": { "minPerScope": 10, "uniqueResult": true, "requireAttempt": true }
}
```

- `uniqueResult` applies to cardinality only. A result reused by distinct intents in one scope and operation flags both. Repeated reads for one intent and matching IDs in different accounts remain separate.
- `minPerScope` requires 1–10,000 distinct intents in **each** listed scope in **each** period. The overall minimum of 20 per operation still applies, as do the combined row and byte limits. A silent scope blocks full coverage.
- `requireAttempt` marks a gap if an intent has no linked attempt. A successful acknowledgement alone still cannot confirm the result.
- Omit a constraint to disable it. Set boolean options to true when enabled. Unknown options and empty constraint objects stop evaluation. Keep the trusted policy external to the writing agent.

## Verify saved PR context alongside the outcome

```sh
node bin/changeplane.js import-evidence "$root/input" --summary --pin "$contractHash" \
  --context "$state" "$stateSha256" --format text
```

The operator supplies a separately controlled file up to 1 MiB and its independently recorded SHA-256 of the exact bytes. The contract pin is the existing canonical contract fingerprint. Never obtain either trusted value from the artifact under review. Keep the clock synchronized. A missing required file, stale head, skipped job, inconsistent policy revision or altered pin stops this combined check. Do not rerun without the context to clear a hold.

Build the following object in a trusted collector from the default branch policy and fresh repository evidence. `plannedPaths` must come from accepted scope. Use one entry for every distinct PR, including unmapped tasks. For each entry the collector must verify ancestry against Git before setting `ancestorOf`. Use the [saved PR example](../examples/community/satisfied.json) for the snapshot fields. Supply the trusted policy once at the top level. No repository names or credentials are needed.

```js
const context = {
  version: 1, observedMs, contractHash, repositoryId, baseSha, policySha, policy,
  pulls: [{
    number, mergeCommitSha, ancestorOf: baseSha,
    snapshot: { schemaVersion: 1, baseSha: prBaseSha, headSha, currentHeadSha, files, plannedPaths, checks }
  }]
};
```

The file must be observed after the selected period closes, at most five minutes ago. Both sources are read twice. The importer compares the exact bytes of each consumed source file, including optional files that were initially absent. Keep the export in a stable, trusted directory until the check finishes. Even a formatting-only change during the check requires a fresh run. ChangePlane runs the PR evaluator against each supplied snapshot and returns the prioritized evidence only when every PR meets policy. The operator attests the inputs. No online lookup, authentication, independent Git ancestry proof or human acceptance follows from a digest. This mode is local and advisory. Use the separate signed monitor when signed trust is required.
### Triage before reading the full report

The first review line groups all flagged positions and all positions missing evidence, in the original one-based check order. A position may appear in both lists. Match each bracketed number to the full PR entry. The first PR and role indicate where to begin. On refresh, recheck the listed positions even if the earlier signal is absent. Always review the remaining criteria and bindings. The JSON review.focus object exposes these positions and the first affected PR when present.
### Review an issue returned for more changes

Try it with Node 22.18+ from a trusted checkout. No package installation, network, account, history folder or preparation is needed.

```sh
node bin/changeplane.js import-evidence --example returns --format text
```

The exercise runs in memory with three synthetic revisions, two PRs per revision, four criteria and simulated CI. The first reviewer returned [1]. The second revision lacked evidence for [2], [3] and [4]. All four criteria have evidence in the third revision, but [1] has a duplicate again. Follow the first flagged position to its PR and next action. Exit 0 means the exercise ran. No requests were sent or saved.

Use the existing local summary with a separately pinned CI context. Each review still checks all current criteria. A private history shows the sequence for each position across builds, including newly flagged positions outside the last request. The same criterion can have a signal and a gap. A repeated flag refers to a criterion, not necessarily the same defect. A gap in between does not prove a previous fix worked.

For live work have the trusted collector supply these four inputs. The example above and the single-revision `--example` export cannot supply trusted history or a live CI context.

| Shell variable | Independent input |
| --- | --- |
| `source` | Path to the redacted export directory with contract, pages and independent counts |
| `contractHash` | Fingerprint of the separately reviewed contract using `await fingerprint(contract)` from `community/evidence.js`. This hashes canonical JSON. Hashing the file directly includes whitespace and key order. |
| `state` | Path to the [trusted CI context](#verify-saved-pr-context-alongside-the-outcome) for this revision, including every PR |
| `stateSha256` | SHA-256 of the exact CI file bytes, including any final newline, supplied separately from that file |

For a trusted collector using Node.js, compute these two values inside its own control boundary. Start from the independently reviewed contract and the exact bytes of the fresh CI file. Do not use an untrusted export as a source of expected pins.

```js
import { hash } from 'node:crypto'
import { fingerprint } from './community/evidence.js'

export async function reviewedPins(contract, ciFileBytes) {
  return {
    contractHash: await fingerprint(contract),
    stateSha256: hash('sha256', ciFileBytes)
  }
}
```

If a pin disagrees, stop and check the independent collector. Never derive a replacement pin from the export being checked.

### Save returns automatically on this machine

Choose a dedicated, empty, owner-only directory outside any checkout, one per issue and reviewed scope. Use a persistent, private local parent outside synced folders. On a POSIX machine replace the example alias below with a unique local label. Create it once. If it already exists, verify its identity and contents before reusing it.

```sh
umask 077
folder="$HOME/.changeplane-returns-projectA-issue7"
mkdir -m 700 "$folder"
```

In each new terminal set `folder` to that **same existing directory**. On each revision refresh all four inputs and run from the trusted checkout.

```sh
folder="$(cd "$folder" && pwd -P)"
node bin/changeplane.js import-evidence "$source" --summary --pin "$contractHash" \
  --context "$state" "$stateSha256" --return-store "$folder" --ask-return --format text
```

- The command opens the latest history, checks every criterion and displays the current evidence. **Only after a person requests changes**, enter the bracketed positions in ascending order, for example `1,3`. Press Enter on an empty line to skip. The prompt requires a local terminal. A CI failure or model output never records a request.
- Recording automatically saves the round, calculates its digest and links it to its predecessor. Exit 1 with a recorded-round message confirms a local record. Exit 1 can also mean a finding, so check the message. Exit 2 blocks the operation. A fresh check still requires independent current pins. CI expires after five minutes, including time spent reading.
- To save a separately confirmed request, replace `--ask-return --format text` with `--record-return 1,3` using the actual positions. Spaces around commas are accepted in the terminal or within a quoted argument. The receipt includes round, positions, revision, entry pin and replay status. Duplicate, reversed or out-of-range positions stop before saving.
- To check what was saved on the **same revision**, replace `--ask-return` with `--last-return`. This returns only the latest sealed receipt (exit 1) after checking the exact export and fresh CI again. A missing seal, changed bytes, other revision or failed CI blocks the read. This command cannot finish an interrupted write. For a **newer revision**, omit both options to compare without saving. An empty store blocks comparison. Never start a new history to clear a hold.
- New records include a fingerprint of the build ID scoped to this review. Reusing an ID across the baseline or returned builds blocks comparison, even with new revision pins. Two distinct builds can produce identical artifact bytes. Establish provenance independently. Older entries without this field stay readable and require independent build checks. Upgrade all readers before adding new records. Keep the original private backup and independently held pins.
- Use a stable local filesystem supporting owner permissions, atomic directory rename and directory sync. The store holds up to 20 compact entries totalling 512 KiB. No raw exports, policy files, names, comments or credentials are copied. Protect the entire directory as private evidence. Use the separate file and pin mode below if you need a separately held trust anchor.
- Writers flush a private staging directory, publish to a numbered nonempty directory and seal its digest separately. Each entry binds the prior digest and exact input inventory. Partial, conflicting or unsealed history blocks comparison. If interrupted, rerun the same explicitly confirmed `--record-return` with the same export and positions and fresh CI for that revision. An exact retry returns the existing receipt. Reconcile a conflicting return with the operator. Do not edit entries, reuse the store for changed plans or remove a seal. Abandoned staging directories are ignored. Compare against your independent record if the location is uncertain. A local digest cannot detect a complete rollback or replacement of the trusted store by its owner.

### Record with a separately held pin

After a person has actually requested changes, record the bracketed **report positions** in ascending order. For example, positions 1 and 3 may both be criterion 1 on different tasks. Run the following in a private directory with a new destination outside the checkout. Use a trusted local clock. The command writes a compact record to stdout, makes no repository changes and returns 1 for a recorded request. Check the return code and content before retaining the file.

```sh
umask 077
set -C
rc=0
node bin/changeplane.js import-evidence "$source" --summary --pin "$contractHash" \
  --context "$state" "$stateSha256" --record-return 1,3 > "$newHistory" || rc=$?
test "$rc" = 1 && test -s "$newHistory"
```

Keep that history private. Check the round number, actual return, revision, positions, scope and completeness against the independent operator record. Keep an independently verified SHA-256 of the exact bytes, including the final newline, separately. A hash alone cannot authenticate an operator, prove a return or detect that an operator supplied an older matching file and pin. Use only the latest complete record. Never generate a return based on a model suggestion or a CI conclusion alone.

On the new revision, obtain a fresh export, contract fingerprint and trusted CI context. Reuse only the prior history and its separate pin.

```sh
node bin/changeplane.js import-evidence "$source" --summary --pin "$contractHash" \
  --context "$state" "$stateSha256" --returns "$history" "$historySha256" --format text
```

For a subsequent human return, replace `--format text` with `--record-return 2` (use the actual positions) and save stdout to a new file as above. This appends to the supplied history in memory. The original file stays unchanged. The JSON review includes `review.returns` with current PRs, owners, positions, past revisions, prior requests and the latest findings. Check each head, merge, present evidence and required CI. A clean sample cannot accept work. Stale or conflicting evidence requires a new full check.

- Use at most 20 prior rounds, one regular owner-only file with one link, at most 512 KiB. The accepted issue and plan, task order, owners, rules, baseline, mapping, target and scopes must match. Map all criteria. Use distinct builds with increasing generations and nonoverlapping periods starting after the preceding return. The returned positions need new head and merge SHAs. Follow-up PR numbers can change. When comparability is lost, start a fresh full review and retain earlier records separately.
- Signed sources stay on the signed monitor path. This advisory history is never a CI receipt, signed inventory, approval, Guard or merge input. Keep exact delivery records for the [separate time and defect analysis](automated-verification.md).
