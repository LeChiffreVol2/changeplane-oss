// Same code in the browser and Node. No file, URL, evaluation or network APIs.
import { canonical, minimumSamples, CollectionError } from './portable.js';
import { effectLimits, prepareEffects } from './effect-engine.js';
import { deliveryCriteria, summarize } from './outcome-core.js';

const encoder = new TextEncoder();
const hex = bytes => [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
export const fingerprint = async value => hex(await crypto.subtle.digest('SHA-256',encoder.encode(canonical(value))));
const plain = x => x && Object.getPrototypeOf(x)===Object.prototype;
const exact = (x,keys) => plain(x) && Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k));
const safe = s => typeof s==='string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/u.test(s);
const id = s => typeof s==='string' && /^[a-zA-Z0-9_.:-]{1,128}$/u.test(s);
const integer = n => Number.isSafeInteger(n) && n>=0;
const sha = (s,n) => typeof s==='string' && s.length===n && /^[0-9a-f]+$/u.test(s);
const requireData = (ok,code='SOURCE_SCHEMA',field='schema',row=0) => {
  if (!ok) throw Object.assign(new CollectionError(code),{field,row});
};
const bounded = yes => requireData(yes,'COLLECTION_LIMIT');
const matches = ok => requireData(ok,'EVIDENCE_CHANGED','revision');
const sources = ['intents','attempts','observations'];
export const columns = {
  intents:['seq','lane','id','at'],
  attempts:['seq','lane','id','at','intent','trace','ack'],
  observations:['seq','lane','id','at','kind','link','value'],
};

export function parseData(text) {
  bounded(typeof text==='string' && encoder.encode(text).length<=effectLimits.bytes);
  let parsed;
  try { parsed=JSON.parse(text); } catch { requireData(false); }
  // JSON.parse accepts duplicate object keys. Reject them before mapping.
  const stack=[];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/gu)) {
    if (token==='{' || token==='[') stack.push(new Set());
    else if (token==='}' || token===']') stack.pop();
    else if (token.endsWith(':')) {
      const key=JSON.parse(token.slice(0,-1));
      requireData(!stack.at(-1).has(key) && !['__proto__','constructor','prototype'].includes(key));
      stack.at(-1).add(key);
    }
    bounded(stack.length<=24);
  }
  return parsed;
}

export async function deliveryHash({repositoryId,issue,issueId,issueRevision,planDigest,baseSha,policySha,tasks,blockers}) {
  return fingerprint({repositoryId,issue,issueId,issueRevision,planDigest,baseSha,policySha,tasks,blockers});
}

export function reviewMapping(mapping) {
  requireData(exact(mapping,sources),'SOURCE_MAPPING','columns');
  for(const name of sources) {
    const fields=mapping[name], keys=columns[name];
    requireData(exact(fields,keys) && new Set(Object.values(fields)).size===keys.length
      && Object.values(fields).every(v=>safe(v) && !['constructor','prototype','__proto__'].includes(v)),
      'SOURCE_MAPPING',name);
  }
  return mapping;
}

function fieldsFor(row,map,index) {
  requireData(exact(row,Object.values(map)),'SOURCE_MAPPING','columns',index);
  const out=Object.fromEntries(Object.entries(map).map(([key,value])=>[key,row[value]]));
  for(const [k,v] of Object.entries(out)) {
    const good = k==='at' ? integer(v) : k==='seq' ? integer(v) && v>=1 && v<=effectLimits.rows
      : k==='ack' ? typeof v==='boolean' : k==='value' && v===null || id(v);
    requireData(good,'SOURCE_MAPPING',k,index);
  }
  return out;
}

function decode(raw,source) {
  if(raw===null) return [];
  if(source==='observations') {
    requireData(Array.isArray(raw));
    return raw;
  }
  requireData(typeof raw==='string');
  if (!raw.length) return [];
  const lines=raw.replace(/\r?\n$/u,'').split(/\r?\n/u);
  bounded(lines.length<=effectLimits.rows);
  return lines.map((line,i)=>{
    try { return parseData(line); } catch { requireData(false,'SOURCE_MAPPING',source,i+1); }
  });
}

// Keep the exact signed-over task fields. Extra provider context (for
// example an issue receipt) is unnecessary in a local evidence export.
function localDelivery(input) {
  const fields=['kind','repository','repositoryId','issue','issueId','issueRevision','planDigest',
    'baseSha','policySha','tasks','blockers','digest','readyForAcceptance'];
  const metadata=['issueState','issueStateReason','confirmed','receipt','confirmationRequired',
    'authority','nextAction','limitation'];
  requireData(Object.keys(input).every(k=>fields.includes(k)||metadata.includes(k)));
  const result=Object.fromEntries(fields.map(k=>[k,input[k]]));
  const taskFields=['task','state','pullRequest','headSha','mergeCommitSha','acceptanceCriteria','owner'];
  requireData(Array.isArray(result.tasks) && result.tasks.every(t=>plain(t) &&
    Object.keys(t).every(k=>taskFields.includes(k)) &&
    (t.owner===undefined||['Service owner','Release owner','Repository owner'].includes(t.owner))));
  return result;
}

function validatePeriods(c) {
  requireData(Array.isArray(c.periods) && c.periods.length===2 && safe(c.targetId) && safe(c.service) && safe(c.environment));
  for(const p of c.periods) requireData(exact(p,['revision','build','artifact','generation','startMs','endMs'])
    && sha(p.revision,40) && sha(p.artifact,64) && id(p.build) && integer(p.generation) && p.generation>0
    && integer(p.startMs) && integer(p.endMs) && p.startMs<p.endMs && p.endMs<=Date.now());
  const [a,b]=c.periods;
  matches(a.revision!==b.revision && b.revision===c.delivery.baseSha && a.endMs<=b.startMs && a.generation<b.generation);
}

export async function normalizeEvidence(input,secret) {
  requireData(exact(input,['contract','pages','ledger']));
  bounded(encoder.encode(JSON.stringify(input)).length<=effectLimits.bytes);
  const {contract:c,pages,ledger}=input;
  requireData(exact(c,['version','trust','unit','delivery','targetId','service','environment','periods','mapping','checks','lanes'])
    && c.version===1 && c.unit==='ms' && c.trust==='local' && plain(c.delivery));
  const mapping=reviewMapping(c.mapping);
  const d=localDelivery(c.delivery);
  const remaining=deliveryCriteria(d,undefined,await deliveryHash(d));
  validatePeriods(c);
  requireData(plain(c.lanes) && Object.keys(c.lanes).length>0 && Object.keys(c.lanes).length<=effectLimits.scopes);
  requireData(Array.isArray(c.checks) && c.checks.length>0 && c.checks.length<=effectLimits.checks);
  requireData(secret instanceof Uint8Array && secret.length===32);
  const key=await crypto.subtle.importKey('raw',secret,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const cache=new Map();
  function token(...values) {
    const bytes=JSON.stringify(['cp.import.v1',d.repositoryId,c.service,c.environment,c.targetId,...values]);
    if(!cache.has(bytes)) cache.set(bytes,crypto.subtle.sign('HMAC',key,encoder.encode(bytes)).then(hex));
    return cache.get(bytes);
  }
  const lanes=new Map();
  for(const [name,parts] of Object.entries(c.lanes)) {
    requireData(id(name) && Array.isArray(parts) && parts.length===4 && parts.every(id));
    lanes.set(name,await token('scope',...parts));
  }
  const scopes=[...lanes.values()].sort();
  requireData(new Set(scopes).size===scopes.length);
  const refs=[], ops=new Set(), heads=new Map();
  const checks=c.checks.map(rule=>{
    requireData(exact(rule,['operation','task','criterion','kind','limit']) && safe(rule.operation)
      && safe(rule.task) && integer(rule.criterion) && ['identity','duration','cardinality'].includes(rule.kind)
      && (rule.kind==='identity'?rule.limit===null:integer(rule.limit) && rule.limit>0));
    const {operation,task,criterion,kind,limit}=rule;
    const ref=remaining.get(task+':'+criterion);
    requireData(ref && remaining.delete(task+':'+criterion));
    const head=ref.headSha+ref.mergeCommitSha;
    matches(!heads.has(ref.pullRequest) || heads.get(ref.pullRequest)===head);
    heads.set(ref.pullRequest,head);
    refs.push(ref);
    ops.add(operation);
    return {operation,task,criterion,effect:{kind,scopes,...(kind==='identity'?{}:kind==='duration'?{maxMs:limit}:{limit})}};
  });
  const contractHash=await fingerprint(c);
  const [b,a]=c.periods;
  const period=({startMs,endMs})=>({startMs,endMs});
  const plan={service:c.service,environment:c.environment,deliveryDigest:d.digest,baseline:b.revision,checks,
    effectPolicy:{trust:'local',targetId:c.targetId,baseline:period(b),candidate:period(a)}};
  const binding={repositoryId:d.repositoryId,issue:d.issue,deliveryDigest:d.digest,rulesDigest:await fingerprint(plan),
    service:c.service,environment:c.environment,baseline:b.revision,candidate:a.revision,issueRevision:d.issueRevision,
    planDigest:d.planDigest,policySha:d.policySha};
  const samples=c.periods.map(p=>({schemaVersion:1,binding:{...binding,targetId:c.targetId,revision:p.revision},windows:[]}));
  const counters=samples.map(()=>({rows:0,duplicates:0,missing:0,unconfirmed:0,dropped:0}));
  const totals=new Map(), seen=new Map(), ids=new Map();
  const pageKey=p=>[p.index,p.startMs,p.endMs].join('/');
  function boundary(p) {
    requireData([0,1].includes(p.index) && integer(p.startMs) && integer(p.endMs) && p.startMs<p.endMs);
    const period=c.periods[p.index];
    matches(p.contractHash===contractHash && p.startMs>=period.startMs && p.endMs<=period.endMs
      && p.revision===period.revision && p.artifact===period.artifact && p.build===period.build && p.generation===period.generation);
  }
  const head=['index','startMs','endMs','contractHash','revision','artifact','build','generation'];
  requireData(Array.isArray(pages) && (ledger===null || Array.isArray(ledger)));
  bounded(pages.length<=48 && (ledger??[]).length<=48);
  // Diagnose a column mismatch before rejecting the changed contract pin.
  // This only validates structure. It cannot grant trust to the new mapping.
  let scanned=0;
  for (const page of pages) {
    requireData(Array.isArray(page?.streams) && page.streams.length<=ops.size);
    for (const stream of page.streams) for (const source of sources) {
      const raw=stream?.[source];
      if(raw===null || raw==='' || Array.isArray(raw) && !raw.length) continue;
      scanned+=typeof raw==='string'?raw.replace(/\r?\n$/u,'').split('\n').length:raw?.length??0;
      bounded(scanned<=effectLimits.rows);
      const first=typeof raw==='string'?parseData(raw.split('\n',1)[0]):raw?.[0];
      fieldsFor(first,mapping[source],1);
    }
  }
  for(const p of ledger??[]) {
    requireData(exact(p,[...head,'counts']) && plain(p.counts));
    boundary(p);
    requireData(!totals.has(pageKey(p)));
    for(const [op,n] of Object.entries(p.counts)) requireData(ops.has(op) && exact(n,sources)
      && Object.values(n).every(x=>integer(x) && x<=effectLimits.rows));
    totals.set(pageKey(p),p);
  }
  for(const idx of [0,1]) {
    const spans=[...totals.values()].filter(p=>p.index===idx).sort((x,y)=>x.startMs-y.startMs);
    for(let i=1;i<spans.length;i++) requireData(spans[i].startMs>=spans[i-1].endMs);
  }
  for(const page of pages) {
    requireData(exact(page,[...head,'closed','dropped','traffic','streams']) && typeof page.closed==='boolean'
      && integer(page.dropped) && page.dropped<=10000 && integer(page.traffic) && page.traffic<=100
      && Array.isArray(page.streams) && page.streams.length<=ops.size);
    boundary(page);
    const {index,revision}=page;
    const count=counters[index], pk=pageKey(page);
    const bytes=await fingerprint(page);
    if (seen.has(pk)) {
      requireData(seen.get(pk)===bytes);
      count.duplicates++;
      continue;
    }
    seen.set(pk,bytes);
    const window={...period(page),closed:page.closed && page.traffic===100,dropped:page.dropped,streams:[]};
    count.dropped+=page.dropped;
    const used=new Set();
    for(const stream of page.streams) {
      const op=stream?.operation;
      requireData(exact(stream,['operation',...sources]) && ops.has(op) && !used.has(op));
      used.add(op);
      const output={operation:op};
      for(const source of sources) {
        const raw=decode(stream[source],source);
        const declared=totals.get(pk)?.counts[op]?.[source];
        const positions=new Map();
        for(let i=0;i<raw.length;i++) {
          const x=fieldsFor(raw[i],mapping[source],i+1);
          const scope=lanes.get(x.lane);
          requireData(scope && x.at>=page.startMs && x.at<page.endMs,'SOURCE_MAPPING','lane',i+1);
          requireData(declared===undefined || x.seq<=declared,'SOURCE_SEQUENCE','seq',i+1);
          const identity=JSON.stringify([index,op,source,scope,x.id]);
          const value=canonical(x);
          if(positions.has(x.seq)) {
            requireData(positions.get(x.seq).value===value,'SOURCE_CONFLICT','seq',i+1);
            count.duplicates++;
            continue;
          }
          requireData(!ids.has(identity),'SOURCE_CONFLICT','id',i+1);
          ids.set(identity,true);
          const opaque=(role,name)=>token(revision,op,scope,role,name);
          const row={id:await opaque(source,x.id),scope,atMs:x.at};
          if(source==='attempts') Object.assign(row,{trace:await opaque('trace',x.trace),intent:await opaque('intents',x.intent),ack:x.ack});
          if(source==='observations') {
            requireData(['callback','terminal','end','receipt','result'].includes(x.kind)
              && (x.kind==='result'?id(x.value):x.kind==='receipt'||x.value===null),'SOURCE_MAPPING','kind',i+1);
            Object.assign(row,{kind:x.kind},x.kind==='receipt'?{attempt:await opaque('attempts',x.link)}
              :{intent:await opaque('intents',x.link)});
            if(['receipt','result'].includes(x.kind)) row.value=x.value===null?null:await opaque(x.kind,x.value);
          }
          positions.set(x.seq,{row,value});
        }
        const rows=[...positions.entries()].sort(([x],[y])=>x-y).map(([,v])=>v.row);
        const expected=declared??rows.length;
        count.rows+=rows.length;
        count.missing+=expected-rows.length;
        const complete=declared!==undefined && rows.length===expected && stream[source]!==null;
        if(!complete) count.unconfirmed++;
        output[source]={count:expected,complete,rows};
      }
      window.streams.push(output);
    }
    for(const op of ops) if(!used.has(op)) {
      count.unconfirmed++;
      count.missing+=Object.values(totals.get(pk)?.counts[op]??{}).reduce((n,v)=>n+v,0);
    }
    window.streams.sort((x,y)=>x.operation.localeCompare(y.operation,'en'));
    samples[index].windows.push(window);
  }
  for(const [pk,p] of totals) if(!seen.has(pk)) {
    const count=counters[p.index];
    count.unconfirmed++;
    count.missing+=Object.values(p.counts).flatMap(Object.values).reduce((n,v)=>n+v,0);
    // An independently recorded empty page still requires a matching export.
    requireData(!samples[p.index].windows.some(w=>w.startMs<p.endMs && p.startMs<w.endMs),'SOURCE_SEQUENCE');
  }
  for(const sample of samples) sample.windows.sort((x,y)=>x.startMs-y.startMs);
  const observe=()=>prepareEffects(plan,binding,samples[0],undefined,(items,dropped)=>
    summarize(binding,remaining,items.map((item,i)=>({...refs[i],...item})),dropped,{minimumIntents:minimumSamples},plan.effectPolicy)).observe(samples[1]);
  const evidenceDigest=await fingerprint({contractHash,samples});
  return {values:[d,plan,...samples],counters,contractHash,evidenceDigest,observe};
}

export async function collectEvidence(input,secret) {
  const {observe,...packet}=await normalizeEvidence(input,secret);
  return {...packet,report:observe()};
}

// Only bounded roles, numeric references and enumerated diagnostics may leave
// the collection boundary. The operator owns the private normalized files.
export function displayEvidence({values,report,counters,contractHash,evidenceDigest}) {
  const d=values[0];
  const checks=[...report.checks,...report.unmapped].map(c=>{
    const role=d.tasks.find(t=>t.task===c.task)?.owner;
    return {pr:c.pullRequest,head:c.headSha,merge:c.mergeCommitSha,criterion:c.criterion+1,
      owner:['Service owner','Release owner','Repository owner'].includes(role)?role:'Repository owner',
      type:c.effect?.kind??'unmapped',signals:c.signals??[],gaps:c.gaps??['RULE_MISSING'],
      intents:c.candidate?.intents??0,attempts:c.candidate?.attempts??0,acknowledged:c.candidate?.acknowledgements??0,
      results:c.candidate?.results??null,maximum:c.candidate?.maximum??null,violations:c.candidate?.violations??0};
  });
  return {kind:'changeplane.imported-evidence',issue:d.issue,revision:d.baseSha,contractHash,evidenceDigest,
    decision:report.decision,coverage:report.coverage,checks,counters,nextAction:report.nextAction,authority:report.authority};
}
