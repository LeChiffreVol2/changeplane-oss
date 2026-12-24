// Private worker. The parent supplies its immutable snapshot over stdin.
import { inspectOutcome } from './outcome.js';
try {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    if ((bytes += chunk.length) > 16 * 1024 * 1024) process.exit(2);
    chunks.push(chunk);
  }
  const values = JSON.parse(Buffer.concat(chunks).toString());
  if (!Array.isArray(values) || values.length !== 4) process.exit(2);
  const report = inspectOutcome(...values);
  process.stdout.write(JSON.stringify(report));
  process.exitCode = report.decision === 'INCOMPLETE' ? 2 : report.decision === 'INVESTIGATE' ? 1 : 0;
} catch { process.exitCode = 2; }
