---
name: verify-lock
description: Exhaustively check the server lock (<target>.lock) under concurrency - two deployments, `mydevil-deploy unlock --force` and cancellation, interleaved one shell command at a time. Use after any change to lockAcquireScript, lockReleaseScript, lockForceReleaseScript or lockStatusScript in src/remote/guard.js, to how deploy() in src/deploy.js takes and releases the lock (preflight, releaseLock, the finally block, io.lock), to unlock(), or to the SIGINT/SIGTERM handler in src/main.js or bin/mydevil-deploy.js; or when asked whether two deployments can run at once, whether a release can remove someone else's lock, or whether a cancelled deployment leaves the lock behind.
---

# Verify the server lock

`test/verify/lock.js` runs the real `deploy()` and `unlock()` of `src/deploy.js` side by side, and the real lock
scripts of `src/remote/guard.js` with a local `sh` against a sandbox "server" directory. Each script runs one shell
command at a time: a prelude wraps `mkdir`, `test`, `grep`, `rm`, `cat`, `echo` and `printf`, and each wrapper waits
for the checker before the script goes on. So `mkdir <target>.lock`, the opening of `owner.txt` by the redirection,
the write of `owner.txt`, `grep`, `rm -rf` and each `test` are separate steps, and the checker tries every order of
the steps of all actors (breadth-first, so each counterexample printed is a shortest one).

Faults, at every step of a deployment's server calls (at most one a run, by default):

- **cancel**: SIGINT/SIGTERM, as the handler in `src/main.js` and `bin/mydevil-deploy.js` does it: the running ssh is
  killed, the lock is released through a new ssh with the arguments `io.lock` last gave (if any), the process exits.
  A remote script that had started goes on (sshd gives it no SIGHUP) until it writes output, where it may die;
  one that had not started may never run.
- **drop**: the connection is lost; the running script goes on as above; every later call fails (also the release).
- **fail**: one call fails, before its script starts or after it ran (its answer lost); later calls work.
- **quota**: the write of `owner.txt` fails (a full quota): the redirection has created it empty.
- **lost**: the cancel handler's release never reaches the server (its 5 s timeout).

Scenarios:

| Scenario | Actors | Faults | Time |
|---|---|---|---|
| `single` | one deployment | 1 | 3 s |
| `pair` | two deployments of the same target | 1 | about 3 min |
| `unlock` | two deployments and `unlock --force` | 0 | about 5 min |

## The properties

| Name | Property (one sentence) | Harm when broken |
|---|---|---|
| `exclusive` | No two deployments hold the lock at once (`io.lock` set, still running, connection up), except one whose lock directory `unlock --force` removed. | Two deployments write the same target at once (docs/atomic.md: "Only one deployment at a time"). |
| `own` | A lock release (`lockReleaseScript`, from `releaseLock` or from the cancel handler) only ever removes the lock directory that the same deployment's `mkdir` created. | A deployment drops another one's lock, and a third can start while the second runs (docs/architecture.md: "released only by its owner token"). |
| `free` | When every actor has ended, the lock is gone, unless the deployment that created it lost its connection (drop, fail, lost). | Every later deployment stops with MDD-406 until someone runs `unlock --force` (docs/atomic.md and docs/cli.md: the lock is removed "at the end, after a failure and when the job is cancelled"). |

## Run it

```bash
node test/verify/lock.js                                   # all three scenarios (about 9 minutes)
node test/verify/lock.js --scenario single                 # quick, 3 s
node test/verify/lock.js --scenario single,pair --faults 0 # every order of two clean deployments, 20 s
node test/verify/lock.js --only exclusive,own              # some properties only
node test/verify/lock.js --all                             # up to 3 counterexamples each, explores past them
```

Needs Node.js 22.12+, `sh` and `rsync` (the upload guard lists the source with it); nothing to install, no network.
Exit 0: no violation. Exit 1: counterexamples were printed. Exit 2: the model no longer matches the code (see
below). It is not part of `npm test` (too slow, and it reports findings). Run it before you commit a change to the
covered code.

One counterexample is printed per property and fault (the fault's kind and the call it hit; for `own` also whether
the removed `owner.txt` held the remover's own token), so different findings under one property do not hide each other.

## Read a counterexample

```
VIOLATION [single, cancel during release the lock] free: every run has ended, but the lock that D1 created is left behind (D1: cancelled)
  ...
  7. D1 write the release marker: done; D1 sends: release the lock
  8. D1 is cancelled (SIGINT/SIGTERM); io.lock gave no release command, so the handler releases nothing
  9. D1 (orphaned "release the lock" script): never runs
  now: lock held by D1's directory, owner.txt: token of D1; D1 cancelled
```

`D1`, `D2` are deployments, `U` is `unlock --force`. A line is one step: a shell command of a script (`D1 take the
lock: mkdir …: created`), a deployment reading an answer (and what its JavaScript does until its next server call),
or a fault. "Orphaned" is a script whose ssh was killed or lost; "cancel handler" is the release the handler sends.
`now:` is the sandbox and the actors at the violation. Retell it in the code's words, for example: "`releaseLock`
clears `io.lock` before it sends the release; a cancellation before that ssh reaches the server leaves the handler
nothing to send".

### Real bug or modeling error?

1. Can the fault happen? Cancellation can come at any time a deployment waits for ssh; a full quota can fail a
   write; sshd does not stop a remote command when the client goes away until it writes output (comment above
   the handler in `src/main.js`).
2. Is the step order possible? Steps of one script follow its text; the prelude only pauses it. `conformance()`
   runs every lock script from four lock states, plainly and step by step, and stops with `MODEL:` if they differ.
3. Does the property match the docs? The table cites them. If a change intends a new behavior, update the property
   and the docs together, and say so to the user. Never weaken a property only to make the check pass.

`MODEL ERROR` or exit 2 means the checker no longer describes the code: a new server call in `deploy()` (add it to
`describeScript` and decide whether it touches the lock), a lock change made by a script the checker does not
expect, or a changed cancellation handler (the regular expressions at the top of the checker; update `cancel()` to
the new handler first). Fix the checker, then show that it still catches the scratch breaks below.

## Known findings (at the sync commit)

The full check reports these; each is a real path through the code, not fixed yet (no product change without the
user's yes).

1. **Cancel while the lock is being taken leaves it** (`free`, `single`/`pair`, "cancel during take the lock").
   `deploy()` calls `io.lock(...)` only after the answer "ACQUIRED" is read. A cancellation from the moment the
   acquire ssh starts until that answer is processed kills the ssh, but the remote `mkdir` and the `owner.txt` write
   still run (they write no output), and the handler has no release command. Shortest trace: D1 mkdir, write
   owner.txt, print ACQUIRED, cancelled before reading it. Fix idea: call `io.lock` (and set `lockToken`) before the
   acquire is sent; a release by a token that does not hold the lock removes nothing, so it is safe, and the
   `finally` then also covers a lost answer to the acquire (today a "fail after the script ran" leaves the lock too,
   counted under the lost-connection exception).
2. **Cancel while the lock is being released leaves it** (`free`, "cancel during release the lock"). `releaseLock`
   sets `lockToken = null` and `io.lock(null)` before it sends `lockReleaseScript`. A cancellation before that ssh
   reaches the server leaves the lock, and the handler has nothing to send. Fix idea: clear `io.lock` only after the
   release call returns (a second release by the same token is harmless).
3. **A failed write of owner.txt gives a lock nobody can release** (`free`, "failed write of owner.txt").
   `lockAcquireScript` runs `printf … > owner.txt; echo ACQUIRED`: the `;` prints ACQUIRED even when the write fails
   (a full quota), leaving an empty `owner.txt`. The deployment runs and succeeds, its release's `grep -qx token=…`
   never matches, and every later deployment stops with MDD-406 ("unknown owner"). Fix idea: `printf … > owner.txt
   && echo ACQUIRED || { rm -rf <lock>; echo "NOLOCK …"; }`.
4. **A release can remove another deployment's lock after unlock --force** (`own`, `unlock`, owner.txt: token of
   D2). `lockReleaseScript` checks the token (`grep -qx`) and then removes (`rm -rf`) in two steps. Trace: D1's
   release finds its token; `unlock --force` removes D1's lock; D2 takes the lock; D1's `rm -rf` removes D2's lock.
   D2 now runs without a lock, and a third deployment could start. Needs `unlock --force` while D1 is releasing.
   Fix idea: make the check and the removal one step, for example rename the lock to a name only this deployment
   uses (atomic), check the token there, and remove it only then; putting back a lock that is not ours needs the
   same care as finding 5. Any fix should be checked with this checker.
5. **unlock --force in the gap between mkdir and owner.txt puts one deployment's token into another's lock**
   (`own`, `unlock`, "own token in the removed lock"). Trace: D1 `mkdir`s the lock; `unlock --force` removes it (no
   owner file yet); D2 `mkdir`s a new one; D1's redirection opens `<lock>/owner.txt`, which is now in D2's directory,
   and writes D1's token there; both read ACQUIRED. D2's release can never match, and D1's release removes D2's lock
   while D2 runs. Needs `unlock --force` in the few milliseconds of the gap. Fix idea: take the lock in one atomic
   step that also records the owner, such as a symlink whose target holds the token (`ln -s token=<token> <lock>`);
   that changes the lock's format, so `unlock`, the status script and a lock left by an older version need care.
   (A rename of a prepared directory onto `<lock>` does not work as such: `mv` onto an existing directory moves
   into it.)

Answers to the questions this check was built for, within its bounds:

- Two deployments never both hold the lock without `unlock --force` (`exclusive` holds in `pair` with any one fault).
  With it, only the deployment whose lock was removed overlaps, as docs/cli.md warns.
- Without `unlock --force`, a release never removes another deployment's lock (`own` holds in `pair`). With it,
  see findings 4 and 5.
- A cancelled or failed deployment leaves the lock free except after a lost connection, and except findings 1-3.
- The gap between `mkdir` and the write of `owner.txt`: a second deployment then reads "LOCKED" with an unknown
  owner (harmless); a failed write leaves a lock nobody can release (finding 3); and with `unlock --force` in the gap,
  the owner write lands in the next deployment's lock (finding 5).

When the check finds something new, list it here with its shortest trace until it is fixed. When a finding is
fixed, move it to a "Fixed" list with its regression test.

## Scratch breaks that it must catch

Make the change, run, expect the violation, then `git checkout` the files.

- `exclusive`: in `lockAcquireScript`, `mkdir ${lock}` becomes `mkdir -p ${lock}`.
  `--scenario pair --faults 0 --only exclusive` must report "D1 and D2 both hold the lock".
- `own`: in `deploy()` preflight, add `lockToken = token;` right after the acquire answer is read (before the
  `NODIR` check), and in `lockReleaseScript` add `|| true` after the `grep … 2>/dev/null`. `--scenario pair --faults 0
  --only own` must report "D2's lock release removed the lock that D1 created" (D2 read LOCKED, then released).
- `free`: in `releaseLock`, send `lockReleaseScript({ live: live(), token: `${token}x` })`.
  `--scenario single --only free` must report it under "no fault" (D1 succeeded, its lock left).

## Scope: what a pass covers, and what it does not

- Bounds: at most two deployments and one `unlock --force`, one target, one fault a run (none with
  `unlock --force`), each actor runs once from an empty server.
- `strategy: sync`, no `domain`, no commands, `health_url: off`. The lock code (preflight, `releaseLock`, `finally`)
  is the same for `atomic`; its extra server calls are more points of the same kinds for a fault. The upload and the
  marker write are steps without effect (they do not touch the lock, and `deploy()` ignores their output); the
  checker stops on any other call.
- A step is one shell command. Commands are atomic: `rm -rf` (unlink `owner.txt`, then `rmdir`) and `mkdir` are not
  split further; the open and the write of `owner.txt` are.
- Steps with no shared effect run at once: a script about to print, and, with no fault left, the marker write.
- The cancellation model is the three lines of the handler (checked by regular expressions at startup); a second
  signal, the runner's hard kill after the handler, and the action's post step are not modelled.
- Dry run and `doctor` (`lockStatusScript`) only read: `conformance()` checks that the script makes no write step,
  and no actor runs it.
- The sandbox runs the scripts with the local `/bin/sh` and GNU tools, not FreeBSD 14's `sh` and BSD tools.
- Not covered: two targets where one lies inside the other, a clock or a token collision, and anything but the lock.

## Coverage record

Sync commit: `SYNC_COMMIT` (the commit at which the checker was last confirmed to describe the code below).

| File | Covered |
|---|---|
| `src/remote/guard.js` | `lockAcquireScript`, `lockReleaseScript`, `lockForceReleaseScript`, `lockStatusScript` (read-only check) |
| `src/deploy.js` | `deploy()`: the lock in preflight (acquire, the answer, `lockToken`, `io.lock`), `releaseLock`, the `cleanup` step, the `finally` block; `unlock()` |
| `src/main.js` | the SIGINT/SIGTERM handler and `io.lock` (`lockRelease`) |
| `bin/mydevil-deploy.js` | the SIGINT/SIGTERM handler and `io.lock` (`lockRelease`) |

To see whether the verification needs another look:

```bash
git diff --stat SYNC_COMMIT -- src/remote/guard.js src/deploy.js src/main.js bin/mydevil-deploy.js test/verify/lock.js
```

If those files changed, read the changes against the checker: a new server call in `deploy()` needs a name in
`describeScript`; a new command in a lock script needs a wrapper in `PRELUDE` if it touches the lock or writes
output; a changed handler needs `cancel()` and the regular expressions updated. Then run the full check. Move the
sync commit forward (in this file) only after you have confirmed that the checker describes the code at the new
commit and the results match the Known findings list.
