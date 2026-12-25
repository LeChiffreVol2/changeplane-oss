# Optional product analytics

**Off by default.** The landing page runs without a tracking script. The CLI only contacts the OSS study after a separate choice to share. No daemon or account is required. You can use every check without participating. Only run these commands yourself, in a trusted terminal with a private home on macOS or Linux. Keep this feature out of shared accounts, agents, CI and shell startup files.

## Choose what to record

The purpose is to learn how people find ChangePlane, start using it, return and judge a finding. A local session lasts 30 days. Each measured check needs a flag. The local commands below never send your data. A separate time-limited study offers automatic delivery.

From the checkout, review the choices first.

```sh
node bin/changeplane.js analytics --help
node bin/changeplane.js analytics status
```

If you found the project through its website and used a Git clone, you can choose to start with the following command. Substitute your actual answers. Use `owner` for project maintainers and `synthetic` for practice. Only `external` sessions enter the summary. This example is local only.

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

## Optional automatic delivery for OSS research

The **local-only** choice above remains available. Earlier consent never carries over. To take part remotely, start a **new** external session instead. The study runs from December 26, 2026 at 00:00 UTC until January 25, 2027 at 00:00 UTC, even for late joiners. Read these details before you decide.

- The CLI first checks a fixed permission file at `changeplane-oss.vercel.app`. Only the exact approved study can send to `changeplane-oss-consent.vercel.app/api/participate` over HTTPS. Vercel processes network metadata including IP, time and headers and may retain operational or security logs. See [Vercel privacy](https://vercel.com/legal/privacy-policy). The application does not record IP addresses, raw requests or user agents. Participation is pseudonymous.
- Enrollment, a newly declared method, progress from explicitly selected checks and answers automatically send the latest seven choices and flags in the table above. No manual file transfer. An update also contains a fixed study name and a random private capability to update or withdraw that session. Keep it secret. No GitHub token, local key, report ID, project name, code, diff, path, SHA, PR number, question code or free text is sent. The website has no tracking script.
- A separate US private store holds encrypted snapshots keyed by a server-generated pseudonym. It keeps only the latest state per session for each of three reporting windows, based on receipt time. There are at most 64 places including withdrawn sessions. Daily processing computes restricted summaries at days 7, 14 and 30. The operator sees thresholded results. An operator controlling the service and its keys could access the underlying data. These reports measure participating sessions only.
- At close the next successful daily run discards session records and retains the aggregate for about 30 days. If cleanup cannot run, the store also has an expiry set for around two to three days after close. Provider retention, outages, backups and copies may differ. This is an OSS research study with no link to billing, Business, PR decisions or access rights.

If you accept these terms, choose your actual channel and acquisition method. Only the following enrollment form turns on sending.

```sh
node bin/changeplane.js analytics start external website clone --share --consent
```

Use the same measurement flags and answer commands above. Ordinary reviews, status and preview stay offline. `analytics preview` shows the shareable choices without the private capability. Export is disabled in this mode. Check `analytics status` for confirmation. A network failure does not affect the assessment. An unconfirmed snapshot may have arrived. The next selected update sends the latest state. For an unchanged pending snapshot, retry on a selected check or run `analytics retry --consent` after one minute and again after ten minutes. There are at most three attempts per state. The CLI never retries in the background.

**To withdraw before close**, run `node bin/changeplane.js analytics withdraw --consent`. This stops local measurement first and sends only the study name, deletion capability and a deletion marker. The service removes the session from retained summaries and keeps a pseudonymous deletion marker to reject replay until close. If the response is unconfirmed, repeat the same command when online. Only the revocation receipt remains locally until success, local deletion or expiry on access. The separate `analytics stop` command immediately deletes local files only. It destroys your ability to withdraw remotely. After final aggregation individual removal is no longer possible.

## Local sessions only — preview, export and stop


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
