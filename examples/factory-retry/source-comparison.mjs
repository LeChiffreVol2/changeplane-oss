// Vendor-run comparison. All arms get the same reviewed normalizer,
// raw bytes, rule access and deadline. No label reaches the evaluator.
import { performance } from 'node:perf_hooks';
import { readFileSync,writeFileSync,mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { sourceExample } from '../../community/evidence-samples.js';
import { normalizeEvidence, parseData } from '../../community/evidence.js';
import { inspectOutcome } from '../../community/outcome.js';
import { deliveryDigest } from '../../community/team.js';
import { canonical } from '../../community/portable.js';
import { digest } from '../../community/local-advisor.js';
import { readSource } from '../../community/evidence-cli.js';
import { exportFixture } from './evidence-run.mjs';

const flag='INVESTIGATE',clean='NO_SIGNAL_OBSERVED',gap='INCOMPLETE',invalid='UNAVAILABLE';
const seed=812233;
const permutations=['SAC','SCA','ASC','ACS','CAS','CSA'];
const hash=o=>digest(canonical(o));
const checks=p=>p.tasks.reduce((n,t)=>n+t.acceptanceCriteria.length,0);
const status=(bad,count,total)=>({decision:bad?flag:count<total?gap:clean,covered:count,total});
const identity=r=>r.scope+'/'+r.id;

function simple([delivery,plan,,after]) {
  const rule=plan.checks[0], results=new Map();
  for(const w of after.windows) for(const s of w.streams) {
    if(s.operation!==rule.operation) continue;
    for(const row of s.observations.rows) if(row.kind==='result') {
      const k=row.scope+'/'+row.intent;
      if(!results.has(k)) results.set(k,new Set());
      results.get(k).add(row.value);
    }
  }
  return {decision:[...results.values()].some(v=>v.size>1)?flag:clean,covered:1,total:checks(delivery)};
}

// Independent plan-aware reducer. Only the four normalized input files
// are shared. No import of ChangePlane's measurements, signals or decision.
function informed([d,p,b,a]) {
  if(deliveryDigest(d)!==d.digest || p.deliveryDigest!==d.digest || d.policySha!==d.baseSha ||
    [b,a].some((v,i)=>v.binding.deliveryDigest!==d.digest || v.binding.rulesDigest!==hash(p) ||
    v.binding.revision!==(i?d.baseSha:p.baseline) || v.binding.targetId!==p.effectPolicy.targetId)) throw Error('unbound');
  let bad=false,covered=0;
  for(const rule of p.checks) {
    let complete=true;
    for(const [i,set] of [b,a].entries()) {
      const period=p.effectPolicy[i?'candidate':'baseline'];
      let cursor=period.startMs;
      const jobs=new Map(),attempts=new Map(),observations=[];
      for(const w of set.windows) {
        const s=w.streams.find(r=>r.operation===rule.operation);
        if(!s||!w.closed||w.dropped||w.startMs!==cursor) complete=false;
        cursor=w.endMs;
        if(!s) continue;
        for(const r of [s.intents,s.attempts,s.observations]) if(!r.complete||r.count!==r.rows.length) complete=false;
        for(const r of s.intents.rows) jobs.set(identity(r),{results:new Set(),ids:new Set(),ends:0});
        for(const r of s.attempts.rows) attempts.set(identity(r),r.scope+'/'+r.intent);
        observations.push(...s.observations.rows);
      }
      if(cursor!==period.endMs||jobs.size<20) complete=false;
      const owners=new Map(),receipts=new Set();
      for(const r of observations) {
        const key=r.kind==='receipt'?attempts.get(r.scope+'/'+r.attempt):r.scope+'/'+r.intent;
        const j=jobs.get(key);
        if(!j){complete=false;continue;}
        if(r.kind==='receipt') {
          receipts.add(r.scope+'/'+r.attempt);
          const who=r.scope+'/'+r.value;
          if(i && (r.value===null||owners.has(who)&&owners.get(who)!==key)) bad=true;
          j.ids.add(r.value);owners.set(who,key);
        }
        if(r.kind==='result') j.results.add(r.value);
        if(r.kind==='end') j.ends++;
        if(r.kind==='callback') j.start=Math.min(j.start??Infinity,r.atMs);
        if(r.kind==='terminal') j.stop=r.atMs;
      }
      if(rule.effect.kind==='identity' && receipts.size!==attempts.size) complete=false;
      for(const j of jobs.values()) {
        if(!j.ends) complete=false;
        if(rule.effect.kind==='duration' && (!j.start||!j.stop)) complete=false;
        if(!i) continue;
        if(rule.effect.kind==='cardinality' && (j.results.size>rule.effect.limit || complete&&!j.results.size)) bad=true;
        if(rule.effect.kind==='identity' && j.ids.size>1) bad=true;
        if(rule.effect.kind==='duration' && j.stop-j.start>rule.effect.maxMs) bad=true;
      }
    }
    if(complete) covered++;
  }
  return status(bad,covered,checks(d));
}
function evaluator(input) {
  const r=inspectOutcome(...input);
  return {decision:r.decision,...r.coverage};
}
function assess(arm,values) {
  try {return ({S:simple,A:informed,C:evaluator})[arm](values);}
  catch (e) {
    if(e.code==='OUTCOME_DELIVERY_INVALID'||e.message==='unbound') return {decision:invalid};
    throw e;
  }
}
function stats(group) {
  const times=group.map(r=>r.ms).sort((x,y)=>x-y);
  const percentile=(key,q)=>{const sorted=group.map(r=>r[key]).filter(Number.isFinite).sort((x,y)=>x-y);
    return sorted[Math.ceil(q*sorted.length)-1]??null;};
  const count=predicate=>group.filter(predicate).length;
  const countLabel=label=>count(r=>r.expected.decision===label);
  return {n:group.length,p50:times[Math.ceil(times.length*.5)-1],p95:times[Math.ceil(times.length*.95)-1],
    setupP50:percentile('setupMs',.5),setupP95:percentile('setupMs',.95),conversionP50:percentile('conversionMs',.5),
    conversionP95:percentile('conversionMs',.95),cpuP50:percentile('cpuMs',.5),cpuP95:percentile('cpuMs',.95),
    exact:count(r=>r.match),missed:[count(r=>r.expected.decision===flag&&r.actual.decision!==flag),countLabel(flag)],
    falseAlert:[count(r=>r.expected.decision===clean&&r.actual.decision===flag),countLabel(clean)],
    falseClean:[count(r=>r.expected.decision!==clean && r.actual.decision===clean),group.length-countLabel(clean)],
    wrongCoverage:[count(r=>r.expected.total && r.expected.covered!==r.actual.covered),group.length-countLabel(invalid)],
    abstain:count(r=>[invalid,gap].includes(r.actual.decision)),errors:count(r=>r.error),overDeadline:count(r=>r.ms>5000)};
}
const matrix=['fixed','duplicate','late','missing','stale','schema','scope','reordered',
  'zero','partial','partialBad','receiptGap'];
function oracle(type,v) {
  const total=type==='C'?4:type==='A'?2:1;
  if(['schema','stale'].includes(v)) return {decision:invalid};
  if(['late','missing','receiptGap'].includes(v)) return status(false,0,total);
  if(type==='C' && ['partial','partialBad'].includes(v)) return status(v==='partialBad',1,total);
  return status(['duplicate','partialBad'].includes(v)||v==='zero' && type!=='D',total,total);
}

async function make(type,v,id) {
  const x=await sourceExample(type,v,id);
  if(v==='reordered') x.pages.reverse();
  if(v==='scope') {
    const s=x.pages[2].streams[0];
    s.attempts=s.attempts.split('\n').reverse().join('\n');
    for(const row of x.pages[3].streams[0].observations) if(row.recordType==='result') row.objectRef=row.foreignKey;
  }
  if(v==='receiptGap') x.pages[3].streams.forEach(s=>{s.observations=null;});
  return x;
}

// Separate maintenance drill. Keep the benchmark inputs and labels frozen.
async function migration(work,key) {
  const source=await sourceExample('P','fixed',700012);
  let renamed=0;
  for(const p of source.pages) for(const s of p.streams) {
    if(!s.attempts) continue;
    s.attempts=s.attempts.split('\n').map(line=>{
      const {traceRef,...row}=JSON.parse(line);
      return JSON.stringify({...row,traceKey:traceRef});
    }).join('\n');
    renamed++;
  }
  const before=join(work,'schema-before'),after=join(work,'schema-after');
  exportFixture(before,source);
  let rejection;
  try {await normalizeEvidence(readSource(before),key);}
  catch(e){rejection=e.code;}
  if(rejection!=='SOURCE_MAPPING') throw Error('Unexpected migration preflight');
  source.contract.mapping.attempts.trace='traceKey';
  const pin=hash(source.contract);
  for(const x of [...source.pages,...source.ledger]) x.contractHash=pin;
  exportFixture(after,source);
  const changed=['contract','ledger','pages'].filter(name=>
    !readFileSync(join(before,name+'.json')).equals(readFileSync(join(after,name+'.json'))));
  const normalized=await normalizeEvidence(readSource(after),key);
  const results=Object.fromEntries([...'SAC'].map(arm=>[arm,assess(arm,normalized.values).decision]));
  if(!Object.values(results).every(v=>v===clean)) throw Error('Schema migration incomplete');
  return {mappingEdits:1,operatorFiles:1,regenerate:['ledger','pages'],changed,renamed,rejection,results,
    steps:['review alias','regenerate independent contract pins','replay and compare'],preparedExcluded:5};
}

export async function compareSources(sha,folder) {
  const work=mkdtempSync(join(tmpdir(),'cp-diy-'));
  const key=Buffer.alloc(32,63);
  const cases=[],results=[];
  try {
    for(const [t,type] of [...'APCDT'].entries()) for(const [i,variant] of matrix.entries()) {
      const id=seed+t*12+i;
      const input=await make(type,variant,id);
      const dir=join(work,String(id));
      exportFixture(dir,input);
      cases.push({id,type,variant,pin:hash(input),order:permutations[(i+t)%6],expected:oracle(type,variant)});
    }
    const manifest={sha,seed,schema:1,deadlineMs:5000,cases,code:digest(readFileSync(fileURLToPath(import.meta.url)))};
    const lock=join(folder,'diy-lock.json');
    writeFileSync(lock,JSON.stringify(manifest),{flag:'wx',mode:0o600,flush:true});
    for(const task of cases) {
      const dir=join(work,String(task.id));
      const begin=performance.now(),input=readSource(dir);
      if(hash(input)!==task.pin) throw Error('source drift');
      let values;
      try { values=(await normalizeEvidence(input,key)).values; }
      catch {
        if(!['schema','stale'].includes(task.variant)) throw Error('unexpected conversion failure');
        // The immutable four-file format has no raw columns. Represent a
        // stale head by changing only the delivery. No schema case exists here.
        if(task.variant==='stale') {
          values=(await normalizeEvidence(await sourceExample(task.type,'fixed',task.id),key)).values;
          values[0]=input.contract.delivery;
        }
      }
      const setupMs=performance.now()-begin;
      const bytes=values?.map(v=>JSON.stringify(v));
      for(const phase of ['raw','prepared']) {
        if(phase==='prepared'&&!bytes) continue;
        for(const arm of task.order) for(const round of ['initial','repeat']) {
          const start=performance.now(),cpu=process.cpuUsage();
          let actual,error=false,conversionMs=null;
          try {
            const data=phase==='raw'?(await normalizeEvidence(readSource(dir),key)).values:bytes.map(parseData);
            conversionMs=performance.now()-start;
            actual=assess(arm,data);
          } catch(e) { actual={decision:invalid}; error=!['OUTCOME_DELIVERY_INVALID','SOURCE_MAPPING','EVIDENCE_CHANGED'].includes(e.code); }
          const usage=process.cpuUsage(cpu);
          results.push({...task,phase,arm,round,setupMs,conversionMs,ms:performance.now()-start,cpuMs:(usage.user+usage.system)/1000,error,actual,
            match:!error&&canonical(actual)===canonical(task.expected)});
        }
      }
    }
    if(hash(JSON.parse(readFileSync(lock)))!==hash(manifest)) throw Error('manifest drift');
    const groups={};
    for(const phase of ['raw','prepared']) for(const arm of 'SAC') for(const round of ['initial','repeat']) {
      groups[[phase,arm,round].join('-')]=stats(results.filter(r=>r.phase===phase&&r.arm===arm&&r.round===round));
    }
    return {lockHash:hash(manifest),groups,results,humanSaving:'UNMEASURED',billSaving:'UNKNOWN',
      schemaChange:await migration(work,key)};
  } finally {rmSync(work,{recursive:true,force:true});}
}
