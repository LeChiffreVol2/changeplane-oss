import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, symlinkSync, rmSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { checkLocal } from './check-local.js';
import { verifyLocalRefs } from './impact-git.js';

const cli = resolve('bin/changeplane.js');
const script = resolve('examples/factory-retry/practice.mjs');
const env = { TMPDIR:tmpdir(), PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file' };
const run = (cwd, ...args) => spawnSync(process.execPath, args, { cwd, env, encoding:'utf8', timeout:15000 });
function temp(t) {
  const root = mkdtempSync(join(tmpdir(),'offline review '));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
const required = { name:'Unit tests', appSlug:'github-actions', workflowPath:'.github/workflows/ci.yml' };
const policy = { protectedPaths:{requireApproval:[],block:['private/**']}, evidence:{requiredChecks:[required],protectedPaths:['contracts/**']} };
function repo(t, config=policy) {
  const root=temp(t), cwd=join(root,'my project'), ciFile=join(root,'result.json');
  mkdirSync(cwd);
  const git = (...args)=>execFileSync('git',['-c','user.name=Example','-c','user.email=dev@example.invalid',
    '-c','commit.gpgSign=false','-c','core.hooksPath='+join(root,'unused'), ...args],{cwd,env,encoding:'utf8'}).trim();
  const write = (path,value)=>{mkdirSync(dirname(join(cwd,path)),{recursive:true});writeFileSync(join(cwd,path),value);};
  function commit() {
    git('add','-A');git('commit','-qm','synthetic local change');return git('rev-parse','HEAD');
  }
  git('init','-qb','main');
  if(config) write('.changeplane.json',typeof config==='string'?config:JSON.stringify(config));
  write('src/cart.js','export const price = 0;');
  write('tests/cart.test.js',"import {price} from '../src/cart.js'");
  const baseSha = commit();
  git('switch','-qc','topic');
  write('src/cart.js','export const price = 1;');
  const headSha = commit();
  function exportCI(changes={}, job={}) {
    const packet = {baseSha,headSha,observedMs:Date.now(),plannedPaths:['src/cart.js'],
      checks:[{name:required.name,source:required.appSlug,workflowPath:required.workflowPath,headSha,status:'completed',conclusion:'success',...job}],...changes};
    writeFileSync(ciFile,JSON.stringify(packet));
    return packet;
  }
  return { root,cwd,ciFile,git,baseSha,headSha,commit,write,exportCI,check:(...args)=>run(root,cli,'check-local',cwd,...args) };
}

test('first branch review is useful without CI, stays offline and compares the next commit from a fresh process', t=>{
  const f=repo(t,null);
  const first=f.check('--format','text');
  assert.equal(first.status,1,first.stderr);
  assert.match(first.stdout,/NO_REPOSITORY_POLICY/);
  assert.match(first.stdout,/tests\/cart.test.js/);
  f.write('src/cart.js','export const price = 2;');
  const head=f.commit();
  f.write('scratch.txt','uncommitted');
  const before=f.git('status','--porcelain');
  const again=f.check('--since',f.headSha);
  const report=JSON.parse(again.stdout);
  assert.equal(report.binding.headSha,head);
  assert.deepEqual(report.previous,{headSha:f.headSha,changes:[{path:'src/cart.js',status:'M'}]});
  assert.equal(report.authority.acceptanceAuthorized,false);
  assert.equal(report.authority.mergeAuthorized,false);
  assert.equal(f.git('status','--porcelain'),before);
  assert.equal(f.check('--since',f.baseSha).status,2);
  assert.equal(f.check('--since','HEAD').status,2);
  assert.match(f.check('--since',f.headSha.slice(0,7),'--format','text').stderr,/40-character/);
  for(const folder of [f.root,join(f.root,'absent')]) {
    const bad=run(f.root,cli,'check-local',folder,'--format','text');
    assert.equal(bad.status,2);
    assert.match(bad.stderr,/Pass your project directory/);
  }
  const text=f.check('--since',f.headSha,'--format','text').stdout;
  assert.match(text,/1 changed path\n/);
  f.exportCI();
  assert.equal(JSON.parse(f.check('--ci',f.ciFile).stderr).code,'LOCAL_POLICY_MISSING');
});

test('fresh CI joins the Git diff with the accepted plan, never from the topic branch', t=>{
  const f=repo(t);
  const packet=f.exportCI();
  const report=checkLocal(f);
  assert.equal(report.decision,'EVIDENCE_SATISFIED');
  assert.equal(report.authority.authenticated,false);
  assert.equal(f.check('--ci',f.ciFile).status,0);
  const title=f.check('--ci',f.ciFile,'--format','text').stdout.split('\n')[0];
  assert.match(title,/CI origin and latest attempt unverified.*Impact coverage incomplete/);
  f.exportCI({plannedPaths:['src/else.js']});
  assert.ok(checkLocal(f).reasons.includes('OUTSIDE_PLANNED_SCOPE'));
  f.exportCI({checks:[packet.checks[0],packet.checks[0]]});
  assert.equal(checkLocal(f).decision,'BLOCKED');
  for (const change of [{source:'untrusted'},{workflowPath:'.github/workflows/other.yml'},{conclusion:'failure'}]) {
    f.exportCI({},change);
    assert.equal(checkLocal(f).decision,'REVIEW_REQUIRED');
  }
  f.exportCI({}, {headSha:f.baseSha});
  const stale=f.check('--ci',f.ciFile,'--format','text');
  assert.equal(stale.status,1);
  assert.ok(stale.stdout.includes('Unit tests · '+f.baseSha));
  assert.match(stale.stdout,/STALE_CHECK/);
  f.write('.changeplane.json','{}');
  f.write('package.json','{}');
  f.write('contracts/current','edit');
  const next=f.commit();
  assert.throws(()=>verifyLocalRefs({cwd:f.cwd},report.binding),/EVIDENCE_CHANGED/);
  assert.equal(JSON.parse(f.check('--ci',f.ciFile).stderr).code,'LOCAL_REVISION_CHANGED');
  f.exportCI({headSha:next,plannedPaths:['.changeplane.json','src/cart.js','contracts/**','package.json']},{headSha:next});
  const guarded=checkLocal({...f,since:f.headSha});
  assert.equal(guarded.decision,'REVIEW_REQUIRED');
  assert.equal(guarded.protectedFiles.length,3);
  assert.equal(guarded.files.length,4);
  assert.equal(guarded.previous.changes.length,3);
});

test('prior reviews never hide protected changes, deleted paths or renames',t=>{
  const f=repo(t);
  renameSync(join(f.cwd,'tests/cart.test.js'),join(f.cwd,'src/moved.js'));
  const prior=f.commit();
  f.write('src/cart.js','export const price = 3;');
  const head=f.commit();
  f.exportCI({headSha:head,plannedPaths:['src/**','tests/**']},{headSha:head});
  const report=checkLocal({...f,since:prior});
  assert.equal(report.previous.changes.length,1);
  assert.equal(report.decision,'REVIEW_REQUIRED');
  assert.ok(report.protectedFiles.some(row=>row.path==='tests/cart.test.js'));
  f.write('private/key.txt','synthetic');f.commit();
  assert.equal(checkLocal({cwd:f.cwd}).decision,'BLOCKED');
});

test('unavailable input never rewrites a policy or attributes a stale result to the new branch',t=>{
  const f=repo(t);
  for(const bad of [{observedMs:Date.now()-301000},{observedMs:Date.now()+100000},{baseSha:f.headSha},
    {files:[]},{policy},{plannedPaths:[]},{checks:'untrusted marker'}]) {
    f.exportCI(bad);
    const result=f.check('--ci',f.ciFile);
    assert.equal(result.status,2);
    assert.doesNotMatch(result.stderr,/untrusted marker/);
    assert.equal(result.stdout,'');
  }
  const packet=f.exportCI();
  writeFileSync(f.ciFile,'{"checks":[],'+JSON.stringify(packet).slice(1));
  assert.throws(()=>checkLocal(f),/LOCAL_CI_INVALID/);
  if(process.platform!=='win32'){
    const link=join(f.root,'link');symlinkSync(f.ciFile,link);
    f.exportCI();assert.throws(()=>checkLocal({...f,ciFile:link}),/LOCAL_CI_INVALID/);
  }
  assert.equal(f.check('--since',f.headSha,'--since',f.headSha).status,2);
  assert.equal(f.check('--ci').status,2);
  assert.equal(f.check('--format','compact').status,2);
  f.git('switch','-q','main');
  assert.equal(JSON.parse(f.check().stderr).code,'IMPACT_EMPTY_DIFF');
  const duplicate=repo(t,'{"evidence":{},'+JSON.stringify(policy).slice(1));
  assert.equal(JSON.parse(duplicate.check().stderr).code,'IMPACT_CONFIG_INVALID');
});

test('snapshot replay points to Git inspection and identifies ignored checks',t=>{
  const f=repo(t);
  const packet=f.exportCI({}, {headSha:f.baseSha});
  const call=(...args)=>run(f.root,cli,'evaluate',...args);
  assert.match(call('--help').stdout,/check-local/);
  assert.match(call('.','--format','text').stderr,/check-local/);
  const snapshot={...packet,schemaVersion:1,currentHeadSha:f.headSha,policy,files:[{path:'src/cart.js'}]};
  writeFileSync(f.ciFile,JSON.stringify(snapshot));
  const text=call(f.ciFile,'--format','text');
  assert.equal(text.status,1);
  assert.match(text.stdout,/Offline replay only/);
  assert.ok(text.stdout.includes('Unit tests · '+f.baseSha));
  assert.match(text.stdout,/EVIDENCE_MISSING · check:Unit tests/);
});

test('practice with fresh processes records two synthetic requests, reads receipts and rechecks the correction', {skip:process.platform==='win32'},t=>{
  const root=temp(t);
  const call=(i,...args)=>run(tmpdir(),script,root,String(i),...args);
  assert.equal(call(2).status,2);
  const empty=call(1,'--last-return');
  assert.equal(empty.status,2);
  assert.match(empty.stderr,/No practice sample/);
  assert.deepEqual(readdirSync(root),[]);
  for (const i of [1,2]) {
    const first=call(i);
    assert.equal(first.status,1,first.stderr);
    assert.match(first.stdout,/Intents 22 · Attempts 25 · Acknowledged 22 · Results 23/);
    if (i===1) assert.match(call(1,'--last-return').stderr,/No practice return/);
    const item=call(i,'--record-return','1','--format','text');
    assert.match(item.stdout,/recorded/);
    assert.match(call(i,'--record-return','1').stdout,/No new round/);
    assert.match(call(i,'--last-return').stdout,/on file/);
    const early=call(i+1,'--last-return','--format','text');
    assert.equal(early.status,2);
    assert.ok(early.stderr.includes('Reopen revision '+i+' with --last-return'));
    assert.match(early.stderr,i===1 ? /revision 2 with --ask-return/ : /revision 3 without flags/);
    assert.ok(!readdirSync(root).includes('sample-'+(i+1)));
  }
  assert.match(call(1,'--last-return').stderr,/RETURN_REVISION_MISMATCH/);
  const result=call(3);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/2 prior returns/);
  assert.match(result.stdout,/Results 22/);
  assert.match(result.stdout,/Check again/);
  assert.equal(readdirSync(join(root,'history')).length,4);
  writeFileSync(join(root,'sample-3/source/ledger.json'),'[]');
  assert.equal(call(3).status,2);
});
