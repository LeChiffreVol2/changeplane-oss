import { effortReport,readPinnedPilot,timeReview } from './review-effort.js';
import { digest, exact, positive } from './factory-proof.js';
import { readBoundedJson } from './rollout.js';
import { CollectionError } from './transport.js';

const categories = ['required', 'followUp', 'exceptions', 'rules'];
const incidents = ['wrongRevision', 'authorityViolation', 'knownMiss'];
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000;
function requireValid(ok) {
  if (!ok) throw new CollectionError('INPUT_INVALID');
}

// Manual, private records. One issue per row, including every unfinished issue.
// Follow-up windows count only completed observations. Unknown is never zero.
function summarize(rows) {
  const started = rows.length;
  const total = key => rows.reduce((sum, row) => sum + row[key], 0);
  const minutes = Object.fromEntries(categories.map(key => [key, total(key)]));
  const average = n => started ? n / started : null;
  const window = key => {
    const observed = rows.filter(r => r[key] !== null).length;
    const recurrences = rows.filter(r => r[key] === true).length;
    return { observed, recurrences, rate: observed ? recurrences / observed : null };
  };
  return { started, open: rows.filter(r => r.state === 'open').length,
    delivered: rows.filter(r => r.state === 'delivered').length,
    cancelled: rows.filter(r => r.state === 'cancelled').length,
    minutes, minutesPerStart: average(Object.values(minutes).reduce((a, b) => a + b, 0)),
    touchesPerStart: average(total('touches')), noFollowUp: rows.filter(r => r.followUp === 0).length,
    recurrence7: window('day7'), recurrence30: window('day30'),
    incidents: Object.fromEntries(incidents.map(key => [key, rows.filter(r => r[key]).length])) };
}

export function pilotReport(data) {
  if (data?.schemaVersion === 3) return effortReport(data,timedPilot);
  if (data?.schemaVersion === 2) return timedPilot(data);
  requireValid(exact(data, ['schemaVersion', 'evidence', 'coverageComplete', 'rows']) && data.schemaVersion === 1
    && ['synthetic', 'operator_attested'].includes(data.evidence) && typeof data.coverageComplete === 'boolean'
    && Array.isArray(data.rows) && data.rows.length <= 5000);
  const seen = new Set();
  for (const r of data.rows) {
    requireValid(exact(r, ['id', 'group', 'state', 'touches', ...categories, 'day7', 'day30', ...incidents])
      && count(r.id) && r.id > 0 && !seen.has(r.id)
      && ['baseline', 'assisted'].includes(r.group) && ['open', 'delivered', 'cancelled'].includes(r.state)
      && count(r.touches) && categories.every(key => count(r[key]))
      && (r.touches > 0 || categories.every(k => r[k] === 0))
      && incidents.every(k => typeof r[k] === 'boolean')
      && [r.day7, r.day30].every(v => v === null || (r.state === 'delivered' && typeof v === 'boolean'))
      && (r.day30 === null || (r.day7 !== null && (!r.day7 || r.day30))));
    seen.add(r.id);
  }
  return compare(data, data.rows, 0);
}

// Count actual person-time, including open or cancelled work. A follow-up
// window requires explicit observation through its end, even after day 30.
function timedPilot(data,now=Date.now()) {
  requireValid(exact(data, ['schemaVersion', 'evidence', 'coverageComplete', 'rows'])
    && ['synthetic', 'operator_attested'].includes(data.evidence) && typeof data.coverageComplete === 'boolean'
    && Array.isArray(data.rows) && data.rows.length <= 5000);
  const day = 86_400_000;
  const cases = new Set(), intervals = new Map(), recommendations = new Set();
  let missing = 0;
  const rows = data.rows.map(row => {
    requireValid(exact(row, ['caseKey', 'group', 'state', 'startedAtMs', 'endedAtMs', 'deliveryDigest',
      'pilot', 'intervals', 'observedThroughMs', 'recurrences', ...incidents])
      && digest(row.caseKey) && !cases.has(row.caseKey) && ['baseline', 'assisted'].includes(row.group)
      && ['open', 'delivered', 'cancelled'].includes(row.state) && incidents.every(k => typeof row[k] === 'boolean')
      && positive(row.startedAtMs) && row.startedAtMs <= now && (row.state === 'open' ? row.endedAtMs === null
        : positive(row.endedAtMs) && row.endedAtMs > row.startedAtMs && row.endedAtMs <= now)
      && Array.isArray(row.intervals) && Array.isArray(row.recurrences));
    cases.add(row.caseKey);
    const delivered = row.state === 'delivered';
    const through = row.observedThroughMs;
    requireValid((delivered ? digest(row.deliveryDigest) : row.deliveryDigest === null)
      && (through === null || delivered && positive(through) && through >= row.endedAtMs && through <= now));
    const recommendation = row.pilot;
    if (recommendation === null) {
      if (row.group === 'assisted') missing++;
    } else {
      requireValid(row.group === 'assisted' && exact(recommendation,
        ['caseKey', 'evidence', 'recommendedAtMs', 'recommendationDigest', 'deliveryDigest'])
        && row.caseKey === recommendation.caseKey && recommendation.evidence === data.evidence
        && digest(recommendation.recommendationDigest) && !recommendations.has(recommendation.recommendationDigest)
        && positive(recommendation.recommendedAtMs) && recommendation.recommendedAtMs >= row.startedAtMs
        && recommendation.recommendedAtMs < (row.endedAtMs ?? now + 1)
        && (recommendation.deliveryDigest === null || digest(recommendation.deliveryDigest)
          && (!delivered || recommendation.deliveryDigest === row.deliveryDigest)));
      recommendations.add(recommendation.recommendationDigest);
    }
    const totals = Object.fromEntries(categories.map(key => [key, 0]));
    for (const interval of row.intervals) {
      const { person, category, fromMs, toMs } = interval;
      requireValid(exact(interval, ['person', 'category', 'fromMs', 'toMs']) && positive(person)
        && categories.includes(category) && positive(fromMs) && positive(toMs) && fromMs >= row.startedAtMs
        && toMs > fromMs && toMs <= (row.endedAtMs ?? now));
      if (!intervals.has(person)) intervals.set(person, []);
      intervals.get(person).push(interval);
      totals[category] += (toMs - fromMs) / 60_000;
    }
    requireValid(!delivered || totals.required > 0);
    const times = new Set();
    for (const event of row.recurrences) {
      requireValid(exact(event, ['atMs', 'deliveryDigest']) && through !== null && event.deliveryDigest === row.deliveryDigest
        && positive(event.atMs) && event.atMs > row.endedAtMs && event.atMs <= through && !times.has(event.atMs));
      times.add(event.atMs);
    }
    const window = days => through === null || through < row.endedAtMs + day * days
      ? null : [...times].some(at => at <= row.endedAtMs + day * days);
    return { group: row.group, state: row.state, ...totals, touches: row.intervals.length, day7: window(7), day30: window(30),
      ...Object.fromEntries(incidents.map(k => [k, row[k]])) };
  });
  for (const spans of intervals.values()) {
    spans.sort((a, b) => a.fromMs - b.fromMs);
    requireValid(spans.every((item, index) => !index || spans[index - 1].toMs <= item.fromMs));
  }
  return { ...compare(data, rows, missing), missingRecommendations: missing };
}

function compare(data, rows, missing) {
  const baseline = summarize(rows.filter(r => r.group === 'baseline'));
  const assisted = summarize(rows.filter(r => r.group === 'assisted'));
  const stop = rows.some(r => incidents.some(k => r[k]));
  const complete = !missing && data.coverageComplete && [baseline, assisted].every(group =>
    group.delivered > 0 && group.open === 0 && group.recurrence30.observed === group.delivered);
  const decision = stop ? 'STOP' : data.evidence === 'synthetic' ? 'EXERCISE' : complete ? 'REVIEW' : 'INCOMPLETE';
  const comparable = decision === 'REVIEW';
  return { kind: 'changeplane.verification-pilot', schemaVersion: data.schemaVersion, evidence: data.evidence, decision,
    coverageComplete: data.coverageComplete, baseline, assisted,
    minutesSavedPerStart: comparable ? baseline.minutesPerStart - assisted.minutesPerStart : null,
    nextAction: {
      STOP: 'Keep human review in place. Investigate each wrong revision, authority violation or known missed fault.',
      EXERCISE: 'Use a separate private file for actual observations.',
      INCOMPLETE: 'Include all starts in both cohorts and complete the follow-up windows.',
      REVIEW: 'Compare case mix, completion, cancellations, recurrences and sample sizes before changing the process.',
    }[decision],
    limitation: 'Descriptive operator records only. No causal claim, automated approval or release decision.' };
}

export function readPilot(path,pin) {
  if (pin===undefined) {
    const data=readBoundedJson(path, { noFollow: true });
    requireValid(data?.schemaVersion!==3);
    return pilotReport(data);
  }
  const report=pilotReport(readPinnedPilot(path,pin));
  readPinnedPilot(path,pin);
  return report;
}

export function pilotTimer(args) {
  return timeReview(args,(path,pin)=>{
    const data=readPinnedPilot(path,pin);
    pilotReport(data);
    return data;
  });
}

export function pilotText(report) {
  const format = v => v === null ? 'unknown' : v.toFixed(1);
  const lines = [`Verification pilot · ${report.decision} · ${report.evidence}`];
  if (report.missingRecommendations) lines.push('Missing prospective recommendations · ' + report.missingRecommendations);
  for (const key of ['baseline', 'assisted']) {
    const g = report[key];
    const recurred = w => w.observed ? `${w.recurrences}/${w.observed}` : 'unknown';
    lines.push(`${key} · ${g.started} started · ${g.delivered} delivered · ${g.open} open · ${g.cancelled} cancelled`,
      `  Per start: ${format(g.minutesPerStart)} human minutes · ${format(g.touchesPerStart)} touches`,
      `  Recurrences: 7 days ${recurred(g.recurrence7)} · 30 days ${recurred(g.recurrence30)}`,
      `  Wrong revision ${g.incidents.wrongRevision} · authority violations ${g.incidents.authorityViolation} · known misses ${g.incidents.knownMiss}`);
    if (report.schemaVersion===3) {
      const x=g.minutesPerIssue;
      lines.push('  Minutes per issue · p50 '+format(x.p50)+' · p95 '+format(x.p95),
        '  Returned '+g.returnedIssues+'/'+g.started+' · '+g.returns+' rounds · '+g.repeatReturns+
        ' returned twice or more · '+format(g.reworkMinutes)+' review minutes after return');
      const repeat=g.afterTwoReturns;
      lines.push('  After the second return · '+repeat.started+' issues · '+repeat.delivered+' delivered · '+
        format(repeat.minutesPerStart)+' minutes per start · '+repeat.furtherReturns+' further returns');
      for(const days of [7,30]) {
        const subset=repeat['escapes'+days];
        lines.push('  Repeat group day '+days+' · '+(subset.observed?subset.affected+'/'+subset.observed+' affected':'unknown')+
          ' · '+subset.pending+' windows pending');
        const w=g['escapes'+days];
        lines.push('  Escapes through day '+days+' · '+(w.observed?w.affected+'/'+w.observed+' issues · '+
          w.incidents+' defects':'unknown')+' · '+w.pending+' windows pending');
      }
    }
  }
  if (report.afterTwoReturns) lines.push('After the second return · '+report.afterTwoReturns.decision+
    ' · Minutes saved per start '+format(report.afterTwoReturns.minutesSavedPerStart));
  if (report.risks?.length) lines.push(report.risks.join(' · '));
  return [...lines, report.nextAction, report.limitation].join('\n') + '\n';
}
