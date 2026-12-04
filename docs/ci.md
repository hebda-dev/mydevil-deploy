# CI platforms

[`init`](cli.md#setting-up-a-project-with-init) writes a CI file for the platform of your repository. Every file
reads its settings from `mydevil-deploy.json`, so the only secret is the private deploy key, and every action and
image in it is pinned to a commit or a digest.

| Platform | File | Deploy key | Status |
|---|---|---|---|
| GitHub Actions | `.github/workflows/deploy-<env>.yml` | environment secret `MYDEVIL_SSH_KEY` | tested |
| GitLab CI | `.gitlab-ci.yml` | protected File variable `MYDEVIL_SSH_KEY_FILE` | tested |
| Forgejo / Gitea Actions (Codeberg) | `.forgejo/workflows/deploy-<env>.yml` | secret `MYDEVIL_SSH_KEY` | not yet verified in CI |
| Bitbucket Pipelines | `bitbucket-pipelines.yml` | secured deployment variable `MYDEVIL_SSH_KEY_B64` | not yet verified in CI |

With `gh` or `glab` logged in, `init` makes the deploy key and stores it as the secret itself. The first
environment deploys on every push to the default branch; the others run by hand. Pin the server's host
key in the config file (`known_hosts`, see [Getting started](getting-started.md)), so that CI connects only to
your server, and run [`doctor`](doctor.md) once before the first deployment.

## GitHub Actions

One workflow per environment. When the project has a build script (e.g. Vite), a `build` job installs and builds
without any secret and hands the result to the `deploy` job as an artifact; the `deploy` job runs only this action,
with the key as a secret of the GitHub environment. The action is pinned to the commit of the release `init` came
from: `hebda-dev/mydevil-deploy@<sha> # v0.1.1`.

Put the key into the environment, not the repository (Settings → Environments → `production` → Add secret), and
limit the environment to the default branch, so a pull request can never deploy.

## GitLab CI

`.gitlab-ci.yml` includes [`ci/gitlab.yml`](https://github.com/hebda-dev/mydevil-deploy/blob/main/ci/gitlab.yml)
from this repository at the release's commit and extends its `.mydevil-deploy` job once per environment:

```yaml
include:
  - remote: https://raw.githubusercontent.com/hebda-dev/mydevil-deploy/<full-commit-sha>/ci/gitlab.yml

deploy-production:
  extends: .mydevil-deploy
  variables:
    MYDEVIL_DEPLOY_VERSION: "0.1.1"
    MYDEVIL_ENV: production
  environment:
    name: production
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
```

The job runs the CLI from npm (the exact version) in a `node:24-alpine` image pinned by digest, one deployment
per environment at a time (`resource_group`). GitLab cannot mask a multi-line value, so the key is a **File**
variable: Settings → CI/CD → Variables → Add variable, type *File*, key `MYDEVIL_SSH_KEY_FILE`, *Protect variable*
on, *Expand variable reference* off, environment scope `production` (`init` sets it the same way with `glab`). The job hands it to the CLI as `MYDEVIL_SSH_KEY` for that one command; the CLI
writes it to a private temporary file and ignores `~/.ssh/config`, as the action does. Protect the default branch
(GitLab does that for a new project), so only protected pipelines see the key. `doctor` warns when the include
names a tag or a branch instead of a commit.

## Forgejo and Gitea Actions

The same workflow as on GitHub, with the actions addressed by full URL (`https://github.com/...@<sha>`) and the
jobs in a pinned `node:24-alpine` container. It needs Forgejo runner 9.1 or newer (for `node24`); set `runs-on`
to the label of your runner. This file is not yet verified in CI: check its first run.

## Bitbucket Pipelines

A build step (if there is a build script), then a deployment step per environment that runs the CLI from npm in
a pinned `node:24-alpine` image. Bitbucket masks only single-line values, so store the key base64-encoded as a
secured deployment variable `MYDEVIL_SSH_KEY_B64`:

```bash
base64 -w0 < deploy_key
```

(`base64 < deploy_key | tr -d '\n'` on macOS). The step decodes it for the one command. This file is not yet
verified in CI: check its first run.
