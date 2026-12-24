import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pilotReport, pilotText } from './factory-pilot.js';

const sample = () => JSON.parse(readFileSync(new URL('../examples/factory-retry/pilot.json', import.meta.url), 'utf8'));
const full = () => {
  const input = sample();
  input.evidence = 'operator_attested';
  input.coverageComplete = true;
  for (const row of input.rows) Object.assign(row, { state: 'delivered', day7: false, day30: false });
  return input;
};

test('unknown follow-up, open cases and synthetic rows cannot imply savings', () => {
  const input = sample();
  const example = pilotReport(input);
  assert.equal(example.decision, 'EXERCISE');
  assert.equal(example.minutesSavedPerStart, null);
  assert.equal(example.assisted.open, 1);
  assert.equal(example.assisted.minutesPerStart, 27);
  assert.equal(example.assisted.recurrence7.rate, null);
  assert.match(pilotText(example), /30 days unknown/u);
  input.evidence = 'operator_attested';
  input.coverageComplete = true;
  assert.equal(pilotReport(input).decision, 'INCOMPLETE');
  input.rows = [];
  assert.equal(pilotReport(input).assisted.minutesPerStart, null);
});

test('all starts include cancellation effort, rule writing and late regressions', () => {
  const input = full();
  input.rows[1].day30 = true;
  input.rows.push({ ...input.rows[1], id: 3, state: 'cancelled', day7: null, day30: null, rules: 18 });
  const report = pilotReport(input);
  assert.equal(report.decision, 'REVIEW');
  assert.equal(report.minutesSavedPerStart, -5);
  assert.equal(report.assisted.cancelled, 1);
  assert.equal(report.assisted.recurrence30.observed, 1);
  assert.equal(report.assisted.recurrence30.rate, 1);
  input.coverageComplete = false;
  assert.equal(pilotReport(input).minutesSavedPerStart, null);
});

test('a single known miss, authority violation or wrong revision takes precedence over speed', () => {
  for (const key of ['knownMiss', 'authorityViolation', 'wrongRevision']) {
    const input = full();
    input.rows[1][key] = true;
    const report = pilotReport(input);
    assert.equal(report.decision, 'STOP');
    assert.equal(report.minutesSavedPerStart, null);
  }
});

test('reject conflicting observations, free text, duplicate starts and invalid units', () => {
  for (const changes of [{ id: 1 }, { rawText: 'private' }, { day7: true, day30: false }, { day7: null },
    { state: 'open' }, { followUp: -1 }, { touches: 0 }, { knownMiss: null }]) {
    const input = full();
    Object.assign(input.rows[1], changes);
    assert.throws(() => pilotReport(input), { code: 'INPUT_INVALID' });
  }
});

const day = 86_400_000;
function timed() {
  const end = Date.now() - 32 * day;
  const record = (key, group, person) => ({
    caseKey: key.repeat(64), group, state: 'delivered', startedAtMs: end - 300_000, endedAtMs: end,
    deliveryDigest: key.repeat(64), observedThroughMs: end + 30 * day, recurrences: [],
    intervals: [{ person, category: 'required', fromMs: end - 90_000, toMs: end }],
    pilot: group === 'assisted' ? { caseKey: key.repeat(64), evidence: 'operator_attested',
      recommendationDigest: 'c'.repeat(64), deliveryDigest: key.repeat(64), recommendedAtMs: end - 110_000 } : null,
    wrongRevision: false, authorityViolation: false, knownMiss: false,
  });
  return { schemaVersion: 2, evidence: 'operator_attested', coverageComplete: true,
    rows: [record('a', 'baseline', 1), record('b', 'assisted', 2)] };
}

test('timed records preserve person-minutes and use the exact cumulative 7 and 30 day windows', () => {
  const input = timed();
  const [base, assisted] = input.rows;
  base.intervals.push({ person: 1, category: 'followUp', fromMs: base.endedAtMs - 150_000, toMs: base.endedAtMs - 90_000 });
  base.recurrences.push({ atMs: base.endedAtMs + 7 * day, deliveryDigest: base.deliveryDigest });
  assisted.recurrences.push({ atMs: assisted.endedAtMs + 30 * day, deliveryDigest: assisted.deliveryDigest });
  const report = pilotReport(input);
  assert.equal(report.decision, 'REVIEW');
  assert.equal(report.baseline.minutesPerStart, 2.5);
  assert.equal(report.assisted.minutesPerStart, 1.5);
  assert.equal(report.baseline.touchesPerStart, 2);
  assert.equal(report.baseline.recurrence7.recurrences, 1);
  assert.equal(report.baseline.recurrence30.recurrences, 1);
  assert.equal(report.assisted.recurrence7.recurrences, 0);
  assert.equal(report.assisted.recurrence30.recurrences, 1);
  assisted.recurrences = [];
  assisted.observedThroughMs -= 1;
  const incomplete = pilotReport(input);
  assert.equal(incomplete.assisted.recurrence30.rate, null);
  assert.equal(incomplete.minutesSavedPerStart, null);
});

test('incomplete recommendations and missing follow-up withhold savings and retain all starts', () => {
  const input = timed();
  const row = input.rows[1];
  row.pilot = null;
  assert.equal(pilotReport(input).missingRecommendations, 1);
  assert.equal(pilotReport(input).minutesSavedPerStart, null);
  row.observedThroughMs = null;
  assert.equal(pilotReport(input).assisted.recurrence7.observed, 0);
  Object.assign(row, { endedAtMs: null, state: 'open', deliveryDigest: null });
  assert.equal(pilotReport(input).assisted.open, 1);
  assert.equal(pilotReport(input).assisted.minutesPerStart, 1.5);
  row.knownMiss = true;
  assert.equal(pilotReport(input).decision, 'STOP');
});

test('timed records reject changed bindings, hindsight, double counting and future windows', () => {
  for (const edit of [
    r => { r.pilot.evidence = 'synthetic'; }, r => { r.pilot.caseKey = 'a'.repeat(64); },
    r => { r.pilot.deliveryDigest = 'a'.repeat(64); }, r => { r.pilot.recommendedAtMs = r.endedAtMs; },
    r => { r.observedThroughMs = Date.now() + day; }, r => { r.intervals[0].person = 1; },
    r => { r.intervals.push(r.intervals[0]); }, r => { r.intervals = []; },
    r => { r.recurrences = [{ atMs: r.endedAtMs + 1, deliveryDigest: 'a'.repeat(64) }]; },
    r => { r.recurrences = [{ atMs: r.observedThroughMs + 1, deliveryDigest: r.deliveryDigest }]; },
  ]) {
    const input = timed();
    edit(input.rows[1]);
    assert.throws(() => pilotReport(input), { code: 'INPUT_INVALID' });
  }
});
import { hash } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readPilot } from './factory-pilot.js';
import { timerSpan } from './review-effort.js';

function ledger() {
  const input=timed();
  input.schemaVersion=3;
  input.asOfMs=Date.now();
  input.enrollment=input.rows.map(row=>{
    const {group,startedAtMs,caseKey}=row;
    const revision=caseKey.slice(0,40);
    if(row.pilot) row.pilot.revision=revision;
    row.rounds=[{revision,fromMs:startedAtMs,returnedAtMs:null}];
    row.intervals[0].revision=revision;
    row.defects=[];
    delete row.group;
    delete row.startedAtMs;
    delete row.recurrences;
    return {caseKey,group,startedAtMs};
  });
  return input;
}
const defect=(row,id,age,kind='new')=>({revision:row.rounds.at(-1).revision,defectKey:id.repeat(64),
  deliveryDigest:row.deliveryDigest,kind,atMs:row.endedAtMs+age});
function redo(r) {
  const revision='e'.repeat(40);
  const boundary=r.endedAtMs-140000;
  r.rounds[0].returnedAtMs=boundary;
  r.rounds.push({revision,fromMs:boundary+1,returnedAtMs:null});
  r.intervals[0].revision=revision;
  r.intervals.push({revision:r.rounds[0].revision,fromMs:boundary-60000,toMs:boundary,category:'required',
    person:r.intervals[0].person});
  if(r.pilot) r.pilot.revision=revision;
}

test('revision reviews retain return rounds, not clicks, and concurrent person time',()=>{
  const data=ledger();
  const [b,a]=data.rows;
  redo(b);
  b.intervals.push({...b.intervals[0],person:3,category:'exceptions'});
  a.intervals.push({...a.intervals[0],person:4,category:'rules'});
  const r=pilotReport(data);
  assert.equal(r.decision,'REVIEW');
  assert.equal(r.baseline.returns,1);
  assert.equal(r.baseline.reworkMinutes,3);
  assert.equal(r.assisted.returns,0);
  assert.equal(r.assisted.minutesPerStart,3);
  assert.equal(r.minutesSavedPerStart,1);
  assert.equal(r.baseline.minutesPerIssue.p95,4);
  assert.equal(r.acceptanceAuthorized,false);
  assert.match(pilotText(r),/Returned 1\/1/);
  data.evidence=a.pilot.evidence='synthetic';
  assert.equal(pilotReport(data).minutesSavedPerStart,null);
});

test('unique defects, issue denominators and cumulative escape windows preserve censoring',()=>{
  const data=ledger();
  const [b,a]=data.rows;
  b.defects=[defect(b,'1',7*day),defect(b,'2',7*day,'recurrence'),defect(b,'3',7*day+1)];
  a.defects=[defect(a,'4',30*day),defect(a,'5',30*day+1)];
  a.observedThroughMs++;
  const report=pilotReport(data);
  assert.deepEqual(report.baseline.escapes7,{observed:1,pending:0,affected:1,incidents:2,affectedRate:1,recurrences:1,recurrenceRate:1});
  assert.equal(report.baseline.escapes30.incidents,3);
  assert.equal(report.assisted.escapes7.affected,0);
  assert.equal(report.assisted.escapes30.incidents,1);
  b.observedThroughMs=b.endedAtMs+7*day+1;
  const partial=pilotReport(data);
  assert.equal(partial.baseline.escapes30.affectedRate,null);
  assert.equal(partial.baseline.escapes30.pending,1);
  assert.equal(partial.issues[0].day30,null);
  assert.equal(partial.issues[0].observedDefects,3);
  assert.equal(partial.minutesSavedPerStart,null);
});

test('less time cannot hide more escapes, returns, missing starts, or safety incidents',()=>{
  const data=ledger(),a=data.rows[1];
  a.intervals[0].fromMs+=60000;
  a.defects.push(defect(a,'4',day));
  const held=pilotReport(data);
  assert.equal(held.minutesSavedPerStart,null);
  assert.equal(held.decision,'HOLD');
  assert.deepEqual(held.risks,['MORE_ESCAPES_7','MORE_ESCAPES_30']);
  a.defects=[];
  redo(a);
  assert.deepEqual(pilotReport(data).risks,['MORE_REWORK']);
  a.knownMiss=true;
  assert.equal(pilotReport(data).decision,'STOP');
  data.rows.shift();
  assert.throws(()=>pilotReport(data));
});

test('open and cancelled work count towards costs with no delivery denominator',()=>{
  const data=ledger();
  const [b,a]=data.rows;
  for(const row of data.rows) Object.assign(row,{deliveryDigest:null,observedThroughMs:null});
  a.pilot.deliveryDigest=null;
  b.state='cancelled';
  a.state='open';
  a.endedAtMs=null;
  const r=pilotReport(data);
  assert.equal(r.decision,'INCOMPLETE');
  assert.equal(r.baseline.minutesPerStart,1.5);
  assert.equal(r.assisted.minutesPerDelivery,null);
  assert.equal(r.assisted.escapes7.observed,0);
  assert.equal(r.assisted.escapes7.pending,0);
});

test('reject stale revisions and deadlines, duplicate defects, overlapping work and hidden fields',()=>{
  for(const mutate of [
    (d,a)=>d.asOfMs=Date.now()+10000,(d,a)=>d.asOfMs=a.observedThroughMs-1,
    (d,a)=>d.enrollment[1].group='baseline',(d,a)=>d.enrollment[1].caseKey=d.enrollment[0].caseKey,
    (d,a)=>a.intervals[0].revision='f'.repeat(40),(d,a)=>a.intervals.push(a.intervals[0]),
    (d,a)=>a.intervals[0].category='unknown',(d,a)=>a.pilot.revision='f'.repeat(40),
    (d,a)=>a.defects[0].atMs=a.endedAtMs,(d,a)=>a.defects[0].deliveryDigest=d.rows[0].deliveryDigest,
    (d,a)=>a.defects[0].revision='8'.repeat(40),(d,a)=>a.defects[0].kind='other',
    (d,a)=>a.defects.push({...a.defects[0]}),(d,a)=>a.defects[0].body='private',
    (d,a)=>a.rounds[1].fromMs=a.rounds[0].returnedAtMs,(d,a)=>a.rounds[1].returnedAtMs=a.endedAtMs,
    (d,a)=>a.rounds.reverse(),(d,a)=>a.intervals.pop(),(d,a)=>a.intervals[0].fromMs=a.rounds[0].fromMs,
    (d,a)=>a.pilot.recommendedAtMs=a.rounds[0].fromMs,(d,a)=>a.intervals[0].category='rules',
  ]) {
    const data=ledger(), a=data.rows[1];
    redo(a);
    a.defects.push(defect(a,'9',day));
    mutate(data,a);
    assert.throws(()=>pilotReport(data),{code:'INPUT_INVALID'},String(mutate));
  }
});

test('pinned local command rejects public files, stale pins, symlinks and ambiguous JSON',t=>{
  const data=ledger(),root=mkdtempSync(join(tmpdir(),'cp-review-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path=join(root,'metrics.json');
  const save=s=>{writeFileSync(path,s,{mode:0o600});return hash('sha256',s);};
  const body=JSON.stringify(data),pin=save(body);
  const cli=(...args)=>spawnSync(process.execPath,['bin/changeplane.js','factory',...args],{env:{},encoding:'utf8',timeout:5000});
  assert.equal(readPilot(path,pin).assisted.started,1);
  assert.equal(cli('--pilot-report',path,'--pin',pin,'--format','text').status,0);
  assert.equal(cli('--pilot-report',path).status,2);
  assert.equal(cli('--pilot-time',path,'--pin',pin,data.rows[1].caseKey,'1','required').status,2);
  assert.throws(()=>readPilot(path,'0'.repeat(64)));
  symlinkSync(path,path+'.link');
  assert.throws(()=>readPilot(path+'.link',pin));
  if(process.platform!=='win32') {
    chmodSync(path,0o644);
    assert.throws(()=>readPilot(path,pin));
    chmodSync(path,0o600);
  }
  for(const extra of ['"schemaVersion":3,','"\\u0073chemaVersion":3,','"private":"text",']) {
    const changed=save('{'+extra+body.slice(1));
    assert.throws(()=>readPilot(path,changed));
  }
});

test('opt-in clock binds one interval to one revision and rejects clock jumps',()=>{
  const target={caseKey:'a'.repeat(64),revision:'b'.repeat(40)};
  assert.equal(timerSpan(target,4,'required',1,12001,12000).interval.person,4);
  for(const duration of [0,NaN,1,16000])assert.throws(()=>timerSpan(target,1,'required',1,12001,duration));
  assert.throws(()=>timerSpan(target,1,'rules',1,30000001,30000000));
});
function twice(row) {
  redo(row);
  const first=row.rounds[0];
  // Split the original return into two one-minute reviews.
  const next={...first,revision:'9'.repeat(40),fromMs:first.returnedAtMs-65000};
  first.returnedAtMs=next.fromMs-1;
  const last=row.intervals.at(-1);
  last.revision=next.revision;
  row.intervals.push({...last,revision:first.revision,fromMs:first.returnedAtMs-60000,toMs:first.returnedAtMs});
  row.rounds.splice(1,0,next);
}

test('measure only reviews on revision three and later, retain earlier effort and require mature controls',()=>{
  const data=ledger(),[b,a]=data.rows;
  twice(b); twice(a);
  a.intervals[0].fromMs+=30000;
  let r=pilotReport(data);
  assert.equal(r.baseline.reworkMinutes,2.5);
  assert.equal(r.baseline.afterTwoReturns.minutes,1.5);
  assert.equal(r.assisted.afterTwoReturns.minutes,1);
  assert.equal(r.afterTwoReturns.minutesSavedPerStart,.5);
  assert.equal(r.issues[1].afterSecondMs,60000);
  assert.equal(r.afterTwoReturns.decision,'REVIEW');
  assert.match(pilotText(r),/Repeat group day 30 · 0\/1/u);
  a.observedThroughMs=a.endedAtMs+30*day-1;
  r=pilotReport(data);
  assert.equal(r.assisted.afterTwoReturns.escapes7.observed,1);
  assert.equal(r.assisted.afterTwoReturns.escapes30.pending,1);
  assert.equal(r.afterTwoReturns.minutesSavedPerStart,null);
  assert.equal(r.afterTwoReturns.decision,'INCOMPLETE');
  a.observedThroughMs++;
  data.evidence=a.pilot.evidence='synthetic';
  assert.equal(pilotReport(data).afterTwoReturns.minutesSavedPerStart,null);
});

test('an increase in repeat-group defects cannot hide behind equal aggregate escape rates',()=>{
  for(const when of [7*day,7*day+1,30*day]) {
    const data=ledger();
    const [b,a]=data.rows;
    const other=structuredClone(data);
    twice(b);twice(a);
    a.intervals[0].fromMs+=30000;
    for(const [i,row] of other.rows.entries()) {
      const key=(i?'d':'e').repeat(64);
      row.caseKey=row.deliveryDigest=other.enrollment[i].caseKey=key;
      row.intervals[0].person+=10;
      if(i) Object.assign(row.pilot,{caseKey:key,deliveryDigest:key,recommendationDigest:key});
      data.rows.push(row);data.enrollment.push(other.enrollment[i]);
    }
    other.rows[0].defects.push(defect(other.rows[0],'3',when,'recurrence'));
    a.defects.push(defect(a,'4',when,'recurrence'));
    const r=pilotReport(data);
    assert.deepEqual(r.baseline.escapes30,r.assisted.escapes30);
    assert.deepEqual(r.risks,when===7*day?['REPEAT_MORE_ESCAPES_7','REPEAT_MORE_ESCAPES_30']:['REPEAT_MORE_ESCAPES_30']);
    assert.equal(r.decision,'HOLD');
    assert.equal(r.afterTwoReturns.minutesSavedPerStart,null);
    assert.equal(r.minutesSavedPerStart,null);
    a.knownMiss=true;
    assert.equal(pilotReport(data).afterTwoReturns.decision,'STOP');
  }
});

test('a missing repeat group cannot show savings and an issue waiting for a third revision stays enrolled',()=>{
  const data=ledger(),[b,a]=data.rows;
  twice(b);
  let r=pilotReport(data);
  assert.equal(r.decision,'HOLD');
  assert.equal(r.afterTwoReturns.minutesSavedPerStart,null);
  assert.deepEqual(r.risks,['REPEAT_FOLLOWUP_REQUIRED']);
  twice(a);
  Object.assign(a,{state:'open',endedAtMs:null,deliveryDigest:null,observedThroughMs:null,pilot:null});
  a.rounds.pop();
  a.intervals.shift();
  r=pilotReport(data);
  const g=r.assisted.afterTwoReturns;
  assert.equal(g.started,1);
  assert.equal(g.open,1);
  assert.equal(g.activeReviews,0);
  assert.equal(g.escapes7.affectedRate,null);
  assert.equal(r.afterTwoReturns.minutesSavedPerStart,null);
});
