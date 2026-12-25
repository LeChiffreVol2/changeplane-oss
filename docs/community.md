# Open Source quickstart

**[Check your own branch offline](local-pr.md)** from a separate trusted checkout. If your trusted default is trunk, add `--default-ref refs/heads/trunk` every time. For a one-off check use `node bin/changeplane.js check-local "../my-project" --format text`. Without CI expect exit 1. To compare fixes, add `--remember` from the first review on macOS or Linux. Repeat on a new branch with fresh evidence.

Run `node bin/changeplane.js import-evidence --example --format text` for seven synthetic checks. Reviewers and coding agents can inspect the current PR revision, findings and next action. Run it locally without a ChangePlane account, model or GitHub Actions. It does not publish Guard checks. Start with your agent, or use the local commands below.

Choose **Individual** for read-only PR/CI assessment. If you run several agents yourself, enable optional parallel coordination; **Teams** starts with coordination selected. Both use the same repository engine and support personal and organization repositories with appropriate permissions. The usage choice does not identify the repository owner or grant access.

Version 0.4.1 includes the CLI, setup generator, read-only MCP, agent skill, Individual and Teams settings, and [parallel task coordination, resumable work, review feedback and operator diagnostics](team-operator.md). It builds on structured diagnosis, read-only fork collection and a GitLab reader candidate. See [limits and troubleshooting](#limits-and-troubleshooting) before connecting a repository.

Run `node bin/changeplane.js runtime` from the verified checkout to see its exact revision and capabilities. For an optional reviewer integration, see [OpenCodeReview](opencode-review.md).

## Start from Git

Open the [public guide](https://changeplane-oss.vercel.app/). Choose **Compare both runs** to see how identical checks can lead to different outcomes. Use Git and Node.js 22.18+ or 24 to reproduce the results.

Clone into a new directory. If you need to transfer a verified release offline, see [offline editions](offline-editions.md).

```sh
git clone --depth 1 https://github.com/LeChiffreVol2/changeplane-oss.git
cd changeplane-oss
node examples/verify-retry.mjs
```

For saved PR checks, run these commands in the same folder.

```sh
node bin/changeplane.js runtime
node bin/changeplane.js evaluate examples/community/satisfied.json
node bin/changeplane.js evaluate examples/community/failed.json
```

Verify `sourceRevision` before continuing. Look for `EVIDENCE_SATISFIED` followed by `REVIEW_REQUIRED`. Exit 1 on the second input is intentional. Read the finding and the next action before trying a real repository. These examples need no Git history, npm installation or GitHub access. Installation time for an external user has yet to be measured.

Give your agent the local path to `skills/changeplane/SKILL.md` and the verified runtime. Keep the verified directory in place. For a command on your PATH, use the [offline prefix instructions](#install-the-command). The [read-only Action](#run-in-github-actions) is available from the public repository. The separate team observer and online installer have their own access requirements.

## Check a retry before connecting

Run `node examples/factory-retry/evidence-run.mjs` in the verified folder. The exercise uses synthetic evidence. A reply alone cannot tell you how many orders were saved. For your own [redacted export](source-evidence.md), review the mapping and independent ledger totals. See [offline review](offline-review.md) for limits and cleanup.

### Upgrade without replacing an installation

Verify each checkout independently. Use a new directory, check the revision, compare capabilities and run the saved examples. Preserve the previous directory and active sessions until the new installation works. Check your agent’s absolute runtime path before switching.

## Start with your agent

Current source supports `onboard OWNER/REPO PR_NUMBER` and read-only `changeplane_onboard` MCP: one entry point checks prerequisites and returns either setup work or a current assessment. Repeat it after configuration merge. For optional notifications to an existing Codex task, follow [bounded continuation](agent-continuation.md).

Open your repository in the agent you already use. Provide the absolute path to the verified bundle and the [consumer skill](../skills/changeplane/SKILL.md). Follow the [agent instructions](../README.md#start-with-your-agent) and begin with a read-only assessment. MCP is optional.

The agent first identifies your repository, existing policy and CI. If policy exists, it can inspect a current PR with read-only access. If setup is needed, it discovers candidate jobs and prepares one configuration PR after you identify the meaningful behavioral check. Review protected changes before merging. Credentials stay in your operator environment, not in the setup prompt or chat.

Setup is useful when the agent returns a real assessment with the observed revision, findings and next action. A missing policy, unavailable evidence or incomplete permission is a reported blocker, not a successful assessment. After a commit or CI rerun, request fresh evidence. Parallel coordination is a separate opt-in through [operator setup](team-operator.md).

## Use your existing reviewer

If people, Codex or another reviewer already publish feedback on your GitHub PR, select **Include existing GitHub review feedback** in the agent setup prompt, or run:

```sh
changeplane onboard OWNER/REPO PR_NUMBER --with-feedback --format text
```

`inspect --with-feedback` works once policy is configured. Read-only MCP exposes the same choice as `includeFeedback: true` on `changeplane_onboard` and `changeplane_inspect`. Hosted live PRs offer **GitHub feedback + CI**; the ChatGPT tools accept `mode: "feedback"`. Keep the selection when refreshing or copying a handoff. No new reviewer, model key, account connection or coordination setup is required by the local reader. Existing repository read permissions still apply.

The result keeps deterministic `ci` separate from `feedback`. Published comments or active change requests return an investigation task (`REVIEW_REQUIRED`); CI failures, blocked paths and protected changes retain priority. Read the original discussion with your existing agent, change only what the task authorizes, then reassess. The feature never posts comments, starts Codex, approves, resolves discussions or merges.

Only submitted GitHub reviews and inline review comments are collected. Private Codex chats and ordinary PR conversation comments are outside this collection. Coverage and thread resolution are **unknown**: empty feedback does not mean a review passed, and even a resolved discussion can remain in these REST records. Earlier or outdated comments remain separately visible; a new commit does not prove they were fixed. ChangePlane does not infer reviewer authenticity from a name or count native approval as its own protected-path approval.

Each endpoint allows at most three pages of 100 records and requires a final partial page (at most 299 records per endpoint). Two collections must agree before the PR identity, head and trusted policy are rechecked. Changed, malformed, inaccessible or oversized feedback makes the requested assessment unavailable. Output contains record IDs, revision bindings, content digests and generated GitHub links, not comment bodies. This is tested response handling, not live qualification of every reviewer or native client. For local review intake, see the [review pipeline](opencode-review.md).

## Settings for Individual and Teams

These settings apply to a separate workspace where available. For this distribution use the CLI. **Individual** defaults to read-only assessment; enabling parallel agents starts at 2 active tasks. **Teams** starts with coordination enabled and 3 active tasks. Adjust coordination capacity from 1–20; each usage choice retains its own draft capacity.

Settings prepare a local draft, not a connected account or installed repository configuration. For read-only use, follow [Inspect your repository](#inspect-your-repository) below. For coordination, choose **Copy coordination settings**, then open a reviewed configuration PR changing only the `team` field in the existing default-branch `.changeplane.json`. Preserve the existing evidence requirements, protected paths and other policy fields. If no policy exists, create the baseline policy through the assessment setup first, then follow [parallel setup](team-operator.md).

Before disabling existing coordination, stop participating writers and the observer. Preserve reservations, local journals, worktrees and source branches; resolve unfinished work with its owner before merging the policy change. Switching the Settings draft to Individual does not stop running operators or remove repository state.

## Run locally

Install Node.js 22.18+ (22 and 24 are tested). Open the verified checkout. No npm dependencies are required:

```sh
node bin/changeplane.js evaluate examples/community/satisfied.json
node bin/changeplane.js evaluate examples/community/failed.json
node bin/changeplane.js evaluate examples/community/stale.json
node bin/changeplane.js --help
```

These commands read local JSON only. The second and third intentionally exit 1. A caller-supplied snapshot is unauthenticated even when evidence is satisfied.

## Install the command

From the verified checkout on macOS or Linux, choose a new user-owned prefix. This installs only a command pointing to your local runtime.

```sh
npm install --global --prefix "$HOME/changeplane-local" --offline --ignore-scripts --no-audit --no-fund "$PWD"
"$HOME/changeplane-local/bin/changeplane" runtime
```

In each new shell use the full command path above or run `export PATH="$HOME/changeplane-local/bin:$PATH"`. Use a fresh prefix on upgrade. To remove the link run `npm uninstall --global --prefix "$HOME/changeplane-local" --offline --ignore-scripts --no-audit --no-fund changeplane-community`. Preserve active sessions before removing the local checkout.

### Choosing a release

Record the [public Git revision](https://github.com/LeChiffreVol2/changeplane-oss) and verify the [runtime inventory](../SOURCE.json) against the source revision you trust. The runtime version can stay the same across documentation revisions.

## Check setup

From your trusted runtime, check the selected repository before inspecting a PR:

```sh
node bin/changeplane.js doctor OWNER/REPO --format text
```

Doctor checks the tested Node runtime (22.18+ within 22.x, or 24.x), trusted workflow templates, repository read access, and policy/workflow availability on one default-branch revision. It makes no local or repository changes. Supply the same read-only permissions listed under [Inspect your repository](#inspect-your-repository).

`CHECKS_PASSED` (exit 0) means those prerequisites were checked; inspect a current PR next. `SETUP_REQUIRED` (exit 1) means policy is missing; follow the setup generator below. `UNAVAILABLE` (exit 2) includes a specific next action for access, runtime or policy problems. Doctor does not verify behavioral coverage, client installation, credential isolation, write permissions or current PR evidence. For coordination diagnostics, use the separate `team doctor` command.

## Prepare setup files

Local assessment works without installing any workflow. Default setup uses the public read-only Action. The optional coordination workflow requires separate runtime access. Leave coordination off unless that access is confirmed.

From the ChangePlane runtime directory, discover job names on your repository's current default revision:

```sh
node bin/changeplane.js init OWNER/REPO --dry-run --format text
```

If your CI runs only on PRs, add `--pr NUMBER` for an open PR targeting the default branch. Discovery lists candidates; it does not select one or establish that a test checks meaningful behavior. Have the repository owner choose the exact behavioral job and its trusted workflow path, then prepare the files:

```sh
node bin/changeplane.js init OWNER/REPO --check "Behavior" --workflow .github/workflows/ci.yml --dry-run
node bin/changeplane.js init OWNER/REPO --check "Behavior" --workflow .github/workflows/ci.yml --output ../changeplane-setup-review
```

Replace `Behavior` and the path with a discovered job. Use the same `--pr NUMBER` on subsequent commands when applicable. `--dry-run` is also the default; it writes nothing. `--output` requires a new directory with an existing parent and cannot be combined with `--dry-run`.

The generator reads policy and workflow files from one exact default-branch commit, preserves existing requirements and protected paths, and appends the selected check if missing. Different existing ChangePlane workflows stop generation for manual review. Templates pin the runtime's exact source commit. The staging directory contains `.changeplane.json`, the reviewed public assessment workflow, and `changeplane-setup.json` recording the base and previous file digests. It contains no credential or installed operator.

Review the selected CI behavior and file changes. Apply the listed configuration files on one feature branch based on the recorded `baseSha`, then open a setup PR with your existing GitHub tools. Keep the local plan manifest out of the consumer repository unless you intend to retain it. If default-branch state changes, regenerate and review before applying. The tool does not execute repository code, commit, push, open a PR or install anything remotely.

For several agents or teammates, add `--coordination` and optionally `--max-active 2` (1–20). Existing capacity is preserved, or a new setup defaults to 3. This also stages the observer and review-relay workflows. Complete the separate [operator and credential-isolation setup](team-operator.md); generated files do not create that boundary. Omitting `--coordination` preserves any existing team policy and does not disable installed operators.

Setup exits 0 for a prepared review plan, 1 when a CI selection is needed and 2 for invalid/unavailable input. This differs from assessment exit codes and never establishes evidence success. `init --help` lists all options. Permission failures, ambiguous jobs, missing trusted workflows and changing revisions require the reported next action before trying again.

## Use with an agent

The read-only stdio MCP fixes the repository in operator configuration and shares the CLI's setup and assessment logic. Current source exposes:

| Tool | Input | Result and next step |
| --- | --- | --- |
| `changeplane_check_setup` | `{}` | Check prerequisites; inspect a PR or prepare missing setup |
| `changeplane_setup` | `{}` or `{"pullRequest":123}` for PR-only CI | Discover candidate behavioral jobs for the owner to select |
| `changeplane_setup` | `{"check":"Behavior","workflow":".github/workflows/ci.yml"}` (retain `pullRequest` if used) | File contents and revision binding for one human-reviewed configuration PR |
| `changeplane_inspect` | `{"pullRequest":123}`; optionally `"waitSeconds":30` | Current revision, findings and next action; optionally wait for pending CI |
| `changeplane_pipeline` | `{"pullRequest":123}`; then OCR JSON as `review` with `requestId` | Exact-range review request or combined advisory review/CI and next action; [engine setup and continuation](opencode-review.md) |

Setup tools neither write files nor open a PR. The existing authorized coding environment applies a reviewed plan against its recorded base revision; regenerate it after policy or target drift. Repository scope, credentials, output directories and coordination enablement cannot be supplied as tool arguments. No tool grants source-write, Guard, approval or merge authority. Setup checks use a different name from the separate team MCP's `changeplane_doctor`.

For clients using `mcpServers`, configure a trusted runtime path:

```json
{
  "mcpServers": {
    "changeplane-read": {
      "command": "node",
      "args": ["/absolute/path/to/changeplane/bin/changeplane.js", "mcp"],
      "env": { "CHANGEPLANE_REPOSITORY": "OWNER/REPO" }
    }
  }
}
```

For private access, supply a repository-scoped **read-only** `GH_TOKEN` or `GITHUB_TOKEN` through the operator environment or your client's secret mechanism. Do not embed credentials in shared JSON, prompts or committed files. Project MCP configuration is a client configuration surface, not credential isolation. Keep the credentialed process outside any untrusted coding sandbox.

Install the whole [consumer skill folder](../skills/changeplane/SKILL.md) into a skill location supported by your client, such as `.agents/skills/changeplane/` for a compatible client. Review and preserve existing repository instructions. Its guide links remain usable after copying; packaged skills link to their exact source revision. Tell the agent the separate runtime's absolute path. Installing the skill does not install a command, configure MCP or connect a repository. Root `AGENTS.md` is for contributing to ChangePlane itself.

Ask the agent to inspect one PR, read the reported revision and next action, and reassess after any change. The complete JSON remains the default CLI output; `--format text` is a human summary and `--format compact` omits the repeated full handback while retaining findings, revision and advisory authority. Summaries cannot replace full evidence verification.

For already configured coordination, use the [separate team MCP](repository-team.md#cursor-and-other-mcp-clients). Existing eight-tool clients retain their interface. These read-only tools do not activate that operator. Protocol and fixture tests do not establish live Cursor installation, native Origin access or process-level credential isolation.

## Inspect your repository

1. Choose one existing CI **job name** that checks meaningful behavior, not the workflow display name or a linter alone. For a matrix, bind an exact unique expanded job name.
2. Open a configuration PR adding `.changeplane.json` using [this policy](../examples/community/policy.json). Replace `Behavior` and `.github/workflows/ci.yml` with your exact job and workflow path. Review and merge that PR. Never source assurance policy from the PR being assessed.
3. Open a normal, same-repository PR targeting the default branch. Let its CI complete, then run:

```sh
node bin/changeplane.js inspect YOUR_ACCOUNT/YOUR_REPOSITORY 123
```

Public GitHub API access works without a token within GitHub's rate limit. For private repositories or higher limits, supply `GH_TOKEN` or `GITHUB_TOKEN` through your process environment or a secret manager. Prefer a fine-grained token scoped to the selected repository with **Contents: read, Pull requests: read, Checks: read, Actions: read**, plus implicit Metadata read. Organization approval/SSO may apply. Never paste the token into commands, configuration, issues or screenshots.

The collector reads repository/PR metadata, changed filenames, one default-branch policy file, workflow runs and current-attempt job states. It makes GET requests only to `api.github.com`, refuses redirects, never executes PR code and never sends data to ChangePlane. GitHub API responses may include diff data; that data is discarded and is not included in the assessment. No source-code context is forwarded to an agent or model.

The live report records the trusted default-branch SHA as `baseSha`, the exact PR `headSha`, policy/input digests and run/attempt identifiers. It double-reads evidence and rechecks the PR and default branch; drift returns unavailable. State can still change after the last read. Keep your existing GitHub merge controls.

### Wait for pending CI

```sh
node bin/changeplane.js inspect OWNER/REPO 123 --wait 30 --format compact
```

`--wait` accepts 1–60 seconds. When pending CI is the only finding, the reader reassesses about every ten seconds within one shared sixty-second/200-request budget. Completed evidence returns a fresh assessment. Failed, missing, ambiguous or protected evidence returns immediately with its next action; waiting does not rerun CI or repair code. A changed PR identity, head, policy or target revision ends the call without carrying success across revisions.

The `wait` field records inspections and either `completed` or `action_required`; it confers no authority. Deadline expiry returns `UNAVAILABLE` / `WAIT_TIMEOUT` (exit 2), even if an earlier snapshot existed. Ctrl-C cancels CLI waiting and returns `COLLECTION_CANCELLED`; in-flight reads and retry backoff are aborted. Provider failures and long rate limits also stop the call with their specific next action.

MCP uses the same bounded wait through `waitSeconds`. Choose a wait shorter than your client's request timeout (for example, 30 seconds). MCP calls are processed serially; protocol cancellation notifications do not interrupt a running call. The deadline bounds it, and terminating the server process stops it. Your existing agent runtime decides whether and when to inspect again after timeout, restart or new commits; ChangePlane does not launch or wake agents.

## Run in GitHub Actions

Copy the [example workflow](../examples/changeplane-community.yml) to `.github/workflows/changeplane-community.yml` in a configuration PR. Set `workflows: [CI]` to the exact name of your existing CI workflow. In `.changeplane.json` on the default branch, bind your required check to its exact job name, publisher and workflow file. Have a person review both files. Keep the assessment advisory.

Upgrading an existing installation? Replace only the old assessment step's `uses` value with `LeChiffreVol2/changeplane-oss/community@80f3f998214738729d4265b20264aa590bbda1fc`. Keep the four read permissions and `token: ${{ github.token }}`. No access to another private repository, personal access token or installation key is needed. Use the public Action SHA even when the CLI's source revision differs. Older immutable downloads generate the historical pin. Review the replacement in a PR before enabling it.

Run a manual dispatch on the trusted default branch with one open PR number. If your organization restricts public Actions, request approval for this exact pin or use [local evaluation](#run-locally). Workflow runs consume the caller's GitHub allowance. Run only the CLI to avoid runner usage.

The template runs after the selected workflow completes and supports manual dispatch with a PR number. It uses a fresh GitHub-hosted runner, **no checkout**, no artifacts from the source workflow, no caches and read-only permissions. A workflow event without one associated PR needs manual dispatch. The reader can diagnose fork PRs from a trusted operator, but automatic fork event wiring remains separately unqualified. Do not expand this job with untrusted scripts or treat its workflow check as a required security publisher.

Outputs:

| Output | Meaning |
| --- | --- |
| `decision` | `EVIDENCE_SATISFIED`, `REVIEW_REQUIRED`, `BLOCKED`, or `UNAVAILABLE` (new source) |
| `assessment` | Single-line JSON containing exact revision, findings, evidence and advisory handback |

The workflow summary shows the decision and finding count. It deliberately omits private paths. Consumers of the JSON must treat findings as untrusted data, protect the output like repository metadata, and check the head again before acting. No automatic comment, artifact upload, proposal, repair or merge is performed.

Protected-path findings remain visible in this original assessment even after a human decision. The optional pipeline reports that decision separately; it does not rewrite the Action or publish Guard. Keep behavioral CI and native repository review rules as merge requirements, rather than requiring this advisory assessment to turn every protected change green.

## Embed the evaluator

```js
import { assess } from './community/core.js';

const assessment = assess(snapshot);
// Consume assessment.findings and assessment.handback as data.
// assessment.authority.guardPublished is always false.
```

The snapshot shape is demonstrated in [satisfied.json](../examples/community/satisfied.json): `schemaVersion: 1`, full lowercase `baseSha`, `headSha`, `currentHeadSha`, `policy`, `files`, and `checks`. Optional `plannedPaths` uses exact paths or terminal `/**` rules. If omitted, scope is inferred from the changed paths and is not proof of prior intent. Policy changes, tests and manifests remain protected regardless of inferred scope. Arbitrary supplied approvals cannot clear a finding. Check timestamps cannot choose between duplicate evidence; ambiguity blocks the assessment.

CLI exit codes are 0 for satisfied evidence, 1 for findings and 2 for invalid/unavailable input. They describe this assessment only. Do not translate exit 0 into a Guard, certification or merge approval.

## Limits and troubleshooting

| State | Safe consequence | Next action |
| --- | --- | --- |
| Missing policy / GitHub 404 | No assessment | Merge the policy on the default branch; verify token access |
| Pending, failed, skipped or wrong-workflow evidence | Review required | Complete the correct CI job and reassess |
| Protected tests/workflows/manifests changed | Review required | Obtain human review through your existing GitHub process |
| Duplicate matching evidence/jobs | Assessment blocked or unavailable | Give the behavioral job one unambiguous identity |
| Head, base or workflow changed during collection | No assessment | Rerun against the current revision |
| API limit, permission or provider failure | No assessment | Restore access or wait for GitHub's rate-limit reset |
| `WAIT_TIMEOUT` / `COLLECTION_CANCELLED` | No settled assessment | Inspect current state when CI progresses or the operator resumes |
| More than 100 runs/checks/jobs for a queried revision | No assessment | Narrow the workflow/evidence footprint; the reader does not silently truncate |

Other limits: 3,000 changed files, 20 required checks, 64 KB trusted policy, 1 MB offline input, 15 seconds per network request, five-minute timeout in the provided workflow. The new source permits at most three safe-read attempts within a sixty-second/200-request reader budget. Long rate-limit guidance returns unavailable. `inspect` and `pipeline` are stateless; opt-in `follow` saves private local continuation state. Opt-in team commands maintain repository-owned Git metadata and offer bounded observation; the reviewed team template supplies GitHub scheduling.

GitHub.com personal accounts and organizations, including Enterprise Cloud, can use the same reader. Private access depends on your GitHub account and organization policies. GitHub Actions usage is billed by GitHub under your own plan; ChangePlane charges nothing for Open Source. Team writes exclude forks. Fork and GitLab readers have narrower scope. Treat their output as diagnostic evidence. GHES, Merge Queue assessments, hosted Guard publication, automatic source repair and supported full-controller self-hosting remain outside this open-source release.

See [team qualification](repository-team-qualification.md) for the conditions exercised in team workflows.

## Uninstall and data

Remove the assessment workflow and its policy through your normal configuration review. Revoke any token created only for the CLI. Delete local reports if desired. There is no ChangePlane account or server-side assessment history to remove. If you joined the separate [optional OSS study](analytics.md), withdraw before deleting your local session. GitHub retains workflow metadata and logs according to your repository settings. Keep reports and credentials on your own machine. Never post private evidence in public issues.

For team uninstall, stop participating writers and the observer first. Preserve any worktrees and active task branches. After the owner has confirmed no writers remain, archive the coordination history or remove `changeplane/team-state` through the repository’s normal maintenance process; remove operator credentials and configuration. Do not delete another developer’s worktree or active reservation as a cleanup shortcut.
