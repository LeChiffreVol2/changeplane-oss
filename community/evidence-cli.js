import { constants, openSync, closeSync, fstatSync, readSync, fsyncSync, lstatSync, mkdirSync,
  mkdtempSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { collectEvidence, displayEvidence, parseData, fingerprint } from './evidence.js';
import { inspectOutcome } from './outcome.js';
import { CollectionError, unavailable } from './transport.js';
import { digest } from './local-advisor.js';

const max=4194304;
function check(ok,code='INPUT_INVALID') { if(!ok) throw new CollectionError(code); }
export function boundedFile(file,limit=max,secret=false) {
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const s=fstatSync(fd);
    check(s.isFile() && (!secret || !(s.mode & 0o077) && s.size===32 && s.uid===process.getuid()));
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

export function readSource(root) {
  check(lstatSync(root).isDirectory());
  let remaining=max;
  function read(name,optional=false) {
    try {
      const bytes=boundedFile(join(root,name),remaining);
      remaining-=bytes.length;
      return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    } catch(e) {
      if(optional && e.code==='ENOENT') return null;
      throw e;
    }
  }
  const contract=parseData(read('contract.json')),pages=parseData(read('pages.json'));
  const ledger=read('ledger.json',true);
  check(Array.isArray(pages) && pages.length<=48);
  for(const [i,page] of pages.entries()) {
    check(Array.isArray(page?.streams) && page.streams.length<=40);
    for(const [j,stream] of page.streams.entries()) {
      for(const source of ['intents','attempts','observations']) if(stream?.[source]==='file') {
        const snapshot=source==='observations';
        const text=read(i+'-'+j+'-'+source+(snapshot?'.json':'.jsonl'),true);
        stream[source]=snapshot && text!==null?parseData(text):text;
      }
    }
  }
  return {contract,pages,ledger:ledger===null?null:parseData(ledger)};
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
    bytes.set(file,digest(data));
    stageHook();
    return digest(data);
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
    try {
      try { lstatSync(final); throw Object.assign(new Error(),{code:'EEXIST'}); }
      catch(e) { if(e.code!=='ENOENT') throw e; }
      renameSync(temp,final);
      sync(parent);
    } catch(e) {
      if(!['EEXIST','ENOTEMPTY'].includes(e.code)) throw e;
      privateRoot(final);
      if(values.length===2) for(const n of ['0','1']) privateRoot(join(final,n));
      for(const [file,hash] of bytes) check(digest(boundedFile(join(final,file)))===hash,'EVIDENCE_CHANGED');
    }
    return {pin,identity};
  } finally {rmSync(temp,{force:true,recursive:true});}
}

export async function importSources(roots,secret,parent) {
  check(roots.length===1 || roots.length===2);
  const packets=[];
  for(const root of roots) {
    const input=readSource(root);
    const packet=await collectEvidence(input,secret);
    check(isDeepStrictEqual(packet.report,inspectOutcome(...packet.values)),'OUTCOME_EFFECT_INVALID');
    packets.push({packet,source:await fingerprint(input)});
  }
  for(const [i,root] of roots.entries()) check(await fingerprint(readSource(root))===packets[i].source,'EVIDENCE_CHANGED');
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

export function textEvidence(r) {
  const lines=[r.decision];
  for(const t of r.targets??[r]) {
    const n=t.counters[1];
    lines.push('Issue #'+t.issue+' · '+t.revision+' · '+t.coverage.covered+'/'+t.coverage.total+' criteria',
      'Read '+n.rows+' rows · missing '+n.missing+' · dropped '+n.dropped+' · unconfirmed '+n.unconfirmed,
      ...t.checks.map(c=>'PR #'+c.pr+' · criterion '+c.criterion+' · '+c.owner+' · '+([...c.signals,...c.gaps].join(', ')||'observed')));
  }
  if(r.snapshot) lines.push('Snapshot '+r.snapshot.identity,'Manifest '+r.snapshot.pin);
  return [...lines,r.nextAction].join('\n')+'\n';
}
export async function runImport(args,format) {
  try {
    if(process.env.CHANGEPLANE_RUNTIME_TRUST_FILE!==undefined) throw new CollectionError('RUNTIME_SIGNATURE_INVALID');
    const [first,...rest]=args;
    check(first && format!=='compact');
    const roots=[resolve(first)];
    if(rest[0]==='--pair') {rest.shift();roots.push(resolve(rest.shift()));}
    const parent=rest[0]==='--export' ? resolve(rest.splice(0,2)[1]) : null;
    check(!rest.length);
    const file=process.env.CHANGEPLANE_IMPORT_SECRET;
    const key=file?boundedFile(file,32,true):crypto.getRandomValues(new Uint8Array(32));
    let report;
    try { report=await importSources(roots,key,parent); } finally { key.fill(0); }
    process.stdout.write(format==='text'?textEvidence(report):JSON.stringify(report)+'\n');
    process.exitCode=report.decision==='INVESTIGATE'?1:report.decision==='INCOMPLETE'?2:0;
  } catch(e) {
    const result=unavailable(e);
    if(e instanceof CollectionError && e.field) Object.assign(result,{field:e.field,row:e.row});
    process.stderr.write(format==='text'?'UNAVAILABLE · '+result.code+' · '+(result.field??'input')+' '+(result.row??'')+'\n'+result.message+'\n':JSON.stringify(result)+'\n');
    process.exitCode=2;
  }
}
