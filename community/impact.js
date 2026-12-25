import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { effectiveProtectedPaths, isEvidenceControlPath } from '../examples/changeplane-evidence-policy.js';
import { matchesPathRule } from '../src/lib/changeplane.js';
import { assess, canonical, validatePolicy } from './core.js';
import { exactImpactPath, readImpactSnapshot } from './impact-git.js';
import { operationName, readBoundedJson, runtimeSample, sampleRuntimeCalls } from './rollout.js';
import { CollectionError } from './transport.js';
import { validateLimits } from './outcome.js';

const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const isTest = path => /(?:^|\/)(?:__tests__|tests?|specs?|e2e)\/|\.(?:test|spec)\.[^/]+$/iu.test(path);
const extensions = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];
const invalid = () => { throw new CollectionError('IMPACT_CONFIG_INVALID'); };

export function pathRule(value) {
  if (typeof value !== 'string') return false;
  const path = value.endsWith('/**') ? value.slice(0, -3) : value;
  return exactImpactPath(path) && !/[*?\[\]]/u.test(path);
}

function trustedRules(policy, mapping) {
  try {
    const trusted = policy === undefined ? { protectedPaths: { block: [], requireApproval: [] } } : validatePolicy(policy);
    const protectedPaths = effectiveProtectedPaths(trusted);
    const { operations = [], criticalPaths = [] } = mapping ?? {};
    if (mapping && (mapping.schemaVersion !== 1
      || Object.keys(mapping).some(key => !['schemaVersion', 'operations', 'criticalPaths'].includes(key)))) invalid();
    if (!Array.isArray(criticalPaths) || criticalPaths.length > 100 || !criticalPaths.every(pathRule)
      || !Array.isArray(operations) || operations.length > 100) invalid();
    const unique = new Set();
    for (const item of operations) {
      if (!operationName(item?.name) || !pathRule(item.path)
        || item.critical !== undefined && typeof item.critical !== 'boolean'
        || Object.keys(item).some(key => !['name', 'path', 'critical', 'limits'].includes(key))) invalid();
      if (item.limits !== undefined) validateLimits(item.name, item.limits);
      const key = canonical([item.name, item.path]);
      if (unique.has(key)) invalid();
      unique.add(key);
    }
    return { protectedPaths, operations, criticalPaths };
  } catch { invalid(); }
}

function importTargets(importer, specifier, tracked) {
  const target = posix.join(posix.dirname(importer), specifier);
  if (tracked.has(target)) return [target];
  const candidates = extensions.flatMap(ext => [target + ext, target + '/index' + ext]);
  if (target.endsWith('.js')) candidates.push(target.slice(0, -3) + '.ts', target.slice(0, -3) + '.tsx');
  return candidates.filter(path => tracked.has(path));
}

// These are review hints from the default tree. No modules are loaded, and
// unresolved aliases or computed specifiers cannot prove independence.
function sourceHints(source, changed, gaps) {
  const reverse = new Map(), sensors = new Map(), dependents = [];
  if (!source) {
    gaps.add('SOURCE_SCAN_UNAVAILABLE');
    return { sensors, dependents };
  }
  const imports = /(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"\r\n\\]{1,300})['"]/gu;
  const observe = /\bsensor\.observe\s*\(\s*['"]([A-Za-z][A-Za-z0-9_.-]{0,95})['"]\s*,/gu;
  for (const record of source.lines.split('\n')) {
    if (!record) continue;
    const separator = record.indexOf('\0');
    const path = record.slice(source.prefix.length, separator);
    const line = record.slice(separator + 1).trim();
    if (!record.startsWith(source.prefix) || separator <= source.prefix.length || !source.tracked.has(path) || !exactImpactPath(path)) {
      gaps.add('SOURCE_SCAN_INCOMPLETE');
      continue;
    }
    if (/^(?:\/\/|\/\*|\*)/u.test(line)) continue;
    for (const [, specifier] of line.matchAll(imports)) {
      const targets = importTargets(path, specifier, source.tracked);
      for (const target of targets) {
        if (!reverse.has(target)) reverse.set(target, new Map());
        reverse.get(target).set(path, targets.length > 1);
      }
    }
    if (isTest(path)) continue;
    for (const [, name] of line.matchAll(observe)) {
      if (sensors.size >= 100 && !sensors.has(name)) { gaps.add('SENSOR_HINT_LIMIT'); continue; }
      if (!sensors.has(name)) sensors.set(name, new Set());
      sensors.get(name).add(path);
    }
  }
  const queue = [...changed].map(path => ({ path, depth: 0 }));
  const seen = new Set(changed);
  for (const current of queue) {
    for (const [path, ambiguous] of reverse.get(current.path) ?? []) {
      if (ambiguous) gaps.add('AMBIGUOUS_IMPORT');
      if (seen.has(path)) continue;
      if (dependents.length === 500) { gaps.add('DEPENDENT_LIMIT'); return { sensors, dependents }; }
      seen.add(path);
      const item = { path, via: current.path, depth: current.depth + 1, ambiguous };
      dependents.push(item);
      queue.push(item);
    }
  }
  return { sensors, dependents };
}

function operationIndex(operations, sensors) {
  const index = new Map();
  for (const { name, path, critical, limits } of operations) {
    if (!index.has(name)) index.set(name, { name, rules: [], critical: false });
    const entry = index.get(name);
    entry.rules.push(path);
    if (limits) entry.limits = limits;
    entry.critical ||= critical === true;
  }
  for (const [name, paths] of sensors) {
    if (!index.has(name)) index.set(name, { name, rules: [], critical: false });
    const entry = index.get(name);
    entry.hints = [...paths].filter(path => !entry.rules.some(rule => matchesPathRule(path, rule)));
  }
  return index;
}

function runtimeContext(traces, index, watched, candidates, gaps) {
  if (!traces) return null;
  const { service, environment, revision, file } = traces;
  const { document, dropped } = runtimeSample(traces.sample ?? readBoundedJson(file));
  const counters = new Map([...index.keys()].map(name => [name, { samples: 0, errors: 0 }]));
  const { directCalls, missingParents, sourceMatches } = sampleRuntimeCalls(
    { service, environment, revision }, document, counters, new Set(candidates));
  const affected = new Set(watched.keys());
  for (const item of sourceMatches) {
    if (item.unlistedSamples > 0) gaps.add('UNLISTED_SAMPLED_OPERATION');
    for (const name of item.names) {
      affected.add(name);
      const op = watched.get(name);
      if (!op || !op.changedPaths.includes(item.path) && !op.dependentPaths.includes(item.path)) {
        gaps.add('SOURCE_MAPPING_CONFLICT');
      }
    }
  }
  const related = directCalls.filter(edge => affected.has(edge.caller) || affected.has(edge.callee));
  const neighbors = new Set(related.flatMap(edge => [edge.caller, edge.callee]));
  const operations = [];
  for (const [name, counts] of counters) {
    if (!affected.has(name) && !neighbors.has(name)) continue;
    if (!counts.samples) gaps.add('MISSING_OPERATION_SAMPLES');
    operations.push({ name, ...counts, critical: index.get(name).critical });
  }
  if (missingParents) gaps.add('MISSING_SAMPLED_PARENTS');
  if (dropped) gaps.add('SENSOR_DROPS');
  return { service, environment, revision, operations, sourceMatches, directCalls: related, missingParents, droppedOperations: dropped };
}

function savedChecks(ci, policy, binding, files) {
  if (ci === undefined) return null;
  if (!ci || !policy || !Array.isArray(ci.plannedPaths) || ci.baseSha !== binding.baseSha || ci.headSha !== binding.headSha
    || Object.keys(ci).some(key => !['baseSha', 'headSha', 'currentHeadSha', 'plannedPaths', 'checks'].includes(key))) {
    throw new CollectionError('RUNTIME_CI_INVALID');
  }
  try {
    const result = assess({ schemaVersion: 1, ...ci, policy, files });
    return { decision: result.decision, inputDigest: result.inputDigest, reasons: [...new Set(result.findings.map(item => item.code))] };
  } catch { throw new CollectionError('RUNTIME_CI_INVALID'); }
}

export function inspectGitImpact(options = {}) {
  return analyzeImpact(readImpactSnapshot(options), options);
}

export function analyzeImpact({ binding, files, policy, mapping, source }, options = {}) {
  const { operations, protectedPaths, criticalPaths } = trustedRules(policy, mapping);
  const ci = savedChecks(options.ci, policy, binding, files);
  const changed = new Set(files.flatMap(file => file.previousPath ? [file.previousPath, file.path] : [file.path]));
  const gaps = new Set();
  if (!policy) gaps.add('NO_REPOSITORY_POLICY');
  const { sensors, dependents } = sourceHints(source, changed, gaps);
  const candidates = [...changed, ...dependents.map(item => item.path)];
  const index = operationIndex(operations, sensors);
  const watched = new Map(), mapped = new Set();
  let links = 0;
  for (const { name, rules, hints = [], critical, limits } of index.values()) {
    const paths = candidates.filter(path => hints.includes(path) || rules.some(rule => matchesPathRule(path, rule)));
    if (!paths.length) continue;
    links += paths.length;
    if (links > 10_000) throw new CollectionError('COLLECTION_LIMIT');
    const ambiguous = rules.length + hints.length > 1;
    if (ambiguous) gaps.add('AMBIGUOUS_OPERATION');
    if (hints.length) gaps.add('UNCONFIRMED_SENSOR_HINT');
    const direct = paths.filter(path => changed.has(path));
    for (const path of direct) mapped.add(path);
    watched.set(name, { name, critical, ambiguous, source: hints.length ? 'source-hint' : 'trusted-map',
      ...(!ambiguous && limits ? { limits } : {}),
      ...(ambiguous ? { mappingCandidates: { rules, hints } } : {}),
      changedPaths: direct, dependentPaths: paths.filter(path => !changed.has(path)) });
  }
  const unmappedPaths = [...changed].filter(path => !mapped.has(path));
  if (unmappedPaths.length) gaps.add('UNMAPPED_PATHS');
  const critical = candidates.filter(path => criticalPaths.some(rule => matchesPathRule(path, rule)));
  const protectedFiles = [];
  for (const path of changed) {
    if (protectedPaths.block.some(rule => matchesPathRule(path, rule))) protectedFiles.push({ path, reason: 'BLOCKED_PATH' });
    else if (isEvidenceControlPath(path) || protectedPaths.requireApproval.some(rule => matchesPathRule(path, rule))) {
      protectedFiles.push({ path, reason: 'PROTECTED_PATH_REQUIRES_APPROVAL' });
    }
  }
  const runtime = runtimeContext(options.traces, index, watched, candidates, gaps);
  const watch = [...watched.values()];
  const review = protectedFiles.length || critical.length || watch.some(item => item.critical || item.ambiguous)
    || runtime?.operations.some(item => item.critical) || gaps.has('AMBIGUOUS_IMPORT') || gaps.has('SOURCE_MAPPING_CONFLICT');
  const decision = review ? 'REVIEW_REQUIRED' : gaps.size ? 'PARTIAL' : 'MAPPED';
  const removed = new Set(files.flatMap(file => file.status === 'D' ? [file.path] : file.previousPath ? [file.previousPath] : []));
  const suggestedTests = candidates.filter(path => isTest(path) && !removed.has(path));
  const nextAction = {
    REVIEW_REQUIRED: 'Have the repository owner inspect protected paths, critical flows and ambiguous links before relying on this map.',
    PARTIAL: 'Review the reported gaps and add missing operation mappings on the trusted default branch.',
    MAPPED: 'Exercise the mapped operations and review their behavior on this exact revision.',
  }[decision];
  return {
    kind: 'changeplane.git-impact', decision, nextAction,
    ...(ci ? { ci } : {}),
    binding: { ...binding, diffDigest: digest({ mergeBase: binding.mergeBase, headSha: binding.headSha, files }),
      policyDigest: policy ? digest(policy) : null,
      mappingDigest: mapping ? digest(mapping) : null },
    files, protectedFiles, criticalPaths: critical, dependents, suggestedTests,
    watch, unmappedPaths, gaps: [...gaps], runtime,
    authority: { advisory: true, guardPublished: false, approvalAuthorized: false, repairAuthorized: false, mergeAuthorized: false },
    limitation: 'Local committed diff only. Import and sensor hints are heuristic. Verify the PR head and any deployment independently.',
  };
}
