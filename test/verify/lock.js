// Bounded exhaustive check of the server lock under concurrency: the real lock scripts of src/remote/guard.js, run by
// a local sh against a sandbox "server" directory, one shell command at a time, in every order against each other,
// driven by the real deploy() and unlock() of src/deploy.js, with cancellation (the SIGINT/SIGTERM handler of
// src/main.js and bin/mydevil-deploy.js), a lost connection, a failed call and a failed write at every step.
//
// Not part of `npm test`: it is slower, and it reports findings instead of guarding a fixed behavior. Run it with
//   node test/verify/lock.js
// See .claude/skills/verify-lock/SKILL.md for what it checks and how to read a counterexample.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { readConfig, deploy, unlock } from '../../src/deploy.js';
import { accessor } from '../../src/cli.js';
import { lockAcquireScript, lockReleaseScript, lockForceReleaseScript, lockStatusScript } from '../../src/remote/guard.js';

const SCENARIOS = {
  // One deployment; every fault at every step. Shortest traces for `free`.
  single: { actors: ['deploy'], faults: 1 },
  // Two deployments of the same target, in every order; no faults.
  pair: { actors: ['deploy', 'deploy'], faults: 0 },
  // Two deployments and `mydevil-deploy unlock --force`, in every order; no faults.
  unlock: { actors: ['deploy', 'deploy', 'unlock'], faults: 0 },
  // Two deployments with one fault in either: about 35 minutes, so only when asked for (--scenario pair-faults).
  'pair-faults': { actors: ['deploy', 'deploy'], faults: 1 },
};
const DEFAULT_SCENARIOS = ['single', 'pair', 'unlock'];

const { values: opts } = parseArgs({
  options: {
    scenario: { type: 'string', default: DEFAULT_SCENARIOS.join(',') },
    // Which properties to check (all by default): exclusive, own, free.
    only: { type: 'string', default: 'exclusive,own,free' },
    // Faults per run (cancel, lost connection, failed call, failed write); overrides the scenario's.
    faults: { type: 'string' },
    // Print up to 3 counterexamples per property and scenario, and explore past them.
    all: { type: 'boolean', default: false },
  },
});
const CHECK = new Set(opts.only.split(','));

// ---------------------------------------------------------------------------------------------------------------
// The model of cancellation is three lines of src/main.js and bin/mydevil-deploy.js. Stop if they changed.
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
for (const file of ['src/main.js', 'bin/mydevil-deploy.js']) {
  const src = fs.readFileSync(path.join(ROOT_DIR, file), 'utf8');
  const handler = /for \(const sig of \['SIGINT', 'SIGTERM'\]\) \{\s*process\.on\(sig, \(\) => \{[\s\S]*?currentChild\.kill\('SIGTERM'\)[\s\S]*?if \(lockRelease\) spawnSync\(lockRelease\[0\], lockRelease\[1\], \{[^}]*timeout: 5000[\s\S]*?process\.exit\(1\);/;
  const setter = /lock: \((\w+)\) => \{\s*lockRelease = \1;\s*\}/;
  if (!handler.test(src) || !setter.test(src)) {
    console.error(`MODEL OUT OF DATE: the cancellation handler or io.lock in ${file} changed; update cancel() in this checker.`);
    process.exit(2);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The sandbox: ws/dist is the source, remote/ is $HOME on the "server".
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-verify-lock-'));
const WS = path.join(ROOT, 'ws');
const REMOTE = path.join(ROOT, 'remote');
fs.mkdirSync(path.join(WS, 'dist'), { recursive: true });
fs.writeFileSync(path.join(WS, 'dist', 'index.html'), 'hello');
const TARGET = 'domains/example.com/public_html';
const LOCK = path.join(REMOTE, `${TARGET}.lock`);
const ENV = { PATH: process.env.PATH, HOME: REMOTE, LC_ALL: 'C' };

function resetServer() {
  fs.rmSync(path.join(REMOTE, 'domains'), { recursive: true, force: true });
  fs.mkdirSync(path.join(REMOTE, 'domains', 'example.com'), { recursive: true });
}

function config() {
  const cfg = readConfig(accessor({ host: 's1.mydevil.net', username: 'login', target: TARGET, strategy: 'sync', health_url: 'off' }));
  cfg.hide = [];
  return cfg;
}

// ---------------------------------------------------------------------------------------------------------------
// One shell command at a time. The real script (the body of remoteSh's `sh -c '…'`) runs with this prelude, which
// wraps every command that touches the lock or writes output. Each wrapper reports to the checker on fd 3 and waits
// for its answer on fd 4: "go", "die" (the connection is gone and sshd closed the channel: writing output kills
// the script) or "fail" (the write of owner.txt fails, as on a full quota). A step is everything a shell does
// between two reports, so `mkdir`, the opening of owner.txt (the redirection), its write, `grep`, `rm -rf` and each
// `test` and `cat` are separate steps.
const PRELUDE = String.raw`
__y() { command printf '%s\n' "$*" >&3; IFS= read -r __a <&4 || exit 98; case $__a in die) exit 141 ;; esac; }
mkdir() { command mkdir "$@"; __r=$?; __y after mkdir $__r; return $__r; }
test() { command test "$@"; __r=$?; __y after test $1 $__r; return $__r; }
grep() { command grep "$@"; __r=$?; __y after grep $__r; return $__r; }
rm() { command rm "$@"; __r=$?; __y after rm $__r; return $__r; }
cat() { __y out cat; command cat "$@"; __r=$?; __y after cat $__r; return $__r; }
echo() { __y out echo "$*"; command echo "$@"; }
printf() { __y write; case $__a in fail) return 1 ;; esac; command printf "$@"; __r=$?; __y after printf $__r; return $__r; }
__y start
`;

/** A short name for a remote script, for counterexamples. @param {string} s */
function describeScript(s) {
  if (/mkdir [^;]*\.lock 2>&1/.test(s)) return 'take the lock';
  if (/grep -qx token=/.test(s)) return 'release the lock';
  if (/echo REMOVED/.test(s)) return 'unlock --force';
  if (/echo FREE/.test(s)) return 'read the lock';
  if (/> [^;]*release\.json/.test(s)) return 'write the release marker';
  if (s === 'rsync') return 'upload (rsync)';
  return s.slice(0, 50);
}
const isLockScript = (/** @type {string} */ s) => ['take the lock', 'release the lock', 'unlock --force', 'read the lock'].includes(describeScript(s));

function lockInfo() {
  try {
    return { ino: fs.statSync(LOCK).ino };
  } catch {
    return null;
  }
}

class Lost extends Error {}

class Shell {
  /**
   * @param {Run} run
   * @param {string} script the command as deploy() sends it to ssh
   * @param {string} owner the deployment (or unlock) whose script this is
   */
  constructor(run, script, owner) {
    const m = /^sh -c '([^']*)'$/.exec(script);
    if (!m) throw new Error(`MODEL: a lock script is not remoteSh's sh -c '…': ${script.slice(0, 80)}`);
    this.run = run;
    this.owner = owner;
    this.kind = describeScript(script);
    /** @type {any} the call it answers; null once orphaned (cancelled or lost connection) or killed */
    this.call = null;
    this.orphan = false;
    this.at = '';
    this.exited = false;
    this.stdout = '';
    this.code = 0;
    /** @type {{ ino: number } | null} the lock when the current step began */
    this.before = null;
    this.stepping = false;
    /** whose token owner.txt held when the current step began */
    this.ownerBefore = '';
    run.inc();
    this.proc = spawn('sh', ['-c', PRELUDE + m[1]], { cwd: REMOTE, env: ENV, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'], detached: true });
    const [, out, err, ctl, ans] = /** @type {any[]} */ (this.proc.stdio);
    this.ans = ans;
    ans.on('error', () => {});
    out.on('data', (/** @type {Buffer} */ d) => (this.stdout += d));
    // Drained, or 'close' waits for it forever.
    err.on('data', () => {});
    readline.createInterface({ input: ctl }).on('line', (line) => {
      this.at = line;
      run.afterStep(this);
      run.dec();
    });
    this.closed = new Promise((resolve) => this.proc.on('close', (code) => {
      this.exited = true;
      this.code = code ?? 1;
      this.at = 'exit';
      run.afterStep(this);
      run.onExit(this);
      run.dec();
      resolve(undefined);
    }));
  }

  /** @param {'go' | 'die' | 'fail'} answer */
  send(answer) {
    this.before = lockInfo();
    this.ownerBefore = this.before ? this.run.ownerFile() : '';
    this.stepping = true;
    this.run.inc();
    this.ans.write(`${answer}\n`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// One run: the actors from their start, driven by a list of moves. The checker waits until every actor and every
// shell has stopped at a step (idle), then makes one move.

class Run {
  /** @param {{ actors: string[], faults: number }} scn */
  constructor(scn) {
    this.scn = scn;
    this.busy = 0;
    /** @type {(() => void) | null} */
    this.waiter = null;
    /** @type {any[]} */
    this.actors = [];
    /** @type {Shell[]} */
    this.shells = [];
    this.faults = 0;
    /** @type {string} the fault of this run and the call it hit, to tell counterexamples apart */
    this.faultSig = 'no fault';
    /** Ghost: the lock directory that exists, and which deployment's mkdir created it. */
    /** @type {{ creator: string, ino: number } | null} */
    this.lock = null;
    /** Deployments whose lock directory unlock --force removed. */
    this.evicted = new Set();
    /** @type {Map<string, string>} lock token -> deployment */
    this.tokens = new Map();
    /** @type {string | null} */
    this.violation = null;
    /** @type {string | null} */
    this.modelError = null;
    this.violationTag = '';
    /** @type {string[]} what the current move did, for the counterexample */
    this.notes = [];
  }

  inc() {
    this.busy += 1;
  }

  dec() {
    this.busy -= 1;
    if (this.busy === 0 && this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w();
    }
  }

  idle() {
    if (this.busy === 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('MODEL: the run did not settle within 20 s')), 20_000);
      this.waiter = () => {
        clearTimeout(t);
        resolve(undefined);
      };
    });
  }

  start() {
    let n = 0;
    for (const kind of this.scn.actors) {
      const name = kind === 'deploy' ? `D${++n}` : 'U';
      const actor = { name, kind, call: null, done: false, cancelled: false, dropped: false, connFault: false, lockRelease: null, holds: false, result: '', hist: /** @type {string[]} */ ([]) };
      this.actors.push(actor);
      const cfg = config();
      const io = this.io(actor);
      this.inc();
      const work = kind === 'deploy'
        ? deploy({ cfg, sourceDir: path.join(WS, 'dist'), baseDir: WS, sshOpts: ['-o', 'BatchMode=yes'], io, meta: { owner: name, version: 'verify' }, rollback: null })
        : unlock({ cfg, sshOpts: ['-o', 'BatchMode=yes'], io });
      work.then(
        () => this.finish(actor, 'succeeded'),
        (/** @type {any} */ e) => this.finish(actor, `failed: ${String(e?.message ?? e).split('\n')[0].slice(0, 90)}`),
      );
    }
  }

  /** @param {any} actor @param {string} result */
  finish(actor, result) {
    actor.done = true;
    actor.call = null;
    actor.result = result;
    this.notes.push(`${actor.name} ${actor.kind === 'deploy' ? 'deploy()' : 'unlock()'} ${result}`);
    this.dec();
  }

  /** @param {any} actor */
  io(actor) {
    return {
      info() {},
      setOutput() {},
      event() {},
      report() {},
      lock: (/** @type {any} */ args) => {
        actor.lockRelease = args;
      },
      /** @param {string} cmd @param {string[]} args @param {{ capture?: boolean }} [o] */
      run: async (cmd, args, o = {}) => {
        const server = cmd === 'ssh' || args.includes('--rsh');
        if (!server) return runLocal(cmd, args, o);
        if (actor.dropped) throw new Lost('connection lost');
        const script = cmd === 'ssh' ? args.at(-1) ?? '' : 'rsync';
        return new Promise((resolve, reject) => this.startCall(actor, script, !!o.capture, resolve, reject));
      },
    };
  }

  /** @param {any} actor @param {string} script @param {boolean} capture @param {(v: string) => void} resolve @param {(e: Error) => void} reject */
  startCall(actor, script, capture, resolve, reject) {
    const call = { actor, script, name: describeScript(script), capture, resolve, reject, shell: /** @type {Shell | null} */ (null), atomic: !isLockScript(script) };
    actor.call = call;
    this.notes.push(`${actor.name} sends: ${call.name}`);
    // deploy() sets lockToken = null before it sends the release: from here on it no longer works under the lock.
    if (call.name === 'release the lock') actor.holds = false;
    const token = /token=([0-9a-f]+)/.exec(script)?.[1];
    if (token && call.name === 'take the lock') this.tokens.set(token, actor.name);
    if (call.atomic && !['upload (rsync)', 'write the release marker'].includes(call.name)) {
      this.modelError = `deploy() made a server call the model does not know: ${script.slice(0, 80)}`;
    }
    if (call.atomic) {
      // A server call that does not touch the lock: one step, made by the go move.
      this.dec();
      return;
    }
    // The actor stays busy until the shell stops at "start" (its inc/dec take over).
    call.shell = new Shell(this, script, actor.name);
    call.shell.call = call;
    this.shells.push(call.shell);
    this.dec();
  }

  /** Updates the ghost lock after a shell step, and checks `own`. @param {Shell} sh */
  afterStep(sh) {
    if (!sh.stepping) return;
    sh.stepping = false;
    const before = sh.before;
    sh.before = null;
    const after = lockInfo();
    const who = sh.call?.actor?.kind === 'handler' ? `${sh.owner} (cancel handler)` : sh.orphan ? `${sh.owner} (orphaned script)` : sh.owner;
    if (!before && after) {
      if (sh.kind !== 'take the lock' || !/^after mkdir 0/.test(sh.at)) this.modelError = `lock created by ${who}'s ${sh.kind} at ${sh.at}`;
      this.lock = { creator: sh.owner, ino: after.ino };
    } else if (before && !after) {
      const victim = this.lock?.creator ?? '?';
      this.notes.push(`(this removes the lock that ${victim} created)`);
      if (sh.kind === 'unlock --force') this.evicted.add(victim);
      else if (['release the lock', 'take the lock'].includes(sh.kind) && victim !== sh.owner && CHECK.has('own') && !this.violation) {
        // take the lock removes the lock again when it cannot write owner.txt: held to the same rule.
        this.violation = `own: ${who}'s ${sh.kind === 'take the lock' ? 'lock acquire' : 'lock release'} removed the lock that ${victim} created (its owner.txt: ${sh.ownerBefore})`;
        // Two different findings: the token check passed on this very lock (its owner.txt held the remover's token),
        // or the lock changed between the check and rm -rf.
        this.violationTag = sh.ownerBefore === `token of ${sh.owner}` ? 'own token in the removed lock' : 'lock replaced after the check';
      } else if (!['release the lock', 'take the lock'].includes(sh.kind)) this.modelError = `lock removed by ${who}'s ${sh.kind}`;
      this.lock = null;
    } else if (before && after && before.ino !== after.ino) {
      this.modelError = `the lock was replaced within one step of ${who}'s ${sh.kind}`;
    }
  }

  /** @param {Shell} sh */
  onExit(sh) {
    this.shells = this.shells.filter((s) => s !== sh);
    const call = sh.call;
    if (call?.actor.kind === 'handler') {
      call.actor.done = true;
      call.actor.call = null;
    }
  }

  /** Where an actor's current call stands: a shell's step, "reply" (the script ended) or "call" (one-step call). */
  point(/** @type {any} */ c) {
    if (c.atomic) return 'call';
    return c.shell.exited ? 'reply' : c.shell.at;
  }

  /** The moves possible now, in a fixed order. */
  moves() {
    /** @type {{ id: string, apply: () => void }[]} */
    const ms = [];
    const budget = this.faults < this.scn.faults;
    for (const a of this.actors) {
      if (a.done || !a.call) continue;
      const c = a.call;
      const at = this.point(c);
      ms.push({ id: `${a.name}:go`, apply: () => this.go(a) });
      if (!budget) continue;
      if (a.kind === 'handler') {
        if (at === 'start') ms.push({ id: `${a.name}:lost`, apply: () => this.handlerLost(a) });
      } else if (a.kind === 'deploy') {
        ms.push({ id: `${a.name}:cancel`, apply: () => this.cancel(a) });
        ms.push({ id: `${a.name}:drop`, apply: () => this.drop(a) });
        if (['start', 'reply', 'call'].includes(at)) ms.push({ id: `${a.name}:fail`, apply: () => this.fail(a) });
        if (at === 'write') ms.push({ id: `${a.name}:quota`, apply: () => this.quota(a) });
      }
    }
    for (const sh of this.shells.filter((s) => s.orphan)) {
      const id = `${sh.owner}~${sh.kind}`;
      ms.push({ id: `${id}:go`, apply: () => this.orphanStep(sh, 'go') });
      if (sh.at === 'start' || sh.at.startsWith('out ')) ms.push({ id: `${id}:die`, apply: () => this.orphanStep(sh, 'die') });
    }
    return ms;
  }

  /** @param {any} a */
  go(a) {
    const c = a.call;
    const at = this.point(c);
    if (at === 'call') {
      this.inc();
      a.call = null;
      // Not run: it does not touch the lock (the upload and the release marker go into the target itself), and
      // deploy() does not read its output (strategy sync; startCall stops on any other call).
      this.notes.push(`${a.name} ${c.name}: done`);
      c.resolve('');
    } else if (at === 'reply') {
      this.inc();
      a.call = null;
      const first = c.shell.stdout.split('\n')[0];
      // What deploy() goes by: the answer ACQUIRED (its lockToken then stays set).
      if (c.name === 'take the lock' && first === 'ACQUIRED' && c.shell.code === 0) a.holds = true;
      this.notes.push(`${a.name} reads the answer to ${c.name}: ${first ? `"${first}"` : 'nothing'}`);
      if (c.shell.code !== 0) c.reject(new Error(`remote command failed (${c.shell.code})`));
      else c.resolve(c.capture ? c.shell.stdout : '');
    } else {
      c.shell.send('go');
    }
  }

  /**
   * Cancellation (SIGINT/SIGTERM), as the handler in src/main.js and bin/mydevil-deploy.js does it: the running ssh
   * is killed (its remote script, if it has started, goes on until it writes output), the lock is released with
   * the arguments io.lock last gave (if any) through a new ssh, and the process exits: deploy() never goes on.
   * @param {any} a
   */
  cancel(a) {
    this.faults += 1;
    this.faultSig = `cancel during ${a.call.name}`;
    a.cancelled = true;
    a.done = true;
    a.result = 'cancelled';
    this.notes.push(`${a.name} is cancelled (SIGINT/SIGTERM)${a.lockRelease ? '; the handler releases the lock' : '; io.lock gave no release command, so the handler releases nothing'}`);
    this.orphanCall(a);
    if (a.lockRelease) {
      const h = { name: `${a.name}h`, kind: 'handler', call: null, done: false, hist: /** @type {string[]} */ ([]) };
      this.actors.push(h);
      const script = a.lockRelease[1].at(-1);
      const call = { actor: h, script, name: describeScript(script), capture: false, resolve() {}, reject() {}, shell: /** @type {Shell | null} */ (null), atomic: false };
      // @ts-ignore
      h.call = call;
      call.shell = new Shell(this, script, a.name);
      call.shell.call = call;
      this.shells.push(call.shell);
    }
  }

  /** The connection is lost: the call fails, its script (if started) goes on until it writes output, every later call fails. @param {any} a */
  drop(a) {
    this.faults += 1;
    this.faultSig = `lost connection during ${a.call.name}`;
    a.dropped = true;
    a.connFault = true;
    this.notes.push(`${a.name} loses the connection`);
    const c = a.call;
    this.orphanCall(a);
    this.inc();
    c.reject(new Lost('connection lost'));
  }

  /** One call fails (the script never started, or its answer is lost); later calls work. @param {any} a */
  fail(a) {
    this.faults += 1;
    this.faultSig = `failed ${a.call.name} call`;
    a.connFault = true;
    const c = a.call;
    const at = this.point(c);
    this.notes.push(`${a.name}'s ${c.name} call fails ${at === 'reply' ? 'after the script ran (its answer is lost)' : 'before it reaches the server'}`);
    a.call = null;
    if (at === 'start') {
      c.shell.call = null;
      c.shell.send('die');
    }
    this.inc();
    c.reject(new Error('ssh failed'));
  }

  /** Writing owner.txt fails (a full quota): the redirection has created it empty. @param {any} a */
  quota(a) {
    this.faults += 1;
    this.faultSig = 'failed write of owner.txt';
    this.notes.push(`${a.name}: writing owner.txt fails (full quota)`);
    a.call.shell.send('fail');
  }

  /** The handler's ssh never reaches the server (its 5 s timeout, the network). @param {any} h */
  handlerLost(h) {
    this.faults += 1;
    this.faultSig = 'cancel handler release lost';
    const owner = this.actors.find((x) => x.name === h.name.slice(0, -1));
    owner.connFault = true;
    this.notes.push(`${owner.name}'s cancel handler: the release never reaches the server`);
    const sh = h.call.shell;
    sh.call = null;
    h.done = true;
    h.call = null;
    sh.send('die');
  }

  /** @param {any} a */
  orphanCall(a) {
    const c = a.call;
    a.call = null;
    if (c?.shell && !c.shell.exited) {
      c.shell.call = null;
      c.shell.orphan = true;
    }
  }

  /** @param {Shell} sh @param {'go' | 'die'} how */
  orphanStep(sh, how) {
    sh.send(how);
  }

  /** Text for the step a shell just made: from where it stopped before (`prev`) to where it stops now. */
  shellText(/** @type {Shell} */ sh, /** @type {string} */ prev) {
    const parts = [];
    const at = sh.at;
    const killed = at === 'exit' && sh.code === 141;
    if (prev.startsWith('out echo ') && !killed) parts.push(`prints ${prev.slice(9)}`);
    if (prev === 'out cat' && !killed) parts.push('prints owner.txt');
    const lock = `${TARGET}.lock`;
    const t = {
      'after mkdir 0': `mkdir ${lock}: created`,
      'after mkdir 1': `mkdir ${lock}: it exists`,
      'write': 'the redirection opens owner.txt (empty so far)',
      'after printf 0': 'writes owner.txt (token, owner, since)',
      'after printf 1': 'the write of owner.txt fails',
      'after test -d 0': `test -d ${lock}: there`,
      'after test -d 1': `test -d ${lock}: not there`,
      'after grep 0': 'grep finds its token in owner.txt',
      'after grep 1': 'grep does not find its token in owner.txt',
      'after grep 2': 'grep cannot read owner.txt',
      'after rm 0': `rm -rf ${lock}`,
      'after cat 0': '',
      'after cat 1': 'owner.txt is missing',
    }[at];
    if (at.startsWith('out ')) parts.push(`is about to print ${at === 'out cat' ? 'owner.txt' : at.slice(9)}`);
    if (t) parts.push(t);
    if (at === 'exit') parts.push(killed ? (prev === 'start' ? 'never runs' : 'is killed as it writes to the closed connection') : 'ends');
    return parts.filter(Boolean).join(', ') || at;
  }

  /** Makes the move `id`, waits until everything stops again, and returns the text of the step. @param {string} id */
  async step(id) {
    const m = this.moves().find((x) => x.id === id);
    if (!m) throw new Error(`MODEL: move ${id} is not possible on replay (the run is not deterministic)`);
    this.notes = [];
    const [who] = id.split(':');
    const sh = id.includes('~')
      ? this.shells.find((s) => s.orphan && `${s.owner}~${s.kind}` === who)
      : this.actors.find((a) => a.name === who)?.call?.shell;
    const prev = sh && !sh.exited ? sh.at : '';
    m.apply();
    await this.idle();
    const at = sh?.at ?? '';
    // The deployment a move belongs to: D1 for D1, its orphaned script (D1~…) and its cancel handler (D1h).
    const base = who.split('~')[0].replace(/^(D\d+)h$/, '$1');
    const shellMoved = sh && prev !== '' && (id.endsWith(':go') || id.endsWith(':die'));
    const name = id.includes('~') ? `${base} (orphaned "${sh?.kind}" script)` : who !== base ? `${base} (cancel handler, ${sh?.kind})` : `${who} ${sh?.kind}`;
    let text = shellMoved ? `${name}: ${this.shellText(/** @type {Shell} */ (sh), prev)}${this.notes.length ? `; ${this.notes.join('; ')}` : ''}` : this.notes.join('; ');
    this.notes = [];
    await this.autoSteps();
    if (this.notes.length) text += `; then ${this.notes.join('; ')}`;
    this.actors.find((a) => a.name === base)?.hist.push(`${id}>${at}`);
    this.check();
    return text || id;
  }

  /**
   * Steps that change nothing another actor can see are made at once, not as moves of their own: a script about to
   * print (echo, cat to stdout; a cancel or lost connection one step earlier still reaches that point as an orphan,
   * where it may die), and, once no fault is left, the release marker write. The upload stays a move: it is the
   * work done under the lock, and without it the time a deployment holds the lock would have no state to check.
   */
  async autoSteps() {
    for (;;) {
      const budget = this.faults < this.scn.faults;
      const a = this.actors.find((x) => !x.done && x.call && (x.call.atomic ? !budget && x.call.name === 'write the release marker' : x.call.shell && !x.call.shell.exited && x.call.shell.at.startsWith('out ')));
      if (!a) return;
      const sh = a.call.shell;
      const prev = sh?.at ?? '';
      this.go(a);
      await this.idle();
      if (sh) this.notes.push(`${a.name} ${sh.kind}: ${this.shellText(sh, prev)}`);
    }
  }

  /** The owner file of the lock, in terms of the run: whose token it holds. */
  ownerFile() {
    try {
      const text = fs.readFileSync(path.join(LOCK, 'owner.txt'), 'utf8');
      if (text === '') return 'empty';
      const t = /^token=(\S+)$/m.exec(text)?.[1];
      return t ? `token of ${this.tokens.get(t) ?? '?'}` : 'no token';
    } catch {
      return 'none';
    }
  }

  holders() {
    return this.actors.filter((a) => a.kind === 'deploy' && a.holds && !a.done && !a.dropped && !this.evicted.has(a.name)).map((a) => a.name);
  }

  check() {
    if (!!lockInfo() !== !!this.lock) this.modelError = `the ghost lock (${this.lock?.creator ?? 'none'}) does not match the sandbox`;
    if (this.violation) return;
    const terminal = this.moves().length === 0;
    if (terminal && this.actors.some((a) => !a.done)) this.modelError = `no move left, but ${this.actors.filter((a) => !a.done).map((a) => a.name).join(', ')} not done`;
    const holders = this.holders();
    if (CHECK.has('exclusive') && holders.length > 1) {
      this.violation = `exclusive: ${holders.join(' and ')} both hold the lock (read ACQUIRED, release not sent yet)`;
    }
    if (CHECK.has('free') && !this.violation && terminal && this.lock) {
      const creator = this.actors.find((a) => a.name === this.lock?.creator);
      if (!creator.connFault) {
        this.violation = `free: every run has ended, but the lock that ${creator.name} created is left behind (${creator.name}: ${creator.result})`;
      }
    }
  }

  key() {
    return JSON.stringify([this.lock && [this.lock.creator, this.ownerFile()], [...this.evicted].sort(), this.actors.map((a) => [a.name, a.hist])]);
  }

  summary() {
    const lock = this.lock ? `held by ${this.lock.creator}'s directory, owner.txt: ${this.ownerFile()}` : 'free';
    const states = this.actors.filter((a) => a.kind !== 'handler').map((a) => `${a.name} ${a.done ? a.result : a.holds ? 'running, holds the lock' : 'running'}`);
    return `lock ${lock}; ${states.join('; ')}${this.evicted.size ? `; unlock --force removed the lock of ${[...this.evicted].join(', ')}` : ''}`;
  }

  async dispose() {
    // The whole process group: a step inside $(…) runs in a subshell, which would keep the pipes open.
    for (const sh of this.shells) {
      try {
        process.kill(-(sh.proc.pid ?? 0), 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    await Promise.all(this.shells.map((s) => s.closed));
  }
}

/** @param {string} command */
function runRemote(command) {
  const r = spawnSync('sh', ['-c', command], { cwd: REMOTE, env: ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`remote command failed (${r.status}): ${r.stderr.trim()}`);
  return r.stdout;
}

/**
 * Local commands (the upload guard's rsync --list-only of the source): the same every run, so run once. Its
 * arguments name a new empty temporary directory each time, which does not change the answer.
 */
const localCache = new Map();
/** @param {string} cmd @param {string[]} args @param {{ capture?: boolean }} o */
function runLocal(cmd, args, o) {
  const key = JSON.stringify([cmd, args.map((a) => (a.startsWith(os.tmpdir()) && !a.startsWith(ROOT) ? '<tmp>' : a))]);
  if (!localCache.has(key)) {
    const r = spawnSync(cmd, args, { env: ENV, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`${cmd} failed (${r.status}): ${r.stderr.trim()}`);
    localCache.set(key, r.stdout);
  }
  return o.capture ? localCache.get(key) : '';
}

// ---------------------------------------------------------------------------------------------------------------
// Conformance: the prelude changes when a command runs, never what it does. Every lock script, run step by step
// with "go" everywhere, must print the same and leave the same lock as the script run plainly, from each lock state.

async function conformance() {
  const T = 'a'.repeat(32);
  const other = 'b'.repeat(32);
  const live = TARGET;
  const scripts = {
    acquire: lockAcquireScript({ live, token: T, owner: 'me', since: '2026-12-01T10:00:00.000Z' }),
    'release (own token)': lockReleaseScript({ live, token: T }),
    'release (other token)': lockReleaseScript({ live, token: other }),
    force: lockForceReleaseScript({ live }),
    status: lockStatusScript({ live }),
  };
  const states = {
    free: () => {},
    'held by T': () => {
      fs.mkdirSync(LOCK);
      fs.writeFileSync(path.join(LOCK, 'owner.txt'), `token=${T}\nowner=me\n`);
    },
    'held, no owner.txt': () => fs.mkdirSync(LOCK),
    'held, empty owner.txt': () => {
      fs.mkdirSync(LOCK);
      fs.writeFileSync(path.join(LOCK, 'owner.txt'), '');
    },
  };
  const look = () => (fs.existsSync(LOCK) ? `lock[${fs.existsSync(path.join(LOCK, 'owner.txt')) ? fs.readFileSync(path.join(LOCK, 'owner.txt'), 'utf8') : '-'}]` : 'free');
  for (const [sname, setup] of Object.entries(states)) {
    for (const [name, script] of Object.entries(scripts)) {
      resetServer();
      setup();
      const plain = runRemote(script);
      const plainState = look();
      resetServer();
      setup();
      const run = new Run({ actors: [], faults: 0 });
      const sh = new Shell(run, script, 'C');
      /** @type {string[]} */
      const labels = [];
      await run.idle();
      while (!sh.exited) {
        labels.push(sh.at);
        sh.send('go');
        await run.idle();
      }
      const state = look();
      if (sh.stdout !== plain || state !== plainState) {
        throw new Error(`MODEL: ${name} from "${sname}" differs under the step prelude: ${JSON.stringify([plain, plainState])} vs ${JSON.stringify([sh.stdout, state])}`);
      }
      if (name === 'status' && labels.some((l) => /mkdir|rm|write|printf/.test(l))) throw new Error('MODEL: lockStatusScript writes');
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Breadth-first search over moves, so the first counterexample found is a shortest one. A state is the lock (whose
// directory, whose token in owner.txt), the deployments unlock --force evicted, and each actor's own sequence of
// steps: two orders of the same steps that end in the same state are explored once.

/** @param {{ actors: string[], faults: number }} scn @param {string[]} prefix */
async function replay(scn, prefix) {
  resetServer();
  const run = new Run(scn);
  run.start();
  await run.idle();
  await run.autoSteps();
  run.check();
  /** @type {string[]} */
  const texts = [];
  for (const id of prefix) texts.push(await run.step(id));
  return { run, texts };
}

let found = 0;
let modelErrors = 0;
let runs = 0;
const started = Date.now();
try {
  await conformance();
  for (const name of opts.scenario.split(',')) {
    const base = SCENARIOS[/** @type {keyof typeof SCENARIOS} */ (name)];
    if (!base) throw new Error(`unknown scenario ${name}`);
    const scn = { ...base, faults: opts.faults === undefined ? base.faults : Number(opts.faults) };
    const first = await replay(scn, []);
    runs += 1;
    const seen = new Set([first.run.key()]);
    /** @type {{ prefix: string[], moves: string[] }[]} */
    let frontier = [{ prefix: [], moves: first.run.moves().map((m) => m.id) }];
    await first.run.dispose();
    /** @type {Map<string, number>} */
    const reported = new Map();
    let states = 1;
    let depth = 0;
    while (frontier.length) {
      depth += 1;
      /** @type {typeof frontier} */
      const next = [];
      for (const node of frontier) {
        for (const id of node.moves) {
          const prefix = [...node.prefix, id];
          const { run, texts } = await replay(scn, prefix);
          runs += 1;
          if (run.modelError) {
            modelErrors += 1;
            console.log(`\nMODEL ERROR [${name}] ${run.modelError}`);
            texts.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
          }
          const key = run.key();
          if (run.violation) {
            // One shortest counterexample per property and fault (kind and the call it hit).
            const kind = `${run.violation.split(':')[0]}/${run.faultSig}/${run.violationTag}`;
            const shown = reported.get(kind) ?? 0;
            if (shown === 0 || (opts.all && shown < 3)) {
              reported.set(kind, shown + 1);
              found += 1;
              console.log(`\nVIOLATION [${name}, ${run.faultSig}] ${run.violation}`);
              texts.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
              console.log(`  now: ${run.summary()}`);
            }
            if (opts.all && !seen.has(key)) {
              seen.add(key);
              states += 1;
              next.push({ prefix, moves: run.moves().map((m) => m.id) });
            }
            await run.dispose();
            continue;
          }
          if (!seen.has(key)) {
            seen.add(key);
            states += 1;
            next.push({ prefix, moves: run.moves().map((m) => m.id) });
          }
          await run.dispose();
        }
      }
      frontier = next;
    }
    console.log(`scenario ${name} (${scn.actors.join(', ')}; up to ${scn.faults} fault${scn.faults === 1 ? '' : 's'}): ${states} distinct states, depth ${depth - 1}, ${runs} runs so far`);
  }
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true });
}
console.log(`\n${found ? `${found} violation(s)` : 'No violation'}${modelErrors ? `, ${modelErrors} MODEL ERROR(S)` : ''} in ${runs} runs, ${Math.round((Date.now() - started) / 1000)} s.`);
process.exit(modelErrors ? 2 : found ? 1 : 0);
