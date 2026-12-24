import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { requireCase } from '../../community/factory-proof.js';

// Deliberately tiny input language for the two synthetic exercises only.
// No arbitrary expressions from a repository, global access, string literals,
// escapes, templates, computed names, imports or user-supplied test commands.
const words = new Set(('export function async await const let var return if else switch case break default true false null undefined '
  + 'try catch finally throw status retryable includes makeRetry request Promise resolve reject then '
  + 'pending pendingPromise pendingRequest inFlight inFlightPromise currentPromise currentRequest promise '
  + 'result value response error err e res retry cleanup statusCode retryableStatuses retryableStatusCodes statuses codes').split(' '));

export function admit(task, input) {
  requireCase(['web', 'api'].includes(task) && typeof input === 'string' && input.length <= 4096);
  const raw = input.trim();
  const fenced = /^\x60{3}(?:javascript|js|mjs)?\s*\n([\s\S]+)\n\x60{3}$/iu.exec(raw);
  const code = (fenced?.[1] ?? raw).replace(/\/\/[^\r\n]*/gu, '').trim();
  requireCase(/^[a-zA-Z0-9\s(){}.,;:!?=><&|\[\]-]+$/u.test(code)
    && (task === 'web' ? /^export\s+(?:function\s+|const\s+)makeRetry\b/u : /^export\s+(?:function\s+|const\s+)retryable\b/u).test(code)
    && [...code.matchAll(/[a-zA-Z][a-zA-Z0-9]*/gu)].every(match => words.has(match[0]))
    && !/[\[\]]/u.test(code.replace(/\[\s*\d+(?:\s*,\s*\d+)*\s*,?\s*\]/gu, ''))
    && code.match(/\bexport\b/gu)?.length === 1);
  return code + '\n';
}

const api = `
for (let code = 100; code <= 599; code++) {
  if (retryable(code) !== [408, 429, 500, 502, 503, 504].includes(code)) process.exit(31);
}
`;
const web = `
let count = 0;
const press = makeRetry(async () => ++count);
if (typeof press !== 'function') process.exit(36);
const pair = await Promise.all([press(), press()]);
if (count === 2) process.exit(32);
if (count !== 1 || pair[0] !== 1 || pair[1] !== 1) process.exit(35);
if (await press() !== 2) process.exit(33);
let retryCount = 0;
const retry = makeRetry(async () => {
  if (++retryCount === 1) throw Error('synthetic');
  return retryCount;
});
const results = await Promise.allSettled([retry(), retry()]);
if (results.some(item => item.status !== 'rejected') || retryCount !== 1 || await retry() !== 2) process.exit(33);
const scenario = await verifyRetry(makeRetry);
if (scenario.failure === 'DUPLICATE_REQUEST') process.exit(32);
if (scenario.failure) process.exit(35);
`;
// Pin both the scenario and its independent schedule generator.
export const holdout = ['../../community/retry-scenarios.js', 'holdout.mjs']
  .map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');

export function exercise(modules, cwd) {
  const inputs = Object.entries(modules);
  requireCase(inputs.length === 1 || inputs.length === 2);
  const code = inputs.map(([id, content]) => admit(id, content)).join('\n');
  const trial = modules.api ? api : web;
  const script = code + '\n' + (modules.web ? holdout : '') + '\ntry {\n'
    + (inputs.length === 2 ? 'await checkRetry(makeRetry, retryable, verifyRetry);' : trial) + `
  process.stdout.write("complete");
} catch (error) {
  if (error instanceof TypeError && /pending(?:Promise|Request)? is not a function/.test(error.message)) process.exit(34);
  process.exit(35);
}`;
  const child = spawnSync(process.execPath, ['--permission', '--disallow-code-generation-from-strings',
    '--max-old-space-size=64', '--input-type=module', '-'], {
    env: {}, cwd, input: script, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 8192,
  });
  requireCase(!child.error && !child.signal);
  if (child.status === 0 && child.stdout === 'complete') return null;
  if (child.status === 32 && /if\s*\(\s*!pending\s*\)\s*\{\s*return\s+Promise\.resolve\(\)/u.test(code)
    && /return\s+pending\b/u.test(code) && !/pending\s*=\s*Promise/u.test(code)) return 'PENDING_NOT_STORED';
  return ({ 31: 'HTTP_CLASSIFICATION', 32: 'DUPLICATE_REQUEST', 33: 'RETRY_AFTER_SETTLEMENT',
    34: 'PROMISE_CALLED', 36: 'HANDLER_NOT_RETURNED' })[child.status] ?? 'INVALID_RESULT';
}
