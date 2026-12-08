# Quick start

You need an account on MyDevil.net, SMALL.PL or hostUNO with SSH access ([how they differ](hosting.md)). Don't have one yet? [Create an account on MyDevil.net with a 20% discount](https://www.mydevil.net/pp/50Z9OOPPVA),
or run `init` and type `new` at the account question: it shows where to create an account on MyDevil, SMALL.PL or
hostUNO, with and without a referral code ([details](cli.md#no-account-yet)).

## The quick way: `init`

1. **Trust the server once.** Connect with `ssh login@s1.mydevil.net` from a network you trust and compare the
   host key fingerprint with the one your hosting publishes ([Fingerprint pages](hosting.md)). `init` copies the key
   you trusted into the config file; it never fetches one itself.
2. **Run `init` in your project** (with [`gh`](https://cli.github.com/) or
   [`glab`](https://gitlab.com/gitlab-org/cli) logged in, it can store the deploy key as a CI secret for you):

   ```bash
   npx --yes mydevil-deploy@0.1.2 init
   ```

   It detects the project, asks for your account, environments and websites, reads the server (only reads),
   and shows what it will do. After your yes it writes `mydevil-deploy.json` and the CI workflow, makes a deploy
   key that only this project's CI holds (`restrict`, valid for 90 days), adds it to `~/.ssh/authorized_keys`,
   prepares shared paths (a private `.env`, `php_openbasedir` for PHP), and ends with [`doctor`](doctor.md).
3. **Commit and push** the files it lists. The push deploys.

The details are in [Setting up a project with `init`](cli.md#setting-up-a-project-with-init) and
[CI platforms](ci.md). The rest of this page does the same by hand, which helps to understand what `init` does
or to set up a CI that `init` does not know.

## By hand

## 1. A deploy-only SSH key

```bash
ssh-keygen -t ed25519 -N "" -C "github-deploy" -f mydevil_deploy
```

Add the contents of `mydevil_deploy.pub` to `~/.ssh/authorized_keys` on the server
(or via the DevilWEB panel). Restricting the key in `authorized_keys` is recommended:

```
restrict,expiry-time="20270301" ssh-ed25519 AAAA... github-deploy
```

`restrict` disables port forwarding, agent forwarding, X11 and PTY allocation — rsync and commands still work.
`expiry-time` makes the key stop working on that date, so a forgotten or leaked key does not stay valid forever
(see [Hardening the deploy key](security.md#hardening-the-deploy-key)).

## 2. Server host key (known_hosts)

```bash
ssh-keyscan -t ed25519 s1.mydevil.net
```

**Compare the fingerprint** (`ssh-keygen -lf <(ssh-keyscan -t ed25519 s1.mydevil.net)`) with the
one you see on your first manual login from a trusted network, or with the Fingerprint page of your hosting
([links](hosting.md)).
The action **never** runs `ssh-keyscan` itself and always enforces `StrictHostKeyChecking=yes` —
this protects against man-in-the-middle attacks.

## 3. Environment secrets

Settings → Environments → `production` → add them as **environment secrets** (not repository secrets),
with the protection rules from [Hardening the deploy key](security.md#hardening-the-deploy-key):

| Secret                  | Value                                 |
|-------------------------|---------------------------------------|
| `MYDEVIL_SSH_KEY`       | contents of the `mydevil_deploy` file |
| `MYDEVIL_KNOWN_HOSTS`   | the line from `ssh-keyscan`           |
| `MYDEVIL_USER`          | the login of your hosting account     |

The names are the same on SMALL.PL and hostUNO ([names that say MyDevil](hosting.md#names-that-say-mydevil)).

## 4. Workflow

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

Deployments are [atomic](atomic.md) by default. The first one into a site that already has files stops and
lists them: add what the server must keep to `exclude`, or set `adopt: true` once (a copy is kept).
With `domain`, the tool checks the website with `devil www list` before uploading, restarts Node.js, Python and
Ruby apps, and requests `https://example.com/` afterwards. For a static/PHP site use
`target: domains/example.com/public_html` (or leave `target` out: `domain` finds it); PHP sites are not restarted.

### Use the npm of your site's Node.js version

A plain `npm` or `npx` in a command run over SSH belongs to the server's default Node.js (22 on MyDevil),
whatever version you chose for the site in the panel. Call `/usr/local/bin/npmNN` or `/usr/local/bin/npxNN`
with the site's version instead, e.g. `npm24` for Node.js 24. It puts that Node.js first on `PATH`, so
install scripts and native modules (`bcrypt`, `sharp`, `better-sqlite3`, …) are built for the version that
runs the app. With the default `npm` they would be built for Node.js 22 and could crash the app on start.
