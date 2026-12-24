// Same code in the browser and Node. No file, URL, evaluation or network APIs.
import { canonical, minimumSamples, CollectionError } from './portable.js';
import { effectLimits, prepareEffects, effectBuckets, measureEffects, startJob, checkConstraints } from './effect-engine.js';
import { deliveryCriteria, summarize } from './outcome-core.js';

const encoder = new TextEncoder();
const hex = bytes => [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
const digestText = async text => hex(await crypto.subtle.digest('SHA-256',encoder.encode(text)));
export const fingerprint = value => digestText(canonical(value));
const plain = x => x && Object.getPrototypeOf(x)===Object.prototype;
const exact = (x,keys) => plain(x) && Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k));
const safe = s => typeof s==='string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/u.test(s);
const identifier = /^[a-zA-Z0-9_.:-]{1,128}$/u;
const id = s => typeof s==='string' && identifier.test(s);
const integer = n => Number.isSafeInteger(n) && n>=0;
const sha = (s,n) => typeof s==='string' && s.length===n && /^[0-9a-f]+$/u.test(s);
const requireData = (ok,code='SOURCE_SCHEMA',field='schema',row=0) => {
  if (!ok) throw Object.assign(new CollectionError(code),{field,row});
};
const bounded = yes => requireData(yes,'COLLECTION_LIMIT');
const matches = ok => requireData(ok,'EVIDENCE_CHANGED','revision');
const sources = ['intents','attempts','observations'];
export const columns = {
  intents:['seq','lane','id','at'],
  attempts:['seq','lane','id','at','intent','trace','ack'],
  observations:['seq','lane','id','at','kind','link','value'],
};

export function parseData(text, integersOnly=false) {
  bounded(typeof text==='string' && encoder.encode(text).length<=effectLimits.bytes);
  let parsed;
  try { parsed=JSON.parse(text); } catch { requireData(false); }
  // A byte-identical JSON round trip proves unique keys and exact spelling.
  // Check the same shape, depth and integer constraints without tokenizing
  // compact device exports a second time. All other spellings use the lexer.
  if (integersOnly) {
    const visit=(value,depth)=>{
      if (value===null || typeof value!=='object') {
        if (typeof value==='number') requireData(Number.isSafeInteger(value) && value>=0);
        return;
      }
      bounded(depth<=24);
      if (Array.isArray(value)) {
        for (const item of value) visit(item,depth+1);
      } else {
        for (const name of Object.keys(value)) {
          requireData(name!=='__proto__' && name!=='constructor' && name!=='prototype');
          visit(value[name],depth+1);
        }
      }
    };
    visit(parsed,1);
    if (JSON.stringify(parsed)===text.trim()) return parsed;
  }
  // JSON.parse accepts duplicate object keys. Reject them before mapping.
  const stack=[];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/gu)) {
    if (token==='{' || token==='[') stack.push(new Set());
    else if (token==='}' || token===']') stack.pop();
    else if (integersOnly && token[0]!=='"') {
      // JSON.parse can round a non-integer to a valid ID, time or count.
      requireData(/^\d+$/u.test(token) && Number.isSafeInteger(Number(token)));
    } else if (token.endsWith(':')) {
      const key=JSON.parse(token.slice(0,-1));
      requireData(!stack.at(-1).has(key) && !['__proto__','constructor','prototype'].includes(key));
      stack.at(-1).add(key);
    }
    bounded(stack.length<=24);
  }
  return parsed;
}
export const parseSourceData=text=>parseData(text,true);

export function deliveryBody({repositoryId,issue,issueId,issueRevision,planDigest,baseSha,policySha,tasks,blockers}) {
  return {repositoryId,issue,issueId,issueRevision,planDigest,baseSha,policySha,tasks,blockers};
}

export const deliveryHash = async delivery => fingerprint(deliveryBody(delivery));

export function reviewMapping(mapping) {
  requireData(exact(mapping,sources),'SOURCE_MAPPING','columns');
  for(const name of sources) {
    const fields=mapping[name], keys=columns[name];
    requireData(exact(fields,keys) && new Set(Object.values(fields)).size===keys.length
      && Object.values(fields).every(v=>safe(v) && !['constructor','prototype','__proto__'].includes(v)),
      'SOURCE_MAPPING',name);
  }
  return mapping;
}

function fieldsFor(row,map,index) {
  requireData(exact(row,Object.values(map)),'SOURCE_MAPPING','columns',index);
  const out=Object.fromEntries(Object.entries(map).map(([key,value])=>[key,row[value]]));
  for(const [k,v] of Object.entries(out)) {
    const good = k==='at' ? integer(v) : k==='seq' ? integer(v) && v>=1 && v<=effectLimits.rows
      : k==='ack' ? typeof v==='boolean' : k==='value' && v===null || id(v);
    requireData(good,'SOURCE_MAPPING',k,index);
  }
  return out;
}

function decode(raw,source) {
  if(raw===null) return [];
  if(source==='observations') {
    requireData(Array.isArray(raw));
    return raw;
  }
  requireData(typeof raw==='string');
  if (!raw.length) return [];
  const lines=raw.replace(/\r?\n$/u,'').split(/\r?\n/u);
  bounded(lines.length<=effectLimits.rows);
  return lines.map((line,i)=>{
    try { return parseSourceData(line); } catch { requireData(false,'SOURCE_MAPPING',source,i+1); }
  });
}

// Keep the exact signed-over task fields. Extra provider context (for
// example an issue receipt) is unnecessary in a local evidence export.
function localDelivery(input) {
  const fields=['kind','repository','repositoryId','issue','issueId','issueRevision','planDigest',
    'baseSha','policySha','tasks','blockers','digest','readyForAcceptance'];
  const metadata=['issueState','issueStateReason','confirmed','receipt','confirmationRequired',
    'authority','nextAction','limitation'];
  requireData(Object.keys(input).every(k=>fields.includes(k)||metadata.includes(k)));
  const result=Object.fromEntries(fields.map(k=>[k,input[k]]));
  const taskFields=['task','state','pullRequest','headSha','mergeCommitSha','acceptanceCriteria','owner'];
  requireData(Array.isArray(result.tasks) && result.tasks.every(t=>plain(t) &&
    Object.keys(t).every(k=>taskFields.includes(k)) &&
    (t.owner===undefined||['Service owner','Release owner','Repository owner'].includes(t.owner))));
  return result;
}

export function reviewedLanes(c) {
  const lanes=Object.entries(c.lanes);
  for(const [name,parts] of lanes) requireData(id(name) && Array.isArray(parts) && parts.length===4 && parts.every(id));
  return lanes;
}

function validatePeriods(c) {
  requireData(Array.isArray(c.periods) && c.periods.length===2 && safe(c.targetId) && safe(c.service) && safe(c.environment));
  for(const p of c.periods) requireData(exact(p,['revision','build','artifact','generation','startMs','endMs'])
    && sha(p.revision,40) && sha(p.artifact,64) && id(p.build) && integer(p.generation) && p.generation>0
    && integer(p.startMs) && integer(p.endMs) && p.startMs<p.endMs && p.endMs<=Date.now());
  const [a,b]=c.periods;
  matches(a.revision!==b.revision && b.revision===c.delivery.baseSha && a.endMs<=b.startMs && a.generation<b.generation);
}

export function normalizeEvidence(input,secret,sign) {
  return normalize(input,secret,sign);
}

// A session is for one operator, one contract and sequential JSON captures.
// Neither work counters nor memo entries are read from the supplied evidence.
export function evidenceSession(secret,sign) {
  requireData(secret instanceof Uint8Array && secret.length===32);
  const key=new Uint8Array(secret);
  let previous=null, active=false, closed=false;
  return {
    async read(input,pin) {
      requireData(!closed && !active,'SESSION_UNAVAILABLE');
      active=true;
      try {
        matches(sha(pin,64) && (!previous || previous.pin===pin));
        const current={pin,pages:new Map()};
        const work={reusedPages:0,normalizedPages:0,reusedPeriods:0};
        const packet=await normalize(input,key,sign,{previous,current,work});
        const {observe,...values}=packet;
        const report=observe();
        previous=current;
        return {...values,report,work};
      } catch(error) {
        // Never silently switch revisions or continue after a failed import.
        closed=true; key.fill(0); previous=null;
        throw error;
      } finally { active=false; }
    },
    close() {
      requireData(!active,'SESSION_UNAVAILABLE');
      closed=true; key.fill(0); previous=null;
    },
  };
}

export function reviewContract(c,expectedDelivery,scopes) {
  requireData(exact(c,['version','trust','unit','delivery','targetId','service','environment','periods','mapping','checks','lanes'])
    && c.version===1 && c.unit==='ms' && c.trust==='local' && plain(c.delivery));
  const mapping=reviewMapping(c.mapping);
  const d=localDelivery(c.delivery);
  const remaining=deliveryCriteria(d,undefined,expectedDelivery);
  validatePeriods(c);
  requireData(plain(c.lanes) && Object.keys(c.lanes).length>0 && Object.keys(c.lanes).length<=effectLimits.scopes);
  requireData(Array.isArray(c.checks) && c.checks.length>0 && c.checks.length<=effectLimits.checks);
  const refs=[], ops=new Set();
  const checks=c.checks.map(rule=>{
    const options=plain(rule) && Object.hasOwn(rule,'constraints');
    requireData(exact(rule,['operation','task','criterion','kind','limit',...(options?['constraints']:[])]) && safe(rule.operation)
      && safe(rule.task) && integer(rule.criterion) && ['identity','duration','cardinality'].includes(rule.kind)
      && (rule.kind==='identity'?rule.limit===null:integer(rule.limit) && rule.limit>0));
    const {operation,task,criterion,kind,limit}=rule;
    const ref=remaining.get(task+':'+criterion);
    requireData(ref && remaining.delete(task+':'+criterion));
    if(options) checkConstraints(rule);
    refs.push(ref);
    ops.add(operation);
    return {operation,task,criterion,effect:{kind,scopes,...(options?{constraints:rule.constraints}:{}),
      ...(kind==='identity'?{}:kind==='duration'?{maxMs:limit}:{limit})}};
  });
  const [b,a]=c.periods;
  const plan={service:c.service,environment:c.environment,deliveryDigest:d.digest,baseline:b.revision,checks,
    effectPolicy:{trust:'local',targetId:c.targetId,baseline:period(b),candidate:period(a)}};
  return {mapping,d,remaining,ops,refs,plan,a,b};
}

const period=({startMs,endMs})=>({startMs,endMs});
const pageKey=p=>[p.index,p.startMs,p.endMs].join('/');
const counter=()=>({rows:0,duplicates:0,missing:0,unconfirmed:0,dropped:0});

export function inventory(c,pages,ledger,ops,contractHash,mapping) {
  const totals=new Map(), seen=new Map(), counters=[counter(),counter()];
  function boundary(p) {
    requireData([0,1].includes(p.index) && integer(p.startMs) && integer(p.endMs) && p.startMs<p.endMs);
    const period=c.periods[p.index];
    matches(p.contractHash===contractHash && p.startMs>=period.startMs && p.endMs<=period.endMs
      && p.revision===period.revision && p.artifact===period.artifact && p.build===period.build && p.generation===period.generation);
  }
  const head=['index','startMs','endMs','contractHash','revision','artifact','build','generation'];
  requireData(Array.isArray(pages) && (ledger===null || Array.isArray(ledger)));
  bounded(pages.length<=48 && (ledger??[]).length<=48);
  // Diagnose a column mismatch before rejecting the changed contract pin.
  // This only validates structure. It cannot grant trust to the new mapping.
  let scanned=0;
  for (const page of pages) {
    requireData(Array.isArray(page?.streams) && page.streams.length<=ops.size);
    for (const stream of page.streams) for (const source of sources) {
      const raw=stream?.[source];
      if(raw===null || raw==='' || Array.isArray(raw) && !raw.length) continue;
      if(typeof raw==='string') {
        if(!raw.endsWith('\n')) scanned++;
        for(let pos=raw.indexOf('\n');pos>=0;pos=raw.indexOf('\n',pos+1)) scanned++;
      } else {
        requireData(Array.isArray(raw));
        scanned+=raw.length;
      }
      bounded(scanned<=effectLimits.rows);
      if(mapping) {
        const first=typeof raw==='string'?parseSourceData(raw.split('\n',1)[0]):raw?.[0];
        fieldsFor(first,mapping[source],1);
      }
    }
  }
  for(const p of ledger??[]) {
    requireData(exact(p,[...head,'counts']) && plain(p.counts));
    boundary(p);
    requireData(!totals.has(pageKey(p)));
    for(const [op,n] of Object.entries(p.counts)) requireData(ops.has(op) && exact(n,sources)
      && Object.values(n).every(x=>integer(x) && x<=effectLimits.rows));
    totals.set(pageKey(p),p);
  }
  for(const idx of [0,1]) {
    const spans=[...totals.values()].filter(p=>p.index===idx).sort((x,y)=>x.startMs-y.startMs);
    for(let i=1;i<spans.length;i++) requireData(spans[i].startMs>=spans[i-1].endMs);
  }
  for(const page of pages) {
    requireData(exact(page,[...head,'closed','dropped','traffic','streams']) && typeof page.closed==='boolean'
      && integer(page.dropped) && page.dropped<=10000 && integer(page.traffic) && page.traffic<=100
      && Array.isArray(page.streams) && page.streams.length<=ops.size);
    boundary(page);
    const {index}=page, pk=pageKey(page);
    const count=counters[index];
    if (seen.has(pk)) {
      const prior=seen.get(pk);
      requireData(JSON.stringify(prior)===JSON.stringify(page) || canonical(prior)===canonical(page));
      count.duplicates++;
      continue;
    }
    seen.set(pk,page);
  }
  for(const [pk,p] of totals) if(!seen.has(pk)) {
    const count=counters[p.index];
    count.unconfirmed++;
    count.missing+=Object.values(p.counts).flatMap(Object.values).reduce((n,v)=>n+v,0);
    // An independently recorded empty page still requires a matching export.
    requireData(![...seen.values()].some(w=>w.index===p.index && w.startMs<p.endMs && p.startMs<w.endMs),'SOURCE_SEQUENCE');
  }
  return {counters,totals,seen};
}

// Source rows are flat. Every accepted scalar is a number, boolean, null
// or an identifier without commas. With exact mapped fields, a repeated
// JSON member necessarily contributes at least one extra comma. Use the
// full parser for exceptional lines to retain its diagnostics.
function sourceRows(stream,source,map,lanes,page,declared,count,target,kinds) {
  const input=stream[source];
  const snapshot=source==='observations', attempt=source==='attempts';
  requireData(input===null || (snapshot?Array.isArray(input):typeof input==='string'));
  const rows=input===null || input==='' ? [] : snapshot ? input : input.split('\n');
  if(!snapshot && rows.at(-1)==='') rows.pop();
  const keys=Object.values(map);
  const size=keys.length;
  // Summary mode only needs to spot repeats, not sort or materialize
  // normalized rows. Keep references in sequence order for dense inputs.
  const positions=target?null:new Map();
  const dense=target?new Array(rows.length):null;
  const identity=target && kinds.has('identity');
  let sparse,unique=0;
  // Numbers with a sign, fraction or exponent need the lexical check.
  // One scan per stream keeps the common integer path out of the regexp.
  const exceptional=!snapshot && input && /:\s*-|\d[.Ee]/u.test(input);
  for(let i=0;i<rows.length;i++) {
    let r=rows[i];
    if(!snapshot) {
      try {
        let commas=0;
        for(let j=r.indexOf(',');j>=0;j=r.indexOf(',',j+1)) commas++;
        r=commas===size-1 && !(exceptional && /:\s*(?:-|\d+[.Ee])/u.test(r))?JSON.parse(r):parseSourceData(r);
      } catch { requireData(false,'SOURCE_MAPPING',source,i+1); }
    }
    const names=plain(r) && Object.keys(r);
    requireData(names && names.length===size,'SOURCE_MAPPING','columns',i+1);
    for(let j=0;j<size;j++) if(names[j]!==keys[j]) requireData(Object.hasOwn(r,keys[j]),'SOURCE_MAPPING','columns',i+1);
    const seq=r[map.seq],lane=r[map.lane],name=r[map.id],at=r[map.at];
    const scope=lanes.get(lane);
    requireData(integer(seq) && seq>0 && seq<=effectLimits.rows,'SOURCE_MAPPING','seq',i+1);
    requireData(scope && integer(at) && at>=page.startMs && at<page.endMs,'SOURCE_MAPPING','lane',i+1);
    requireData(id(name),'SOURCE_MAPPING','id',i+1);
    requireData(declared===undefined || seq<=declared,'SOURCE_SEQUENCE','seq',i+1);
    if(attempt) {
      requireData(id(r[map.intent]) && id(r[map.trace]) && typeof r[map.ack]==='boolean','SOURCE_MAPPING','attempts',i+1);
    } else if(snapshot) {
      const kind=r[map.kind], value=r[map.value];
      requireData(id(r[map.link]) && (kind==='result'?id(value):kind==='receipt'?value===null||id(value):
        (kind==='callback'||kind==='terminal'||kind==='end') && value===null),'SOURCE_MAPPING','kind',i+1);
    }
    const prior=target ? (seq<=dense.length?dense[seq-1]:sparse?.get(seq)) : positions.get(seq)?.value;
    if(prior!==undefined) {
      requireData(canonical(prior)===canonical(r),'SOURCE_CONFLICT','seq',i+1);
      count.duplicates++;
      continue;
    }
    unique++;
    if(!target) positions.set(seq,{value:r,scope,line:i+1});
    else {
      if(seq<=dense.length) dense[seq-1]=r;
      else (sparse??=new Map()).set(seq,r);
      const key=scope+'/'+name, previousSize=target.size;
      if(snapshot) {
        const kind=r[map.kind],link=r[map.link],value=r[map.value];
        const rule=kind==='result'?'cardinality':kind==='receipt'?'identity':kind==='end'?null:'duration';
        requireData(!rule||kinds.has(rule),'OUTCOME_EFFECT_INVALID');
        target.set(key,{atMs:at,scope,kind,value,intent:link,attempt:link});
      } else if(attempt) target.set(key,{atMs:at,scope,id:name,intent:r[map.intent],ack:r[map.ack]});
      else target.set(key,startJob(scope,at,identity));
      // Only this invocation owns the index. Discard the entire reduction
      // on collision, before any measurement is taken.
      requireData(target.size>previousSize,'SOURCE_CONFLICT','id',i+1);
    }
  }
  const expected=declared??unique;
  count.rows+=unique;
  count.missing+=expected-unique;
  const complete=declared!==undefined && unique===expected && input!==null;
  if(!complete) count.unconfirmed++;
  return {positions,unique,complete,count:expected};
}

function absentOperations(ops,used,count,control,buckets) {
  for(const op of ops) if(!used.has(op)) {
    count.unconfirmed++;
    count.missing+=Object.values(control?.[op]??{}).reduce((n,v)=>n+v,0);
    if(buckets) buckets.get(op).gaps.add('STREAM_MISSING');
  }
}

// A synchronous reduction over already-decoded local JSON. Identifiers
// live only inside this call. Never expose these buckets as a snapshot.
// Roles are separate maps per operation and period. '/' cannot occur in
// an accepted identifier or scope alias.
export function directPeriod(pages,totals,count,lanes,mapping,plan,rules,range) {
  bounded(pages.length<=effectLimits.windows);
  const buckets=effectBuckets(rules);
  const all=reason=>{for(const bucket of buckets.values()) bucket.gaps.add(reason);};
  let cursor=range.startMs;
  for(const page of pages.sort((a,b)=>a.startMs-b.startMs)) {
    requireData(page.startMs>=cursor,'OUTCOME_EFFECT_INVALID');
    if(page.startMs!==cursor) all('WINDOW_GAP');
    cursor=page.endMs;
    if(!page.closed || page.traffic!==100) all('WINDOW_OPEN');
    if(page.dropped) all('SENSOR_DROPS');
    count.dropped+=page.dropped;
    const control=totals.get(pageKey(page))?.counts;
    const used=new Set();
    for(const stream of page.streams) {
      const op=stream?.operation;
      requireData(exact(stream,['operation',...sources]) && rules.has(op) && !used.has(op));
      used.add(op);
      const bucket=buckets.get(op), kinds=rules.get(op).kinds;
      for(const source of sources) {
        const map=mapping[source];
        const part=sourceRows(stream,source,map,lanes,page,control?.[op]?.[source],count,bucket[source],kinds);
        if(!part.complete) bucket.gaps.add(source.toUpperCase()+'_PARTIAL');
        if(part.unique<part.count) bucket.gaps.add(source.toUpperCase()+'_ROWS_MISSING');
      }
    }
    absentOperations(rules.keys(),used,count,control,buckets);
  }
  if(cursor!==range.endMs) all('WINDOW_GAP');
  return measureEffects(plan,buckets,count.dropped,true);
}

export function sourceEnvelope(input,size) {
  requireData(exact(input,['contract','pages','ledger']));
  bounded(size<=effectLimits.bytes);
  requireData(plain(input.contract) && plain(input.contract.delivery));
  return input;
}

async function normalize(input,secret,sign,session) {
  const size=encoder.encode(JSON.stringify(input)).length;
  bounded(size<=effectLimits.bytes);
  // Capture once before WebCrypto yields, including task fields and rows.
  const {contract:c,pages,ledger}=sourceEnvelope(structuredClone(input),size);
  const scopes=[];
  const {mapping,d,remaining,ops,refs,plan,a,b}=reviewContract(c,await deliveryHash(c.delivery),scopes);
  requireData(secret instanceof Uint8Array && secret.length===32);
  const key=sign?null:await crypto.subtle.importKey('raw',secret,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const cache=new Map();
  function token(...values) {
    const bytes=JSON.stringify(['cp.import.v1',d.repositoryId,c.service,c.environment,c.targetId,...values]);
    if(!cache.has(bytes)) cache.set(bytes,sign?sign(secret,bytes):crypto.subtle.sign('HMAC',key,encoder.encode(bytes)).then(hex));
    return cache.get(bytes);
  }
  const lanes=new Map();
  for(const [name,parts] of reviewedLanes(c)) lanes.set(name,await token('scope',...parts));
  scopes.push(...[...lanes.values()].sort());
  requireData(new Set(scopes).size===scopes.length);
  const contractHash=await fingerprint(c);
  if(session) matches(session.current.pin===contractHash);
  const binding={repositoryId:d.repositoryId,issue:d.issue,deliveryDigest:d.digest,rulesDigest:await fingerprint(plan),
    service:c.service,environment:c.environment,baseline:b.revision,candidate:a.revision,issueRevision:d.issueRevision,
    planDigest:d.planDigest,policySha:d.policySha};
  const samples=c.periods.map(p=>({schemaVersion:1,binding:{...binding,targetId:c.targetId,revision:p.revision},windows:[]}));
  const {counters,totals,seen}=inventory(c,pages,ledger,ops,contractHash,mapping);
  const ids=new Set();
  for(const [pk,page] of seen) {
    const {index}=page;
    const count=counters[index];
    // The pin covers mappings, checks, identities, scope and time periods.
    // The independent ledger can change even when the entire page is identical.
    const hash=session && await digestText(JSON.stringify([page,totals.get(pk)??null]));
    let entry=session?.previous?.pages.get(pk);
    if(entry && entry.hash===hash) {
      session.work.reusedPages++;
      for(const [identity,line] of entry.identities) {
        requireData(!ids.has(identity),'SOURCE_CONFLICT','id',line);
        ids.add(identity);
      }
    } else {
      entry=await normalizePage(page,pk,hash);
      if(session) session.work.normalizedPages++;
    }
    if(session) session.current.pages.set(pk,entry);
    for(const k of Object.keys(count)) count[k]+=entry.count[k];
    samples[index].windows.push(entry.window);
  }
  async function normalizePage(page,pk,hash) {
    const {revision}=page;
    const count={rows:0,duplicates:0,missing:0,unconfirmed:0,dropped:0};
    const identities=[];
    const window={...period(page),closed:page.closed && page.traffic===100,dropped:page.dropped,streams:[]};
    count.dropped+=page.dropped;
    const used=new Set();
    for(const stream of page.streams) {
      const op=stream?.operation;
      requireData(exact(stream,['operation',...sources]) && ops.has(op) && !used.has(op));
      used.add(op);
      const output={operation:op};
      for(const source of sources) {
        const map=mapping[source];
        const {positions,count:expected,complete}=sourceRows(stream,source,map,lanes,page,totals.get(pk)?.counts[op]?.[source],count);
        const rows=[];
        for(const [,{value:r,scope,line}] of [...positions].sort(([x],[y])=>x-y)) {
          const opaque=(role,name)=>token(revision,op,scope,role,name);
          const row={id:await opaque(source,r[map.id]),scope,atMs:r[map.at]};
          requireData(!ids.has(row.id),'SOURCE_CONFLICT','id',line);
          ids.add(row.id);
          if(session) identities.push([row.id,line]);
          if(source==='attempts') Object.assign(row,{trace:await opaque('trace',r[map.trace]),
            intent:await opaque('intents',r[map.intent]),ack:r[map.ack]});
          if(source==='observations') {
            const kind=r[map.kind],link=r[map.link],value=r[map.value];
            Object.assign(row,{kind},kind==='receipt'?{attempt:await opaque('attempts',link)}
              :{intent:await opaque('intents',link)});
            if(kind==='receipt'||kind==='result') row.value=value===null?null:await opaque(kind,value);
          }
          rows.push(row);
        }
        output[source]={count:expected,complete,rows};
      }
      window.streams.push(output);
    }
    absentOperations(ops,used,count,totals.get(pk)?.counts);
    window.streams.sort((x,y)=>x.operation.localeCompare(y.operation,'en'));
    // Shared session windows are immutable all the way down to primitive
    // row fields. The caller can still replace its own array or edit a report.
    if(session) {
      for(const stream of window.streams) {
        for(const source of sources) {
          const part=stream[source];
          for(const row of part.rows) Object.freeze(row);
          Object.freeze(part.rows);
          Object.freeze(part);
        }
        Object.freeze(stream);
      }
      Object.freeze(window.streams);
      Object.freeze(window);
    }
    return {hash,window,count,identities};
  }
  for(const sample of samples) sample.windows.sort((x,y)=>x.startMs-y.startMs);
  const observe=()=>prepareEffects(plan,binding,samples[0],undefined,(items,dropped)=>
    summarize(binding,remaining,items.map((item,i)=>({...refs[i],...item})),dropped,{minimumIntents:minimumSamples},plan.effectPolicy),session).observe(samples[1]);
  // Only identical sets of unique, bound pages yield identical sorted samples.
  // Replayed duplicates and gaps are accounted for anew on every read.
  const unchanged=session?.previous && session.work.normalizedPages===0 &&
    session.previous.pages.size===session.current.pages.size;
  const evidenceDigest=unchanged ? session.previous.digest : await fingerprint({contractHash,samples});
  if(session) session.current.digest=evidenceDigest;
  return {values:[d,plan,...samples],counters,contractHash,evidenceDigest,observe};
}

export async function collectEvidence(input,secret,sign) {
  const {observe,...packet}=await normalizeEvidence(input,secret,sign);
  return {...packet,report:observe()};
}

// Only bounded roles, numeric references and enumerated diagnostics may leave
// the collection boundary. The operator owns the private normalized files.
export function displayEvidence({values,report,counters,contractHash,evidenceDigest}) {
  const d=values[0];
  const checks=[...report.checks,...report.unmapped].map(c=>{
    const role=d.tasks.find(t=>t.task===c.task)?.owner;
    return {pr:c.pullRequest,head:c.headSha,merge:c.mergeCommitSha,criterion:c.criterion+1,
      owner:['Service owner','Release owner','Repository owner'].includes(role)?role:'Repository owner',
      type:c.effect?.kind??'unmapped',signals:c.signals??[],gaps:c.gaps??['RULE_MISSING'],
      intents:c.candidate?.intents??0,attempts:c.candidate?.attempts??0,acknowledged:c.candidate?.acknowledgements??0,
      results:c.candidate?.results??null,maximum:c.candidate?.maximum??null,violations:c.candidate?.violations??0};
  });
  return {kind:'changeplane.imported-evidence',issue:d.issue,revision:d.baseSha,contractHash,evidenceDigest,
    decision:report.decision,coverage:report.coverage,checks,counters,nextAction:report.nextAction,authority:report.authority};
}

// Only reviewed column names can appear in suggestions. Never infer a unit,
// meaning or customer identifier by looking at values.
const aliases={
  intents:{seq:['position','line'],lane:['account','partition'],id:['orderId','request','request_id'],at:['createdMs','created','created_ms']},
  attempts:{seq:['offset','line'],lane:['route','account'],id:['tryId','attempt','attempt_id'],at:['sentMs','sent','sent_ms'],
    intent:['request','request_id'],trace:['traceRef','worker','trace_id'],ack:['received','acknowledged']},
  observations:{seq:['ordinal','line'],lane:['partition','account'],id:['eventKey','event','event_id'],at:['observedMs','time','observed_ms'],
    kind:['recordType','type'],link:['foreignKey','parent','parent_id'],value:['objectRef','reference','objectId','result_id']},
};
export function suggestMapping({pages}) {
  requireData(Array.isArray(pages));
  bounded(pages.length<=48 && encoder.encode(JSON.stringify(pages)).length<=effectLimits.bytes);
  const headers=new Map(), drift=new Set(), mapping={}, gaps=[];
  let rows=0, suggested=0, total=0;
  for(const page of pages) {
    requireData(Array.isArray(page?.streams) && page.streams.length<=effectLimits.checks);
    for(const stream of page.streams) for(const name of sources) {
      for(const row of decode(stream?.[name],name)) {
        bounded(++rows<=effectLimits.rows);
        requireData(plain(row));
        const keys=Object.keys(row);
        const header=headers.get(name);
        if(!header) headers.set(name,new Set(keys));
        else if(keys.length!==header.size || keys.some(k=>!header.has(k))) drift.add(name);
      }
    }
  }
  for(const name of sources) {
    const header=headers.get(name);
    mapping[name]={};
    for(const field of columns[name]) {
      total++;
      const options=[field,...aliases[name][field]].filter(k=>header?.has(k));
      const reason=!header?'EMPTY':drift.has(name)?'INCONSISTENT':
        options.length>1?'AMBIGUOUS':!options.length?'UNKNOWN':null;
      if(reason) gaps.push({source:name,field,reason});
      else {mapping[name][field]=options[0]; suggested++;}
    }
    if(header && header.size>columns[name].length) gaps.push({source:name,field:'columns',reason:'EXTRA'});
  }
  if(!gaps.length) reviewMapping(mapping);
  return {kind:'changeplane.mapping-draft',status:'REVIEW_REQUIRED',suggested,total,mapping,gaps,
    nextAction:gaps.length?'Resolve missing or ambiguous columns with the source owner. No contract changed.':
      'Check each column and millisecond unit against the source. Use only a reviewed, freshly bound contract.'};
}

const actions={
  cardinality:'Reconcile each request with the stored results.',
  duration:'Compare callback and completion times with the deadline.',
  identity:'Check delivery IDs across attempts and unrelated events.',
};
const remedy={
  RESULT_LIMIT_EXCEEDED:'Trace the extra destination records to the original request.',
  EXPECTED_RESULT_ABSENT:'Check why a finished request has no stored result.',
  RESULT_SHARED_BY_INTENTS:'Check which requests point to the same destination object.',
  COMPLETION_DELAY_EXCEEDED:'Compare callback and completion times with the deadline.',
  DELIVERY_FIELD_ABSENT:'Find the receipt with a missing delivery ID.',
  DELIVERY_ID_CHANGED:'Compare delivery IDs across retries of the same event.',
  DELIVERY_ID_REUSED:'Find separate events that share a delivery ID.',
};
export function reviewEvidence(result,previous) {
  if(previous) matches(previous.contractHash===result.contractHash && previous.revision===result.revision
    && previous.issue===result.issue && previous.checks?.length===result.checks.length);
  const items=result.checks.map((check,index)=>{
    const {pr,criterion,owner,head,merge,signals,gaps,type}=check;
    const actionsNeeded=[];
    for(const code of signals) actionsNeeded.push(remedy[code]??actions[type]??'Reproduce the unexpected result.');
    if(gaps.length) actionsNeeded.push(type==='unmapped'?'Map the missing criterion.':
      gaps.some(g=>g.endsWith('_SCOPE_SAMPLES_MISSING'))?'Collect enough requests from every selected account.':
      gaps.some(g=>g.endsWith('_ATTEMPTS_MISSING_FOR_INTENT'))?'Reconcile each request with its worker attempt history.':
      'Collect missing records and independent counts for this period.');
    const priority=signals.length?'INVESTIGATE':gaps.length?'INCOMPLETE':'REVIEW';
    const prior=previous?.checks[index];
    if(previous) matches(prior && ['pr','head','merge','criterion','owner','type'].every(k=>prior[k]===check[k]));
    const changed=previous?canonical(check)!==canonical(prior):null;
    const wasFlagged=prior && (prior.signals.length>0 || prior.gaps.length>0);
    const change=!changed?null:priority==='REVIEW'?(wasFlagged?'RECHECK':'COUNTS_CHANGED'):
      !wasFlagged?'NEW_FINDING':'UPDATED_FINDING';
    return {index,pr,criterion,head,merge,owner,priority,changed,signals,gaps,
      change,
      actions:actionsNeeded.length?actionsNeeded:['Review the sampled evidence before acceptance.']};
  });
  const rank={INVESTIGATE:0,INCOMPLETE:1,REVIEW:2};
  items.sort((a,b)=>rank[a.priority]-rank[b.priority] || Number(b.changed)-Number(a.changed) || a.index-b.index);
  // One route per responsible role and exact pair of revisions. Criterion
  // numbers are local to tasks, so retain the report index even for ties.
  const routes=new Map();
  for(const item of items) {
    const {pr,head,merge,owner,index,priority}=item;
    const key=JSON.stringify([pr,head,merge,owner]);
    if(!routes.has(key)) routes.set(key,{pr,head,merge,owner,indexes:[],attention:[]});
    const route=routes.get(key);
    route.indexes.push(index);
    if(priority!=='REVIEW') route.attention.push(index);
  }
  // Reference original positions even when the same criterion number occurs on two PRs.
  const positions=key=>items.filter(i=>i[key].length).map(i=>i.index+1).sort((a,b)=>a-b);
  const first=items.find(i=>i.priority!=='REVIEW');
  const focus={total:items.length,flagged:positions('signals'),missing:positions('gaps'),
    recheck:items.filter(i=>i.change==='RECHECK').map(i=>i.index+1).sort((a,b)=>a-b),
    first:first?{position:first.index+1,pr:first.pr,owner:first.owner}:null};
  return {items,focus,routes:[...routes.values()],changed:previous?items.filter(i=>i.changed).length:null,
    signalCount:items.filter(i=>i.signals.length).length,gapCount:items.filter(i=>i.gaps.length).length,
    limitation:'Local observations only. Recheck current heads and required CI. Human acceptance is pending.'};
}

// Only call with an evaluated, redacted report. No task text, source
// identifiers, free-form notes or provider fields enter the handoff.
export function reviewFocus({focus:f}) {
  const list=a=>a.map(n=>'['+n+']').join(' ')||'none';
  return [(f.first?'Start with PR #'+f.first.pr+' · '+f.first.owner:'Check all criteria before acceptance'),
    'Flagged '+list(f.flagged),'Missing evidence '+list(f.missing),
    ...(f.recheck.length?['Recheck '+list(f.recheck)]:[])];
}

export function reviewLines(review) {
  const rows=new Map(review.items.map(i=>[i.index,i]));
  const lines=[reviewFocus(review).join(' · ')];
  for(const route of review.routes) {
    lines.push('PR #'+route.pr+' · '+route.owner+' · '+route.attention.length+'/'+route.indexes.length+' flagged or incomplete',
      'Head '+route.head+' · Merge '+route.merge);
    const actions=new Map();
    for(const index of route.indexes) {
      const i=rows.get(index);
      const ref='['+(index+1)+']';
      lines.push(ref+' Criterion '+i.criterion+' · '+i.priority+(i.change?' · '+i.change:'')
        +[...i.signals,...i.gaps].map(v=>' · '+v).join(''));
      for(const text of i.actions) {
        if(!actions.has(text)) actions.set(text,[]);
        actions.get(text).push(ref);
      }
    }
    for(const [text,refs] of actions) lines.push(refs.join(' ')+' '+text);
  }
  return lines;
}
