# Contributing

Thanks for helping. mydevil-deploy handles people's SSH private keys and deploys to their production sites, so
**security comes before convenience** in every trade-off; the rules below follow from that. Issues and pull requests
can be written in English or Polish.

- **A bug or an idea:** open an issue from one of the templates. Before 1.0, the
  [Feedback on 0.x](https://github.com/hebda-dev/mydevil-deploy/issues/new?template=feedback.yml) form is the most
  useful thing you can send.
- **A security problem:** never in a public issue; see [SECURITY.md](SECURITY.md).
- **A larger change:** open an issue first, so we can agree on the approach before you write the code.

## Running the tests

You need Node.js 22.12 or newer, `rsync` and `git`.

```bash
npm test                                    # unit tests and local end-to-end tests (real rsync, a fake ssh, no network)
npm ci && npm run typecheck                 # type checks (installs the two devDependencies)
node --test test/lib.test.js                # a single test file
MDD_PROPERTY_SEED=123 node --test test/property.test.js   # repeat a property test run by its seed
```

The integration tests (`.github/workflows/integration.yml`) run only in CI, against a throwaway SSH server; you do
not need to run them locally. Nothing here connects to a real MyDevil server.

## Rules for code

- **No runtime npm dependencies.** Node.js built-in modules only; the only devDependencies are `typescript` and
  `@types/node`, pinned exactly. `test/deps.test.js` checks it.
- **No build step, ESM, types in JSDoc.** `action.yml` runs `src/main.js` directly; new and changed modules start
  with `// @ts-check`; no `.ts` files. Code must run on Node.js 22.12+ and on the action's `node24`.
- **Errors carry codes.** Throw `new MddError('MDD-xxx', message)` (`src/errors.js`), never `new Error()`. A new
  code goes into the catalog and into `docs/errors.md` and `docs/pl/errors.md`; a published code never changes its
  meaning.
- **Settings are defined once,** in `src/settings.js` (action input, CLI option, `--help`, summaries); then
  `action.yml`, `docs/inputs.md`, `docs/cli.md` and their Polish versions. `test/settings.test.js` fails until they
  agree, and `--help` is compared with `test/fixtures/cli-help.txt`.
- **Nothing untrusted reaches a shell.** Programs run through `spawn` without a shell; values in scripts that run on
  the server pass a validator and `assertSafeRemotePath` / `remoteSh`; text read from the server is treated as
  untrusted too. See [Architecture](docs/architecture.md) and the [trust boundaries](docs/security.md#trust-boundaries).
- **Secrets never reach a log.** Keys only in `0600` files in a `0700` directory, removed also on cancellation;
  nothing that could be read as a workflow command (`::…::`) is echoed.
- **Remote commands run on FreeBSD** (bash login shell, OpenSSH 9.9): POSIX `sh` and BSD-compatible flags; pin
  runtime versions by absolute path (`/usr/local/bin/node24`), since the default `node` there is old.
- **New behavior needs tests,** preferably in the local end-to-end harness (`test/e2e.test.js`, `test/cli.test.js`),
  which uses real rsync with a substituted ssh, rather than mocks.
- **GitHub Actions are pinned** to a full commit SHA with a `# vX.Y.Z` comment, never to a tag.
  `test/readme-pins.test.js` checks that the READMEs and docs show the same SHAs as the workflows.

## Rules for documentation

- **Two languages:** `README.md` ↔ `README.pl.md`, `docs/*.md` ↔ `docs/pl/*.md`. A change to one needs the same
  change in the other, in the same commit. The Polish docs are natural Polish, not a word-for-word translation.
- Every page is listed in a section of `docs/site.json` (the sections are the site's menu), with the same
  sections and pages for both languages; `test/docs.test.js` checks that, and links and anchors.
- `CHANGELOG.md` and `SECURITY.md` are in English only. Before 1.0, a change of a setting name, a default, the
  order of the steps, an error code, the config file schema or the `--json` output goes under **Breaking**.

## Nothing private

This repository is public. Never commit a real MyDevil login, server number, domain, uid, or server output that is
not anonymized: use `login`, `s1.mydevil.net` (or `sX`) and `example.com`.
