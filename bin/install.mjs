#!/usr/bin/env node
// Standalone bootstrap: inspect this file before running. No npm or lifecycle scripts.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, lstatSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const repository = 'LeChiffreVol2/changeplane';
const sha = /^[a-f0-9]{40}$/u;
const capabilities = {
  'import-evidence': ['community/evidence.js','community/evidence-cli.js','community/effect-engine.js','community/outcome-core.js','community/portable.js'],
  'offline-review': ['community/offline-review.js','community/shadow.js','community/factory-spec.js','community/readiness.js'],
  'local-verify': ['community/local-verify.js','community/local-scan.js'],
  onboard: ['community/onboard.js'],
  mcp: ['community/mcp.js'],
};
const required = ['bin/changeplane.js', 'community/pipeline.js', 'community/session.js', 'community/review-decisions.js', 'skills/changeplane/SKILL.md'];
async function read(path) {
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
    redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'changeplane-installer', 'X-GitHub-Api-Version': '2022-11-28' },
  });
  if (!response.ok) { await response.body?.cancel(); throw new Error('GitHub is unavailable or rate limited. Retry installation later.'); }
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2_000_000) throw new Error('Installation metadata exceeds the limit.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

/** Install one CI-verified main revision into a new directory. Existing data is untouched. */
export async function install(destination, { readMetadata = read, executeGit = execFileSync, source = `https://github.com/${repository}.git`, requireCapability } = {}) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major === 22 && minor >= 18 || major === 24)) throw new Error('Use Node.js 22.18+ or 24.');
  if (!destination || destination.startsWith('-')) throw new Error('Supply a NEW runtime directory with an existing parent.');
  const root = resolve(destination);
  if (requireCapability!==undefined && !Object.hasOwn(capabilities,requireCapability)) throw new Error('Unsupported runtime capability.');
  const metadataAt=async path=>{
    try {return await readMetadata(path);}
    catch {throw new Error('Installation metadata unavailable. Keep the previous runtime and retry when CI is available.');}
  };
  const metadata = await metadataAt('/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=1');
  const run = metadata?.workflow_runs?.[0];
  const valid = item => item && Number.isSafeInteger(item.id) && item.id > 0 && sha.test(item.head_sha)
    && Number.isSafeInteger(item.run_attempt) && item.run_attempt > 0
    && item.head_branch === 'main' && item.event === 'push' && item.status === 'completed' && item.conclusion === 'success'
    && item.repository?.full_name === repository && item.head_repository?.full_name === repository
    && item.path === '.github/workflows/ci.yml';
  if (!valid(run)) throw new Error('No successful main CI revision is available. Retry after CI completes.');
  const selected={id:run.id,head_sha:run.head_sha,run_attempt:run.run_attempt};
  const scratch = mkdtempSync(join(tmpdir(), 'changeplane-install-'));
  let created = false;
  try {
    mkdirSync(root, { mode: 0o700 }); created = true;
    const env = { PATH: process.env.PATH, HOME: scratch, USERPROFILE: scratch,
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(scratch, 'no-config'), GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' };
    const git = args => executeGit('git', ['-c', 'core.hooksPath=' + scratch, '-c', 'credential.helper=', ...args], {
      cwd: root, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 2_000_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    git(['init', '--quiet', '--template=', '.']);
    git(['-c', 'protocol.file.allow=never', 'fetch', '--quiet', '--depth=1', '--no-tags', source, run.head_sha]);
    git(['checkout', '--quiet', '--detach', run.head_sha]);
    if (git(['rev-parse', 'HEAD']).trim() !== run.head_sha) throw new Error('Installed revision does not match CI.');
    // Probe the implementation itself in a monorepo, including when a bridge still exists.
    const split = existsSync(join(root, 'open-source'));
    const implementation = path => split && path.startsWith('community/') ? 'open-source/' + path : path;
    for (const path of new Set([...required, ...required.map(implementation)])) {
      if (!lstatSync(join(root, path)).isFile() || !readFileSync(join(root, path)).length) throw new Error('The verified revision lacks current capabilities. Wait for current main CI.');
    }
    const available=Object.entries(capabilities).filter(([name,paths])=>{
      try {
        const files=['community/cli.js',...paths].map(implementation);
        return files.every(file=>lstatSync(join(root,file)).isFile() && readFileSync(join(root,file)).length>0) &&
          readFileSync(join(root,implementation('community/cli.js')),'utf8').includes("'"+name+"'");
      } catch {return false;}
    }).map(([name])=>name);
    if (requireCapability && !available.includes(requireCapability)) {
      throw new Error('MISSING_CAPABILITY');
    }
    const tip=await metadataAt('/git/ref/heads/main');
    if(tip?.ref!=='refs/heads/main' || tip.object?.type!=='commit' || !sha.test(tip.object.sha)) throw new Error('INVALID_REF');
    const mainRevision=tip.object.sha;
    const confirmed = await metadataAt(`/actions/runs/${selected.id}`);
    if (!valid(confirmed) || confirmed.id !== selected.id || confirmed.head_sha !== selected.head_sha || confirmed.run_attempt !== selected.run_attempt) throw new Error('CI changed during installation. Retry after it settles.');
    return { schemaVersion: 1, kind: 'changeplane.installation', repository, sourceRevision: selected.head_sha,
      mainRevision, matchesMain: mainRevision===selected.head_sha, detectedCapabilities:available, runAttempt:selected.run_attempt,
      verifiedRun: `https://github.com/${repository}/actions/runs/${selected.id}`, runtime: root,
      command: [process.execPath, join(root, 'bin/changeplane.js')], skill: join(root, 'skills/changeplane/SKILL.md'),
      nextAction: mainRevision!==selected.head_sha ?
        'This verified revision differs from main. Check runtime capabilities before use. Wait for successful main CI if you need newer behavior.' :
        'Give your agent this runtime and skill path, then run doctor for your target repository. No repository has been connected.' };
  } catch (error) {
    if (created) rmSync(root, { recursive: true, force: true });
    if(error.message==='MISSING_CAPABILITY') throw new Error('Verified revision '+selected.head_sha+' lacks '+requireCapability+'. Keep the previous runtime and wait for current main CI.');
    throw new Error('Installation could not finish. Existing directories are preserved. Check Node, Git, network access and successful current main CI, then use a new directory.');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3 && !(process.argv.length===5 && process.argv[3]==='--require')) throw new Error('Usage: node install.mjs NEW_RUNTIME_DIRECTORY [--require CAPABILITY]');
    process.stdout.write(JSON.stringify(await install(process.argv[2],{requireCapability:process.argv[4]}), null, 2) + '\n');
  } catch (error) { process.stderr.write(JSON.stringify({ code: 'INSTALL_UNAVAILABLE', nextAction: error.message }) + '\n'); process.exitCode = 2; }
}
