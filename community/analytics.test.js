import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encode, summarize, withdrawal } from './analytics-report.js';

const cli = resolve('bin/changeplane.js');
const script = new URL('./analytics.js',import.meta.url).href;
const raw = path => readFileSync(path,'utf8');
const canaries = ['private-customer-name','hidden-branch','private-payload','source-canary','fake-credential'];
const privateTest = (name,body) => test(name,{skip:typeof process.getuid !== 'function'},body);
function sandbox(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(),'analytics-')));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const dir = join(home,'.changeplane-analytics'), file = join(dir,'session.json'), report = join(dir,'report.json');
  const env = {PATH:process.env.PATH,TMPDIR:home,HOME:home,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'file',CHANGEPLANE_ANALYTICS:'true',GH_TOKEN:'fake-credential'};
  const node = (...args) => {
    const result = spawnSync(process.execPath,args,{cwd:home,env,encoding:'utf8',timeout:15000});
    assert.ifError(result.error);
    return result;
  };
  const analytics = (code,...args) => {
    const result = node(cli,'analytics',...args);
    assert.equal(result.status,code,result.stderr);
    for (const text of canaries) assert(![result.stdout,result.stderr].join('').includes(text));
    if (code) { assert.equal(result.stdout,''); return; }
    return JSON.parse(result.stdout);
  };
  const ok = (...args) => analytics(0,...args);
  const bad = (...args) => analytics(2,...args);
  const start = () => ok('start','synthetic','website','clone','--consent');
  const preview = () => ok('preview').preview;
  return {dir,file,report,home,node,ok,bad,start,preview,env};
}
function project({home,env},suffix='') {
  const root = join(home,canaries[0]+suffix);
  mkdirSync(root);
  const git = (...args) => execFileSync('git',['-c','user.name=Synthetic','-c','user.email=dev@example.invalid',
    '-c','core.hooksPath='+join(home,'unused'),...args],{cwd:root,env,encoding:'utf8'}).trim();
  git('init','-qb','main');
  git('commit','--allow-empty','-qm','initial');
  git('switch','-qc',canaries[1]);
  const commit = n => {
    writeFileSync(join(root,'package.json'),JSON.stringify({name:canaries[2],description:canaries[3]+n}));
    git('add','package.json'); git('commit','-qm','synthetic');
    return git('rev-parse','HEAD');
  };
  const sha = commit(1);
  return {root,commit,sha};
}
privateTest('no opt-in from env, legacy commands, missing consent or a flag alone',t => {
  const s = sandbox(t), {root} = project(s);
  assert.deepEqual(s.ok('status'),{enabled:false});
  s.bad('start','external','website','clone');
  s.bad('start','external',canaries[0],'--consent');
  s.bad('start','external','website',canaries[1],'--consent');
  s.bad('start','external','website','--consent','--consent');
  const normal = s.node(cli,'check-local',root);
  const opted = s.node(cli,'check-local',root,'--measure-pr','11');
  assert.equal(normal.status,1);
  assert.equal(normal.stderr,'');
  assert.equal(opted.stdout,normal.stdout);
  assert.match(opted.stderr,/skipped/);
  assert.equal(existsSync(s.dir),false);
  assert.equal(s.node(cli,'check-local',root,'--measure-pr','-2').status,2);
});
privateTest('explicit enrollment, acquisition, committed checks, separate next and useful responses, export, withdrawal',t => {
  const s = sandbox(t), a = project(s), b = project(s,'-other');
  const check = (root,n) => s.node(cli,'check-local',root,'--measure-pr',n);
  s.ok('start','synthetic','website','--consent');
  s.bad('start','external','github','--consent');
  assert.match(check(a.root,'17').stderr,/skipped/);
  assert.equal(s.preview().activated,null);
  s.ok('acquired','install');
  s.bad('acquired','clone');
  const initial = raw(s.file);
  assert.equal(s.node(cli,'check-local',a.root).status,1);
  assert.equal(s.node(cli,'check-local',a.root,'--measure-pr','17','--ci','missing.json').status,2);
  assert.equal(raw(s.file),initial);
  const first = check(a.root,'17');
  assert.equal(first.status,1);
  assert.equal(first.stdout,s.node(cli,'check-local',a.root).stdout);
  assert.match(first.stderr,/saved locally/);
  const code = row => row.stderr.match(/useful yes\|no ([a-f0-9]{12})/u)?.[1];
  assert(code(first));
  assert.equal(s.preview().activated,'local');
  const retry = check(a.root,'17');
  assert.notEqual(code(first),code(retry));
  s.bad('useful','yes',code(first));
  const secondHead = a.commit(2);
  const revision = check(a.root,'17');
  assert.notEqual(code(revision),code(first));
  s.bad('useful','yes',code(first));
  s.bad('useful','yes',code(retry));
  s.bad('next','yes',code(revision));
  assert.match(check(b.root,'18').stderr,/skipped/);
  assert.equal(s.preview().repeated,false);
  const second = check(a.root,'18');
  assert.equal(s.preview().next,null);
  const question = second.stderr.match(/next yes\|no ([a-f0-9]{12})/u)[1];
  s.bad('useful','yes',question);
  s.ok('next','no',question);
  s.ok('useful','yes',code(second));
  s.bad('useful','no',code(second));
  s.bad('next','yes',question);
  const event = s.preview();
  assert.deepEqual(event,{version:1,session:event.session,cohort:'synthetic',discovered:'website',acquired:'install',
    activated:'local',repeated:true,next:'no',finding:true,useful:'yes'});
  s.bad('export'); s.bad('withdraw');
  assert(!existsSync(s.report));
  s.ok('export','--consent');
  assert.deepEqual(JSON.parse(raw(s.report)),event);
  assert.equal(statSync(s.dir).mode&0o777,0o700);
  for (const path of [s.file,s.report]) {
    assert.equal(statSync(path).mode&0o777,0o600);
    for (const value of [...canaries,a.sha,secondHead,'package.json',s.home]) assert(!raw(path).includes(value));
  }
  const {secret,scope,first:tag} = JSON.parse(raw(s.file));
  for (const value of [secret,scope,tag]) assert(!raw(s.report).includes(value));
  s.ok('withdraw','--consent');
  assert.deepEqual(JSON.parse(raw(s.report)),withdrawal(event.session));
  assert(!existsSync(s.file));
  s.bad('export','--consent');
  s.ok('stop'); s.ok('stop');
  assert.deepEqual(readdirSync(s.dir),[]);
  s.start(); assert.notEqual(s.preview().session,event.session);
});
privateTest('in-flight measurement cannot resurrect consent or cross session, scope or mode',t => {
  const s = sandbox(t); s.start();
  const result = s.node('--input-type=module','-e',[
    "import {ticket,record,analyticsCommand} from "+JSON.stringify(script),
    "import assert from 'node:assert/strict'",
    "const input = {mode:'github',scope:'1371',pr:'42',head:'a'.repeat(40),finding:false}",
    "const id = ticket()", "record(id,input)", "assert.throws(()=>record(id,{...input,scope:'1372'}))",
    "assert.throws(()=>record(id,{...input,scope:'1:2:3',mode:'local'}))",
    "analyticsCommand(['stop'])", "analyticsCommand(['start','owner','github','clone','--consent'])",
    "assert.throws(()=>record(id,input))",
  ].join(';\n'));
  assert.equal(result.status,0,result.stderr);
  assert.equal(s.preview().activated,null);
});
privateTest('expiry on access and clock rollback fail closed. Busy or interrupted storage cannot replace decisions',t => {
  const s = sandbox(t), {root} = project(s);
  s.start(); s.ok('export','--consent');
  const state = JSON.parse(raw(s.file));
  const lock = join(s.dir,'busy');
  mkdirSync(lock);
  s.bad('preview');
  const result = s.node(cli,'check-local',root,'--measure-pr','1');
  assert.equal(result.status,1); assert.match(result.stderr,/skipped/);
  assert.equal(result.stdout,s.node(cli,'check-local',root).stdout);
  rmSync(lock,{recursive:true});
  const future = Date.now()+100000;
  writeFileSync(s.file,encode({...state,last:future}));
  s.bad('preview');
  const past = Date.now()-30*86400000;
  writeFileSync(s.file,encode({...state,start:past,last:past}));
  assert.deepEqual(s.ok('status'),{enabled:false});
  assert.deepEqual(readdirSync(s.dir),[]);
  s.start(); writeFileSync(join(s.dir,'pending'),'partial');
  s.bad('preview'); s.ok('stop'); assert.deepEqual(readdirSync(s.dir),[]);
});
privateTest('private state rejects links, unsafe permissions, Git directories, invalid and oversized content',t => {
  const s = sandbox(t);
  const parent = join(s.home,'alias');
  mkdirSync(parent,{mode:0o700}); symlinkSync(parent,s.dir);
  const start = () => s.bad('start','synthetic','github','--consent');
  start(); unlinkSync(s.dir);
  mkdirSync(join(s.home,'.git')); start(); rmSync(join(s.home,'.git'),{recursive:true});
  s.start(); chmodSync(s.dir,0o755); s.bad('status'); chmodSync(s.dir,0o700);
  chmodSync(s.file,0o640); s.bad('preview'); chmodSync(s.file,0o600);
  linkSync(s.file,join(parent,'linked')); s.bad('preview'); unlinkSync(join(parent,'linked'));
  writeFileSync(s.file,encode({...JSON.parse(raw(s.file)),source:canaries[3]})); s.bad('export','--consent');
  writeFileSync(s.file,'x'.repeat(2049)); s.bad('status');
  unlinkSync(s.file); symlinkSync(parent,s.file); s.bad('status');
  assert.equal(existsSync(s.report),false);
});

privateTest('inspect and onboard use the existing reads exactly once, ignore changed heads, exclude credentials and provider data',t => {
  const s = sandbox(t); s.start();
  const hook = join(s.home,'mock.mjs');
  const repo = 'test/private-customer-name';
  function fixture() {
    const repository = 'test/private-customer-name', root = '/repos/'+repository;
    const head = 'a'.repeat(40), base = 'b'.repeat(40);
    const config = JSON.stringify({protectedPaths:{block:[],requireApproval:[]},
      evidence:{requiredChecks:[{name:'Unit',appSlug:'test-ci'}]}});
    globalThis.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : [1700000000000])); }
    };
    let calls = 0, reads = 0;
    const number = Number(process.argv[4]);
    const ref = {id:87436193,full_name:repository};
    globalThis.fetch = async (url,options) => {
      calls++;
      const u = new URL(url);
      if (u.origin !== 'https://api.github.com' || options.method !== 'GET') throw new Error();
      const target = u.pathname.slice(root.length);
      if (target === '/pulls/'+number) reads++;
      const values = {
        '':{...ref,default_branch:'main'},
        '/pulls':[], '/actions/runs':{workflow_runs:[]},
        ['/pulls/'+number]:{id:93511270+number,number,state:'open',changed_files:1,
          head:{sha:reads > 1 && number === 3 ? base : head,ref:'hidden-branch',repo:ref},
          base:{sha:base,ref:'main',repo:ref}},
        ['/pulls/'+number+'/files']:[{filename:'private-payload.js',patch:'source-canary',status:'modified'}],
        '/commits/main':{sha:base},
        '/contents/.changeplane.json':{type:'file',encoding:'base64',size:config.length,content:Buffer.from(config).toString('base64')},
        ['/commits/'+base+'/check-runs']:{check_runs:[]},
        ['/commits/'+head+'/check-runs']:{total_count:1,check_runs:[{app:{slug:'test-ci',id:87},name:'Unit',
          id:137,head_sha:head,status:'completed',conclusion:'success'}]},
      };
      return Object.hasOwn(values,target) ? Response.json(values[target]) : new Response('',{status:404});
    };
    process.on('exit',()=>process.stderr.write('calls='+calls+'\n'));
  }
  writeFileSync(hook,'('+fixture.toString()+')();');
  const run = (cmd,n,...args) => s.node('--import',pathToFileURL(hook).href,cli,cmd,repo,n,...args);
  const before = raw(s.file);
  assert.equal(run('inspect','3','--measure').status,2);
  assert.equal(raw(s.file),before);
  for (const [cmd,n] of [['inspect','1'],['onboard','2']]) {
    const normal = run(cmd,n);
    assert.equal(normal.status,0,normal.stdout+normal.stderr);
    const opted = run(cmd,n,'--measure');
    assert.equal(opted.status,normal.status);
    assert.match(opted.stderr,/saved locally/);
    assert.equal(opted.stderr.match(/calls=\d+/u)[0],normal.stderr.trim());
    assert.equal(normal.stderr.trim(),cmd === 'inspect' ? 'calls=10' : 'calls=18');
    assert.equal(opted.stdout,normal.stdout);
    assert.equal(s.preview().repeated,n === '2');
    assert.equal(s.preview().finding,false);
  }
  s.ok('export','--consent');
  assert.equal(s.preview().activated,'github');
  for (const value of [...canaries,'87436193','93511271','a'.repeat(40)]) {
    assert(!raw(s.file).includes(value) && !raw(s.report).includes(value));
  }
});

const bytes = x => Buffer.from(encode(x));
function row(n,patch={}) {
  return {version:1,session:n.toString(16).padStart(32,'0'),cohort:'external',
    discovered:n%2 ? 'github' : 'website',acquired:'clone',activated:'local',
    repeated:false,next:null,finding:false,useful:null,...patch};
}
test('five-stage denominators, nonresponse, duplicate and out-of-order updates, withdrawal and cohort boundaries',() => {
  const rows = Array.from({length:60},(_,i) => row(i,{
    acquired:i<50 ? 'clone' : null,activated:i<40 ? 'local' : null,
    repeated:i<25,next:i<10 ? 'yes' : i<15 ? 'no' : null,
    finding:i<30,useful:i<10 ? 'yes' : i<20 ? 'no' : null,
  }));
  const expected = summarize(rows.map(bytes));
  const latest = row(60,{finding:true});
  const mixed = [...rows,...rows,row(0),row(0,{activated:null}),latest,withdrawal(latest.session),
    row(61,{cohort:'owner'}),row(62,{cohort:'synthetic'})];
  assert.deepEqual(summarize(mixed.map(bytes).reverse()),expected);
  assert.equal(expected.sessions,60);
  assert.equal(expected.discovery.github.count,30);
  assert.equal(expected.acquisition.count,50);
  assert.equal(expected.activation.fraction,0.8);
  assert.equal(expected.outcomes.local.differentPR.count,25);
  assert.equal(expected.outcomes.local.nextAnswered.total,25);
  assert.equal(expected.outcomes.local.nextConfirmed.fraction,10/15);
  assert.equal(expected.outcomes.local.feedbackAnswered.fraction,20/30);
  assert.equal(expected.outcomes.local.useful.fraction,0.5);
  assert.equal(expected.outcomes.github.useful,null);
  assert(!encode(expected).includes(rows[0].session));
});
test('reject inconsistent timelines, impossible states, unknown fields, malformed and noncanonical reports',() => {
  for (const patch of [{useful:'yes'},{next:'no'},{finding:1},{version:2},{acquired:null},{activated:'replay'},
    {discovered:canaries[0]},{session:'bad'},{source:canaries[3]},{cohort:['external']},{withdraw:true}]) {
    assert.throws(()=>summarize([bytes(row(1,patch))]));
  }
  for (const patch of [{cohort:'owner'},{activated:'github'},{discovered:'agent'},{acquired:'install'}]) {
    assert.throws(()=>summarize([row(1),row(1,patch)].map(bytes)));
  }
  const fork = [row(2,{finding:true}),row(2,{repeated:true}),row(2,{finding:true,repeated:true})];
  assert.throws(()=>summarize(fork.map(bytes)));
  assert.throws(()=>summarize([Buffer.from(encode(row(1)).replace('{','{"version":1,'))]));
  assert.throws(()=>summarize([Buffer.of(0xff)]));
});
test('small or unanimous cells and their complements are suppressed',() => {
  for (const size of [0,1,4,5,9,10]) {
    const result = summarize(Array.from({length:size},(_,i) => bytes(row(i))));
    assert.equal(result.sessions,size<5 ? null : size);
    assert.equal(result.acquisition,null);
    assert.equal(result.discovery.github?.count ?? null,size===10 ? 5 : null);
  }
});
privateTest('operator import is private, bounded, nonrecursive, read-only and fails closed on unsafe files',t => {
  const s = sandbox(t);
  const inbox = join(s.home,'inbox');
  mkdirSync(inbox,{mode:0o700});
  const file = join(inbox,'record.json');
  const bad = () => s.bad('summarize',inbox);
  for (let i=0;i<12;i++) writeFileSync(join(inbox,i+'.json'),bytes(row(i)),{mode:0o600});
  assert.equal(s.ok('summarize',inbox).sessions,12);
  assert(!existsSync(s.dir));
  writeFileSync(file,bytes(row(13)),{mode:0o600}); chmodSync(file,0o644); bad();
  chmodSync(file,0o600); writeFileSync(file,bytes(row(13,{repo:canaries[0]}))); bad();
  writeFileSync(file,' '.repeat(1025)); bad();
  unlinkSync(file); symlinkSync(join(inbox,'1.json'),file); bad();
  unlinkSync(file); mkdirSync(file); bad();
});

privateTest('no finding prompt for a missing policy or absent CI alone, no changes from a saved replay',t => {
  const s = sandbox(t), {root} = project(s);
  execFileSync('git',['mv','package.json','order.txt'],{cwd:root,env:s.env});
  execFileSync('git',['-c','user.name=Test','-c','user.email=local@example.invalid','commit','-qm','ordinary file'],{cwd:root,env:s.env});
  s.start();
  const output = s.node(cli,'check-local',root,'--measure-pr','91');
  assert.equal(output.status,1);
  assert.match(output.stderr,/saved locally/);
  assert.doesNotMatch(output.stderr,/useful/);
  assert.equal(s.preview().finding,false);
  const before = raw(s.file);
  assert.equal(s.node(cli,'evaluate',resolve('examples/community/satisfied.json')).status,0);
  assert.equal(raw(s.file),before);
});
privateTest('an exported snapshot can be updated safely. Unsafe replacements never receive another export',t => {
  const s = sandbox(t);
  s.ok('start','owner','agent','--consent');
  s.ok('export','--consent');
  const initial = raw(s.report);
  s.ok('acquired','archive');
  assert.equal(raw(s.report),initial);
  s.ok('export','--consent');
  assert.notEqual(raw(s.report),initial);
  assert.equal(JSON.parse(raw(s.report)).session,JSON.parse(initial).session);
  const destination = join(s.home,'unrelated');
  writeFileSync(destination,'untouched');
  unlinkSync(s.report);
  symlinkSync(destination,s.report);
  s.bad('export','--consent');
  assert.equal(raw(destination),'untouched');
});
test('all six transitions can arrive in reverse order and still count once per session',() => {
  const batches = Array.from({length:10},(_,i) => {
    const steps = [row(i,{acquired:null,activated:null})];
    for (const patch of [{acquired:'clone'},{activated:i<5?'local':'github'},{finding:true},{useful:'no'},{repeated:true},{next:'yes'}]) {
      steps.push({...steps.at(-1),...patch});
    }
    return steps.map(bytes);
  });
  const result = summarize(batches.flat().reverse());
  assert.equal(result.sessions,10);
  assert.deepEqual(result.lane.github,{count:5,total:10,fraction:0.5});
  assert.deepEqual(result,summarize(batches.map(group=>group.at(-1))));
  assert.equal(summarize(batches.map(group=>group.at(-1)).concat(bytes(withdrawal(row(5).session)))).sessions,9);
});

function volunteer(t) {
  const s = sandbox(t);
  const hook = join(s.home,'synthetic.mjs');
  function intercept() {
    Date.now = () => Number(process.env.FIXED_TIME);
    const {appendFileSync} = process.getBuiltinModule('node:fs');
    const target = 'https://changeplane-oss-consent.vercel.app/api/participate';
    const label = 'oss-2026-12-26';
    const expected = label+' '+target+'\n';
    globalThis.fetch = async (url,o) => {
      const mode = process.env.TEST_MODE;
      appendFileSync(process.env.HOME+'/wire',JSON.stringify({url,...o,signal:!!o.signal})+'\n');
      if (url === 'https://changeplane-oss.vercel.app/oss-consent.txt') {
        if (mode === 'redirect') return new Response(null,{status:302,headers:{location:'https://invalid.example'}});
        return new Response(mode==='forged' ? expected.toUpperCase() : expected,
          {headers:{'content-length':String(expected.length)}});
      }
      if (mode==='offline') throw new Error('private-customer-name');
      if (mode==='limit') return new Response('private-payload',{status:429});
      return new Response(null,{status:204,headers:{'x-oss-ack':mode==='wrong'?'bad':label}});
    };
  }
  writeFileSync(hook,'('+intercept.toString()+')()');
  Object.assign(s.env,{NODE_OPTIONS:'--import='+pathToFileURL(hook).href,FIXED_TIME:String(Date.parse('2026-12-28Z')),
    CHANGEPLANE_ANALYTICS_URL:'https://wrong.invalid',TEST_MODE:'ok'});
  const events = () => existsSync(join(s.home,'wire')) ? raw(join(s.home,'wire')).trim().split('\n').map(x=>JSON.parse(x)) : [];
  return {...s,events,posts:()=>events().filter(e=>e.body).map(e=>JSON.parse(e.body)),
    enroll:()=>s.ok('start','external','website','clone','--share','--consent')};
}

privateTest('local consent is never upgraded and closed dates, wrong flags and cohorts cannot send',t => {
  const s=volunteer(t);
  s.ok('start','external','github','clone','--consent');
  s.bad('start','external','website','--share','--consent');
  s.ok('export','--consent'); s.ok('withdraw','--consent'); s.ok('stop');
  for (const who of ['owner','synthetic']) s.bad('start',who,'website','--share','--consent');
  s.bad('start','external','website','--share');
  s.bad('start','external','website','--consent','--share');
  for (const date of ['2026-12-25T23:59:59Z','2027-01-25T00:00:00Z']) {
    s.env.FIXED_TIME=String(Date.parse(date));
    s.bad('start','external','website','--share','--consent');
  }
  assert.deepEqual(s.events(),[]);
});

privateTest('remote opt-in automatically sends only changed choices and selected PR progress with no export',t => {
  const s=volunteer(t), a=project(s);
  const result=s.ok('start','external','search','--share','--consent');
  assert.equal(result.delivery,'confirmed');
  s.ok('acquired','clone');
  s.bad('retry','--consent');
  s.bad('export','--consent');
  assert.equal(existsSync(s.report),false);
  assert.equal(s.ok('status').automaticUpload,true);
  const normal=s.node(cli,'check-local',a.root);
  const pr=n=>s.node(cli,'check-local',a.root,'--measure-pr',n);
  for (let i=0;i<2;i++) {
    const measured=pr('78254832');
    assert.equal(measured.stdout,normal.stdout); assert.equal(measured.status,normal.status);
  }
  const next=pr('78254833');
  const local=JSON.parse(raw(s.file));
  for (const q of ['next','useful']) s.ok(q,'yes',next.stderr.match(new RegExp(q+' yes[|]no ([a-f0-9]{12})'))[1]);
  const writes=s.posts();
  assert.equal(writes.length,6);
  assert.equal(new Set(writes.map(x=>x.capability)).size,1);
  assert.equal(writes[0].data.acquired,null);
  assert.equal(writes[2].data.repeated,false);
  assert.deepEqual(writes.at(-1).data,{discovered:'search',acquired:'clone',activated:'local',
    repeated:true,next:'yes',finding:true,useful:'yes'});
  for (const event of s.events()) {
    assert.equal(event.credentials,'omit'); assert.equal(event.redirect,'error');
    assert.equal(event.signal,true); assert.equal(event.referrerPolicy,'no-referrer');
    assert(!event.headers.authorization && !event.headers.cookie);
    for (const value of [...canaries,a.sha,local.secret,local.scope,local.first,local.second,local.order,local.answer,
      local.event.session,s.home,'wrong.invalid','78254832','78254833']) assert(!JSON.stringify(event).includes(value));
  }
  assert(!JSON.stringify([result,s.ok('status'),s.preview()]).includes(local.remote.capability));
  assert.equal(s.ok('withdraw','--consent').withdrawn,true);
  assert.equal(s.posts().at(-1).data,null);
  assert.deepEqual(s.ok('status'),{enabled:false});
  assert.equal(existsSync(s.file),false);
});

privateTest('recipient mismatch, outage, rate limit, wrong ack and bounded restart retries leave the verdict alone',t => {
  const s=volunteer(t), {root}=project(s);
  for (const failure of ['redirect','forged']) {
    s.env.TEST_MODE=failure;
    assert.equal(s.enroll().delivery,'unconfirmed'); s.ok('stop');
  }
  assert.equal(s.posts().length,0);
  s.env.TEST_MODE='wrong'; assert.equal(s.enroll().delivery,'unconfirmed');
  const base=s.node(cli,'check-local',root);
  const measure=()=>s.node(cli,'check-local',root,'--measure-pr','123');
  s.env.TEST_MODE='offline';
  for (let i=0;i<2;i++) {
    const r=measure();
    assert.equal(r.status,base.status); assert.equal(r.stdout,base.stdout);
    assert.match(r.stderr,/unconfirmed/); assert(!r.stderr.includes(canaries[0]));
  }
  assert.equal(s.posts().length,2);
  for (const failure of ['limit','wrong','ok']) {
    s.env.TEST_MODE=failure;
    s.env.FIXED_TIME=String(Number(s.env.FIXED_TIME)+3600001);
    assert.match(measure().stderr,/unconfirmed/);
  }
  assert.equal(s.posts().length,4);
  assert.equal(s.ok('status').delivery,'unconfirmed');
  s.ok('stop');
  assert.equal(s.posts().length,4);
});

privateTest('lost deletion acknowledgement leaves only revocation access, never resubmits observations',t => {
  const s=volunteer(t);
  s.enroll();
  s.env.TEST_MODE='offline';
  const result=s.node(cli,'analytics','withdraw','--consent');
  assert.equal(result.status,2);
  assert.equal(JSON.parse(result.stdout).withdrawn,false);
  assert.deepEqual(Object.keys(JSON.parse(raw(s.file))),['revoking','study','capability']);
  s.bad('preview'); s.bad('acquired','archive');
  assert.equal(s.ok('status').withdrawalPending,true);
  s.env.TEST_MODE='ok';
  assert.equal(s.ok('withdraw','--consent').withdrawn,true);
  assert.deepEqual(s.posts().map(e=>e.data===null),[false,true,true]);
  assert.equal(existsSync(s.file),false);
  s.enroll();
  s.env.FIXED_TIME=String(Date.parse('2027-01-25T00:00:00Z'));
  assert.deepEqual(s.ok('status'),{enabled:false});
  assert.equal(s.posts().length,4);
});

privateTest('failed enrollment can retry a single current snapshot without disclosing local IDs',t=>{
  const s=volunteer(t);
  s.env.TEST_MODE='offline';
  s.enroll();
  s.bad('retry');
  assert.equal(s.ok('retry','--consent').delivery,'unconfirmed');
  assert.equal(s.posts().length,1);
  s.env.TEST_MODE='ok';
  s.env.FIXED_TIME=String(Number(s.env.FIXED_TIME)+60000);
  assert.equal(s.ok('retry','--consent').delivery,'confirmed');
  assert.equal(s.posts().length,2);
  assert.deepEqual(s.posts()[0],s.posts()[1]);
  assert.deepEqual(s.preview(),s.posts()[1].data);
  s.bad('retry','--consent');
  assert.equal(s.ok('stop').localOnly,true);
  assert.equal(s.posts().length,2);
});
