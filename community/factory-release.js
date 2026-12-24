import { join } from 'node:path';
import { readIncident } from './incident.js';
import { fingerprint, outcomeEvidence, readMonitor, rolloutOutcome } from './monitor.js';
import { readBoundedJson } from './rollout.js';
import { digest, exact, requireCase, same, verifyProof } from './factory-proof.js';

const key = item => item.task + ':' + item.criterion;
const proof = condition => requireCase(condition, 'FACTORY_PROOF_INVALID');

function releaseEvidence({ pin, snapshot, delivery, criteria, gap }, release, gitSha, runtime, incidentDigest = null) {
  const state = { gitSha, built: false, verified: false, deployed: false, trafficObserved: false,
    outcome: 'UNOBSERVED', criteria: criteria.map(item => ({ ...item, behavior: 'UNKNOWN', observation: 'UNKNOWN' })) };
  if (runtime) {
    const evidence = outcomeEvidence(rolloutOutcome(runtime), true);
    state.inventoryDecision = runtime.decision;
    state.runtimeEvidenceDigest = fingerprint(evidence);
  }
  if (!release) {
    gap('RELEASE_MISSING', 'release owner', 'Collect the build and independent behavior records for the merged revision.');
    return state;
  }
  proof(digest(release.artifactSha256));
  const subject = { epoch: pin.epoch, repositoryId: delivery.repositoryId, planDigest: delivery.planDigest,
    deliveryDigest: delivery.digest, gitSha, artifactSha256: release.artifactSha256, incidentDigest };
  state.artifactSha256 = subject.artifactSha256;
  const verify = (role, binding) => {
    const evidence = verifyProof(pin, role, release[role], binding);
    proof(evidence.atMs <= snapshot.observedAtMs);
    return evidence;
  };
  const build = release.build && verify('build', subject);
  if (build) {
    proof(exact(build, ['subject', 'atMs']));
    state.built = true;
  } else gap('BUILD_MISSING', 'build owner', 'Match the artifact digest to the merged revision using the independent build log.');
  if (release.verifier) {
    const test = verify('verifier', { ...subject, scenarioDigest: pin.scenarioDigest });
    proof(exact(test, ['subject', 'atMs', 'results']) && (!build || test.atMs >= build.atMs)
      && Array.isArray(test.results) && test.results.length === criteria.length);
    for (const [i, item] of test.results.entries()) {
      proof(exact(item, ['task', 'criterion', 'met']) && item.task === criteria[i].task
        && item.criterion === criteria[i].criterion && typeof item.met === 'boolean');
      state.criteria[i].behavior = item.met ? 'MET' : 'VIOLATED';
      if (!item.met) gap('SCENARIO_FAILED', criteria[i].owner, 'Reproduce the independent scenario on this artifact.', criteria[i]);
    }
    state.verified = test.results.every(item => item.met);
  } else gap('VERIFICATION_MISSING', 'independent reviewer', 'Run the pinned scenarios on the exact combined artifact.');
  if (!runtime) {
    gap('OBSERVATIONS_MISSING', 'service owner', 'Collect signed trace windows and the independent deployment and traffic records.');
    return state;
  }
  const { binding, provenance, windows } = runtime;
  const { deployment, service, environment, targetId, inventoryDigest } = binding;
  proof(provenance.producerVerified && binding.rulesDigest === pin.rulesDigest && binding.deliveryDigest === delivery.digest
    && deployment.gitSha === gitSha && deployment.artifactSha256 === release.artifactSha256);
  const target = { ...subject, deployment, service, environment, targetId };
  state.deployment = deployment;
  Object.assign(state, { inventoryDigest, environment, windows: windows.length,
    latestTrafficPercent: windows.at(-1)?.trafficPercent ?? null });
  if (release.deployment) {
    const deployed = verify('deployment', target);
    proof(exact(deployed, ['subject', 'atMs']) && deployed.atMs >= deployment.activatedAtMs
      && (!build || build.atMs <= deployment.activatedAtMs));
    state.deployed = Boolean(build);
  } else gap('DEPLOYMENT_MISSING', 'deployment owner', 'Supply a separate deployment record for this build and target.');
  if (windows.length && release.traffic) {
    const traffic = verify('traffic', { ...target, inventoryDigest, rulesDigest: pin.rulesDigest });
    proof(exact(traffic, ['subject', 'atMs', 'windows']) && traffic.atMs >= windows.at(-1).endMs
      && Array.isArray(traffic.windows) && traffic.windows.length === windows.length);
    for (const [i, window] of windows.entries()) {
      const { startMs, endMs, trafficPercent } = window;
      proof(same(traffic.windows[i], { startMs, endMs, trafficPercent }));
    }
    state.trafficObserved = state.deployed && windows.at(-1).trafficPercent === 100;
    if (windows.at(-1).trafficPercent < 100) gap('PARTIAL_TRAFFIC', 'service owner', 'Recheck after a full traffic window.');
  } else gap('TRAFFIC_MISSING', 'service owner', 'Confirm window boundaries and exposure with the independent traffic source.');
  const latest = new Set(runtime.latestChecks.map(key));
  for (const criterion of state.criteria) {
    const matches = item => key(criterion) === key(item);
    const signals = [...new Set(runtime.alerts.filter(matches).map(alert => alert.signal))];
    const gaps = [...new Set(windows.flatMap(window => window.findings.filter(matches).flatMap(item => item.gaps)))];
    if (!latest.has(key(criterion))) gaps.push('UNMAPPED_CRITERION');
    criterion.gaps = gaps;
    criterion.signals = signals;
    if (signals.length) {
      criterion.observation = 'SIGNAL';
      gap('RUNTIME_SIGNAL', criterion.owner, 'Review the incident handoff and reproduce this criterion.', criterion);
    } else if (gaps.length) {
      gap('COVERAGE_MISSING', criterion.owner, 'Supply comparable observations for the original criterion.', criterion);
    } else if (state.trafficObserved) criterion.observation = 'NO_SIGNAL_OBSERVED';
  }
  state.outcome = runtime.alerts.length ? 'INVESTIGATE'
    : state.trafficObserved && runtime.decision === 'NO_SIGNAL_OBSERVED' ? 'NO_SIGNAL_OBSERVED' : 'INCOMPLETE';
  return state;
}

export function inspectReleases(context) {
  const { directory, runtimeTrustFile, pin, snapshot, delivery, gap, verifyCorrection } = context;
  let original, incident, correction, runtimePolicy;
  if (snapshot.rollout === true) {
    proof(runtimeTrustFile && digest(pin.rulesDigest));
    const load = () => readBoundedJson(runtimeTrustFile, { noFollow: true });
    runtimePolicy = load();
    proof(fingerprint(runtimePolicy) === pin.runtimeTrustDigest && !Object.values(pin.keys).includes(runtimePolicy.publicKey));
    const dir = join(directory, 'rollout');
    original = readMonitor(dir, snapshot.repository, runtimeTrustFile);
    proof(original.binding.deliveryDigest === delivery.digest && original.binding.rulesDigest === pin.rulesDigest);
    if (original.alerts.length) {
      incident = readIncident(dir, snapshot.correction?.rollout === true ? join(directory, 'fix') : undefined,
        snapshot.repository, runtimeTrustFile);
      proof(same(incident.binding, original.binding));
    }
    proof(same(load(), runtimePolicy));
  }
  const history = [];
  const first = releaseEvidence({ ...context, gap: (...args) => history.push(args) },
    snapshot.release, delivery.baseSha, original);
  const handoffs = (incident?.handoffs ?? []).map(({ task, criterion, pullRequest, signals, reproduce }) =>
    ({ task, criterion, pullRequest, owner: context.criteria.find(item => item.task === task).owner, signals, reproduce }));
  if (snapshot.correction) {
    const fix = snapshot.correction;
    proof(incident?.incidentDigest && fix.incidentDigest === incident.incidentDigest);
    const ref = verifyCorrection(fix);
    const measured = incident.correction;
    if (measured) proof(measured.headSha === fix.headSha && measured.pullRequest === fix.pullRequest);
    correction = { ...ref, ...releaseEvidence(context, fix.release, fix.mergeCommitSha, measured, incident.incidentDigest) };
    // Keep unresolved gaps in the original incident. A later clean sample
    // can address a signal, never missing evidence about its origin.
    for (const args of history) if (args[0] !== 'RUNTIME_SIGNAL') gap(...args);
  } else {
    for (const args of history) gap(...args);
  }
  const latest = correction ?? first;
  const correctionObserved = Boolean(correction && correction.ci === 'EVIDENCE_SATISFIED'
    && correction.verified && correction.trafficObserved && correction.outcome === 'NO_SIGNAL_OBSERVED'
    && first.trafficObserved && first.verified && history.every(([code]) => code === 'RUNTIME_SIGNAL'));
  return { original: first, correction: correction ?? null, incidentDigest: incident?.incidentDigest ?? null, handoffs,
    correctionObserved, deployed: latest.deployed, observedOutcome: latest.outcome };
}
