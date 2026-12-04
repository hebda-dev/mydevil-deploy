# Development

```bash
npm test     # = node --test 'test/*.test.js'
```

`npm test` needs no `npm install`. Type checks need the two devDependencies (`typescript` and
`@types/node`, nothing else is allowed):

```bash
npm ci && npm run typecheck
```

They check every file that starts with `// @ts-check`; the types are written in JSDoc, so there is no build
step and the code that runs is the code in `src/`. `.npmrc` turns off install scripts, the lockfile pins
each package with an integrity hash, and `test/deps.test.js` fails if anything else is added.

The module map and the trust boundaries are described in [Architecture](architecture.md).

The tests come in three layers:

| Layer | Where | What it covers |
|-------|-------|----------------|
| **Unit** | `test/lib.test.js`, `test/log-scan.test.js`, `test/readme-pins.test.js`, `test/docs.test.js`, `test/action-yml.test.js`, `test/package.test.js`, `test/deps.test.js`, `test/settings.test.js`, `test/errors.test.js`, `test/remote-scripts.test.js`, `test/steps.test.js`, `test/devil.test.js`, `test/config.test.js` | validation, argument and remote-script building, key parsing, the log scanner, SHA pins in the README and docs examples, links and anchors between docs pages, the docs site builder, the syntax of `action.yml`, the npm package metadata and file list, the allowed devDependencies, agreement of `action.yml`, `--help` and the docs with the settings registry, error codes and their docs, `dash -n` and `shellcheck` on every script sent to the server, the step engine, parsing `devil www list`, defaults that depend on `domain`; end to end also the lock, `unlock --force`, the adoption guard and the release marker |
| **Local end-to-end** | `test/e2e.test.js`, `test/cli.test.js`, `test/init.test.js` (`npm test`) | the real `rsync` with a substituted local "ssh" (no network): syncing, `exclude`, `delete`, `dry_run`, the steps and their order, commands before and after activation, restart, cancellation, key cleanup, malicious inputs, atomic mode, health check, renamed settings, database backups and migrations, the upload guard, dry runs, outputs and the job summary; for the [CLI](cli.md): options and the config file, local and CI SSH modes, temporary key cleanup, the `init` wizard, `--json`, `releases` and `rollback` |
| **Integration** | `.github/workflows/integration.yml` (CI only) | the action itself (`uses: ./`) on a real GitHub runner against a throwaway OpenSSH server on `127.0.0.1` with an ephemeral key, followed by a log-safety check; and the job of the GitLab template (`ci/gitlab.yml`) in its pinned image, with the key as a file and the CLI from `npm pack` |

The integration workflow uses no secrets, so it also runs for pull requests from forks. Its first job
deploys in default and atomic mode (with a database backup and migrations, using fake `devil` and
`mysqldump` on the "server") and confirms that a wrong host key is rejected. It also deliberately feeds
workflow commands to the runner, through a file name and through remote command output.
A second job, `verify-logs`, then downloads that job's **log and annotations through the GitHub API** and fails if:

- any line of the private key appears in the log — it compares SHA-256 hashes, so the key itself never
  leaves the job that created it,
- a private key header (`-----BEGIN … PRIVATE KEY-----`) appears unmasked,
- an injected workflow command was executed (became an annotation) instead of being printed as text,
- the injected text or a canary is missing — which would mean the check scanned the wrong log and proved nothing.

`verify-logs` prints only PASS/FAIL and counts, never log content. It sends the API token only to the
GitHub API; the log download redirect is followed without it.

> **Lesson for your own workflows:** the runner prints the `with:` inputs of every step. Secrets
> (`${{ secrets.* }}`) are masked automatically, but values from step outputs or variables are not. If you
> ever generate a key inside a job, register it with `::add-mask::` (line by line) *before* passing it on,
> as `test/integration/start-sshd.sh` does.

Runner requirements: Linux/macOS with `ssh` and `rsync` (available on `ubuntu-latest`). Windows is not supported.

CI runs the tests on Node.js 22, 24 and 26, and on FreeBSD 14 in a VM (`.github/workflows/freebsd.yml`), the
system MyDevil servers run; the action itself runs on the runner's Node.js 24 runtime. The Node.js 26 job also
measures coverage of `src/` and `bin/` and fails below 95% of lines, 85% of branches or 95% of functions. Dependabot keeps the SHA-pinned actions in the
workflows up to date; there are no npm packages to update. Dependabot cannot edit Markdown, so
`test/readme-pins.test.js` fails a Dependabot pull request until the examples in the READMEs and in `docs/` use the new SHA —
update them in the same pull request.

## Releasing

Before a release, check the changes since the last one against this list (the M4 review used it first):

- No text from the user, a file or the server reaches a remote script without a validator and
  `assertSafeRemotePath` / `remoteSh`; `npm test` runs the property tests (`test/property.test.js`) on them.
- Every program runs through `spawn` without a shell. `ssh` and `rsync` get `childEnv` (no `INPUT_*`, no
  `MYDEVIL_*`), also when the lock is released on cancellation; the local tools of `init` (`git`, `gh`) get no
  `MYDEVIL_*`.
- Keys exist only in `0600` files in a `0700` directory, removed also on cancellation; never in arguments or
  in the log.
- In the action, the output of programs (stdout and stderr) is inside `::stop-commands::`, and nothing else
  printed can start a line with `::`: text read back from the server (markers, a lock owner, file names) goes into
  messages only through `printable`. The job summary escapes every value. Workflow commands go only to a stream
  the runner reads (`::add-mask::` carries the secret itself): stdout in the action, stderr with the CLI's `--json`.
- New workflows pin actions to a full SHA, set minimal `permissions`, never use `pull_request_target`, and give
  secrets only to jobs that run no outside code.

1. Set `version` in `package.json` and the `npx --yes mydevil-deploy@…` examples in the docs to the new version
   (`test/package.test.js` checks they match), give its section in `CHANGELOG.md` the release date instead of
   `Unreleased`, and wait for green CI on `main`.
2. Publish a GitHub release with the tag `v<version>` on that commit. For the
   [GitHub Marketplace](https://github.com/marketplace?type=actions), tick "Publish this Action to the
   GitHub Marketplace" in the release form. The release notes are the version's section of `CHANGELOG.md`.
3. The release starts `.github/workflows/publish.yml`. In the `npm` environment it checks that the tag
   matches `package.json`, runs the tests and publishes the CLI to npm with
   [trusted publishing](https://docs.npmjs.com/trusted-publishers): an OIDC token instead of a stored npm
   token, and an automatic provenance statement. The package settings on npmjs.com name this repository,
   `publish.yml` and the `npm` environment as the only trusted publisher, and disallow tokens.
   The first version on npm (`0.1.1`) is the one exception: npm cannot name a trusted publisher for a package that does
   not exist yet, so it was published from the same workflow with a granular npm token valid for one day (the
   `NPM_TOKEN` secret of the `npm` environment) and `--provenance`. The secret and the token were deleted right
   after, and the trusted publisher was set up.

Before 1.0, a release that changes a setting name, a default value, the order of the steps, an error code, the
config file schema or the `--json` output raises the minor version (`0.1.x` → `0.2.0`) and lists every such change
under **Breaking** in `CHANGELOG.md`; a renamed setting goes into `RENAMED` (`src/settings.js`), so the old name
fails with MDD-122. Patch releases change no contract. A published preset version never changes.

Users pin the action to the release commit's full SHA with a `# v<version>` comment, which lets Dependabot
propose updates. A released tag is never moved.
