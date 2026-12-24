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
