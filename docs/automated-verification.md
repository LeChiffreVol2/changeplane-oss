# Find the next action for one accepted issue

Run from the root of a trusted ChangePlane checkout or extracted community bundle with Node 22.18+. Start offline.

```sh
node bin/changeplane.js factory --self-test --seed 71 --format text
```

The fixed Retry example holds one request open while the user clicks again. The verifier compares the returned values and rejection causes, counts actual requests and tries again after settlement. It explores all sequences of one to three pauses drawn from inline, one microtask and the next timer turn. Both success and rejection are tested. This gives 78 schedules plus 32 generated bursts. Reuse the seed to replay the order. The JSON includes the source digest, failing schedule and expected fault for each control.

A healthy run returns `CONTROLS_PASSED` only when the reference passes and all five mutations fail for their expected reason. An early unlock after one microtask can pass an immediate double-click check and still send two requests. The isolated PR check and joint integration exercise now exercise delayed clicks. CI also runs a separate Chromium button test. This is bounded verification of a synthetic case. A production UI, other event orderings, service integration and deployed behavior need independent evidence. Never run arbitrary repository code in the trusted operator process.

## Collect evidence once

For an existing GitHub.com repository with [team coordination and a human-accepted issue plan](repository-lifecycle.md), use a read-only credential in the operator environment. Keep it out of task text and model prompts. Replace the repository and issue number.

```sh
node bin/changeplane.js team verify OWNER/REPO 123 --format text
```

The command makes bounded GitHub GET requests. It checks the accepted issue revision, current default branch, coordination revision and each task. For an open PR it reads available CI, scope and feedback where applicable. For a merged PR it checks the recorded head, merge commit and ancestry. A merged row alone does not assert CI, authorship, deployment or acceptance. If any PR remains unresolved, the report withholds the delivery digest. No polling, notification, model invocation, mutation or delivery confirmation occurs.

Use JSON by omitting `--format text`. The separate team MCP exposes `changeplane_verify_issue` with only an integer `issue` in the operator-selected repository. It cannot read arbitrary local paths. Refresh after a new commit, check attempt, changed review, issue edit or policy update. Observations across multiple API calls are point-in-time evidence. Recheck before any action that changes state.

| Decision | Operator response |
| --- | --- |
| HOLD | Resolve the reported gap or changed revision. A provider error can also return UNAVAILABLE. |
| REVIEW | Inspect scope, protected files, changed controls or missing sample coverage. |
| DIAGNOSE | Investigate the flagged job or runtime criterion on the indicated PR. No patch is authorized. |
| WRITER | Continue the existing task, or assign it if it has no writer. |
| WAIT | Wait for checks or prerequisite work to finish. |
| GITHUB | Follow the repository's existing review and merge requirements. |
| ACCEPTANCE | Review the full delivery and each agreed criterion using the trusted operator flow. |
| RECORDED | The current delivery has an explicit human receipt. Deployment evidence is separate. |

The report leads with one action. Individual completed tasks can show `MERGED` while others are unresolved. GitHub retains merge authority. Exit 0 means a matching current receipt with no higher-priority reported issue. Exit 1 means the issue needs attention. Exit 2 means unavailable or invalid input. Never use this exit code to publish Guard, accept a criterion, close an issue or trigger a deployment.

## Link observations to the current delivery

After the PRs merge, bind the [operator check file and OTLP/JSON samples](runtime-signals.md) to the current delivery digest. Check files refer to each task's zero-based criterion number. Use locally stored regular files, kept outside the repository.

```sh
node bin/changeplane.js team verify OWNER/REPO 123 --samples checks.json before.json after.json --format text
```

This CLI-only option recomputes delivery against GitHub and assesses the three files locally. A different digest fails. A runtime signal takes priority over a recorded acceptance or an unmapped criterion on another task. JSON includes affected criteria, signal codes and a digest of the assessment. Raw spans and issue text stay out of the report. Missing coverage requires review. A quiet sample cannot establish a production rollout, causality or user acceptance. Without files the result is `UNOBSERVED`. For stronger local evidence use the [signed factory reader](factory-local.md).

## Recheck a signed rollout against GitHub

For a [signed rollout directory](runtime-assurance.md) use the operator's independently protected runtime trust file outside that directory. This option needs no deployment-provider credentials.

```sh
export CHANGEPLANE_RUNTIME_TRUST_FILE=/absolute/operator/producer.json
node bin/changeplane.js team verify OWNER/REPO 123 --signed-rollout /absolute/rollout --format text
```

The CLI verifies the producer's signature, pinned deployment and artifact, time bounds, rules and sample hashes. It matches the rollout to the fresh repository ID, issue, delivery digest and exact default-branch SHA. It rechecks the signed manifest and producer trust after reading GitHub. A changed revision, missing trust or invalid signature stops the read. There is no unsigned fallback. Use either `--samples` or `--signed-rollout` per invocation. Neither option is available through the team MCP.

An alert in any window requires diagnosis. Without an alert, absent windows or a final traffic share below 100% hold the issue. Incomplete criterion coverage requires review even with an existing receipt. Pin the minimum window count and prefix digest in the external policy to detect replacement of an already observed history. A valid signature attributes an inventory to the pinned producer. The operator still needs to verify the deployment and actual traffic against independent records. In JSON, `authenticated` applies to the inventory only and `deploymentVerified` stays false.

## Review the original delivery offline

Use `factory --review` for one accepted plan. It links a repository observation to independent local evidence. It does not notify a client, rerun CI, accept work, merge, deploy or close the issue. The default path uses local files and Git objects only.

### Rehearse without GitHub

On a supported Mac, use the [durable trial and fault driver](factory-native.md). Interrupt `resume` at `STREAMING`, then run `recover`. After a successful sealed trial with one interrupted attempt, keep the same private lab, absolute paths, binary and original time limit. Run these commands from the trusted runtime while the evidence is fresh.

```sh
node examples/factory-retry/verified-issue.mjs "$lab/issue" "$lab/client" "$lab/review"
export CHANGEPLANE_FACTORY_TRUST_FILE="$lab/review/operator.json"
export CHANGEPLANE_RUNTIME_TRUST_FILE="$lab/review/runtime.json"
export CHANGEPLANE_STATE_DIR="$lab/review/state"
export CHANGEPLANE_IMPACT_CHECKOUT="$lab/review/checkout"
node bin/changeplane.js factory --review "$lab/review/evidence" --format text
```

Both commands intentionally return exit 1. The [exercise](../examples/factory-retry/verified-issue.mjs) checks the original receipts and Git bundle, builds two local merge commits in a new directory and compares the final tree to the tested integration. It reruns the separate Retry scenario. A simulated downstream service then duplicates a request despite passing source checks. Expect `EXERCISE`, a `DIAGNOSE` recommendation for web PR 2 and pending human acceptance. GitHub, plan approval, build provenance, deployment and traffic are simulated. The same exercise generates all test signers locally. Keep the lab private and follow the trial cleanup instructions.

### Import an operator observation

1. Start in a clean operator environment. Prepare the [pinned case, independent producers and local checkout](factory-local.md) with the original client journal. Retain the failed check array under `case.json` at `failedCi[TASK_ID]` for each requested recovery. Keep current head checks under `ci[TASK_ID]`. Refresh the case digest after any change.
2. Use a previously authorized export of the JSON from `team verify` for the same issue as `DIR/verification.json`. When `rollout` is true, the export must use `--signed-rollout DIR/rollout` with the same independently pinned producer. Before rollout, use plain verification. Reuse an existing unexpired export while the underlying evidence is unchanged.
3. Set `allowNotify` to false in the external factory trust file. Add `review` as shown below, with all task IDs that required recovery, or an empty array when none did. Replace the placeholder with the [canonical fingerprint](../community/monitor.js) of the entire decoded verification export after independently checking its source. Keep this pin protected from the task writer. A hash by itself cannot authenticate a provider.

```json
{
  "evidence": "operator_attested",
  "recoveries": ["web"],
  "verificationDigest": "<64 lowercase hex characters>"
}
```

4. Run `node bin/changeplane.js factory --review DIR` using the four operator paths above for the real case. Use a literal JSON `null` digest when the export is missing. The offline reader reports a gap. The operator can explicitly add `--github OWNER/REPO` for a fresh, bounded GET-only read in place of that export. It requires a matching repository and an operator-attested case. This consumes API quota. There is no automatic fallback, polling or write mode.

The reader compares the issue revision, plan, writer assignments, PR heads, merge ancestry, delivery and signed observations. It reassesses the failed revision against the original request digest. Confirmation also requires queue submission, signed acknowledgement, signed execution, the exact descendant and successful checks. Keep an uncertain request reserved. Missing evidence holds the review, and a failed scenario or runtime signal leads to diagnosis. An otherwise complete delivery still requires the separate trusted human receipt. Use `factory DIR` for later corrective releases.

Exit 0 requires `RECORDED` for an operator-attested observation. Exit 1 includes holds, human review, diagnosis and every synthetic exercise. Exit 2 indicates invalid, inconsistent or unavailable evidence. The report describes one point in time. Discard it after a revision, assignment, policy, check, deployment or observation change. No result grants authority.

## Measure human effort before expanding automation

Start with one behavior such as deduplicating retries. Keep the same acceptance policy in both groups. Record the automated recommendation before the operator sees the answer. Keep synthetic exercises separate. Count every started issue, including cancelled or unfinished work. Compare groups with similar scopes, workload and observation windows.

```sh
node bin/changeplane.js factory --pilot-report examples/factory-retry/pilot.json --format text
```

The [example](../examples/factory-retry/pilot.json) deliberately returns `EXERCISE` and exit 1. Create a separate private JSON file for operator records. Do not commit issue text, credentials, customer identifiers, logs or raw telemetry. The reader performs no network operations. It accepts up to 5,000 rows under the local 4 MiB file limit.

| Field | How to record it |
| --- | --- |
| schemaVersion, evidence, coverageComplete | Use 1 and `operator_attested` for actual records. Set coverageComplete only after reconciling the file to every issue started in the selected window. |
| id, group, state | A unique positive local integer, `baseline` or `assisted`, and `open`, `cancelled` or `delivered`. |
| touches | Count distinct human interventions, including required acceptance. |
| required, followUp, exceptions, rules | Non-overlapping whole person-minutes for required decisions, chasing status, resolving exceptions and maintaining rules. Allocate shared effort once. |
| day7, day30 | Cumulative recurrence through each finished window after delivery, including corrections without reverts. Use true for recurrence, false when observed without recurrence, and null while unknown. |
| wrongRevision, authorityViolation, knownMiss | Boolean safety observations. Any true value returns STOP. |

`REVIEW` requires operator-attested coverage, delivered cases in both groups, no open work, complete follow-up for all delivered cases and no stop condition. It returns exit 0 for a human comparison only. `INCOMPLETE`, `EXERCISE` and `STOP` return 1. Invalid input returns 2. The JSON reports effort per start and recurrence denominators. It withholds the time difference until REVIEW. Consider completion rates, case mix, delays and uncertainty before interpreting a difference. This report does not verify attestations, establish willingness to pay or enable any new authority.

### Record time intervals and recurrence dates

For new pilots use version 2 with the same `factory --pilot-report FILE` command. Start with an empty private file.

```json
{"schemaVersion":2,"evidence":"operator_attested","coverageComplete":false,"rows":[]}
```

Keep the same group, state and three safety flags as in version 1. Replace the other per-row fields with the following. All times are integer Unix milliseconds.

| Field | How to record it |
| --- | --- |
| caseKey | A unique lowercase SHA-256 digest per issue across both groups. The reader's `pilot.caseKey` uses the canonical fingerprint of `[repositoryId, issueNumber]`. Keep these identifiers private. |
| startedAtMs, endedAtMs | Start of work and actual resolution time. Keep the end null for open work. |
| deliveryDigest, pilot | Use the final delivery digest for delivered work, otherwise null. Save just the `pilot` object from the prospective review JSON for assisted work. Use null for a baseline or missing recommendation. Missing assisted observations withhold savings. |
| intervals | An array of `{person, category, fromMs, toMs}`. Assign a positive local integer per person. Use `required`, `followUp`, `exceptions` or `rules`. Each interval counts as one touch. Include human acceptance in required time. The same person cannot overlap across issues. |
| observedThroughMs, recurrences | Record the end of continuous follow-up or null and an array of `{atMs, deliveryDigest}` for confirmed returns of the defect on that delivery. Use an empty array until any occur. |

The reader sums person-time including fractional minutes. The 7- and 30-day rates count delivered issues with at least one recurrence through the respective deadline, inclusive. Each denominator includes only issues observed through that deadline. An unfinished window remains unknown. [Tests](../community/factory-pilot.test.js) illustrate boundary cases. The operator must verify record completeness, chronology and the relationship between a later bug and its original delivery.
### Time reviews and track rework and escaped defects

For a new prospective study, use schema 3. Keep one private file per measurement snapshot outside the checkout. Give the file owner-only permissions (0600), one hard link, and a regular local path on a system with POSIX file permissions. Independently review the enrolled cases, history and continuous observation coverage. Retain a SHA-256 of the exact reviewed file bytes separately. A pin detects a changed file. It cannot establish the truth or authorship of operator observations.

Each version 3 snapshot contains `schemaVersion`, `evidence`, `coverageComplete`, `asOfMs`, `enrollment` and `rows`. Use the version 2 evidence choices. Use Unix milliseconds everywhere. Register each unique `{caseKey,group,startedAtMs}` in enrollment before the outcome, one row per started issue across both groups. The report requires a matching entry even for cancelled and open cases. Check the actual enrollment against the original roster before asserting coverageComplete. Retain earlier snapshots separately. Keep control and assisted scopes comparable.

A minimal synthetic open case for practicing one interval follows. The repeated hex strings are placeholders for synthetic use only.

```json
{
  "schemaVersion": 3, "evidence": "synthetic", "coverageComplete": false,
  "asOfMs": 1735689600000,
  "enrollment": [{"caseKey":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","group":"baseline","startedAtMs":1735689600000}],
  "rows": [{
    "caseKey":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "state":"open","endedAtMs":null,"deliveryDigest":null,"pilot":null,
    "rounds":[{"revision":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","fromMs":1735689600000,"returnedAtMs":null}],
    "intervals":[],"observedThroughMs":null,"defects":[],
    "wrongRevision":false,"authorityViolation":false,"knownMiss":false
  }]
}
```

```sh
node bin/changeplane.js factory --pilot-time "$FILE" --pin "$PIN" "$CASE_KEY" 1 required
node bin/changeplane.js factory --pilot-report "$FILE" --pin "$PIN" --format text
```

The timer is opt-in and terminal-only. Check the revision, press Enter to start one active interval and Enter again to stop. Stop before switching tasks. It prints the case key and a revision-bound interval to stdout. It never writes a file or changes the case. Append the interval to that case only, update asOfMs and review a new pin. An interruption, timestamp jump over one second, session longer than eight hours or changed file invalidates the sample. Reconcile missing time before marking coverage complete. Treat concurrent sessions for one person as an error.

- **Time** uses active person-minutes divided by all starts. Include the four version 2 categories and add the current round's revision to every interval. Include setup once under rules. Simultaneous reviewers count separately. Use stable local person numbers across all issues. The median and nearest-rank p95 are over individual issue totals. Minutes per delivery include the cost of unfinished work.
- **Rework** counts each explicit human return for changes once. Start the first round at enrollment, use a 40-character lowercase commit SHA and record returnedAtMs only for an actual return. Include required review time for every return and final delivery. Start the next round later on a fresh revision. Count review minutes on later rounds separately. Waiting and coding time are excluded. Multiple clicks do not create another round. For assisted issues attach the version 2 pilot with its review's defaultSha as revision. Bind it to the last round and its exact deliveryDigest. Missing advice withholds comparison.
- **Escapes** include new defects and recurrences attributed by an independent operator to the exact delivered revision. Set endedAtMs to delivery time, observedThroughMs to the last continuous observation, and use one event per distinct defect with `{defectKey,deliveryDigest,revision,kind,atMs}`. Use a unique lowercase 64-hex digest for defectKey. Use new or recurrence for kind. Count defects after delivery through day 7 or 30 inclusive. A recurrence is a subset of escapes. Count distinct affected issues separately from event totals. Only fully observed deliveries enter each denominator. An unfinished window stays null even if symptoms appeared early. Inspect observedDefects separately. A later discovery does not establish a known miss at review. Keep the separate safety flags.
- **Interpretation** keeps all version 2 safety requirements. A complete operator comparison enters HOLD when the assisted group has a lower delivery rate, more rework or worse observed escape measures. Synthetic records always withhold savings. Inspect sample sizes, cohort selection, missing observations and changes in case mix before interpreting any descriptive comparison. No result authorizes accepting or merging work.

Omit `--format text` to see each issue's personMs, reworkMs, returns, day7 and day30. Keep these results private. No telemetry or model calls are involved.
### Check outcomes after a second return

The v3 report keeps `reworkMinutes` for every review after the first return. It also reports `afterTwoReturns` per group, with a separate comparison at the top level. Enroll a case in this subset on its second return, including open and cancelled cases. Count only active person-time on the third revision or later. A case still waiting for a third revision has no such interval yet and contributes to starts. Compare `activeReviews` and closures before interpreting the mean. Each issue exposes `afterSecondMs`. Follow [the local return workflow](source-evidence.md) to see exactly which criteria need attention on each revision.

Inspect further returns, delivery rates and cumulative 7/30-day escapes within the subset as well as overall. Worse observed defect rates, incidents per observed delivery or recurrence rates within the subset can withhold savings even when the aggregate looks unchanged. Missing repeat-group controls or follow-up prevent comparison. A descriptive REVIEW does not establish statistical non-inferiority. The subset is selected after work starts, so a change in which issues reach it can bias a comparison. Keep the full enrolled cohort visible and require independent follow-up and human acceptance.
