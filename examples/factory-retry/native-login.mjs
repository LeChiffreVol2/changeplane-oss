// One local campaign per opt-in macOS login item. No watcher or polling.
// Only the trusted operator can arm it, outside the client protocol.
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { privateDigest } from '../../community/factory-native.js';
import { flushPath } from '../../community/factory-recovery.js';
import { digest, requireCase } from '../../community/factory-proof.js';
import { restartTrial, runTrial } from './native-trial.mjs';

const script = fileURLToPath(import.meta.url);
const label = campaign => 'io.changeplane.retry.' + campaign;
const path = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
const xml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function loginPlan(root, binary, campaign) {
  requireCase(digest(campaign) && isAbsolute(root) && isAbsolute(binary));
  const { username, homedir } = userInfo();
  const args = ['/usr/bin/env', '-i', 'HOME=' + homedir, 'USER=' + username, 'LOGNAME=' + username, 'PATH=' + path,
    process.execPath, script, 'restart', root, binary, campaign];
  requireCase(args.every(item => !/[\x00-\x1f\x7f]/u.test(item)));
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>${label(campaign)}</string>
  <key>ProgramArguments</key>
  <array>
${args.map(item => '    <string>' + xml(item) + '</string>').join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
`;
  return { args, plist, target: join(homedir, 'Library', 'LaunchAgents', label(campaign) + '.plist') };
}

function checkDirectory(dir) {
  const stat = lstatSync(dir);
  requireCase(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o022));
}

function install({ target, plist }) {
  const dir = dirname(target);
  checkDirectory(dirname(dir));
  if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
  checkDirectory(dir);
  const temp = join(dir, '.changeplane-' + randomUUID());
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeFileSync(fd, plist);
    fsyncSync(fd);
    linkSync(temp, target); // exclusive publication, no replacement
  } finally {
    closeSync(fd);
    unlinkSync(temp);
    flushPath(dir);
  }
}

function disarm({ target, plist }) {
  if (process.platform !== 'darwin') return;
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return;
  checkDirectory(dirname(dirname(target)));
  checkDirectory(dirname(target));
  requireCase(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() && !(stat.mode & 0o077)
    && privateDigest(target, 16384) === createHash('sha256').update(plist).digest('hex'));
  unlinkSync(target);
  flushPath(dirname(target));
}

async function main([action, root, binary, id, ...extra]) {
  requireCase(extra.length === 0 && isAbsolute(root) && isAbsolute(binary));
  if (action === 'restart' || action === 'disarm') {
    const plan = loginPlan(root, binary, id);
    if (action === 'disarm') {
      requireCase(process.platform === 'darwin');
      disarm(plan);
      return { status: 'DISARMED' };
    }
    try {
      const result = await restartTrial(root, binary, id);
      return { status: result.status, campaign: id };
    } finally {
      // A normal exit including a hold consumes this login item. A sudden
      // loss leaves it available for the next login under the same deadline.
      disarm(plan);
    }
  }
  requireCase(!id && ['prepare', 'arm'].includes(action));
  root = realpathSync(root);
  binary = realpathSync(binary);
  const status = await runTrial('status', root, binary);
  requireCase(status.status === 'CHECKPOINT_FOUND');
  const plan = loginPlan(root, binary, status.campaign);
  if (action === 'prepare') return plan.plist;
  requireCase(process.platform === 'darwin');
  install(plan);
  return { status: 'ARMED_FOR_NEXT_LOGIN', campaign: status.campaign, deadline: status.deadline };
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  process.umask(0o077);
  try {
    const result = await main(process.argv.slice(2));
    process.stdout.write(typeof result === 'string' ? result : JSON.stringify(result) + '\n');
    if (result.status === 'HELD') process.exitCode = 1;
  } catch {
    console.error('Login recovery held. Inspect the original campaign, clock and local permissions before retrying.');
    process.exitCode = 2;
  }
}
