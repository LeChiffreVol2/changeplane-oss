// Offline practice only. This script cannot ingest a real export or CI result.
// It prepares a fresh synthetic context for each invocation of the real CLI.
import { hash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { sourceExample } from '../../community/evidence-samples.js';
import { fingerprint } from '../../community/evidence.js';
import { boundedFile, captureSource, privateRoot, runImport } from '../../community/evidence-cli.js';
import { exportFixture } from './evidence-run.mjs';

const usage = `node examples/factory-retry/practice.mjs PRIVATE_FOLDER 1|2|3 [--ask-return | --record-return 1 | --last-return]
Use a new empty private practice folder outside Git. Return revisions 1 and 2 in order, then compare revision 3.
This creates synthetic exports, pins and local CI. Only --ask-return or --record-return can record a request.`;
function requireValid(ok) { if (!ok) throw new Error(); }
function present(path) {
  try { lstatSync(path); return true; } catch (e) { if (e.code !== 'ENOENT') throw e; return false; }
}

// Keep the baseline immutable. Fit only the candidate events into a two-second
// window starting after the previous request, without overriding the CLI clock.
async function sample(round, start) {
  const data = await sourceExample('P', round === 3 ? 'fixed' : 'duplicate', 71, 'practice', round - 1);
  const current = data.contract.periods[1], original = current.startMs;
  const shift = ms => start + Math.floor((ms - original) / 50);
  const move = range => {
    range.startMs = shift(range.startMs);
    range.endMs = shift(range.endMs);
  };
  move(current);
  const pin = await fingerprint(data.contract);
  for (const page of [...data.pages, ...data.ledger]) {
    page.contractHash = pin;
    if (!page.index) continue;
    move(page);
    for (const stream of page.streams ?? []) {
      for (const [field,key] of [['intents','createdMs'],['attempts','sentMs']]) {
        stream[field] = stream[field].split('\n').map(line => {
          if (!line) return line;
          const row = JSON.parse(line);
          row[key] = shift(row[key]);
          return JSON.stringify(row);
        }).join('\n');
      }
      for (const row of stream.observations) row.observedMs = shift(row.observedMs);
    }
  }
  return { data, pin };
}

async function practice(folder, revision, ...args) {
  requireValid(folder && ['1','2','3'].includes(revision));
  const round = Number(revision);
  if (args.at(-2) === '--format' && args.at(-1) === 'text') args.splice(-2);
  const read = args.length === 1 && args[0] === '--last-return';
  const write = args.length === 1 && args[0] === '--ask-return'
    || args.length === 2 && args[0] === '--record-return' && args[1] === '1';
  requireValid(!args.length || read || (round < 3 && write));
  const root = realpathSync(resolve(folder));
  privateRoot(root);
  for (let at = root;; at = dirname(at)) {
    requireValid(!present(join(at,'.git')));
    if (at === dirname(at)) break;
  }
  const marker = join(root,'synthetic-practice-v1');
  const history = join(root,'history');
  const dir = join(root,'sample-' + revision);
  const stamp = join(dir,'start');
  const source = join(dir,'source');
  if (read && !present(marker)) {
    console.error('No practice sample for this revision. Nothing was written. Start with revision 1 and --ask-return, then reopen its receipt.');
    process.exitCode = 2;
    return;
  }
  if (!present(marker)) {
    requireValid(!read && round === 1 && !readdirSync(root).length);
    writeFileSync(marker,'practice only\n',{flag:'wx',mode:0o600});
    mkdirSync(history,{mode:0o700});
  }
  requireValid(boundedFile(marker,32,false,true).toString() === 'practice only\n');
  privateRoot(history);
  const saved = readdirSync(history).filter(name => /^seal-\d{2}-[a-f0-9]{64}$/u.test(name)).length;
  if (read && !present(dir)) {
    requireValid(saved <= 2 && round > saved);
    const previous = saved ? ' Reopen revision '+saved+' with --last-return.' : '';
    const next = saved === 2 ? ' Run revision 3 without flags to compare the fix. It has no return receipt.'
      : ' To continue, use revision '+(saved+1)+' with --ask-return and enter 1.';
    console.error('No practice sample for this revision. Nothing was written.'+previous+next);
    process.exitCode = 2;
    return;
  }
  if (read && !saved) {
    console.error('No practice return was saved. Use revision 1 with --ask-return and enter 1 to practice requesting a fix.');
    process.exitCode = 2;
    return;
  }
  if (!read && saved < round - 1) {
    console.error('Complete practice revision '+(saved+1)+' with --ask-return before continuing to this sample.');
    process.exitCode = 2;
    return;
  }
  if (!present(dir)) {
    requireValid(!read && saved === round - 1);
    mkdirSync(dir,{mode:0o700});
    writeFileSync(stamp,String(Date.now()+10),{flag:'wx',mode:0o600});
  }
  privateRoot(dir);
  const start = Number(boundedFile(stamp,16,false,true).toString());
  requireValid(Number.isSafeInteger(start) && start > 0 && start <= Date.now()+10);
  const { data, pin } = await sample(round,start);
  const { delivery, periods } = data.contract;
  const task = delivery.tasks[0];
  await wait(Math.max(0, periods[1].endMs - Date.now()+1));
  if (!present(source)) {
    requireValid(!read);
    exportFixture(source,data);
  }
  const capture = captureSource(source);
  // A stored export is never allowed to substitute a different exercise.
  requireValid(await fingerprint(capture.input) === await fingerprint(data));
  capture.verify();
  const { policy, ...base } = JSON.parse(readFileSync(new URL('../community/satisfied.json',import.meta.url)));
  const { headSha, mergeCommitSha, pullRequest:number } = task;
  const snapshot = { ...base, baseSha:periods[0].revision, headSha, currentHeadSha:headSha,
    plannedPaths:base.files.map(f => f.path), checks:base.checks.map(c => ({...c,headSha})) };
  const ci = JSON.stringify({ version:1, observedMs:Date.now(), contractHash:pin,
    repositoryId:delivery.repositoryId, baseSha:delivery.baseSha, policySha:delivery.policySha, policy,
    pulls:[{ number, mergeCommitSha, ancestorOf:delivery.baseSha, snapshot }] });
  const ciPin = hash('sha256', ci);
  const file = join(dir,ciPin+'.json');
  writeFileSync(file,ci,{flag:'wx',mode:0o600});
  console.log('Synthetic practice only · Revision '+revision+' · No live CI or delivery evidence');
  console.log('Contract '+pin+'\nCI file sample-'+revision+'/'+ciPin+'.json · SHA-256 '+ciPin);
  const options = saved || write || read ? ['--return-store',history,...args] : [];
  await runImport([source,'--summary','--pin',pin,'--context',file,ciPin,...options],'text');
}
if (process.argv[2] === '--help') console.log(usage);
else try { await practice(...process.argv.slice(2)); }
catch {
  console.error('Practice unavailable. Check the private folder, revision order and original sample files. Preserve any existing history.\n'+usage);
  process.exitCode = 2;
}
