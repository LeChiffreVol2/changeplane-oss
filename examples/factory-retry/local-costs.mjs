// Synthetic scenarios only. Prices, subscription and other charges are
// integer millionths of a dollar. Round per job, discount once per SKU.
const units = n => {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Expected non-negative integer units');
  return BigInt(n);
};
const safe = n => {
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Total out of range');
  return Number(n);
};

export function invoice({ jobs, rates, fixed, api, machine, energy, maintenance }) {
  const ids = new Set(), minutes = new Map();
  for (const { runId,sku,seconds } of jobs) {
    if (typeof runId !== 'string' || !runId || ids.has(runId) || typeof sku !== 'string' || !sku) throw new Error('Invalid or duplicate job');
    ids.add(runId);
    minutes.set(sku,(minutes.get(sku) ?? 0n) + (units(seconds)+59n)/60n);
  }
  let cost = [fixed,api,machine,energy,maintenance].reduce((n,v) => n+units(v),0n);
  const lines = [];
  for (const [sku,total] of minutes) {
    if (!rates || !Object.hasOwn(rates,sku)) return { net:null, reason:'RATE_MISSING' };
    const { quota, shared, perMinute, discountBps } = rates[sku];
    const left = units(quota)-units(shared);
    const excess = total - (left > 0n ? left : 0n);
    const paid = excess > 0n ? excess : 0n;
    const factor = 10000n-units(discountBps);
    if (factor < 0n) throw new RangeError('Invalid discount');
    if (perMinute == null) return { net:null, reason:'RATE_MISSING' };
    const amount = (paid*units(perMinute)*factor+5000n)/10000n;
    cost += amount;
    lines.push({ sku,minutes:safe(total),paid:safe(paid),amount:safe(amount) });
  }
  return { net:safe(cost),lines };
}

export function compare(before,after) {
  if (before.net === null || after.net === null) return { saved:null, percent:null, reason:'RATE_MISSING' };
  const saved = Number(units(before.net)-units(after.net));
  return { saved, percent:before.net ? saved / before.net * 100 : null };
}
export function perCorrect(net,started,correct) {
  if (units(correct)>units(started)) throw new RangeError('Invalid denominator');
  if (net === null || !correct) return { started,correct,micros:null, reason:net === null ? 'RATE_MISSING' : 'NO_CORRECT_RESULT' };
  return { started,correct,micros:safe((units(net)+BigInt(Math.floor(correct/2)))/BigInt(correct)) };
}

export function scenarios() {
  const jobs = [61,59].map((seconds,i) => ({ runId:String(i),sku:'sample',seconds }));
  const inputs = { jobs, fixed:0,api:0,machine:0,energy:0,maintenance:0 };
  const compute = (quota,partial={}) => invoice({ ...inputs, rates:{ sample:{quota,shared:0,perMinute:6000,discountBps:0} }, ...partial });
  const result = [];
  const item = (id,expected,actual) => result.push({id,expected,actual,ok:JSON.stringify(expected)===JSON.stringify(actual)});
  const free = compute(5);
  item('M01',[0,null],[compare(free,free).saved,compare(free,free).percent]);
  for (const [id,quota,answer] of [['M02',0,[3,1,3,1,12000]],['M03',3,[3,1,0,0,0]],['M04',2,[3,1,1,0,6000]]]) {
    const a = compute(quota), b = compute(quota,{ jobs:jobs.slice(1) });
    item(id,answer,[a.lines[0].minutes,b.lines[0].minutes,a.lines[0].paid,b.lines[0].paid,compare(a,b).saved]);
  }
  item('M05',[1,0],[jobs.length-1,compare(compute(3,{fixed:9000000}),compute(3,{fixed:9000000,jobs:jobs.slice(1)})).saved]);
  item('M06',-2000000,compare(compute(3,{api:6000000}),compute(3,{energy:5000000,machine:3000000})).saved);
  item('M07',[null,null,2],[perCorrect(4,2,0).micros,compare(free,compute(3,{rates:{}})).saved,perCorrect(4,2,0).started]);
  return result;
}
