// Bounded exhaustive check of the atomic release lifecycle (strategy: atomic): the real deploy() of src/deploy.js
// and the real remote scripts of src/remote/atomic.js and src/remote/guard.js, run with a local sh against a sandbox
// "server" directory, with the connection failing at every ssh or rsync call of every operation.
//
// Not part of `npm test`: it is slower, and it reports findings instead of guarding a fixed behavior. Run it with
//   node test/verify/release-lifecycle.js            (bounds: 3 operations, keep_releases 1 and 2)
//   node test/verify/release-lifecycle.js --depth 2  (quicker)
// See .claude/skills/verify-release-lifecycle/SKILL.md for what it checks and how to read a counterexample.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { readConfig, deploy } from '../../src/deploy.js';
import { accessor } from '../../src/cli.js';
import { lockForceReleaseScript } from '../../src/remote/guard.js';
import { parseReleasesList, releasesListScript, rollbackTarget } from '../../src/remote/atomic.js';

const { values: opts } = parseArgs({
  options: {
    depth: { type: 'string', default: '3' },
    keep: { type: 'string', default: '1,2' },
    // Which properties to check (all by default): live, copies, rollback, previous.
    only: { type: 'string', default: 'live,copies,rollback,previous' },
    // Print every counterexample (up to 5 a property), not only the shortest.
    all: { type: 'boolean', default: false },
  },
});
const DEPTH = Number(opts.depth);
const KEEPS = opts.keep.split(',').map(Number);
const CHECK = new Set(opts.only.split(','));

if (spawnSync('rsync', ['--version']).status !== 0) {
  console.error('rsync is not installed: the check needs the real rsync.');
  process.exit(2);
}

// ---------------------------------------------------------------------------------------------------------------
// A fixed clock: release ids hold the time in whole seconds, so every operation starts one minute after the last.
// Without it, two operations in one second would sort at random and the check would not repeat.
const RealDate = Date;
let clock = RealDate.UTC(2026, 11, 1, 10, 0, 0);
globalThis.Date = class extends RealDate {
  constructor(/** @type {any[]} */ ...a) {
    // @ts-ignore
    if (a.length === 0) super(clock);
    // @ts-ignore
    else super(...a);
  }
  static now() {
    return clock;
  }
};

// ---------------------------------------------------------------------------------------------------------------
// The sandbox: ws/dist is the source, remote/ is $HOME on the "server", bin/ssh runs a command there (for rsync).
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-verify-'));
const WS = path.join(ROOT, 'ws');
const REMOTE = path.join(ROOT, 'remote');
const BIN = path.join(ROOT, 'bin');
const SNAP = path.join(ROOT, 'snapshots');
for (const d of [WS, REMOTE, BIN, SNAP, path.join(WS, 'dist')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(BIN, 'ssh'), `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o|-p|-i|-F|-l) shift 2 ;; -T|--) shift ;; *) break ;; esac; done
shift
cd '${REMOTE}' && HOME='${REMOTE}' exec sh -c "$*"
`, { mode: 0o755 });
const TARGET = 'domains/example.com/public_html';
const LIVE = path.join(REMOTE, TARGET);
const RELEASES = `${LIVE}.releases`;
const ENV = { PATH: `${BIN}:${process.env.PATH}`, HOME: REMOTE, LC_ALL: 'C' };

/** @param {number} keep */
function config(keep) {
  const cfg = readConfig(accessor({
    host: 's1.mydevil.net', username: 'login', target: TARGET, strategy: 'atomic', keep_releases: String(keep),
    prepare_command: 'true', after_activate_command: 'true', health_url: 'off',
  }));
  cfg.hide = [];
  return cfg;
}

// ---------------------------------------------------------------------------------------------------------------
// Failure injection. A server call is an ssh command or an rsync to the server. `fault` says which call fails how:
//   drop-before k: the connection is lost before call k runs; every later call fails too (also the lock release);
//   drop-after k:  call k runs on the server, then the connection is lost; every later call fails;
//   fail k:        call k runs and fails (a command's exit status, a flaky network); later calls work.

/** @typedef {{ mode: 'ok' } | { mode: 'drop-before' | 'drop-after' | 'fail', at: number }} Fault */

class Lost extends Error {}

/**
 * @param {Fault} fault
 * @param {(phase: string) => void} probe called before every server call, to check the state mid-operation
 */
function makeIo(fault, probe) {
  let n = 0;
  let dropped = false;
  /** @type {string[]} */
  const calls = [];
  const io = {
    calls,
    info() {},
    setOutput() {},
    event() {},
    lock() {},
    report() {},
    /** @param {string} cmd @param {string[]} args @param {{ capture?: boolean }} [o] */
    async run(cmd, args, o = {}) {
      const server = cmd === 'ssh' || args.includes('--rsh');
      if (!server) return runLocal(cmd, args, o);
      n += 1;
      const label = cmd === 'ssh' ? describeScript(args.at(-1) ?? '') : 'rsync upload';
      calls.push(label);
      probe(`before call ${n} (${label})`);
      if (dropped) throw new Lost('connection lost');
      if (fault.mode !== 'ok' && fault.at === n && fault.mode === 'drop-before') {
        dropped = true;
        throw new Lost('connection lost');
      }
      const out = cmd === 'ssh' ? runRemote(args.at(-1) ?? '') : runLocal(cmd, args, o);
      if (fault.mode !== 'ok' && fault.at === n) {
        if (fault.mode === 'drop-after') dropped = true;
        throw new Lost(`call ${n} failed`);
      }
      return o.capture ? out : '';
    },
  };
  return io;
}

/** @param {string} command */
function runRemote(command) {
  const r = spawnSync('sh', ['-c', command], { cwd: REMOTE, env: ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`remote command failed (${r.status}): ${r.stderr.trim()}`);
  return r.stdout;
}

/** @param {string} cmd @param {string[]} args @param {{ capture?: boolean }} o */
function runLocal(cmd, args, o) {
  const r = spawnSync(cmd, args, { env: ENV, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} failed (${r.status}): ${r.stderr.trim()}`);
  return o.capture ? r.stdout : '';
}

/** A short name for a remote script, for counterexamples. @param {string} s */
function describeScript(s) {
  const names = [
    [/mkdir [^;]*\.lock 2>&1/, 'take the lock'], [/grep -qx token=/, 'release the lock'], [/LEGACY/, 'legacy check'],
    [/MANAGED/, 'adoption check'], [/wc -l/, 'prepare releases (prune, mkdir next)'], [/--ignore-existing/, 'carry over excludes'],
    [/release\.json; then printf "LIVE/, 'list releases'], [/> [^;]*release\.json/, 'write marker into next'],
    [/PREVIOUS/, 'swap'], [/: > [^;]*failed/, 'mark live failed'],
  ];
  for (const [re, name] of /** @type {[RegExp, string][]} */ (names)) if (re.test(s)) return name;
  return /cd /.test(s) ? 'user command' : s.slice(0, 60);
}

// ---------------------------------------------------------------------------------------------------------------
// The state of the server, read from the sandbox, and the ghost facts the properties need.

/** @param {string} dir */
function readMarker(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, '.mydevil-deploy', 'release.json'), 'utf8'));
    return { id: String(m.id), failed: fs.existsSync(path.join(dir, '.mydevil-deploy', 'failed')) };
  } catch {
    return null;
  }
}

function serverState() {
  const live = fs.existsSync(LIVE) ? { marker: readMarker(LIVE) } : null;
  const kept = fs.existsSync(RELEASES)
    ? fs.readdirSync(RELEASES).sort().map((name) => ({ name, marker: readMarker(path.join(RELEASES, name)) }))
    : [];
  return { live, kept, locked: fs.existsSync(`${LIVE}.lock`) };
}

/** Copies of the site on the server: the live directory and every directory in <target>.releases. */
function copies() {
  const s = serverState();
  return (s.live ? 1 : 0) + s.kept.length;
}

/** The release the default `rollback` would activate now (the real list script and rollbackTarget), or null. */
function defaultRollback() {
  const out = runRemote(releasesListScript({ live: TARGET, releases: `${TARGET}.releases` }));
  try {
    return rollbackTarget(parseReleasesList(out), '').id;
  } catch {
    return null;
  }
}

/**
 * A state for deduplication: release ids replaced by their rank, so states that differ only in times are one.
 * `served`: ids that were live at the end of some operation or became live through a swap the tool reported.
 * @param {{ served: Set<string>, everSucceeded: boolean }} ghost
 */
function canonical(ghost) {
  const s = serverState();
  const ids = [...new Set([s.live?.marker?.id, ...s.kept.flatMap((k) => [k.name, k.marker?.id])].filter(Boolean))].sort();
  const r = (/** @type {string | undefined} */ id) => (id === undefined ? '-' : `r${ids.indexOf(id)}`);
  const m = (/** @type {{ id: string, failed: boolean } | null} */ mk) => (mk ? `${r(mk.id)}${mk.failed ? '!' : ''}${ghost.served.has(mk.id) ? '*' : ''}` : 'unmarked');
  return JSON.stringify([
    s.live ? m(s.live.marker) : 'nolive',
    s.kept.map((k) => `${k.name.startsWith('unmarked-') ? 'u' : r(k.name)}:${m(k.marker)}`),
    ghost.everSucceeded,
  ]);
}

// ---------------------------------------------------------------------------------------------------------------
// Properties.
//   live:     once a deployment has succeeded, the live directory exists and holds a release marker after every
//             operation, whatever failed (the site is never left without a complete release).
//   copies:   the server never holds more than keep_releases + 1 copies of the site, also in the middle of an
//             operation (decision M2-D3).
//   rollback: the release the default `rollback` would activate is one that was live before; a release that never
//             went live (it failed before activation) is never picked (atomic.js, MARKER_DIR).
//   previous: after a successful deployment, the release that was live before it (unless marked failed) is a kept
//             release that `releases` lists and `rollback --to` can activate (docs/atomic.md, "Rollback").

/** @param {number} keep @param {{ served: Set<string>, everSucceeded: boolean }} ghost @returns {string | null} */
function violationAfter(keep, ghost) {
  const s = serverState();
  if (CHECK.has('live') && ghost.everSucceeded && !(s.live && s.live.marker)) {
    return `live: ${TARGET} ${s.live ? 'has no release marker' : 'does not exist'}`;
  }
  if (CHECK.has('rollback')) {
    const target = defaultRollback();
    if (target && !ghost.served.has(target)) {
      return `rollback: the default rollback would activate release ${target}, which was never live`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// One operation from a saved state.

/**
 * @param {'deploy' | 'rollback'} op
 * @param {Fault} fault
 * @param {number} keep
 * @param {{ served: Set<string>, everSucceeded: boolean }} ghost
 */
async function runOperation(op, fault, keep, ghost) {
  clock += 60_000;
  fs.writeFileSync(path.join(WS, 'dist', 'index.html'), `built at ${clock}`);
  // A lock left by a lost connection is removed by the user (mydevil-deploy unlock --force) before the next try.
  if (serverState().locked) runRemote(lockForceReleaseScript({ live: TARGET }));
  /** @type {string | null} */
  let midViolation = null;
  const probe = (/** @type {string} */ phase) => {
    if (midViolation || !CHECK.has('copies')) return;
    const c = copies();
    if (c > keep + 1) midViolation = `copies: ${c} copies of the site ${phase}, more than keep_releases + 1 = ${keep + 1}`;
  };
  const io = makeIo(fault, probe);
  const before = serverState().live?.marker;
  let ok = true;
  try {
    await deploy({ cfg: config(keep), sourceDir: path.join(WS, 'dist'), baseDir: WS, sshOpts: ['-o', 'BatchMode=yes'], io, meta: { owner: 'verify', version: 'verify' }, rollback: op === 'rollback' ? { to: '' } : null });
  } catch {
    ok = false;
  }
  probe('at the end');
  const after = serverState();
  const served = new Set(ghost.served);
  if (after.live?.marker) served.add(after.live.marker.id);
  const next = { served, everSucceeded: ghost.everSucceeded || (ok && op === 'deploy') };
  let violation = midViolation ?? violationAfter(keep, next);
  if (!violation && CHECK.has('previous') && ok && op === 'deploy' && before && !before.failed) {
    const out = runRemote(releasesListScript({ live: TARGET, releases: `${TARGET}.releases` }));
    const kept = parseReleasesList(out).filter((r) => !r.live).map((r) => r.id);
    if (!kept.includes(before.id)) {
      violation = `previous: release ${before.id}, live before this deployment, is not a kept release (kept: ${kept.join(', ') || 'none'})`;
    }
  }
  return { ok, calls: io.calls, violation, ghost: next };
}

/** @param {string} dir */
function snapshot(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(REMOTE, dir, { recursive: true, verbatimSymlinks: true });
}

/** @param {string} dir */
function restore(dir) {
  fs.rmSync(REMOTE, { recursive: true, force: true });
  fs.cpSync(dir, REMOTE, { recursive: true, verbatimSymlinks: true });
}

/** @param {'deploy' | 'rollback'} op @param {Fault} f @param {boolean} ok */
function stepText(op, f, ok) {
  const how = f.mode === 'ok' ? 'no failure' : f.mode === 'fail' ? `server call ${f.at} fails` : `connection lost ${f.mode === 'drop-before' ? 'before' : 'after'} server call ${f.at}`;
  return `${op} (${how}) -> ${ok ? 'succeeded' : 'failed'}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Breadth-first search over operations, so the first counterexample found is a shortest one.

let runs = 0;
let found = 0;
const started = RealDate.now();
try {
  for (const keep of KEEPS) {
    fs.rmSync(REMOTE, { recursive: true, force: true });
    fs.mkdirSync(path.join(REMOTE, 'domains', 'example.com'), { recursive: true });
    const ghost0 = { served: new Set(/** @type {string[]} */ ([])), everSucceeded: false };
    /** @type {{ snap: string, ghost: typeof ghost0, trail: string[], clock: number }[]} */
    let frontier = [{ snap: path.join(SNAP, `k${keep}-0`), ghost: ghost0, trail: [], clock }];
    snapshot(frontier[0].snap);
    const seen = new Set([canonical(ghost0)]);
    /** @type {Map<string, number>} */
    const reported = new Map();
    let states = 1;
    for (let depth = 1; depth <= DEPTH; depth++) {
      /** @type {typeof frontier} */
      const nextFrontier = [];
      for (const node of frontier) {
        for (const op of /** @type {const} */ (['deploy', 'rollback'])) {
          // How many server calls the operation makes without a failure: every one of them gets every fault.
          restore(node.snap);
          clock = node.clock;
          const probeRun = await runOperation(op, { mode: 'ok' }, keep, node.ghost);
          runs += 1;
          /** @type {Fault[]} */
          const faults = [{ mode: 'ok' }];
          for (let at = 1; at <= probeRun.calls.length; at++) {
            for (const mode of /** @type {const} */ (['drop-before', 'drop-after', 'fail'])) faults.push({ mode, at });
          }
          for (const fault of faults) {
            restore(node.snap);
            clock = node.clock;
            const res = await runOperation(op, fault, keep, node.ghost);
            runs += 1;
            const trail = [...node.trail, `${stepText(op, fault, res.ok)}${fault.mode !== 'ok' ? ` [call ${fault.at}: ${res.calls[fault.at - 1] ?? '?'}]` : ''}`];
            if (res.violation) {
              if (opts.all) {
                // Explore on from a violating state too, so longer counterexamples of the same kind show.
                const key = canonical(res.ghost);
                if (!seen.has(key)) {
                  seen.add(key);
                  states += 1;
                  const snap = path.join(SNAP, `k${keep}-${states}`);
                  snapshot(snap);
                  nextFrontier.push({ snap, ghost: res.ghost, trail, clock });
                }
              }
              // One shortest counterexample per property, and per property separately with and without a live site.
              const kind = `${res.violation.split(':')[0]}/${serverState().live ? 'live' : 'nolive'}`;
              const shown = reported.get(kind) ?? 0;
              if (shown === 0 || (opts.all && shown < 3)) {
                reported.set(kind, shown + 1);
                found += 1;
                console.log(`\nVIOLATION (keep_releases ${keep}) ${res.violation}`);
                trail.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
                const s = serverState();
                console.log(`  server: live ${s.live ? (s.live.marker ? s.live.marker.id : 'unmarked') : 'missing'}; kept ${s.kept.map((k) => `${k.name}${k.marker ? '' : ' (no marker)'}${k.marker?.failed ? ' (failed)' : ''}`).join(', ') || 'none'}; ever live ${[...res.ghost.served].join(', ') || 'none'}`);
              }
              continue;
            }
            const key = canonical(res.ghost);
            if (seen.has(key)) continue;
            seen.add(key);
            states += 1;
            const snap = path.join(SNAP, `k${keep}-${states}`);
            snapshot(snap);
            nextFrontier.push({ snap, ghost: res.ghost, trail, clock });
          }
        }
      }
      frontier = nextFrontier;
      console.log(`keep_releases ${keep}: depth ${depth} done, ${states} distinct states, ${runs} runs so far`);
    }
  }
} finally {
  globalThis.Date = RealDate;
  fs.rmSync(ROOT, { recursive: true, force: true });
}
console.log(`\n${found ? `${found} violation(s)` : 'No violation'} in ${runs} runs, ${Math.round((RealDate.now() - started) / 1000)} s ` +
  `(bounds: ${DEPTH} operations, keep_releases ${KEEPS.join(' and ')}; faults at every server call).`);
process.exit(found ? 1 : 0);
