# ChangePlane public runtime

**[Check your own branch offline](../docs/local-pr.md)** from a separate trusted checkout. If your trusted default is trunk, add `--default-ref refs/heads/trunk` every time. For a one-off check use `node bin/changeplane.js check-local "../my-project" --format text`. Without CI expect exit 1. To compare fixes, add `--remember` from the first review on macOS or Linux. Repeat on a new branch with fresh evidence.

Check what a change actually did with `node bin/changeplane.js import-evidence --example --format text`. Then follow one issue from accepted criteria to PRs and destination evidence. Start with the [consumer skill](../skills/changeplane/SKILL.md) and [repository lifecycle guide](../docs/repository-lifecycle.md). The CLI, public Action and MCP servers use Node built-ins; they share the deterministic evaluator with the managed runtime.

## Check a retry before connecting

Select **Compare both runs** on the [Open Source page](https://changeplane-oss.vercel.app/). Reproduce the three synthetic outcomes with `node examples/verify-retry.mjs` from the repository root. The acknowledgement records a response. Independent destination records show how many orders were saved.

For your own [redacted export](../docs/source-evidence.md), review the column mapping and independent ledger totals before checking. For offline use, run `node bin/changeplane.js runtime` from a verified bundle with Node 22.18+ or 24. Check sourceRevision and capabilities, then run `node examples/factory-retry/evidence-run.mjs` without a token. The bundle contains the CLI and read-only tools. Hosted setup stays separately gated.

Use the [agent instructions](../README.md#start-with-your-agent) to start with read-only checks. A human must review any protected setup PR, policy and acceptance decision. GitHub controls merging. See [the offline review guide](../docs/offline-review.md) for sample limits and cleanup.

| Task | Entry point |
| --- | --- |
| Reconcile source records and a destination snapshot | [Import local evidence](../docs/source-evidence.md) · `node bin/changeplane.js import-evidence --help` |
| Check two pinned local inventories | [Local verification and optional on-device priority](../docs/local-verification.md) · `node bin/changeplane.js local-verify --help` |
| Find the next action across an accepted issue's PRs | [Automated verification](../docs/automated-verification.md) · `node bin/changeplane.js team verify OWNER/REPO ISSUE_NUMBER --format text` |
| Check the Retry verifier without a token | `node bin/changeplane.js factory --self-test --format text` |
| Trace a recovered task through merge and delivery offline | [Review the original delivery](../docs/automated-verification.md#review-the-original-delivery-offline) · `node bin/changeplane.js factory --review DIR --format text` |
| Resume the on-device Retry exercise after a Mac restart | [Inspect the journal and opt in to the next login](../docs/factory-native.md#resume-at-the-next-macos-login) |
| Check recovery across real Linux guest reboots on a Mac | [Run the isolated virtual disk exercise](../docs/factory-native.md#power-off-a-linux-vm-during-journal-writes) |
| Stop a controller and a coding agent together during a write | [Boot the whole Retry exercise inside Linux](../docs/factory-native.md#stop-the-controller-and-agent-together) |
| See what needs attention across a repository | `node bin/changeplane.js repository OWNER/REPO --format text` |
| Plan and verify an issue's delivery | [Repository lifecycle](../docs/repository-lifecycle.md); `repository OWNER/REPO --issue NUMBER` |
| Start from setup and reach a current PR assessment | `node bin/changeplane.js onboard OWNER/REPO PR_NUMBER` |
| Notify an existing authorized Codex task after CI/setup progress | [Bounded operator watch](../docs/agent-continuation.md); queue acceptance is not agent execution |
| Try an offline assessment | `node bin/changeplane.js evaluate examples/community/satisfied.json --format text` from the runtime root |
| Map a committed PR diff to operations and tests offline | [Local impact map](../docs/runtime-signals.md#map-a-pr-locally) · `node bin/changeplane.js impact --git --format text` |
| Review a PR with deployed context, monitor a release and recheck a correction | [Local runtime operations](../docs/runtime-operations.md) · `node examples/factory-retry/operations.mjs` includes an offline rollback drill |
| Replay review rules and find slow requests, caught exceptions or flag regressions | [Signed local evidence](../docs/runtime-assurance.md) · `node examples/factory-retry/signed-operations.mjs` |
| Follow one issue across two PRs, a runtime incident and a correction | [Local factory reader](../docs/factory-local.md) · `node examples/factory-retry/factory.mjs` |
| Stop a local model client after acknowledgement and restore the same assignment | [On-device trial and offline Git replay](../docs/factory-native.md) |
| Check read-only prerequisites | `node bin/changeplane.js doctor OWNER/REPO` (current source) |
| Prepare one repository | `node bin/changeplane.js init OWNER/REPO --dry-run` |
| Inspect a real PR | `node bin/changeplane.js inspect OWNER/REPO PR_NUMBER` |
| Follow review, agent fixes and CI | `node bin/changeplane.js pipeline OWNER/REPO PR_NUMBER`; [optional OpenCodeReview setup](../docs/opencode-review.md) |
| Resume after closing an agent | `node bin/changeplane.js follow OWNER/REPO PR_NUMBER`; private local state, fresh GitHub reads |
| Run an enabled isolated review | Add `--run-review` to `follow`; requires Docker, a pinned operator image and explicit BYOK |
| Compare two rollout samples without a hosted service | [Local rollout evidence](../docs/runtime-signals.md) |
| Investigate a delivered issue using runtime evidence | [Check outcomes](../docs/runtime-signals.md#check-an-issue-against-runtime-evidence) or run `node examples/factory-retry/outcome.mjs` offline |
| Detect duplicate results across retries, workers or traces | [Reconcile result inventories](../docs/result-inventories.md) or run `node examples/factory-retry/effect-exercise.mjs` offline |
| Identify installed capabilities | `node bin/changeplane.js runtime`; source SHA identifies routine updates |
| Wait for pending CI | Add `--wait 30` to `inspect` (current source; bounded, no rerun) |
| Give an agent read-only access | `node bin/changeplane.js mcp`, with `CHANGEPLANE_REPOSITORY` set by the operator |
| Use the public GitHub Action | `LeChiffreVol2/changeplane-oss/community@80f3f998214738729d4265b20264aa590bbda1fc` |
| Coordinate parallel agents | [Operator setup](../docs/team-operator.md); separate `team-mcp.js` entrypoint |

[Installation and setup](../docs/community.md) · [Consumer skill](../skills/changeplane/SKILL.md) · [Documentation map](../docs/README.md)

Keep the public repository name, `/community` subpath and full reviewed commit pin. Use the [workflow example](../examples/changeplane-community.yml) in a human-reviewed configuration PR. The public result is advisory; it cannot publish Guard or authorize repair/merge.

These entrypoints are available in current source and commit-addressed CI bundles. Older tagged assets stay immutable; check the bundled README and `SOURCE.json` before using a newer command. There is no published npm-registry installation route.

For contributors: `core.js` adapts the shared evaluator; `github.js` and `gitlab.js` collect bounded observations; `pipeline.js` joins optional review coverage with the current GitHub assessment; `setup.js` prepares reviewed configuration; `team*.js` implement cooperative task/workspace state. CLI and MCP are adapters over those modules. Run `node --test community/*.test.js` from the runtime root.

For feedback already published by Codex, people or other GitHub reviewers, use [existing reviewer mode](../docs/community.md#use-your-existing-reviewer): `onboard OWNER/REPO PR_NUMBER --with-feedback`. It reads references alongside CI without starting another review; coverage and discussion resolution remain unknown.
