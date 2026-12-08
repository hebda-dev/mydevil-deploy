# Inputs

| Input                 | Required | Default              | Description |
|-----------------------|----------|----------------------|-------------|
| `host`                | yes¹     |                      | e.g. `s1.mydevil.net`, `s1.small.pl` or `s1.hostuno.com` ([Hosting](hosting.md)) |
| `port`                | no       | `22`                 | SSH port |
| `username`            | yes¹     |                      | login of the hosting account |
| `ssh_private_key`     | yes      |                      | private key (no passphrase), from `secrets` |
| `known_hosts`         | yes¹     |                      | server known_hosts entry/entries; public, so it may be in the config file |
| `source`              | no       | `.`                  | directory in the workspace; its **contents** are uploaded |
| `source_git`          | no       | `false`              | upload the last commit of `source` (`git archive HEAD`) instead of the files on disk — see [Uploading the last commit](cli.md#uploading-the-last-commit) |
| `domain`              | no       |                      | website as in the DevilWEB panel, e.g. `example.com`; sets the defaults of `target`, `restart` and `health_url` |
| `target`              | yes, or `domain` |                      | server directory, relative to `$HOME` or absolute; with `domain` defaults to the site's public directory |
| `strategy`            | no       | `atomic`             | `atomic`: upload a new release to `<target>.releases/<id>`, then swap directories — see [Atomic deployments](atomic.md); `sync`: upload straight into the target |
| `keep_releases`       | no       | `2`                  | `strategy: atomic` only: earlier releases kept in `<target>.releases` (1–20); each is a full copy of the site |
| `rollback_on_failure` | no       | `true`               | `strategy: atomic` only: `true` (default) or `false` — roll back when a step after the swap fails; see [Automatic rollback](rollback.md#automatic-rollback) |
| `adopt`               | no       | `false`              | allow the first atomic deployment into a directory not created by this tool; a copy is kept in `<target>.pre-mydevil-deploy` |
| `delete`              | no       | `false`              | `strategy: sync` only: delete files missing from the source (`--delete-after`) |
| `exclude`             | no       | `.github/`           | rsync patterns, one per line; replaces the default (or the preset's list), unless one line is `...`, which keeps it. `.git` is **always** excluded; patterns starting with `!`, `+` or `-` (rsync rule syntax) are rejected |
| `allow_files`         | no       |                      | files the [upload guard](security.md#upload-guard) lets through, one pattern per line (`*`, `**`), relative to `source` |
| `shared`              | no       |                      | `strategy: atomic` only: paths every release links to in `<target>.shared` (e.g. `storage/`, `.env`), one per line — see [Shared paths](atomic.md#shared-paths) |
| `preserve`            | no       |                      | atomic mode: paths whose server copy replaces the uploaded one (e.g. `.env`), one per line; excluded paths are carried over automatically |
| `dry_run`             | no       | `false`              | preview changes only |
| `prepare_command`     | no       |                      | command run on the server after syncing (atomic mode: inside the new release in `<target>.releases`, before the swap); may use [placeholders](config.md#runtime-versions-and-placeholders) such as `{npm}` |
| `migrate_command`     | no       |                      | migration command run on the server — see [Database migrations](migrations.md); may use [placeholders](config.md#runtime-versions-and-placeholders) such as `{npm}` |
| `db_backup`           | no       | `none`               | `mysql` or `postgresql`: dump the database right before `migrate_command` |
| `db_host`             | with backup |                      | e.g. `mysql1.mydevil.net`, `pgsql1.mydevil.net` |
| `db_name`             | with backup |                      | database name |
| `db_user`             | no       | `db_name`            | database user |
| `db_backup_dir`       | no       | `mydevil-deploy-backups` | relative to the home directory, never inside `public_*` |
| `db_backup_keep`      | no       | `10`                 | newest backups to keep per database |
| `after_activate_command` | no       |                      | command run on the server after the new files are live (atomic: in the live directory, after the swap); may use [placeholders](config.md#runtime-versions-and-placeholders) such as `{npm}` |
| `restart`             | no       | `auto`               | `auto`: `devil www restart <domain>` for Node.js, Python and Ruby websites, skipped for others; `true` or `false` |
| `health_url`          | no       |                      | URL requested after deployment as a health check (also triggers the cold start); must match `health_expect` (5xx retried, other mismatches fail at once); with `domain` defaults to `https://<domain>/`, `off` disables it |
| `health_expect`       | no       | `200-399`            | status code or range (e.g. `200`, `200-399`), or a text the page must contain |
| `config`              | no       | `mydevil-deploy.json` | config file in the workspace, read when it exists — see [Config file](config.md); inputs set in the workflow override it |
| `env`                 | no       |                      | environment of the config file; needed when it has several |
| `command`             | no       | `deploy`             | `deploy` (default) or `rollback`: make an earlier release live again — see [Rollback](rollback.md) |
| `rollback_to`         | no       |                      | with `command: rollback`: the release id; empty means the newest one older than the live release |

¹ In the workflow or in the [config file](config.md). A value set in the workflow wins over the file; an input
left out (or empty) never hides the file's value.

The steps these inputs drive, and their order, are described in [Deployment steps](steps.md). A failure in any
step aborts the deployment.

## Outputs

| Output | Value |
|---|---|
| `release_id` | id of the release this deployment created, e.g. `20261201-101500-ab12` (also in `.mydevil-deploy/release.json` on the server) |
| `url` | the website: `https://<domain>/` with `domain`, otherwise the origin of `health_url`; empty without both |
| `changed_files` | number of files the upload sent or deleted (in a dry run: would send or delete); files whose content did not change are not counted, nor, in atomic mode, files that only the previous release had |
| `db_backup_file` | path of the database backup made before migrations (relative to the home directory); set as soon as the backup exists, so also when the migration fails |

Use `url` as the address of the deployment's environment:

```yaml
    environment:
      name: production
      url: ${{ steps.deploy.outputs.url }}
```

(with `id: deploy` on the step that uses the action). The action also writes a **job summary**: strategy, target,
URL, changed files, health check, database backup, and every step with its result and time. It is written
after a failed step too, showing where the deployment stopped.

## Cancelling

Cancelling the workflow stops the local `rsync`/`ssh` process and closes the connection: the remote side of
rsync stops with it, but a long-running remote command (e.g. `npm ci`) may continue until it next writes output;
a command that writes nothing runs to the end. The temporary key is removed either way, and in atomic mode the new
release is not activated.

## Limitations

- **`strategy: sync` is not atomic.** Files are replaced one by one, so while rsync is running the site
  may briefly serve a mix of old and new files. Deletions (`delete: true`) happen only after all files were
  transferred. The default [`strategy: atomic`](atomic.md) swaps in a complete release instead.
- **Files are compared by content** (`rsync --checksum`), so both sides read every file on each deployment.
  This is fast for typical sites, and only files whose content changed are transferred and listed in the log.
- **The target directory must exist.** rsync does not create missing parent directories —
  MyDevil creates `domains/<domain>/public_*` when you add the domain in the panel.
- **Linux/macOS runners only** (`ubuntu-latest` recommended). On Windows the action fails immediately.
