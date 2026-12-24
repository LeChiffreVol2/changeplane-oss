// Offline verification only. Never execute arbitrary archive or proposal bytes.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireCase as check } from '../../../community/factory-proof.js';
import { readBoundedJson } from '../../../community/rollout.js';
import { exercise } from '../native-checks.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const encode = value => JSON.stringify(value).replaceAll('>', '\\u003e');
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/u.test(s);
const phases = ['READY', 'IN_FLIGHT', 'INTERRUPTED', 'IN_FLIGHT', 'STREAMING', 'GENERATED', 'APPLIED', 'SEALED'];
const starts = ['NEW', 'IN_FLIGHT', 'GENERATED', 'SEALED'];
const expectedWeb = 'export function makeRetry(request) { let pending; return function() { if (!pending) { pending = Promise.resolve().then(request).finally(() => { pending = undefined; }); } return pending; }; }\n';
const broken = 'export const makeRetry = request => request;\n';
const api = readFileSync(new URL('../src/api.mjs', import.meta.url), 'utf8');

function validate(proof) {
  const { launch, boots, signed } = proof;
  check(proof.kind === 'changeplane.guest-recovery.v1' && proof.evidence === 'synthetic'
    && proof.decision === 'EXERCISE' && proof.missingTail === 'HELD'
    && proof.merged === false && proof.deployed === false && proof.humanAcceptance === 'PENDING'
    && proof.observedOutcome === 'UNOBSERVED' && [proof.diskSha256, proof.isoSha256].every(hex)
    && hex(launch.Volume) && hex(launch.Runtime) && typeof launch.Model === 'boolean'
    && Number.isSafeInteger(launch.Deadline) && boots.length === 4 && signed.length === phases.length
    && new Set(boots.map(b => b.boot)).size === 4);
  const policy = ['./guest-replay.mjs', '../native-checks.mjs', '../holdout.mjs',
    '../../../community/retry-scenarios.js', '../src/api.mjs'].map(path => sha(readFileSync(new URL(path, import.meta.url))));
  check(proof.executables.length === (launch.Model ? 4 : 3) && proof.executables.every(hex)
    && sha([...proof.executables, ...policy].join('')) === launch.Runtime);
  const { key, request, checkpoint } = boots[0];
  check([key, request, checkpoint].every(hex) && boots[0].cut.challenge !== boots[1].cut.challenge);
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519',
    x: Buffer.from(key, 'hex').toString('base64url') }, format: 'jwk' });
  let previous = '', time = launch.Deadline - 900000;
  const chain = signed.map((data, i) => {
    const bytes = Buffer.from(data, 'base64');
    const rec = JSON.parse(bytes);
    const b = rec.Body;
    check(bytes.toString('base64') === data && bytes.toString() === encode(rec)
      && verify(null, Buffer.from('changeplane.vm.issue.v1\x00' + encode(b)), publicKey, Buffer.from(rec.Signature, 'base64'))
      && b.Origin === sha(encode(launch)) && b.Request === request && b.Checkpoint === checkpoint
      && b.Sequence === i && b.Phase === phases[i] && b.Previous === previous
      && b.Detail.ID === 'web' && b.Detail.Attempt === [0,1,1,2,2,2,2,2][i]
      && !!b.Answer === (i === 5) && !!b.Git === (i === 0 || i === 6)
      && Number.isSafeInteger(b.At) && b.At >= time && b.At < launch.Deadline);
    previous = sha(bytes);
    time = b.At;
    return b;
  });
  const g = chain[6].Git, initial = chain[0].Git;
  const { Hint, Mask, Source, Tried } = chain[5].Answer;
  check(Number.isInteger(Hint) && Hint >= 0 && Hint < 16 && Mask === 15 && Tried === (Mask ^ Hint) + 1
    && Source === expectedWeb && Hint === (launch.Model ? boots[1].hint : 0)
    && initial.Base === g.Base && initial.API === g.API && initial.Web === initial.Broken
    && initial.Broken === g.Broken && initial.Combined === ''
    && request === sha(encode(['issue-1/web', sha(encode(launch)), g.API, g.Broken]))
    && checkpoint === sha(encode(['pp', 'psp', 'pfp', 'ptp'].map((Events, i) => ({ Events, Calls: [1,2,2,1][i] })))));
  for (const [i, b] of boots.entries()) {
    check(/^[a-f0-9-]{36}$/u.test(b.boot) && b.key === key && b.request === request && b.checkpoint === checkpoint
      && b.phase === starts[i] && b.records === [0,2,6,8][i] && b.repaired === Number(i === 2)
      && b.skipped === Number(i > 0));
    if (i < 2) {
      const c = b.cut;
      if (launch.Model) check(b.modelStarts === 1 && Number.isInteger(b.firstFieldRequests)
        && b.firstFieldRequests >= (i === 0 ? 2 : 1) && b.firstFieldRequests <= 41);
      else check(!('modelStarts' in b) && !('hint' in b));
      check(c.phase === ['STREAMING', 'GENERATED'][i] && c.sequence === [2,5][i]
        && c.controllerPid === 1 && Number.isInteger(c.agentPid) && c.agentPid > 1
        && c.vmExit === 86 && c.inferenceExit === (launch.Model ? -9 : null)
        && /^[a-f0-9]{32}$/u.test(c.challenge) && hex(c.prefixSha256)
        && c.written > 0 && c.written === Math.floor(c.length / 2));
      if (i === 1) {
        const full = Buffer.from(signed[5], 'base64');
        check(full.length === c.length && sha(full.subarray(0, c.written)) === c.prefixSha256);
      }
    } else check(!b.cut && !('modelStarts' in b) && b.seal === previous && b.combined === g.Combined);
  }
  return { g, initial };
}

export function replayGuest(proof, bundle) {
  const { g, initial } = validate(proof);
  const cwd = mkdtempSync(join(tmpdir(), 'changeplane-guest-'));
  const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '' };
  const git = (args, input) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, input, env, timeout: 10000, maxBuffer: 256000, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    git(['init', '--bare', '-q', '--initial-branch=integration', '--object-format=sha1']);
    const expected = {};
    function put(type, data) {
      const hash = git(['hash-object', '-w', '-t', type, '--stdin'], data).toString().trim();
      expected[hash] = Buffer.concat([Buffer.from(type + ' ' + Buffer.byteLength(data) + '\0'), Buffer.from(data)]).toString('base64');
      return hash;
    }
    function commit(sources, message, parents) {
      const items = Object.entries(sources).map(([name, data]) =>
        Buffer.concat([Buffer.from('100644 ' + name + '.mjs\0'), Buffer.from(put('blob', data), 'hex')]));
      const tree = put('tree', Buffer.concat(items));
      const who = ' Retry <local@example.invalid> 1700000000 +0000\n';
      return put('commit', 'tree ' + tree + '\n' + parents.map(p => 'parent ' + p + '\n').join('')
        + 'author' + who + 'committer' + who + '\n' + message + '\n');
    }
    const matches = objects => Object.keys(objects).length === Object.keys(expected).length
      && Object.entries(expected).every(([id, bytes]) => objects[id] === bytes);
    check(g.Base === commit({}, 'Synthetic issue 1 ' + proof.launch.Volume, [])
      && g.API === commit({ api }, 'API retry classifier', [g.Base])
      && g.Broken === commit({ web: broken }, 'Web negative control', [g.Base]) && matches(initial.Objects)
      && g.Web === commit({ web: expectedWeb }, 'Share the pending request', [g.Broken])
      && g.Combined === commit({ api, web: expectedWeb }, 'Local integration only', [g.API, g.Web])
      && matches(g.Objects));
    for (const [ref, head] of [['heads/integration', g.Combined], ['pull/1/head', g.API], ['pull/2/head', g.Web]]) {
      git(['update-ref', 'refs/' + ref, head]);
    }
    git(['fsck', '--strict', '--full']);
    const read = (id, name) => git(['show', id + ':' + name + '.mjs']).toString();
    check(exercise({ web: read(g.Broken, 'web') }, cwd) === 'DUPLICATE_REQUEST'
      && exercise({ api: read(g.API, 'api') }, cwd) === null && exercise({ web: read(g.Web, 'web') }, cwd) === null
      && exercise({ api: read(g.Combined, 'api'), web: read(g.Combined, 'web') }, cwd) === null);
    if (bundle) writeFileSync(bundle, git(['bundle', 'create', '-', '--all']), { mode: 0o600, flag: 'wx' });
    return { status: 'LOCAL_BEHAVIOR_REPLAYED', heads: [g.API, g.Web], combined: g.Combined, repairCommits: 1,
      limitation: 'Synthetic. Replay verifies the signed chain, Git and behavior. VM and model events are local observations.' };
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    check([3, 4].includes(process.argv.length));
    console.log(JSON.stringify(replayGuest(readBoundedJson(process.argv[2], { noFollow: true }), process.argv[3])));
  } catch { console.error('Guest evidence held. Inspect the trusted runtime and original disk experiment.'); process.exitCode = 2; }
}
