// Deliberately loaded only by explicit CLI options. No network, background
// collection, model interface, project settings or environment opt-in.
import { randomBytes, createHmac } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, opendirSync,
  realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { boundedFile, privateRoot } from './evidence-cli.js';
import { check, decode, encode, snapshot, summarize, withdrawal } from './analytics-report.js';

const help = [
  'Optional product analytics. Off by default. No traffic or uploads.',
  'Start a private 30-day session with self-reported discovery and optional acquisition.',
  '  analytics start external|owner|synthetic CHANNEL [METHOD] --consent',
  '  CHANNEL = website|github|search|community|agent|referral|direct|unknown',
  '  METHOD = clone|install|archive|other (or use analytics acquired METHOD later)',
  'Only checks with --measure-pr NUMBER (check-local) or --measure (inspect/onboard) participate.',
  'Use one repository and one mode. A second PR is distinct. Confirm its order separately.',
  '  analytics next yes|no CODE     Was this your very next PR?',
  '  analytics useful yes|no CODE   Did this finding help you?',
  '  analytics status | preview | export --consent | withdraw --consent | stop',
  '  analytics summarize PRIVATE_DIRECTORY',
  'State stays in ~/.changeplane-analytics. Local tags never leave in a report.',
  'Export writes a linkable session report locally. Share only report.json if you choose.',
  'Stop deletes managed files. Copies need separate deletion. See docs/analytics.md.',
].join('\n')+'\n';
const lifetime = 30*86400000;
const hex = (x,size) => typeof x === 'string' && x.length === size && /^[0-9a-f]+$/u.test(x);
const random = size => randomBytes(size).toString('hex');
const optional = path => lstatSync(path,{throwIfNoEntry:false});

function state(x) {
  const event = snapshot(x.event);
  check(hex(x.secret,64) && Number.isSafeInteger(x.start) && x.start > 0);
  check(Number.isSafeInteger(x.last) && x.last >= x.start && x.last-x.start < lifetime);
  for (const tag of [x.scope,x.first]) check(event.activated ? hex(tag,64) : tag === null);
  check(event.repeated ? hex(x.second,64) && x.first !== x.second : x.second === null);
  check(x.answer === null || (hex(x.answer,12) && event.finding && !event.useful));
  check(x.order === null || (hex(x.order,12) && event.repeated && !event.next));
  return {event,secret:x.secret,start:x.start,last:x.last,scope:x.scope,first:x.first,
    second:x.second,answer:x.answer,order:x.order};
}

function outsideCheckout(path) {
  for (let dir=path;;dir=dirname(dir)) {
    check(!optional(join(dir,'.git')));
    if (dirname(dir) === dir) break;
  }
}

function syncDirectory(root) {
  const fd = openSync(root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function save(file, data) {
  const tmp = join(dirname(file),'pending');
  // Under the exclusive directory lock. Never follow or truncate a previous file.
  writeFileSync(tmp,encode(data),{flag:'wx',mode:0o600,flush:true});
  renameSync(tmp,file);
  syncDirectory(dirname(file));
}

function erase(file) {
  const info = optional(file);
  if (!info) return;
  check(info.isFile() && info.uid === process.getuid() && info.nlink === 1);
  unlinkSync(file);
}

function session(action, run) {
  const home = homedir();
  check(typeof process.getuid === 'function' && isAbsolute(home) && realpathSync(home) === home);
  const info = lstatSync(home);
  check(info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o022));
  const root = join(home,'.changeplane-analytics');
  outsideCheckout(home);
  if (!optional(root)) {
    if (action === 'status' || action === 'stop') return {enabled:false};
    check(action === 'start');
    mkdirSync(root,{mode:0o700});
  }
  privateRoot(root);
  outsideCheckout(root);
  const file = join(root,'session.json'), report = join(root,'report.json');
  const lock = join(root,'busy'), pending = join(root,'pending');
  mkdirSync(lock,{mode:0o700});
  try {
    if (action === 'stop') {
      for (const target of [file,pending,report]) erase(target);
      syncDirectory(root);
      return {enabled:false};
    }
    check(!optional(pending));
    const now = Date.now();
    let current = optional(file) ? decode(boundedFile(file,2048,false,true),state) : null;
    if (current) {
      check(now >= current.last);
      if (now-current.start >= lifetime && action !== 'withdraw') {
        erase(file);
        erase(report);
        syncDirectory(root);
        current = null;
      }
    }
    if (action === 'status') return {enabled:!!current, ...(current && {
      expires:new Date(current.start+lifetime).toISOString(), acquired:!!current.event.acquired,
      mode:current.event.activated, repeated:current.event.repeated,
    })};
    if (action === 'start') check(!current && !optional(report));
    else check(current);
    const result = run(current,now);
    if (result.save) save(file,state({...result.save,last:now}));
    if (result.share) {
      if (optional(report)) {
        const previous = decode(boundedFile(report,1024,false,true),snapshot);
        check(previous.session === current.event.session);
      }
      save(report,result.share);
      if (action === 'withdraw') {
        erase(file);
        syncDirectory(root);
      }
    }
    return result.output;
  } finally { rmdirSync(lock); }
}

// Open a ticket before a check and validate it again on commit. A slow check
// cannot enroll itself or move across revocation and subsequent re-enrollment.
export function ticket() {
  return session('measure',current => {
    check(current.event.acquired);
    return {output:current.event.session};
  });
}

export function record(id, {mode,scope,pr,head,finding}) {
  check(typeof pr === 'string' && /^[1-9]\d{0,15}$/u.test(pr) && Number.isSafeInteger(Number(pr)));
  check(typeof scope === 'string' && (mode === 'local' ? /^\d{1,24}:\d{1,24}:\d{1,24}$/u.test(scope)
    : mode === 'github' && /^[1-9]\d{0,15}$/u.test(scope)));
  check(hex(head,40) && typeof finding === 'boolean');
  return session('measure',current => {
    const {event,secret} = current;
    check(event.session === id && event.acquired);
    const tag = (...parts) => createHmac('sha256',Buffer.from(secret,'hex')).update(JSON.stringify(parts)).digest('hex');
    const project = tag('scope',mode,scope), change = tag('pr',project,pr);
    if (!event.activated) {
      event.activated = mode;
      current.scope = project;
      current.first = change;
    }
    check(event.activated === mode && current.scope === project);
    if (current.first !== change && !event.repeated) {
      event.repeated = true;
      current.second = change;
    }
    event.finding ||= finding;
    // Fresh per assessment, including reruns with different CI on the same head.
    const nonce = random(16);
    const code = question => tag(question,change,head,nonce).slice(0,12);
    current.order = !event.next && change === current.second ? code('next') : null;
    current.answer = !event.useful && finding ? code('useful') : null;
    const prompts = ['Analytics saved locally.'];
    if (current.order) prompts.push('Very next PR? analytics next yes|no '+current.order);
    if (current.answer) prompts.push('Helpful finding? analytics useful yes|no '+current.answer);
    return {save:current,output:prompts.join(' ')+'\n'};
  });
}

function* reports(path) {
  const root = resolve(path);
  check(realpathSync(root) === root);
  privateRoot(root);
  outsideCheckout(root);
  const before = lstatSync(root,{bigint:true});
  const dir = opendirSync(root);
  try {
    let count = 0, entry;
    while ((entry=dir.readSync())) {
      check(++count <= 10000 && entry.isFile() && entry.name.endsWith('.json'));
      yield boundedFile(join(root,entry.name),1024,false,true);
    }
    const after = lstatSync(root,{bigint:true});
    check(before.dev === after.dev && before.ino === after.ino && before.ctimeNs === after.ctimeNs);
  } finally { dir.closeSync(); }
}

function command(args) {
  const [action,value,extra] = args;
  if (action === 'summarize' && args.length === 2) return summarize(reports(value));
  if (['status','stop'].includes(action) && args.length === 1) return session(action);
  if (action === 'start' && [4,5].includes(args.length) && args.at(-1) === '--consent') {
    const event = snapshot({version:1,session:random(16),cohort:value,discovered:extra,
      acquired:args.length === 5 ? args[3] : null,activated:null,repeated:false,next:null,finding:false,useful:null});
    return session(action,(_,now) => ({
      save:{event,secret:random(32),start:now,scope:null,first:null,second:null,answer:null,order:null},
      output:{enabled:true,days:30,automaticUpload:false},
    }));
  }
  if (action === 'acquired' && args.length === 2) return session(action,current => {
    check(!current.event.acquired);
    current.event.acquired = value;
    return {save:current,output:{acquired:snapshot(current.event).acquired}};
  });
  if (['next','useful'].includes(action) && args.length === 3 && ['yes','no'].includes(value)) {
    return session(action,current => {
      const key = action === 'next' ? 'order' : 'answer';
      check(current[key] && current[key] === extra);
      current.event[action] = value;
      current[key] = null;
      return {save:current,output:{recorded:true}};
    });
  }
  if (action === 'preview' && args.length === 1) return session(action,current => ({output:{preview:snapshot(current.event)}}));
  if (['export','withdraw'].includes(action) && value === '--consent' && args.length === 2) {
    return session(action,current => ({
      share:action === 'export' ? snapshot(current.event) : withdrawal(current.event.session),
      output:{action,file:'~/.changeplane-analytics/report.json',sent:false},
    }));
  }
  throw new Error();
}

export function analyticsCommand(args) {
  if (!args.length || (args.length === 1 && args[0] === '--help')) return process.stdout.write(help);
  try { process.stdout.write(encode(command(args))); }
  catch {
    process.stderr.write('Analytics unavailable. Check consent, choices, private storage and report format. Nothing sent. See analytics --help.\n');
    process.exitCode = 2;
  }
}
