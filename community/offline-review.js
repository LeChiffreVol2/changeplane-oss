import { boundedFile,readSource } from './evidence-cli.js';
import { parseData,fingerprint } from './evidence.js';
import { guardHealth,salesReadiness } from './readiness.js';
import { shadow,persistReceipt,reconcileShadow,draftRegression,verifyReceipt,history } from './shadow.js';
import { readSpec } from './factory-spec.js';
import { CollectionError } from './portable.js';

const read=file=>parseData(new TextDecoder('utf-8',{fatal:true}).decode(boundedFile(file)));
export async function offlineReview(args) {
  const [action,file,output]=args;
  if(args.length===2 && action==='spec') return readSpec(file);
  if(args.length===2 && action==='health') return guardHealth(read(file));
  if(args.length===2 && action==='sales-drill') {
    const {ledger,asOf,scale}=read(file);
    return salesReadiness(ledger,new Date(asOf),scale);
  }
  if(process.env.CHANGEPLANE_RUNTIME_TRUST_FILE!==undefined) throw new CollectionError('RUNTIME_SIGNATURE_INVALID');
  if(!['shadow','compare','draft','history'].includes(action)||!file||args.length!==(action==='shadow'?3:2)) throw new CollectionError('INPUT_INVALID');
  const key=boundedFile(process.env.CHANGEPLANE_SHADOW_SECRET,32,true);
  try {
    if(action==='shadow') {
      const input=readSource(file);
      const entry=await shadow(input,key,{enabled:true,cohort:'local'});
      if(await fingerprint(input)!==await fingerprint(readSource(file))) throw new CollectionError('EVIDENCE_CHANGED');
      const saved=persistReceipt(output,entry,key);
      return {decision:saved.body.decision,receipt:saved.body.id,scope:saved.body.binding.scope,tag:saved.tag,
        recordedAt:saved.body.recordedAt,authority:'advisory'};
    }
    const request=read(file);
    if(action==='draft') return draftRegression(request.entry,key,request.judgment);
    const current=verifyReceipt(request.current,key).binding;
    if(action==='history') {
      if(!Array.isArray(request.sources)||request.sources.length>1000) throw new CollectionError('INPUT_INVALID');
      const drafts=request.sources.map(item=>draftRegression(item.entry,key,item.judgment));
      if(drafts.some(d=>d.binding.scope!==current.scope)) throw new CollectionError('EVIDENCE_CHANGED');
      return {versions:history(drafts,current,request.rollbackVersion),authority:'advisory'};
    }
    return reconcileShadow(request.entries,request.judgments,key,current);
  } finally {key.fill(0);}
}
