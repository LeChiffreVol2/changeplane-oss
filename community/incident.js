import { fingerprint, observeCorrection, openRollout } from './monitor.js';
import { limitSignals } from './outcome.js';
import { CollectionError } from './transport.js';

function reproduction(item, signals) {
  if (item.effect) return ['Reconcile original intents and independent destination records for this criterion over the complete pinned period.'];
  const instructions = [];
  if (signals.includes('DIRECT_CALL_LIMIT_EXCEEDED')) {
    instructions.push('Reproduce one parent operation with overlapping requests. Count direct ' + item.maxDirectCalls.operation
      + ' children per trace and parent. The limit is ' + item.maxDirectCalls.limit + '.');
  }
  if (signals.some(signal => signal.startsWith('CHILD_'))) {
    instructions.push('Trace the direct call from ' + item.operation + ' to ' + item.maxDirectCalls.operation
      + ' and check whether a fallback hides the child failure or delay.');
  }
  if (signals.some(signal => signal.includes('ERROR_'))) {
    instructions.push('Replay the same inputs against both revisions and compare failed spans, including timeouts and retries.');
  }
  if (signals.some(signal => signal.includes('EXCEPTION_GROUP'))) {
    instructions.push('Reproduce the newly observed exception class and check recovery paths even if the parent operation succeeded.');
  }
  if (signals.some(signal => signal.startsWith('FLAG_ON_'))) {
    instructions.push('Replay equivalent requests with ' + item.flag + ' on and off on this same revision. Check assignment coverage.');
  }
  if (signals.some(signal => signal.includes('LATENCY'))) {
    instructions.push('Hold traffic mix and concurrency constant. Compare p' + (item.latencySlo?.percentile ?? 95)
      + ' and time spent in downstream calls on both revisions.');
  }
  instructions.push('Run the independent behavioral test in an isolated checkout. Record the failing case and propose a scoped correction for human review.');
  return instructions;
}

function handoffs({ record, windows }) {
  const byCriterion = new Map();
  for (const window of windows) {
    for (const item of window.findings) {
      if (!item.signals.length) continue;
      const key = item.task + ':' + item.criterion;
      if (!byCriterion.has(key)) {
        const { candidate, signals, gaps, newExceptions, newChildExceptions, ...rule } = item;
        const owner = Object.hasOwn(record.owners ?? {}, item.task) ? record.owners[item.task] : null;
        byCriterion.set(key, { ...rule, owner, existingSignals: limitSignals(item, item.baseline), signals: [], observations: [] });
      }
      const entry = byCriterion.get(key);
      entry.signals = [...new Set([...entry.signals, ...item.signals])];
      entry.observations.push({ window: window.number, endMs: window.endMs, trafficPercent: window.trafficPercent,
        candidate: item.candidate, signals: item.signals, newExceptions: item.newExceptions,
        ...(item.newChildExceptions ? { newChildExceptions: item.newChildExceptions } : {}), gaps: item.gaps });
    }
  }
  return [...byCriterion.values()].map(item => ({ ...item, reproduce: reproduction(item, item.signals) }));
}

export function readIncident(directory, correctionDirectory, repository, trustFile) {
  const original = openRollout(directory, repository, trustFile);
  const { binding, alerts, gaps, authority, unmapped } = original.report;
  const tasks = handoffs(original);
  const incidentDigest = tasks.length ? fingerprint({ binding, alerts }) : null;
  if (correctionDirectory && !incidentDigest) throw new CollectionError('MONITOR_CORRECTION_INVALID');
  const correction = correctionDirectory ? observeCorrection(correctionDirectory, original, incidentDigest) : null;
  let decision = tasks.length ? 'HANDOFF_READY'
    : original.report.decision === 'NO_SIGNAL_OBSERVED' ? 'NO_INCIDENT_OBSERVED' : 'INCOMPLETE';
  if (correction) {
    decision = correction.decision === 'NO_SIGNAL_OBSERVED' ? 'CORRECTION_OBSERVED'
      : correction.decision === 'INVESTIGATE' ? 'SIGNALS_REMAIN' : 'INCOMPLETE';
  }
  const nextAction = {
    HANDOFF_READY: tasks.some(item => !item.owner) ? 'Identify the responsible writer before sharing the reproduction steps.'
      : 'Review the reproduction steps with the assigned writer before opening a correction PR.',
    NO_INCIDENT_OBSERVED: 'Check unobserved user behavior independently before accepting delivery.',
    INCOMPLETE: 'Collect complete windows for the selected deployment and review mapping gaps.',
    CORRECTION_OBSERVED: 'Review the correction PR and fresh delivery evidence. Only the operator can accept the result.',
    SIGNALS_REMAIN: 'Investigate the flagged checks on the corrected deployment before accepting the work.',
  }[decision];
  return {
    kind: 'changeplane.runtime-incident', decision, nextAction, binding, incidentDigest, gaps, unmapped,
    handoffs: tasks, correction, provenance: original.report.provenance,
    authority: { ...authority, agentLaunched: false, sourceWriteAuthorized: false },
    limitation: 'PRs and owners are investigation leads. Other changes can contribute. A subsequent sample cannot prove causation, certify a fix or close an issue.',
  };
}
