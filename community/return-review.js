// Returned reviews are private, operator-attested navigation aids. No old
// decision, arbitrary text or check authority is accepted from a receipt.
import { CollectionError } from './portable.js';
import { fingerprint, parseSourceData } from './evidence.js';

const failUnless=ok=>{ if(!ok) throw new CollectionError('EVIDENCE_CHANGED'); };
const exact=(x,keys)=>x && Object.getPrototypeOf(x)===Object.prototype &&
  Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k));
const natural=x=>Number.isSafeInteger(x) && x>0;
const hex=(s,n)=>typeof s==='string' && s.length===n && /^[a-f0-9]+$/u.test(s);
const flag=state=>state==='flag' || state==='both';
const gap=state=>state==='gap' || state==='both';
const names={flag:'flag',gap:'gap',both:'flag + gap',observed:'observed'};
export const historyLimit=524288;

async function webHash(bytes) {
  const raw=await crypto.subtle.digest('SHA-256',bytes);
  return [...new Uint8Array(raw)].map(v=>v.toString(16).padStart(2,'0')).join('');
}
export async function pinnedReturns(bytes,pin,sha256=webHash) {
  failUnless(bytes instanceof Uint8Array && bytes.length<=historyLimit && hex(pin,64));
  failUnless(await sha256(bytes)===pin);
  const value=parseSourceData(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  failUnless(exact(value,['version','scope','rounds']) && value.version===1 && hex(value.scope,64)
    && Array.isArray(value.rounds) && value.rounds.length>0 && value.rounds.length<=20);
  return value;
}

async function summarize(contract,current,identify) {
  const {delivery:d,periods,...rules}=contract;
  // Include the accepted plan, exact criterion order, mapping, target,
  // baseline and owners. Only revision-specific delivery fields may vary.
  const tasks=d.tasks.map(({task,owner,acceptanceCriteria})=>({task,owner:owner??null,acceptanceCriteria}));
  const scope=await identify({rules,baseline:periods[0],tasks,repository:d.repository,repo:d.repositoryId,
    issue:d.issue,issueId:d.issueId,issueRevision:d.issueRevision,plan:d.planDigest});
  failUnless(current.issue===d.issue && current.revision===d.baseSha &&
    current.contractHash===await identify(contract) && current.checks.length===rules.checks.length);
  const {revision,generation,startMs,endMs,build}=periods[1];
  // Keep deployment labels out of receipts. A rebuild may produce identical
  // bytes, but it must have its own build identity.
  const buildPin=await identify([scope,build]);
  const baselinePin=await identify([scope,periods[0].build]);
  const rows=current.checks.map((item,i)=>{
    const {pr,head,merge,signals,gaps,criterion}=item;
    const rule=rules.checks[i], task=d.tasks.find(t=>t.task===rule.task);
    failUnless(task && task.pullRequest===pr && task.headSha===head && task.mergeCommitSha===merge &&
      criterion===rule.criterion+1);
    const state=signals.length ? gaps.length?'both':'flag' : gaps.length?'gap':'observed';
    return {pr,head,merge,state};
  });
  return {scope,baselinePin,round:{revision,contractHash:current.contractHash,generation,startMs,endMs,rows,buildPin}};
}

// Every marked position needs a subsequent revision. A different PR is
// allowed for a follow-up, but an old SHA cannot reappear after replacement.
function validate(rounds,current,{checks,periods:[base]},now,baselinePin) {
  const revisions=new Set([base.revision]), contracts=new Set(), builds=new Set([baselinePin]);
  const seen=checks.map(()=>({head:new Set(),merge:new Set()}));
  for(const [i,r] of [...rounds,current].entries()) {
    const past=i<rounds.length, prev=rounds[i-1];
    const bound=r!=null && Object.hasOwn(r,'buildPin');
    // Older entries can only form a prefix. Never silently drop the new
    // binding halfway through a history.
    failUnless(bound || (past && builds.size===1));
    failUnless(exact(r,['revision','contractHash','generation','startMs','endMs','rows',...(bound?['buildPin']:[]),
      ...(past?['number','returnedAtMs','positions']:[])]) && hex(r.revision,40) && hex(r.contractHash,64)
      && !revisions.has(r.revision) && !contracts.has(r.contractHash) && natural(r.generation)
      && Number.isSafeInteger(r.startMs) && r.startMs>=base.endMs && r.generation>base.generation && natural(r.endMs) && r.startMs<r.endMs && r.endMs<=now
      && Array.isArray(r.rows) && r.rows.length===checks.length
      && (!prev || r.generation>prev.generation && r.startMs>prev.returnedAtMs));
    if(bound) {
      failUnless(hex(r.buildPin,64));
      if(builds.has(r.buildPin)) throw new CollectionError('RETURN_BUILD_REUSED');
      builds.add(r.buildPin);
    }
    revisions.add(r.revision); contracts.add(r.contractHash);
    if(past) failUnless(r.number===i+1 && natural(r.returnedAtMs) && r.returnedAtMs>=r.endMs && r.returnedAtMs<=now
      && Array.isArray(r.positions) && r.positions.length>0 && r.positions.length<=checks.length
      && r.positions.every((p,j)=>natural(p) && p<=checks.length && (!j || p>r.positions[j-1])));
    const pulls=new Map(), tasks=new Map();
    for(const [j,row] of r.rows.entries()) {
      failUnless(exact(row,['pr','head','merge','state']) && natural(row.pr) && hex(row.head,40) && hex(row.merge,40)
        && typeof row.state==='string' && Object.hasOwn(names,row.state));
      const pair=row.head+row.merge, task=checks[j].task;
      failUnless((!pulls.has(row.pr) || pulls.get(row.pr)===pair) &&
        (!tasks.has(task) || tasks.get(task)===row.pr));
      pulls.set(row.pr,pair); tasks.set(task,row.pr);
      for(const key of ['head','merge']) {
        if(prev && row[key]===prev.rows[j][key]) failUnless(!prev.positions.includes(j+1));
        else failUnless(!seen[j][key].has(row[key]));
        seen[j][key].add(row[key]);
      }
    }
  }
}

// Call only after full independent evaluation of the current export.
// The current check order, coverage, findings and decision are never edited.
export async function returnReview(contract,current,history,positions=null,now=Date.now(),identify=fingerprint) {
  failUnless(natural(now));
  const {scope,round,baselinePin}=await summarize(contract,current,identify);
  failUnless(history!==null || positions!==null);
  if(history!==null) failUnless(history?.scope===scope && history.version===1 &&
    Array.isArray(history.rounds) && history.rounds.length>=1 && history.rounds.length<=20);
  const rounds=history?.rounds??[];
  validate(rounds,round,contract,now,baselinePin);
  if(positions!==null) {
    failUnless(rounds.length<20 && Array.isArray(positions) && positions.length>0 && positions.length<=round.rows.length
      && positions.every((p,j)=>natural(p) && p<=round.rows.length && (!j || p>positions[j-1])));
    return {version:1,scope,rounds:[...rounds,{...round,number:rounds.length+1,positions,returnedAtMs:now}]};
  }
  const items=round.rows.map(({state,pr},i)=>{
    const history=rounds.map(r=>r.rows[i].state);
    const prior=history.at(-1);
    const turns=rounds.filter(r=>r.positions.includes(i+1)).map(r=>r.number);
    const today=flag(state)?flag(prior)?'STILL_FLAGGED':history.some(flag)?'FLAG_RETURNED':'NEW_FLAG':
      gap(state)?'MISSING_EVIDENCE':turns.length || history.some(s=>s!=='observed')?'RECHECK':'REVIEW';
    return {position:i+1,pr,owner:current.checks[i].owner,turns,history,state,today,
      gap:gap(state),outsideLast:!turns.includes(rounds.length)};
  });
  const order=['NEW_FLAG','FLAG_RETURNED','STILL_FLAGGED','MISSING_EVIDENCE','RECHECK','REVIEW'];
  items.sort((a,b)=>order.indexOf(a.today)-order.indexOf(b.today) || b.turns.length-a.turns.length || a.position-b.position);
  const outside=items.filter(i=>i.outsideLast && i.state!=='observed').map(i=>i.position);
  return {returns:rounds.length,revision:round.revision,priorRevisions:rounds.map(r=>r.revision),
    ...(!rounds[0].buildPin?{legacyBuilds:true}:{}),
    items,outside,allRequired:true};
}

const labels={NEW_FLAG:'New flag',FLAG_RETURNED:'Flag returned',STILL_FLAGGED:'Still flagged',
  MISSING_EVIDENCE:'Evidence needed',RECHECK:'Check again',REVIEW:'Review'};
export function returnLabel(item) {
  return labels[item.today]+(item.state==='both'?' and evidence missing':'');
}
export function returnTrail({history,state,turns}) {
  return [...history,state].map(s=>names[s]).join(' → ')+' · '+
    (turns.length?'Returned in '+(turns.length===1?'round ':'rounds ')+turns.join(', '):'No prior request');
}
export function returnLines({returns,items,outside,legacyBuilds}) {
  return [
    returns+' prior return'+(returns===1?'':'s')+(' · '+(items.length===1?'Review the current criterion':'Review all '+items.length+' current criteria')),
    'Flagged or incomplete outside the last request · '+(outside.map(i=>'['+i+']').join(' ')||'none'),
    ...(legacyBuilds?['Earlier entries lack build IDs. Verify distinct builds independently.']:[]),
    ...items.map(item=>'['+item.position+'] PR #'+item.pr+' · '+item.owner+' · '+returnLabel(item)+' · '+returnTrail(item)),
    'Prior returns are operator records only. Check every current result and required CI before acceptance.',
  ];
}

// One operator-owned store per issue and comparable plan. Each digest covers
// the previous digest, the exact local input inventory and one return. The
// sealed sequence is a local consistency check, never proof of authorship.
export const roundName=n=>'round-'+String(n).padStart(2,'0');
export const sealName=(n,pin)=>'seal-'+String(n).padStart(2,'0')+'-'+pin;
export const stagingName=name=>/^\.pending-[A-Za-z0-9]{6}$/u.test(name);
export async function readReturnLog(names,read,sha256=webHash,recovery=false) {
  failUnless(names.length<=64 && new Set(names).size===names.length);
  const entries=new Set(names.filter(n=>!stagingName(n)));
  failUnless(entries.size<=40);
  let history=null, previous=null, total=0, pending=false, input=null;
  for(let n=1;entries.size;n++) {
    const name=roundName(n);
    failUnless(n<=20 && entries.delete(name));
    const bytes=await read(name,historyLimit-total);
    total+=bytes.length;
    failUnless(bytes instanceof Uint8Array && total<=historyLimit);
    const item=parseSourceData(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    failUnless(exact(item,['version','scope','previous','input','round']) && item.version===1 &&
      item.previous===previous && hex(item.scope,64) && hex(item.input,64) && item.round?.number===n);
    history??={version:1,scope:item.scope,rounds:[]};
    failUnless(item.scope===history.scope);
    history.rounds.push(item.round);
    previous=await sha256(bytes);
    input=item.input;
    pending=!entries.delete(sealName(n,previous));
    failUnless(!pending || (recovery && entries.size===0));
  }
  return {history,pin:previous,input,pending,total};
}
