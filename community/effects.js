import { hash, createHmac } from 'node:crypto';
import { normalizeEvidence, evidenceSession, sourceEnvelope, reviewedLanes, deliveryBody,
  reviewContract, inventory, directPeriod, displayEvidence } from './evidence.js';
import { rulesFor, combineEffects, effectLimits } from './effect-engine.js';
import { summarize } from './outcome-core.js';
import { CollectionError, canonical, minimumSamples } from './portable.js';
export { effectLimits, prepareEffects } from './effect-engine.js';

// Producer helper only. Use a fresh secret per collection boundary. Neither
// the secret nor raw source identifiers belong in the evidence files.
export function effectToken(secret, purpose, ...parts) {
  if (!(Buffer.isBuffer(secret) && secret.length >= 32 && typeof purpose === 'string' && /^[a-z][a-z-]{0,31}$/u.test(purpose)
    && parts.length > 0 && parts.every(x => typeof x === 'string' && x.length > 0 && x.length <= 512))) throw new CollectionError('OUTCOME_EFFECT_INVALID');
  return createHmac('sha256', secret).update(JSON.stringify(['changeplane.effects.v1', purpose, ...parts])).digest('hex');
}

// WebCrypto signs the same UTF-8 bytes in the browser. In Node, avoid a
// worker-pool round trip per identifier. No global keys or shared cache.
const sign=(key,text)=>createHmac('sha256',key).update(text,'utf8').digest('hex');
export const normalizeLocal=(input,secret)=>normalizeEvidence(input,secret,sign);
export const localSession=secret=>evidenceSession(secret,sign);
export async function collectLocal(input,secret) {
  const {observe,...packet}=await normalizeLocal(input,secret);
  return {...packet,report:observe()};
}

const sha256=text=>hash('sha256',text);

// Bound the compact JSON size without allocating a second multi-MB string.
// Replace only the three large payloads. Count every page, even replays.
// Non-ASCII JSONL, unfamiliar shapes or a close call use exact sizing.
function captureSize(input) {
  const exact=()=>Buffer.byteLength(JSON.stringify(input));
  const {contract,pages}=input??{};
  if(!Array.isArray(pages)||pages.length>48||!contract?.mapping?.observations||!contract.lanes) return exact();
  // Each accepted observation has exactly seven mapped ASCII keys, a
  // positive sequence, a timestamp, kind, lane, and three ASCII IDs or
  // null. sourceRows validates those invariants before any report escapes.
  const keys=Object.values(contract.mapping.observations);
  if(keys.length!==7||keys.some(k=>typeof k!=='string')) return exact();
  const lanes=Object.keys(contract.lanes);
  if(lanes.length>effectLimits.scopes) return exact();
  const maxLane=Math.max(0,...lanes.map(s=>s.length));
  const perRow=Buffer.byteLength(JSON.stringify(keys))+maxLane+3*128+
    2*16+8+5*2+7+1; // two safe integers, kind, string quotes, colons, comma
  let extra=0;
  const stripped=[];
  for(const p of pages) {
    if(!Array.isArray(p?.streams)||p.streams.length>effectLimits.checks) return exact();
    const streams=[];
    for(const s of p.streams) {
      if(!s||!Array.isArray(s.observations)) return exact();
      for(const lines of [s.intents,s.attempts]) {
        if(typeof lines!=='string'||/[^\x20-\x7e\t\r\n]/u.test(lines)) return exact();
        extra+=2*lines.length; // quotes, backslashes and whitespace escape to two bytes
      }
      extra+=perRow*s.observations.length;
      if(extra>effectLimits.bytes) return exact();
      streams.push({...s,intents:'',attempts:'',observations:[]});
    }
    stripped.push({...p,streams});
  }
  const bound=extra+Buffer.byteLength(JSON.stringify({...input,pages:stripped}));
  return bound>effectLimits.bytes?exact():bound;
}

// Only raw local JSON. Signed configurations must stay on the monitor path.
export function inspectSource(input,pin) {
  if(process.env.CHANGEPLANE_RUNTIME_TRUST_FILE!==undefined) throw new CollectionError('RUNTIME_SIGNATURE_INVALID');
  const {contract:c,pages,ledger}=sourceEnvelope(input,captureSize(input));
  if(typeof pin!=='string'||sha256(canonical(c))!==pin) throw new CollectionError('EVIDENCE_CHANGED');
  const scopes=[];
  const {mapping,d,remaining,ops,refs,plan}=reviewContract(c,sha256(canonical(deliveryBody(c.delivery))),scopes);
  const lanes=new Map();
  for(const [name,parts] of reviewedLanes(c)) {
    lanes.set(name,name);
    scopes.push(sha256(JSON.stringify(parts)));
  }
  const rules=rulesFor(plan);
  const {counters,totals,seen}=inventory(c,pages,ledger,ops,pin);
  const periods=c.periods.map((range,index)=>directPeriod([...seen.values()].filter(p=>p.index===index),
    totals,counters[index],lanes,mapping,plan,rules,range));
  const report=combineEffects(plan,...periods,(items,dropped)=>summarize({},remaining,
    items.map((item,i)=>({...refs[i],...item})),dropped,{minimumIntents:minimumSamples},plan.effectPolicy));
  const result=displayEvidence({values:[d],report,counters,contractHash:pin});
  delete result.evidenceDigest;
  return {...result,kind:'changeplane.local-observation'};
}
