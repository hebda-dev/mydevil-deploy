# Architecture

How the code is split, and where each trust boundary sits. Read this before changing anything that touches
user input, keys, child processes or scripts that run on the server.

## Entry points

| File | Runs as | Does |
|---|---|---|
| `src/main.js` | the GitHub Action (`action.yml`, `node24`) | reads the inputs, writes the key to a private temporary directory, deploys |
| `src/post.js` | the action's post step | removes the temporary key directory, also after a failure or a cancelled run |
| `bin/mydevil-deploy.js` | the CLI (`npx mydevil-deploy`) | signals, `init`, key handling (ssh-agent or `MYDEVIL_SSH_KEY`), deploys |
| `src/cli.js` | used by the CLI | command-line options, `--help`, the `--config` file, reading the merged settings |
| `src/init.js`, `src/init/` | `mydevil-deploy init` | detects the project, asks (only in a terminal), reads the server over the user's ssh; server changes only after a yes, each idempotent (`src/remote/init.js`); the host key only from the user's known_hosts, never ssh-keyscan; a deploy key is made in a 0700 directory that is always removed, reaches gh/glab only on stdin, and is added to the server (`restrict`, expiry) only after the CI has it; generated files pin every action and image (`src/init/pins.js`); accounts to offer (`src/init/accounts.js`) are only read from `~/.ssh/config`, `known_hosts` and the config file, nothing leaves the computer, and only answers init would accept are shown; the key of an account (`src/init/keys.js`) is pinned in `~/.ssh` only after a yes and with the other files: its own `~/.ssh/mydevil-deploy.conf` (0600) and one `Include` line at the top of `~/.ssh/config` (a copy kept, a link left alone); `ssh -G` and `ssh-add -L` only read; the new-account offer (`src/init/signup.js`) only shows links of the brand registry, makes no network request, and opens a browser only after a link's number, without a shell and without variables that may hold secrets |

Both the action and the CLI call `readConfig` and `deploy` in `src/deploy.js`, so validation and the
deployment steps are the same everywhere.

## Modules and trust boundaries

| Module | Boundary | Rule |
|---|---|---|
| `src/validate.js` | input from the user (action inputs, CLI options, config file) | strict allowlists; a value that does not match is rejected, never cleaned up |
| `src/workflow.js` | output to the GitHub runner | everything that could be read as a workflow command is escaped; secrets are masked line by line |
| `src/ssh.js` | private keys and child processes | keys only in `0600` files in a `0700` directory; programs run without a shell, with a minimal environment |
| `src/rsync.js` | arguments of the upload | argv arrays only; `.git` is always excluded and the config file always hidden (`configHidePatterns`) |
| `src/remote/sh.js` | scripts that run on the server, and the text that comes back | every path is re-checked against a strict pattern; scripts are wrapped in `sh -c '…'` and refuse quotes; text read back from the server is quoted in messages only through `printable` (control characters replaced), since anything running as the account can write it |
| `src/remote/atomic.js` | atomic mode on the server | `<target>.releases/<id>` next to the target, never inside a web root; swap by two renames; at most `keep_releases + 1` copies; `shared` paths are absolute symlinks to `<target>.shared`, seeded from real copies only (never through a link) |
| `src/remote/guard.js` | lock, release marker, adoption on the server | the lock is taken with `mkdir` (atomic) and released only by its owner token; a new atomic release is marked pending until the swap makes it live; values in the scripts use a strict alphabet |
| `src/remote/devil.js` | output of `devil` on the server | parsed by columns; an unknown layout is an error, never a guess |
| `src/remote/db.js` | database backup on the server | credentials only from `~/.my.cnf` / `~/.pgpass`, never on a command line |
| `src/errors.js` | errors shown to the user | every error is an `MddError` with a code from the catalog, documented in [Error codes](errors.md) |
| `src/config.js` | the config file and its environments | only registry keys plus `$schema`, `preset`, `runtime` and `environments`; the private key and action-only inputs are rejected; with several environments one must be chosen |
| `src/presets/` | presets (`static@1`, `php@1`, `node@1`, `laravel@1`, `wordpress@1`, `wordpress-theme@1`, `wordpress-plugin@1`, `django@1`) | frozen data, one file per version; `test/fixtures/presets.lock` pins the hash of each, so a published version cannot change; the website type is checked in preflight |
| `src/doctor.js` | `check` and `doctor` | nothing is changed: offline checks of the settings, then only reading commands on the server (scripts from `src/remote/doctor.js` and the guard); every finding has a status, an optional error code and a fix |
| `src/messages.js` | texts of `check` and `doctor` in English and Polish | the same `{names}` in both languages (tested); error codes stay in English |
| `src/runtime.js` | `runtime` and placeholders in commands | versions checked against `data/mydevil-facts.json` (public facts shipped in the package) before connecting; placeholders become fixed absolute paths, an unknown one is an error |
| `src/brand.js` | the brand of the server (MyDevil, SMALL.PL, hostUNO) | recognised only from the domain of `host` (no setting of its own), with the registry in `data/mydevil-facts.json`; an unknown host has no brand and works as before, never a guess. Messages name the brand, or DevilWEB when it is unknown; `doctor` resolves a `~/.ssh/config` alias with `ssh -G` (no connection) before its `hosting` check |
| `src/schema.js` | the JSON Schema of the config file | generated from the registry; `schema/v1.json` is checked against it |
| `src/upgrade.js` | `config upgrade`: the config file and the CI files after a change of the contract | only on request, never during a deployment; changes that would alter a deployment ask, and the default answer keeps the current behavior; CI files are changed line by line (inputs of this action, options of a `mydevil-deploy` command), anything unclear is left to the user; writes after a yes, through a temporary file and a rename |
| `src/version.js` | the version of the package | read from `package.json`; hints name `npx --yes mydevil-deploy@<this version>`, never another one |
| `src/settings.js` | the list of settings | every setting once: action input, CLI option, short descriptions; `action.yml`, `--help` and the docs are checked against it |
| `src/git.js` | `source_git`: the committed state of the source | `git archive` into a fresh `0700` temporary directory, removed at the end and on cancellation; `git` and `tar` run without a shell; uncommitted changes to tracked files stop it |
| `src/upload-guard.js` | the upload guard | the file list comes from rsync itself (same excludes), never a re-implementation of its patterns; a list longer than the read limit is an error, never a shortened check |
| `src/report.js` | the job summary and JSON lines | every value in the Markdown summary is escaped (entities), so a file name in an error cannot change the page; JSON lines go to stdout, everything else to stderr |
| `src/steps.js` | the order of the steps | the fixed list of [steps](steps.md); a step runs or is skipped with a reason, a failed step stops the rest |
| `src/deploy.js` | what each step does | reads the settings through the validators and runs the steps |

## Rules for changes

- Runtime code uses Node.js built-in modules only (see [Development](development.md)).
- New and changed modules start with `// @ts-check`; types are written in JSDoc, there is no build step.
- A value from the user reaches a shell only inside a remote script, and only after a validator in
  `src/validate.js` and the path check in `src/remote/sh.js` accepted it.
- New behaviour comes with a test, preferably in the local end-to-end harness (`test/e2e.test.js`,
  `test/cli.test.js`), which uses the real `rsync` with a substituted `ssh`.
