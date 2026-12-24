// Local synthetic qualification. Only the verifier sees the expected labels.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectOutcome } from '../../community/outcome.js';
import { effectLimits } from '../../community/effects.js';
import { callAssessmentTool } from '../../community/mcp.js';
import { readMonitor } from '../../community/monitor.js';
import { deliveryDigest } from '../../community/team.js';
import { CollectionError } from '../../community/transport.js';
import { binding, fixture, opaque, signedFixture, split, writeFiles } from './effect-fixtures.mjs';

const quiet = 'NO_SIGNAL_OBSERVED', flag = 'INVESTIGATE', gap = 'INCOMPLETE', invalid = 'UNAVAILABLE';
const duplicate = 'RESULT_LIMIT_EXCEEDED', zero = 'EXPECTED_RESULT_ABSENT', late = 'COMPLETION_DELAY_EXCEEDED';
const issues = { A: 'burst', P: 'duplicate', C: 'duplicate', D: 'rotate', T: 'duplicate' };
const stream = sample => sample.windows[0].streams[0];
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const command = fileURLToPath(new URL('../../bin/changeplane.js', import.meta.url));
const leak = /private-marker|@example\.invalid|PRIVATE KEY|raw-message|synthetic-user/u;
function privateRun(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'changeplane-effects-'));
  return Promise.resolve().then(() => fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function evaluate(inputs) {
  try { return inspectOutcome(...inputs); }
  catch (error) {
    if (!(error instanceof CollectionError)) throw error;
    return { decision: invalid, code: error.code };
  }
}

function outcomeRow(id, variant, expected, report) {
  const checks = (report.checks ?? report.latestChecks ?? []).map(c => ({
    task: c.task, criterion: c.criterion, pullRequest: c.pullRequest, headSha: c.headSha, mergeCommitSha: c.mergeCommitSha,
    measured: c.candidate.measured, violations: c.candidate.violations, signals: c.signals, gaps: c.gaps,
  }));
  return { id, variant, expected, actual: report.decision, ...(report.code ? { code: report.code } : {}),
    coverage: report.coverage ?? null, checks };
}

// A separate evaluation per focal intent, with enough background traffic
// to exercise the normal sample threshold. Each pair also tests a repair.
export function pairedTrials() {
  const rows = [];
  for (const [type, fault] of Object.entries(issues)) {
    let missed = 0, falseAlerts = 0, incomplete = 0;
    const trials = [];
    for (let i = 0; i < 20; i++) {
      const opts = { index: i, stream: type === 'C' ? i%4 : 0, seed: 100+i, children: 3 };
      const bad = evaluate(fixture(type, { ...opts, fault }));
      const fixed = evaluate(fixture(type, opts));
      const hit = bad.checks?.[opts.stream];
      if (bad.decision !== flag || hit?.candidate.violations !== 1
        || !hit.signals.includes(type === 'D' ? 'DELIVERY_ID_CHANGED' : duplicate)) missed++;
      if (fixed.decision === flag) falseAlerts++;
      if (fixed.decision !== quiet && fixed.decision !== flag) incomplete++;
      trials.push({ run: i + 1, expected: [flag, quiet], actual: [bad.decision, fixed.decision] });
    }
    rows.push({ type, normal: 20, faulty: 20, missed, falseAlerts, incomplete, trials });
  }
  return rows;
}

export function cases() {
  const rows = [];
  function run(id, variant, expected, opts = {}, edit, verify) {
    const inputs = fixture(id[0] === 'X' ? opts.type ?? 'P' : id[0], opts);
    edit?.(...inputs);
    const report = evaluate(inputs);
    rows.push(outcomeRow(id, variant, expected, report));
    assert.equal(report.decision, expected, id + '/' + variant);
    if (report.checks) {
      assert.equal(report.authority.acceptanceAuthorized, false);
      assert.equal(report.authority.guardPublished, false);
      assert.equal(report.authority.mergeAuthorized, false);
      assert.doesNotMatch(JSON.stringify(report), leak);
    }
    verify?.(report);
  }
  const signal = (index, code) => r => assert.deepEqual(r.checks[index].signals, [code]);
  const coverage = n => r => assert.deepEqual(r.coverage, { covered: n, total: 4 });
  for (const delay of [999, 1000]) run('A01', 'delay-'+delay, quiet, { delay }, null,
    r => assert.equal(r.checks[1].candidate.maximum, delay));
  for (const children of [3,35]) run('A02', 'children-'+children, flag, { fault: 'burst', children }, null, r => {
    signal(0, duplicate)(r);
    assert.equal(r.checks[0].candidate.maximum, children);
    assert.deepEqual(r.checks[1].signals, []);
  });
  for (const delay of [1001,28000]) run('A03', 'one-of-20-'+delay, flag, { delay }, null, r => {
    signal(1, late)(r);
    assert.equal(r.checks[1].candidate.violations, 1);
    assert.deepEqual(r.checks[0].signals, []);
  });
  for (const fault of ['no-callback','no-terminal']) run('A04', fault, gap, { fault }, null,
    r => assert.equal(r.coverage.covered, 1));
  run('A05', 'confirmed-zero', flag, { fault: 'zero' }, null, signal(0, zero));
  run('A06', 'negative-interval', invalid, { fault: 'reversed', delay: -1 });

  run('P01', 'four-attempts-one-result-repeated-receipt', quiet, { repeat: true }, null, r => {
    const observed = r.checks[0].candidate;
    assert.deepEqual([observed.attempts, observed.acknowledgements, observed.results], [80,20,20]);
  });
  run('P02', 'four-results-17s-one-ack', flag, { fault: 'duplicate' }, null, r => {
    assert.equal(r.checks[0].candidate.maximum, 4);
    signal(0,duplicate)(r);
  });
  run('P03', 'ack-only', gap, { fault: 'ack-only' });
  run('P04', 'accounts-and-occurrences', quiet, { multiple: true });
  run('P05', 'empty-destination', flag, { fault: 'zero' }, null, signal(0,zero));

  run('C01', 'all-replays-and-first-write-race', quiet, {}, null, coverage(4));
  for (let i = 0; i < 4; i++) run('C02', 'isolated-criterion-'+i, flag, { stream: i, fault: 'duplicate' }, null, r => {
    signal(i,duplicate)(r);
    assert.equal(r.checks.filter(c => c.signals.length).length, 1);
  });
  run('C03', 'one-pr-only', gap, { only: 1 }, null, coverage(1));
  run('C04', 'both-prs-channel-and-inbox', quiet, { multiple: true }, null, r => {
    coverage(4)(r);
    assert.equal(new Set(r.checks.map(c => c.headSha)).size, 2);
    assert.deepEqual(r.checks.map(c => c.pullRequest), [3,3,4,4]);
  });
  run('C05', 'replaced-head-new-delivery-old-results', invalid, {}, (d,p,b) => {
    d.tasks[1].headSha = 'a'.repeat(40);
    d.digest = deliveryDigest(d);
    p.deliveryDigest = d.digest;
    b.binding = binding(d,p,p.baseline);
  });
  run('C06', 'one-bug-three-gaps', flag, { fault: 'duplicate', only: 1 }, null, r => {
    coverage(1)(r);
    assert.equal(r.checks.filter(c => c.gaps.length).length, 3);
  });

  run('D01', 'same-event-same-id-new-event-new-id', quiet);
  run('D02', 'id-changed', flag, { fault: 'rotate' }, null, signal(0,'DELIVERY_ID_CHANGED'));
  run('D03', 'id-shared', flag, { fault: 'collision' }, null, r => {
    signal(0,'DELIVERY_ID_REUSED')(r);
    assert.equal(r.checks[0].candidate.violations, 2);
  });
  run('D04', 'unlinked-attempt', gap, { fault: 'unlinked' });
  run('D04', 'no-receiver-inventory', gap, { fault: 'ack-only' });
  run('D05', 'field-absent-at-receiver', flag, { fault: 'absent' }, null, signal(0,'DELIVERY_FIELD_ABSENT'));
  run('D06', 'tenant-and-endpoint-boundaries', quiet, { multiple: true });
  run('T01', 'send-sync-resync-upsert', quiet);
  run('T02', 'worker-race-and-restart', flag, { fault: 'duplicate' }, null, signal(0,duplicate));
  run('T03', 'tenant-account-and-distinct-message', quiet, { multiple: true });
  for (const fault of ['partial','pending']) run('T04', fault, gap, { fault });
  run('T05', 'absent-final-row', flag, { fault: 'zero' }, null, signal(0,zero));

  const original = evaluate(fixture('P'));
  for (const mode of ['reverse','shuffle','duplicate','retransmitted-window','restart']) run('X01', mode, quiet, {}, (_d,_p,_b,a) => {
    for (const side of ['intents','attempts','observations']) {
      const data = stream(a)[side].rows;
      if (mode === 'reverse') data.reverse();
      if (mode === 'shuffle') data.sort((x,y) => x.id.localeCompare(y.id));
      if (mode === 'duplicate') data.push(...structuredClone(data));
    }
    if (mode === 'restart') Object.assign(a, JSON.parse(JSON.stringify(a)));
    if (mode === 'retransmitted-window') a.windows.push(structuredClone(a.windows[0]));
  }, r => assert.deepEqual(r, original));
  run('X02', 'conflicting-event', invalid, {}, (_d,_p,_b,a) => {
    const rows = stream(a).observations.rows;
    rows.push({ ...rows[0], value: opaque('different',1) });
  });
  run('X03','drop',gap,{},(_d,_p,_b,a) => { a.windows[0].dropped = 1; });
  run('X03','open',gap,{},(_d,_p,_b,a) => { a.windows[0].closed = false; });
  run('X03','time-gap',gap,{},(_d,_p,_b,a) => { split(a); a.windows[1].startMs++; });
  run('X03','19-of-20',gap,{ count: 19 });
  run('X03','dropped-destination-row',gap,{},(_d,_p,_b,a) => { stream(a).observations.rows.shift(); });
  run('X03','missing-baseline-intents',gap,{},(_d,_p,b) => { stream(b).intents = null; });
  run('X04','one-confirmed-violation',flag,{ count: 1, fault: 'duplicate' },null,
    r => assert.ok(r.checks[0].gaps.includes('CANDIDATE_SAMPLES_MISSING')));
  run('X04','one-confirmed-absence',flag,{ count:1, fault:'zero' },null,signal(0,zero));
  for (const field of Object.keys(fixture('P')[3].binding)) run('X05',field,invalid,{},(_d,_p,_b,a) => {
    a.binding[field] = typeof a.binding[field] === 'string' ? 'other' : 999;
  });
  run('X05','foreign-scope',invalid,{},(_d,_p,_b,a) => { stream(a).attempts.rows[0].scope = opaque('other',1); });
  run('X05','old-period',invalid,{},(_d,_p,_b,a) => { a.windows[0].startMs--; });
  run('X05','changed-policy',invalid,{},(_d,p) => { p.checks[0].effect.limit++; });
  run('X05','mixed-merge',invalid,{},(d) => { d.tasks[0].mergeCommitSha = 'c'.repeat(40); });
  run('X05','mixed-baseline',invalid,{},(_d,_p,b,a) => { b.binding.revision = a.binding.revision; });
  run('X06','extra-field',invalid,{},(_d,_p,_b,a) => { stream(a).intents.rows[0].text = 'private-marker'; });
  run('X06','type',invalid,{},(_d,_p,_b,a) => { stream(a).attempts.rows[0].ack = 1; });
  run('X06','wrong-shape',invalid,{},(_d,_p,_b,a) => { stream(a).observations = []; });
  run('X06','25-windows',invalid,{},(_d,_p,_b,a) => { a.windows = Array(25).fill(a.windows[0]); });
  run('X06','10000-rows-boundary',quiet,{ type: 'D', count: 1250 });
  run('X06','10001-rows',invalid,{ type: 'D', count: 1250 },(_d,_p,_b,a) => {
    const list = stream(a).intents.rows;
    list.push(list[0]);
  });
  run('X07','one-result-per-adjacent-window',flag,{ fault: 'duplicate' },(_d,_p,_b,a) => {
    const data = stream(a).observations.rows;
    stream(a).observations.rows = data.filter(r => r.id !== data[1].id && r.id !== data[2].id);
    split(a);
  },signal(0,duplicate));
  for (const side of [0,1]) run('X08','half-'+side,gap,{},(_d,_p,_b,a) => {
    split(a);
    a.windows = [a.windows[side]];
  });
  return rows;
}

function cli(args, env = {}) {
  const child = spawnSync(process.execPath, [command, ...args], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, encoding: 'utf8', timeout: 15000,
  });
  assert.ifError(child.error);
  assert.doesNotMatch(child.stdout + child.stderr, leak);
  return { status: child.status, output: child.stdout || child.stderr };
}

export async function interfaces() {
  const rows = [];
  await privateRun(async dir => {
    for (const [opts, status, expected] of [[{},0,quiet],[{ only: 1 },2,gap],[{ fault:'duplicate' },1,flag]]) {
      const inputs = fixture('C', opts);
      const files = writeFiles(dir, inputs);
      const config = { CHANGEPLANE_ENABLE_OUTCOME: '1', CHANGEPLANE_REPOSITORY: inputs[0].repository };
      ['DELIVERY','CHECKS','BEFORE','AFTER'].forEach((key, i) => { config['CHANGEPLANE_OUTCOME_'+key+'_FILE'] = files[i]; });
      const json = cli(['outcome', ...files]);
      const text = cli(['outcome', ...files, '--format','text']);
      const report = JSON.parse(json.output);
      assert.equal(json.status,status);
      assert.equal(text.status,status);
      assert.equal(report.decision,expected);
      assert.ok(text.output.includes(opts.only ? '1/4' : '4/4'));
      assert.ok(text.output.includes(inputs[0].tasks[1].headSha));
      assert.deepEqual(await callAssessmentTool('changeplane_outcome',{},config),report);
      await assert.rejects(callAssessmentTool('changeplane_outcome',{ file:'other' },config));
      await assert.rejects(callAssessmentTool('changeplane_outcome',{}, { ...config, CHANGEPLANE_ENABLE_OUTCOME:'0' }));
      await assert.rejects(callAssessmentTool('changeplane_outcome',{}, { ...config, CHANGEPLANE_RUNTIME_TRUST_FILE:'invalid' }));
      for (const raw of Object.values(stream(inputs[3]).attempts.rows[0])) {
        if (typeof raw === 'string') assert.ok(!(json.output + text.output).includes(raw));
      }
    }
    const files = writeFiles(dir, fixture('P'));
    const firstRead = cli(['outcome', ...files]);
    assert.equal(firstRead.status,0);
    assert.deepEqual(cli(['outcome', ...files]), firstRead);
    rows.push(outcomeRow('X01','fresh-cli-process',quiet,JSON.parse(firstRead.output)));
    const exact = JSON.stringify(read(files[3])).padEnd(effectLimits.bytes);
    writeFileSync(files[3], exact);
    const atLimit = cli(['outcome', ...files]);
    assert.equal(atLimit.status,0);
    rows.push(outcomeRow('X06','file-4MiB-boundary',quiet,JSON.parse(atLimit.output)));
    writeFileSync(files[3], exact+' ');
    const over = cli(['outcome', ...files]);
    assert.equal(over.status,2);
    const report = JSON.parse(over.output);
    assert.equal(report.decision, invalid);
    rows.push(outcomeRow('X06','file-4MiB-plus-one',invalid,report));
    writeFileSync(files[3], 'private-marker');
    assert.equal(cli(['outcome',...files,'--format','text']).status,2);
  });

  for (const [type, fault] of [['P','duplicate'],['C',undefined]]) await privateRun(async dir => {
    const inputs = fixture(type,{ signed:true, fault, endMs:Date.now()-1000 });
    split(inputs[3]);
    const { directory, trustFile } = signedFixture(dir, inputs);
    const config = { CHANGEPLANE_ENABLE_MONITOR:'1', CHANGEPLANE_MONITOR_DIR:directory,
      CHANGEPLANE_REPOSITORY:inputs[0].repository, CHANGEPLANE_RUNTIME_TRUST_FILE:trustFile };
    const monitor = () => readMonitor(directory,inputs[0].repository,trustFile);
    const report = monitor();
    assert.equal(report.provenance.producerVerified,true);
    assert.equal(report.decision,fault ? flag : quiet);
    assert.deepEqual(await callAssessmentTool('changeplane_monitor',{},config),report);
    const env = { CHANGEPLANE_RUNTIME_TRUST_FILE:trustFile };
    for (const format of ['json','text']) {
      const result = cli(['monitor',directory,'--format',format],env);
      assert.equal(result.status, fault ? 1 : 0);
      if (format === 'json') assert.deepEqual(JSON.parse(result.output), report);
      else assert.match(result.output, /Criteria covered/u);
    }
    assert.equal(cli(['monitor',directory]).status,2);
    assert.throws(() => inspectOutcome(...inputs), { code: 'RUNTIME_SIGNATURE_INVALID' });
    rows.push(outcomeRow(fault ? 'X07' : 'C04','signed-monitor',fault ? flag : quiet, report));
    const file = join(directory,'2.json');
    writeFileSync(file,JSON.stringify(read(file))+' ');
    assert.throws(monitor, { code: 'EVIDENCE_CHANGED' });
    const rejected = cli(['monitor',directory],env);
    assert.equal(rejected.status,2);
    rows.push(outcomeRow('X05','signed-'+type+'-bytes',invalid,JSON.parse(rejected.output)));
    const manifest = join(directory,'deployment.json');
    const tampered = read(manifest);
    tampered.signature = 'private-marker';
    writeFileSync(manifest,JSON.stringify(tampered));
    assert.throws(monitor, { code: 'RUNTIME_SIGNATURE_INVALID' });
    await assert.rejects(callAssessmentTool('changeplane_monitor',{},config), { code:'RUNTIME_SIGNATURE_INVALID' });
    const refused = cli(['monitor',directory],env);
    assert.equal(refused.status,2);
    rows.push(outcomeRow('X05','signed-'+type+'-signature',invalid,JSON.parse(refused.output)));
  });
  return rows;
}

export async function exercise() {
  const matrix = [...cases(), ...await interfaces()];
  const pairs = pairedTrials();
  const large = fixture('D', { count: 1250 });
  const start = performance.now();
  const result = evaluate(large);
  const benchmark = { rows:10000, bytes: Buffer.byteLength(JSON.stringify(large[3])),
    elapsedMs: Math.round((performance.now()-start)*100)/100, processPeakKiB: process.resourceUsage().maxRSS };
  assert.equal(result.decision,quiet);
  const ids = [...new Set(matrix.map(item => item.id))].sort();
  const scores = { missed:0, falseAlerts:0, incomplete:0, insufficientReportedClean:0 };
  for (const pair of pairs) for (const key of ['missed','falseAlerts','incomplete']) scores[key] += pair[key];
  for (const item of matrix) {
    assert.equal(item.expected,item.actual);
    if ([gap, invalid].includes(item.expected) && item.actual === quiet) scores.insufficientReportedClean++;
  }
  assert.equal(ids.length,36);
  assert.ok(Object.values(scores).every(n => n===0));
  return { kind:'changeplane.synthetic-effects', evidence:'synthetic', ids:ids.length, scenarios:matrix.length,
    focalJobs:pairs.reduce((n,p) => n+p.normal+p.faulty,0), scores, benchmark, pairs, matrix };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv.length,2);
    console.log(JSON.stringify(await exercise(),null,2));
  } catch (error) {
    console.error('Synthetic effects exercise failed.', error instanceof CollectionError ? error.code : 'Check the local assertions.');
    process.exitCode = 2;
  }
}
