// Host-side adapter for one disposable exercise. Only the guest's boot
// handshake may start a turn. No shell commands, paths or credentials travel
// over the serial link. The worker exits on loss of the durability receipt.
import { createHash } from 'node:crypto';
import { existsSync, readSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { atomicFile, privateFolder } from '../../../community/factory-recovery.js';
import { digest, requireCase, same } from '../../../community/factory-proof.js';
import { readBoundedJson } from '../../../community/rollout.js';
import { bootTrial } from '../native-trial.mjs';

const checksum = data => createHash('sha256').update(data).digest('hex');
const telemetry = event => writeSync(2, JSON.stringify(event) + '\n');
const chunk = Buffer.alloc(32768);
let buffer = '';
// Only emit local stage names and bounded counters. Never forward guest
// lines, native client output, paths or exception text to the driver.
let step = 'handshake', acknowledged = 0;
function read() {
  while (!buffer.includes('\n')) {
    const n = readSync(0, chunk);
    requireCase(n > 0);
    buffer += chunk.toString('ascii', 0, n);
    requireCase(buffer.length < 524288);
  }
  const pos = buffer.indexOf('\n');
  const line = buffer.slice(0, pos).trimEnd();
  buffer = buffer.slice(pos + 1);
  requireCase(line.startsWith('CP '));
  return line.slice(3);
}
function send(text) {
  const bytes = Buffer.from(text + '\n');
  let offset = 0;
  while (offset < bytes.length) {
    const n = writeSync(1, bytes, offset, bytes.length - offset);
    requireCase(n > 0);
    offset += n;
  }
}

async function main() {
  process.umask(0o077);
  privateFolder(process.cwd());
  const [command, boot, id, skipped] = read().split(' ');
  requireCase(command === 'BOOT' && /^[0-9a-f-]{36}$/u.test(boot) && digest(id)
    && id === process.argv[2] && /^\d+$/u.test(skipped));
  const records = [];
  let event = read();
  while (event.startsWith('RECORD ')) {
    const bytes = Buffer.from(event.slice(7), 'base64');
    requireCase(records.length < 40 && bytes.length <= 262144 && bytes.toString('base64') === event.slice(7));
    records.push(bytes);
    event = read();
  }
  requireCase(event === 'RUN ' + records.length);
  step = 'pin';
  const root = join(process.cwd(), 'issue'), marker = join(process.cwd(), 'ack.json');
  const receipt = count => ({ id, count, sha256: checksum(records[count - 1]) });
  // This pin cannot reconstruct a lost journal. It detects rollback past
  // any record for which this host already allowed a side effect.
  if (records.length) {
    const pin = readBoundedJson(marker, { noFollow: true });
    requireCase(Number.isSafeInteger(pin.count) && pin.count > 0 && records.length >= pin.count
      && records.length <= pin.count + 1 && same(pin, receipt(pin.count)));
  } else requireCase(!existsSync(marker) && !existsSync(root));
  const last = records.length ? JSON.parse(records.at(-1)).body.phase : 'NEW';
  requireCase(['NEW', 'IN_FLIGHT', 'GENERATED', 'SEALED'].includes(last));
  const start = { event: 'boot', boot, id, last, records: records.length, skipped: Number(skipped) };
  step = 'verify';
  const result = await bootTrial(root, join(process.cwd(), 'client'), {
    id, records,
    confirm() {
      step = 'restore';
      send('VERIFIED');
      const restored = /^RESTORED (\d+)$/u.exec(read());
      requireCase(restored);
      atomicFile(marker, JSON.stringify(receipt(records.length)));
      acknowledged = records.length;
      step = 'advance';
      telemetry({ ...start, repaired: Number(restored[1]) });
    },
    persist(bytes) {
      step = 'append';
      const hash = checksum(bytes);
      send('APPEND ' + bytes.toString('base64'));
      const line = read();
      if (line.startsWith('CUT ')) {
        const [, phase, sequence, written, length] = line.split(' ');
        const record = JSON.parse(bytes).body;
        requireCase(phase === record.phase && Number(sequence) === records.length
          && Number(length) === bytes.length && Number(written) === Math.floor(bytes.length / 2));
        telemetry({ event: 'cut', phase, sequence: Number(sequence), written: Number(written), length: bytes.length });
        // Block the turn until the VM disappears. Never acknowledge a cut.
        step = 'cut';
        read();
        step = 'unexpected';
        throw new Error('UNEXPECTED_RESPONSE');
      }
      requireCase(line === 'ACK ' + (records.length + 1) + ' ' + hash);
      records.push(bytes);
      step = 'pin';
      atomicFile(marker, JSON.stringify(receipt(records.length)));
      acknowledged = records.length;
      step = 'advance';
    },
  });
  requireCase(['LOCAL_BEHAVIOR_OBSERVED', 'ALREADY_SEALED', 'HELD'].includes(result.status));
  step = 'finish';
  send('FINISH');
  requireCase(read() === 'DONE ' + records.length);
  telemetry({ event: 'finished', status: result.status, records: records.length });
}

main().catch(error => {
  const reason = error?.message === 'NATIVE_TURN_UNAVAILABLE' ? 'client'
    : ['EPIPE', 'EIO', 'EAGAIN', 'ENOSPC'].includes(error?.code) ? 'io' : 'validation';
  telemetry({ event: 'held', step, acknowledged, reason });
  process.exitCode = 2;
});
