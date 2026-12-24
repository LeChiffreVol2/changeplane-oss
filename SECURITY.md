# Security and trust

Use a trusted checkout outside the code under review. Do not run scripts from an untrusted pull request to verify that same request. Keep tokens and evidence on the operator's machine. Start with redacted data and read-only access. Verify required CI on the current head before relying on a result.

If a pin or snapshot differs, stop using it and verify the source independently. A local digest cannot authenticate the author. Discard stale decisions after any commit, rerun or change in policy.

Do not post credentials, private repository details or vulnerability evidence publicly. Use the repository's private vulnerability reporting option if available. Otherwise request a private channel without including sensitive details. No response deadline is promised.
