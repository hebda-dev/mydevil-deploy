---
name: verify-release-lifecycle
description: Exhaustively check the atomic release lifecycle (strategy atomic: lock, prune, marker, swap, automatic rollback, default rollback target) against a lost connection or a failed command at every server call. Use after any change to deploy() in src/deploy.js, to the release scripts in src/remote/atomic.js or the lock and marker scripts in src/remote/guard.js, or when asked whether a deployment can leave the site broken, keep too many copies, or roll back to the wrong release.
---

# Verify the atomic release lifecycle

`test/verify/release-lifecycle.js` runs the real `deploy()` (and `rollback`) with the real remote scripts, executed
by a local `sh` against a sandbox "server" directory and the real `rsync`. It tries every sequence of up to 3
operations (deploy or rollback), and in each operation every server call (each ssh command and the rsync upload)
gets each of three faults:

- **drop-before k**: the connection is lost before call k runs; every later call fails, the lock release included;
- **drop-after k**: call k runs on the server, then the connection is lost; every later call fails;
- **fail k**: call k runs and fails (a command's exit status, a flaky network); later calls work.

A lock left behind by a lost connection is removed before the next operation, as a user would with
`mydevil-deploy unlock --force`. States that differ only in release times are merged, and the search is
breadth-first, so the counterexample printed for a property is a shortest one.

## The properties

| Name | Property (one sentence) | Harm when broken |
|---|---|---|
| `live` | Once a deployment has succeeded, after every operation the target exists and holds a release marker (`.mydevil-deploy/release.json`). | The site is down or serves an incomplete release. |
| `copies` | The server never holds more than `keep_releases + 1` copies of the site (live + `<target>.releases/*`), checked before every server call too. | The account's quota fills up (MyDevil does not share blocks between copies); decision M2-D3, docs/atomic.md. |
| `rollback` | The release the default `rollback` would activate (real `releasesListScript` + `parseReleasesList` + `rollbackTarget`) is one that was live before. | A rollback activates code that never served traffic instead of the release before the live one (docs/rollback.md, docs/atomic.md: a failed release "never went live" and is removed). |
| `previous` | After a successful deployment, the release that was live before it (unless marked failed) is a kept release that `releases` lists and `rollback --to` can activate. | The release to go back to is gone or hidden right when the new one turns out bad (docs/atomic.md, docs/rollback.md). |

## Run it

```bash
node test/verify/release-lifecycle.js                      # full bounds: 3 operations, keep_releases 1 and 2 (about 3 minutes)
node test/verify/release-lifecycle.js --depth 2 --keep 2   # quick, about 25 s
node test/verify/release-lifecycle.js --only live,copies   # some properties only
node test/verify/release-lifecycle.js --all                # up to 3 counterexamples a property, explores past them
```

Needs Node.js 22.12+ and `rsync` on the PATH; nothing to install, no network. Exit 0: no violation within the
bounds. Exit 1: counterexamples were printed. It is not part of `npm test` (too slow, and it reports findings).
Run it before you commit a change to the covered code.

## Read a counterexample

```
VIOLATION (keep_releases 2) rollback: the default rollback would activate release 20261201-100200-b1a6, which was never live
  1. deploy (no failure) -> succeeded
  2. deploy (connection lost after server call 8) -> failed [call 8: write marker into next]
  3. deploy (no failure) -> succeeded
  server: live 20261201-100300-00b2; kept 20261201-100100-1027, 20261201-100200-b1a6; ever live 20261201-100100-1027, 20261201-100300-00b2
```

Each line is one operation with its fault and the name of the server call it hit (`describeScript` in the checker
names the scripts). `server:` is the sandbox at the moment of the violation. Retell it to the user in the code's
words: "the second deployment wrote its marker, then the connection dropped before the swap; the third deployment
kept that release, because it has a marker; `rollback` would now pick it instead of the first one".

### Real bug or modeling error?

Before you report a violation, check the counterexample against the code:

1. Can the fault happen? Every server call can fail or lose its connection; that is the point. A cancellation
   (SIGINT/SIGTERM in `src/main.js`) is like drop-before/drop-after, except that it also tries the lock release.
2. Is the step order in the trail the order in `deploy()`? The call numbers come from a run without faults, so
   they follow the code. If a script is misnamed, fix `describeScript`, not the property.
3. Does the property match the docs? The sentences above cite them. If the change you are making intends a new
   behavior (for example, keeping releases that failed at the swap on purpose), update the property and the
   docs together, and say so to the user. Never weaken a property only to make the check pass.

A modeling error is a fault the checker injects that cannot happen, or a ghost fact (`served`, `everSucceeded`) that
is wrong. Fix the checker then, and show that the fix still catches the scratch breaks below.

## Known findings (at the sync commit)

None: the full check passes. Fixed so far:

- **Never-live release picked by rollback** (found by this check). The `activate` step writes the marker before the
  swap, so a lost connection between them left a release with a marker that never went live; the next deployment
  kept it and the default `rollback` picked it. Now `markerScript({ pending: true })` also writes
  `.mydevil-deploy/pending`, `releasesSwapScript` removes it once the release is live, `releasesPrepareScript`
  removes pending releases and `releasesListScript` does not list them. Regression test: "e2e atomic: a release
  whose swap never happened is never picked by rollback" in `test/e2e.test.js`.

When the check finds something new, list it here with its shortest trace until it is fixed.

## Scratch breaks that it must catch

Use these to prove the check still works after you change it. Make the change, run, expect the violation, then
`git checkout` the file.

- `live`: in the `activate` step of `src/deploy.js`, run the swap before the marker
  (`marker(cfg.paths.live)` after `releasesSwapScript`). `--only live --keep 2 --depth 2` must report
  "has no release marker" after "connection lost after server call 8 [swap]".
- `copies`: in `releasesPrepareScript` (`src/remote/atomic.js`), change `${keep - 1}` to `${keep}`.
  `--only copies` must report 3 copies with keep_releases 1, after three plain deployments.
- `rollback`: in the `activate` step of `src/deploy.js`, call `marker(cfg.paths.next)` without `true` (the
  release is no longer pending before its swap). `--only rollback --keep 2 --depth 3` must report "would activate
  release …, which was never live" after: deploy ok, deploy lost after "write marker into next", deploy ok.
- `previous`: in `releasesSwapScript` (`src/remote/atomic.js`), drop `rm -f ${live}/.mydevil-deploy/pending; `
  (every release stays pending). `--only previous --keep 2 --depth 2` must report "is not a kept release" after
  two plain deployments.

## Scope: what a pass covers, and what it does not

- Bounds: at most 3 operations from an empty server, keep_releases 1 and 2, one fault per operation, one
  deployment at a time (the lock is taken but never contended).
- Settings fixed in the checker: `prepare_command` and `after_activate_command` set (`true`), `health_url: off`,
  no `domain` (no restart), no `preserve`, `shared`, `migrate_command`, `db_backup`, `adopt`, `rollback --to`.
- Faults fall between server calls (before or after a whole script). A script interrupted halfway, such as the
  window between the two `mv` of `releasesSwapScript`, is not modeled.
- The sandbox runs the scripts with the local `/bin/sh` and GNU tools, not FreeBSD 14's `sh` and BSD tools.
- Not covered: two deployments at once and `unlock --force` while one runs (the lock), the sync strategy,
  the CLI's signal handling, the action's post step and key cleanup.

## Coverage record

Sync commit: `6d00cb5` plus the pending-marker fix, which was not yet committed when the checker was last confirmed. Once it is committed, replace this with that commit.

| File | Covered |
|---|---|
| `src/deploy.js` | `deploy()`: preflight (lock acquire, legacy and adoption checks, rollback target choice), the `upload`, `shared` (carry over), `prepare`, `activate`, `after_activate` and `cleanup` steps, `autoRollback`, `releaseLock` |
| `src/remote/atomic.js` | `releasesPrepareScript`, `atomicCarryOverScript`, `releasesSwapScript`, `markFailedScript`, `releasesListScript`, `parseReleasesList`, `rollbackTarget`, `legacyCheckScript` |
| `src/remote/guard.js` | `lockAcquireScript`, `lockReleaseScript`, `lockForceReleaseScript`, `markerScript`, `adoptionCheckScript` |

To see whether the verification needs another look:

```bash
git diff --stat 6d00cb5 -- src/deploy.js src/remote/atomic.js src/remote/guard.js test/verify/release-lifecycle.js
```

If those files changed, read the changes against the checker: a new server call needs a name in `describeScript`;
a new step or setting that changes the release lifecycle needs to be set in `config()` or listed under Scope; a new
promise in docs/atomic.md or docs/rollback.md may need a property. Then run the full check. Move the sync commit
forward (in this file) only after you have confirmed that the checker describes the code at the new commit and the
results match the Known findings list.
