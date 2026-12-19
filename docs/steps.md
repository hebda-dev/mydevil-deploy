# Deployment steps

Every deployment runs the same steps in the same order. A step either runs or is skipped with a reason, and
the log shows both: on GitHub each step that runs is a collapsible group, the CLI prints a header line.

| # | Step | What it does today | Skipped when |
|---|---|---|---|
| 1 | `preflight` | with `domain`: reads `devil www list`, checks the website exists, takes `target` from it if not set, and decides on the restart; runs the [upload guard](security.md#upload-guard); takes the [lock](atomic.md#first-deployment-the-lock-and-the-release-marker); in atomic mode checks a first deployment (`adopt`) | never |
| 2 | `upload` | rsync to the target; in [atomic mode](atomic.md) first removes the oldest releases beyond `keep_releases`, then uploads a new release to `<target>.releases/<id>` | never |
| 3 | `shared` | atomic mode: copies excluded paths and `preserve` paths from the live release into the new one, and links the [`shared`](atomic.md#shared-paths) paths to `<target>.shared` | `strategy: sync` |
| 4 | `prepare` | runs `prepare_command` (atomic mode: inside the new release, before it goes live) | `prepare_command` is not set |
| 5 | `migrate` | [database backup](migrations.md) if `db_backup` is set, then `migrate_command` | `migrate_command` is not set |
| 6 | `activate` | atomic mode: swaps the new release in with two renames | `strategy: sync` (files are live after the upload) |
| 7 | `after_activate` | runs `after_activate_command` (atomic mode: in the live directory, after the swap) | `after_activate_command` is not set |
| 8 | `restart` | `devil www restart <domain>`, for Node.js, Python and Ruby websites (`restart: auto`) | no `domain`, `restart: false`, or a website devil cannot restart (PHP, static, proxy) |
| 9 | `health` | requests `health_url` and checks the answer against `health_expect` (5xx and network errors are retried, any other mismatch fails at once; on a PHP website it first waits 3 s and retries any mismatch, because PHP answers from the previous files for a moment after they change) | no `health_url` and no `domain` (with `domain` it defaults to `https://<domain>/`), or `health_url: off` |
| 10 | `cleanup` | releases the lock and reports the result | never |

A [rollback](rollback.md) runs the same steps: `upload`, `shared`, `prepare` and `migrate` are skipped (the
release is already on the server), and `activate` swaps the earlier release back in.

From 1.0 the names and the order of these steps stay. A later release may add a step (the `index` and `total` of
`step_start` in [`--json`](cli.md#json-output---json) then change), but never removes or reorders one, so scripts
should recognise a step by its name.

`prepare_command`, `migrate_command` and `after_activate_command` run over SSH without a terminal and with
`NO_COLOR=1` set, so tools that follow [no-color.org](https://no-color.org/) (artisan, Composer and others) leave
colour codes out of the CI log.

The action's [job summary](inputs.md#outputs) lists every step with its result and time, and the CLI's
[`--json`](cli.md#json-output---json) prints the same events as JSON lines.

A failing step ends the deployment: its group closes with the [error code](errors.md), and no later step
runs. In atomic mode a failure before `activate` leaves the live site untouched, and a failure after it
(`after_activate`, `restart`, `health`) makes the previous release live again: see
[Automatic rollback](rollback.md#automatic-rollback).

With `dry_run` nothing changes on the server. `preflight` only reads: the website, the upload guard, whether
the lock is held and whether the target needs `adopt`; a check that would stop the deployment becomes a
warning that says so. `upload` lists the file changes (`rsync --dry-run`). Every other step says what it
would do, or why it would be skipped:

```text
    prepare: dry run, would run prepare_command in domains/example.com/public_html.releases/20261201-101500-ab12/
    migrate: skipped (migrate_command not set)
    activate: dry run, would swap domains/example.com/public_html.releases/20261201-101500-ab12/ in as domains/example.com/public_html/, …
```

Example of the CLI output (`--strategy sync`):

```text
==> preflight (1/10)
Lock taken: domains/example.com/public_html.lock
    preflight: done in 0.3 s
==> upload (2/10)
Deploy: dist/ -> s1.mydevil.net:domains/example.com/public_html/
…
    upload: done in 2.4 s
    shared: skipped (only with strategy: atomic)
```
