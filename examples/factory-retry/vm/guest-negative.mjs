// Exercise the real, just-exported evidence. No fixture or model required.
import assert from 'node:assert/strict';
import { readBoundedJson } from '../../../community/rollout.js';
import { replayGuest } from './guest-replay.mjs';

const proof = readBoundedJson(process.argv[2], { noFollow: true });
assert.equal(replayGuest(proof).status, 'LOCAL_BEHAVIOR_REPLAYED');
const mutations = [
  p => p.signed.pop(),
  p => { p.signed[2] = p.signed[1]; },
  p => { p.launch.Deadline += 10000; },
  p => { p.launch.Volume = '1'.repeat(64); },
  p => { p.executables[1] = '0'.repeat(64); },
  p => { p.boots[3].combined = 'f'.repeat(40); },
  p => { p.boots[3].boot = p.boots[2].boot; },
  p => { p.boots[1].cut.agentPid = 1; },
  p => { p.boots[1].cut.inferenceExit = 123; },
  p => { p.boots[1].cut.prefixSha256 = '0'.repeat(64); },
  p => { p.boots[0].cut.written = 1; },
  p => { p.missingTail = 'OK'; },
  p => { p.humanAcceptance = 'ACCEPTED'; },
  p => { p.boots[2].repaired = 0; },
  p => {
    const record = JSON.parse(Buffer.from(p.signed[5], 'base64'));
    record.Body.Answer.Source += 'x';
    p.signed[5] = Buffer.from(JSON.stringify(record)).toString('base64');
  },
];
for (const change of mutations) {
  const copy = structuredClone(proof);
  change(copy);
  assert.throws(() => replayGuest(copy));
}
console.log(JSON.stringify({ rejectedChanges: mutations.length }));
