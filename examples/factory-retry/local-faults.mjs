import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { verifyLocal } from '../../community/local-verify.js';
import { advise, digest, once } from '../../community/local-advisor.js';
import { bundle, suite } from './local-inputs.mjs';

const script = `
const [mode, file] = process.argv.slice(1);
const say = text => console.log(text);
if (Object.keys(process.env).some(k => k.includes('SECRET'))) process.exit(9);
if (mode === 'before') process.exit(2);
if (mode === 'missing') { say('UNAVAILABLE'); process.exit(0); }
if (mode === 'version') { say('READY tomorrow'); process.exit(0); }
say('READY system-local-v1');
process.stdin.on('data', chunk => {
  const inputs = JSON.parse(String(chunk));
  if (inputs.length !== 2 || inputs.some(x => Object.keys(x).join() !== 'intents,attempts,observations,windows')) process.exit(8);
  if (mode === 'after') process.exit(3);
  say('START');
  if (mode === 'revision') require('node:fs').appendFileSync(file,' ');
  if (mode === 'slow') return setTimeout(() => say('CHOICE 1'),10000);
  if (mode === 'large') return say('x'.repeat(2048));
  if (mode === 'refusal') return say('REFUSED');
  if (mode === 'schema') return say('PASS private-marker');
  say('CHOICE 1');
  if (mode === 'duplicate') say('CHOICE 0');
  if (mode === 'crash') process.exitCode = 5;
});
`;
const counts = Array.from({length:2},() => ({ intents:30,attempts:70,observations:90,windows:1 }));
export const mock = (mode,file='') => ({ command:process.execPath,args:['-e',script,mode,file],hash:digest(script) });

export async function faults(work) {
  const rows = [];
  async function trial(name,expected,run) {
    const t = performance.now(), cpu = process.cpuUsage();
    let actual, starts = 0;
    try {
      const value = await run();
      actual = value.reason;
      starts = Number(value.started ?? false);
    } catch (e) { actual = e.code ?? 'UNKNOWN'; }
    const used = process.cpuUsage(cpu);
    rows.push({name,expected,actual,starts,elapsedMs:performance.now()-t,
      cpuMs:(used.user+used.system)/1000,peakKiB:process.resourceUsage().maxRSS,ok:actual===expected});
  }
  for (const [mode,reason] of Object.entries({ before:'PROCESS_FAILED',after:'PROCESS_FAILED',crash:'PROCESS_FAILED',
    missing:'NOT_READY',version:'PROTOCOL_CHANGED',slow:'TIMEOUT',schema:'INVALID_RESPONSE',
    duplicate:'DUPLICATE',refusal:'REFUSED',large:'OUTPUT_LIMIT' })) {
    await trial(mode,reason,() => advise(mock(mode),counts,{timeoutMs:mode === 'slow' ? 250 : 2000}));
  }
  await trial('cancel','CANCELLED',() => advise(mock('slow'),counts,{signal:AbortSignal.timeout(100)}));
  await trial('oversize','INVALID_SUMMARY',() => advise(mock('good'),[...counts,...counts]));
  const root = join(work,'lab'), state = join(work,'scratch');
  mkdirSync(root,{mode:0o700}); mkdirSync(state,{mode:0o700});
  const env = {CHANGEPLANE_LOCAL_STATE:state};
  const pin = bundle(root,suite(true)[0].inputs,false);
  const baseline = await verifyLocal(root,pin,{env});
  const run = peer => verifyLocal(root,pin,{mode:'apple',env,peer});
  await trial('wrong-order','ALL_CHECKS',async () => {
    const r = await run(mock('good'));
    return {reason:r.selection.order[0] === 1 && r.decision === 'INVESTIGATE'
      && JSON.stringify(r.reports)===JSON.stringify(baseline.reports) ? 'ALL_CHECKS' : 'MISMATCH',started:r.selection.started};
  });
  await trial('duplicate-run','ALREADY_ATTEMPTED',async () => ({reason:(await run(mock('good'))).selection.fallback}));
  const unknown = digest('interrupted');
  writeFileSync(join(state,unknown+'.started'),'1');
  await trial('restart-unknown','LOCAL_ATTEMPT_UNKNOWN',() => once(state,unknown,() => advise(mock('good'),counts)));
  await trial('concurrent','SESSION_BUSY',async () => {
    const claim = once(state,digest('one'),() => advise(mock('good'),counts));
    try { return await once(state,digest('two'),() => advise(mock('good'),counts)); }
    finally { await claim; }
  });
  const other = join(work,'changed');
  mkdirSync(other,{mode:0o700});
  await trial('revision','EVIDENCE_CHANGED',() => verifyLocal(root,pin,{ mode:'apple',
    env:{CHANGEPLANE_LOCAL_STATE:other},peer:mock('revision',join(root,'0','after.json')) }));
  return rows;
}
