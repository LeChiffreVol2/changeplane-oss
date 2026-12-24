// Local synthetic qualification from a reviewed checkout or verified OSS bundle.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync,existsSync,readFileSync,writeFileSync,mkdtempSync,rmSync,readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve,join } from 'node:path';
import { tmpdir } from 'node:os';
import { digest } from '../../community/local-advisor.js';
import { exercise as rawExercise } from './evidence-run.mjs';
import { exercise as previousExercise } from './effect-exercise.mjs';
import { compareSources } from './source-comparison.mjs';
import { meter } from './local-meter.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
function revision(){
  if(existsSync(join(root,'.git'))){
    const git=(...args)=>execFileSync('git',args,{encoding:'utf8',cwd:root}).trim();
    git('diff','--quiet','HEAD','--','open-source','community','examples/factory-retry','bin','src/lib');
    return git('rev-parse','HEAD');
  }
  const {commit,files}=JSON.parse(readFileSync(join(root,'SOURCE.json')));
  for(const [name,expected] of Object.entries(files)){
    assert.ok(!name.startsWith('/')&&!name.split('/').includes('..'));
    assert.equal(digest(readFileSync(join(root,name))),expected);
  }
  return commit;
}
assert.equal(process.argv.length,3,'Supply one new output directory');
const folder=resolve(process.argv[2]),sha=revision();
assert.match(sha,/^[0-9a-f]{40}$/u);
process.umask(0o077);
mkdirSync(folder,{mode:0o700});
const write=(name,value)=>writeFileSync(join(folder,name),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',
  {mode:0o600,flag:'wx',flush:true});
const scratch=mkdtempSync(join(tmpdir(),'cp-source-'));
const probe=meter(true);
try {
  const tests=execFileSync(process.execPath,['--test','--test-reporter=tap','community/evidence.test.js','community/offline-review.test.js'],
    {cwd:root,encoding:'utf8',timeout:120000,env:{PATH:process.env.PATH,HOME:scratch,TMPDIR:scratch}});
  assert.match(tests,/# fail 0/u);
  write('checks.tap',tests);
  const sources=await rawExercise(scratch);
  write('sources.json',sources);
  const previous=await previousExercise();
  write('effects.json',previous);
  const comparison=await compareSources(sha,folder);
  write('comparison.json',comparison);
  write('comparison.csv',['id,type,variant,phase,arm,round,setupMs,conversionMs,ms,cpuMs,expected,actual,expectedCount,actualCount,total,match,error',
    ...comparison.results.map(r=>[r.id,r.type,r.variant,r.phase,r.arm,r.round,r.setupMs,r.conversionMs,r.ms,r.cpuMs,
      r.expected.decision,r.actual.decision,r.expected.covered,r.actual.covered,r.expected.total,r.match,r.error].join(','))].join('\n')+'\n');
  const summary={sha,mode:'synthetic',node:process.version,sourceCases:sources.length,priorIds:previous.ids,
    comparisonCases:new Set(comparison.results.map(r=>r.id)).size,rows:comparison.results.length,
    driverNetworkAttempts:probe.events.length,guard:'advisory only',live:'NOT_RUN'};
  write('summary.json',summary);
  write('SHA256SUMS',readdirSync(folder).sort().map(name=>digest(readFileSync(join(folder,name)))+'  '+name+'\n').join(''));
  console.log(JSON.stringify(summary));
  assert.equal(probe.events.length,0);
  assert.ok(summary.comparisonCases>=30);
  assert.ok(comparison.results.every(r=>!r.error&&r.ms<=5000&&(r.arm!=='C'||r.match)));
} finally {rmSync(scratch,{force:true,recursive:true});}
