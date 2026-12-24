// Browser and Node, no dependencies. Run inside an isolated test job, never
// in a trusted controller. No repository code is loaded by this module.
export function retrySchedules(seed = 1, extra = 0, depth = 1) {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 0xffffffff
    || !Number.isSafeInteger(depth) || depth < 1 || depth > 3
    || !Number.isSafeInteger(extra) || extra < 0 || extra > 128) throw new RangeError('Invalid retry schedule');
  const schedules = [];
  const events = ['inline', 'microtask', 'turn'];
  let level = [[]];
  for (let i = 0; i < depth; i++) {
    level = level.flatMap(path => events.map(event => [...path, event]));
    for (const pauses of level) {
      for (const fail of [false, true]) schedules.push({ pauses, fail });
    }
  }
  // Seeded bursts supplement the six mandatory cases. Keep the actual
  // schedule with a failure so it remains replayable across generator changes.
  let state = seed;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
  for (let i = 0; i < extra; i++) {
    const pauses = Array.from({ length: 2 + next() % 6 }, () => events[next() % 3]);
    schedules.push({ pauses, fail: next() % 2 === 1 });
  }
  return schedules;
}

const retryTurn = () => new Promise(resolve => setTimeout(resolve, 0));

// The request stays open across every click. A correct handler shares one
// outcome, then allows a genuinely new request after success OR rejection.
async function runRetryCase(make, schedule) {
  let calls = 0;
  const gate = Promise.withResolvers();
  const first = {}, second = {}, error = new Error('synthetic rejection');
  const press = make(() => ++calls === 1 ? gate.promise : Promise.resolve(second));
  const settle = () => Promise.resolve(press()).then(
    value => !schedule.fail && value === first,
    reason => schedule.fail && reason === error);
  const pending = [settle()];
  for (const pause of schedule.pauses) {
    if (pause === 'turn') await retryTurn();
    if (pause === 'microtask') await Promise.resolve();
    pending.push(settle());
  }
  await retryTurn();
  if (calls !== 1) {
    gate.resolve(first);
    return calls > 1 ? 'DUPLICATE_REQUEST' : 'REQUEST_NOT_STARTED';
  }
  if (schedule.fail) gate.reject(error);
  else gate.resolve(first);
  const shared = await Promise.all(pending);
  if (calls !== 1) return 'DUPLICATE_REQUEST';
  if (!shared.every(Boolean)) return 'RESULT_NOT_SHARED';
  if (await press() !== second || calls !== 2) return 'RETRY_AFTER_SETTLEMENT';
  return null;
}

export async function verifyRetry(make, { seed = 1, extra = 0, depth = 1, timeoutMs = 1500 } = {}) {
  if (typeof make !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 10000) {
    throw new RangeError('Invalid retry check');
  }
  const schedules = retrySchedules(seed, extra, depth);
  let passed = 0;
  for (const schedule of schedules) {
    let timer, failure;
    try {
      failure = await Promise.race([runRetryCase(make, schedule),
        new Promise(resolve => { timer = setTimeout(() => resolve('TIMEOUT'), timeoutMs); })]);
    } catch {
      failure = 'HANDLER_ERROR';
    } finally {
      clearTimeout(timer);
    }
    if (failure) return { seed, total: schedules.length, passed, failure, counterexample: schedule };
    passed++;
  }
  return { seed, total: schedules.length, passed, failure: null, counterexample: null };
}
