<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo.svg" alt="mydevil-deploy // rsync ssh atomic releases" width="334" height="57">
</picture>

<sub>Created and maintained by [hebda.dev](https://hebda.dev).</sub>

# MyDevil Deploy

**English** | [Polski](README.pl.md)

> **Unofficial.** This project is not created, endorsed, or supported by MyDevil.net, SMALL.PL or hostUNO.
>
> **Referral links:** links to MyDevil.net in this documentation are referral links — if you sign up through them,
> the author of this project receives a commission, and you get a 20% discount on your new account. `init` shows
> such a link only when it finds no account on your computer and you type `new`, always next to the same page without
> a code; `MYDEVIL_DEPLOY_NO_REFERRAL=1` leaves it out.
>
> **Version 0.x.** Before 1.0, setting names and default values may still change, but never silently: every such
> change is listed under **Breaking** in the [changelog](CHANGELOG.md), and a renamed setting fails with an error that
> names the new one.

Secure deployments to [MyDevil.net](https://www.mydevil.net/pp/50Z9OOPPVA) hosting, and to SMALL.PL and hostUNO on the same
DevilWEB platform ([details](docs/hosting.md)), via **rsync over SSH**, with
atomic releases, commands before and after the new files go live, and application restart (`devil www restart`).
One tool, wherever your code is built:

- **GitHub Actions:** the action `hebda-dev/mydevil-deploy`, pinned to a commit.
- **GitLab CI, Forgejo/Gitea Actions and Bitbucket Pipelines:** a ready CI file that runs the command-line tool
  ([CI platforms](docs/ci.md)).
- **Your own machine or any other CI:** the command-line tool, `npx mydevil-deploy` ([Command-line tool](docs/cli.md)).

All of them take the same settings, optionally from one `mydevil-deploy.json` file, and `mydevil-deploy init` sets
up a project for any of them.

**Zero npm dependencies.** The code uses only Node.js built-in modules and the system `ssh` and `rsync` binaries.
There is no build step and no bundled `dist/`: the code you audit in `src/` is exactly the code that runs, in the
action and in the npm package alike.

## Features

- **Fast, precise sync:** rsync over SSH transfers only files whose content changed. `delete`, `exclude` and
  `dry_run` (which shows the whole plan) are supported, `.git` is never uploaded, and an
  [upload guard](docs/security.md#upload-guard) stops files such as `.env`, `*.pem` or `*.sql` from landing in a
  public directory.
- **[Atomic deployments](docs/atomic.md):** every deployment is a new release, prepared in
  `<target>.releases/<id>` and swapped in with two renames. Earlier releases stay there (`keep_releases`) for an
  instant rollback, and excluded paths such as `uploads/` stay on the server, just like in the default mode.
- **[Database migrations with automatic backup](docs/migrations.md):** works with any migration tool
  (Prisma, Knex, Laravel, Django, Alembic, …). MySQL and PostgreSQL are dumped right before migrations,
  and database passwords never leave the server.
- **Built for DevilWEB hosting:** `devil www restart` for Node.js, Python and Ruby apps, plus a health check request
  that also spares the first visitor the cold start.
- **[Release-based deploys](docs/releases.md):** an example workflow deploys when you
  publish a GitHub release; redeploying an older tag is your rollback.
- **[Set up in one command](docs/cli.md#setting-up-a-project-with-init):** `init` detects the project, picks a
  [preset](docs/presets.md) (Laravel, WordPress, Django, Node.js, PHP, static sites), writes the config file and the CI
  file for your platform, and can create a restricted deploy key and store it as the CI secret.
- **[Checks before you deploy](docs/doctor.md):** `check` and `doctor` verify the settings, the runtime versions, the
  pins and, read-only, the server.
- **[Security first](docs/security.md):**
  - zero npm dependencies,
  - strict host key checking,
  - no shell on the runner,
  - the key is masked in logs and removed after the run,
  - workflow-command injection through logs is blocked,
  - every input is validated against an allowlist.
- **[Tested end to end](docs/development.md):** unit tests, local end-to-end tests with real rsync, and
  integration tests on a real GitHub runner that automatically check the logs for leaks, including a run of the
  GitLab CI template in its own image.

## Usage

The quickest start, in your project's directory: `init` asks only what it cannot find out, reads the server over
your own SSH access and shows every change before making it.

```bash
npx --yes mydevil-deploy@0.1.2 init
```

### GitHub Actions

Without `init`: create a deploy key, verify the server's host key and store both as environment secrets (see
[Quick start](docs/getting-started.md)), then add a workflow:

```yaml
# .github/workflows/deploy.yml
name: deploy

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: production
      url: ${{ steps.deploy.outputs.url }}
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      # No build here: code from npm packages must never run in the job that holds the deploy key.
      # To build first, use a separate job, as in "Example: deploy on GitHub release" below.

      - id: deploy
        uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          source: .
          target: domains/example.com/public_nodejs
          exclude: |
            .github/
            node_modules/
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev
          domain: example.com
```

Deployments are [atomic](docs/atomic.md) by default. The first one into a site that already has files stops and
lists them: add what the server must keep to `exclude`, or set `adopt: true` once (a copy is kept).
With `domain`, the tool checks the website with `devil www list` before uploading, restarts Node.js, Python and
Ruby apps, and requests `https://example.com/` afterwards. For a static/PHP site use
`target: domains/example.com/public_html` (or leave `target` out: `domain` finds it); PHP sites are not restarted.
`npm24` stands for the npm of the Node.js version you chose for the site in the DevilWEB panel
([why](docs/getting-started.md#use-the-npm-of-your-sites-nodejs-version)).

### GitLab CI, Forgejo and Bitbucket

`init --ci gitlab` (or `forgejo`, `bitbucket`) writes the CI file, and the deploy key is a protected CI variable.
The files and how to set them up by hand: [CI platforms](docs/ci.md).

### From your machine

```bash
npx --yes mydevil-deploy@0.1.2 --env production
```

The command-line tool reads `mydevil-deploy.json` and connects with your own SSH setup (agent, `~/.ssh/config`):
see [Command-line tool](docs/cli.md).

The full documentation is in [`docs/`](docs/index.md) and online at **<https://mydevil-deploy.hebda.dev>**.

## Documentation

| Page | What it covers |
|---|---|
| [Quick start](docs/getting-started.md) | deploy key, host key, secrets and your first workflow |
| [MyDevil, SMALL.PL and hostUNO](docs/hosting.md) | the three brands on DevilWEB: servers, fingerprints, what differs |
| [Deploy on GitHub release](docs/releases.md) | build and deploy in separate jobs, release tags, rollback |
| [Atomic deployments](docs/atomic.md) | near zero-downtime releases in `<target>.releases` |
| [Rollback](docs/rollback.md) | make an earlier release live again, from the CLI or a workflow |
| [Database migrations](docs/migrations.md) | migrations with an automatic MySQL/PostgreSQL backup |
| [Inputs](docs/inputs.md) | every input and output, order of steps, limitations |
| [Command-line tool](docs/cli.md) | `npx` deploys from your machine or another CI, with the same validation |
| [Config file](docs/config.md) | one JSON file with environments, a schema for editors, and where each value comes from |
| [Presets](docs/presets.md) | ready settings for Laravel, WordPress, Django, Node.js, PHP and static sites |
| [CI platforms](docs/ci.md) | GitHub Actions, GitLab CI, Forgejo/Gitea Actions and Bitbucket Pipelines |
| [Checks](docs/doctor.md) | `check` and `doctor`: the settings, versions and server before a deployment |
| [Security model](docs/security.md) | what the tool guarantees and how to harden the deploy key |
| [Documentation site](docs/docs-site.md) | how this site is built and deployed with the action itself |
| [Development](docs/development.md) | tests, integration tests and the log-leak check |

## Supporting the project

This project is free and maintained in spare time. If it saves you time, you can help keep it going:

- **Star the repository** — it helps other MyDevil, SMALL.PL and hostUNO users find it.
- **Create your MyDevil.net account through [this referral link](https://www.mydevil.net/pp/50Z9OOPPVA).** You get a 20% discount on your new
  account, and the project receives a commission at no extra cost to you.
- **Report bugs and suggest features** in [Issues](https://github.com/hebda-dev/mydevil-deploy/issues), and tell
  how it went with the **Feedback on 0.x** form. Security issues go through [private reporting](SECURITY.md) instead.
- **Contribute:** pull requests are welcome; [CONTRIBUTING.md](CONTRIBUTING.md) has the rules and how to run the
  tests.
- **Share it** with others who deploy to MyDevil.net, SMALL.PL or hostUNO.

## License

MIT
