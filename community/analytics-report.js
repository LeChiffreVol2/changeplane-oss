// No I/O or identities from Git. The export vocabulary is intentionally closed.
const channels = ['website','github','search','community','agent','referral','direct','unknown'];
const methods = ['clone','install','archive','other'];
const lanes = ['local','github'];
const one = (value, choices) => { if (!choices.includes(value)) throw new Error(); return value; };
export function check(ok) { if (!ok) throw new Error(); }
export const encode = data => JSON.stringify(data) + '\n';

function sessionId(value) {
  check(typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value));
  return value;
}

export function snapshot(x) {
  const result = {
    version:one(x.version,[1]), session:sessionId(x.session),
    cohort:one(x.cohort,['external','owner','synthetic']),
    discovered:one(x.discovered,channels), acquired:one(x.acquired,[null,...methods]),
    activated:one(x.activated,[null,...lanes]), repeated:one(x.repeated,[false,true]),
    next:one(x.next,[null,'yes','no']), finding:one(x.finding,[false,true]),
    useful:one(x.useful,[null,'yes','no']),
  };
  check(!result.activated || result.acquired);
  check(!(result.repeated || result.finding) || result.activated);
  check(!result.next || result.repeated);
  check(!result.useful || result.finding);
  return result;
}

export function withdrawal(id) { return {version:1, session:sessionId(id), withdraw:true}; }

// Compare bytes to the reconstructed schema. Reject duplicates, alternate encodings,
// surplus fields and accidental inclusion of private local state.
export function decode(bytes, project) {
  const value = project(JSON.parse(bytes.toString('utf8')));
  check(bytes.equals(Buffer.from(encode(value))));
  return value;
}

export function extendsEarlier(a,b) {
  return Object.keys(a).every(k => a[k] === null || a[k] === false || a[k] === b[k]);
}

// Only expose counts with sufficiently large cells AND complements. Never expose
// per-session rows, suppressed denominators, or back-calculate a missing response.
const minimum = 5;
function metric(rows, predicate) {
  const total = rows.length;
  const count = rows.filter(predicate).length;
  if (count < minimum || total-count < minimum) return null;
  return {count, total, fraction:count/total};
}
function breakdown(rows, key, choices) {
  return Object.fromEntries(choices.map(v => [v,metric(rows,x => x[key] === v)]));
}
function outcomes(rows) {
  const repeats = rows.filter(x => x.repeated);
  const confirmations = repeats.filter(x => x.next);
  const eligible = rows.filter(x => x.finding);
  const responses = eligible.filter(x => x.useful);
  return {
    differentPR:metric(rows,x => x.repeated),
    nextAnswered:metric(repeats,x => x.next),
    nextConfirmed:metric(confirmations,x => x.next === 'yes'),
    finding:metric(rows,x => x.finding),
    feedbackAnswered:metric(eligible,x => x.useful),
    useful:metric(responses,x => x.useful === 'yes'),
  };
}

export function summarize(buffers) {
  const groups = new Map(), withdrawn = new Set();
  for (const bytes of buffers) {
    const entry = decode(bytes,x => x.withdraw ? withdrawal(x.session) : snapshot(x));
    if (entry.withdraw) withdrawn.add(entry.session);
    else {
      if (!groups.has(entry.session)) groups.set(entry.session,new Map());
      const group = groups.get(entry.session);
      group.set(encode(entry),entry);
      // At most six monotonic steps after enrollment.
      check(group.size <= 7);
    }
  }
  const rows = [];
  for (const [id, group] of groups) {
    if (withdrawn.has(id)) continue;
    const versions = [...group.values()];
    // Every pair must agree, even if a third snapshot appears to resolve a fork.
    for (const a of versions) for (const b of versions) check(extendsEarlier(a,b) || extendsEarlier(b,a));
    const latest = versions.find(b => versions.every(a => extendsEarlier(a,b)));
    if (latest.cohort === 'external') rows.push(latest);
  }
  const acquired = rows.filter(x => x.acquired);
  const activated = acquired.filter(x => x.activated);
  return {
    kind:'changeplane.opt-in-summary', version:1, minimum,
    population:'Self-declared external sessions. Missing or small cells are null. No identities or adoption guarantees.',
    sessions:rows.length >= minimum ? rows.length : null,
    discovery:breakdown(rows,'discovered',channels),
    acquisition:metric(rows,x => x.acquired), method:breakdown(acquired,'acquired',methods),
    activation:metric(acquired,x => x.activated), lane:breakdown(activated,'activated',lanes),
    outcomes:Object.fromEntries(lanes.map(v => [v,outcomes(activated.filter(x => x.activated === v))])),
  };
}
