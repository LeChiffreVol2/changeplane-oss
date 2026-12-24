import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { install } from '../bin/install.mjs';

test('installer pins successful main CI without npm, remotes, hooks or inherited Git settings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'changeplane-install-test-')), source = join(root, 'source'); mkdirSync(source);
  const git = args => execFileSync('git', ['-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { encoding: 'utf8' }).trim();
  try {
    git(['init', '-q']);
    for (const path of ['bin/changeplane.js', 'community/pipeline.js', 'community/session.js', 'community/review-decisions.js', 'skills/changeplane/SKILL.md']) {
      mkdirSync(dirname(join(source, path)), { recursive: true }); writeFileSync(join(source, path), 'synthetic fixture\n');
    }
    git(['add', '.']); git(['commit', '-q', '-m', 'Fixture']); const revision = git(['rev-parse', 'HEAD']);
    const run = { id: 10, run_attempt: 1, head_sha: revision, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success',
      path: '.github/workflows/ci.yml', repository: { full_name: 'LeChiffreVol2/changeplane' }, head_repository: { full_name: 'LeChiffreVol2/changeplane' } };
    const main={ref:'refs/heads/main',object:{type:'commit',sha:revision}};
    const reader=(confirmed=run,tip=main)=>async path=>path.includes('?')?{workflow_runs:[run]}:
      path==='/git/ref/heads/main'?tip:confirmed;
    const options = { source, readMetadata: reader(),
      executeGit: (command, args, options) => {
        assert.equal(options.env.GH_TOKEN, undefined); assert.equal(options.env.GIT_DIR, undefined);
        // Test-local transport only. The public CLI never permits file fetches.
        return execFileSync(command, args.map(arg => arg === 'protocol.file.allow=never' ? 'protocol.file.allow=always' : arg), options);
      } };
    const destination = join(root, 'installed'), result = await install(destination, options);
    assert.equal(result.sourceRevision, revision);
    assert.equal(result.matchesMain,true);
    assert.ok(!result.detectedCapabilities.includes('import-evidence'));
    const newer={...main,object:{type:'commit',sha:'f'.repeat(40)}};
    const old=await install(join(root,'old runtime'),{...options,readMetadata:reader(run,newer)});
    assert.equal(old.matchesMain,false);
    assert.equal(old.sourceRevision,revision);
    assert.equal(old.mainRevision,newer.object.sha);
    assert.match(old.nextAction,/differs from main/u);
    const candidate=join(root,'new runtime');
    writeFileSync(join(destination,'private.session'),'existing');
    await assert.rejects(install(candidate,{...options,requireCapability:'import-evidence'}),e=>
      e.message.includes(revision) && e.message.includes('import-evidence'));
    for(const patch of [{id:11},{run_attempt:2},{head_sha:'e'.repeat(40)},{head_branch:'test'},
      {path:'other'},{conclusion:'failure'},{status:'queued'},{event:'pull_request'},
      {repository:{full_name:'foreign'}},{head_repository:{full_name:'foreign'}}]){
      await assert.rejects(install(candidate,{...options,readMetadata:reader({...run,...patch})}));
      assert.equal(existsSync(candidate),false);
    }
    await assert.rejects(install(candidate,{...options,readMetadata:reader(run,{...main,ref:'refs/heads/test'})}));
    await assert.rejects(install(candidate,{...options,readMetadata:async()=>{throw Error('marker');}}),/metadata unavailable/u);
    await assert.rejects(install(candidate,{...options,executeGit:()=>{throw Error('interrupted');}}));
    assert.equal(existsSync(candidate),false);
    assert.equal(readFileSync(join(destination,'private.session'),'utf8'),'existing');
    for(const name of ['evidence','evidence-cli','effect-engine','outcome-core','portable'])
      writeFileSync(join(source,'community',name+'.js'),'synthetic fixture');
    writeFileSync(join(source,'community/cli.js'),"const command='import-evidence';");
    git(['add','.']);git(['commit','-q','-m','new capability']);
    const next=git(['rev-parse','HEAD']);
    const current={...run,head_sha:next,id:12};
    const installed=await install(candidate,{...options,requireCapability:'import-evidence',readMetadata:async path=>
      path.includes('?')?{workflow_runs:[current]}:path==='/git/ref/heads/main'?{...main,object:{type:'commit',sha:next}}:current});
    assert.ok(installed.detectedCapabilities.includes('import-evidence'));
    assert.equal(installed.sourceRevision,next);
    assert.equal(execFileSync('git', ['-C', destination, 'remote'], { encoding: 'utf8' }), '');
    assert.equal(execFileSync('git', ['-C', destination, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), revision);
    await assert.rejects(install(destination, options));
    assert.equal(readFileSync(join(destination, 'bin/changeplane.js'), 'utf8'), 'synthetic fixture\n');
    const failed = join(root, 'failed');
    await assert.rejects(install(failed, { ...options, readMetadata: async path => path.includes('?') ? { workflow_runs: [run] } : { ...run, conclusion: 'failure' } }));
    assert.equal(existsSync(failed), false);
    await assert.rejects(install(join(root, 'fork'), { ...options, readMetadata: async () => ({ workflow_runs: [{ ...run, event: 'pull_request' }] }) }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
