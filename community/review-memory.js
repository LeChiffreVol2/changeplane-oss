// A local comparison hint only. No path, branch name, policy or evidence is stored.
import { hash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { boundedFile, privateRoot } from './evidence-cli.js';
import { CollectionError } from './transport.js';
import { changesSince } from './impact-git.js';

function requireSafe(condition) { if (!condition) throw new Error(); }
function optional(fn) {
  try { return fn(); } catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}
function protect(fn) {
  try { return fn(); } catch (error) {
    if (error instanceof CollectionError && ['EVIDENCE_CHANGED','LOCAL_REVIEW_BUSY','LOCAL_CI_EXPIRED','LOCAL_CI_INVALID','IMPACT_GIT_UNAVAILABLE'].includes(error.code)) throw error;
    throw new CollectionError('LOCAL_MEMORY_UNAVAILABLE');
  }
}

export function reviewMemory({ root, branch }, binding) {
  if (!branch.startsWith('refs/heads/')) throw new CollectionError('LOCAL_BRANCH_REQUIRED');
  return protect(() => {
    const home = homedir();
    requireSafe(isAbsolute(home) && realpathSync(home) === home && process.getuid);
    const owner = lstatSync(home);
    requireSafe(owner.uid === process.getuid() && !(owner.mode & 0o022));
    const dir = join(home,'.changeplane-reviews');
    for (let path=dir;;path=dirname(path)) {
      requireSafe(!optional(()=>lstatSync(join(path,'.git'))));
      if (dirname(path)===path) break;
    }
    const key = hash('sha256',JSON.stringify([root,branch]));
    const file = join(dir,key);
    const lock = file+'.lock';
    const read = () => {
      if (!optional(()=>lstatSync(dir))) return null;
      privateRoot(dir);
      if (!optional(()=>lstatSync(file))) return null;
      const value = boundedFile(file,128,false,true).toString('utf8');
      requireSafe(/^v1 [a-f0-9]{40} [a-f0-9]{40}$/u.test(value));
      return value;
    };
    const before = read();
    const [,base,head] = before?.split(' ') ?? [];
    let previous = null;
    let state = before ? 'BASE_CHANGED' : 'FIRST_ON_BRANCH';
    if (base===binding.baseSha) {
      if (head===binding.headSha) state='SAME_HEAD';
      else {
        try {
          previous = { headSha:head, changes:changesSince(root,binding,head) };
          state='COMPARED';
        } catch (error) {
          if (error.code!=='LOCAL_PRIOR_INVALID') throw error;
          state='HISTORY_CHANGED';
        }
      }
    }
    return { previous, state, publish(verify) {
      protect(() => {
        try { mkdirSync(dir,{mode:0o700}); } catch (e) { if (e.code!=='EEXIST') throw e; }
        privateRoot(dir);
        try { mkdirSync(lock,{mode:0o700}); } catch { throw new CollectionError('LOCAL_REVIEW_BUSY'); }
        try {
          if (before!==read()) throw new CollectionError('LOCAL_REVIEW_BUSY');
          verify();
          if (state==='SAME_HEAD') return;
          const temp = join(lock,randomUUID());
          try {
            writeFileSync(temp,'v1 '+binding.baseSha+' '+binding.headSha,{mode:0o600,flag:'wx',flush:true});
            renameSync(temp,file);
          } finally { optional(()=>unlinkSync(temp)); }
        } finally { rmdirSync(lock); }
      });
    }};
  });
}
