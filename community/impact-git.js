import { spawnSync } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { devNull, tmpdir } from 'node:os';
import { normalizeRepoPath } from '../src/lib/changeplane.js';
import { CollectionError } from './transport.js';

const sha = /^[a-f0-9]{40}$/u;
const mappingPath = 'changeplane/impact.json';
const unavailable = () => { throw new CollectionError('IMPACT_GIT_UNAVAILABLE'); };

// Git may otherwise fetch missing blobs in a partial clone. Keep repository
// scripts, inherited Git options and provider credentials out of these reads.
export function localGit(cwd) {
  const env = {
    PATH: process.env.PATH, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
    // The macOS Git launcher otherwise warns on stderr inside a sandbox,
    // making an empty grep indistinguishable from a failed source scan.
    TMPDIR: tmpdir(),
    GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C',
  };
  return (args, { missing = false, maxBuffer = 2_000_000 } = {}) => {
    const result = spawnSync('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false',
      '-c', 'core.hooksPath=' + devNull, '-c', 'protocol.allow=never', ...args],
      { cwd, env, timeout: 10_000, maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] });
    if (result.error || result.signal) unavailable();
    if (missing && result.status === 1 && result.stderr.length === 0) return null;
    if (result.status !== 0 || !isUtf8(result.stdout)) unavailable();
    return result.stdout.toString('utf8');
  };
}

function refName(ref) {
  if (typeof ref !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,254}$/u.test(ref)
    || ref.includes('..') || ref.includes('//')) unavailable();
  let name = ref;
  if (ref !== 'HEAD' && !sha.test(ref) && !ref.startsWith('refs/')) {
    name = (ref.startsWith('origin/') ? 'refs/remotes/' : 'refs/heads/') + ref;
  }
  return name;
}

function revision(git, ref) {
  const name = refName(ref);
  const id = git(['rev-parse', '--verify', '--end-of-options', name + '^{commit}']).trim();
  if (!sha.test(id) || sha.test(ref) && ref !== id) unavailable();
  return id;
}

function revisions(git, { defaultRef, base, head = 'HEAD', localReview }) {
  const trustedRef = defaultRef ?? (git(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/HEAD']).trim() || 'refs/heads/main');
  if (!/^refs\/(?:heads|remotes)\/.+/u.test(trustedRef)) unavailable();
  if (localReview && base === undefined && head === 'HEAD') {
    // Read both commits together at each checkpoint. --revs-only can silently
    // omit a missing ref, so accept exactly two complete object IDs in order.
    const pair = git(['rev-parse', '--revs-only', '--end-of-options',
      refName(trustedRef) + '^{commit}', 'HEAD^{commit}']).split('\n');
    if (pair.length !== 3 || pair[2] !== '' || !sha.test(pair[0]) || !sha.test(pair[1])) {
      throw new CollectionError('LOCAL_BASE_UNAVAILABLE');
    }
    return { trustedTip:pair[0], baseSha:pair[0], headSha:pair[1] };
  }
  const trustedTip = revision(git, trustedRef);
  const baseSha = base === undefined ? trustedTip : revision(git, base);
  const headSha = revision(git, head);
  return { trustedTip, baseSha, headSha };
}

export function exactImpactPath(path) {
  try {
    return typeof path === 'string' && path.length <= 300 && normalizeRepoPath(path) === path
      && !/[\u0080-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(path)
      && !path.split('/').some(part => part.toLowerCase() === '.git');
  } catch { return false; }
}

function changedFiles(git, mergeBase, headSha, allowEmpty = false) {
  const diff = git(['diff-tree', '--no-commit-id', '-r', '-z', '--name-status', '--no-color', '--no-ext-diff',
    '--no-textconv', '--ignore-submodules=none', '--find-renames=50%', '-l1000', mergeBase, headSha, '--']);
  if (!diff && allowEmpty) return [];
  if (!diff) throw new CollectionError('IMPACT_EMPTY_DIFF');
  if (!diff.endsWith('\0')) unavailable();
  const fields = diff.slice(0, -1).split('\0');
  const files = [];
  for (let index = 0; index < fields.length;) {
    const status = fields[index++];
    if (!/^(?:[ADMT]|R[0-9]{1,3})$/u.test(status)) unavailable();
    const previousPath = status.startsWith('R') ? fields[index++] : null;
    const path = fields[index++];
    if (!exactImpactPath(path) || previousPath !== null && !exactImpactPath(previousPath)) unavailable();
    files.push({ status: status[0], path, ...(previousPath ? { previousPath } : {}) });
    if (files.length > 3000) throw new CollectionError('COLLECTION_LIMIT');
  }
  return files;
}

function trustedFiles(git, baseSha, parse = JSON.parse) {
  const files = new Map();
  const entries = git(['ls-tree', '--full-tree', '-z', baseSha, '--', '.changeplane.json', mappingPath]);
  for (const entry of entries.split('\0').filter(Boolean)) {
    const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/u.exec(entry);
    if (!match) throw new CollectionError('IMPACT_CONFIG_INVALID');
    const source = git(['cat-file', 'blob', match[1]], { maxBuffer: 64_000 });
    try {
      const value = parse(source);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      files.set(match[2], value);
    } catch { throw new CollectionError('IMPACT_CONFIG_INVALID'); }
  }
  return { policy: files.get('.changeplane.json'), mapping: files.get(mappingPath) };
}

function sourceIndex(git, baseSha) {
  // Restrict the optional import scan to text in trusted JS/TS blobs. An
  // incomplete scan must never remove the actual diff or path protections.
  try {
    const paths = git(['ls-tree', '--full-tree', '-r', '-z', '--name-only', baseSha], { maxBuffer: 4_000_000 });
    const tracked = new Set(paths.split('\0').filter(Boolean));
    if (tracked.size > 50_000) return null;
    const lines = git(['-c', 'grep.lineNumber=false', '-c', 'grep.column=false',
      'grep', '--no-color', '--full-name', '--no-textconv', '-I', '-z', '-E',
      '-e', '(from[[:space:]]+|import[[:space:]]*|require[[:space:]]*\\(|\\.observe[[:space:]]*\\()',
      baseSha, '--', '*.js', '*.jsx', '*.ts', '*.tsx', '*.mjs', '*.cjs', '*.mts', '*.cts'],
      { missing: true, maxBuffer: 4_000_000 }) ?? '';
    return { tracked, lines, prefix: baseSha + ':' };
  } catch { return null; }
}

function currentCheckout(cwd) {
  const parts = localGit(cwd)(['rev-parse','--show-toplevel','--symbolic-full-name','HEAD']).replace(/\r?\n$/u,'').split(/\r?\n/u);
  if (parts.length!==2 || !parts[0]) unavailable();
  return { root:parts[0], branch:parts[1] };
}

export function readImpactSnapshot(options) {
  let top, checkout;
  try {
    if (options.remember) {
      checkout = currentCheckout(options.cwd);
      top = checkout.root;
    } else top = localGit(options.cwd ?? process.cwd())(['rev-parse', '--show-toplevel']).replace(/\r?\n$/u, '');
  } catch (error) {
    if (options.localReview) throw new CollectionError('LOCAL_DIRECTORY_INVALID');
    throw error;
  }
  const git = localGit(top);
  if (options.repository) {
    const url = git(['config', '--local', '--get', 'remote.origin.url']).trim();
    const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/u.exec(url);
    if (match?.[1].toLowerCase() !== options.repository.toLowerCase()) throw new CollectionError('IMPACT_REPOSITORY_MISMATCH');
  }
  const binding = revisions(git, options);
  const { trustedTip, baseSha, headSha } = binding;
  if (baseSha !== trustedTip) {
    const history = git(['rev-list', '--first-parent', '--max-count=10000', trustedTip]);
    if (!history.split('\n').includes(baseSha)) throw new CollectionError('IMPACT_BASE_UNTRUSTED');
  }
  const mergeBase = git(['merge-base', '--all', baseSha, headSha]).trim();
  if (!sha.test(mergeBase)) unavailable();
  const files = changedFiles(git, mergeBase, headSha);
  const trusted = trustedFiles(git, baseSha, options.parseConfig);
  const source = options.skipSourceIndex ? null : sourceIndex(git, baseSha);
  const current = revisions(git, options);
  if (current.headSha !== headSha || current.baseSha !== baseSha || current.trustedTip !== trustedTip) {
    throw new CollectionError('EVIDENCE_CHANGED');
  }
  return { binding: { ...binding, mergeBase }, files, ...trusted, source, ...(checkout ? {checkout} : {}) };
}

// A previous observation may add context, never narrow the full PR diff.
export function changesSince(cwd, binding, previous) {
  const git = localGit(cwd);
  try {
    if (!sha.test(previous) || previous === binding.mergeBase ||
        git(['merge-base', binding.mergeBase, previous]).trim() !== binding.mergeBase ||
        git(['merge-base', previous, binding.headSha]).trim() !== previous) {
      throw new Error();
    }
    return changedFiles(git, previous, binding.headSha, true);
  } catch { throw new CollectionError('LOCAL_PRIOR_INVALID'); }
}

export function verifyLocalRefs(options, binding, checkout) {
  if (checkout) {
    const latest=currentCheckout(options.cwd);
    if (latest.root!==checkout.root || latest.branch!==checkout.branch) throw new CollectionError('EVIDENCE_CHANGED');
  }
  const current = revisions(localGit(options.cwd), options);
  if (current.headSha !== binding.headSha || current.trustedTip !== binding.trustedTip) {
    throw new CollectionError('EVIDENCE_CHANGED');
  }
}
