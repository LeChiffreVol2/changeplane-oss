import { reviewRuntime } from './runtime-review.js';
import { readBoundedJson } from './rollout.js';
import { CollectionError } from './transport.js';

const usage = {
  'policy-replay': 'policy-replay DIR\nReplay up to 20 archived PRs with cases.json, cached Git, checks and optional runtime samples. No policy activation.',
  'runtime-review': 'runtime-review SERVICE ENVIRONMENT DEPLOYED_SHA before.json [BASE [HEAD]] [--candidate head.json]\nReview the committed diff with deployed context and optional observations for the exact PR head.',
  monitor: 'monitor DIR [--follow SECONDS]\nInspect deployment.json and local trace windows. Follow for 1–3600 seconds to emit changed reports as JSON lines or text.',
  incident: 'incident DIR [--correction FIX_DIR]\nPrepare a read-only reproduction handoff and optionally remeasure a separate corrected release.',
  'rollback-drill': 'rollback-drill DIR --simulate [--health HEALTH_DIR]\nSimulate an operator and a CD writer in memory. No deployment, credential or real grant.',
};

const invalid = () => { throw new CollectionError('INPUT_INVALID'); };
const exits = {
  NO_SIGNAL_OBSERVED: 0, NO_INCIDENT_OBSERVED: 0, CORRECTION_OBSERVED: 0, DRILL_COMPLETED: 0, REPLAYED: 0,
  INCOMPLETE: 2, AWAITING_SAMPLES: 2,
};

function formatText(report) {
  const { decision, nextAction, binding } = report;
  const lines = [decision, nextAction];
  if (report.provenance) lines.push(report.provenance.producerVerified
    ? 'Verified inventory signature · key ' + report.provenance.keyId + ' · epoch ' + report.provenance.epoch
    : 'Unsigned operator inventory');
  const detail = (rule, sample) => {
    if (!sample || rule.effect) return;
    if (rule.latencySlo) {
      const p = 'p' + rule.latencySlo.percentile;
      lines.push('  ' + p + ' ' + (sample[p + 'Ms'] ?? 'unknown') + ' ms · limit ' + rule.latencySlo.maxMs + ' ms');
    }
    if (sample.flag) {
      const { name, on, off, unassigned } = sample.flag;
      lines.push('  ' + name + ' · ON ' + on.errors + '/' + on.spans + ' errors · OFF ' + off.errors + '/' + off.spans
        + ' errors · unassigned ' + unassigned);
    }
    for (const group of sample.exceptionGroups) {
      lines.push('  ' + group.type + ' · ' + group.affected + ' affected spans · ' + group.onSuccessfulSpans + ' without error status');
    }
    if (sample.child) {
      lines.push('  Direct child ' + rule.maxDirectCalls.operation + ' · ' + sample.child.errors + '/' + sample.child.spans
        + ' errors · ' + sample.child.failuresUnderSuccessfulParents + ' under parents without error status');
    }
  };
  if (report.kind === 'changeplane.policy-replay') {
    const { total, manual, proposedManual } = report.summary;
    lines.push(total + ' changes · manual reviews ' + manual + ' → ' + proposedManual);
    for (const entry of report.cases) {
      lines.push('PR #' + entry.pullRequest + ' · ' + entry.binding.headSha + ' · ' + entry.current + ' → ' + entry.proposed,
        '  ' + [...entry.reasons, ...entry.proposedReasons].join(', '));
    }
  } else if (report.kind === 'changeplane.runtime-review') {
    lines.push('Deployed ' + binding.deployedSha, 'PR head ' + binding.headSha);
    if (report.ci) lines.push('Saved checks · ' + report.ci.decision + ' · ' + report.ci.reasons.join(', '));
    for (const file of report.reversibilityReview) lines.push('Check reversibility · ' + file);
    for (const f of report.findings) {
      lines.push(f.operation + (f.critical ? ' (critical)' : '') + ' · ' + [...f.changedPaths, ...f.dependentPaths].join(', '));
      for (const [label, sample] of [['Deployed', f.baseline], ['Head', f.candidate]]) {
        if (sample) lines.push('  ' + label + ' · ' + sample.errors + '/' + sample.spans + ' errors · p95 ' + (sample.p95Ms ?? 'unknown') + ' ms'
          + (sample.directCalls ? ' · peak calls ' + (sample.directCalls.maximum ?? 'unknown') : ''));
      }
      if (f.existingSignals.length) lines.push('  Existing limits exceeded · ' + f.existingSignals.join(', '));
      if (f.signals.length) lines.push('  Head · ' + f.signals.join(', '));
      detail(f.limits ?? {}, f.candidate ?? f.baseline);
      for (const caller of f.callers) lines.push('  Called by ' + caller.operation + (caller.critical ? ' (critical)' : ''));
    }
    for (const file of report.protectedFiles) lines.push(file.reason + ' · ' + file.path);
    for (const file of report.criticalPaths) lines.push('Critical path · ' + file);
    for (const file of report.suggestedTests) lines.push('Suggested test · ' + file);
  } else {
    lines.push('Issue #' + binding.issue + ' · ' + binding.service + ' (' + binding.environment + ') · ' + binding.candidate);
    if (report.coverage) {
      lines.push(`Criteria covered ${report.coverage.covered}/${report.coverage.total}`);
      for (const row of [...report.latestChecks, ...report.unmapped]) {
        lines.push(`${row.task}[${row.criterion}] · PR #${row.pullRequest} · head ${row.headSha} · merge ${row.mergeCommitSha} · `
          + (row.candidate ? `${row.candidate.violations} violations · ${row.gaps.join(', ')}` : 'unmapped'));
      }
    }
    for (const window of report.windows ?? []) {
      lines.push('Window ' + window.number + ' · ' + window.trafficPercent + '% traffic · ' + window.decision);
      for (const item of window.findings) {
        lines.push('  ' + item.operation + ' · PR #' + item.pullRequest + ' · ' + [...item.signals, ...item.gaps].join(', '));
        detail(item, item.candidate);
      }
    }
    for (const alert of report.newAlerts ?? []) lines.push('New alert · ' + alert.operation + ' · ' + alert.signal);
    if (report.incidentDigest) lines.push('Incident digest ' + report.incidentDigest);
    for (const item of report.handoffs ?? []) {
      lines.push(item.task + '[' + item.criterion + '] · PR #' + item.pullRequest + ' · ' + (item.owner ?? 'owner unassigned'),
        item.operation + ' · ' + item.signals.join(', '));
      for (const { window, candidate } of item.observations) {
        if (item.effect) lines.push(`  Period through window ${window} · ${candidate.violations} violations`);
        else lines.push('  Window ' + window + ' · ' + candidate.errors + '/' + candidate.spans + ' errors · p95 ' + (candidate.p95Ms ?? 'unknown') + ' ms'
          + (candidate.directCalls ? ' · ' + candidate.directCalls.parentsOverLimit + ' over the call limit' : ''));
        detail(item, candidate);
      }
      lines.push(...item.reproduce);
    }
    if (report.correction) {
      lines.push('Correction PR #' + report.correction.pullRequest + ' · ' + report.correction.binding.candidate + ' · ' + report.correction.decision);
      for (const alert of report.correction.alerts) lines.push('  ' + alert.operation + ' · ' + alert.signal);
      if (report.correction.gaps.length) lines.push('Correction gaps · ' + report.correction.gaps.join(', '));
    }
    if (report.reason) lines.push(report.reason);
    for (const step of report.steps ?? []) lines.push(step);
    for (const item of report.measurement?.alerts ?? []) lines.push('Restored · ' + item.operation + ' · ' + item.signal);
    if (report.measurement?.gaps.length) lines.push('Restoration gaps · ' + report.measurement.gaps.join(', '));
  }
  if (report.gaps?.length) lines.push('Coverage gaps · ' + report.gaps.join(', '));
  return [...lines, report.limitation].join('\n') + '\n';
}

export async function runRuntimeCommand(command, args, format) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write('changeplane ' + usage[command] + '\nLocal only. See docs/runtime-operations.md. Add --format text for a summary.\n'
      + (command === 'runtime-review' ? 'Use CHANGEPLANE_RUNTIME_REVIEW_CI_FILE to include the saved checks for this diff.\n'
        : command === 'policy-replay' ? '' : 'Set CHANGEPLANE_RUNTIME_TRUST_FILE to an absolute external policy to require signed inventory.\n'));
    return;
  }
  if (!args.length || args[0].startsWith('-') || format === 'compact') invalid();
  const emit = report => {
    process.stdout.write(format === 'text' ? formatText(report) : JSON.stringify(report, null, command === 'monitor' && args.length > 1 ? 0 : 2) + '\n');
    process.exitCode = exits[report.decision] ?? 1;
  };
  const [directory, flag, value] = args;
  const trust = process.env.CHANGEPLANE_RUNTIME_TRUST_FILE;
  if (command === 'policy-replay') {
    if (args.length !== 1) invalid();
    const { replayPolicy } = await import('./policy-replay.js');
    emit(replayPolicy(directory, { cwd: process.env.CHANGEPLANE_IMPACT_CHECKOUT, defaultRef: process.env.CHANGEPLANE_IMPACT_DEFAULT_REF }));
  } else if (command === 'runtime-review') {
    const split = args.indexOf('--candidate');
    const inputs = split < 0 ? args : args.slice(0, split);
    if (inputs.length < 4 || inputs.length > 6 || inputs.some(arg => !arg || arg.startsWith('-'))
      || split >= 0 && (args.length !== split + 2 || !args.at(-1) || args.at(-1).startsWith('-'))) invalid();
    const [service, environment, revision, file, base, head] = inputs;
    const ciFile = process.env.CHANGEPLANE_RUNTIME_REVIEW_CI_FILE;
    emit(reviewRuntime({ cwd: process.env.CHANGEPLANE_IMPACT_CHECKOUT, defaultRef: process.env.CHANGEPLANE_IMPACT_DEFAULT_REF,
      ci: ciFile === undefined ? undefined : readBoundedJson(ciFile, { noFollow: true }),
      base, head, traces: { service, environment, revision, file }, candidateFile: split < 0 ? undefined : args.at(-1) }));
  } else if (command === 'monitor') {
    const { readMonitor, followMonitor } = await import('./monitor.js');
    if (args.length === 1) emit(readMonitor(directory, undefined, trust));
    else {
      if (args.length !== 3 || flag !== '--follow' || !/^[1-9][0-9]{0,3}$/u.test(value) || Number(value) > 3600) invalid();
      await followMonitor(directory, Number(value), emit, trust);
    }
  } else if (command === 'incident') {
    if (args.length !== 1 && (args.length !== 3 || flag !== '--correction' || !value || value.startsWith('-'))) invalid();
    const { readIncident } = await import('./incident.js');
    emit(readIncident(directory, value, undefined, trust));
  } else {
    if (flag !== '--simulate' || args.length !== 2 && (args.length !== 4 || value !== '--health' || !args[3] || args[3].startsWith('-'))) invalid();
    const { runRollbackDrill } = await import('./rollback-drill.js');
    emit(runRollbackDrill(directory, args[3], trust));
  }
}
