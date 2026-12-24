import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../../community/local-advisor.js';
import { fixture, binding, split, writeFiles } from './effect-fixtures.mjs';

// Operators create this from two separately reviewed sets of four files.
// A trusted reviewer must supply the pin independently of the data directory.
export function bundle(root, inputs, isolate) {
  const packets = inputs.map((values,i) => {
    const dir = join(root,String(i));
    mkdirSync(dir,{ mode:0o700 });
    return writeFiles(dir,values).map(file => digest(readFileSync(file)));
  });
  const manifest = JSON.stringify({ version:1, isolate, packets });
  writeFileSync(join(root,'manifest.json'),manifest,{ flag:'wx',mode:0o600 });
  return digest(manifest);
}

export const seed = 120626;
export const types = ['A','P','C','D','T'];
const orders = ['ABD','ADB','BAD','BDA','DAB','DBA'];

export function suite(dev) {
  return types.flatMap((type,t) => Array.from({ length:dev ? 2 : 6 },(_,i) => {
    const id = seed + (dev ? 1000 : 0) + 10*t+i;
    const focus = (i+t)%2;
    const isolate = Boolean(i%2);
    const inputs = [0,1].map(slot => {
      const heavy = isolate && slot === (t%2);
      const options = { seed:id, multiple:true, count:(heavy ? 173 : 21) + (id+slot*13)%17,
        endMs:1690000000000 + id*1000 + slot*500, children:4+t, index:(id*7)%19 };
      if (focus === slot) {
        if (dev || i === 1 || i === 2) {
          options.fault = ({ A:'burst', P:'duplicate', C:'duplicate', D:'rotate', T:'duplicate' })[type];
          if (i === 2 && !dev) {
            if (type === 'A') { options.fault = undefined; options.delay = 1234; }
            if (type === 'D') options.fault = 'absent';
            if (type === 'C') options.stream = 3;
            if (type === 'P' || type === 'T') options.fault = 'zero';
          }
        } else if (i === 3) options.fault = 'partial';
        else if (i === 4) options.count = 17;
      }
      const packet = fixture(type,options);
      const [delivery,plan,before,after] = packet;
      plan.effectPolicy.targetId = 'endpoint-'+slot;
      before.binding = binding(delivery,plan,plan.baseline);
      after.binding = binding(delivery,plan,delivery.baseSha);
      split(after, 303 + (id * 17 + slot * 3000)%120000);
      for (const w of after.windows) for (const stream of w.streams) {
        for (const source of ['intents','attempts','observations']) stream[source].rows.reverse();
      }
      return packet;
    });
    const trace = Array.from({length:3+(i+t)%3},(_,j,a) => ({
      revision:digest(String(id)+'/'+j).slice(0,40), kind:j===0 && (i+t)%3===0 ? 'requested' : 'iteration',
    }));
    trace.push({ revision:inputs[0][0].baseSha, kind:'final' },
      { revision:digest('queue/'+id).slice(0,40), kind:'queue' });
    return { id,type,focus,i,inputs,isolate,trace,order:orders[(i+t)%6] };
  }));
}

// Oracle kept outside both worker and advisor. Compare every signal and gap.
export function expected({ type,i,focus,inputs },dev) {
  return inputs.map(([,plan],slot) => plan.checks.map((_,n) => {
    const signals = [], gaps = [];
    if (focus === slot) {
      if (dev || i === 1) {
        if (!n) signals.push(type === 'D' ? 'DELIVERY_ID_CHANGED' : 'RESULT_LIMIT_EXCEEDED');
      } else if (i === 2) {
        if (n === ({A:1,C:3}[type] ?? 0)) signals.push(({ A:'COMPLETION_DELAY_EXCEEDED',
          C:'RESULT_LIMIT_EXCEEDED', D:'DELIVERY_FIELD_ABSENT' })[type] ?? 'EXPECTED_RESULT_ABSENT');
      } else if (i === 3 && (!n || type === 'A')) gaps.push('CANDIDATE_OBSERVATIONS_PARTIAL');
      else if (i === 4) gaps.push('CANDIDATE_SAMPLES_MISSING');
    }
    return { signals,gaps };
  }));
}
