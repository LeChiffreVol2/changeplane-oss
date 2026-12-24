// The verifier process gets neither scenario labels nor the answer key.
import { createInterface } from 'node:readline';
import { channel } from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../../community/local-advisor.js';
import { verifyLocal } from '../../community/local-verify.js';
import { unavailable } from '../../community/transport.js';
import { meter } from './local-meter.mjs';

let processes = 0;
const external = meter(true);
channel('child_process').subscribe(() => { processes++; });
const clock = () => Number(process.hrtime.bigint())/1e6;
// Already inside the enclosing macOS sandbox. The launcher compiled this
// exact helper in its private scratch directory, outside the test packets.
const command = join(process.argv[2],'advisor');
const pinHelper = process.argv[3];
for await (const line of createInterface({ input:process.stdin })) {
  const { root,pin,mode,env,profile,start,fresh } = JSON.parse(line);
  const t = clock(), cpu = process.cpuUsage(), count = processes;
  let output;
  try {
    const peer = mode !== 'rules' && pinHelper && digest(readFileSync(command)) === pinHelper
      ? { command,args:[],hash:pinHelper } : undefined;
    const r = await verifyLocal(root,pin,{ mode,env,profile,peer });
    output = { decision:r.decision,selection:r.selection,scanMs:r.scanMs,
      tests:r.reports.reduce((n,p) => n+p.checks.length,0),
      candidates:r.reports.length, firstMs:r.firstFindingMs === null ? null : t-start+r.firstFindingMs,
      reportHash:digest(JSON.stringify(r.reports)),
      details:r.reports.map(p => p.checks.map(({signals,gaps}) => ({signals,gaps}))) };
  } catch (e) {
    output = { decision:'UNAVAILABLE',code:unavailable(e).code };
  }
  const usage = fresh ? process.cpuUsage() : process.cpuUsage(cpu);
  console.log(JSON.stringify({ ...output,cpuMs:(usage.user+usage.system)/1000,
    peakKiB:process.resourceUsage().maxRSS,children:processes-count,external:external.events.splice(0) }));
}
