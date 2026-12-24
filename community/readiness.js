// Offline risk review only. There is no provider, scheduler, enrollment,
// checkout or mutation capability in this module.
import { buildLaunchScorecard } from '../src/lib/launch-scorecard.js';
import { canonical } from './portable.js';

const same=(a,b)=>canonical(a)===canonical(b);
const pinned=['account','repository','installation','publisher','generation','keyEpoch'];
const valid=n=>Number.isSafeInteger(n)&&n>0;
const sha=s=>typeof s==='string'&&/^[0-9a-f]{40}$/u.test(s);

export function setupReadiness(pin,observed,existing=[]) {
  const failure=reason=>({state:'HOLD',reason,owner:'Repository owner',activation:'PAUSED',writes:0});
  if(!pin || !observed || !pinned.every(k=>valid(pin[k])&&pin[k]===observed[k])) return failure('SCOPE_CHANGED');
  if(!['Organization','User'].includes(pin.kind)||pin.kind!==observed.kind) return failure('ACCOUNT_CHANGED');
  if(observed.rateLimited!==false) return failure('WAIT_FOR_PROVIDER');
  if(observed.status!=='active'||observed.authorized!==true||observed.permissions!==true) return failure('RECHECK_ACCESS');
  if(observed.partial!==false) return failure('FINISH_SETUP_REVIEW');
  if(!Array.isArray(existing)||existing.length>1000||existing.some(e=>!valid(e?.repository))) return failure('RECONCILE_SETUP');
  const matching=existing.filter(e=>e.repository===pin.repository);
  if(matching.some(e=>!pinned.every(k=>e[k]===pin[k])||e.kind!==pin.kind||e.revision!==pin.revision)) return failure('RECHECK_SETUP');
  if(matching.length>1 || matching.some(e=>!valid(e.pr)||e.branch==='main'||!e.branch)) return failure('RECONCILE_SETUP');
  return {state:matching.length?'REUSE_SETUP_PR':'PREPARE_SINGLE_PR',activation:'PAUSED',writes:0};
}

export function guardHealth({pin,observed,events,now,started,scheduler,rollback}) {
  const ref={owner:'Guard operator',activation:'PAUSED',authorized:false,publish:false,
    capabilities:pin?.kindOfRun==='merge_group'?['guard']:[],scheduler:scheduler===true?'observed':'unconfirmed'};
  const hold=reason=>({...ref,state:'HOLD',reason});
  if(setupReadiness(pin,observed).state==='HOLD'||!sha(pin.revision)||pin.revision!==observed.revision||
    !['pull_request','merge_group'].includes(pin.kindOfRun)||pin.kindOfRun!==observed.kindOfRun) return hold('RECHECK_SCOPE');
  if(!valid(now)||!valid(started)||now<started||!Array.isArray(events)||events.length>1000) return hold('RECHECK_HISTORY');
  const seen=new Map();
  for(const event of events) {
    if(!event||!valid(event.sequence)||!valid(event.at)||event.at<started||event.at>now||
      !['started','cancelled','unknown','terminal'].includes(event.state)||
      ![...pinned,'kind','revision','kindOfRun'].every(k=>pin[k]===event[k])) return hold('UNBOUND_EVENT');
    if(seen.has(event.sequence)&&!same(event,seen.get(event.sequence))) return hold('CONFLICT');
    seen.set(event.sequence,event);
  }
  const history=[...seen.values()].sort((a,b)=>a.sequence-b.sequence);
  if(history.some((e,i)=>e.sequence!==i+1 || (i && (e.at<history[i-1].at||history[i-1].state==='terminal')))) return hold('GAP_OR_REVERSAL');
  if(history.length && (history[0].state!=='started' || history[0].at!==started ||
      history.slice(1).some(e=>e.state==='started'))) return hold('RECHECK_START');
  const latest=history.at(-1);
  const terminal=latest?.state==='terminal' && latest.reconciled===true && latest.originalPublisher===pin.publisher;
  const ageMs=(terminal?latest.at:now)-started;
  const status={...ref,ageMs,age:ageMs>600000?'OVERDUE':ageMs===600000?'AT_LIMIT':'WITHIN_WINDOW',
    protected:observed.protected!==false,rollbackHold:true};
  if(rollback!==undefined) {
    // Rolling the service back never makes an old publication safe to replay.
    const restored=sha(rollback?.knownGood) && rollback.active===rollback.knownGood &&
      sha(rollback.replaced) && rollback.replaced!==rollback.knownGood && rollback.disabled===true;
    return {...status,state:'HOLD',reason:!restored?'VERIFY_ROLLBACK':
      terminal?'REVIEW_RESTORED_RELEASE':'RECONCILE_PRIOR_RELEASE',restartPending:false};
  }
  if(terminal) return {...status,state:'RECONCILED',owner:'Repository owner'};
  return {...status,state:'HOLD',reason:latest?.state==='unknown'?'READ_ORIGINAL_RECEIPT':
    scheduler!==true?'SCHEDULER_MISSING':'RECONCILE_WITH_PUBLISHER'};
}

const reviews=[
  ['Terms and order','Legal owner','Effective reviewed order and cancellation terms'],
  ['Data governance','Privacy owner','Approved inventory, exclusions and processing terms'],
  ['Deletion','Service owner','Retention schedule and deletion rehearsal'],
  ['Support','Service owner','Coverage, escalation and capacity evidence'],
  ['Incidents','Guard operator','Tested pause, response and reconciliation'],
  ['Payments','Finance owner','Approved payment, refund and tax process'],
  ['Costs','Finance owner','Verified allocations and measured margin'],
];
export function salesReadiness(syntheticLedger,now,scale={}) {
  const gate=buildLaunchScorecard(syntheticLedger,{now});
  const min=(v,n)=>Number.isSafeInteger(v)&&v>=n;
  const rate=(v,fn)=>Number.isFinite(v)&&v>=0&&v<=1&&fn(v);
  const simulated={
    demand:min(scale.interviews,20)&&min(scale.installations,5)&&min(scale.payingOrganizations,2),
    activation:min(scale.externalActivations,10)&&min(scale.medianMs,0)&&scale.medianMs<600000&&rate(scale.unassisted,v=>v>.9),
    reliability:min(scale.externalEvaluations,10000)&&scale.falsePasses===0&&rate(scale.disputed,v=>v<.02)
      &&rate(scale.terminalIn5m,v=>v>=.99)&&min(scale.maxGuardMs,0)&&scale.maxGuardMs<=600000,
    retention:min(scale.payingOrganizationsFourWeeks,5)&&min(scale.renewals,3),
    value:min(scale.confirmed,10),
    economics:rate(scale.margin,v=>v>=.8)&&scale.standardSupport===true,
  };
  return {cohort:'synthetic',thirtyDays:{state:gate.state,metrics:gate.metrics},scale:simulated,
    reviews:reviews.map(([area,owner,required])=>({area,owner,required,state:'UNKNOWN'})),
    actual:'UNKNOWN',sale:'HOLD',activation:'PAUSED',paymentAuthorized:false};
}
