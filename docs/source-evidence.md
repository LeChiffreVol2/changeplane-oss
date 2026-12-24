# Check one issue from local exports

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

## Version 1

- contract.json contains the reviewed, redacted delivery, a local trust mode, two ordered periods in Unix milliseconds, the field mapping and checks. Pin the issue, plan, head and merge commits, task criteria and policy in the delivery. The importer keeps only bound delivery fields in private snapshots and drops provider metadata such as receipt and nextAction. Tasks may contain task, state, pullRequest, headSha, mergeCommitSha, acceptanceCriteria and an optional role (Service owner, Release owner or Repository owner). Remove extra context at source before binding. Treat each scope as a four-element tuple of tenant, account, channel and destination. An intent ID identifies a distinct occurrence within that scope and operation. Never join by time or message content.
- pages.json declares the boundaries and case-sensitive stream names. Use the literal value `file` for any of the three out-of-line sources. For page number i and stream j, both zero-based, supply `i-j-intents.jsonl`, `i-j-attempts.jsonl` and `i-j-observations.json` (a snapshot array). Inline exports use JSONL strings and the same array. Null or an absent referenced file means missing. Empty and independently confirmed means zero rows.
- The mapping lists **only** column aliases. No expressions. seq is a 1-based integer within page, operation and source. lane is a scope alias, id a source record identifier, at an integer millisecond within the half-open page. Attempts reference intent and trace and have a Boolean ack. Observations have kind, link and value. A receipt links to an attempt and carries its delivery ID or null. A result links to an intent and carries the durable object identity. Callback, terminal and end link to an intent and require null values. End closes each occurrence after the final observed event. See [the source generator](../community/evidence-samples.js) for an executable schema.
- ledger.json comes from a separate producer control boundary. Capture counts **before** exporting pages for each period, operation and source. Never derive these from the received extract. The page and control repeat the contract hash, revision, build, artifact and generation. Use fingerprint from community/evidence.js over the reviewed contract. Refresh all bindings when changing it. Always reconcile against an independent source of truth. Local hashes detect mixing and cannot establish that the controls are truthful. Missing pages, absent controls, partial traffic and open intervals prevent a clean conclusion. Compare evidenceDigest and counters across exports for the same contract. Keep distinct revision histories.
- The import accepts up to 4 MiB including inline representation and 10,000 raw rows across both periods, at most 24 windows per period, 40 criteria and 64 scopes per operation. Fixed filenames only. Use private real directories, no links. Keep source files immutable during inspection.

The private output uses a digest directory. A partial stage is never selected. It contains normalized delivery, checks, before and after files for [outcome and read-only MCP](result-inventories.md). Pin the reviewed delivery externally. Keep task metadata sanitized, including in private copies. With `--pair SECOND_SOURCE` use two different targets of one delivery. The printed manifest pin works with [local-verify](local-verification.md). Use monitor with independently pinned trust for signed data. The importer cannot sign data or downgrade a signed plan.

To stop, omit the import command. Remove only the generated digest directories you own and interrupted .pending- directories after checking no writer is running. Retire keys according to local retention policy. Keep original exports separate. Existing outcome, monitor and MCP configurations need no migration.
