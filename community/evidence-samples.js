// Synthetic source systems. The ledger is captured from the producer
// boundaries before any extraction faults, page loss or reordering.
import { deliveryHash, fingerprint } from './evidence.js';
import { returnReview } from './return-review.js';

export const sourceColumns = {
  intents:{seq:'position',lane:'account',id:'orderId',at:'createdMs'},
  attempts:{seq:'offset',lane:'route',id:'tryId',at:'sentMs',intent:'request',trace:'traceRef',ack:'received'},
  observations:{seq:'ordinal',lane:'partition',id:'eventKey',at:'observedMs',kind:'recordType',link:'foreignKey',value:'objectRef'},
};
const types={A:['cardinality','duration'],P:['cardinality'],C:Array(4).fill('cardinality'),D:['identity'],T:['cardinality']};
export async function sourceExample(type='P',variant='duplicate',seed=1,targetId='primary',round=0) {
  const hash=label=>fingerprint([seed,label]);
  const suffix=round?'-round-'+round:'';
  const revision=(await hash('head'+suffix)).slice(0,40);
  const tasks=await Promise.all(Array.from({length:type==='C'?2:1},async (_,i)=>({
    task:'work-'+i,state:'merged',pullRequest:31+i+round*2,owner:i?'Release owner':'Service owner',
    headSha:(await hash('head'+i+suffix)).slice(0,40),mergeCommitSha:(await hash('merge'+i+suffix)).slice(0,40),
    acceptanceCriteria:types[type].slice(2*i,2*i+2).map(k=>k==='duration'?'Finish within one second.':
      k==='identity'?'Preserve each delivery identity.':'Store exactly one result.'),
  })));
  const delivery={kind:'changeplane.issue-delivery',repository:'example/local',repositoryId:42,issue:7,
    issueId:437,issueRevision:await hash('issue'),planDigest:await hash('plan'),baseSha:revision,policySha:revision,
    readyForAcceptance:true,blockers:[],tasks};
  delivery.digest=await deliveryHash(delivery);
  const checks=types[type].map((kind,i)=>({operation:'operation'+(type==='C'?i:0),task:tasks[Math.floor(i/2)].task,
    criterion:i%2,kind,limit:kind==='identity'?null:kind==='duration'?1000:1}));
  const periods=await Promise.all([0,1].map(async index=>{
    const startMs=1690000000000+index*(100000+round*200000)+seed*100;
    return {revision:index?revision:(await hash('old')).slice(0,40),build:'build'+index+(index?suffix:''),artifact:await hash('artifact'+index+(index?suffix:'')),
      generation:1+index*(1+round),startMs,endMs:startMs+100000};
  }));
  const contract={version:1,trust:'local',unit:'ms',delivery,service:'orders',environment:'test',targetId,periods,
    mapping:structuredClone(sourceColumns),checks,lanes:{east:['team1','account1','web','store'],west:['team2','account1','web','store']}};
  const contractHash=await fingerprint(contract), pages=[],ledger=[];
  for(const [index,p] of periods.entries()) {
    for(let half=0;half<2;half++) {
      const head={...p,index,contractHash,startMs:p.startMs+half*50000,endMs:p.startMs+(half+1)*50000};
      const page={...head,closed:true,dropped:0,traffic:100,streams:[]};
      const control={...head,counts:{}};
      for(const [slot,operation] of [...new Set(checks.map(c=>c.operation))].entries()) {
        const jobs=[], attempts=[], snapshot=[];
        const add=(bucket,row)=>{if(row.time>=head.startMs && row.time<head.endMs) bucket.push(row);};
        for(let i=0;i<20+seed%3;i++) {
          const lane=i%2?'west':'east', id='job'+Math.floor(i/2);
          const focus=slot===0 && i===0;
          const bad=index && focus && ['duplicate','partialBad'].includes(variant);
          const t=p.startMs+(i%4===0?49000:2000+i*500);
          add(jobs,{time:t,lane,id});
          const tries=type==='P' && focus?4:type==='D'?3:1;
          const receipts=new Map();
          for(let k=0;k<tries;k++) {
            const attempt=id+'-run'+k;
            const time=t+50+k*400;
            add(attempts,{time,lane,id:attempt,intent:id,trace:'worker'+k,ack:k===tries-1});
            if(type==='D') add(snapshot,{time:time+25,lane,id:'receipt'+attempt,kind:'receipt',link:attempt,
              value:'delivery'+id+(bad&&k?'-'+k:'')});
            else if(!(index && focus && variant==='zero')) {
              receipts.set(id+'-result',1);
              if(bad) receipts.set(id+'-second',1);
            }
          }
          const observe=(kind,delay,value=null)=>add(snapshot,{time:t+delay,lane,id:id+'-'+kind+'-'+(value??'event'),kind,link:id,value});
          for(const value of receipts.keys()) observe('result',1500,value);
          if(type==='A') { observe('callback',1520); observe('terminal',bad || (index && focus && variant==='lateCallback')?3020:2000); }
          observe('end',3600);
        }
        const encode=(rows,map)=>rows.map((r,i)=>Object.fromEntries(Object.entries(map).map(([key,value])=>
          [value,key==='seq'?i+1:key==='at'?r.time:r[key]])));
        const jsonl=(rows,map)=>encode(rows,map).map(r=>JSON.stringify(r)).join('\n');
        control.counts[operation]={intents:jobs.length,attempts:attempts.length,observations:snapshot.length};
        if(index && slot && ['partial','partialBad'].includes(variant)) continue;
        page.streams.push({operation,intents:jsonl(jobs,sourceColumns.intents),attempts:jsonl(attempts,sourceColumns.attempts),
          observations:index&&variant==='ack'?null:encode(snapshot,sourceColumns.observations)});
      }
      ledger.push(control);
      pages.push(page);
    }
  }
  if(variant==='stale') delivery.tasks[0].headSha=(await hash('new')).slice(0,40);
  if(variant==='missing') pages.pop();
  if(variant==='late') pages.at(-1).closed=false;
  if(variant==='schema') contract.mapping.attempts.trace='newTrace';
  return {contract,pages,ledger};
}

// The requests belong only to this synthetic story. Never derive operator
// intent from a finding or publish a receipt for an example.
export async function repeatExample(evaluate) {
  let history=null;
  const steps=[];
  for(const [i,[variant,positions]] of [
    ['duplicate',[1]],['partial',[2,3,4]],['duplicate',null],
  ].entries()) {
    const raw=await sourceExample('C',variant,1,'primary',i);
    const time=raw.contract.periods[1].endMs+100;
    const report=await evaluate(raw,time);
    const review=await returnReview(raw.contract,report,history,positions,time);
    steps.push({revision:report.revision,decision:report.decision,coverage:report.coverage,positions});
    if(!positions) return {steps,report,review};
    history=review;
  }
}
