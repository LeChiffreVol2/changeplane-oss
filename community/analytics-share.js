// One fixed, time-limited consent purpose. Neither environment nor repository
// settings can opt in, choose a recipient or extend the participation period.
import { check, encode, snapshot } from './analytics-report.js';

export const campaign = 'oss-2026-12-26';
export const opens = Date.parse('2026-12-26T00:00:00Z');
export const closes = opens + 30*86400000;
export const origin = 'https://changeplane-oss-consent.vercel.app';
export const path = '/api/participate';
const permit = 'https://changeplane-oss.vercel.app/oss-consent.txt';

export function publicFields(event) {
  const {cohort,discovered,acquired,activated,repeated,next,finding,useful} = snapshot(event);
  check(cohort === 'external');
  return {discovered,acquired,activated,repeated,next,finding,useful};
}

// A random bearer capability is for replacement and deletion only. The report
// ID, local signing key, local tags, timestamps and codes never cross this wire.
export function submission(value) {
  const {study,capability,data} = value;
  check(study === campaign && typeof capability === 'string' && /^[0-9a-f]{64}$/u.test(capability));
  if (data === null) return {study,capability,data};
  const fields = publicFields({...data,version:1,session:'0'.repeat(32),cohort:'external'});
  return {study,capability,data:fields};
}

export async function transmit(capability,event) {
  if (Date.now() < opens || Date.now() >= closes) return false;
  const body = encode(submission({study:campaign,capability,data:event ? publicFields(event) : null}));
  try {
    check(!process.env.NODE_DEBUG && !process.env.NODE_DEBUG_NATIVE && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
    // The operator must also publish the exact study permit on the established
    // OSS origin. A wrong host, redirect or unpublished study cannot receive data.
    const signal = AbortSignal.timeout(3000);
    const common = {redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal};
    const headers = {'user-agent':'ChangePlane-OptIn','accept-encoding':'identity'};
    const gate = await fetch(permit,{...common,headers});
    const expected = campaign+' '+origin+path+'\n';
    if (gate.status !== 200 || Number(gate.headers.get('content-length')) !== expected.length
        || gate.headers.has('content-encoding')) {
      if (gate.body) void gate.body.cancel().catch(()=>{});
      return false;
    }
    check(await gate.text() === expected);
    check(Date.now()>=opens && Date.now()<closes);
    const response = await fetch(origin+path,{...common,method:'POST',body,
      headers:{...headers,'content-type':'application/octet-stream'}});
    if (response.body) void response.body.cancel().catch(()=>{});
    return response.status === 204 && response.headers.get('x-oss-ack') === campaign;
  } catch { return false; }
}
