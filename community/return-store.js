// Node-only operator storage. The caller must evaluate the current export
// and recheck the independent CI context immediately before publication.
import {constants,openSync,closeSync,fsyncSync,lstatSync,mkdirSync,mkdtempSync,
  realpathSync,opendirSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {hash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {canonical,CollectionError} from './portable.js';
import {historyLimit,readReturnLog,returnReview,roundName,sealName,stagingName} from './return-review.js';

const sha=bytes=>hash('sha256',bytes);
const identify=value=>sha(canonical(value));
const check=ok=>{if(!ok) throw new CollectionError('EVIDENCE_CHANGED');};
function sync(dir) {
  const fd=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try {fsyncSync(fd);} finally {closeSync(fd);}
}
function list(dir,limit) {
  const items=[],handle=opendirSync(dir);
  try {
    let item;
    while((item=handle.readSync())) {
      check(items.length<limit);
      items.push(item.name);
    }
    return items.sort();
  } finally {handle.closeSync();}
}

export async function storedReview({root,contract,current,positions,input,verify,privateRoot,boundedFile,
  now=Date.now(),stage=()=>{},choose=null,receiptOnly=false}) {
  // Never follow a link, initialize missing state on a read, or write into
  // the source checkout. The operator supplies a dedicated private directory.
  check(!receiptOnly || (!positions && !choose));
  try {
    check(isAbsolute(root) && resolve(root)===root && realpathSync(root)===root);
    for(let dir=root;;dir=dirname(dir)) {
      try {lstatSync(join(dir,'.git'));check(false);} catch(e){if(e.code!=='ENOENT') throw e;}
      if(dirname(dir)===dir) break;
    }
    privateRoot(root);
  } catch {throw new CollectionError('RETURN_FOLDER_INVALID');}
  const identity=lstatSync(root,{bigint:true});
  function stable() {
    privateRoot(root);
    const s=lstatSync(root,{bigint:true});
    check(s.dev===identity.dev && s.ino===identity.ino);
  }
  const load=async ()=>{
    stable();
    const names=list(root,64);
    let disappeared=false;
    for(const name of names) {
      const path=join(root,name);
      try {privateRoot(path);}
      catch(error) {
        // A competing writer can discard its own unpublished directory
        // between enumeration and lstat. It can also rename it into a
        // published round, so reconcile the committed names below.
        if(error.code!=='ENOENT' || !stagingName(name)) throw error;
        disappeared=true;
      }
      if(name.startsWith('seal-')) check(!list(path,0).length);
    }
    if(disappeared) {
      const committed=name=>!stagingName(name);
      check(isDeepStrictEqual(names.filter(committed),list(root,64).filter(committed)));
    }
    const state=await readReturnLog(names,(name,left)=>{
      const dir=join(root,name);
      check(isDeepStrictEqual(list(dir,1),['entry.json']));
      return boundedFile(join(dir,'entry.json'),left,false,true);
    },sha,Boolean(positions));
    stable();
    return state;
  };
  const prior=await load();
  const rounds=prior.history?.rounds??[], last=rounds.at(-1);
  if(!last && !positions && !choose) throw new CollectionError('RETURN_STORE_EMPTY');
  const sameRevision=!positions && last?.revision===current.revision;
  if(receiptOnly && last.revision!==current.revision) throw new CollectionError('RETURN_REVISION_MISMATCH');
  if(receiptOnly || sameRevision) {
    check(last.revision===current.revision && Array.isArray(last.positions));
    positions=last.positions;
  }
  if(choose && !sameRevision) {
    check(!positions && !prior.pending);
    const preview=prior.history?await returnReview(contract,current,prior.history,null,now,identify):null;
    check(isDeepStrictEqual(prior,await load()));
    verify();
    positions=await choose(preview);
    // A terminal may stay open across a concurrent edit or CI expiration.
    check(isDeepStrictEqual(prior,await load()));
    verify();
    if(!positions) return null;
    now=Date.now();
  }
  const replay=positions && last?.revision===current.revision;
  if(prior.pending) check(replay);
  if(replay) check(Array.isArray(last.positions));
  const earlier=replay?(rounds.length===1?null:{...prior.history,rounds:rounds.slice(0,-1)}):prior.history;
  const result=await returnReview(contract,current,earlier,replay?last.positions:positions,replay?last.returnedAtMs:now,identify);
  if(!positions) {
    check(isDeepStrictEqual(prior,await load()));
    verify();
    return result;
  }
  const n=result.rounds.length;
  let pin=prior.pin;
  const receipt=()=>({kind:'changeplane.local-return',round:n,revision:current.revision,pin,
    positions:result.rounds.at(-1).positions,replayed:Boolean(replay && !receiptOnly),...(receiptOnly?{readOnly:true}:{}),
    acceptanceAuthorized:false,mergeAuthorized:false});
  if(replay) {
    // Reconstruct a legacy receipt without rewriting its sealed bytes.
    if(!Object.hasOwn(last,'buildPin')) {
      check(rounds.every(r=>!Object.hasOwn(r,'buildPin')));
      delete result.rounds.at(-1).buildPin;
    }
    check(prior.input===input && last.returnedAtMs<=now && isDeepStrictEqual(result,prior.history));
    check(isDeepStrictEqual(prior,await load()));
    verify();
    if(receiptOnly) return receipt();
    if(sameRevision) throw new CollectionError('RETURN_ALREADY_RECORDED');
    if(!isDeepStrictEqual(positions,last.positions))
      throw new CollectionError(prior.pending?'RETURN_STORE_INVALID':'RETURN_CONFLICT');
  } else {
    check(!receiptOnly);
    const bytes=Buffer.from(JSON.stringify({version:1,scope:result.scope,previous:prior.pin,
      input,round:result.rounds.at(-1)})+'\n');
    check(prior.total+bytes.length<=historyLimit);
    pin=sha(bytes);
    const temp=mkdtempSync(join(root,'.pending-'));
    try {
      writeFileSync(join(temp,'entry.json'),bytes,{mode:0o600,flag:'wx',flush:true});
      sync(temp);
      stage('prepared');
      check(isDeepStrictEqual(prior,await load()));
      verify();
      // The destination is always nonempty once published. Concurrent
      // writers cannot replace a winner, even on the first return.
      renameSync(temp,join(root,roundName(n)));
    } finally {
      stable();
      rmSync(temp,{force:true,recursive:true});
    }
    stage('published');
  }
  sync(root);
  const marker=join(root,sealName(n,pin));
  if(!replay || prior.pending) {
    const saved=await load();
    check(saved.pin===pin && saved.input===input && isDeepStrictEqual(saved.history,result));
    verify();
    try {mkdirSync(marker,{mode:0o700});} catch(e){if(e.code!=='EEXIST') throw e;}
    stage('sealed');
  }
  sync(marker);
  sync(root);
  const saved=await load();
  check(saved.pin===pin && !saved.pending && isDeepStrictEqual(saved.history,result));
  verify();
  return receipt();
}
