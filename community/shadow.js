// Evaluation is read-only. Persistence and expiry are separate, explicit
// operator operations over privately held, authenticated local receipts.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { writeFileSync, unlinkSync, linkSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, CollectionError } from './portable.js';
import { collectEvidence, displayEvidence, parseData } from './evidence.js';
import { inspectOutcome } from './outcome.js';
import { boundedFile, privateRoot } from './evidence-cli.js';
import { digest } from './local-advisor.js';
import { isDeepStrictEqual } from 'node:util';

const allowed=['NO_SIGNAL_OBSERVED','INVESTIGATE','INCOMPLETE'];
const requireValid=ok=>{if(!ok) throw new CollectionError('EVIDENCE_CHANGED');};
const sha=value=>typeof value==='string' && /^[0-9a-f]{64}$/u.test(value);
const tagEqual=(a,b)=>sha(a)&&sha(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const time=n=>Number.isSafeInteger(n)&&n>=0;
const mac=(key,body)=>{
  requireValid(key instanceof Uint8Array && key.length===32);
  return createHmac('sha256',key).update('changeplane.shadow.v1\0'+canonical(body)).digest('hex');
};

export async function shadow(input,key,{enabled=false,cohort='synthetic',recordedAt=Date.now()}={}) {
  if (!enabled) return {state:'OFF'};
  requireValid(time(recordedAt) && ['synthetic','local'].includes(cohort));
  const packet=await collectEvidence(input,key);
  requireValid(isDeepStrictEqual(packet.report,inspectOutcome(...packet.values)));
  const {revision,contractHash,evidenceDigest,decision,coverage,checks}=displayEvidence(packet);
  const {repositoryId,planDigest,policySha,deliveryDigest}=packet.report.binding;
  const scope=mac(key,[cohort,repositoryId]);
  const {generation,startMs,endMs}=input.contract.periods[1];
  requireValid(recordedAt>=endMs);
  const binding={scope,cohort,planDigest,policySha,deliveryDigest,revision,contractHash,generation,startMs,endMs};
  const id=mac(key,[binding,evidenceDigest]);
  const body={id,binding,evidenceDigest,recordedAt,decision,coverage,checks};
  return {body,tag:mac(key,body)};
}
export function verifyReceipt(entry,key,binding) {
  const b=entry?.body;
  requireValid(b && Object.keys(entry).length===2 && tagEqual(entry.tag,mac(key,b)) && sha(b.id) && sha(b.binding.scope)
    && b.id===mac(key,[b.binding,b.evidenceDigest]) && allowed.includes(b.decision)
    && (!binding||canonical(binding)===canonical(b.binding)));
  return b;
}

function pathFor(root,scope,id) {
  privateRoot(root);
  requireValid(sha(scope)&&sha(id));
  return join(root,'shadow-'+scope+'-'+id+'.json');
}
function sync(root) {
  const fd=openSync(root,'r');
  try {fsyncSync(fd);} finally {closeSync(fd);}
}
export function persistReceipt(root,entry,key) {
  const b=verifyReceipt(entry,key);
  const file=pathFor(root,b.binding.scope,b.id);
  const temp=join(root,'.receipt-'+randomUUID());
  writeFileSync(temp,JSON.stringify(entry),{mode:0o600,flag:'wx',flush:true});
  try {
    try {linkSync(temp,file);sync(root);}
    catch(e) { if(e.code!=='EEXIST') throw e; }
    const saved=parseData(boundedFile(file,131072).toString());
    const existing=verifyReceipt(saved,key,b.binding);
    requireValid(isDeepStrictEqual({...existing,recordedAt:b.recordedAt},b));
    return saved;
  } finally {unlinkSync(temp);}
}

export function expireReceipt(root,entry,key,through) {
  const b=verifyReceipt(entry,key);
  requireValid(time(through) && b.recordedAt<=through);
  const file=pathFor(root,b.binding.scope,b.id);
  requireValid(isDeepStrictEqual(parseData(boundedFile(file,131072).toString()),entry));
  unlinkSync(file);
  sync(root);
}

export function reconcileShadow(entries,judgments,key,current) {
  requireValid(Array.isArray(entries)&&entries.length<=10000 && Array.isArray(judgments)&&judgments.length<=10000);
  const snapshots=new Map(),answers=new Map();
  for(const entry of entries) {
    const b=verifyReceipt(entry,key);
    requireValid(b.binding.scope===current.scope && (!snapshots.has(b.id)||isDeepStrictEqual(snapshots.get(b.id),b)));
    snapshots.set(b.id,b);
  }
  for(const j of judgments) {
    const b=snapshots.get(j?.id);
    requireValid(b && tagEqual(j.tag,mac(key,b)) && time(j.at) && j.at>=b.recordedAt && ['issue','clear','defer'].includes(j.verdict)
      && (!answers.has(j.id)||isDeepStrictEqual(answers.get(j.id),j)));
    answers.set(j.id,j);
  }
  const counts={total:snapshots.size,matched:0,disagreed:0,missed:0,falseAlerts:0,unreviewed:0,missing:0,superseded:0,judged:0};
  const waits={};
  for(const b of snapshots.values()) {
    const j=answers.get(b.id);
    if(canonical(b.binding)!==canonical(current)){counts.superseded++;continue;}
    if(b.decision==='INCOMPLETE'){counts.missing++;continue;}
    if(!j || j.verdict==='defer'){counts.unreviewed++;continue;}
    counts.judged++;
    for(const kind of new Set(b.checks.map(c=>c.type))) (waits[kind]??=[]).push(j.at-b.recordedAt);
    if((b.decision==='INVESTIGATE')===(j.verdict==='issue')) counts.matched++;
    else {counts.disagreed++;counts[j.verdict==='issue'?'missed':'falseAlerts']++;}
  }
  return {counts,waits,cohort:current.cohort,authority:'advisory'};
}

export function draftRegression(entry,key,judgment) {
  const b=verifyReceipt(entry,key);
  const dispute=judgment && reconcileShadow([entry],[judgment],key,b.binding).counts.disagreed===1;
  requireValid(b.decision==='INVESTIGATE'||dispute);
  const rules=b.checks.filter(c=>c.signals.length||dispute).map(c=>({
    pr:c.pr,head:c.head,criterion:c.criterion,owner:c.owner,measurement:c.type,
    evidence:c.signals,gaps:c.gaps,proposedChange:'Add independent source replay to reviewed regression tests.',
    cases:[{scenario:'reproduce',expected:'INVESTIGATE'},{scenario:'corrected',expected:'NO_SIGNAL_OBSERVED'},
      {scenario:'missing',expected:'INCOMPLETE'},{scenario:'retry-or-separated-scope',expected:'NO_SIGNAL_OBSERVED'}],
  }));
  const body={source:b.id,binding:b.binding,rules,disputed:Boolean(dispute),decision:b.decision,
    unresolved:b.checks.filter(c=>c.gaps.length).length,requires:'Independent replay and explicit owner review'};
  return {...body,draft:digest(canonical(body)),state:'DRAFT',canActivate:false};
}

// Historical projection only. Never writes tests, accepts a plan, installs a
// rule or treats a model-supplied "approved" flag as operator authorization.
export function history(drafts,current,rollbackVersion=null) {
  const unique=new Map();
  for(const item of drafts) {
    const {draft,state,canActivate,...body}=item;
    requireValid(state==='DRAFT' && canActivate===false && digest(canonical(body))===draft);
    unique.set(draft,item);
  }
  requireValid(rollbackVersion===null||Number.isInteger(rollbackVersion)&&rollbackVersion>0&&rollbackVersion<=unique.size);
  return [...unique.values()].map((item,i)=>({version:i+1,draft:item.draft,source:item.source,
    signals:item.rules.flatMap(r=>r.evidence),unresolved:item.unresolved,
    status:canonical(item.binding)!==canonical(current)?'STALE':
      i+1===(rollbackVersion??unique.size)?'REVIEW_REQUIRED':'SUPERSEDED',active:false}));
}
