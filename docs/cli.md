# Command-line tool

The same deployment is also available as a command-line tool, `mydevil-deploy`. You can use it to deploy
from your own machine or from a CI system other than GitHub Actions (GitLab CI, Bitbucket Pipelines, a cron
job, …). The CLI and the action share one code path (`src/deploy.js`). Every setting is validated by the
same rules, and the steps run in the same order, as described in [Inputs](inputs.md).

Run it with `npx`, pinned to an exact version:

```bash
npx --yes mydevil-deploy@0.1.2 --help
```

The package has no dependencies, so `npx` downloads only this project's code. It is published to npm by
this repository's `publish` workflow when a GitHub release is published, with
[trusted publishing](https://docs.npmjs.com/trusted-publishers): no stored npm token exists that could be
stolen (only the first version on npm, `0.1.1`, used a token valid for one day, because npm cannot name a trusted
publisher for a package that does not exist yet), and the package page on npmjs.com shows a provenance statement linking each version to the commit and the
workflow run that built it. A published version can never be changed, so a pinned version always runs the same code.
To pin to a commit instead, run it straight from GitHub:
`npx --yes github:hebda-dev/mydevil-deploy#<full-commit-sha>`.

## Requirements

- Node.js 22.12 or newer, plus `ssh` and `rsync` on your `PATH`. Every Node.js line is supported until its
  end of life; the first minor release after that raises the minimum (Node.js 22: 30 April 2027), announced in the
  release notes.
- Linux or macOS. On Windows, use WSL. macOS ships an old or replacement `rsync`; if it rejects an
  option, install a current one (e.g. `brew install rsync`).
- The server's host key in `~/.ssh/known_hosts` (or in a file passed with `--known-hosts`). Host key
  checking is always strict, so the CLI never accepts an unknown key on first connect. To add the key, see
  [Quick start](getting-started.md).

## Usage

The quickest start is [`init`](#setting-up-a-project-with-init): it detects the project, asks for the rest and
writes a config file and a CI workflow. You can also pass everything as options. Preview first, then deploy:

```bash
npx --yes mydevil-deploy@0.1.2 \
  --host s1.mydevil.net --username login \
  --source dist --target domains/example.com/public_html --delete --dry-run
```

Drop `--dry-run` to deploy for real. Options use the [input](inputs.md) names in `--kebab-case`, e.g.
`prepare_command` → `--prepare-command`:

| Option | Input / meaning |
|---|---|
| `--host`, `--port`, `--username` (`-u`) | `host`, `port`, `username`. In local mode `--host` may also be a `Host` alias from `~/.ssh/config` |
| `--source` | `source`, relative to the current directory. It must stay inside it, so `..` is rejected |
| `--source-git`, `--allow-dirty` | `source_git`; `--allow-dirty` uploads the last commit even with uncommitted changes (see [Uploading the last commit](#uploading-the-last-commit)) |
| `--domain`, `--target` | `domain`, `target` |
| `--exclude <pattern>` | `exclude`. Repeat the option for several patterns. Giving it replaces the default (`.github/`) or the list from the file and the preset; `--exclude ...` keeps that list ([Lists](config.md#lists-replace-or-extend)) |
| `--strategy`, `--adopt`, `--delete`, `--dry-run` (`-n`) | `strategy` (`atomic`, the default, or `sync`), `adopt`, `delete`, `dry_run` |
| `--keep-releases <n>` | `keep_releases` |
| `--rollback-on-failure <true\|false>` | `rollback_on_failure` |
| `--allow-files <pattern>` | `allow_files`, repeatable |
| `--shared <path>` | `shared`, repeatable |
| `--preserve <path>` | `preserve`, repeatable |
| `--prepare-command`, `--migrate-command` | `prepare_command`, `migrate_command` |
| `--db-backup`, `--db-host`, `--db-name`, `--db-user`, `--db-backup-dir`, `--db-backup-keep` | the [database backup](migrations.md) inputs |
| `--after-activate-command`, `--restart` | `after_activate_command`, `restart` |
| `--health-url`, `--health-expect` | `health_url`, `health_expect` |
| `--identity <file>` (`-i`) | private key to use (see [Authentication](#authentication)) |
| `--known-hosts <file>` | known_hosts file to verify the server with |
| `--config <file>` (`-c`) | settings file (see [Config file](#config-file)) |
| `--json` | events as JSON lines on stdout (see [JSON output](#json-output---json)) |
| `--help` (`-h`), `--version` (`-v`) | |

The command exits with 0 on success and 1 on any error. Error messages go to stderr. When a database backup
was made, its path is printed at the end (`Database backup file: ~/…`).

## JSON output (`--json`)

For scripts and agents, `--json` prints one JSON object per line on **stdout**. Log lines and the output of
`ssh` and `rsync` go to **stderr**, and so do workflow commands in GitHub Actions (`::add-mask::`, `::error::`),
so a workflow can save stdout without the key ever ending up in that file.

From 1.0 the types and fields below keep their names and meaning. A later 1.x release may add event types and
fields, so ignore what you do not know, and recognise a step by `step`, not by `index`: a later release may add
[steps](steps.md).

| `type` | Fields |
|---|---|
| `step_start` | `step`, `index`, `total` |
| `step_end` | `step`, `ms`, `ok`, and `code` when the step failed |
| `step_skip` | `step`, `reason`; in a dry run a step that would run has `reason: "dry run"` and `plan` |
| `warning` | `message`, and `code` when a dry run reports a check that would stop the deployment |
| `rollback` | `from`, `to`, `ok`: an [automatic rollback](rollback.md#automatic-rollback) after a failed step |
| `summary` | `ok`, `dry_run`, `strategy`, `target`, `release_id`, `previous_release_id`, `rolled_back_to`, `url`, `changed_files`, `db_backup_file`, `health` (`url`, `status`), `steps` (each with `step`, `status`: `done`, `failed`, `skipped`, `planned` or `not_run`, and `ms`, `reason` or `plan`), and `error` after a failure |
| `error` | `code`, `message`; the last line when the command fails, also for an invalid option |
| `config` | `config print`: `env`, `preset`, `runtime`, `settings` (with `--show-origin` each one as `value` and `origin`) |
| `config_valid` | `config validate`: `file`, `env` |
| `releases` | `releases`: `releases`, each with `id`, `time`, `commit`, `strategy`, `tool` (the version that made it), `live`, `failed` |
| `check`, `doctor` | one per environment: `env` (left out without environments), `lang`, `findings` (each with `status`, `check`, `message`, and `code` and `fix` when there are any), `summary` (`ok`, `warning`, `error`); see [Checks](doctor.md#language-and-json) |

```text
{"type":"step_start","step":"preflight","index":1,"total":10}
{"type":"step_end","step":"preflight","ms":312,"ok":true}
…
{"type":"summary","ok":true,"dry_run":false,"strategy":"atomic","target":"domains/example.com/public_html",…}
```

### Exit codes

`0` when the command did what it was asked, `1` for any error: an invalid option, a failed step, a cancelled run.
The kind of error is in its code (`MDD-…`), not in the exit code. `check` and `doctor` exit with `1` when a finding
is an error (warnings leave `0`). `config upgrade` exits with `1` while something is left to change by hand, and
with `--check` also when there is anything to change. These stay from 1.0.

## Setting up a project with `init`

```bash
npx --yes mydevil-deploy@0.1.2 init
```

`init` looks at the project first and asks only for what it cannot find out:

- **Detected:** the git platform (from the `origin` remote), the [preset](presets.md) (from the project's files),
  the package manager, the build script and the directory it writes to, and an existing `mydevil-deploy.json`.
- **Asked:** the preset (the detected one is the default), the environments (`production` by default), the
  account as `login@server` and the website of each environment, and the CI platform.

**Each environment can use its own account**, for example staging on a test account and production on the
client's. The account of the environment before is the default answer. `init` offers the accounts it finds on this
computer, to choose by number: those in an existing `mydevil-deploy.json` and the `Host` entries of `~/.ssh/config`
(also from `Include`) whose server belongs to MyDevil, SMALL.PL or hostUNO ([Hosting](hosting.md)); the servers of
those brands in your `known_hosts`, hashed ones too, are listed without a login. It only reads these files, and nothing leaves your computer. An account shared by all
environments goes to the top level of the file. When the accounts differ, each environment gets its own `host`,
`username` and host key, and its deploy key goes to the `authorized_keys` of its own account. The file always
holds the server itself, not a `~/.ssh/config` alias, so CI needs no `~/.ssh/config`.

**A key for each account.** With several hosting accounts on one server, or several keys in your ssh-agent, ssh
offers the keys one by one, and the server may end the login before it reaches the right one. Then, in a terminal,
`init` asks which key of `~/.ssh` the account uses (a number or a path; empty leaves ssh as it is). It does not ask
when your ssh setup already pins a key for the account (`IdentitiesOnly yes`). It reads the server with that key
and, after a yes, pins it to the account in `~/.ssh/mydevil-deploy.conf` (0600):

```
Match host s1.mydevil.net user login
  IdentityFile ~/.ssh/id_login
  IdentitiesOnly yes
```

It also adds one line at the top of `~/.ssh/config`, `Include ~/.ssh/mydevil-deploy.conf`, and keeps a copy of the
file as `~/.ssh/config.before-mydevil-deploy`. Your own entries stay as they are; to undo, remove the file and the
line. The block applies when ssh gets the server's name, as `mydevil-deploy.json` gives it; a `Host` alias of
`~/.ssh/config` keeps its own settings. A `~/.ssh/config` that is a link (dotfiles) is not changed: the next steps
give the line. Without a terminal `init` changes nothing in `~/.ssh`; when two accounts of the environments share a
server, the next steps give the blocks to add.

Between the questions it **reads the server** over your own ssh setup (agent, `~/.ssh/config`), changing
nothing: the host key comes from your `known_hosts` (connect once with `ssh` first; `init` never runs
`ssh-keyscan`, [MDD-604](errors.md#mdd-604)), and each website must exist on the account with the preset's
type.

Then it shows the files it will write and the **changes on the server**, and asks once more:

- `mydevil-deploy.json` with the host key (an existing file is updated: the answers replace only what they set),
  the CI file for the platform (see [CI platforms](ci.md)), and lines in an existing `CODEOWNERS` file. An
  existing CI file is kept unless you pass `--force`.
- **A deploy key per environment**: a new ed25519 key made in a private temporary directory, handed to `gh` or
  `glab` on stdin (never as an argument, never printed) as the CI secret, and only then added to
  `~/.ssh/authorized_keys` as `restrict,expiry-time="<in 90 days>" … mydevil-deploy <project> <date>`. The
  directory is always removed. Without `gh`/`glab` no key is made, unless `--key-file <file>` asks for it as a
  new 0600 file. [`doctor`](doctor.md) warns two weeks before the key expires. The comment of the key and the
  `Match` block in `~/.ssh/mydevil-deploy.conf` keep their form from 1.0: later versions find their keys by them.
- For presets that share `.env` (Laravel, Django): `<target>.shared/.env` (0600), only when there is none yet
  (an existing one is not listed and stays as it is).
- For PHP websites with shared paths: `php_openbasedir` of the website set to the target and its shared
  directory, so PHP can read the shared files (PHP sees it within about 5 minutes). It **replaces** the current
  value, and `devil` cannot show that value first, so directories you added yourself would be gone. In a terminal
  `init` asks for this change on its own; with no, or with `--no-openbasedir`, it changes nothing and the next steps
  give the command to run yourself, where you can add your directories after a colon:
  `devil www options example.com php_openbasedir <target>:<target>.shared:<your directories>`.

Every change can run again safely. At the end `init` runs `doctor`. When the target already holds files this tool
did not deploy (a new website has the panel's default `index.html`), the next steps say to add
`"adopt": true` to the environment for the first deployment and remove it afterwards
([MDD-407](errors.md#mdd-407)).

Without a terminal (scripts, AI agents, CI), or with `--yes`, `init` asks nothing and takes the answers from
flags. A missing one is an error that lists the flags it needs ([MDD-603](errors.md#mdd-603)), never a prompt
that waits:

```bash
npx --yes mydevil-deploy@0.1.2 init --yes --preset laravel --host s1.mydevil.net --username login \
  --env production,staging --domain example.com,staging.example.com --ci github
```

With an account per environment:

```bash
npx --yes mydevil-deploy@0.1.2 init --yes --preset laravel --env production,staging \
  --domain example.com,staging.example.com --ci github \
  --account production=client@s1.mydevil.net --account staging=login@s1.mydevil.net
```

| Flag | |
|---|---|
| `--preset <name>` | `laravel` (the newest version) or `laravel@1` |
| `--host`, `--username` | the account of every environment that has no `--account` |
| `--account <env>=<login@server>` | the account of one environment (repeat it for each); only for environments in `--env` ([MDD-606](errors.md#mdd-606)) |
| `--env <names>` | environments, comma-separated; the first deploys on every push, the others by hand |
| `--domain <domains>` | the website of each environment, in the same order |
| `--ci <platform>` | `github`, `gitlab`, `forgejo`, `bitbucket` or `none` (default: detected) |
| `--dry-run` | show the files, their contents and the server changes; change nothing |
| `--no-server` | do not connect: no host key, website check, deploy key or server changes |
| `--no-deploy-key` | set up the server, but make no deploy key |
| `--no-openbasedir` | do not set `php_openbasedir`; the next steps give the command to run yourself |
| `--key-file <file>` | write the new deploy key to this 0600 file instead of `gh`/`glab` (one environment) |
| `--output`, `-o <file>` | the config file (default `mydevil-deploy.json`) |
| `--force` | start the config over and replace existing CI files |
| `--lang <en\|pl>` | language of the questions (default: from `LANG`) |

When it is done, `init` lists what is left, e.g. storing a key file as a CI secret, and the `git` command for
the new files.

### No account yet

When `init` finds no account or server of a known brand on this computer and none is given (flags, `mydevil-deploy.json`),
the account question has one more line: type `new` (`nowe` works too). `init` then shows where an account is
created: in your browser, on the brand's website (an account in the payment system, a package and the payment). It
fills in and sends nothing there and makes no network request. It lists MyDevil, SMALL.PL and hostUNO, brands of one
operator that work the same with mydevil-deploy. For MyDevil, a referral link sits next to the same page without a
code, with what each side gets: you get 20% off the first payment, and the author of mydevil-deploy gets points for
MyDevil services. `MYDEVIL_DEPLOY_NO_REFERRAL=1` leaves the referral link out. The browser opens only when you type a
link's number. Then `init` lists what to do when the account is ready (the login and server from the brand, your SSH
key in the DevilWEB panel or with `ssh-copy-id`, the server's key against the brand's Fingerprint page) and asks for
the account again; you can also stop and run `init` later. With `--yes`, without a terminal or in CI (`CI` set) there
is no such line.

## Removing a stale lock with `unlock`

A deployment holds a lock on the server (`<target>.lock`, see [Atomic deployments](atomic.md#first-deployment-the-lock-and-the-release-marker))
and removes it at the end, after a failure and on cancellation. If a deployment was killed hard and left the
lock behind, the next one stops with `MDD-406`. Remove the lock with the same connection settings and target:

```bash
npx --yes mydevil-deploy@0.1.2 unlock --force
```

It prints who held the lock and since when. `--force` is required, because it also removes the lock of a
deployment that is still running.

## Uploading the last commit

From your own machine it is easy to deploy files that were never committed: a debug change, a local `.env`, a
build left over from another branch. `--source-git` (`source_git: true` in the action or the config file)
uploads exactly the last commit instead:

```bash
npx --yes mydevil-deploy@0.1.2 --source-git
```

- `git archive HEAD` writes the commit's files into a private temporary directory, which is uploaded and then
  removed (also on Ctrl+C). With `source: dist`, only `dist/` of the commit is uploaded.
- Paths marked `export-ignore` in `.gitattributes` are left out, and so are untracked and ignored files.
- Tracked files with uncommitted changes stop the deployment, since those changes would not be uploaded.
  `--allow-dirty` uploads the last commit anyway and lists what was left out.
- The commit goes into the release marker, so `releases` shows which commit each release came from.
- A build output that is not committed (e.g. `dist/` from `npm run build`) is not part of the commit: use
  `source_git` for sites deployed straight from the repository.

## Releases and rollback

With `strategy: atomic`, `releases` lists the live release and the earlier ones kept on the server, and
`rollback` makes one of them live again (by default the newest one older than the live release; `--to <id>`
picks another). `rollback` asks before it changes anything; pass `--yes` where no terminal is attached. Both
take the same settings as a deployment:

```bash
npx --yes mydevil-deploy@0.1.2 releases
npx --yes mydevil-deploy@0.1.2 rollback
```

See [Rollback](rollback.md) for what runs after the swap and the workflow for GitHub Actions.

## Checks

`check` (offline) and `doctor` (read-only on the server) report problems before a deployment runs into them,
in English or Polish (`--lang`): see [Checks](doctor.md).

## Config file

Settings you repeat on every deploy can live in a JSON file, created by `init` or by hand. It uses the input names as keys, in
`snake_case`, and lists can be arrays. Options given on the command line override the file:

```json
{
  "host": "s1.mydevil.net",
  "username": "login",
  "source": ".",
  "target": "domains/example.com/public_nodejs",
  "strategy": "atomic",
  "exclude": [".github/", "node_modules/", ".env"],
  "prepare_command": "/usr/local/bin/npm24 ci --omit=dev",
  "domain": "example.com",
  "health_url": "https://example.com/"
}
```

```bash
npx --yes mydevil-deploy@0.1.2 --dry-run
```

`mydevil-deploy.json` in the current directory is read without `--config` (the log says so); `--config <file>`
(`-c`) reads another file instead.

An unknown key is an error, so a typo cannot silently turn a setting off. `ssh_private_key` is rejected in
the file, because config files tend to be committed; pass the key the ways described below. The file can also
pin the host key (`known_hosts`) and hold several environments (`--env`): see [Config file](config.md).

## Upgrading the config file

When a release renames a setting or changes the file, `config upgrade` makes the change for you, in
`mydevil-deploy.json` and in the CI files of the project (`.github/workflows/*.yml`, `.forgejo/workflows/*.yml`,
`.gitlab-ci.yml`, `bitbucket-pipelines.yml`). A deployment never rewrites a file: it stops with
[MDD-122](errors.md#mdd-122) and names the command, at its own version. Today it renames the settings renamed
before 0.1.0: `post_deploy_command`, `warmup_url`, `atomic` and `restart_domain`.

```bash
npx --yes mydevil-deploy@0.1.2 config upgrade --dry-run   # only show the diff
npx --yes mydevil-deploy@0.1.2 config upgrade             # show it, ask, then write
```

- **The deployment stays the same.** Where a change would alter what a deployment does, it asks, and the default
  answer keeps the current behavior. For example, `restart_domain` becomes `domain`, which also turns on the health
  check of `https://<domain>/`; unless you answer no, `"health_url": "off"` keeps it off as before.
- **What it cannot change for sure is left to you**: an old and a new name set together, or a value it cannot map
  (such as `atomic: ${{ inputs.atomic }}`). It lists them under "To change by hand".
- **In the CI files** it changes only the inputs of a step that uses `hebda-dev/mydevil-deploy` and the options of
  a command that runs `mydevil-deploy`; the rest of each file stays as it is, comments included.
- **Writing.** The diff goes to stdout, everything else to stderr. In a terminal it asks before writing; without
  one, only `--yes` writes ([MDD-133](errors.md#mdd-133)), and the questions take their default answers. The order
  of the keys, the indentation and the line endings stay as they were.
- **Exit code.** `--check` changes nothing and ends with 1 when there is anything to change. Every run ends with 1
  while something is left to change by hand.
- **A newer preset.** `--preset laravel@2` moves `"preset"` to that version (in a terminal it also offers the newest
  version, default no) and asks, for each value that differs, whether to take the new one. The default answer writes the value of the old version into the file, so a new
  version changes nothing you did not choose. Another website type or a new required setting is left to you.

`-c <file>` upgrades another config file; the CI files are looked for in the current directory.

## Authentication

**On your own machine (default),** the CLI calls `ssh` with your usual setup: ssh-agent,
`~/.ssh/config` and `~/.ssh/known_hosts`. A passphrase-protected key works. ssh asks for the passphrase
when you run the CLI in a terminal, but an agent saves you from typing it for every connection, since a
deploy opens several of them. A few settings are always forced, whatever your `~/.ssh/config` says:

- host key checking is strict,
- password and keyboard-interactive login are disabled,
- agent, X11 and port forwarding are off.

`--identity <file>` uses only that key (`IdentitiesOnly=yes`). `--known-hosts <file>` verifies the
server against that file only.

**In CI (no agent),** set two environment variables from the CI system's secret store:

| Variable | Content |
|---|---|
| `MYDEVIL_SSH_KEY` | the private key, as for the action's `ssh_private_key` (no passphrase) |
| `MYDEVIL_KNOWN_HOSTS` | the server's known_hosts entries (or pass `--known-hosts <file>`) |

In this mode the CLI isolates SSH the same way the action does:

- the key is written to a fresh `0700` directory under the system temp directory as a `0600` file, and
  the directory is removed when the CLI exits (on success, on error or when cancelled with Ctrl+C or
  SIGTERM),
- `~/.ssh/config`, the agent and the system known_hosts files are ignored.

Example for GitLab CI:

```yaml
deploy:
  image: node:24
  script:
    - apt-get update && apt-get install -y --no-install-recommends rsync openssh-client
    - npx --yes mydevil-deploy@0.1.2 -c mydevil-deploy.json
  # MYDEVIL_SSH_KEY and MYDEVIL_KNOWN_HOSTS: Settings → CI/CD → Variables (protected, masked)
```

## Environment variables

| Variable | What it does |
|---|---|
| `MYDEVIL_SSH_KEY` | the private key, for CI without ssh-agent; written to a temporary 0600 file, and `~/.ssh/config` is then ignored (see [Authentication](#authentication)) |
| `MYDEVIL_KNOWN_HOSTS` | `known_hosts` entries for `MYDEVIL_SSH_KEY`, unless the config file or `--known-hosts` gives them |
| `MYDEVIL_DEPLOY_NO_REFERRAL` | `init`: leave the referral link out of the [new-account offer](#no-account-yet) |
| `LANG`, `LC_ALL`, `LC_MESSAGES` | the language of `check`, `doctor` and `init` without `--lang` |
| `CI` | when set, `init` makes no new-account offer |
| `MYDEVIL_DEPLOY_VERSION`, `MYDEVIL_ENV`, `MYDEVIL_CONFIG`, `MYDEVIL_SSH_KEY_FILE` | variables of the [GitLab template](ci.md#gitlab-ci), read by its job, not by the CLI |

Names that start with `MYDEVIL_DEPLOY_` switch something in the tool; the other `MYDEVIL_` names carry the
connection or the job. Names such as `MYDEVIL_USER` in the examples are your own CI secrets, not read by the tool.
The names above stay from 1.0.

## Differences from the action

- **Child processes get a minimal environment.** `ssh` and `rsync` receive only `PATH`, `HOME`, locale
  variables and, in local mode, `SSH_AUTH_SOCK`. `MYDEVIL_SSH_KEY` and other variables are not passed on.
- **Inside GitHub Actions** (`GITHUB_ACTIONS=true`), the CLI behaves like the action:
  - `MYDEVIL_SSH_KEY` is masked in the log,
  - rsync and ssh output is wrapped in `::stop-commands::`, so a file name cannot run a workflow command,
  - errors become `::error::` annotations,
  - the [outputs](inputs.md#outputs) `url`, `changed_files` and `db_backup_file` are written to `GITHUB_OUTPUT`
    (the job summary is written only by the action).

  In a workflow, prefer the [action](getting-started.md) itself. It needs no `npx` download in the job
  that holds the key.
- **In local mode your `~/.ssh/config` applies.** Options such as `ProxyJump` or `HostName` for the server
  name take effect, so `--host` can be a `Host` alias (e.g. `--host mydevil` for `Host mydevil`). Pass
  `--username` anyway: it overrides `User` from the config. The forced options listed under
  [Authentication](#authentication) cannot be overridden. With `MYDEVIL_SSH_KEY` the config is ignored, so
  an alias is rejected there.
- **Settings given as options are visible in the process list** of your machine (`ps`). They contain no
  secrets: the key goes through the agent, a file or an environment variable. Database passwords stay on the
  server, as described in [Database migrations](migrations.md).
