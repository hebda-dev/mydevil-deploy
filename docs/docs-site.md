# Documentation site

This documentation is published at **<https://mydevil-deploy.hebda.dev>**. It is built from the Markdown
files in [`docs/`](https://github.com/hebda-dev/mydevil-deploy/tree/main/docs) and deployed to MyDevil.net
by this action itself. Every release is therefore tested the way you use it: a workflow in another
repository, the action pinned to a commit SHA, and a real MyDevil account.

## How it works

```
hebda-dev/mydevil-deploy (this repository)      hebda-dev/mydevil-deploy-docs (deploys the site)
──────────────────────────────────────────      ─────────────────────────────────────────────────
docs/*.md, docs/site.json                        .github/workflows/docs.yml
scripts/build-docs.js  ◄── checked out at the ── uses: hebda-dev/mydevil-deploy@<full-commit-sha>
                           same commit as the       │
                           pinned action            ├─ build:  docs → HTML (no secrets)
                                                    └─ deploy: HTML → MyDevil (strategy: atomic)
```

- **One version.** The build job reads the SHA the deploy step is pinned to and checks out this repository
  at exactly that commit. The site documents the version of the action that deployed it. When Dependabot
  bumps the pin, the docs move with it, so there is no second reference to keep in sync.
- **Docs from `main` on demand.** To publish documentation before the next release, run the workflow by hand
  (*Actions → docs → Run workflow*) with `source: main`. Only the build job uses `main`. It has no secrets, and
  the deploy job still runs the pinned action, so the key never reaches unreviewed code. The footer and
  `version.txt` show the exact commit. The next change of the workflow, such as Dependabot's new pin, brings
  the site back to the pinned version. Other commits in that repository do not rebuild the site.
- **No dependencies.** `scripts/build-docs.js` uses only Node.js built-ins. Markdown is rendered by GitHub's
  own [Markdown API](https://docs.github.com/en/rest/markdown/markdown) the way github.com renders README
  files, and the API also sanitizes the HTML. GitHub alerts (`> [!NOTE]`) would show there as a plain quote
  and footnote links would not work, so the docs use neither. The script adds heading anchors, rewrites
  links between pages to `.html` and points links to other repository files at GitHub. A link to a page that
  is not in [`docs/site.json`](https://github.com/hebda-dev/mydevil-deploy/blob/main/docs/site.json) fails
  the build. `site.json` also groups the pages into the sections of the menu (Getting started, Features,
  Reference, Project), the same for both languages, and every page links to the repository on GitHub.
- **No secrets in the build.** The build job has no environment and only `contents: read`. The deploy job
  gets the key, downloads the built site and runs nothing but this action
  (see [Hardening the deploy key](security.md#hardening-the-deploy-key)).
- **Static pages with a strict CSP.** No external fonts, trackers or third-party code. The only script is the
  site's own `theme.js` for the light/dark switch (`script-src 'self'`, nothing inline), which remembers the
  choice in the browser's `localStorage`. Pages work without JavaScript: the switch is then hidden and the
  site follows the system setting.

## Why a separate repository

The site could be deployed straight from this repository, but the key would then live in the most exposed
place of the project:

| | From this repository | From `mydevil-deploy-docs` |
|---|---|---|
| Which action code gets the key | whatever was just merged to `main` (`uses: ./`) | only a commit you pinned on purpose (`uses: …@<sha>`) |
| Pull requests from forks | run CI in this repository | the repository has no outside contributors |
| A compromised maintainer token or merged malicious PR | reaches the key on the next push | needs a second step: a reviewed SHA bump |
| Tests the action like a user does | no | yes: an external `uses:`, as in the [examples](getting-started.md#4-workflow) |

## Server setup (once)

On the MyDevil account (replace `sX`, `login` and the IP address with yours):

1. **Add the domain.**
   ```bash
   devil www add mydevil-deploy.hebda.dev php
   ```
   The `php` type also serves plain static files. If DNS for `hebda.dev` is not managed by MyDevil, add an
   `A` record pointing to the account's IP address (shown by `devil vhost list public`).
2. **Enable HTTPS.** `.dev` domains are HSTS-preloaded, so browsers refuse plain HTTP: the site is unreachable
   without a certificate.
   ```bash
   devil ssl www add <IP> le le mydevil-deploy.hebda.dev
   ```
3. **Add a dedicated deploy key** (only for this site, with an expiry date):
   ```
   restrict,expiry-time="20270301" ssh-ed25519 AAAA... deploy-mydevil-deploy.hebda.dev
   ```

The site is served from `~/domains/mydevil-deploy.hebda.dev/public_html`. Atomic deployments keep the
previous versions in `public_html.releases`.

## Repository setup (once)

1. Create the repository **`hebda-dev/mydevil-deploy-docs`** (private is fine). The action repository must be
   **public**: `GITHUB_TOKEN` of one repository cannot check out another private repository.
2. *Settings → Environments → New environment* **`docs`**:
   - *Deployment branches and tags*: only `main`;
   - environment secrets `MYDEVIL_SSH_KEY`, `MYDEVIL_KNOWN_HOSTS` and `MYDEVIL_USER`
     (see [Quick start](getting-started.md));
   - environment variable `MYDEVIL_HOST` = `sX.mydevil.net`.
3. Add `.github/workflows/docs.yml` (below) and `.github/dependabot.yml` with the `github-actions` ecosystem.
   Dependabot's pull request with a new SHA of this action is then your "publish the new docs" button, and
   a manual run with `source: main` publishes the docs of `main` in between.

## Workflow

```yaml
# .github/workflows/docs.yml in hebda-dev/mydevil-deploy-docs
name: docs

on:
  # Only a change of this workflow (such as Dependabot's new SHA of the action) rebuilds the site, so that other
  # commits here do not replace a site built from main with the pinned version.
  push:
    branches: [main]
    paths: [.github/workflows/docs.yml]
  workflow_dispatch:
    inputs:
      source:
        description: Build the docs from the commit of the pinned action, or from the current main
        type: choice
        options: [pinned, main]
        default: pinned

permissions:
  contents: read

concurrency:
  group: docs-production
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      # By default the docs are built from the same commit as the action that deploys them.
      - name: Find the pinned action version
        id: pin
        run: |
          set -euo pipefail
          shas=$(grep -oE 'hebda-dev/mydevil-deploy@[0-9a-f]{40}' .github/workflows/docs.yml | sort -u)
          if [ "$(printf '%s\n' "$shas" | grep -c .)" -ne 1 ]; then
            echo "::error::Pin hebda-dev/mydevil-deploy to exactly one commit SHA in this workflow"
            exit 1
          fi
          echo "sha=${shas#*@}" >> "$GITHUB_OUTPUT"

      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          repository: hebda-dev/mydevil-deploy
          ref: ${{ inputs.source == 'main' && 'main' || steps.pin.outputs.sha }}
          path: action-src
          persist-credentials: false

      # The exact commit the site is built from: shown in the footer and in version.txt.
      - name: Source commit
        id: source
        run: |
          set -euo pipefail
          sha=$(git -C action-src rev-parse HEAD)
          echo "sha=$sha" >> "$GITHUB_OUTPUT"
          echo "Docs built from hebda-dev/mydevil-deploy@$sha (${INPUT_SOURCE:-pinned}); deployed with the pinned action ${PINNED}" >> "$GITHUB_STEP_SUMMARY"
        env:
          INPUT_SOURCE: ${{ inputs.source }}
          PINNED: ${{ steps.pin.outputs.sha }}

      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 26

      - name: Build
        env:
          GITHUB_TOKEN: ${{ github.token }}
          SOURCE_SHA: ${{ steps.source.outputs.sha }}
        run: |
          node action-src/scripts/build-docs.js --docs action-src/docs --out "$RUNNER_TEMP/site"
          tar -cf "$RUNNER_TEMP/site.tar" -C "$RUNNER_TEMP/site" .

      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: site
          path: ${{ runner.temp }}/site.tar
          retention-days: 1
          if-no-files-found: error

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment: docs
    timeout-minutes: 10
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: site
          path: ${{ runner.temp }}

      - name: Unpack
        run: mkdir site && tar -xf "$RUNNER_TEMP/site.tar" -C site --no-same-owner

      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: ${{ vars.MYDEVIL_HOST }}
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          source: site
          target: domains/mydevil-deploy.hebda.dev/public_html
          strategy: atomic
          health_url: https://mydevil-deploy.hebda.dev/
```

After a deployment, `https://mydevil-deploy.hebda.dev/version.txt` shows the commit the site was built from.

## Building locally

```bash
GITHUB_TOKEN=$(gh auth token) node scripts/build-docs.js --out /tmp/mydevil-deploy-site
```

Then open `/tmp/mydevil-deploy-site/index.html` in a browser. Without a token the build still works,
within GitHub's limit of 60 anonymous API requests per hour.
