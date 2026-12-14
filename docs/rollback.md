# Rollback

With `strategy: atomic` (the default) the server keeps earlier releases in `<target>.releases`
(`keep_releases`, see [Atomic deployments](atomic.md#releases-and-disk-usage)). A rollback makes one of them live
again with the same two renames as a deployment: nothing is uploaded or built, so it takes seconds.

After the swap the rollback runs the same steps as a deployment: `after_activate_command` (e.g.
`php artisan queue:restart`), the restart of a Node.js, Python or Ruby app, and the health check.

**Migrations are not reverted.** The earlier code runs against the current database schema, which is why
[migrations](migrations.md) should be backward compatible (expand → deploy → contract). If a migration has to be
undone, restore the database backup that the failed deployment made (see the `db_backup_file` output).

## Automatic rollback

With `strategy: atomic`, when a step after the swap fails (`after_activate_command`, the restart or the
[health check](inputs.md)), the deployment rolls back by itself:

1. The new release is marked failed and moved to `<target>.releases`; the previous release is swapped back in.
2. `after_activate_command`, the restart and the health check run for the previous release. If one of them fails
   too, the job reports it, but there is no second rollback.
3. The job fails with the code of the step that failed, and the message says which release is live.

A failed release stays in `<target>.releases` for inspection (`releases` marks it `failed`). A plain `rollback`
never goes back to it, and the next deployment removes failed releases before older ones. The first deployment
has nothing to go back to: the new release stays live and the job fails.

`rollback_on_failure: false` turns this off: the new release stays live after a failed check. Migrations are not
reverted here either.

## From your machine (CLI)

The commands take the same settings as a deployment, e.g. from the config file:

```bash
npx --yes mydevil-deploy@0.1.2 releases
```

```text
  ID                    TIME                      COMMIT
* 20261201-130000-ef56  2026-12-01T13:00:00.000Z  4b5c6d7e8f90  live
  20261201-101500-ab12  2026-12-01T10:15:00.000Z  1a2b3c4d5e6f
  20261201-120000-cd34  2026-12-01T12:00:00.000Z  2b3c4d5e6f70
```

```bash
npx --yes mydevil-deploy@0.1.2 rollback
```

Without `--to`, the target is the newest kept release that is older than the live one and not marked failed (a release that never went live is not kept). The command shows what it
is about to do and asks before changing anything. Use `--to <id>` to pick a release (also a newer one, to go
forward again after a rollback), `--yes` to skip the question (needed in scripts, where there is no terminal), and
`--dry-run` to see the plan only. `releases --json` and `rollback --json` print JSON lines (see
[JSON output](cli.md#json-output---json)).

## From GitHub Actions

`command: rollback` does the same in a workflow. A manual workflow is a rollback button:

```yaml
# .github/workflows/rollback.yml
name: rollback

on:
  workflow_dispatch:
    inputs:
      release:
        description: 'Release id (empty: the one before the live release)'
        required: false
        type: string

permissions:
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  rollback:
    runs-on: ubuntu-latest
    environment: production
    timeout-minutes: 10
    steps:
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          domain: example.com
          command: rollback
          rollback_to: ${{ inputs.release }}
```

- It needs no checkout: the release is already on the server. Use the same settings as the deployment workflow
  (`domain` or `target`, `after_activate_command`, `health_url`), and the same `concurrency` group, so that a
  rollback never runs at the same time as a deployment.
- The action's `release_id` output is the release that is now live.
- A rollback takes the [lock](atomic.md#first-deployment-the-lock-and-the-release-marker) like a deployment.

## What happens to the releases

The release that was live moves to `<target>.releases/<its id>`, so a rollback can be undone with `--to`. The next
deployment counts it like any other kept release and removes the oldest ones beyond `keep_releases`.
