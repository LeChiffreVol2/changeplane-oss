# ChangePlane documentation

**[Check your own branch offline](local-pr.md)** from a separate trusted checkout. If your trusted default is trunk, add `--default-ref refs/heads/trunk` every time. For a one-off check use `node bin/changeplane.js check-local "../my-project" --format text`. Without CI expect exit 1. To compare fixes, add `--remember` from the first review on macOS or Linux. Repeat on a new branch with fresh evidence.

## Reproduce a failure offline

From the [public checkout](https://github.com/LeChiffreVol2/changeplane-oss#try-it-in-one-minute), use Git and Node.js 22.18+ or 24. No account or install needed. The examples exit 0 when the exercise runs. Read the finding separately from the synthetic CI result.

| Example to open or share | Command | First finding |
| --- | --- | --- |
| [Duplicate orders](https://changeplane-oss.vercel.app/guides/duplicate-orders/#duplicate) | `node examples/verify-retry.mjs --case duplicate` | Two orders for one request |
| [Webhook retries](https://changeplane-oss.vercel.app/guides/webhook-retries/) | `node bin/changeplane.js import-evidence --example webhook --format text` | `DELIVERY_ID_CHANGED` |
| [Callback deadline](https://changeplane-oss.vercel.app/guides/callback-deadline/) | `node bin/changeplane.js import-evidence --example callback --format text` | `COMPLETION_DELAY_EXCEEDED` |
| [Account sync](https://changeplane-oss.vercel.app/guides/account-sync/) | `node bin/changeplane.js import-evidence --example sync --format text` | `RESULT_LIMIT_EXCEEDED` |

For real checks, [map independent records](source-evidence.md#start-with-the-outcome) and [verify CI for the same commit](local-pr.md). Share only a public example link and command. Keep private evidence local.

## Developer guides

Start with your existing coding agent and obtain one useful PR assessment. You review policy and permissions; the agent consumes findings through CLI or MCP. Add coordination when several people or agents work in the same repository.

| I want to… | Read |
| --- | --- |
| Start with my coding agent | [Agent setup](community.md#start-with-your-agent) and [consumer skill](../skills/changeplane/SKILL.md) |
| Reach the first assessment and notify my existing agent | [Onboarding and bounded continuation](agent-continuation.md) |
| Try the product without credentials | [One-minute quickstart](../README.md#try-it-in-one-minute) |
| Install the command and inspect a repository | [Public setup guide](community.md) |
| Use ChangePlane from an agent | [Read-only MCP and skill](community.md#use-with-an-agent) |
| Coordinate my agents or a team | [Operator setup](team-operator.md) |
| Check read-only setup | [Doctor prerequisites](community.md#check-setup) |
| Follow pending CI | [Bounded wait](community.md#wait-for-pending-ci) |
| Continue feedback from my existing reviewer | [GitHub feedback + CI](community.md#use-your-existing-reviewer) |
| Connect review findings, agent fixes and CI | [Optional OpenCodeReview pipeline](opencode-review.md) |
| Diagnose coordination or an interrupted task | [Team doctor and recovery](team-operator.md#recover-an-interruption) |
| Take an issue through repository work and delivery | [Repository lifecycle](repository-lifecycle.md) |
| Find affected operations and candidate tests from local Git | [Automatic PR impact mapping](runtime-signals.md#map-a-pr-locally) |
| Check a delivered issue against local traces | [Runtime outcome checks](runtime-signals.md#check-an-issue-against-runtime-evidence) |
| Review a PR using traces, follow local rollout windows, investigate and rehearse rollback | [Runtime operations and offline exercise](runtime-operations.md) |
| Replay saved CI decisions and verify signed rollout evidence | [Offline guide](runtime-assurance.md) · [เปรียบเทียบกับ Hud หลัง M6](research/hud-gap-review-th.md) |
| Check client resumption, two PRs, combined behavior and release evidence together | [Factory guide](factory-local.md) · [เกณฑ์ตรวจงาน M7–M14](research/factory-evidence-th.md) |
| Test a real model process restart without GitHub or hosted inference | [On-device client trial and replay](factory-native.md) |
| Understand supported platforms and authority | [Limits](community.md#limits-and-troubleshooting) and [coordination](repository-team.md) |
| Inspect delivery evidence | [Verification](automated-verification.md) and [local checks](local-verification.md) |
| Review the scope of testing | [Team qualification](repository-team-qualification.md) and [factory checks](factory-qualification.md) |
| Check distribution terms | [License](../LICENSE), [notice](../NOTICE) and [attribution](../THIRD_PARTY_NOTICES.md) |

## Safety and feedback

Compare your checkout or offline package with the [public distribution](https://github.com/LeChiffreVol2/changeplane-oss).
If the record differs, stop before running any command. Keep private reports, tokens and vulnerability details out of public issues.
Record your runtime revision and a minimal synthetic reproduction for the maintainer. Use a verified private reporting channel for security concerns.

## Public scope

Local evaluation works without GitHub Actions. GitHub retains merge authority.
A person reviews changes and accepts delivery. Hosted enrollment is paused.
