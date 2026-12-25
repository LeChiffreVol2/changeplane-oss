import { constants, openSync, closeSync, fstatSync, readSync, fsyncSync, lstatSync, mkdirSync,
  mkdtempSync, readdirSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { collectLocal as collectEvidence, localSession, inspectSource } from './effects.js';
import { suggestMapping, reviewEvidence, reviewLines, displayEvidence, parseSourceData, fingerprint } from './evidence.js';
import { assess } from './core.js';
import { CollectionError, unavailable } from './transport.js';
import { hash } from 'node:crypto';
import {canonical} from './portable.js';
const digest=bytes=>hash('sha256',bytes);

const max=4194304;
function check(ok,code='INPUT_INVALID') { if(!ok) throw new CollectionError(code); }
export function boundedFile(file,limit=max,secret=false,privateFile=false) {
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const s=fstatSync(fd);
    check(s.isFile() && (!secret || s.size===32));
    if(secret || privateFile) check(!(s.mode & 0o077) && s.nlink===1 && s.uid===process.getuid(),'SESSION_UNAVAILABLE');
    check(s.size<=limit,'COLLECTION_LIMIT');
    const bytes=Buffer.alloc(s.size+1);
    let offset=0;
    while(offset<bytes.length) {
      const n=readSync(fd,bytes,offset,bytes.length-offset,null);
      if(!n) break;
      offset+=n;
    }
    check(offset===s.size,'EVIDENCE_CHANGED');
    return bytes.subarray(0,s.size);
  } finally {closeSync(fd);}
}

export function readSource(root,draft=false) {
  return captureSource(root,draft).input;
}

// A per-invocation inventory includes optional files that were absent.
// Reopen each path with the same limits before using a decision. Comparing
// bytes also detects a replacement that parses to the same JSON value.
export function captureSource(root,draft=false) {
  const original=lstatSync(root,{bigint:true});
  check(original.isDirectory());
  const files=new Map();
  let remaining=max;
  function readBytes(name,limit,optional) {
    try { return boundedFile(join(root,name),limit); }
    catch(e) {
      if(optional && e.code==='ENOENT') return null;
      throw e;
    }
  }
  function read(name,optional=false) {
    const bytes=readBytes(name,remaining,optional);
    files.set(name,bytes);
    if(bytes===null) return null;
    remaining-=bytes.length;
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }
  function verify() {
    function sameRoot() {
      const current=lstatSync(root,{bigint:true});
      check(current.isDirectory() && original.dev===current.dev && original.ino===current.ino,'EVIDENCE_CHANGED');
    }
    try {
      sameRoot();
      for(const [name,initial] of files) {
        const next=readBytes(name,initial?.length??0,true);
        check(next===null ? initial===null : initial!==null && initial.equals(next),'EVIDENCE_CHANGED');
      }
      sameRoot();
    } catch {
      throw new CollectionError('EVIDENCE_CHANGED');
    }
  }
  const contract=draft?null:parseSourceData(read('contract.json')),pages=parseSourceData(read('pages.json'));
  const ledger=draft?null:read('ledger.json',true);
  check(Array.isArray(pages) && pages.length<=48);
  for(const [i,page] of pages.entries()) {
    check(Array.isArray(page?.streams) && page.streams.length<=40);
    for(const [j,stream] of page.streams.entries()) {
      for(const source of ['intents','attempts','observations']) if(stream?.[source]==='file') {
        const snapshot=source==='observations';
        const text=read(i+'-'+j+'-'+source+(snapshot?'.json':'.jsonl'),true);
        stream[source]=snapshot && text!==null?parseSourceData(text):text;
      }
    }
  }
  const inventoryPin=()=>digest(JSON.stringify([...files].map(([name,bytes])=>[name,bytes===null?null:digest(bytes)])));
  return {input:{contract,pages,ledger:ledger===null?null:parseSourceData(ledger)},verify,inventoryPin};
}

function sync(dir) {
  const fd=openSync(dir,'r');
  try {fsyncSync(fd);} finally {closeSync(fd);}
}
export function privateRoot(root) {
  const s=lstatSync(root);
  check(s.isDirectory() && !(s.mode & 0o077) && s.uid===process.getuid(),'SESSION_UNAVAILABLE');
}

// Publish only under a dedicated private parent by digest. A staging
// directory has no readable manifest and is never used as a collection.
export function publishSnapshot(parent,values,identity,stageHook=()=>{}) {
  privateRoot(parent);
  check(/^[0-9a-f]{64}$/u.test(identity));
  const final=join(parent,identity);
  const temp=mkdtempSync(join(parent,'.pending-'));
  const bytes=new Map();
  function put(file,value) {
    const data=JSON.stringify(value);
    check(Buffer.byteLength(data)<=max,'COLLECTION_LIMIT');
    writeFileSync(join(temp,file),data,{mode:0o600,flag:'wx',flush:true});
    const pin=digest(data);
    bytes.set(file,pin);
    stageHook('file');
    return pin;
  }
  try {
    const packets=values.map((packet,i)=>{
      const prefix=values.length===2?i+'/':'';
      if(prefix) mkdirSync(join(temp,prefix),{mode:0o700});
      const files=packet.map((value,j)=>put(prefix+['delivery','checks','before','after'][j]+'.json',value));
      if(prefix) sync(join(temp,prefix));
      return files;
    });
    const pin=put('manifest.json',{version:1,isolate:false,packets});
    sync(temp);
    stageHook('staged');
    try {
      try { lstatSync(final); throw Object.assign(new Error(),{code:'EEXIST'}); }
      catch(e) { if(e.code!=='ENOENT') throw e; }
      renameSync(temp,final);
      stageHook('renamed');
    } catch(e) {
      if(!['EEXIST','ENOTEMPTY'].includes(e.code)) throw e;
    }
    // A writer can die after rename but before the parent directory sync.
    // Recheck permissions, links and exact inventory on first use and reuse.
    const verifyDirectory=(dir,expected)=>{
      privateRoot(dir);
      check(isDeepStrictEqual(readdirSync(dir).sort(),expected.sort()),'EVIDENCE_CHANGED');
    };
    const files=['delivery.json','checks.json','before.json','after.json'];
    verifyDirectory(final,['manifest.json',...(values.length===2?['0','1']:files)]);
    if(values.length===2) for(const n of ['0','1']) verifyDirectory(join(final,n),files);
    for(const [file,hash] of bytes) check(digest(boundedFile(join(final,file),max,false,true))===hash,'EVIDENCE_CHANGED');
    sync(parent);
    stageHook('synced');
    return {pin,identity};
  } finally {rmSync(temp,{force:true,recursive:true});}
}

export async function importSources(roots,secret,parent) {
  check(roots.length===1 || roots.length===2);
  const {inspectOutcome}=await import('./outcome.js');
  const packets=[];
  for(const root of roots) {
    const {input,verify}=captureSource(root);
    const packet=await collectEvidence(input,secret);
    check(isDeepStrictEqual(packet.report,inspectOutcome(...packet.values)),'OUTCOME_EFFECT_INVALID');
    packets.push({packet,verify});
  }
  for(const item of packets) item.verify();
  const values=packets.map(x=>x.packet.values);
  const summaries=packets.map(x=>displayEvidence(x.packet));
  if(values.length===1) {
    if(parent) summaries[0].snapshot=publishSnapshot(parent,values,summaries[0].evidenceDigest);
    return summaries[0];
  }
  check(values[0][0].digest===values[1][0].digest && values[0][1].effectPolicy.targetId!==values[1][1].effectPolicy.targetId);
  const temporary=parent?null:mkdtempSync(join(tmpdir(),'cp-pair-'));
  try {
    const snapshot=publishSnapshot(parent??temporary,values,await fingerprint(summaries.map(s=>s.evidenceDigest)));
    const {verifyLocal}=await import('./local-verify.js');
    const report=await verifyLocal(join(parent??temporary,snapshot.identity),snapshot.pin,{mode:'rules'});
    return {kind:'changeplane.paired-import',decision:report.decision,targets:summaries,
      ...(parent?{snapshot}:{}),nextAction:report.nextAction,authority:report.authority};
  } finally { if(temporary) rmSync(temporary,{recursive:true,force:true}); }
}

// Read both exports again before emitting anything. A failed refresh never
// returns the prior decision. A second target uses --pair, not this session.
export async function refreshEvidence(first,next,pin,secret) {
  const {inspectOutcome}=await import('./outcome.js');
  const session=localSession(secret);
  const sources=[], results=[];
  try {
    for(const root of [first,next]) {
      const {input,verify}=captureSource(root);
      const packet=await session.read(input,pin);
      check(isDeepStrictEqual(packet.report,inspectOutcome(...packet.values)),'OUTCOME_EFFECT_INVALID');
      sources.push(verify);
      results.push({...displayEvidence(packet),work:packet.work});
    }
    for(const verify of sources) verify();
    const [before,after]=results;
    return {...after,previous:{decision:before.decision,evidenceDigest:before.evidenceDigest},
      review:reviewEvidence(after,before)};
  } finally { session.close(); }
}

function textDraft(draft) {
  return [draft.status,draft.suggested+'/'+draft.total+' suggested columns',
    ...Object.entries(draft.mapping).flatMap(([source,fields])=>
      Object.entries(fields).map(([key,value])=>source+'.'+key+' ← '+value)),
    ...draft.gaps.map(g=>g.source+'.'+g.field+' · '+g.reason),draft.nextAction,''].join('\n');
}
function textReview(t) {
  const {signalCount,gapCount,limitation,changed}=t.review;
  return [...(t.previous?['Previously '+t.previous.decision+' · Current '+t.decision]:[]),
    signalCount+' flagged · '+gapCount+' with gaps'+(changed===null?'':' · '+changed+' summaries changed'),
    'Contract '+t.contractHash,...(t.review.returnLines??[]),...reviewLines(t.review),limitation];
}

export function textEvidence(r) {
  const lines=[r.decision];
  if(r.context) lines.push(r.context.pullRequests+(r.context.pullRequests===1?' PR':' PRs')+' checked against pinned local CI · No live lookup · Human acceptance pending');
  for(const t of r.targets??[r]) {
    const n=t.counters[1];
    lines.push('Issue #'+t.issue+' · '+t.revision+' · '+t.coverage.covered+'/'+t.coverage.total+(t.coverage.total===1?' criterion':' criteria'),
      'Read '+n.rows+' rows · missing '+n.missing+' · dropped '+n.dropped+' · unconfirmed '+n.unconfirmed,
      ...t.checks.flatMap((c,i)=>Number.isSafeInteger(c.intents) ?
        ['['+(i+1)+'] PR #'+c.pr+' · Intents '+c.intents+' · Attempts '+(c.attempts??'unknown')+
          ' · Acknowledged '+(c.acknowledged??'unknown')+' · Results '+(c.results??'unknown')+
          (c.gaps.length?' · Incomplete sample':'')] : []),
      ...(t.review?textReview(t):t.checks.map(c=>'PR #'+c.pr+' · criterion '+c.criterion+' · '+c.owner+' · '+([...c.signals,...c.gaps].join(', ')||'observed'))));
  }
  if(r.snapshot) lines.push('Snapshot '+r.snapshot.identity,'Manifest '+r.snapshot.pin);
  return [...lines,r.nextAction].join('\n')+'\n';
}

// Only the trusted operator supplies this file and its separate byte pin.
// Never infer an intended path, a required check, or a head from source rows.
export function verifyContext(input,pin,context,now=Date.now()) {
  const valid=ok=>check(ok,'RUNTIME_CI_INVALID');
  const shape=(value,fields)=>value && Object.getPrototypeOf(value)===Object.prototype &&
    Object.keys(value).length===fields.length && fields.every(f=>Object.hasOwn(value,f));
  const {delivery:d,periods}=input.contract;
  valid(shape(context,['version','observedMs','contractHash','repositoryId','baseSha','policySha','policy','pulls'])
    && context.version===1 && context.contractHash===pin && context.repositoryId===d.repositoryId
    && context.baseSha===d.baseSha && context.policySha===d.policySha && Array.isArray(context.pulls));
  valid(Number.isSafeInteger(context.observedMs) && context.observedMs>=periods[1].endMs
    && context.observedMs<=now && now-context.observedMs<=300000);
  const remaining=new Map(d.tasks.map(t=>[t.pullRequest,t]));
  valid(context.pulls.length===remaining.size);
  for(const pull of context.pulls) {
    valid(shape(pull,['number','mergeCommitSha','ancestorOf','snapshot']));
    const task=remaining.get(pull.number), s=pull.snapshot;
    valid(task && remaining.delete(pull.number) && pull.mergeCommitSha===task.mergeCommitSha &&
      pull.ancestorOf===context.baseSha && shape(s,['schemaVersion','baseSha','headSha','currentHeadSha','files','plannedPaths','checks'])
      && s.headSha===task.headSha && s.currentHeadSha===task.headSha && Array.isArray(s.plannedPaths));
    let decision;
    try { decision=assess({...s,policy:context.policy}).decision; } catch { valid(false); }
    valid(decision==='EVIDENCE_SATISFIED');
  }
  return {pullRequests:context.pulls.length,observedMs:context.observedMs,live:false};
}

function readContext(path,pin) {
  const bytes=boundedFile(path,1048576);
  check(digest(bytes)===pin,'RUNTIME_CI_INVALID');
  return parseSourceData(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}

// Only describe the synthetic webhook sender. Reconcile the uniform count
// with the evaluator instead of inferring per-event behavior from an average.
function webhookAttempts(data, checkResult) {
  const fields=data.contract.mapping.attempts;
  const counts=new Map();
  for(const page of data.pages.filter(p=>p.index===1)) {
    for(const stream of page.streams) {
      for(const line of stream.attempts.split('\n').filter(Boolean)) {
        const attempt=JSON.parse(line);
        const key=JSON.stringify([attempt[fields.lane],attempt[fields.intent]]);
        counts.set(key,(counts.get(key)??0)+1);
      }
    }
  }
  const [perEvent]=counts.values();
  check(counts.size===checkResult.intents && perEvent>0 && new Set(counts.values()).size===1 &&
    perEvent*counts.size===checkResult.attempts);
  return {events:counts.size,totalAttempts:checkResult.attempts,attemptsPerEvent:perEvent,retriesPerEvent:perEvent-1};
}

async function example(format, focus) {
  const {sourceExample}=await import('./evidence-samples.js');
  const scenarios=[
    ['Retry','P','duplicate'],['Corrected retry','P','fixed'],['Acknowledgement only','P','ack'],
    ['Webhook identity','D','duplicate'],['Callback deadline','A','lateCallback'],
    ['Two pull requests','C','partialBad'],['Account sync','T','duplicate'],
  ];
  const selection = new Map([['webhook','D'], ['callback','A'], ['sync','T']]);
  const items=[];
  const typeFilter=selection.get(focus);
  check(focus===undefined || typeFilter);
  const cases=scenarios.filter(([,type])=>!typeFilter || type===typeFilter);
  if (typeFilter) cases.push(['Corrected sample',typeFilter,'fixed'],['Missing records',typeFilter,'ack']);
  for(const [name,type,variant] of cases) {
    const data=await sourceExample(type,variant);
    const pin=await fingerprint(data.contract);
    const ci=typeFilter ? syntheticChecks(data,pin,data.contract.periods[1].endMs+100) : undefined;
    const result=inspectSource(data,pin);
    const first=reviewEvidence(result).items[0];
    const sender=focus==='webhook' ? webhookAttempts(data,result.checks[0]) : undefined;
    items.push({name,decision:result.decision,coverage:result.coverage,pr:first.pr,owner:first.owner,
      signals:first.signals,gaps:first.gaps,next:first.actions.join(' '),ci,sender});
  }
  const limitation='Synthetic evidence only. People accept work. GitHub controls merging.';
  process.stdout.write(format==='text'?['Check what reached the destination · Offline examples',
    ...(typeFilter?['Synthetic CI passed for the same commit in all three samples.']:[]),...items.flatMap(c=>[
    '',c.name+' · '+c.decision+' · '+c.coverage.covered+'/'+c.coverage.total+(c.coverage.total===1?' criterion':' criteria'),
    ...(c.sender?['Per event · '+c.sender.attemptsPerEvent+' attempts including '+c.sender.retriesPerEvent+' retries']:[]),
    ...c.signals,...c.gaps,
    'PR #'+c.pr+' · '+c.owner+' · '+c.next]),'',limitation,'Next, see docs/source-evidence.md for your own export.',''].join('\n')
    :JSON.stringify({kind:'changeplane.synthetic-examples',items,limitation})+'\n');
}

// Exercise the same exact-revision CI gate as an import. Only synthetic
// scenarios use a fixture clock. Never accept operator data through this path.
function syntheticChecks(input,pin,time) {
  const fixture=parseSourceData(boundedFile(new URL('../examples/community/satisfied.json',import.meta.url)).toString('utf8'));
  const {policy,...template}=fixture;
  const {delivery:d,periods}=input.contract;
  const context={version:1,observedMs:time,contractHash:pin,policy,repositoryId:d.repositoryId,
    baseSha:d.baseSha,policySha:d.policySha,pulls:d.tasks.map(({pullRequest,mergeCommitSha,headSha})=>({
      number:pullRequest,mergeCommitSha,ancestorOf:d.baseSha,
      snapshot:{...template,baseSha:periods[0].revision,headSha,currentHeadSha:headSha,plannedPaths:['src/sort.js'],
        checks:template.checks.map(c=>({...c,headSha}))},
    }))};
  const verified=verifyContext(input,pin,context,time);
  check(template.checks.length===1 && template.checks[0].conclusion==='success','RUNTIME_CI_INVALID');
  return {...verified,synthetic:true,conclusion:template.checks[0].conclusion,heads:d.tasks.map(task=>task.headSha)};
}

async function exampleReturns(format) {
  const {repeatExample}=await import('./evidence-samples.js');
  const {returnLines}=await import('./return-review.js');
  const {steps,report,review}=await repeatExample(async (input,time)=>{
    const pin=await fingerprint(input.contract);
    syntheticChecks(input,pin,time);
    return inspectSource(input,pin);
  });
  const limitation='Synthetic returns and CI only. No history saved. People accept work. GitHub controls merging.';
  process.stdout.write(format==='text'?[
    limitation,
    ...steps.map(({decision,coverage,positions},i)=>'Revision '+(i+1)+' · '+decision+' · '+
      coverage.covered+'/'+coverage.total+' covered'+(positions?' · Returned ['+positions.join('] [')+']':' · Current')),
    ...returnLines(review),...reviewLines(reviewEvidence(report)),
    'Next, see docs/source-evidence.md for independent pins and your private return folder.','',
  ].join('\n'):JSON.stringify({kind:'changeplane.synthetic-returns',limitation,steps,review})+'\n');
}

function returnPositions(raw,count) {
  const code='RETURN_POSITIONS_INVALID';
  check(typeof raw==='string' && raw.length<=256,code);
  const parts=raw.split(',').map(s=>s.replace(/^ +| +$/gu,''));
  check(parts.length<=count && parts.every(s=>/^[1-9][0-9]?$/u.test(s)),code);
  const values=parts.map(Number);
  check(values.every((p,i)=>p<=count && (!i || values[i-1]<p)),code);
  return values;
}

async function promptReturn(result,info,returnLines) {
  if(info) result.review.returnLines=returnLines(info);
  process.stdout.write(textEvidence(result)+(info?'':'No previous rounds in this folder. Check the location before starting.\n'));
  const count=result.checks.length;
  process.stdout.write('Only after requesting changes, enter bracketed positions in increasing order (1 to '+count+'). Enter skips saving.\nReturn positions> ');
  let line='';
  try {
    for await(const chunk of process.stdin.iterator({destroyOnReturn:false})) {
      line+=chunk.toString('utf8');
      check(line.length<=258,'RETURN_POSITIONS_INVALID');
      if(line.includes('\n')) {
        check(/^[0-9, ]*\r?\n$/u.test(line),'RETURN_POSITIONS_INVALID');
        return line.trim()?returnPositions(line.trim(),count):null;
      }
    }
    throw new CollectionError('RETURN_POSITIONS_INVALID');
  } finally {process.stdin.pause();}
}

export async function runImport(args,format) {
  try {
    if(process.env.CHANGEPLANE_RUNTIME_TRUST_FILE!==undefined) throw new CollectionError('RUNTIME_SIGNATURE_INVALID');
    const [first,...rest]=args;
    check(first && format!=='compact');
    if(first==='--example') {
      if(rest.length===1 && rest[0]==='returns') return await exampleReturns(format);
      check(rest.length<=1);
      await example(format,rest[0]);
      return;
    }
    const roots=[resolve(first)];
    if(rest[0]==='--suggest-mapping') {
      check(rest.length===1);
      const {input,verify}=captureSource(roots[0],true);
      const draft=suggestMapping(input);
      verify();
      process.stdout.write(format==='text'?textDraft(draft):JSON.stringify(draft)+'\n');
      process.exitCode=1;
      return;
    }
    if(rest[0]==='--summary') {
      const extra=rest.splice(6);
      const history=extra[0]==='--returns'?extra.splice(0,3):null;
      const store=!history && extra[0]==='--return-store'?extra.splice(0,2):null;
      check(!store || store.length===2);
      const record=extra.length===2 && extra[0]==='--record-return';
      const ask=extra.length===1 && extra[0]==='--ask-return';
      const receipt=extra.length===1 && extra[0]==='--last-return';
      check((!history || history.length===3) && (!extra.length || record || ask || (receipt && store)));
      check(!ask || (store && format==='text' && process.stdin.isTTY && process.stdout.isTTY),'RETURN_TERMINAL_REQUIRED');
      const guarded=rest.length===6 && rest[3]==='--context';
      check(!(store || history || record) || (guarded && (!record || format==='json' || store)));
      check((rest.length===3 || guarded) && rest[1]==='--pin');
      const context=guarded && readContext(rest[4],rest[5]);
      const {input,verify,inventoryPin}=captureSource(roots[0]);
      let result;
      try {result=inspectSource(input,rest[2]);}
      catch(error) {
        if(error.code==='EVIDENCE_CHANGED' && digest(canonical(input.contract))!==rest[2])
          throw new CollectionError('CONTRACT_PIN_INVALID');
        throw error;
      }
      // Validate the pinned context once, then compare the exact bytes and
      // recheck its age at each commit boundary. Never reuse a prior verdict.
      function confirm() {
        verify();
        if(guarded) {
          check(digest(boundedFile(rest[4],1048576))===rest[5],'EVIDENCE_CHANGED');
          const age=Date.now()-context.observedMs;
          check(age>=0 && age<=300000,'RUNTIME_CI_INVALID');
        }
      }
      if(guarded) {
        result.context=verifyContext(input,rest[2],context);
        result.review=reviewEvidence(result);
        if(store || history || record) {
          const {returnReview,returnLines,pinnedReturns,historyLimit}=await import('./return-review.js');
          const positions=record?returnPositions(extra[1],result.checks.length):null;
          let info;
          if(store) {
            const {storedReview}=await import('./return-store.js');
            try {
              info=await storedReview({root:store[1],contract:input.contract,current:result,positions,
                input:inventoryPin(),receiptOnly:receipt,verify:confirm,privateRoot,boundedFile,
                choose:ask?view=>promptReturn(result,view,returnLines):null});
            } catch(e) {
              if(e instanceof CollectionError && (e.code==='RUNTIME_CI_INVALID' || e.code.startsWith('RETURN_'))) throw e;
              throw new CollectionError('RETURN_STORE_INVALID');
            }
          } else {
            const read=()=>boundedFile(history[1],historyLimit,false,true);
            const bytes=history?read():null;
            const prior=history?await pinnedReturns(bytes,history[2],digest):null;
            info=await returnReview(input.contract,result,prior,positions,Date.now(),value=>digest(canonical(value)));
            if(history) check(bytes.equals(read()),'EVIDENCE_CHANGED');
          }
          if(ask && !info) {
            process.stdout.write('No return saved.\n');
            process.exitCode=result.decision==='INVESTIGATE'?1:result.decision==='INCOMPLETE'?2:0;
            return;
          }
          if(record || ask || receipt) {
            confirm();
            const action=receipt?'on file':info.replayed?'replayed · No new round':'recorded';
            process.stdout.write(format==='text'?'Local return '+info.round+' '+action+' · ['+info.positions.join('] [')+'] · '+
              info.revision+'\nEntry SHA-256 '+info.pin+'\nNo approval or merge.\n':JSON.stringify(info)+'\n');
            process.exitCode=1;
            return;
          }
          result.review.returns=info;
          result.review.returnLines=returnLines(info);
        }
      }
      confirm();
      process.stdout.write(format==='text'?textEvidence(result):JSON.stringify(result)+'\n');
      process.exitCode=result.decision==='INVESTIGATE'?1:result.decision==='INCOMPLETE'?2:0;
      return;
    }
    const review=rest.length===1 && rest[0]==='--review';
    if(review) rest.shift();
    let refresh;
    if(rest[0]==='--refresh') {
      check(rest.length===4 && rest[2]==='--pin');
      refresh=[roots[0],resolve(rest[1]),rest[3]];
      rest.length=0;
    }
    if(rest[0]==='--pair') {rest.shift();roots.push(resolve(rest.shift()));}
    const parent=rest[0]==='--export' ? resolve(rest.splice(0,2)[1]) : null;
    check(!rest.length);
    const file=process.env.CHANGEPLANE_IMPORT_SECRET;
    const key=file?boundedFile(file,32,true):crypto.getRandomValues(new Uint8Array(32));
    let report;
    try {
      report=refresh?await refreshEvidence(...refresh,key):await importSources(roots,key,parent);
      if(review) report.review=reviewEvidence(report);
    } finally { key.fill(0); }
    process.stdout.write(format==='text'?textEvidence(report):JSON.stringify(report)+'\n');
    process.exitCode=report.decision==='INVESTIGATE'?1:report.decision==='INCOMPLETE'?2:0;
  } catch(e) {
    const result=unavailable(e);
    if(e instanceof CollectionError && e.field) Object.assign(result,{field:e.field,row:e.row});
    process.stderr.write(format==='text'?'UNAVAILABLE · '+result.code+' · '+(result.field??'input')+' '+(result.row??'')+'\n'+result.message+'\n':JSON.stringify(result)+'\n');
    process.exitCode=2;
  }
}
