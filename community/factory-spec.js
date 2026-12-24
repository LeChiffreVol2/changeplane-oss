// Inert JSON representation of a restricted factory.yaml. No evaluation,
// includes, schema fetching, secret resolution or inferred API upgrades.
import { digest } from './local-advisor.js';
import { parseData } from './evidence.js';
import { canonical } from './portable.js';
import { boundedFile } from './evidence-cli.js';

const symbolic=s=>typeof s==='string' && /^[A-Za-z][\w-]{0,63}$/u.test(s);
const obj=o=>o && Object.getPrototypeOf(o)===Object.prototype;
const key=x=>digest('factory.reference.v1\0'+x);
const prose=s=>typeof s==='string' && s.trim().length>0 && s.length<=4096
  && !/[\u0000-\u0008\u000b-\u001f`$]|\b(?:secret|token|password|exec|curl|bash|sh|powershell)\b|:\/\/|\.\.\/|^\//iu.test(s);
export function inspectSpec(bytes) {
  const source=digest(bytes);
  const issues=[];
  const hold=(path,code)=>issues.push({path,code});
  const base={source,authority:'draft-only',accepted:false,executable:false,subset:'JSON linear blueprint'};
  const reject=reason=>({...base,status:'HOLD',issues:[{path:'root',code:reason}]});
  if(bytes.length>131072) return reject('SIZE');
  let s;
  try {s=parseData(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch {return reject('INVALID_JSON_OR_ALIAS');}
  const versions=new Map([['0.1','OFS 0.1'],['v1alpha1','Warp v1alpha1'],['v1alpha2','Warp v1alpha2']]);
  if(!obj(s)||!versions.has(s.schemaVersion)) return reject('VERSION');
  const fields=(v,allowed,path)=>{
    if(!obj(v)){hold(path,'SHAPE');return false;}
    for(const name of Object.keys(v)) if(!allowed.includes(name)) hold(path+'.unknown-'+key(name).slice(0,12),'UNMAPPED');
    return true;
  };
  fields(s,['schemaVersion','name','description','repositories','workerDefaults','blueprint'],'root');
  if(!symbolic(s.name)||s.description!==undefined&&!prose(s.description)) hold('root','NAME_OR_DESCRIPTION');
  if(!Array.isArray(s.repositories)||s.repositories.length!==1) hold('repositories','SELECT_ONE_REPOSITORY');
  const repo=s.repositories?.[0];
  if(!fields(repo,['owner','name','codeForge'],'repositories.0')||!symbolic(repo.owner)||!symbolic(repo.name)
    || repo.codeForge!==undefined&&repo.codeForge!=='github') hold('repositories.0','REVIEW_REPOSITORY');
  if(!fields(s.workerDefaults,['model'],'workerDefaults')||s.workerDefaults.model!=='auto') hold('workerDefaults','UNSUPPORTED');
  const blueprint=s.blueprint;
  if(!fields(blueprint,['worker','start','stages'],'blueprint')||blueprint.worker!=='foreman'||
    !fields(blueprint.start,['to'],'start')||!obj(blueprint.stages)) return reject('BLUEPRINT');
  const stages=Object.keys(blueprint.stages);
  if(!stages.length||stages.length>20||stages.some(n=>!symbolic(n)||n==='end')) return reject('STAGES');
  const tasks=[],visited=new Set();
  let cursor=blueprint.start.to;
  while(cursor!=='end') {
    if(typeof cursor!=='string'||!stages.includes(cursor)){hold('to','UNKNOWN_OR_CONDITIONAL');break;}
    if(visited.has(cursor)){hold('to','CYCLE');break;}
    visited.add(cursor);
    const stage=blueprint.stages[cursor],path='stage.'+tasks.length;
    if(!fields(stage,['worker','inputs','outputs','prompt','to','gates'],path)) break;
    const validWorker=symbolic(stage.worker);
    if(!validWorker) hold(path+'.worker','WORKER_REQUIRED');
    for(const name of ['inputs','outputs','prompt']) if(!prose(stage[name])) hold(path+'.'+name,'TEXT_REQUIRED_OR_UNSAFE');
    const gates=[];
    if(stage.gates!==undefined) {
      if(!obj(stage.gates)||!Object.keys(stage.gates).length||Object.keys(stage.gates).length>20) hold(path+'.gates','SHAPE');
      else for(const [name,gate] of Object.entries(stage.gates)) {
        const ref=path+'.gate.'+gates.length;
        if(!fields(gate,['prompt','outputs'],ref)||!symbolic(name)||!prose(gate.prompt)||!prose(gate.outputs)) hold(ref,'REVIEW_GATE');
        else gates.push({ref:key(name),question:key(gate.prompt),criterion:key(gate.outputs),humanRequired:true});
      }
    }
    tasks.push({stage:key(cursor),worker:validWorker?key(stage.worker):null,
      task:prose(stage.prompt)?key(stage.prompt):null,criterion:prose(stage.outputs)?key(stage.outputs):null,
      inputs:prose(stage.inputs)?key(stage.inputs):null,dependsOn:tasks.length?[tasks.at(-1).stage]:[],gates});
    cursor=stage.to;
  }
  if(visited.size!==stages.length) hold('stages','UNREACHABLE');
  const draft={version:versions.get(s.schemaVersion),repository:symbolic(repo?.owner)&&symbolic(repo?.name)?
    key(repo.owner+'/'+repo.name):null,tasks};
  return {...base,status:issues.length?'HOLD':'DRAFT',issues,draft,draftDigest:digest(canonical(draft))};
}
export const readSpec=file=>inspectSpec(boundedFile(file,131072));
