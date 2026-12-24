// A source generator and end-to-end exercise, independent of the browser.
import { writeFileSync,mkdirSync,rmSync,mkdtempSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { sourceExample } from '../../community/evidence-samples.js';
import { collectEvidence,displayEvidence } from '../../community/evidence.js';
import { callAssessmentTool } from '../../community/mcp.js';

const cli=fileURLToPath(new URL('../../bin/changeplane.js',import.meta.url));
export function exportFixture(dir,input) {
  mkdirSync(dir,{mode:0o700});
  const put=(name,x)=>writeFileSync(join(dir,name),typeof x==='string'?x:JSON.stringify(x),{flag:'wx',mode:0o600});
  const {contract,pages,ledger}=structuredClone(input);
  for(const [i,page] of pages.entries()) for(const [j,s] of page.streams.entries()) {
    for(const field of ['intents','attempts','observations']) if(s[field]!==null) {
      put(i+'-'+j+'-'+field+(field==='observations'?'.json':'.jsonl'),s[field]);
      s[field]='file';
    }
  }
  put('contract.json',contract);
  put('pages.json',pages);
  if(ledger!==null) put('ledger.json',ledger);
}

export async function exercise(root) {
  const out=join(root,'normalized');
  mkdirSync(out,{mode:0o700});
  const key=Buffer.alloc(32,33),file=join(root,'synthetic.bin');
  writeFileSync(file,key,{mode:0o600,flag:'wx'});
  const run=(args,exit)=>{
    const result=spawnSync(process.execPath,[cli,...args],{encoding:'utf8',env:{CHANGEPLANE_IMPORT_SECRET:file},timeout:12000});
    assert.equal(result.status,exit);
    const output=result.stdout+result.stderr;
    assert.doesNotMatch(output,/private-marker|job0|objectRef|synthetic-user|private\/tmp|Users\//u);
    return output;
  };
  const matrix=[];
  const scenarios={fixed:['NO_SIGNAL_OBSERVED',0],duplicate:['INVESTIGATE',1],missing:['INCOMPLETE',2],
    stale:['UNAVAILABLE',2],partial:['INCOMPLETE',2],partialBad:['INVESTIGATE',1],ack:['INCOMPLETE',2],zero:['INVESTIGATE',1]};
  for(const type of 'APCDT') for(const variant of ['fixed','duplicate','missing','stale',
    ...(type==='C'?['partial','partialBad']:type==='P'?['zero','ack']:[])]) {
    const [expected,exit]=scenarios[variant];
    const input=await sourceExample(type,variant);
    const rootPath=join(root,type+'-'+variant);
    exportFixture(rootPath,input);
    const args=['import-evidence',rootPath,'--export',out];
    const r=JSON.parse(run(args,exit));
    assert.equal(r.decision,expected);
    assert.ok(run([...args,'--format','text'],exit).includes(expected));
    if(expected!=='UNAVAILABLE') {
      const normalized=await collectEvidence(input,key);
      const {snapshot,...summary}=r;
      assert.deepEqual(summary,displayEvidence(normalized));
      const paths=['delivery','checks','before','after'].map(n=>join(out,snapshot.identity,n+'.json'));
      const config={CHANGEPLANE_ENABLE_OUTCOME:'1',CHANGEPLANE_REPOSITORY:input.contract.delivery.repository};
      paths.forEach((p,i)=>{config['CHANGEPLANE_OUTCOME_'+['DELIVERY','CHECKS','BEFORE','AFTER'][i]+'_FILE']=p;});
      assert.deepEqual(await callAssessmentTool('changeplane_outcome',{},config),normalized.report);
      await assert.rejects(callAssessmentTool('changeplane_outcome',{file:'other'},config));
      assert.deepEqual(JSON.parse(run(['outcome',...paths],exit)),normalized.report);
    }
    matrix.push({type,variant,expected,actual:r.decision,exit,coverage:r.coverage,signals:r.checks?.map(x=>x.signals),gaps:r.checks?.map(x=>x.gaps)});
  }
  const other=join(root,'other');
  exportFixture(other,await sourceExample('P','fixed',1,'secondary'));
  const primary=join(root,'P-fixed');
  const pair=JSON.parse(run(['import-evidence',primary,'--pair',other,'--export',out],0));
  assert.equal(pair.targets.length,2);
  assert.equal(JSON.parse(run(['local-verify',join(out,pair.snapshot.identity),pair.snapshot.pin],0)).selection.selected,'rules');
  assert.equal(JSON.parse(run(['import-evidence',primary,'--pair',primary],2)).decision,'UNAVAILABLE');
  return matrix;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.argv[2]==='--example') {
    const root=resolve(process.argv[3]);
    const input=await sourceExample();
    exportFixture(root,input);
    writeFileSync(join(root,'browser.json'),JSON.stringify(input),{flag:'wx',mode:0o600});
  } else {
    const root=mkdtempSync(join(tmpdir(),'cp-evidence-'));
    try {console.log(JSON.stringify(await exercise(root)));} finally {rmSync(root,{recursive:true,force:true});}
  }
}
