// Local, prospective, operator-attested records. No identities or unstructured fields.
import { hash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { performance } from 'node:perf_hooks';
import { digest, exact, positive, sha } from './factory-proof.js';
import { boundedFile } from './evidence-cli.js';
import { parseSourceData } from './evidence.js';
import { CollectionError } from './transport.js';

const day = 86_400_000;
const categories = ['required','followUp','exceptions','rules'];
const incidents = ['wrongRevision','authorityViolation','knownMiss'];
const check = ok => { if (!ok) throw new CollectionError('INPUT_INVALID'); };
const total = (rows,key) => rows.reduce((sum,row) => sum + row[key],0);
const rate = (n,d) => d ? n/d : null;
function distribution(values) {
  const a = values.toSorted((x,y) => x-y);
  const n = a.length;
  return { n, p50:n ? (a[Math.floor((n-1)/2)]+a[Math.floor(n/2)])/2 : null,
    p95:n ? a[Math.ceil(.95*n)-1] : null };
}

function windows(delivered) {
  const window = key => {
    const mature = delivered.filter(r => r[key]!==null);
    const affected = mature.filter(r => r[key].bugs>0).length;
    const incidents = mature.reduce((n,r) => n+r[key].bugs,0);
    const recurrences = mature.filter(r => r[key].recurrences>0).length;
    return {observed:mature.length, pending:delivered.length-mature.length, affected, incidents,
      affectedRate:rate(affected,mature.length),recurrences,recurrenceRate:rate(recurrences,mature.length)};
  };
  return {escapes7:window('day7'),escapes30:window('day30')};
}

function worseEscapes(x,y) {
  return x.observed && y.observed && (y.affectedRate>x.affectedRate || y.recurrenceRate>x.recurrenceRate ||
    y.incidents/y.observed>x.incidents/x.observed);
}

function metrics(rows) {
  const started = rows.length;
  const minutes = total(rows,'personMs')/60000;
  const returned = rows.filter(r => r.returns).length;
  const delivered = rows.filter(r => r.state==='delivered');
  return { minutesPerIssue:distribution(rows.map(r => r.personMs/60000)),
    minutesPerDelivery:rate(minutes,delivered.length), returnedIssues:returned, returnRate:rate(returned,started),
    returns:total(rows,'returns'), returnsPerStart:rate(total(rows,'returns'),started),
    repeatReturns:rows.filter(r=>r.returns>=2).length, reworkMinutes:total(rows,'reworkMs')/60000,
    reworkMinutesPerStart:rate(total(rows,'reworkMs')/60000,started),
    ...windows(delivered),afterTwoReturns:repeatMetrics(rows.filter(r=>r.returns>=2)) };
}

// Keep every issue that reached its second return, including unfinished
// work. Only active intervals on the third or a later revision enter this clock.
function repeatMetrics(rows) {
  const minutes=rows.map(r=>r.afterSecondMs/60000);
  const started=rows.length;
  const delivered=rows.filter(r=>r.state==='delivered').length;
  const {escapes7,escapes30}=windows(rows.filter(r=>r.state==='delivered'));
  const sum=total(rows,'afterSecondMs')/60000;
  return {started,delivered,open:rows.filter(r=>r.state==='open').length,
    cancelled:rows.filter(r=>r.state==='cancelled').length,
    activeReviews:rows.filter(r=>r.afterSecondMs>0).length,minutes:sum,minutesPerStart:rate(sum,started),
    minutesPerIssue:distribution(minutes),furtherReturns:total(rows,'returns')-2*started,escapes7,escapes30};

}

// Version 3 uses the version 2 chronology, person-overlap, prospective
// recommendation and safety checks as the sole source for common measures.
export function effortReport(data,timedPilot) {
  check(exact(data,['schemaVersion','evidence','coverageComplete','asOfMs','enrollment','rows'])
    && data.schemaVersion===3 && positive(data.asOfMs) && data.asOfMs<=Date.now()
    && Array.isArray(data.enrollment) && data.enrollment.length<=5000
    && Array.isArray(data.rows) && data.rows.length===data.enrollment.length);
  const enrolled = new Map(), bugs = new Set(), deliveries = new Set(), issues = [];
  for (const start of data.enrollment) {
    check(exact(start,['caseKey','startedAtMs','group']) && digest(start.caseKey) && !enrolled.has(start.caseKey)
      && positive(start.startedAtMs) && start.startedAtMs<=data.asOfMs && ['baseline','assisted'].includes(start.group));
    enrolled.set(start.caseKey,start);
  }
  const rows = data.rows.map(row => {
    check(exact(row,['caseKey','state','endedAtMs','deliveryDigest','pilot','rounds','intervals',
      'observedThroughMs','defects',...incidents]) && enrolled.has(row.caseKey)
      && Array.isArray(row.rounds) && row.rounds.length>0 && Array.isArray(row.intervals) && Array.isArray(row.defects));
    const start = enrolled.get(row.caseKey);
    enrolled.delete(row.caseKey);
    const {rounds,defects,intervals,...base} = row;
    const {endedAtMs:end,deliveryDigest:delivery,observedThroughMs:through} = base;
    const done = row.state==='delivered';
    if (done) {
      check(digest(delivery) && !deliveries.has(delivery));
      deliveries.add(delivery);
    }
    const revisions = new Map(), reviewed = new Set();
    for (const [i,r] of rounds.entries()) {
      check(exact(r,['revision','fromMs','returnedAtMs']) && sha(r.revision) && !revisions.has(r.revision)
        && positive(r.fromMs) && r.fromMs<=(end??data.asOfMs)
        && (i===0 ? r.fromMs===start.startedAtMs : rounds[i-1].returnedAtMs!==null && r.fromMs>rounds[i-1].returnedAtMs)
        && (r.returnedAtMs===null || positive(r.returnedAtMs) && r.returnedAtMs>r.fromMs
          && r.returnedAtMs<=(end??data.asOfMs)));
      revisions.set(r.revision,r);
    }
    const last=rounds.at(-1);
    check(!done || last.returnedAtMs===null);
    if (row.pilot!==null) check(row.pilot && row.pilot.revision===last.revision && row.pilot.recommendedAtMs>=last.fromMs &&
      row.pilot.recommendedAtMs<=(last.returnedAtMs??end??data.asOfMs) && row.pilot.deliveryDigest===delivery);
    let personMs=0, reworkMs=0, afterSecondMs=0;
    const spans=intervals.map(span=>{
      check(exact(span,['revision','person','category','fromMs','toMs']) && revisions.has(span.revision));
      const {revision,...item}=span;
      const r=revisions.get(revision);
      check(positive(item.fromMs) && positive(item.toMs) && item.toMs>item.fromMs &&
        item.fromMs>=r.fromMs && item.toMs<=(r.returnedAtMs??end??data.asOfMs));
      if (span.category==='required') reviewed.add(revision);
      personMs+=item.toMs-item.fromMs;
      if (r!==rounds[0]) reworkMs+=item.toMs-item.fromMs;
      if (r!==rounds[0] && r!==rounds[1]) afterSecondMs+=item.toMs-item.fromMs;
      return item;
    });
    check(rounds.every(r=>r.returnedAtMs===null || reviewed.has(r.revision)) && (!done || reviewed.has(last.revision)));
    const recurrences=new Set();
    for (const event of defects) {
      check(exact(event,['defectKey','deliveryDigest','revision','atMs','kind']) && done && through!==null &&
        digest(event.defectKey) && !bugs.has(event.defectKey) && event.revision===last.revision &&
        event.deliveryDigest===delivery && positive(event.atMs) && event.atMs>end && event.atMs<=through &&
        ['new','recurrence'].includes(event.kind));
      bugs.add(event.defectKey);
      if(event.kind==='recurrence') recurrences.add(event.atMs);
    }
    const window = days => {
      const cutoff=end+day*days;
      if (!done || through===null || through<cutoff) return null;
      const events=defects.filter(v=>v.atMs<=cutoff);
      return {bugs:events.length,recurrences:events.filter(v=>v.kind==='recurrence').length};
    };
    issues.push({caseKey:start.caseKey,group:start.group,state:row.state,revision:last.revision,
      personMs,reworkMs,afterSecondMs,returns:rounds.filter(r=>r.returnedAtMs!==null).length,
      day7:window(7),day30:window(30),observedDefects:defects.length});
    if (base.pilot!==null) {
      const {revision,...recommendation}=base.pilot;
      base.pilot=recommendation;
    }
    return {...base,...start,intervals:spans,recurrences:[...recurrences].map(atMs=>({atMs,deliveryDigest:delivery}))};
  });
  check(Number.isSafeInteger(total(issues,'personMs')));
  const result=timedPilot({schemaVersion:2,evidence:data.evidence,coverageComplete:data.coverageComplete,rows},data.asOfMs);
  for(const group of ['baseline','assisted']) Object.assign(result[group],metrics(issues.filter(i=>i.group===group)));
  const {baseline:b,assisted:a}=result;
  const risks=[];
  if (b.started && a.started) {
    if (a.delivered/a.started<b.delivered/b.started) risks.push('LOWER_DELIVERY_RATE');
    if (a.returnRate>b.returnRate || a.returnsPerStart>b.returnsPerStart || a.repeatReturns/a.started>b.repeatReturns/b.started ||
        a.reworkMinutesPerStart>b.reworkMinutesPerStart) risks.push('MORE_REWORK');
    for(const days of [7,30]) {
      const x=b['escapes'+days], y=a['escapes'+days];
      if(worseEscapes(x,y)) risks.push('MORE_ESCAPES_'+days);
    }
  }
  const left=b.afterTwoReturns,right=a.afterTwoReturns;
  const cohort={decision:'NO_COHORT',minutesSavedPerStart:null};
  const comparable=[left,right].every(g=>g.delivered>0 && !g.open && g.escapes30.observed===g.delivered);
  if(left.started || right.started) {
    cohort.decision='INCOMPLETE';
    if(left.started && right.started) {
      if(right.delivered/right.started<left.delivered/left.started) risks.push('REPEAT_LOWER_DELIVERY_RATE');
      if(right.furtherReturns/right.started>left.furtherReturns/left.started) risks.push('REPEAT_MORE_RETURNS');
      for(const days of [7,30]) {
        const x=left['escapes'+days],y=right['escapes'+days];
        if(worseEscapes(x,y)) risks.push('REPEAT_MORE_ESCAPES_'+days);
      }
    }
    if(result.decision==='REVIEW' && !comparable) risks.push('REPEAT_FOLLOWUP_REQUIRED');
  }
  if(risks.length) {
    result.minutesSavedPerStart=null;
    if(result.decision==='REVIEW') {
      result.decision='HOLD';
      result.nextAction='Keep human review. Investigate the worse delivery, rework or defect measures before comparing time.';
    }
  }
  if(cohort.decision!=='NO_COHORT') {
    cohort.decision=result.decision;
    if(comparable && result.decision==='REVIEW') cohort.minutesSavedPerStart=left.minutesPerStart-right.minutesPerStart;
  }
  return {...result,schemaVersion:3,asOfMs:data.asOfMs,issues,risks,afterTwoReturns:cohort,independentlyVerified:false,
    acceptanceAuthorized:false,mergeAuthorized:false};
}

export function readPinnedPilot(path,pin) {
  check(digest(pin));
  const bytes=boundedFile(path,4194304,false,true);
  check(hash('sha256',bytes)===pin);
  const data=parseSourceData(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  check(data?.schemaVersion===3);
  return data;
}

export function timerSpan(target,person,category,fromMs,toMs,elapsed) {
  check(positive(person) && categories.includes(category) && positive(fromMs) && positive(toMs)
    && toMs>fromMs && toMs-fromMs<=8*3600000 && Number.isFinite(elapsed) && elapsed>0 &&
    Math.abs(elapsed-(toMs-fromMs))<=1000 && digest(target.caseKey) && sha(target.revision));
  return {caseKey:target.caseKey,interval:{revision:target.revision,person,category,fromMs,toMs}};
}

// Start explicitly. Never write the operator's source or store input text.
export async function timeReview(args,read) {
  const [file,flag,pin,key,id,category]=args;
  check(args.length===6 && flag==='--pin' && digest(key) && /^[1-9][0-9]{0,14}$/u.test(id)
    && categories.includes(category) && process.stdin.isTTY && process.stderr.isTTY);
  const data=read(file,pin);
  const row=data.rows.find(r=>r.caseKey===key);
  check(row?.state==='open' && row.rounds.at(-1).returnedAtMs===null);
  const target={caseKey:key,revision:row.rounds.at(-1).revision};
  const tty=createInterface({input:process.stdin,output:process.stderr});
  try {
    await tty.question('Revision '+target.revision+' · '+category+'. Press Enter to start one active interval. ');
    const start=Date.now(), clock=performance.now();
    await tty.question('Press Enter to stop before switching tasks. ');
    const span=timerSpan(target,Number(id),category,start,Date.now(),performance.now()-clock);
    read(file,pin);
    return span;
  } finally {tty.close();}
}
