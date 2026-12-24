// Entry via local-benchmark.py only. The outer network deny applies to all
// descendants, including the original Go search and the independent JS tests.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { advise, digest, limits } from '../../community/local-advisor.js';
import { inspectOutcome } from '../../community/outcome.js';
import { exercise } from './effect-exercise.mjs';
import { exercise as holdout } from './native-checks.mjs';
import { suite, expected, bundle, seed } from './local-inputs.mjs';
import { scenarios } from './local-costs.mjs';
import { faults } from './local-faults.mjs';
import { meter } from './local-meter.mjs';

const [dest,work] = process.argv.slice(2);
assert.equal(process.env.LOCAL_BENCH_STAGE,'protected');
const load = name => readFileSync(join(dest,name));
const save = (name,value) => {
  const bytes = JSON.stringify(value,null,2)+'\n';
  writeFileSync(join(dest,name),bytes,{flag:'wx',mode:0o600,flush:true});
  return digest(bytes);
};
const env = JSON.parse(load('environment.json'));
const command = join(work,'advisor');
const peer = env.apple === 'PROBE' ? {command,args:[],hash:digest(readFileSync(command))} : null;
const clock = () => Number(process.hrtime.bigint())/1e6;
const worker = fileURLToPath(new URL('local-worker.mjs',import.meta.url));
const orders = { A:'rules',B:'apple',D:'auto' };
const policy = {seed,orders,limits,auto:'3+ samples, 2 * max(selection) < min(scan)',
  rules:'attempts/intent descending, smaller volume first', profiles:['inline','isolated'],
  independent:30, repeats:['fresh','reuse'], baseline:'b779285', retryModes:['default','heuristic','apple'],
  sources:Object.fromEntries(['community/local-verify.js','community/local-advisor.js','community/local-priority.swift',
    'community/effects.js','community/outcome.js','examples/factory-retry/local-inputs.mjs',
    'examples/factory-retry/local-run.mjs','examples/factory-retry/local-worker.mjs'].map(f => [f,digest(readFileSync(f))])) };

// Count at the simulated dispatch boundary. No external transport is installed.
const probe = meter(), external = meter(true);
for (const service of ['inference','github','github/actions/','telemetry']) assert.throws(() => probe.block(service),/offline/u);
const rows = [], samples = [];
function record(row) {
  rows.push(row);
  appendFileSync(join(dest,'trials.jsonl'),JSON.stringify(row)+'\n',{mode:0o600,flush:true});
}
function freeze(dev) {
  const tasks = suite(dev).map(task => {
    const { id,type,inputs,isolate,order,trace } = task;
    const root = join(work,String(id));
    mkdirSync(root,{mode:0o700});
    const pin = bundle(root,inputs,isolate);
    return {id,type,isolate,order,trace,pin,root,inputs,oracle:expected(task,dev)};
  });
  const name = dev ? 'development' : 'holdout';
  const manifest = tasks.map(({root,inputs,oracle,...item}) => item);
  const answers = tasks.map(({id,oracle}) => ({id,oracle}));
  const lock = {manifest:save(name+'.json',manifest),oracle:save(name+'-oracle.json',answers)};
  return {tasks,lock};
}

function startWorker() {
  const proc = spawn(process.execPath,[worker,work,peer?.hash ?? ''],{env:{},stdio:['pipe','pipe','ignore']});
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  const exit = once(proc,'close');
  proc.stdin.on('error',() => {});
  return {proc,exit,lines};
}
async function stop(handle) {
  handle.proc.stdin.end();
  const [code] = await handle.exit;
  assert.equal(code,0);
}

function truth(task) {
  const reports = task.inputs.map(input => inspectOutcome(...input));
  const details = reports.map(r => r.checks.map(({signals,gaps}) => ({signals,gaps})));
  const decision = task.oracle.flat().some(c => c.signals.length) ? 'INVESTIGATE'
    : task.oracle.flat().some(c => c.gaps.length) ? 'INCOMPLETE' : 'NO_SIGNAL_OBSERVED';
  return { decision, reportHash:digest(JSON.stringify(reports)), exact:JSON.stringify(details)===JSON.stringify(task.oracle) };
}

let profile;
let appleReady = Boolean(peer);
async function run(task,arm,phase,shared) {
  const { id,type,isolate,pin,root } = task;
  const processMode = shared ? 'reuse' : 'fresh';
  const meta = {id,type,phase,arm,processMode,isolate,pin};
  if (arm === 'B' && !appleReady) return record({...meta,status:'NOT_RUN',reason:'NO_DEVICE_MODEL'});
  const state = join(work,[id,phase,processMode,arm].join('-'));
  mkdirSync(state,{mode:0o700});
  const start = clock();
  const handle = shared ?? startWorker();
  const timer = setTimeout(() => handle.proc.kill('SIGKILL'),35000);
  let measurement;
  try {
    handle.proc.stdin.write(JSON.stringify({root,pin,start,fresh:!shared,mode:orders[arm],profile,
      env:{CHANGEPLANE_LOCAL_STATE:state}})+'\n');
    const next = await handle.lines.next();
    if (next.done) throw new Error('lost worker');
    measurement = JSON.parse(next.value);
    if (!shared) await stop(handle);
  } catch {
    handle.proc.kill('SIGKILL');
    measurement = {decision:'UNAVAILABLE',code:'WORKER_LOST'};
  } finally { clearTimeout(timer); }
  const elapsedMs = clock()-start;
  const oracle = truth(task);
  const ok = oracle.exact && measurement.reportHash===oracle.reportHash && measurement.decision===oracle.decision;
  if (phase === 'warmup' && arm === 'B' && measurement.selection?.fallback==='NOT_READY') appleReady = false;
  record({...meta,status:'STARTED',...measurement,elapsedMs,expected:oracle.decision,ok,
    oracleExact:oracle.exact,processStarts:measurement.children === undefined ? null : Number(!shared)+measurement.children,
    retries:0});
}

// Simulate a local receiver; all explicitly requested revisions, final
// validation and queue revisions must survive without any reordering.
function receive(trace,arm) {
  const received = [];
  for (const event of trace) {
    if (arm !== 'R' && event.kind === 'iteration') continue;
    assert.ok(!received.some(r => r.revision===event.revision));
    received.push(event);
  }
  assert.deepEqual(received.filter(x => x.kind !== 'iteration'),trace.filter(x => x.kind !== 'iteration'));
  return received;
}

function search(hint) {
  const r = spawnSync(join(work,'search'),[String(hint)],{env:{},timeout:4000,encoding:'utf8'});
  assert.equal(r.status,0);
  return JSON.parse(r.stdout);
}
function heuristic(events) {
  // Infer sharing and settlement from public traces. No throw or winner label.
  return Number(events.includes('pp')) + 2*Number(events.includes('psp')) + 4*Number(events.includes('pfp'));
}
async function retry() {
  const trials = [];
  const hints = [0,heuristic(['pp']),heuristic(['pp','psp','pfp'])];
  async function trial(method,hint) {
    const t = clock(), cpu = process.cpuUsage();
    const suggestion = method === 'apple' ? await advise(peer,'RETRY') : undefined;
    const result = search(suggestion?.choice ?? hint);
    const ok = holdout({web:result.Source},work) === null;
    const usage = process.cpuUsage(cpu);
    const row = {method,initial:result.Hint,candidates:result.Tried,ok,elapsedMs:clock()-t,tests:1,
      processes:2+Number(suggestion?.started ?? false),suggestion,cpuMs:(usage.user+usage.system)/1000};
    trials.push(row);
    return row;
  }
  for (const hint of hints) await trial('development',hint);
  const picked = trials.filter(r => r.ok).sort((a,b) => a.candidates-b.candidates)[0].initial;
  for (let n=0;n<16;n++) await trial('enumeration',n);
  for (const order of ['ABD','BDA','DAB']) for (const arm of order) {
    if (arm === 'B' && !appleReady) continue;
    await trial(({A:'default',B:'apple',D:'heuristic'})[arm],arm==='D'?picked:0);
  }
  save('retry.json',{picked,trials,apple:appleReady?'ATTEMPTED':'NOT_RUN'});
}

const dev = freeze(true), unseen = freeze(false);
const fixed = {development:dev.lock,holdout:unseen.lock,policy:save('policy.json',policy)};
save('manifest.json',fixed);
console.log('Development and holdout manifests frozen.');
save('baseline.json',await exercise());
save('faults.json',await faults(work));
save('money.json',scenarios());
for (const arm of 'ABD') await run(dev.tasks[0],arm,'warmup');
for (const task of dev.tasks) for (const arm of 'AB') await run(task,arm,'development');
profile = { schema:1,helperHash:peer?.hash ?? null };
for (const [i,key] of ['inline','isolated'].entries()) {
  const group = rows.filter(r => r.phase==='development' && r.ok && Number(r.isolate)===i);
  const recommendations = group.filter(r => r.selection.selected==='apple');
  const selectionMs = recommendations.length === 5 ? recommendations.map(r => r.selection.selectionMs) : [];
  const scanMs = group.filter(r => r.arm==='A').map(r => Math.max(...r.scanMs));
  profile[key] = { selectionMs,scanMs };
}
const locked = { ...fixed,profile:save('profile.json',profile) };
save('locked.json',locked);
console.log('Development policy frozen. Beginning paired runs.');
for (const task of unseen.tasks) {
  const sends = Object.fromEntries(['R','A','B','D'].map(arm => [arm,receive(task.trace,arm)]));
  samples.push({id:task.id,sends});
}
save('receiver.json',samples);
const shared = startWorker();
for (const arm of 'ABD') await run(dev.tasks[1],arm,'warmup',shared);
for (const [index,task] of unseen.tasks.entries()) {
  for (const reuse of (index%2 ? [true,false] : [false,true])) {
    for (const arm of (reuse ? [...task.order].reverse() : task.order)) await run(task,arm,'holdout',reuse ? shared : undefined);
  }
  if ((index+1)%5 === 0) console.log('Completed '+(index+1)+' independent jobs.');
}
await stop(shared);
await retry();
for (const name of ['development','holdout']) {
  assert.equal(digest(load(name+'.json')),fixed[name].manifest);
  assert.equal(digest(load(name+'-oracle.json')),fixed[name].oracle);
}
assert.equal(digest(load('profile.json')),locked.profile);
assert.equal(digest(load('policy.json')),locked.policy);
save('dispatch.json',{probe:probe.events,workload:[...external.events,...rows.flatMap(r=>r.external??[])],
  sharedWorkerStarts:Number(Boolean(shared.proc.pid)),cloud:'NOT_RUN'});
console.log('Finished. Check paired outcomes, including failures.');
