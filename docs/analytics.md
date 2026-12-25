# Optional product analytics

**Off by default.** The landing page runs without a tracking script. The CLI has no analytics endpoint, upload, background job or account requirement. You can use every check without participating. Only run these commands yourself, in a trusted terminal with a private home on macOS or Linux. Keep this feature out of shared accounts, agents, CI and shell startup files.

## Choose what to record

The purpose is to learn how people find ChangePlane, start using it, return and judge a finding. Starting creates a 30-day local session. Recording a check needs a flag each time. Exporting requires separate consent. No command here sends the report anywhere.

From the checkout, review the choices first.

```sh
node bin/changeplane.js analytics --help
node bin/changeplane.js analytics status
```

If you found the project through its website and used a Git clone, you can choose to start with the following command. Substitute your actual answers. Use `owner` for project maintainers and `synthetic` for practice. Only `external` sessions enter the summary.

```sh
node bin/changeplane.js analytics start external website clone --consent
```

| Stage | Evidence and limits |
| --- | --- |
| Discovery | Your choice of `website`, `github`, `search`, `community`, `agent`, `referral`, `direct` or `unknown`. This cannot measure visitors who never ran the CLI. |
| Acquisition | You reached the CLI and report `clone`, `install`, `archive` or `other`. You can omit the method and later run `analytics acquired install` if applicable. An unanswered method remains unknown and pauses measurement. |
| Activation | First completed, explicitly selected PR assessment, including assessments that find problems. A saved example, setup plan, failure to read evidence or stale head rejected by the reader cannot activate a session. |
| Retention | Another measured PR in the same project and mode. Commits on one PR count once. You can answer separately whether the first different PR was your very next PR. Unmeasured work and other checkouts are invisible. |
| Value | You can say whether an actual finding helped. Pending CI alone, an absent local policy or the absence of an optional CI file alone will not prompt you. One answer per session. An unanswered question stays unknown. |

For a local PR use your own number and the same checkout on its committed topic branch. Keep the number unchanged across fixes. Follow the trusted default branch instructions in the [local review guide](local-pr.md).

```sh
node bin/changeplane.js check-local "../my-project" --measure-pr 17 --format text
```

For the next PR, switch branches and replace 17 with its number. Local numbers are self-reported. Linked worktrees share a scope. A separate clone starts a different scope. Alternatively, add `--measure` to an authorized `inspect` or `onboard` check you already intend to run. These existing commands read GitHub. Analytics reuses their completed assessment without another request. It never enables access or initiates an assessment. The first measured check fixes the scope and mode for the session.

A measured check can print a short question to standard error. Run `node bin/changeplane.js analytics useful yes CODE` or `node bin/changeplane.js analytics next no CODE`, replacing CODE with that question's code and choosing `yes` or `no`. Answer before the next measured check. Each question applies only to that result. Skipping a question has no effect on verification. The ordinary PR report can contain project details. Keep it private.

## Preview, export and stop

```sh
node bin/changeplane.js analytics preview
```

The preview shows the exact proposed fields inside `preview`. Only if you want a local copy, run `node bin/changeplane.js analytics export --consent`. It replaces `~/.changeplane-analytics/report.json`. Inspect this file before deciding whether to share it privately. Never send the folder, terminal output, or session file. Never post reports in public issues.

- A report contains a schema version, a random session identifier, cohort, channel, acquisition method, assessment mode, distinct PR and finding flags, and optional answers. The identifier links updates within this session. A recipient could associate them with you. Treat reports as private, even when they contain no direct identifiers.
- Locally, `session.json` also contains a random key, consent and update times, keyed tags for one project and up to two PRs and temporary question codes. Local scope uses filesystem metadata for the common Git directory. GitHub scope uses numeric IDs. Codes are bound to a measured revision. Analytics saves no project names, code, diffs, paths, branches, raw identifiers, commit hashes, messages, keys for other services, URLs or free-form responses. The separate `--remember` comparison feature is unaffected.
- Files use owner-only permissions. They are not encrypted by this feature. Use a trusted home outside Git. A session stops accepting events after 30 days. Expired state and its managed report are removed at the next session access. Idle files can remain on disk until then.
- To erase managed files now run `node bin/changeplane.js analytics stop`. For previously shared data, **before stopping**, use `node bin/changeplane.js analytics withdraw --consent` to end the session and replace the report with a withdrawal for that ID. Only a recipient who receives the notice can apply it. Keep the notice until handled, then use `stop`. Neither command can recall copies, backups or prior summaries.
- If storage is busy or unsafe, the review still runs. A failed analytics command exits 2. Check the private permissions and close other writers. After an interrupted write, verify all processes have exited before removing an empty `busy` directory inside the private folder. Use `stop` to discard partial state. Never loosen permissions to recover a report.

## Summarize voluntary reports offline

Use a dedicated physical directory outside Git owned by you (mode 0700). Include only unchanged, owner-only (0600), single-link JSON reports or withdrawals. Use neutral filenames. Keep the inputs private. Run `node bin/changeplane.js analytics summarize /absolute/private/inbox`. No external service is required. Process at most 10,000 records of 1 KiB each per run. A malformed report, unexpected file, conflicting updates or unsafe permission stops the whole summary.

A withdrawal overrides prior reports regardless of order. Apply it to all retained input copies, rerun the summary and discard superseded data. Keep the withdrawal with batches that can still receive older copies. Delete inputs when the analysis ends. Only one latest consistent snapshot per external session counts. Reports are voluntary, unauthenticated and subject to selection bias. Count sessions, never infer unique people, verified installs, correctness, week-four retention or willingness to pay.

Each visible metric includes count, denominator and fraction. Acquisition uses all participating sessions. Activation uses declared acquisitions. Repeat and finding rates use activated sessions separately by mode. Response rates use eligible sessions. Confirmation and usefulness rates use answered questions. Groups under five and metrics with fewer than five observations on either side are hidden as `null`, including unanimous answers. Treat missing rates as unknown. This threshold cannot prevent inference across overlapping summaries. Never publish small-group comparisons or row-level data.
