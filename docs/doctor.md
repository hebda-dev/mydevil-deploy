# Checks: `check` and `doctor`

Two commands look for problems before a deployment runs into them. Neither changes anything, locally or on the
server.

```bash
npx --yes mydevil-deploy@0.1.1 check
npx --yes mydevil-deploy@0.1.1 doctor --env production
```

```text
[ OK ] config   Settings from mydevil-deploy.json are valid
[ OK ] preset   Preset laravel@1 is the newest version
[WARN] runtime  php 8.2 reaches its end of life on 2026-12-31 (in 29 days)
                → Set runtime.php to 8.5 and the same version for the website in the MyDevil panel.
[ OK ] ssh      Connected to s1.mydevil.net as login; the host key matches
[FAIL] site     MDD-410: example.com is a "php" website, but preset node@1 is made for "nodejs" websites
                → Choose the preset made for this website type, or change the type in the MyDevil panel …

3 ok, 1 warning(s), 1 error(s)
```

Each finding is `OK`, a warning or an error, with an [error code](errors.md) where one applies and one sentence
on how to fix it. The exit code is 1 when there is an error and 0 otherwise, so warnings never fail a job.

## `check`: without connecting

`check` needs no key and no network, so it can run anywhere, e.g. in a pull request:

| Check | What it looks at |
|---|---|
| `config` | the config file, its environment and all settings, as `config validate` |
| `preset` | whether a newer version of the [preset](presets.md) exists; whether your list (`exclude`, `shared`…) replaces the preset's and leaves out some of its entries (keep them with [`"..."`](config.md#lists-replace-or-extend)) |
| `runtime` | each [runtime](config.md#runtime-versions-and-placeholders) version: a warning from 90 days before its end of life (dates from endoflife.date, shipped with the package), and the version MyDevil supports longest |
| `workflow` | every step in `.github/workflows/` that uses this action, and the include of `ci/gitlab.yml` in `.gitlab-ci.yml`, must name a full commit SHA, not a tag or a branch |
| `composer` | a command that runs `composer install` while the source has `composer.json` but no `composer.lock`: a warning, because every deployment then installs the newest versions allowed instead of the ones you tested |

## `doctor`: read-only checks on the server

`doctor` runs all of `check`, then connects with the same settings as a deployment (your ssh setup, or
`MYDEVIL_SSH_KEY` in CI) and only reads:

| Check | What it looks at |
|---|---|
| `ssh` | the connection and the host key |
| `site` | the website of `domain` in `devil www list`, and its type against the preset ([MDD-410](errors.md#mdd-410)) |
| `runtime` | that the binaries of the runtime versions exist, e.g. `/usr/local/bin/npm24` |
| `target` | whether mydevil-deploy deployed the target already, or the first deployment needs `adopt` ([MDD-407](errors.md#mdd-407)) |
| `lock` | whether a deployment holds the lock ([MDD-406](errors.md#mdd-406)), and whether the directory of the target exists and is writable, so that a deployment can take it ([MDD-411](errors.md#mdd-411)) |
| `releases` | the kept releases, their size, and failed ones |
| `disk` | free space against the size of a release |
| `key` | the deploy keys `init` added: a warning from 14 days before one expires, and once it has |
| `shared` | on a PHP website with `shared`: a reminder about `php_openbasedir`, which cannot be read over SSH |

## Language and JSON

The findings are in English, or in Polish when your locale is Polish (`LANG=pl_PL.UTF-8`); `--lang en` or
`--lang pl` chooses. Error codes stay the same in both. With `--json`, the command prints one JSON object
instead: `{ "type": "doctor", "findings": [{ "status", "check", "code", "message", "fix" }], "summary": { … } }`.
