import { createHash } from 'node:crypto';
import { statSync, watch } from 'node:fs';
import { join } from 'node:path';
import { canonical } from './core.js';
import { prepareOutcome } from './outcome.js';
import { effectLimits } from './effects.js';
import { readBoundedJson } from './rollout.js';
import { CollectionError } from './transport.js';
import { unpackInventory, verifyInventory } from './runtime-trust.js';

export const fingerprint = value => createHash('sha256').update(canonical(value)).digest('hex');
const positive = value => Number.isSafeInteger(value) && value > 0;
const hex = (value, length) => typeof value === 'string' && value.length === length && /^[0-9a-f]+$/u.test(value);
const label = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u.test(value);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && keys.length === Object.keys(value).length && keys.every(key => Object.hasOwn(value, key));
const scopeKeys = ['schemaVersion', 'repositoryId', 'service', 'environment', 'targetId'];
const requireRecord = (ok, code = 'MONITOR_DEPLOYMENT_INVALID') => { if (!ok) throw new CollectionError(code); };
const read = (dir, file, sha256) => readBoundedJson(join(dir, file), { noFollow: true, sha256 });
const manifest = dir => read(dir, 'deployment.json');
function checkProvenance(input) {
  const provenance = verifyInventory(input);
  function recheck() {
    if (input.trustFile !== undefined) {
      requireRecord(canonical(verifyInventory(input)) === canonical(provenance), 'EVIDENCE_CHANGED');
    }
  }
  return { provenance, recheck };
}
const authority = Object.freeze({ advisory: true, authenticated: false, guardPublished: false, acceptanceAuthorized: false,
  approvalAuthorized: false, mergeAuthorized: false, repairAuthorized: false, deployAuthorized: false, rollbackAuthorized: false });

function deployment(value) {
  return exact(value, ['id', 'generation', 'gitSha', 'artifactSha256', 'activatedAtMs']) && label(value.id)
    && positive(value.generation) && hex(value.gitSha, 40) && hex(value.artifactSha256, 64)
    && positive(value.activatedAtMs) && value.activatedAtMs <= Date.now();
}

function newer(current, previous) {
  return deployment(current) && current.generation > previous.generation && current.activatedAtMs > previous.activatedAtMs
    && current.id !== previous.id && current.artifactSha256 !== previous.artifactSha256 && current.gitSha !== previous.gitSha;
}

function checkWindow(item, earliest, baseline = false) {
  const keys = ['startMs', 'endMs', 'sha256'];
  if (!baseline) keys.push('trafficPercent');
  requireRecord(exact(item, keys) && positive(item.startMs) && positive(item.endMs)
    && item.startMs >= earliest && item.startMs < item.endMs && item.endMs <= Date.now() && hex(item.sha256, 64)
    && (baseline || Number.isFinite(item.trafficPercent) && item.trafficPercent > 0 && item.trafficPercent <= 100),
  'MONITOR_WINDOW_INVALID');
}

function checkManifest(record, delivery, plan) {
  const keys = [...scopeKeys, 'deliveryDigest', 'baseline', 'candidate', 'before', 'windows'];
  if (record?.owners !== undefined) keys.push('owners');
  requireRecord(exact(record, keys) && record.schemaVersion === 1 && label(record.targetId)
    && record.repositoryId === delivery?.repositoryId && record.deliveryDigest === delivery?.digest
    && record.service === plan?.service && record.environment === plan?.environment
    && deployment(record.baseline) && record.baseline.gitSha === plan.baseline && newer(record.candidate, record.baseline)
    && record.candidate.gitSha === delivery.baseSha);
  checkWindow(record.before, record.baseline.activatedAtMs, true);
  requireRecord(record.before.endMs <= record.candidate.activatedAtMs, 'MONITOR_WINDOW_INVALID');
  if (record.owners !== undefined) {
    requireRecord(Array.isArray(delivery.tasks) && record.owners && typeof record.owners === 'object' && !Array.isArray(record.owners)
      && Object.entries(record.owners).every(([task, owner]) => label(owner) && delivery.tasks.some(item => item.task === task)));
  }
}

function evaluateWindows(directory, record, prepared, prior = [], payload = record) {
  requireRecord(Array.isArray(record.windows) && record.windows.length <= 24, 'MONITOR_WINDOW_INVALID');
  const seen = new Set();
  const files = [];
  let bytes = 0;
  if (prepared.effectPolicy) requireRecord(prepared.effectPolicy.targetId === record.targetId
    && prepared.effectPolicy.trust === 'signed' && Object.hasOwn(payload, 'signature'), 'RUNTIME_SIGNATURE_INVALID');
  let earliest = record.candidate.activatedAtMs;
  const windows = record.windows.map((window, i) => {
    checkWindow(window, earliest);
    requireRecord(!seen.has(window.sha256), 'MONITOR_WINDOW_INVALID');
    seen.add(window.sha256);
    earliest = window.endMs;
    if (!prepared.effectPolicy && prior[i]) return prior[i]; // Follow mode already checked the immutable descriptor prefix.
    const filename = (i + 1) + '.json';
    if (prepared.effectPolicy) {
      bytes += statSync(join(directory, filename)).size;
      requireRecord(bytes <= effectLimits.bytes, 'COLLECTION_LIMIT');
    }
    const sample = read(directory, filename, window.sha256);
    const selected = Object.hasOwn(payload, 'signature') ? { ...window, deployment: record.candidate } : window;
    // A single intent may span several adjacent files. Verify and join the
    // entire signed prefix once, including on follow and cold restart.
    if (prepared.effectPolicy) {
      files.push({ sample, window: selected });
      if (i < record.windows.length - 1) return { ...window, number: i + 1, decision: 'AWAITING_SAMPLES',
        findings: [], checks: [], unmapped: [] };
    }
    const result = prepared.effectPolicy ? prepared.observeWindows(files)
      : prepared.observe(sample, selected, record.candidate.gitSha);
    return { ...window, number: i + 1, decision: result.decision, droppedOperations: result.droppedOperations,
      ...(result.coverage ? { coverage: result.coverage } : {}),
      findings: result.checks.filter(item => item.signals.length || item.gaps.length), checks: result.checks, unmapped: result.unmapped };
  });
  requireRecord(canonical(manifest(directory)) === canonical(payload), 'EVIDENCE_CHANGED');
  return windows;
}

function summarize(record, prepared, windows, provenance) {
  const last = windows.at(-1);
  const gaps = new Set();
  if (last && last.trafficPercent < 100) gaps.add('PARTIAL_TRAFFIC');
  const alerts = [];
  let previous = new Set();
  for (const window of windows) {
    const current = new Set();
    for (const item of window.findings) {
      for (const gap of item.gaps) gaps.add(gap);
      for (const signal of item.signals) {
        const id = canonical([item.task, item.criterion, signal]);
        if (!previous.has(id)) alerts.push({ window: window.number, task: item.task, criterion: item.criterion,
          operation: item.operation, pullRequest: item.pullRequest, signal });
        current.add(id);
      }
    }
    previous = current;
    if (window.unmapped.length) gaps.add('UNMAPPED_CRITERIA');
  }
  const decision = !last ? 'AWAITING_SAMPLES' : alerts.length ? 'INVESTIGATE' : gaps.size ? 'INCOMPLETE' : 'NO_SIGNAL_OBSERVED';
  const nextAction = {
    AWAITING_SAMPLES: 'Publish the first completed local window for this deployment.',
    INVESTIGATE: 'Run incident on this directory to review the affected tasks and reproduce the signal.',
    INCOMPLETE: 'Check the coverage gaps and collect comparable samples at full traffic.',
    NO_SIGNAL_OBSERVED: 'Review the sampled windows and confirm the intended behavior independently.',
  }[decision];
  const binding = { ...prepared.binding, candidate: record.candidate.gitSha, targetId: record.targetId,
    deployment: record.candidate, inventoryDigest: fingerprint(record) };
  if (provenance.producerVerified) binding.issuer = { keyId: provenance.keyId, epoch: provenance.epoch };
  return {
    kind: 'changeplane.rollout-monitor', decision, nextAction, binding,
    baselineDeployment: record.baseline, alerts, gaps: [...gaps],
    ...(last?.coverage ? { coverage: last.coverage, effectPolicy: prepared.effectPolicy } : {}),
    windows: windows.map(({ checks, unmapped, ...summary }) => summary),
    latestChecks: last?.checks ?? [], unmapped: last?.unmapped ?? [],
    provenance, authority, limitation: provenance.producerVerified
      ? 'The pinned producer signed the local inventory and measurements. Live deployment state and collection coverage still require verification.'
      : 'Local snapshots only. Digests detect mismatches. Deployment identity, traffic share and collection coverage are operator declarations.',
  };
}

// Fixed filenames only. The operator publishes numbered exports first and
// replaces deployment.json last. Never follow a path supplied inside a file.
export function openRollout(directory, repository, trustFile) {
  const payload = manifest(directory);
  const record = unpackInventory(payload, trustFile);
  const delivery = read(directory, 'delivery.json'), plan = read(directory, 'checks.json');
  checkManifest(record, delivery, plan);
  requireRecord(plan.checks?.length <= 40, 'OUTCOME_RULE_INVALID');
  const before = trustFile === undefined ? record.before : { ...record.before, deployment: record.baseline };
  const { provenance, recheck } = checkProvenance({ directory, payload, trustFile, role: 'rollout', rulesDigest: fingerprint(plan) });
  const prepared = prepareOutcome(delivery, plan, read(directory, 'before.json', record.before.sha256), repository, before);
  const windows = evaluateWindows(directory, record, prepared, [], payload);
  recheck();
  function recheckOrigin() {
    requireRecord(canonical(manifest(directory)) === canonical(payload), 'EVIDENCE_CHANGED');
    recheck();
  }
  return { record, prepared, windows, trustFile, recheckOrigin, report: summarize(record, prepared, windows, provenance) };
}

export function readMonitor(directory, repository, trustFile) {
  return openRollout(directory, repository, trustFile).report;
}

// Both the repository reader and the offline reconciliation use every
// window, including alerts followed by a quiet sample.
export function rolloutOutcome(report) {
  return { ...report, checks: report.windows.flatMap(w =>
    w.findings.map(({ task, criterion, signals, gaps }) => ({ task, criterion, signals, gaps, window: w.number }))) };
}

export function outcomeEvidence(outcome, signed) {
  const { binding, provenance, windows } = outcome;
  return { authenticated: signed, rulesDigest: binding.rulesDigest,
    ...(outcome.coverage ? { coverage: outcome.coverage } : {}),
    ...(signed ? { authenticationScope: 'SIGNED_INVENTORY_ONLY', deploymentVerified: false,
      environment: binding.environment, issuer: binding.issuer,
      expiresAtMs: provenance.expiresAtMs, inventoryDigest: binding.inventoryDigest,
      gitSha: binding.deployment.gitSha, artifactSha256: binding.deployment.artifactSha256,
      windows: windows.length, latestTrafficPercent: windows.at(-1)?.trafficPercent ?? null,
      gaps: outcome.gaps } : {}),
    outcomeDigest: fingerprint(outcome),
    signals: outcome.checks.filter(check => check.signals.length).map(({ task, criterion, signals, window }) =>
      ({ task, criterion, signals, ...(signed ? { window } : {}) })) };
}

function readFollowup(directory, original, role) {
  requireRecord(!original.prepared.effectPolicy, 'OUTCOME_RULE_INVALID');
  const payload = manifest(directory);
  const { trustFile, prepared, report } = original;
  const record = unpackInventory(payload, trustFile);
  const { provenance, recheck } = checkProvenance({ directory, payload, trustFile, role, rulesDigest: prepared.binding.rulesDigest });
  requireRecord(provenance.keyId === report.provenance.keyId && provenance.epoch === report.provenance.epoch, 'EVIDENCE_CHANGED');
  function measure(observer) {
    const windows = evaluateWindows(directory, record, observer, [], payload);
    original.recheckOrigin();
    recheck();
    return windows;
  }
  return { record, provenance, measure };
}

// The correction reuses the original criterion references and baseline. A
// separate PR identifies the proposed fix without rewriting the issue receipt.
export function observeCorrection(directory, original, incidentDigest) {
  const { record: fix, provenance, measure } = readFollowup(directory, original, 'correction');
  const { record, prepared } = original;
  requireRecord(exact(fix, [...scopeKeys, 'incidentDigest', 'pullRequest', 'headSha', 'candidate', 'windows'])
    && scopeKeys.every(key => fix[key] === record[key]) && fix.incidentDigest === incidentDigest
    && positive(fix.pullRequest) && hex(fix.headSha, 40) && newer(fix.candidate, record.candidate)
    && ![...original.report.latestChecks, ...original.report.unmapped].some(item =>
      item.pullRequest === fix.pullRequest || item.headSha === fix.headSha)
    && fix.candidate.gitSha !== record.baseline.gitSha && fix.candidate.id !== record.baseline.id
    && fix.candidate.artifactSha256 !== record.baseline.artifactSha256
    && fix.candidate.activatedAtMs >= record.windows.at(-1).endMs, 'MONITOR_CORRECTION_INVALID');
  const windows = measure(prepared);
  const report = summarize(fix, prepared, windows, provenance);
  return { ...report, baselineDeployment: record.baseline, pullRequest: fix.pullRequest, headSha: fix.headSha, incidentDigest };
}

export function observeRestoration(directory, original, incidentDigest, active) {
  const { record: restored, provenance, measure } = readFollowup(directory, original, 'restoration');
  const { record, prepared } = original;
  requireRecord(exact(restored, [...scopeKeys, 'incidentDigest', 'candidate', 'windows'])
    && scopeKeys.every(key => restored[key] === record[key]) && restored.incidentDigest === incidentDigest
    && deployment(restored.candidate) && restored.candidate.generation === active.generation
    && restored.candidate.activatedAtMs >= active.activatedAtMs
    && ['id', 'gitSha', 'artifactSha256'].every(key => restored.candidate[key] === active.artifact[key]));
  const windows = measure({ observe: prepared.observeRestored });
  const report = summarize(restored, prepared, windows, provenance);
  return { binding: report.binding, decision: report.decision, gaps: report.gaps, alerts: report.alerts, provenance,
    latestChecks: report.latestChecks, startMs: windows[0]?.startMs, endMs: windows.at(-1)?.endMs };
}

function fileStamp(path) {
  const file = statSync(path, { bigint: true });
  return [file.ino, file.ctimeNs, file.mtimeNs, file.size].join('/');
}

function evidenceStamps(directory, count) {
  return ['delivery.json', 'checks.json', 'before.json', ...Array.from({ length: count }, (_, i) => (i + 1) + '.json')]
    .map(name => fileStamp(join(directory, name)));
}

// Only a manifest change triggers work. Reuse measured windows while following,
// verify every byte again at timeout and refuse replacements or truncated history.
export function followMonitor(directory, seconds, emit, trustFile) {
  requireRecord(positive(seconds) && seconds <= 3600, 'INPUT_INVALID');
  return new Promise((resolve, reject) => {
    let current, watcher, timer, expiry, fallback, stamps, stopped = false, lastWindow = 0;
    const deployment = join(directory, 'deployment.json');
    function publish(report, observedStamp) {
      stamps = evidenceStamps(directory, report.windows.length);
      if (report.provenance.producerVerified) {
        clearTimeout(expiry);
        expiry = setTimeout(() => update(), Math.max(1, report.provenance.expiresAtMs - Date.now() + 1));
      }
      emit({ ...report, newAlerts: report.alerts.filter(item => item.window > lastWindow) });
      lastWindow = report.windows.length;
      // Watch notifications can be coalesced while the consumer handles a
      // report. Re-read a changed manifest through the same trust checks,
      // even if the OS never delivers a second event. Each publication
      // must advance the bounded window prefix. No polling on idle inputs.
      if (observedStamp !== undefined && fileStamp(deployment) !== observedStamp) {
        queueMicrotask(() => update());
      }
    }
    function finish(error) {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(expiry);
      clearInterval(fallback);
      watcher?.close();
      if (error) reject(error);
      else resolve();
    }
    function localFallback(error) {
      if (stopped || fallback) return;
      if (!['EMFILE', 'ENFILE', 'ENOSPC', 'ENOSYS', 'EPERM', 'EACCES'].includes(error.code)) return finish(error);
      watcher?.close();
      let previous;
      fallback = setInterval(() => {
        try {
          const key = fileStamp(join(directory, 'deployment.json'));
          if (key !== previous) update();
          previous = key;
        } catch (cause) { finish(cause); }
      }, 250);
    }
    function update(final = false) {
      if (stopped) return;
      try {
        const observedStamp = fileStamp(deployment);
        const payload = manifest(directory);
        const record = unpackInventory(payload, trustFile);
        const prefix = current.record.windows.length;
        requireRecord(evidenceStamps(directory, prefix).every((stamp, i) => stamp === stamps[i]), 'EVIDENCE_CHANGED');
        requireRecord(Array.isArray(record.windows) && canonical({ ...record, windows: record.windows.slice(0, prefix) })
          === canonical(current.record), 'EVIDENCE_CHANGED');
        const { provenance, recheck } = checkProvenance({ directory, payload, trustFile, role: 'rollout', rulesDigest: current.report.binding.rulesDigest });
        requireRecord(provenance.keyId === current.report.provenance.keyId && provenance.epoch === current.report.provenance.epoch,
          'EVIDENCE_CHANGED');
        if (final) {
          const fresh = openRollout(directory, undefined, trustFile);
          requireRecord(canonical(record) === canonical(fresh.record)
            && canonical(provenance) === canonical(fresh.report.provenance)
            && fresh.report.binding.rulesDigest === current.report.binding.rulesDigest, 'EVIDENCE_CHANGED');
          if (record.windows.length !== prefix) publish(fresh.report);
          finish();
        } else if (record.windows.length !== prefix) {
          const windows = evaluateWindows(directory, record, current.prepared, current.windows, payload);
          recheck();
          current = { ...current, record, windows, report: summarize(record, current.prepared, windows, provenance) };
          publish(current.report, observedStamp);
        }
      } catch (error) { finish(error); }
    }
    try {
      try {
        watcher = watch(directory, (_event, name) => { if (!name || name === 'deployment.json') update(); });
        watcher.on('error', localFallback);
      } catch (error) { localFallback(error); }
      if (stopped) return;
      const initialStamp = fileStamp(deployment);
      current = openRollout(directory, undefined, trustFile);
      timer = setTimeout(() => update(true), seconds * 1000);
      publish(current.report, initialStamp);
    } catch (error) { finish(error); }
  });
}
