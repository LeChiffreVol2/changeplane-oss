#!/usr/bin/env node
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { assess, COMMUNITY_VERSION } from './core.js';
import { unavailable } from './transport.js';
import { formatReport } from './output.js';
import { parsePullRequestUrl } from '../src/lib/pr-workspace.js';

const help = `ChangePlane Open Source ${COMMUNITY_VERSION}
Usage:
  changeplane check-local [PROJECT] [--remember | --since PREVIOUS_HEAD_SHA] [--default-ref REF] [--ci FILE] [--format text|json]
  changeplane repository OWNER/REPO [--issue NUMBER] [--format json|text]
  changeplane impact --git [BASE [HEAD]] [--traces SERVICE ENVIRONMENT RUNTIME_SHA FILE] [--format json|text]
  changeplane impact SERVICE ENVIRONMENT RUNTIME_SHA traces.json change.json
  changeplane runtime-review SERVICE ENVIRONMENT DEPLOYED_SHA before.json [BASE [HEAD]] [--candidate head.json]
  changeplane policy-replay DIR [--format json|text]
  changeplane factory DIR [--notify TASK] [--format json|text]
  changeplane factory --review DIR [--github OWNER/REPO] [--format json|text]
  changeplane factory --self-test [--seed UINT32] [--format json|text]
  changeplane factory --pilot-report FILE [--pin SHA256] [--format json|text]
  changeplane monitor DIR [--follow SECONDS]
  changeplane incident DIR [--correction FIX_DIR]
  changeplane rollback-drill DIR --simulate [--health HEALTH_DIR]
  changeplane rollout SERVICE ENVIRONMENT OPERATION BASE_SHA BASE.json HEAD_SHA HEAD.json
  changeplane outcome delivery.json checks.json before.json after.json [--format json|text]
  changeplane local-verify DIRECTORY MANIFEST_SHA256 [--mode rules|auto|apple] [--format json|text]
  changeplane import-evidence SOURCE [--pair SOURCE] [--export PRIVATE_PARENT] [--format json|text]
  changeplane import-evidence --example [webhook|callback|sync|returns] [--format json|text]
  changeplane import-evidence SOURCE --summary --pin CONTRACT_SHA256 [--context FILE FILE_SHA256 [--returns HISTORY SHA256 | --return-store PRIVATE_DIR] [--record-return POSITIONS | --ask-return | --last-return]] [--format json|text]
  changeplane import-evidence SOURCE (--suggest-mapping | --review | --refresh NEXT --pin CONTRACT_SHA256) [--format json|text]
  changeplane offline-review spec|health|sales-drill|compare|draft|history FILE
  changeplane offline-review shadow SOURCE PRIVATE_DIRECTORY
  changeplane evaluate snapshot.json [--format json|text|compact]
  changeplane doctor OWNER/REPO [--format json|text]
  changeplane onboard OWNER/REPO PR_NUMBER [--with-feedback] [--check JOB --workflow PATH] [--wait SECONDS]
  changeplane watch OWNER/REPO PR_NUMBER --codex-thread UUID [--seconds 1–900] [--renew]
  changeplane inspect OWNER/REPO PR_NUMBER [--with-feedback] [--wait SECONDS] [--format json|text|compact]
  changeplane inspect https://github.com/OWNER/REPO/pull/123
  changeplane pipeline OWNER/REPO PR_NUMBER [--review FILE --request-id ID] [--wait SECONDS]
  changeplane follow OWNER/REPO PR_NUMBER [--run-review [--retry-review]] [--wait SECONDS]
  changeplane init OWNER/REPO --dry-run
  changeplane mcp
  changeplane team --help
  changeplane team verify OWNER/REPO ISSUE_NUMBER [--samples CHECKS BEFORE AFTER] [--format json|text]
  changeplane team verify OWNER/REPO ISSUE_NUMBER --signed-rollout DIR [--format json|text]
  changeplane inspect-gitlab GROUP/PROJECT MR_NUMBER
  changeplane --version
  changeplane runtime
  changeplane analytics --help   Off by default. Remote sharing requires separate consent.

From a source checkout: node bin/changeplane.js COMMAND
Existing node community/cli.js commands remain supported.
Start offline with check-local PROJECT --format text. For a saved file, see evaluate --help.
For GitHub, start with doctor, then init --help to prepare one reviewed configuration PR.
Doctor checks prerequisites, not current PR evidence. Exit 1 means setup is needed.
Inspect --wait accepts 1–60 seconds, waits only for pending CI and stops on findings,
revision changes, timeout or provider failure. Ctrl-C cancels without an assessment.
MCP uses CHANGEPLANE_REPOSITORY for read-only setup checks, plans and PR assessment.
Team coordination is opt-in; team --help documents its separate operator.

The core has zero dependencies and needs no model key. Optional pipeline review is
run separately with the operator's enabled OpenCodeReview engine and model access.
Use --with-feedback on onboard/inspect to read existing GitHub reviews and inline
comments alongside CI. No new review is started; coverage and resolution are unknown.
GitHub readers use fixed-origin GET requests only. See pipeline --help.
Set GH_TOKEN or GITHUB_TOKEN in the process environment for private read access.
The GitLab reader is a candidate; live qualification and enforcement are separate.
Assessment JSON is the default. Exit 0: advisory evidence satisfied; 1: findings;
2: invalid/unavailable input. No Guard, repair or merge authorization.
`;
const setupHelp = `Prepare one reviewed ChangePlane setup pull request:
  changeplane init OWNER/REPO --dry-run [--pr NUMBER]
  changeplane init OWNER/REPO --check "Behavior" --workflow .github/workflows/ci.yml --dry-run
  changeplane init OWNER/REPO --check "Behavior" --workflow .github/workflows/ci.yml --output NEW_DIRECTORY

Options:
  --pr NUMBER        Discover CI jobs from an open PR instead of current default-branch CI.
  --check NAME       Exact meaningful behavioral job, selected by the repository owner.
  --workflow PATH    Its trusted default-branch workflow path. Required with --check.
  --coordination     Also prepare the optional observer and review relay, for solo agents or teams.
  --max-active N     Coordination capacity 1–20; preserve existing capacity or default to 3.
  --dry-run          Print the plan only (default). No local or GitHub writes.
  --output DIRECTORY Stage reviewed-plan files in a NEW directory with an existing parent.
  --format text      Human summary. JSON is the default complete plan.

Existing policy requirements and protected paths are preserved. Different existing
workflows block generation. No code executes, credential is created, PR is opened,
or repository is installed. Templates use the committed runtime's exact SHA.
Exit 0: plan prepared; 1: choose a CI job; 2: invalid/unavailable setup.
`;

function setupOptions(args, SetupError) {
  const [repository, ...rest] = args;
  const options = { repository };
  const names = { '--pr': 'number', '--check': 'check', '--workflow': 'workflow', '--max-active': 'maxActive', '--output': 'output' };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const name = flag === '--coordination' ? 'coordination' : flag === '--dry-run' ? 'dryRun' : names[flag];
    if (!name || Object.hasOwn(options, name)) throw new SetupError('SETUP_INPUT_INVALID');
    if (['coordination', 'dryRun'].includes(name)) options[name] = true;
    else {
      const value = rest[++i];
      if (!value || value.startsWith('--')) throw new SetupError('SETUP_INPUT_INVALID');
      if (['number', 'maxActive'].includes(name) && !/^[1-9][0-9]*$/u.test(value)) throw new SetupError('SETUP_INPUT_INVALID');
      options[name] = ['number', 'maxActive'].includes(name) ? Number(value) : value;
    }
  }
  if (options.output && options.dryRun) throw new SetupError('SETUP_INPUT_INVALID');
  return options;
}

// Analytics is never a prerequisite for a verdict. Don't load it or open the
// home directory during ordinary checks. Never pass a report to the recorder.
async function beginMeasurement() {
  try {
    const {ticket,record} = await import('./analytics.js');
    const id = ticket();
    return async input => process.stderr.write(await record(id,input));
  } catch { return null; }
}
async function measureSafely(save, input) {
  try {
    if (!save) throw new Error();
    await save(input());
  } catch {
    process.stderr.write('Analytics skipped. Check consent, acquisition, scope and storage with analytics status. Assessment unchanged.\n');
  }
}

let format = 'json', command;
try {
  const argv = process.argv.slice(2);
  const index = argv.indexOf('--format');
  if (index !== -1) {
    format = argv[index + 1];
    argv.splice(index, 2);
    if (!['json', 'text', 'compact'].includes(format) || argv.includes('--format')) throw new Error('USAGE_INVALID');
  }
  const args = argv.slice(1); command = argv[0];
  if (!command || command === '--help' || command === '-h') process.stdout.write(help);
  else if (command === '--version' && args.length === 0) process.stdout.write(`${COMMUNITY_VERSION}\n`);
  else if (command === 'runtime' && args.length === 0) process.stdout.write(JSON.stringify({
    version: COMMUNITY_VERSION, sourceRevision: (await import('./setup.js')).setupRuntime().revision,
    capabilities: ['check-local', 'analytics', 'import-evidence', 'evidence-context', 'local-verify', 'offline-review', 'repository', 'rollout', 'impact', 'git-impact', 'outcome', 'runtime-review', 'policy-replay', 'signed-inventory', 'monitor', 'incident', 'rollback-drill', 'factory',
      'issue-lifecycle', 'verify-issue', 'inspect', 'native-feedback', 'doctor', 'init', 'onboard', 'watch-codex', 'pipeline', 'follow', 'human-review', 'isolated-review', 'mcp', 'team'],
    nextAction: 'Start offline with check-local PROJECT --format text. For another PR use its branch and fresh evidence. For authorized GitHub reads use onboard OWNER/REPO PR_NUMBER --format text.',
  }, null, 2) + '\n');
  else if (command === 'analytics' && index === -1) {
    await (await import('./analytics.js')).analyticsCommand(args);
  } else if (command === 'check-local') {
    const enabled = args.includes('--measure-pr');
    const save = enabled ? await beginMeasurement() : null;
    const local = await import('./check-local.js');
    const result = local.localCommand(args, format);
    if (enabled && result?.pr) await measureSafely(save,() => local.measurement(result));
  } else if (command === 'evaluate' && args.length === 1 && args[0] === '--help') {
    process.stdout.write(`changeplane evaluate SNAPSHOT.json [--format json|text|compact]
Replay a saved ChangePlane snapshot. This does not refresh the PR or consult Git.
See examples/community/satisfied.json for schema 1. Raw GitHub API responses are unsupported.
To check your own branch, run check-local PROJECT --format text. See docs/local-pr.md.
Exit 0 for matching evidence, 1 for findings, 2 for unavailable input.
`);
  } else if (command === 'inspect' && args.length === 1 && args[0] === '--help') {
    process.stdout.write(`changeplane inspect OWNER/REPO PR_NUMBER [--with-feedback] [--format text|json|compact]
Add --measure for a previously enrolled analytics session. No extra GitHub requests.
Reads GitHub. For offline work use check-local PROJECT --format text or evaluate SNAPSHOT.json.
`);
  } else if (command === 'factory') {
    if (args.length === 1 && args[0] === '--help') {
      process.stdout.write('changeplane factory DIR [--notify TASK] [--format json|text]\nchangeplane factory --self-test [--seed UINT32] [--format json|text]\nInspect pinned local evidence or exercise synthetic Retry controls offline. Only --notify may contact an existing client. See docs/factory-local.md.\n');
      process.stdout.write('changeplane factory --pilot-report FILE [--pin SHA256] [--format json|text]\nchangeplane factory --pilot-time FILE --pin SHA256 CASE_KEY PERSON CATEGORY\nCompare human workload, rework and escaped defects locally. See docs/automated-verification.md.\n');
      process.stdout.write('changeplane factory --review DIR [--github OWNER/REPO] [--format json|text]\nJoin a pinned team observation and independent local evidence. Only --github reads the repository.\n');
    } else if (args[0] === '--review') {
      const [, directory, flag, repository] = args;
      if (!directory || directory.startsWith('-') || format === 'compact'
        || !(args.length === 2 || args.length === 4 && flag === '--github' && repository)) throw new Error('USAGE_INVALID');
      const { reviewIssue, reviewText } = await import('./factory-review.js');
      const api = repository ? (await import('./team-cli.js')).configuredTeam(repository,
        { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN }) : undefined;
      const result = await reviewIssue({ directory, live: Boolean(api), stateDirectory: process.env.CHANGEPLANE_STATE_DIR,
        trustFile: process.env.CHANGEPLANE_FACTORY_TRUST_FILE, runtimeTrustFile: process.env.CHANGEPLANE_RUNTIME_TRUST_FILE,
        cwd: process.env.CHANGEPLANE_IMPACT_CHECKOUT, defaultRef: process.env.CHANGEPLANE_IMPACT_DEFAULT_REF }, api);
      process.stdout.write(format === 'text' ? reviewText(result) : JSON.stringify(result, null, 2) + '\n');
      process.exitCode = result.decision === 'RECORDED' ? 0 : 1;
    } else if (args[0] === '--pilot-time') {
      if (format!=='json' || !args[1] || args[1].startsWith('-')) throw new Error('USAGE_INVALID');
      const { pilotTimer } = await import('./factory-pilot.js');
      process.stdout.write(JSON.stringify(await pilotTimer(args.slice(1)))+'\n');
    } else if (args[0] === '--pilot-report') {
      if (!(args.length===2 || args.length===4 && args[2]==='--pin') || args[1].startsWith('-') || format === 'compact')
        throw new Error('USAGE_INVALID');
      const { readPilot, pilotText } = await import('./factory-pilot.js');
      const result = readPilot(args[1],args[3]);
      process.stdout.write(format === 'text' ? pilotText(result) : JSON.stringify(result, null, 2) + '\n');
      process.exitCode = result.decision === 'REVIEW' ? 0 : 1;
    } else if (args[0] === '--self-test') {
      if (format === 'compact' || (args.length !== 1 && (args.length !== 3 || args[1] !== '--seed'
        || !/^[1-9][0-9]{0,9}$/u.test(args[2]) || Number(args[2]) > 0xffffffff))) throw new Error('USAGE_INVALID');
      const { checkFactory, checkText } = await import('./factory-check.js');
      const result = await checkFactory(args.length === 1 ? undefined : Number(args[2]));
      process.stdout.write(format === 'text' ? checkText(result) : JSON.stringify(result, null, 2) + '\n');
      process.exitCode = result.decision === 'HELD' ? 1 : 0;
    } else {
      const [directory, flag, notifyTask] = args;
      if (!directory || directory.startsWith('-') || format === 'compact'
        || args.length !== 1 && (args.length !== 3 || flag !== '--notify' || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(notifyTask))) throw new Error('USAGE_INVALID');
      const { inspectFactory, factoryText } = await import('./factory.js');
      const report = await inspectFactory({ directory, notifyTask, stateDirectory: process.env.CHANGEPLANE_STATE_DIR,
        trustFile: process.env.CHANGEPLANE_FACTORY_TRUST_FILE, runtimeTrustFile: process.env.CHANGEPLANE_RUNTIME_TRUST_FILE,
        cwd: process.env.CHANGEPLANE_IMPACT_CHECKOUT, defaultRef: process.env.CHANGEPLANE_IMPACT_DEFAULT_REF },
      { notify: notifyTask ? (await import('./watch.js')).codexNotifier(process.env.CHANGEPLANE_CODEX_BIN) : undefined });
      process.stdout.write(format === 'text' ? factoryText(report) : JSON.stringify(report, null, 2) + '\n');
      process.exitCode = report.decision === 'HELD' ? 1 : 0;
    }
  }
  else if (['runtime-review', 'policy-replay', 'monitor', 'incident', 'rollback-drill'].includes(command)) {
    const { runRuntimeCommand } = await import('./runtime-cli.js');
    await runRuntimeCommand(command, args, format);
  }
  else if (command === 'offline-review') {
    if (format!=='json') throw new Error('USAGE_INVALID');
    const result=await (await import('./offline-review.js')).offlineReview(args);
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    if (result.decision==='INVESTIGATE') process.exitCode=1;
    if (result.decision==='INCOMPLETE'||[result.state,result.status,result.sale].includes('HOLD')) process.exitCode=2;
  }
  else if (command === 'import-evidence') {
    if (args.length===1 && args[0]==='--help') process.stdout.write('changeplane import-evidence --example [webhook|callback|sync|returns] [--format json|text]\nchangeplane import-evidence SOURCE --summary --pin CONTRACT_SHA256 [--context FILE FILE_SHA256 [--returns HISTORY SHA256 | --return-store PRIVATE_DIR] [--record-return POSITIONS | --ask-return | --last-return]] [--format json|text]\nchangeplane import-evidence SOURCE [--pair SOURCE] [--export PRIVATE_PARENT] [--format json|text]\nchangeplane import-evidence SOURCE (--suggest-mapping | --review | --refresh NEXT --pin CONTRACT_SHA256) [--format json|text]\nWith --example, exit 0 means the synthetic exercise ran. Read each decision separately.\nTry two synthetic returns with --example returns --format text. No history is written.\nUse the reviewed canonical contract fingerprint and the separate raw CI file SHA-256 (at most five minutes old).\n--ask-return needs --return-store, --format text and a terminal. Use ascending bracket numbers, e.g. 1,3.\n--last-return reads the sealed receipt for this exact revision and export from --return-store.\nExit 1 for a receipt or finding, 2 for incomplete or unavailable evidence. See docs/source-evidence.md.\n');
    else await (await import('./evidence-cli.js')).runImport(args,format);
  }
  else if (command === 'local-verify') {
    if (args.length === 1 && args[0] === '--help') process.stdout.write('changeplane local-verify DIRECTORY MANIFEST_SHA256 [--mode rules|auto|apple] [--format json|text]\nTwo mandatory local evaluations. See docs/local-verification.md for operator pins and offline Apple opt-in.\n');
    else await (await import('./local-verify.js')).localCommand(args,format);
  }
  else if (command === 'outcome') {
    if (args.length === 1 && args[0] === '--help') {
      process.stdout.write(`changeplane outcome delivery.json checks.json before.json after.json [--format json|text]
Compare local OTLP samples or scoped result inventories against a saved team delivery.
Exit 0 for no signal, 1 to investigate, 2 for incomplete or invalid evidence.
See docs/runtime-signals.md for the check format. Human acceptance is separate.
`);
    } else {
      if (args.length !== 4 || format === 'compact') throw new Error('USAGE_INVALID');
      const { readOutcome } = await import('./outcome.js');
      const report = readOutcome(args, undefined, process.env.CHANGEPLANE_RUNTIME_TRUST_FILE);
      process.stdout.write(formatReport(report, format));
      process.exitCode = report.decision === 'INCOMPLETE' ? 2 : report.decision === 'INVESTIGATE' ? 1 : 0;
    }
  }
  else if (command === 'impact') {
    if (args.length === 1 && args[0] === '--help') {
      process.stdout.write(`changeplane impact --git [BASE [HEAD]] [--traces SERVICE ENVIRONMENT RUNTIME_SHA FILE] [--format json|text]
Map a committed PR diff using local Git. Defaults to cached origin/HEAD (fallback main) and HEAD.
Uses the trusted base for protected paths, changeplane/impact.json and JS/TS import hints.
Exit 0 for mapped, 1 for review or gaps, 2 for unavailable evidence. No network requests.

changeplane impact SERVICE ENVIRONMENT RUNTIME_SHA traces.json change.json
Map operator-declared changed paths and operations to sampled calls. See docs/runtime-signals.md. JSON output.
`);
    } else if (args[0] === '--git') {
      const index = args.indexOf('--traces');
      const refs = args.slice(1, index === -1 ? undefined : index);
      if (format === 'compact' || refs.length > 2 || refs.some(ref => ref.startsWith('-'))
        || index !== -1 && args.length !== index + 5) throw new Error('USAGE_INVALID');
      const [service, environment, revision, file] = args.slice(index + 1);
      const { inspectGitImpact } = await import('./impact.js');
      const report = inspectGitImpact({ cwd: process.env.CHANGEPLANE_IMPACT_CHECKOUT,
        defaultRef: process.env.CHANGEPLANE_IMPACT_DEFAULT_REF, base: refs[0], head: refs[1],
        traces: index === -1 ? null : { service, environment, revision, file } });
      process.stdout.write(formatReport(report, format));
      process.exitCode = report.decision === 'MAPPED' ? 0 : 1;
    } else {
      if (args.length !== 5 || format !== 'json') throw new Error('USAGE_INVALID');
      const [service, environment, revision, exportFile, changeFile] = args;
      const { inspectRuntimeImpact, readBoundedJson } = await import('./rollout.js');
      const report = inspectRuntimeImpact({ service, environment, revision }, readBoundedJson(exportFile), readBoundedJson(changeFile));
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    }
  }
  else if (command === 'rollout') {
    if (args.length === 1 && args[0] === '--help') {
      process.stdout.write('changeplane rollout SERVICE ENVIRONMENT OPERATION BASE_SHA BASE.json HEAD_SHA HEAD.json\nCompare sampled OTLP JSON spans locally. Use an exact span name and full service.version Git SHAs. JSON output. Exit 0 for no threshold crossed, 1 to investigate, 2 for insufficient samples or invalid input.\n');
    } else {
      if (args.length !== 7 || format !== 'json') throw new Error('USAGE_INVALID');
      const [service, environment, operation, baseline, baseFile, candidate, candidateFile] = args;
      const { compareRollout, readBoundedJson } = await import('./rollout.js');
      const report = compareRollout({ service, environment, operation, baseline, candidate }, readBoundedJson(baseFile), readBoundedJson(candidateFile));
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      process.exitCode = report.decision === 'INSUFFICIENT_SAMPLES' ? 2 : report.decision === 'INVESTIGATE' ? 1 : 0;
    }
  }
  else if (command === 'repository') {
    if (args.length === 1 && args[0] === '--help') process.stdout.write('changeplane repository OWNER/REPO [--issue NUMBER] [--format json|text]\nRead bounded issue intake, team progress, PR inventory, maintenance suggestions and a release draft. Optional --issue returns the exact issue revision for an accepted plan. Uses read-only GitHub access; no agent launch, acceptance, publication or issue close.\n');
    else {
      const [repository, flag, rawIssue] = args;
      if (![1, 3].includes(args.length) || args.length === 3 && (flag !== '--issue' || !/^[1-9][0-9]*$/u.test(rawIssue)) || format === 'compact') throw new Error('USAGE_INVALID');
      const { githubReader } = await import('./github.js');
      const { inspectRepository } = await import('./repository-github.js');
      const read = githubReader(process.env.GH_TOKEN || process.env.GITHUB_TOKEN);
      const report = await inspectRepository({ api: { repository, root: `/repos/${repository}`, get: read }, ...(rawIssue ? { issue: Number(rawIssue) } : {}) });
      process.stdout.write(formatReport(report, format));
    }
  }
  else if (command === 'mcp') {
    if (args[0] === '--help' && args.length === 1) process.stdout.write('Set CHANGEPLANE_REPOSITORY=OWNER/REPO in the operator environment, then run changeplane mcp. Read-only GitHub setup checks, plans and assessment; use a read-only credential for private access.\n');
    else {
      if (args.length || index !== -1) throw new Error('USAGE_INVALID');
      const { serveAssessment } = await import('./mcp.js');
      await serveAssessment();
    }
  } else if (command === 'onboard' && args.length === 1 && args[0] === '--help') {
    process.stdout.write('changeplane onboard OWNER/REPO PR_NUMBER [--with-feedback] [--check JOB --workflow PATH] [--wait 1–60] [--format json|text|compact]\nCheck prerequisites and either discover/review setup files or assess the current PR in one invocation. The owner chooses behavioral CI; no repository writes. Repeat the same command after the configuration PR merges.\n');
  } else if (command === 'watch') {
    if (args.length === 1 && args[0] === '--help') process.stdout.write('changeplane watch OWNER/REPO PR_NUMBER --codex-thread UUID [--seconds 1–900] [--renew]\nExplicitly queue bounded notifications to one existing authorized Codex task using CHANGEPLANE_CODEX_BIN (absolute trusted executable). At most two notifications and 600 reader calls within one immutable 15-minute maximum window. Private state survives restart; uncertain delivery is not retried. No exec/resume, model or permission overrides. Native client execution is not confirmed by queue acceptance. JSONL output only; Ctrl-C stops this process. See docs/agent-continuation.md.\n');
    else {
      if (index !== -1) throw new Error('USAGE_INVALID');
      const [repository, rawNumber, ...rest] = args;
      if (!/^[1-9][0-9]*$/u.test(rawNumber ?? '')) throw new Error('USAGE_INVALID');
      const options = { repository, number: Number(rawNumber) };
      for (let i = 0; i < rest.length; i++) {
        const key = { '--codex-thread': 'thread', '--seconds': 'seconds', '--renew': 'renew' }[rest[i]];
        if (!key || Object.hasOwn(options, key)) throw new Error('USAGE_INVALID');
        if (key === 'renew') options[key] = true;
        else { const value = rest[++i]; if (!value || value.startsWith('--')) throw new Error('USAGE_INVALID');
          options[key] = key === 'seconds' && /^[1-9][0-9]*$/u.test(value) ? Number(value) : value; }
      }
      const { watchPullRequest, codexNotifier } = await import('./watch.js');
      const controller = new AbortController(), cancel = () => controller.abort();
      process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
      try {
        const report = await watchPullRequest({ ...options, signal: controller.signal,
          token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN,
          directory: process.env.CHANGEPLANE_STATE_DIR || join(homedir(), '.local', 'state', 'changeplane') },
        { notify: codexNotifier(process.env.CHANGEPLANE_CODEX_BIN), emit: event => process.stdout.write(JSON.stringify(event) + '\n') });
        process.stdout.write(JSON.stringify(report) + '\n'); process.exitCode = report.status === 'completed' ? 0 : 1;
      } finally { process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel); }
    }
  } else if (command === 'follow' && args.length === 1 && args[0] === '--help') {
    process.stdout.write('changeplane follow OWNER/REPO PR_NUMBER [--run-review] [--review FILE --request-id ID] [--wait 1–60]\nSave and resume a private local PR session. CHANGEPLANE_STATE_DIR selects an absolute operator-owned directory; the default is ~/.local/state/changeplane. Every call collects fresh GitHub state and invalidates stale review. --run-review explicitly enables one bounded Docker review using CHANGEPLANE_REVIEW_IMAGE, CHANGEPLANE_REVIEW_REPOSITORY and OPENAI_API_KEY from the operator environment. Current reports are reused. After investigating an incomplete report or interrupted invocation, --run-review --retry-review permits a deliberate retry, with at most two runner invocations per request in this private session. An existing isolated job can write {requestId, review} to session.resultPath; follow imports it automatically. session.humanReviewPath contains a draft for human repository review, never automatic approval. No daemon or agent wakeup. See docs/opencode-review.md.\n');
  } else if (command === 'pipeline' && args.length === 1 && args[0] === '--help') {
    process.stdout.write('changeplane pipeline OWNER/REPO PR_NUMBER [--review FILE --request-id ID] [--wait 1–60] [--format json|text|compact]\nFirst call returns an exact-range review request. Run its pinned OpenCodeReview engine separately with trusted configuration and no GitHub/controller credentials, then return its JSON and the request ID. Reports are bounded to 256 KB and remain unauthenticated advisory data. Review findings return to your existing agent; CI, protected paths and repository merge policy retain authority. See docs/opencode-review.md.\n');
  } else if (command === 'doctor') {
    if (args.length === 1 && args[0] === '--help') process.stdout.write('changeplane doctor OWNER/REPO [--format json|text]\nRead-only Node, template, access and trusted policy checks. CHECKS_PASSED is prerequisites only; inspect a current PR next. Exit 0: prerequisites checked; 1: setup required; 2: unavailable.\n');
    else {
      const { inspectSetup, SetupError } = await import('./setup.js');
      const { githubReader } = await import('./github.js');
      if (args.length !== 1 || format === 'compact') throw new SetupError('SETUP_INPUT_INVALID');
      const report = await inspectSetup({ repository: args[0], read: githubReader(process.env.GH_TOKEN || process.env.GITHUB_TOKEN) });
      process.stdout.write(formatReport(report, format));
      process.exitCode = report.decision === 'CHECKS_PASSED' ? 0 : 1;
    }
  } else if (command === 'init') {
    if (args.length === 1 && args[0] === '--help') process.stdout.write(setupHelp);
    else {
      const { planSetup, SetupError, writeSetupPlan } = await import('./setup.js');
      const { githubReader } = await import('./github.js');
      if (format === 'compact') throw new SetupError('SETUP_INPUT_INVALID');
      const options = setupOptions(args, SetupError);
      const plan = await planSetup({ ...options, read: githubReader(process.env.GH_TOKEN || process.env.GITHUB_TOKEN) });
      if (options.output && plan.decision === 'REVIEW_REQUIRED') writeSetupPlan(plan, options.output);
      process.stdout.write(formatReport({ ...plan, staged: Boolean(options.output && plan.decision === 'REVIEW_REQUIRED') }, format));
      if (plan.decision === 'SELECTION_REQUIRED') process.exitCode = 1;
    }
  } else if (command === 'team') {
    const { runTeamCli, issueVerificationText, teamFailure } = await import('./team-cli.js');
    if (index !== -1 && (args[0] !== 'verify' || format === 'compact')) throw new Error('USAGE_INVALID');
    try {
      const result = await runTeamCli(args);
      process.stdout.write(format === 'text' ? issueVerificationText(result) : result.help ?? JSON.stringify(result, null, 2) + '\n');
      if (args[0] === 'verify' && result.decision !== 'RECORDED') process.exitCode = 1;
      if (result.status === 'blocked') process.exitCode = 2;
    }
    catch (error) { process.stderr.write(JSON.stringify(teamFailure(error)) + '\n'); process.exitCode = 2; }
  } else {
    let report;
    if (command === 'evaluate' && args.length === 1) {
      const { boundedFile } = await import('./evidence-cli.js');
      const { parseData } = await import('./evidence.js');
      const snapshot = parseData(new TextDecoder('utf-8', { fatal:true }).decode(boundedFile(args[0], 1_000_000)));
      report = { ...(snapshot.schemaVersion === 2 ? (await import('./observation.js')).assessObservation(snapshot) : assess(snapshot)),
        observation: { source: 'provided-snapshot', authenticated: false } };
      if (snapshot.schemaVersion === 1) {
        const ignored = snapshot.checks.filter(job => job.headSha !== snapshot.headSha)
          .map(({ name, headSha }) => ({ name, headSha }));
        if (ignored.length) {
          report.observation.ignoredChecks = ignored;
          if (report.findings.some(f => f.code === 'EVIDENCE_MISSING')) {
            report.nextAction = 'Obtain the required check for the assessed revision. Do not reuse a result from another head.';
          }
        }
      }
    } else if (['inspect', 'pipeline', 'follow', 'onboard'].includes(command)) {
      const { inspectPipeline, REVIEW_BYTES } = await import('./pipeline.js');
      const { inspectPullRequest, waitForPullRequest } = await import('./github.js');
      const { onboard } = await import('./onboard.js');
      let review, requestId, runReview = false, retryReview = false, includeFeedback = false;
      if (['onboard', 'inspect'].includes(command) && args.includes('--with-feedback')) {
        args.splice(args.indexOf('--with-feedback'), 1); includeFeedback = true;
        if (args.includes('--with-feedback')) throw new Error('USAGE_INVALID');
      }
      const measure = ['inspect','onboard'].includes(command) && args.includes('--measure');
      if (measure) {
        args.splice(args.indexOf('--measure'),1);
        if (args.includes('--measure')) throw new Error('USAGE_INVALID');
      }
      const setupSelection = {};
      if (command === 'onboard') for (const [flag, key] of [['--check', 'check'], ['--workflow', 'workflow']]) {
        const i = args.indexOf(flag);
        if (i !== -1) { const value = args[i + 1]; args.splice(i, 2);
          if (!value || value.startsWith('--') || args.includes(flag)) throw new Error('USAGE_INVALID');
          setupSelection[key] = value; }
      }
      if (command === 'follow' && args.includes('--run-review')) {
        args.splice(args.indexOf('--run-review'), 1); runReview = true;
        if (args.includes('--run-review')) throw new Error('USAGE_INVALID');
      }
      if (command === 'follow' && args.includes('--retry-review')) {
        args.splice(args.indexOf('--retry-review'), 1); retryReview = true;
        if (!runReview || args.includes('--retry-review')) throw new Error('USAGE_INVALID');
      }
      if (['pipeline', 'follow'].includes(command)) {
        const take = flag => {
          const i = args.indexOf(flag);
          if (i === -1) return undefined;
          const value = args[i + 1]; args.splice(i, 2);
          if (!value || value.startsWith('--') || args.includes(flag)) throw new Error('USAGE_INVALID');
          return value;
        };
        const path = take('--review'); requestId = take('--request-id');
        if (Boolean(path) !== Boolean(requestId)) throw new Error('USAGE_INVALID');
        if (path) {
          if (!/^[a-f0-9]{64}$/u.test(requestId)) throw new Error('USAGE_INVALID');
          const stat = statSync(path);
          if (!stat.isFile() || stat.size > REVIEW_BYTES) throw new Error('INPUT_LIMIT');
          review = JSON.parse(readFileSync(path, 'utf8'));
        }
      }
      const waitIndex = args.indexOf('--wait');
      let waitSeconds;
      if (waitIndex !== -1) {
        const value = args[waitIndex + 1];
        if (!/^[1-9][0-9]*$/u.test(value) || Number(value) > 60) throw new Error('USAGE_INVALID');
        waitSeconds = Number(value); args.splice(waitIndex, 2);
        if (args.includes('--wait')) throw new Error('USAGE_INVALID');
      }
      let [repository, number] = args;
      if (args.length === 1) {
        const target = parsePullRequestUrl(repository);
        if (!target) throw new Error('USAGE_INVALID');
        ({ repository, number } = target);
      } else if (args.length !== 2) throw new Error('USAGE_INVALID');
      if (!/^[1-9][0-9]*$/u.test(number)) throw new Error('USAGE_INVALID');
      const options = { repository, number: Number(number), token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN };
      if (includeFeedback) options.includeFeedback = true;
      if (['pipeline', 'follow'].includes(command)) Object.assign(options, { review, requestId });
      if (command === 'onboard') Object.assign(options, setupSelection);
      const follow = async options => {
        const { followPipeline } = await import('./session.js');
        const { configuredReviewRunner } = await import('./review-runner.js');
        return followPipeline({ ...options, runReview, retryReview }, {
          directory: process.env.CHANGEPLANE_STATE_DIR || join(homedir(), '.local', 'state', 'changeplane'), runReview: configuredReviewRunner() });
      };
      const save = measure ? await beginMeasurement() : null;
      const inspect = command === 'onboard' ? onboard : command === 'follow' ? follow : command === 'pipeline' ? inspectPipeline : inspectPullRequest;
      const wait = command === 'onboard' ? onboard : command === 'follow' ? follow : command === 'pipeline' ? inspectPipeline : waitForPullRequest;
      if (waitSeconds === undefined && command !== 'follow') report = await inspect(options);
      else {
        const controller = new AbortController();
        const cancel = () => controller.abort();
        process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
        try { report = await wait({ ...options, waitSeconds, signal: controller.signal }); }
        finally { process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel); }
      }
      if (measure) await measureSafely(save,() => {
        const observed = report.observation, binding = report.handback?.binding;
        if (observed?.source !== 'github-api' || observed.identity?.forge !== 'github'
          || observed.pullRequest !== options.number || !binding?.identity
          || observed.identity.repositoryId !== binding.identity.repositoryId
          || observed.identity.changeId !== binding.identity.changeId
          || binding.headSha !== report.headSha || report.currentHeadSha !== report.headSha
          || report.decision === 'UNAVAILABLE') throw new Error();
        return {mode:'github',scope:observed.identity.repositoryId,pr:observed.identity.changeId,
          head:report.headSha,finding:report.findings.some(x => x.code !== 'EVIDENCE_PENDING')};
      });
    } else if (command === 'inspect-gitlab' && args.length === 2 && /^[1-9][0-9]*$/u.test(args[1])) {
      report = await (await import('./gitlab.js')).inspectMergeRequest({ project: args[0], number: Number(args[1]), token: process.env.GITLAB_TOKEN });
    } else throw new Error('USAGE_INVALID');
    process.stdout.write(formatReport(report, format));
    process.exitCode = report.decision === 'UNAVAILABLE' ? 2 : ['EVIDENCE_SATISFIED', 'OBSERVED_SUCCESS'].includes(report.decision) ? 0 : 1;
  }
} catch (error) {
  // Never print filesystem paths, provider bodies, tokens or arbitrary exception text.
  const setup = ['init', 'doctor', 'onboard'].includes(command);
  const report = setup ? (await import('./setup.js')).setupFailure(error) : unavailable(error);
  if (command === 'evaluate') report.message = 'No assessment was made. Use a saved ChangePlane JSON file like examples/community/satisfied.json. For a Git directory use check-local PROJECT --format text.';
  process.stderr.write(formatReport(report, format === 'text' || (format === 'compact' && !setup) ? format : 'json'));
  process.exitCode = 2;
}
