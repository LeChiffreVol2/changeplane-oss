// Offline inspection of a committed topic branch. Read the policy only from
// the operator's cached default branch. Never run a command from the project.
import { hash } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { assess } from './core.js';
import { parseData, parseSourceData } from './evidence.js';
import { boundedFile } from './evidence-cli.js';
import { localGit, changesSince, readImpactSnapshot, verifyLocalRefs } from './impact-git.js';
import { analyzeImpact, pathRule } from './impact.js';
import { reviewMemory } from './review-memory.js';
import { CollectionError } from './transport.js';

export const localHelp = `changeplane check-local [PROJECT] [--remember | --since PREVIOUS_HEAD_SHA] [--default-ref REF] [--ci FILE] [--format text|json]
Run from your project or pass its directory. Only committed changes in HEAD count.
Compare with cached origin/HEAD, falling back to main. For a different trusted
default, use --default-ref refs/heads/trunk only if trunk is the trusted default.
--measure-pr NUMBER explicitly includes this PR in an enrolled local analytics session.
Use the same PR number for every revision. See analytics --help.
--remember optionally saves two commit IDs per checkout and branch in ~/.changeplane-reviews.
Repeat the same command after fixes and on the next branch. Use fresh CI for each head.
For a different PR without memory, omit --since. Never carry the old --ci file forward.
--since takes the full previous head. It adds a comparison and keeps the full review.
--ci takes a fresh, independent export. See docs/local-pr.md for the exact fields.
No fetch, test execution or telemetry. No writes by default. No GitHub account or policy needed to start.
Exit 0 for matching supplied evidence, 1 for review or a block, 2 for unavailable input.
`;
const fail = code => { throw new CollectionError(code); };
const full = value => typeof value === 'string' && /^[0-9a-f]{40}$/u.test(value);
const fresh = (observed, now) => Number.isSafeInteger(observed) && observed <= now && now - observed <= 300000;
const consistent = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).every(key => keys.includes(key));

function readCI(path) {
  try {
    const bytes = boundedFile(path, 1000000);
    const input = parseSourceData(new TextDecoder('utf-8', { fatal:true }).decode(bytes));
    const fields = ['baseSha','headSha','observedMs','plannedPaths','checks'];
    if (!consistent(input, fields) || !full(input.baseSha) || !full(input.headSha)
      || !Number.isSafeInteger(input.observedMs) || !Array.isArray(input.plannedPaths)
      || !input.plannedPaths.length || input.plannedPaths.length > 3000 || !input.plannedPaths.every(pathRule)
      || !Array.isArray(input.checks) || input.checks.length > 100
      || !input.checks.every(job => consistent(job, ['name','source','headSha','workflowPath','status','conclusion'])
        && full(job.headSha) && (job.status === 'completed' || job.conclusion == null))) throw new Error();
    return { input, digest:hash('sha256', bytes) };
  } catch { fail('LOCAL_CI_INVALID'); }
}

function nextAction(issues, tests) {
  if (issues.has('BLOCKED_PATH')) return 'Remove the blocked changes or resolve the restriction with the repository owner.';
  if (issues.has('OUTSIDE_PLANNED_SCOPE')) return 'Ask the plan owner to review the extra paths before continuing.';
  if (issues.has('PROTECTED_PATH_REQUIRES_APPROVAL')) return 'Have a person review the protected files, including both sides of any rename.';
  if (issues.has('NO_REPOSITORY_POLICY')) return 'Review the changed paths and run your trusted tests separately. See docs/local-pr.md to configure required checks.';
  if (issues.has('NO_CI_EXPORT')) return 'Supply a fresh export with --ci FILE or review CI separately. See docs/local-pr.md.';
  if (issues.has('STALE_CHECK')) return 'Get the required jobs for this head from the independent CI reader. Never relabel an old success.';
  if (issues.has('AMBIGUOUS_EVIDENCE')) return 'Resolve duplicate check identities with the CI owner and export the current attempt.';
  if (issues.size) return 'Inspect the listed job, publisher and workflow on this head. Recheck after a new result.';
  return tests.length ? 'Review the suggested tests and verify the outcome independently.' : 'Verify the intended behavior independently before acceptance.';
}

export function checkLocal({ cwd='.', defaultRef, since, ciFile, remember=false }) {
  if (typeof remember!=='boolean' || (remember && since!==undefined)) fail('LOCAL_USAGE');
  if (since !== undefined && !full(since)) fail('LOCAL_PRIOR_FORMAT');
  const options = { cwd:resolve(cwd), defaultRef, parseConfig:parseData, localReview:true, remember };
  const snapshot = readImpactSnapshot(options);
  const saved = ciFile === undefined ? null : readCI(ciFile);
  const { files, binding, policy } = snapshot;
  const impact = analyzeImpact(snapshot);
  const memory = remember ? reviewMemory(snapshot.checkout,binding) : null;
  const previous = since === undefined ? memory?.previous ?? null : { headSha:since, changes:changesSince(options.cwd, binding, since) };
  const issues = new Set(impact.protectedFiles.map(f => f.reason));
  if (!policy) issues.add('NO_REPOSITORY_POLICY');
  if (!saved) issues.add('NO_CI_EXPORT');
  let evaluated;
  const ignored = [];
  if (saved) {
    const { input } = saved;
    if (!policy) fail('LOCAL_POLICY_MISSING');
    if (input.baseSha !== binding.baseSha || input.headSha !== binding.headSha) fail('LOCAL_REVISION_CHANGED');
    if (!fresh(input.observedMs, Date.now())) fail('LOCAL_CI_EXPIRED');
    try {
      evaluated = assess({ schemaVersion:1, baseSha:binding.baseSha, headSha:binding.headSha,
        currentHeadSha:binding.headSha, files, policy, plannedPaths:input.plannedPaths, checks:input.checks });
    } catch { fail('LOCAL_CI_INVALID'); }
    for (const reason of evaluated.findings) issues.add(reason.code);
    for (const job of input.checks) {
      if (job.headSha === binding.headSha) continue;
      ignored.push({ name:job.name, headSha:job.headSha });
      if (evaluated.evidence.some(e => e.name === job.name && e.status === 'MISSING')) issues.add('STALE_CHECK');
    }
  }
  const verify = () => {
    if (saved && readCI(ciFile).digest !== saved.digest) fail('EVIDENCE_CHANGED');
    verifyLocalRefs(options,binding,snapshot.checkout);
    if (saved && !fresh(saved.input.observedMs,Date.now())) fail('LOCAL_CI_EXPIRED');
  };
  if (memory) memory.publish(verify);
  else verify();
  const decision = issues.has('BLOCKED_PATH') || evaluated?.decision === 'BLOCKED' ? 'BLOCKED'
    : !evaluated || issues.size || impact.decision === 'REVIEW_REQUIRED' ? 'REVIEW_REQUIRED' : evaluated.decision;
  return {
    kind:'changeplane.local-pr', schemaVersion:1, decision, binding:impact.binding, files, previous,
    ...(memory ? { memory:memory.state } : {}),
    protectedFiles:impact.protectedFiles, suggestedTests:impact.suggestedTests, criticalPaths:impact.criticalPaths,
    mapping:{decision:impact.decision, gaps:impact.gaps}, reasons:[...issues],
    findings:evaluated?.findings ?? [], ignored, requiredChecks:policy?.evidence.requiredChecks ?? [],
    evidence:evaluated?.evidence ?? [], observedMs:saved?.input.observedMs ?? null, ciDigest:saved?.digest ?? null,
    nextAction:!issues.size && impact.decision === 'REVIEW_REQUIRED' ? impact.nextAction : nextAction(issues, impact.suggestedTests),
    authority:{ ...impact.authority, authenticated:false, latestAttemptVerified:false, acceptanceAuthorized:false },
    limitation:'Committed Git diff only. Uncommitted edits are excluded. No live lookup or test execution. Supplied CI is unauthenticated. People accept work. GitHub controls merge.',
  };
}

export function localText(report) {
  const scope = report.decision === 'EVIDENCE_SATISFIED'
    ? 'Supplied PR evidence only · CI origin and latest attempt unverified' : 'Local branch';
  const gaps = report.mapping.gaps.length ? ' · Impact coverage incomplete' : '';
  const lines = [report.decision + ' · ' + scope + gaps, 'Next · ' + report.nextAction,
    'Head ' + report.binding.headSha, 'Trusted base ' + report.binding.baseSha, 'Common ancestor ' + report.binding.mergeBase];
  function list(title, rows) {
    if (!rows.length) return;
    lines.push(title + ' (' + rows.length + ')', ...rows.slice(0,12).map(v => '  ' + v));
    if (rows.length > 12) lines.push('  See --format json for the full list.');
  }
  const file = f => f.status + ' ' + (f.previousPath ? f.previousPath + ' → ' : '') + f.path;
  if (report.memory) lines.push('Local comparison · '+({
    FIRST_ON_BRANCH:'First check on this branch. Full review.',
    SAME_HEAD:'Same commit. Evidence checked again.',
    COMPARED:'Compared with the last local check on this branch.',
    BASE_CHANGED:'Trusted base changed. Full review, no previous comparison.',
    HISTORY_CHANGED:'Branch history changed. Full review, no previous comparison.',
  })[report.memory]);
  if (report.previous) {
    lines.push('Since ' + report.previous.headSha + ' · ' + report.previous.changes.length + (report.previous.changes.length === 1 ? ' changed path' : ' changed paths'));
    list('Changed since previous review', report.previous.changes.map(file));
  }
  list('Full branch diff', report.files.map(file));
  list('Protected paths', report.protectedFiles.map(f => f.reason + ' · ' + f.path));
  list('Critical paths', report.criticalPaths);
  list('Suggested tests', report.suggestedTests);
  list('Required CI', report.requiredChecks.map(({name,appSlug,workflowPath}, i) => {
    const job = report.evidence[i];
    return [name,appSlug,workflowPath,job?.conclusion ?? job?.status ?? 'No evidence'].filter(Boolean).join(' · ');
  }));
  list('Ignored checks from another revision', report.ignored.map(j => j.name + ' · ' + j.headSha));
  list('Findings', report.findings.map(f => f.code + ' · ' + f.path));
  if (report.reasons.length) lines.push(report.reasons.join(' · '));
  if (report.mapping.gaps.length) lines.push('Impact gaps · ' + report.mapping.gaps.join(' · '));
  if (report.memory) lines.push('After a fix or on a new branch, repeat check-local with --remember.');
  else lines.push('Same PR after a fix · add --since '+report.binding.headSha,
    'Next PR · check its branch without --since. Use --remember from the first check for optional local comparisons.');
  if (report.ciDigest) lines.push('For every new commit, replace --ci with a fresh export for that head.');
  lines.push(report.limitation);
  return lines.join('\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,' ') + '\n';
}

export function localCommand(args,format) {
  if (args.length === 1 && args[0] === '--help') return process.stdout.write(localHelp);
  const options = { cwd:'.' };
  let pr;
  if (format === 'compact') fail('LOCAL_USAGE');
  if (args[0] && !args[0].startsWith('-')) options.cwd = args.shift();
  while (args.length) {
    const flag = args.shift();
    if (flag==='--remember' && !options.remember) { options.remember=true; continue; }
    const value = args.shift();
    if (flag==='--measure-pr' && !pr && /^[1-9]\d{0,14}$/u.test(value ?? '')) {
      pr = value;
      continue;
    }
    if (flag==='--default-ref' && !options.defaultRef) {
      if (!/^refs\/(heads|remotes)\/[A-Za-z0-9][A-Za-z0-9._/-]{0,230}$/u.test(value ?? '')) fail('LOCAL_USAGE');
      options.defaultRef=value;
      continue;
    }
    const key = flag === '--ci' ? 'ciFile' : flag === '--since' ? 'since' : null;
    if (!key || !value || value.startsWith('-') || Object.hasOwn(options,key)) fail('LOCAL_USAGE');
    options[key] = value;
  }
  const trusted = process.env.CHANGEPLANE_IMPACT_DEFAULT_REF;
  if (trusted && options.defaultRef && trusted!==options.defaultRef) fail('LOCAL_BASE_CONFLICT');
  options.defaultRef ??= trusted;
  const report = checkLocal(options);
  process.stdout.write(format === 'text' ? localText(report) : JSON.stringify(report,null,2) + '\n');
  process.exitCode = report.decision === 'EVIDENCE_SATISFIED' ? 0 : 1;
  if (pr) return {pr,cwd:options.cwd,report};
}

// Worktrees with one Git common directory belong to the same local scope.
// Neither paths nor repository names are inputs to the session tags.
export function measurement({pr,cwd,report}) {
  if (!report.files.length) throw new Error();
  const git = localGit(resolve(cwd));
  const path = git(['rev-parse','--path-format=absolute','--git-common-dir']).replace(/\r?\n$/u,'');
  const info = statSync(path,{bigint:true});
  if (!info.isDirectory() || !info.ino || git(['rev-parse','HEAD']).trim() !== report.binding.headSha) throw new Error();
  return {mode:'local',scope:[info.dev,info.ino,info.birthtimeNs].join(':'),pr,head:report.binding.headSha,
    finding:report.protectedFiles.length > 0 || report.findings.some(x => x.code !== 'EVIDENCE_PENDING')};
}
