# Check your own branch offline

Start in a verified ChangePlane folder with Git and Node.js 22.18+ or 24. Keep the project you are reviewing in a separate folder. You can skip npm, authentication and GitHub Actions.

## One command for the next PR

Check out each topic branch in your project. Keep the verified ChangePlane folder. On macOS or Linux, you can opt in to a local comparison from the first review. In the ChangePlane folder, replace the project path and repeat this command on every visit. If your trusted default is trunk, add `--default-ref refs/heads/trunk` from the first run.

```sh
node bin/changeplane.js check-local "../my-project" --remember --format text
```

| When | What to do |
| --- | --- |
| First PR | Check **Head**, **Trusted base** and the full file list. Exit 1 is expected without CI. Only committed edits count. |
| Fix on the same branch | Run the same command. It compares with the last check and keeps the entire branch in view. |
| Different PR | Switch to its own branch. Repeat the command. Never copy the old `--since` or CI file. Use a fresh `--ci FILE` for the new commit if you use CI. |
| Default branch is trunk | Add `--default-ref refs/heads/trunk` every time, only after confirming the default. No branch is selected by guessing. |
| New shell after [offline installation](community.md#install-the-command) | From your project run `"$HOME/changeplane-local/bin/changeplane" check-local . --remember --format text`. No PATH change is required. |

`--remember` keeps only the last reviewed base and head IDs in an owner-only file under `~/.changeplane-reviews`, keyed by a hash of the checkout path and branch. It stores no CI reports or decisions. Commit IDs may be sensitive. Remove the dedicated directory when no review is running to clear all comparisons. Without this flag the command never reads or saves these hints. No information is sent anywhere.

A changed base or rewritten history starts a full review. A repeat on the same commit checks evidence again. Branch names do not identify GitHub PRs offline. For stacked changes or reused branch names, omit both `--remember` and `--since` to skip any comparison. A failed assessment (exit 2) cannot establish a reviewed result. If private storage is unavailable or an interrupted write left a lock, omit `--remember` and inspect the full diff. Use a named branch to resume comparisons.

## First review without saving anything

Switch your project to its topic branch and commit your work there. In the ChangePlane folder replace the example path with your project directory.

```sh
node bin/changeplane.js check-local "../my-project" --format text
```

Read **Head** and **Trusted base** first. Check them against the PR you intended to review. The command compares committed HEAD with the common ancestor of the cached default branch. It reads policy and mapping from the cached default tip. It never fetches, executes project tests, or reads CI from your environment. Uncommitted and untracked changes are excluded. For offline use, choose a trusted local clone with the required Git history.

- **No policy or CI yet?** Expect `REVIEW_REQUIRED` and exit 1. Inspect the file list and suggested tests. Run trusted tests separately in your own safe environment. You can repeat the check without setting up CI.
- **Wrong default branch?** The default is cached `origin/HEAD`, falling back to `main`. For a repository you know uses trunk, add `--default-ref refs/heads/trunk`. The older `CHANGEPLANE_IMPACT_DEFAULT_REF` environment variable also works. If both are set, they must agree. Never select a topic branch as the policy source.
- **No diff?** Check that you passed your project directory, have commits on the topic branch and have the common ancestor locally.
- **Impact gaps?** Import hints and optional operation mappings can be incomplete even when required CI matches. Review all changed paths. A test suggestion does not mean it ran.

## Return after a fix

For a manual comparison without `--remember`, use `--since` on that PR only. To see what changed since the first review, use the full 40-character Head from that review.

```sh
node bin/changeplane.js check-local "../my-project" --since PREVIOUS_HEAD_SHA --format text
```

This adds the intervening diff. It keeps all protected files in the full review. If a rebase removed that ancestor, omit `--since` and review the entire branch. This manual form saves no state. For the next PR omit `--since`, including when the previous fix is already in the base. For a local command that works from other directories, follow [Install the command](community.md#install-the-command). In a new shell use the full path `"$HOME/changeplane-local/bin/changeplane"` or export `PATH="$HOME/changeplane-local/bin:$PATH"` again.

## Bring independent CI

A repository owner must review the default branch's `.changeplane.json`. See [example policy](../examples/community/policy.json). Match exact job names, publishers and workflow paths. Keep all existing required checks and protected paths.

If you have no independent CI reader, stop at the path review. You can try the practice exercise below entirely offline. A pre-existing authorized GitHub reader can also use `inspect` for a live review, which consumes GitHub API requests.

Have your independent CI reader export one UTF-8 JSON object outside the project. Use the actual reviewed scope and the complete set of latest attempts. This example only illustrates the shape. Its values are expired.

```json
{
  "baseSha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "observedMs": 1700000000000,
  "plannedPaths": ["src/cart.js"],
  "checks": [{
    "name": "Unit tests",
    "source": "github-actions",
    "workflowPath": ".github/workflows/ci.yml",
    "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "status": "completed",
    "conclusion": "success"
  }]
}
```

Use the current default tip and topic head. Each job retains its own original SHA. `observedMs` is the time the independent reader checked CI, in Unix milliseconds. Never refresh a stale file by editing its timestamp or SHA. Use the accepted plan for `plannedPaths`. Git supplies the actual files. The file cannot replace the default policy or supply approval. Raw GitHub responses and user-entered local test results are unsuitable.

```sh
node bin/changeplane.js check-local "../my-project" --ci "../review/checks.json" --format text
```

After a fix, keep the same trusted project path and replace the CI export. This example assumes the first review also used `--remember`.

```sh
node bin/changeplane.js check-local "../my-project" --remember --ci "../review/new-head.json" --format text
```

A matching file is still an unauthenticated snapshot. The command cannot prove that a producer included every rerun, that tests actually exercised the behavior or that the default branch cache is fresh. For a GitHub Actions export, the independent reader must verify repository identity and publisher, select the latest run and attempt per required workflow, then include its exact job and head. Never select an older successful attempt when a newer one is pending. Recheck the identities and state after collection. Use a secure channel for the file.

The reader rejects changed base or head, an observation over five minutes old, future times, invalid input and missing trusted policy. It ignores other revisions' jobs and reports their names and SHAs. Re-export after a rerun or new commit. Use `--format json` for the complete local report. Keep file paths, job names and inputs private.

| Exit | Meaning |
| --- | --- |
| 0 | Supplied PR evidence matched locally. Verify its origin, current GitHub state and actual behavior before relying on it. |
| 1 | Review required or blocked. Inspect the specific paths or checks. |
| 2 | No current assessment. Correct the indicated input and rerun. |

`evaluate snapshot.json` replays a saved ChangePlane snapshot including its recorded policy and head. It cannot tell whether the branch has moved. `inspect` uses authorized GitHub reads. None of these commands approves delivery, publishes a Guard or merges code.

### Reuse an existing inspection

If an independent operator already uses the GitHub reader, opt into the export on that same inspection. Use the approved plan and the existing trusted read function. This is an integration example for the collector. Its usual GitHub reads still apply. The export adds no requests and starts no workflows.

```js
import { inspectPullRequest } from './community/github.js'
import { writeFileSync } from 'node:fs'

export async function collectOnce(repository, number, plannedPaths, read, newFile) {
  if (typeof read !== 'function') throw new Error('Supply the trusted reader')
  const report = await inspectPullRequest({
    repository, number, plannedPaths, read, includeLocalCI: true
  })
  writeFileSync(newFile, JSON.stringify(report.localCI), { mode: 0o600, flag: 'wx' })
  return report
}
```

Keep the file in a private directory outside the PR. Confirm the checkout, repository and PR identity separately. Use the original report for review comments and the live observation. The exported job list carries no approval or authenticated identity.

## Practice a second review

Use this separate exercise to learn the difference between CI and orders actually saved. All inputs, PRs and CI here are synthetic. On macOS or Linux choose a new, empty, private folder outside Git. Keep the same folder for all three rounds.

```sh
practice=$(mktemp -d)
printf '%s\n' "$practice"
node examples/factory-retry/practice.mjs "$practice" 1 --ask-return
```

Compare **Intents** to **Results**. For this exercise enter `1` at the prompt to request a fix. An entry SHA and exit 1 confirm a recorded return. Blank input skips saving. In another shell set `practice` to the path printed above and reopen the ChangePlane folder.

```sh
node examples/factory-retry/practice.mjs "$practice" 1 --last-return
node examples/factory-retry/practice.mjs "$practice" 2 --ask-return
```

The second revision is still flagged. Enter `1` again. Then compare the third revision.

```sh
node examples/factory-retry/practice.mjs "$practice" 3
```

Expect two prior returns, **Check again** and 22 results for 22 intents. Issuing the same confirmed request twice never adds a round. For noninteractive practice only, substitute `--record-return 1` for each prompt. Each new sample takes about two seconds to collect. The exercise writes synthetic exports, fresh CI files and pins inside the practice folder. Read-only receipt checks leave the recorded history intact. Delete only your disposable practice folder when finished.

For actual delivery, use the [local evidence guide](source-evidence.md#review-an-issue-returned-for-more-changes) with separately reviewed contracts, independent totals, CI and a **different** private history. A sample cannot establish what happened in your service.
