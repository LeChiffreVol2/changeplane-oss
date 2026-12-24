# Two-task delivery exercise

One synthetic GitHub issue asked for two independent changes. The API identifies transient search errors. A retry control coalesces overlapping requests and permits a new request after either resolution or rejection. Each task used a separate Git checkout and branch. The disposable public repository ran standard Ubuntu GitHub Actions without a paid service, model call or stored artifact.

| Live observation on 2026-12-10 | Commit | Actions run | Result |
| --- | --- | --- | --- |
| Setup PR 2 | `5879c8f41e76d07d16c5355f81b1a51159d14bda` | 48508730354 | Workflow succeeded. Both feature cases skipped on the empty setup branch. |
| API PR 3 | `d8e450ed441c35bb5f4d4e21eb4526f29e27b68f` | 48509090122 | API criterion passed. |
| UI PR 4, first head | `50e6099c2bbd0363385ad7c5f50cc6104ce03be8` | 48509206007 | Failed. Two presses started two requests. The same fixture reproduced the assertion locally. |
| UI PR 4, second head | `3b07ce4f538c3cd1984992e6835d4cce14536932` | 48509523659 | Same checkout and branch, descendant commit. The retry criterion passed. |

The local integration commit `f1305c11f585e93aa459cfa440b60d9fa1871bb8` contained both passed heads. Both behavioral cases executed successfully together. The source correction was made in this engineering session. The GitHub exercise did not observe independent coding-model execution, production deployment or a human acceptance receipt. A fresh GitHub PR read after CI showed all three PRs still open. After the runs finished, GitHub confirmed deletion of the disposable repository. Only the synthetic operator in the automated test issued a delivery receipt.

Run the behavioral fixture and the separate protocol test with Node from the source root.

```sh
node --test tests/factory-retry.test.js
node --test --test-name-pattern='one issue, two' community/team-github.test.js
```

The protocol test exercises accepted plan, two reservations, acknowledgement at the failing head, resumption from saved coordination state, descendant-head evidence and explicit per-criterion acceptance against a simulated GitHub API. The live PR exercise above used actual GitHub CI. These observations cover different parts of the delivery path.

## Local coding sessions and restart

The [2026-12-12 process-interruption trial](factory-native.md) adds a receipt-linked restart, a local test merge and an offline replay to the earlier experiment below. Its pull requests are local Git refs. The GitHub observations above belong to a different run.

A separate experiment used two independent on-device Apple Foundation Models sessions on macOS 27.0.1. Each session had its own Git checkout and Codable transcript. The client supplied synthetic task instructions, disabled model tools and exited after every proposal. Each subsequent process restored that workspace's transcript. The operator inspected each proposed ES module, stripped the Markdown fence and ran the independent, unchanged behavioral test. Only the named source file entered each commit. This used existing local model assets and zero hosted model requests.

| Task | Observed revisions and independent checks |
| --- | --- |
| API | Initial `07ac48b458dc82fa75c339254e1e286010c8c508` incorrectly rejected 503. One guided correction on restart produced passing `99b7a9d72925c6ba52a508600661f611dc58624b`. |
| Retry UI | Initial `ca794bc8ad87df0d095c9edb0ad325c9197813da` deliberately issued duplicate requests. First correction `7b1a8ecc4169232cc14aa685ddfae4fe8127840b` attempted to call a Promise. Second correction `37b59eb776312914085ef1fc7d21d56d74441fd5` passed. |
| Combined | Git ancestry included both passing heads at local integration commit `1056fb24ccd15decd8edc01029d52899e9d0ce4d`. Both independent tests executed and passed together. |

The repair prompts included the observed assertion and implementation guidance. All checkouts, commit operations and handoffs in this experiment were operator-driven. These results establish process restart and useful output for the recorded inputs. They do not establish autonomous diagnosis or an unattended client wake-up. The local model heads were separate from the GitHub PR heads in the first table.

The optional [fixture client](../examples/factory-retry/on-device.swift) builds with `swiftc on-device.swift -o proposer` on a supported Mac with the on-device model available. Run `api` and `web` in two separate, private temporary task directories. Inspect the proposal, exercise the behavioral test, then run the corresponding `resume-api` or `resume-web` stage from the same directory. The optional `second-web-repair` stage replays the recorded Promise-call failure only when that exact failure recurs. Each invocation writes a test transcript locally. Model output can vary across system versions. This fixture is independent of the supported production proposal engines.

## Hud capability target

The [comparison updated on 2026-12-12](research/hud-gap-review-th.md) uses Hud's public documentation and ChangePlane's offline exercises. Each capability needs its own reproducible behavior and live qualification before a parity claim.

| Capability | ChangePlane evidence or remaining work |
| --- | --- |
| Runtime sensor and existing observability sources | Current source has an opt-in asynchronous Node wrapper and a local OTLP/JSON trace reader. Automatic function discovery, complete traffic accounting, Python/Java instrumentation, source maps and managed ingestion remain open. |
| Function behavior, impact map and incident forensics | Local impact analysis links changed paths to sampled operations and direct callers. The sensor can record handled exceptions and business failures. Reports group exception classes and show failing child operations. Production-wide caller maps and verified data scrubbing across runtimes require qualification. |
| Production-informed PR review and policy | [Offline replay](runtime-assurance.md) combines local Git, saved CI, deployed and head samples for up to 20 PRs. Live production attribution and enforced runtime policy remain open. |
| Rollout, SLOs, alerts and recovery | [Local monitoring](runtime-operations.md) checks latency percentiles, errors, flag cohorts and direct calls. An operator can require signed inventories for exact builds. The [rollback drill](adr/0010-operator-owned-rollback-controller.md) uses a simulated CD writer. Live observation, notifications, provider integration and independent health evidence remain open. |
| Agent assistance and remediation | Read-only MCP exposes local incident handoffs with PR references and a separate correction comparison. Verified attribution, unattended live-client resumption and independent production recovery still need evidence. |
| Developer and operations surfaces | Local CLI and opt-in MCP expose aggregate signals. Native IDE overlays, runtime query language/API, issue forensics views, scheduled health reports and runtime-based dead-code investigation remain open. |

Hud documents a separate MIT-licensed repository for workflow recipes. Its examples depend on Hud's runtime data and MCP service. A product-wide fork right was not found in the evaluation terms. The ChangePlane implementation in this exercise uses original code and local OTLP exports. [Hud capabilities](https://docs.hud.io/docs/welcome) · [Product and plan comparison](https://www.hud.io/pricing/) · [Recipe license](https://github.com/code-hud/hud-agentic-workflows-recipes/blob/main/LICENSE) · [Evaluation terms](https://www.hud.io/legal/eula/)

## Earlier verification and release status on 2026-12-10

The source run with the opt-in rollback preflight passed 812 unit/integration tests, the benchmark checks, production build, public-data scan and release-claim audit. The packaged community runtime passed 244 checks in a clean extraction. Chromium passed 31 onboarding journeys. The production dependency audit reported 11 findings across the existing dependency tree (5 moderate, 5 high and 1 critical). This exercise added no npm dependency, changed no production deployment and published no release. Dependency remediation and renewed pre-release checks are still required before promotion.
