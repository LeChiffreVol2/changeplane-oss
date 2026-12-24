# Review one change offline

Start with the [local evidence guide](source-evidence.md). In a trusted checkout or a checksum-verified extracted community bundle, use the installed Node 22.18+ runtime. No dependency installation is needed for the source exercise.

```sh
node examples/factory-retry/qualification.mjs ./private-results
```

Use a new directory on a private disk with external networking disabled. This creates synthetic exports in private temporary storage, checks the source and offline review paths, replays the original effects exercise separately, runs the comparison and writes its lock, observations, CSV, tests, summary and SHA256SUMS. A missing summary, failed exit or invalid checksum means stop. Verify inside the output directory with `shasum -a 256 -c SHA256SUMS`. The JS meter covers the driver. Apply OS isolation separately for child processes. Browser, signed issuer, VM and live qualifications remain separate.

The benchmark shares one reviewed intake for simple S, plan-aware A and ChangePlane C. Compare the decision and number of covered criteria against each predeclared label. Each raw run includes file reads, mapping and evaluation. Prepared runs parse four in-memory JSON documents, excluding raw schema faults. Head changes remain in both arms. Setup includes input integrity and first normalization per case. The initial and repeat timings use the same process and include failed conversions. The 5 s deadline is scored after each attempt. Order rotates across six permutations. This measures machine work on synthetic scenarios with a shared parser. It cannot establish operator time, billing, intake independence or general superiority.

## Read-only shadow and regression

Use an operator-owned directory per repository, a separate new private 32-byte local random file with mode 0600, and a redacted version 1 input. Keep secrets outside all exports. Set CHANGEPLANE_SHADOW_SECRET to the absolute file path for local CLI use. Keep separate keys and storage for synthetic trials. The CLI uses the local cohort. The library defaults to disabled and the synthetic cohort. Never feed a synthetic cohort to a launch measurement.

```sh
node bin/changeplane.js offline-review shadow SOURCE PRIVATE_DIRECTORY
node bin/changeplane.js offline-review compare review.json
node bin/changeplane.js offline-review draft incident.json
node bin/changeplane.js offline-review history versions.json
```

- Freeze before review. Preserve the first receipt from the private directory. Repeating identical evidence returns that receipt. The local MAC detects tampering by a party without the operator key. The operator controls the clock, storage and key. This cannot prove a third party's identity, prevent deletion or prove when an answer was known. Use monitor for signed evidence.
- For comparison use an object with `current` (a fresh complete receipt), `entries` (receipt array) and separately prepared `judgments` (array of objects with receipt body id, receipt tag, at in Unix ms and verdict issue, clear or defer). Use one contract at a time. Same repository revisions that no longer match count separately. Missing and unreviewed cases never increase agreement. Waits are in milliseconds per measurement type. Inspect discrepancies against the independent destination.
- Submit an incident object containing entry and optional judgment. Review the proposed tests, owner, missing coverage and head. Replay the four cases independently. The history object supplies current, sources (incident objects in order) and optional rollbackVersion (one-based). Selection only changes the review view. Reviewers must separately approve protected test changes. A new revision needs fresh evidence. No workflow edits, writes to the repository, checks, messages, model training or activation are performed.
- Stop by omitting the command and unsetting the file variable. To retire a receipt, call expireReceipt in community/shadow.js with the private directory, original verified entry, operator key bytes and retention cutoff in Unix ms. Inspect private files before removing your generated outputs, including interrupted .receipt- files. Do not delete original exports, shared storage or unrelated files.

## Interchange

```sh
node bin/changeplane.js offline-review spec examples/factory-retry/spec-linear.json
node bin/changeplane.js offline-review spec examples/factory-retry/spec-unsupported.json
```

The first returns an inert draft. The second holds with exit 2. The parser reads a local regular file up to 128 KiB. It accepts the JSON representation of a linear factory.yaml with explicit schemaVersion 0.1, v1alpha1 or v1alpha2. These are distinct labels. Reference for the tested shape is the Open Factory Spec source snapshot a2e08ab586c0c962b19a74cec89781c8bd6f88fa and example snapshot 2e863b33093aeb737f77fd574342706669099df2. No complete schema conformance is claimed. One GitHub repository, foreman, automatic worker defaults, 1–20 reachable stages, one successor to end, textual inputs, prompts, outputs and simple review gates are supported. Unknown fields, cycles and unsupported structures require review. No YAML loader or runner is invoked. Treat every field as untrusted, even if the parser accepts its shape.

Read the original privately alongside the draft. References are SHA-256 of UTF-8 factory.reference.v1, a NUL byte and the original field (owner/name for repository). They support comparison and are guessable. Source binds the bytes and draftDigest binds the canonical mapped fields. A reviewer must independently establish permissions, criteria and policy.

## Incident drill

Use `node bin/changeplane.js offline-review health health.json` on mock snapshots matching [the fixture](../community/offline-review.test.js). Pin account, installation, repository, publisher, key epoch, generation, run type and exact revision. Record events with contiguous sequence numbers and timestamps in milliseconds. Unknown publication requires reconciliation with the original publisher. At ten minutes the Guard operator checks scheduler health and isolates the affected lane. Beyond ten minutes escalate to the service owner. Never rerun a potentially applied operation from incomplete evidence. Leave enrollment and repair paused. For rollback, restore the previous trusted runtime in an isolated rehearsal, invalidate superseded grants, re-read the original receipts and hold unresolved operations. To simulate restoration include a rollback object with knownGood, active and replaced revision hashes and disabled set to true. Even a fully reconciled rollback remains on hold. The health result has no publication or activation authority.

## Power loss

On an isolated Apple Silicon Mac with local Go, Swift, codesign, Virtualization.framework and the already installed Docker LinuxKit kernel, run `python3 -I examples/factory-retry/vm/peers.py ./private-vm` with networking denied, GOTOOLCHAIN=local, GOPROXY=off, GOSUMDB=off and GOTELEMETRY=off. No Docker daemon is needed. The harness boots a fresh Linux guest without a NIC. The synthetic turn and message peers use separate volume pins and authenticated pipes. The guest computes a synthetic descendant identifier. The only durable effect is a marker in the test image. No Git commit or provider action occurs. The host injects four joint stops, verifies half a write, exercises seven denial paths per client and tests an unchanged sealed reboot. The host controls the validated restart inputs. Loss of host state and physical hardware caches remain untested.

For a future separately authorized real-client trial pin the signed binary, version, repository, prior head, campaign and independent destination. Deny tools beyond the reviewed scope. Verify client-specific session identity and queued, started, acknowledged, executed and descendant receipts independently, including duplicate and missing acknowledgements. Repeat each cut, check disk and actual Git ancestry before resuming, and confirm exactly one applied change. Stop on revoked access, head drift, clock rollback, unknown effects or exhaustion of two attempts in the original fifteen minutes. Record each client independently. Real clients remain unqualified.
