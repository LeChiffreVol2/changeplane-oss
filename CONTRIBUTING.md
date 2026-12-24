# Contributing to ChangePlane

Start with one observed behavior. Reproduce it using synthetic IDs and a small test under community/. Include a correct control and a missing-evidence case. For performance work, report the runtime, hardware, sample size and slow cases.

Use Node.js 22.18+ or 24 in an isolated checkout. These commands need no registry or account. Some tests use local sockets.

```sh
node examples/verify-retry.mjs
node bin/changeplane.js import-evidence --example --format text
node --test community/*.test.js tests/*.test.js
```

Keep the local runtime dependency-free. Changes to tests, policy, dependency manifests and workflow templates need human review. Keep published assets and pinned Actions immutable. In a review, explain the failing case, exact revision, commands run and remaining uncertainty. Use [the security guide](SECURITY.md) for sensitive findings.
