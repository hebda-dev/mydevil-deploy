# Config file

One file, `mydevil-deploy.json`, holds the settings of a project. The CLI reads it from the current directory (another file with `--config`, `-c`), and
`init` writes it; the [action](#in-github-actions) reads it too. Its keys are the [input names](inputs.md), in `snake_case`, and lists can be arrays.

```json
{
  "$schema": "https://mydevil-deploy.hebda.dev/schema/v1.json",
  "host": "s1.mydevil.net",
  "username": "login",
  "known_hosts": "s1.mydevil.net ssh-ed25519 AAAA…",
  "source": "dist",
  "exclude": [".github/", "node_modules/"],
  "runtime": { "node": "24" },
  "prepare_command": "{npm} ci && {npm} run build",
  "environments": {
    "production": { "domain": "example.com" },
    "staging": { "domain": "staging.example.com", "keep_releases": 1 }
  }
}
```

```bash
npx --yes mydevil-deploy@0.1.2 --env staging --dry-run
```

## What may be in it

- **Every input except the private key.** `ssh_private_key` is rejected, because the file is meant to be
  committed. Action-only inputs (`command`, `rollback_to`) are rejected too: the CLI has commands for them.
- **`known_hosts` may be in it.** A host key is public, and keeping it in the repository pins the server for
  every deployment. `--known-hosts` and `MYDEVIL_KNOWN_HOSTS` override it.
- **It is never uploaded**, even with `"source": "."`: the file names your login and domains, so it stays out of
  the web root (see [Security](security.md)).
- **`preset`** brings the settings of a common kind of site, e.g. `"preset": "node@1"` — see [Presets](presets.md).
- **`runtime`** pins the Node.js, PHP and Python versions used by the [placeholders](#runtime-versions-and-placeholders).
- **`$schema`** points editors at the [JSON Schema](https://mydevil-deploy.hebda.dev/schema/v1.json): with it, an
  editor suggests the keys and explains each one. The schema also ships in the npm package (`schema/v1.json`).
- **Numbers and `true`/`false` may be JSON values.** `port`, `keep_releases` and `db_backup_keep` take a number
  (`"keep_releases": 3`) or a string; `restart` and `rollback_on_failure` take `true` and `false` as booleans or
  strings. The schema lists the values of `strategy`, `restart`, `db_backup` and `rollback_on_failure`, so an
  editor suggests them.
- **An unknown key is an error**, with the closest name as a hint (`helth_url` → did you mean `health_url`?), so
  a typo cannot silently turn a setting off.
- **A renamed setting is an error too** ([MDD-122](errors.md#mdd-122)), never a silent alias.
  [`config upgrade`](cli.md#upgrading-the-config-file) renames it for you, here and in the CI files.

## Runtime versions and placeholders

The plain `node`, `npm`, `php` and `python` on a MyDevil server are fixed defaults (for example Node.js 22 and
PHP 8.3), not the versions your project needs. `runtime` picks the versions, and placeholders in
`prepare_command`, `migrate_command` and `after_activate_command` become their absolute paths:

| Placeholder | Needs | Becomes (with `"node": "24"`, `"php": "8.4"`, `"python": "3.13"`) |
|---|---|---|
| `{node}`, `{npm}`, `{npx}` | `runtime.node` | `/usr/local/bin/node24`, `/usr/local/bin/npm24`, `/usr/local/bin/npx24` |
| `{php}` | `runtime.php` | `/usr/local/bin/php84` |
| `{composer}` | `runtime.php` | `/usr/local/bin/php84 /usr/local/bin/composer` (Composer run by the chosen PHP) |
| `{python}` | `runtime.python` | `/usr/local/bin/python3.13` |
| `{pip}` | `runtime.python` | `/usr/local/bin/pip --python /usr/local/bin/python3.13` (the server's pip, installing for the chosen Python: the numbered Pythons have no pip of their own) |

- Versions are strings in quotes (`"8.4"`, not `8.4`). Available: Node.js 16–26, PHP 5.6, 7.0–7.4 and 8.0–8.5,
  Python 2.7 and 3.8–3.15. The list ships with the package (`data/mydevil-facts.json`), so a version MyDevil does
  not have is an error before connecting.
- `runtime` belongs to the top level of the file and applies to every environment. It overrides the version a [preset](presets.md) picks.
- Placeholders work in commands from any layer: the file, an environment, a CLI option or a workflow input. A
  placeholder whose runtime is not set, or an unknown one such as `{nmp}`, is an [error](errors.md#mdd-131).
- Shell syntax is left alone: `${HOME}`, `{}` and `a.{js,css}` are not placeholders. A lowercase word in braces
  is, so write an awk program as `'{ print $1 }'`, with spaces.
- `config print` shows the commands with the paths already in place.

## Environments

`environments` holds named sets of settings that override the top level: a staging site on a subdomain, a
second server, a test account. Choose one with `--env <name>`. A file with a single environment uses it without
`--env`. With several, `--env` is required: a default environment could deploy to the wrong site. Names use
lowercase letters, digits, `-` and `_`.

## Which value wins

From strongest to weakest:

1. an option on the command line, or an input set in the workflow;
2. the chosen environment;
3. the top level of the file;
4. the [preset](presets.md);
5. the built-in default.

`config print --show-origin` shows the result and where each value comes from:

```bash
npx --yes mydevil-deploy@0.1.2 config print --env staging --show-origin
```

```text
# environment: staging
host          s1.mydevil.net                  file
domain        staging.example.com             env:staging
keep_releases 1                               env:staging
port          22                              default
…
```

### Lists: replace or extend

A list (`exclude`, `shared`, `preserve`, `allow_files`) set on a stronger layer **replaces** the list below it
as a whole, like any other setting. To keep the list below and add to it, put `"..."` in your list: it stands
for the list of the weaker layers (or the built-in default) at that place. With the `laravel@1` preset:

```json
{
  "preset": "laravel@1",
  "exclude": ["...", ".npmrc"]
}
```

gives `.github/`, `vendor/`, `node_modules/`, `.env`, `.npmrc`. Without `"..."`, only `.npmrc` would be excluded
and `vendor/` would be uploaded. `"..."` works on every layer: in an environment it stands for the top level's list,
in a workflow input it is a line of its own, on the command line `--exclude ...`. `--show-origin` names every layer
the list comes from (`file + preset laravel@1`), and [`check`](doctor.md) warns when a list leaves out entries of
the preset.

Without `--show-origin` it prints the merged settings as JSON. `config validate` checks everything that can be
checked without connecting (it exits with 1 and an [error code](errors.md) when something is wrong). Both take
`--json`.

## In GitHub Actions

The action reads `mydevil-deploy.json` from the workspace when it exists (the `config` input names another file,
which must then exist), and `env` chooses the environment. Only the key has to stay in the workflow:

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          env: production
```

An input set in the workflow wins over the file. An input left out, or set to an empty string, never hides the
file's value. The log names the file, the first 12 characters of its SHA-256, the preset, the environment and the runtime, so you can tell
afterwards which version of the settings a deployment used.

## Treat it as code

The file decides which commands run on your server, just like the workflow. Review changes to it the same way:
protect it with `CODEOWNERS` and branch protection, as you do with `.github/workflows/`.
