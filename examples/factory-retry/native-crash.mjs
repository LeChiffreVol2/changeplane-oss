// Destructive fault injection is restricted to this process and its own
// child. No PID, command, external repository or model prompt is accepted.
import { runTrial } from './native-trial.mjs';

const [, , stage, root, binary, point] = process.argv;
const points = ['IN_FLIGHT', 'STREAMING', 'GENERATED', 'APPLYING', 'SOURCE', 'SOURCE_PUBLISHED', 'INDEX',
  'WRITER', 'REFS', 'CHECKED', 'SNAPSHOT', 'MERGE', 'RESULT', 'SEALED'];
const disk = /^(?:(?:IN_FLIGHT|GENERATED|APPLYING|READY|FINALIZING|SEALED)_(?:PRIMARY|REPLICA|CURSOR|WITNESS)|SESSION|SOURCE|SNAPSHOT|PIN|RESULT|REPAIR)_(?:PARTIAL|SYNCED|RENAMED)$/u;
try {
  if (!(points.includes(point) || disk.test(point)) || !['resume', 'recover'].includes(stage) || process.argv.length !== 6) throw new Error();
  process.umask(0o077);
  const result = await runTrial(stage, root, binary, undefined, (phase, stopClient) => {
    if (phase !== point) return;
    if (stopClient && !stopClient()) throw new Error();
    process.kill(process.pid, 'SIGKILL');
  });
  console.error('Requested crash point was not reached. Trial ended ' + result.status + '.');
  process.exitCode = 1;
} catch {
  console.error('Fault drill held. Check the original durable campaign before continuing.');
  process.exitCode = 2;
}
