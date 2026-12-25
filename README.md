# ChangePlane Open Source

**Keep GitHub. Let agents ship.**

Check a pull request locally without GitHub Actions. See committed files and suggested tests. With independent records you can also verify the outcome even when CI passes.

A checkout should save one order. CI passed and the service replied once. Did a retry save a second order?

**[Compare both runs in your browser](https://changeplane-oss.vercel.app/)** · [Check your own branch](#check-your-own-branch) · [Documentation](docs/README.md) · [Apache-2.0](LICENSE)

## Try it in one minute

Use Git and Node.js 22.18+ or 24. Clone into a new folder. After cloning, the example runs offline with Node built-ins. No npm install, account, model key or Actions run is needed.

```sh
git clone --depth 1 https://github.com/LeChiffreVol2/changeplane-oss.git
cd changeplane-oss
node examples/verify-retry.mjs
```

The example runs the PR evaluator and checks three synthetic destination snapshots. It focuses on one request with four attempts and one reply. The same PR evidence returns `EVIDENCE_SATISFIED` every time.

| Orders saved | Outcome | Who acts next |
| --- | --- | --- |
| 2 | `INVESTIGATE` | The service owner reconciles the duplicate. |
| 1 | `NO_SIGNAL_OBSERVED` | The reviewer checks whether the sample covers the intended behavior. |
| Unknown | `INCOMPLETE` | The service owner supplies the missing destination records and reruns the check. |

[Link directly to the duplicate order](https://changeplane-oss.vercel.app/guides/duplicate-orders/#duplicate) and reproduce just that result with `node examples/verify-retry.mjs --case duplicate`. For the other two cases use `--case fixed` or `--case ack`. Use the current Git checkout for these examples. Historical archives predate them.

The example exits successfully when it finishes showing all three cases. For machine-readable output, add `--json`. The [example source](examples/verify-retry.mjs) reads synthetic records. To check your own data, follow the [local evidence guide](docs/source-evidence.md) with a reviewed contract, redacted records and independent totals.

## Check your own branch

Keep this checkout separate from your project. Replace the path with your Git project on a topic branch with committed changes. ChangePlane uses cached origin/HEAD or falls back to main. **If your trusted default is trunk, add `--default-ref refs/heads/trunk` to every check below.** For a one-off check, run this without saving history. To compare a fix later, [start with --remember](#come-back-for-the-next-pr) instead.

```sh
node bin/changeplane.js check-local "../my-project" --format text
```

Without CI, expect `REVIEW_REQUIRED` and exit 1. Review the paths and run trusted tests separately. This command does not run tests or verify a runtime outcome. Uncommitted edits are excluded. For a fix on this PR only, use `--since` with the previous Head SHA.

[Add independent CI or check a new commit](docs/local-pr.md) · [Practice two returns and reopen a receipt](docs/local-pr.md#practice-a-second-review)

## Come back for the next PR

For optional local comparisons on macOS or Linux, use this from the first check. Repeat it after a fix and on the next branch.

```sh
node bin/changeplane.js check-local "../my-project" --remember --format text
```

Only the last base and head IDs per checkout and branch are kept in `~/.changeplane-reviews`. Every check still reviews the full diff. **New PR?** Switch to its branch, omit `--since` and replace any `--ci` input with a fresh export. If trunk is your trusted default, add `--default-ref refs/heads/trunk` each time.

[Install a reusable command offline](docs/community.md#install-the-command). In a fresh shell inside your project, use `"$HOME/changeplane-local/bin/changeplane" check-local . --remember --format text`. [How comparisons work](docs/local-pr.md#one-command-for-the-next-pr).

## Optional analytics

Analytics is off by default. You can keep a private 30-day record of how you found ChangePlane, the PRs you choose to count and whether a finding helped. For the optional OSS study, a new external session with both `--share` and `--consent` sends selected progress automatically without code, project names or PR numbers. Run `node bin/changeplane.js analytics --help` and [review what stays local, what Vercel processes and how to withdraw](docs/analytics.md).

## More examples

| Reproduce a finding despite green synthetic CI | Run from the checkout |
| --- | --- |
| [Webhook delivery ID changed across retries](https://changeplane-oss.vercel.app/guides/webhook-retries/) | `node bin/changeplane.js import-evidence --example webhook --format text` |
| [Worker missed the callback deadline](https://changeplane-oss.vercel.app/guides/callback-deadline/) | `node bin/changeplane.js import-evidence --example callback --format text` |
| [Account sync saved duplicate messages](https://changeplane-oss.vercel.app/guides/account-sync/) | `node bin/changeplane.js import-evidence --example sync --format text` |

Each command runs a failure, a correction and a missing-records case. To share a reproduction, use the public example link, the command and the public checkout revision from `git rev-parse HEAD` in **changeplane-oss**. Keep your project's SHAs, logs and exports private.

Run all seven sample checks together.

```sh
node bin/changeplane.js import-evidence --example --format text
```

| What you need to know | Evidence to bring |
| --- | --- |
| Did one request write multiple records? | Attempt history and final destination rows |
| Did a webhook retry get a different ID? | The receiver's delivery records |
| Did a callback finish on time? | Callback and final timestamps |
| Did sync combine different messages? | Account boundaries and distinct result ownership |
| Which PR should I check first? | Accepted criteria, current PR heads and required CI |

**Review a fix after two returns** with `node bin/changeplane.js import-evidence --example returns --format text`. A duplicate comes back outside the last request. The exercise runs in memory with synthetic CI. [Set up private history](docs/source-evidence.md#review-an-issue-returned-for-more-changes) after verifying the independent inputs.

Read the [contract and context guide](docs/source-evidence.md) before using a redacted export. An observation cannot authorize acceptance, repair or merge. A missing control stays visible even if CI is green.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Check a saved PR

These examples replay saved values. They cannot detect a new commit. Use [check-local](docs/local-pr.md) to compare a Git checkout with fresh evidence.

```sh
node bin/changeplane.js runtime
node bin/changeplane.js evaluate examples/community/satisfied.json
node bin/changeplane.js evaluate examples/community/failed.json
```

The first assessment exits 0 with `EVIDENCE_SATISFIED`. The second exits 1 with `REVIEW_REQUIRED` by design. These results describe the supplied checks on one commit. A new commit needs fresh evidence. People accept delivery and GitHub controls merging.

## Start with your agent

Keep the verified checkout outside the project you are evaluating. Give your agent the absolute path to the [consumer skill](skills/changeplane/SKILL.md) and this folder. Try this prompt first.

> Run the synthetic retry example offline. Explain what the CI job checked, what the destination recorded and which evidence is missing. Do not change files, contact GitHub or request credentials.

See [CLI and read-only MCP setup](docs/community.md) to inspect your own PR with authorized read access. Start locally to avoid spending runner minutes. Local checks are free for personal and commercial use, including private repositories.

## Use the GitHub Action

Already have an assessment workflow? Replace the assessment step's `uses` value in a reviewed pull request. Keep the `/community` path and the complete public commit SHA.

```yaml
- uses: LeChiffreVol2/changeplane-oss/community@80f3f998214738729d4265b20264aa590bbda1fc
  id: assessment
  with:
    token: ${{ github.token }}
    pull-request: ${{ inputs.pull-request }}
```

### First setup

1. Copy the [consumer workflow](examples/changeplane-community.yml) into `.github/workflows/changeplane-community.yml` in your repository. Set `workflows: [CI]` to the display name of your existing CI workflow. Use a runner with Node 24 Action support.
2. Configure `.changeplane.json` on the trusted default branch. In the example below, **Behavior** is the exact CI job name. Change it and the workflow path to match your project. Keep any existing checks and protected paths. Have a person review both files in a configuration PR.
3. After merge, open **Actions → ChangePlane Open Source → Run workflow** on the trusted default branch. Enter one open PR number. Alternatively, the template runs when the selected CI workflow completes with a linked PR. If no unique PR can be identified, use manual dispatch.

```json
{
  "protectedPaths": { "requireApproval": ["infra/**"], "block": ["secrets/**"] },
  "evidence": {
    "requiredChecks": [
      { "name": "Behavior", "appSlug": "github-actions", "workflowPath": ".github/workflows/ci.yml" }
    ]
  }
}
```

Keep only `contents: read`, `pull-requests: read`, `checks: read` and `actions: read`. Use the calling repository's built-in token. No checkout, personal token, model key or private upstream access is needed. If your organization restricts public Actions, request approval for the [pinned source](https://github.com/LeChiffreVol2/changeplane-oss/tree/80f3f998214738729d4265b20264aa590bbda1fc/community) or use the offline examples above. Runner time and GitHub reads belong to the caller. Use local evaluation to avoid workflow runs.

Read `steps.assessment.outputs.decision` and the step summary. The JSON `assessment` can contain private paths. Treat it as untrusted data and keep it out of logs. The result is advisory. Keep required CI and human review in place. The Action cannot publish Guard, repair code, accept delivery or merge.

| Decision | Next step |
| --- | --- |
| `EVIDENCE_SATISFIED` | Confirm the reported head is still current and follow your review process. |
| `REVIEW_REQUIRED` | Review protected files or finish the missing or failed checks. |
| `BLOCKED` | Resolve the policy conflict and assess the new revision. |
| `UNAVAILABLE` | Check read permissions, PR association and the default-branch policy, then reassess. |

### Generate configuration with the CLI

Run these commands from your verified checkout. Replace `OWNER/REPO` with a repository you are authorized to read. Discovery uses GitHub reads.

```sh
node bin/changeplane.js runtime
node bin/changeplane.js init OWNER/REPO --dry-run --format text
```

Verify the runtime source revision `6e04ec6a0e7e824abc2b9618c2f7e61ac4538f9d`. This identifies the packaged evaluator. The public Git commit identifies this distribution. Use the separate Action SHA shown above for workflows. Select the job with its owner and follow the [setup guide](docs/community.md). Review any configuration in a PR. Leave optional Team coordination off unless you have separately verified access to the observer.

## Reproducibility

- [Runtime inventory](SOURCE.json) · [Offline editions and checksums](docs/offline-editions.md) · [License notices](THIRD_PARTY_NOTICES.md)
- Run the package tests from the checkout with `node --test community/*.test.js tests/*.test.js` on a POSIX shell. Tests use local fixtures and may need local sockets.
- Keep credentials, private reports and vulnerability details out of public issues. Hosted enrollment is paused.
