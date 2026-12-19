# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

**Before 1.0:** setting names, default values, the order of the steps, error codes, the config file schema and the
`--json` output may still change, but never silently. A release that changes any of them raises the minor version
(`0.1.x` → `0.2.0`) and lists every such change under **Breaking**; a renamed setting fails with
[MDD-122](docs/errors.md#mdd-122) and names the new one. Patch releases change no
contract. A published preset version (for example `laravel@1`) never changes, also before 1.0.

## [Unreleased]

### Added

- **Typed values in the config file**: `port`, `keep_releases` and `db_backup_keep` may be JSON numbers
  (`"keep_releases": 3`, which the deployment already accepted and the schema now does too), and `restart` and
  `rollback_on_failure` may be `true`/`false` as JSON booleans (until now `false` was
  [MDD-117](docs/errors.md#mdd-117)). The schema lists the values of `strategy`, `restart`, `db_backup` and
  `rollback_on_failure`, so editors suggest them. Strings work as before.

- **`config upgrade`** renames old settings for you, in `mydevil-deploy.json` and in the CI files (GitHub and
  Forgejo workflows, `.gitlab-ci.yml`, `bitbucket-pipelines.yml`): it shows the diff and writes after a yes
  (`--yes` without a terminal, [MDD-133](docs/errors.md#mdd-133)); `--dry-run` only shows it, and `--check` ends
  with exit code 1 when there is anything to change. A change that would alter a deployment asks first, and the
  default answer keeps the current behavior (e.g. `restart_domain` becomes `domain` with `"health_url": "off"`).
  `--preset <name@N>` moves to a newer preset version and keeps the values of the old one unless you take the new
  ones. [MDD-122](docs/errors.md#mdd-122) and the `check` warning about a newer preset name the command.

- **An account per environment in `init`**: it asks for the account of each environment (the one before is the
  default), so staging and production can be on different accounts. In a terminal it offers the accounts it finds
  on this computer, to choose by number: those of an existing `mydevil-deploy.json` and the `Host` entries of
  `~/.ssh/config` (with `Include`), and lists the servers of your `known_hosts` (hashed ones too); it only reads
  these files. Without questions, `--account <env>=login@server` (repeated) sets the account of one environment
  ([MDD-606](docs/errors.md#mdd-606)). One account for all environments stays at the top level of the file;
  different ones go into the environments, each with its own host key and deploy key.
- **`check` and `doctor` without `--env`** go through every environment of the config file instead of stopping
  with [MDD-129](docs/errors.md#mdd-129): each with its own settings and, for `doctor`, over its own account. The CI
  files are checked once, and a last line adds up the findings. With `--json`, one object per environment, each
  with `env` (also with `--env`). `init` ends with `doctor` for every environment.
- **A key for each account in `init`**: with another account on the same server, or several keys in the ssh-agent,
  `init` asks in a terminal which key of `~/.ssh` the account uses, reads the server with it and, after a yes, pins
  it in `~/.ssh/mydevil-deploy.conf` (`Match host <server> user <login>`, `IdentitiesOnly yes`), with one
  `Include` line at the top of `~/.ssh/config` and a copy of that file. Without a terminal it changes nothing in
  `~/.ssh` and gives the blocks in the next steps.
- **No account yet? Type `new` in `init`**: when it finds no account or server on this computer and none is given,
  the account question in a terminal offers it in one line (not with `--yes`, without a terminal or in CI). It shows
  where an account is created on MyDevil, SMALL.PL and hostUNO; for MyDevil a referral link sits next to the page
  without a code, with who gets what, and `MYDEVIL_DEPLOY_NO_REFERRAL=1` leaves it out. Nothing is filled in or sent,
  and the browser opens only after a link's number. Then it lists the steps for the new account and asks again.
- **SMALL.PL and hostUNO**, brands of the same operator on the same DevilWEB platform: the brand is recognised from
  the domain of `host`, with no new setting. `doctor` starts its server checks with `hosting`: the brand of the server
  (a `~/.ssh/config` alias resolved with `ssh -G`, which connects nowhere), a note when the brand has not been tested
  on a real account yet (SMALL.PL and hostUNO for now), and a warning for a server of no known brand, where a
  deployment works as before. A new page, [MyDevil, SMALL.PL and hostUNO](docs/hosting.md), lists the differences;
  the `MYDEVIL_*` names and `mydevil-deploy.json` stay the same for every brand.

### Changed

- **Messages name the brand of the server or the DevilWEB panel, not MyDevil**: `check` and `doctor` say "node 24 is
  on SMALL.PL" (DevilWEB when the brand is not known), `init` names the brand when it reads the server, and the fixes
  of the error codes, the setting descriptions and `--help` speak of the DevilWEB panel and of your hosting. The
  heading of the job summary is `mydevil-deploy: …` instead of `MyDevil deploy: …`.

- **`init`** reads each account's server once and lists the questions in a new order: preset, environments, then
  the account and the website of each environment, then the CI platform. When an update changes the server, the old
  `known_hosts` is no longer kept (it belonged to the other server); the next steps say to pin the new one.

### Fixed

- **`rollback` never picks a release that never went live.** A deployment whose connection was lost after the
  release marker was written but before the swap left a complete-looking release; the next deployment kept it,
  and the default `rollback` could activate it instead of the release that was live before. A new release is now
  marked pending (`.mydevil-deploy/pending`) until the swap makes it live; pending releases are not listed, never
  picked, and removed by the next deployment. Releases from earlier versions are unaffected.

- **A deployment cancelled while it takes the lock no longer leaves it behind.** Cancelling the job after the
  server took the lock but before the answer came back left `<target>.lock`, and the next deployment stopped with
  [MDD-406](docs/errors.md#mdd-406) until `unlock --force`. The release on cancellation now covers that moment.

- **A lock whose owner file cannot be written is removed again.** When `owner.txt` could not be written (a full
  quota), the deployment still went ahead with a lock that its own release could never remove. Now the lock is
  only taken once `owner.txt` holds the deployment's token; otherwise the deployment stops with
  [MDD-411](docs/errors.md#mdd-411) and leaves no lock.

## [0.1.2] - 2026-12-04

### Added

- **`"..."` in a list** (`exclude`, `shared`, `preserve`, `allow_files`) keeps the list of the layers below in its
  place: `"exclude": ["...", ".npmrc"]` adds `.npmrc` to the preset's list instead of replacing it. Works in the
  config file, its environments, workflow inputs (a line of its own) and on the command line (`--exclude ...`);
  `config print --show-origin` names every layer the list comes from. A list without `"..."` still replaces the
  one below.
- **`check` and `doctor`** warn when a list replaces the preset's and leaves out some of its entries (for example
  an own `exclude` without `vendor/` in a Laravel project).
- **`check` and `doctor`** warn when a command runs `composer install` but the source has no `composer.lock`: every
  deployment would then install the newest versions allowed, not the ones you tested.
- **`init --no-openbasedir`**, and in a terminal a question of its own before `init` sets `php_openbasedir`: the new
  value replaces the current one, which `devil` cannot show, so directories added by hand would be lost. When it is
  skipped, the next steps give the command to run yourself.

### Changed

- `prepare_command`, `migrate_command` and `after_activate_command` run with `NO_COLOR=1`, so tools that follow
  no-color.org (artisan, Composer) leave colour codes out of the CI log.
- The `publish` workflow no longer reads an npm token: npm releases come only through trusted publishing, and the
  package settings on npmjs.com disallow tokens.

## [0.1.1] - 2026-12-04

The first version on npm. The code is the same as in `0.1.0`.

### Fixed

- **Publishing to npm:** `0.1.0` was released on GitHub and the GitHub Marketplace, but npm refused it: a new
  package published with a provenance statement must be published as public. `package.json` now sets
  `publishConfig.access` to `public`.

## [0.1.0] - 2026-12-04

Released on GitHub and the GitHub Marketplace only; not on npm (see `0.1.1`).

The first public release: a GitHub Action and a command-line tool (`npx mydevil-deploy`) that deploy to
MyDevil.net over SSH with rsync. Unofficial; not affiliated with MyDevil.net.

### Added

- **Deployments:** ten named steps (preflight, upload, shared, prepare, migrate, activate, after_activate,
  restart, health, cleanup), a dry run built from the same steps, a server lock against two deployments at once,
  and a release marker that tells this tool's directories from others.
- **Atomic releases** (the default): each deployment is uploaded to `<target>.releases/<id>` and swapped in with
  two renames; `keep_releases`, `shared` paths linked to `<target>.shared`, `preserve`, an adoption guard for
  directories that already have files, and `releases` / `rollback` commands. A failed step after the swap rolls
  back automatically (`rollback_on_failure`).
- **Health check** after every deployment (`health_url`, `health_expect`), with a short wait and retries on PHP
  websites, where PHP answers from the previous files for a moment.
- **Database backup** before migrations (`db_backup`: MySQL or PostgreSQL), with credentials read on the server.
- **Config file** `mydevil-deploy.json` with environments, a JSON Schema, `config print --show-origin` and
  `config validate`; the CLI reads it from the current directory, the action from the workspace.
- **Presets** `static@1`, `php@1`, `node@1`, `laravel@1`, `wordpress-theme@1`, `wordpress-plugin@1`,
  `django@1`, and `wordpress@1` (not yet verified on a server); `runtime` versions and placeholders such as `{npm}`
  and `{php}` for MyDevil's numbered binaries.
- **`init`:** detects the project, asks only what it cannot find out, reads the server, writes the config file and
  a CI file for GitHub Actions, GitLab CI, Forgejo/Gitea Actions or Bitbucket Pipelines (the last two not yet
  verified in a real pipeline), and can create a deploy key per environment (`restrict`, valid for 90 days) handed
  to `gh` or `glab` on stdin.
- **`check` and `doctor`:** the settings, presets, runtime end-of-life dates and action pins, then read-only
  checks on the server, in English or Polish.
- **`source_git` / `--source-git`:** upload the last commit instead of the files on disk.
- **Upload guard:** files that look like secrets (`.env`, keys, credentials files, database dumps) stop the
  deployment when they would land in a public directory; `allow_files` lets one through.
- **Outputs and reports:** `release_id`, `url`, `changed_files` and `db_backup_file` outputs, a job summary, and
  JSON lines with `--json`.
- **Error codes:** every error has an `MDD-xxx` code with a documented fix.
- Documentation in English and Polish at https://mydevil-deploy.hebda.dev.

### Security

- SSH with strict host key checking against a pinned `known_hosts`, no agent or other forwarding; in CI the key is
  written only to a private temporary directory, masked in the log, and removed also on cancellation.
- Every value that reaches a script on the server is checked against an allowlist; programs run without a shell
  and with a minimal environment; output of programs and text read from the server cannot add workflow commands
  to the GitHub Actions log.
- `.git` and the config file are never uploaded; no runtime npm dependencies.

[0.1.2]: https://github.com/hebda-dev/mydevil-deploy/releases/tag/v0.1.2
[0.1.1]: https://github.com/hebda-dev/mydevil-deploy/releases/tag/v0.1.1
[0.1.0]: https://github.com/hebda-dev/mydevil-deploy/releases/tag/v0.1.0
