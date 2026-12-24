import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { advise, applePeer, digest, once } from './local-advisor.js';
import { prepareOutcome, inspectOutcome } from './outcome.js';
import { readBoundedJson } from './rollout.js';
import { CollectionError } from './transport.js';

const requireValid = ok => { if (!ok) throw new CollectionError('INPUT_INVALID'); };
const sha = v => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const names = ['delivery','checks','before','after'];
const childCli = fileURLToPath(new URL('./local-scan.js',import.meta.url));
const ready = signal => { if (signal?.aborted) throw new CollectionError('COLLECTION_CANCELLED'); };

function openBundle(root, pin) {
  requireValid(sha(pin) && lstatSync(root).isDirectory());
  const manifest = readBoundedJson(join(root,'manifest.json'), { noFollow:true, sha256:pin });
  requireValid(manifest?.version === 1 && typeof manifest.isolate === 'boolean' && Object.keys(manifest).length === 3
    && Array.isArray(manifest.packets) && manifest.packets.length === 2);
  const packets = manifest.packets.map((hashes,i) => {
    const dir = join(root,String(i));
    requireValid(lstatSync(dir).isDirectory() && Array.isArray(hashes) && hashes.length === 4 && hashes.every(sha));
    const files = names.map(name => join(dir,name+'.json'));
    const values = files.map((file,k) => readBoundedJson(file,{ noFollow:true, sha256:hashes[k] }));
    const [delivery, plan, before, after] = values;
    if (plan?.effectPolicy?.trust !== 'local') throw new CollectionError('RUNTIME_SIGNATURE_INVALID');
    const { binding } = prepareOutcome(delivery,plan,before);
    if (after?.binding?.revision !== binding.candidate || after.binding.rulesDigest !== binding.rulesDigest
      || after.binding.deliveryDigest !== binding.deliveryDigest) throw new CollectionError('EVIDENCE_CHANGED');
    const counts = { intents:0, attempts:0, observations:0, windows:after.windows?.length };
    requireValid(Array.isArray(after.windows) && counts.windows >= 1 && counts.windows <= 24);
    for (const w of after.windows) {
      requireValid(Array.isArray(w?.streams) && w.streams.length <= 40);
      for (const stream of w.streams) for (const k of namesOfSources) {
        counts[k] += stream?.[k]?.rows?.length ?? 0;
        requireValid(Number.isSafeInteger(counts[k]) && counts[k] <= 10000);
      }
    }
    return { files, values, counts };
  });
  const [left,right] = packets.map(p => p.values);
  requireValid(left[0].digest === right[0].digest && left[1].effectPolicy.targetId !== right[1].effectPolicy.targetId);
  return { packets, isolate:manifest.isolate };
}
const namesOfSources = ['intents','attempts','observations'];

// Required work cannot be saved. At most one scan could be displaced
// before the first finding. Charge the slowest measured selection.
export function route(mode, isolate, profile, helperHash) {
  requireValid(['rules','apple','auto'].includes(mode));
  if (mode !== 'auto') return mode === 'rules' ? 'RULES_ONLY' : 'OPT_IN';
  const group = profile?.[isolate ? 'isolated' : 'inline'];
  const valid = values => Array.isArray(values) && values.length >= 3 && values.length <= 50
    && values.every(ms => Number.isFinite(ms) && ms > 0 && ms <= 30000);
  if (profile?.schema !== 1 || !sha(helperHash) || profile.helperHash !== helperHash ||
    !valid(group?.selectionMs) || !valid(group?.scanMs)) return 'NO_CALIBRATION';
  return Math.max(...group.selectionMs) * 2 < Math.min(...group.scanMs) ? 'WITHIN_BUDGET' : 'RULES_CHEAPER';
}

function isolated(packet,signal) {
  return new Promise((resolve,reject) => {
    const child = spawn(process.execPath,[childCli],{
      env:{}, stdio:['pipe','pipe','ignore'],signal,timeout:10000,killSignal:'SIGKILL',
    });
    let text = '', failed = false;
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { failed = true; });
    child.stdin.end(JSON.stringify(packet.values));
    child.stdout.on('data', part => {
      if (text.length + part.length > 262144) { failed = true; child.kill('SIGKILL'); }
      else text += part;
    });
    child.once('close', status => {
      if (signal?.aborted) return reject(new CollectionError('COLLECTION_CANCELLED'));
      try {
        const result = JSON.parse(text);
        if (!failed && result.kind === 'changeplane.issue-outcome'
          && result.binding.deliveryDigest === packet.values[0].digest
          && result.binding.rulesDigest === packet.values[3].binding.rulesDigest
          && ({ NO_SIGNAL_OBSERVED:0, INVESTIGATE:1, INCOMPLETE:2 })[result.decision] === status) return resolve(result);
      } catch { /* discard untrusted output */ }
      reject(new CollectionError('COLLECTION_INCOMPLETE'));
    });
  });
}

export async function verifyLocal(root,pin,{ mode='rules', env=process.env, signal, peer, profile } = {}) {
  const start = performance.now();
  ready(signal);
  if (env.CHANGEPLANE_RUNTIME_TRUST_FILE !== undefined) throw new CollectionError('RUNTIME_SIGNATURE_INVALID');
  const { packets, isolate } = openBundle(root,pin);
  const counts = packets.map(p => p.counts);
  const weight = x => x.intents+x.attempts+x.observations;
  const pressure = x => x.attempts / Math.max(1,x.intents);
  const order = [0,1].sort((a,b) => pressure(counts[b])-pressure(counts[a]) || weight(counts[a])-weight(counts[b]));
  if (mode !== 'rules') peer ??= applePeer(env);
  if (mode === 'auto' && !profile && sha(env.CHANGEPLANE_LOCAL_PROFILE_SHA256)) {
    try { profile = readBoundedJson(env.CHANGEPLANE_LOCAL_PROFILE,
      { noFollow:true, sha256:env.CHANGEPLANE_LOCAL_PROFILE_SHA256 }); } catch { /* rules */ }
  }
  const policy = route(mode,isolate,profile,peer?.hash);
  const selection = { mode, policy, selected:'rules', order, requests:0, started:false, fallback:null, selectionMs:0 };
  if (['OPT_IN','WITHIN_BUDGET'].includes(policy)) {
    const t = performance.now();
    const response = peer ? await once(env.CHANGEPLANE_LOCAL_STATE,pin,() => advise(peer,counts,{signal}))
      : await advise(null,counts);
    selection.selectionMs = performance.now()-t;
    selection.requests = response.requests;
    selection.started = response.started;
    if (response.choice === null) selection.fallback = response.reason;
    else { selection.selected = 'apple'; selection.order = [response.choice,1-response.choice]; }
  }
  let firstFindingMs = null;
  const reports = [], scanMs = [];
  for (const index of selection.order) {
    ready(signal);
    const t = performance.now();
    const packet = packets[index];
    reports[index] = isolate ? await isolated(packet,signal) : inspectOutcome(...packet.values);
    scanMs[index] = performance.now()-t;
    if (reports[index].decision === 'INVESTIGATE') firstFindingMs ??= performance.now()-start;
  }
  ready(signal);
  openBundle(root,pin);
  const reference = reports.find(r => r.decision === 'INVESTIGATE') ?? reports.find(r => r.decision === 'INCOMPLETE') ?? reports[0];
  return { kind:'changeplane.local-verification', pin, decision:reference.decision, nextAction:reference.nextAction,
    selection, isolate, reports, scanMs, firstFindingMs, elapsedMs:performance.now()-start, authority:reference.authority };
}

export async function localCommand(args,format) {
  if (![2,4].includes(args.length) || args.length === 4 && args[2] !== '--mode' || format === 'compact') throw new CollectionError('INPUT_INVALID');
  const control = new AbortController(), cancel = () => control.abort();
  process.once('SIGINT',cancel); process.once('SIGTERM',cancel);
  try {
    const result = await verifyLocal(args[0],args[1],{ mode:args[3],signal:control.signal });
    const s = result.selection;
    process.stdout.write(format === 'text' ? [
      result.decision + ' · ' + s.selected + ' · ' + s.policy + (s.fallback ? ' · fallback ' + s.fallback : ''),
      'Order ' + s.order.join(' → ') + ' · ' + result.reports.length + ' checks · ' + s.requests + ' local requests',
      ...result.reports.map((r,i) => i + ' · ' + r.decision + ' · ' + r.coverage.covered + '/' + r.coverage.total),
      result.nextAction, 'Local advisory only. Required CI and human acceptance remain separate.',
    ].join('\n')+'\n' : JSON.stringify(result,null,2)+'\n');
    process.exitCode = result.decision === 'INCOMPLETE' ? 2 : result.decision === 'INVESTIGATE' ? 1 : 0;
  } finally { process.removeListener('SIGINT',cancel); process.removeListener('SIGTERM',cancel); }
}
