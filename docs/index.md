# MyDevil Deploy

**English** | [Polski](pl/index.md)

> **Unofficial.** This project is not created, endorsed, or supported by MyDevil.net, SMALL.PL or hostUNO.
>
> **Referral links:** links to MyDevil.net in this documentation are referral links — if you sign up through them,
> the author of this project receives a commission, and you get a 20% discount on your new account. `init` shows
> such a link only when it finds no account on your computer and you type `new`, always next to the same page without
> a code; `MYDEVIL_DEPLOY_NO_REFERRAL=1` leaves it out.
>
> **Version 0.x.** Before 1.0, setting names and default values may still change, but never silently: every such
> change is listed under **Breaking** in the [changelog](../CHANGELOG.md), and a renamed setting fails with an error that
> names the new one.

Secure deployments to [MyDevil.net](https://www.mydevil.net/pp/50Z9OOPPVA) hosting, and to SMALL.PL and hostUNO on the same
DevilWEB platform ([details](hosting.md)), via **rsync over SSH**, with
atomic releases, commands before and after the new files go live, and application restart (`devil www restart`).
One tool, wherever your code is built:

- **GitHub Actions:** the action `hebda-dev/mydevil-deploy`, pinned to a commit.
- **GitLab CI, Forgejo/Gitea Actions and Bitbucket Pipelines:** a ready CI file that runs the command-line tool
  ([CI platforms](ci.md)).
- **Your own machine or any other CI:** the command-line tool, `npx mydevil-deploy` ([Command-line tool](cli.md)).

All of them take the same settings, optionally from one `mydevil-deploy.json` file, and `mydevil-deploy init` sets
up a project for any of them.

**Zero npm dependencies.** The code uses only Node.js built-in modules and the system `ssh` and `rsync` binaries.
There is no build step and no bundled `dist/`: the code you audit in `src/` is exactly the code that runs, in the
action and in the npm package alike.

## Features

- **Fast, precise sync:** rsync over SSH transfers only files whose content changed. `delete`, `exclude` and
  `dry_run` (which shows the whole plan) are supported, `.git` is never uploaded, and an
  [upload guard](security.md#upload-guard) stops files such as `.env`, `*.pem` or `*.sql` from landing in a
  public directory.
- **[Atomic deployments](atomic.md):** every deployment is a new release, prepared in
  `<target>.releases/<id>` and swapped in with two renames. Earlier releases stay there (`keep_releases`) for an
  instant rollback, and excluded paths such as `uploads/` stay on the server, just like in the default mode.
- **[Database migrations with automatic backup](migrations.md):** works with any migration tool
  (Prisma, Knex, Laravel, Django, Alembic, …). MySQL and PostgreSQL are dumped right before migrations,
  and database passwords never leave the server.
- **Built for DevilWEB hosting:** `devil www restart` for Node.js, Python and Ruby apps, plus a health check request
  that also spares the first visitor the cold start.
- **[Release-based deploys](releases.md):** an example workflow deploys when you
  publish a GitHub release; redeploying an older tag is your rollback.
- **[Set up in one command](cli.md#setting-up-a-project-with-init):** `init` detects the project, picks a
  [preset](presets.md) (Laravel, WordPress, Django, Node.js, PHP, static sites), writes the config file and the CI
  file for your platform, and can create a restricted deploy key and store it as the CI secret.
- **[Checks before you deploy](doctor.md):** `check` and `doctor` verify the settings, the runtime versions, the
  pins and, read-only, the server.
- **[Security first](security.md):**
  - zero npm dependencies,
  - strict host key checking,
  - no shell on the runner,
  - the key is masked in logs and removed after the run,
  - workflow-command injection through logs is blocked,
  - every input is validated against an allowlist.
- **[Tested end to end](development.md):** unit tests, local end-to-end tests with real rsync, and
  integration tests on a real GitHub runner that automatically check the logs for leaks, including a run of the
  GitLab CI template in its own image.

## Documentation

The pages are grouped the same way as the menu on [the documentation site](https://mydevil-deploy.hebda.dev).

### Getting started

| Page | What it covers |
|---|---|
| [Quick start](getting-started.md) | deploy key, host key, secrets and your first workflow |
| [MyDevil, SMALL.PL and hostUNO](hosting.md) | the three brands on DevilWEB: servers, fingerprints, what differs |
| [Presets](presets.md) | ready settings for Laravel, WordPress, Django, Node.js, PHP and static sites |
| [CI platforms](ci.md) | GitHub Actions, GitLab CI, Forgejo/Gitea Actions and Bitbucket Pipelines |
| [Deploy on GitHub release](releases.md) | build and deploy in separate jobs, release tags, rollback |

### Features

| Page | What it covers |
|---|---|
| [Atomic deployments](atomic.md) | near zero-downtime releases in `<target>.releases` |
| [Rollback](rollback.md) | make an earlier release live again, from the CLI or a workflow |
| [Database migrations](migrations.md) | migrations with an automatic MySQL/PostgreSQL backup |
| [Checks](doctor.md) | `check` and `doctor`: the settings, versions and server before a deployment |
| [Security model](security.md) | what the tool guarantees and how to harden the deploy key |

### Reference

| Page | What it covers |
|---|---|
| [Inputs](inputs.md) | every input and output, order of steps, limitations |
| [Config file](config.md) | one JSON file with environments, a schema for editors, and where each value comes from |
| [Command-line tool](cli.md) | `npx` deploys from your machine or another CI, with the same validation |
| [Deployment steps](steps.md) | the steps of every deployment, in order, and when each one is skipped |
| [Error codes](errors.md) | every `MDD-xxx` code: what went wrong and how to fix it |

### Project

| Page | What it covers |
|---|---|
| [Architecture](architecture.md) | how the code is split and where the trust boundaries are |
| [Development](development.md) | tests, integration tests and the log-leak check |
| [Documentation site](docs-site.md) | how this site is built and deployed with the action itself |

## Supporting the project

This project is free and maintained in spare time. If it saves you time, you can help keep it going:

- **Star the repository** — it helps other MyDevil, SMALL.PL and hostUNO users find it.
- **Create your MyDevil.net account through [this referral link](https://www.mydevil.net/pp/50Z9OOPPVA).** You get a 20% discount on your new
  account, and the project receives a commission at no extra cost to you.
- **Report bugs and suggest features** in [Issues](https://github.com/hebda-dev/mydevil-deploy/issues). Security issues go through
  [private reporting](../SECURITY.md) instead.
- **Contribute:** pull requests are welcome. Run `npm test` before opening one, and keep the project at zero
  npm dependencies.
- **Share it** with others who deploy to MyDevil.net, SMALL.PL or hostUNO.

## License

MIT
