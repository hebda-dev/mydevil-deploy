# CLAUDE.md

Unofficial GitHub Action (and a `mydevil-deploy` CLI) that deploys to MyDevil.net via rsync over SSH.
It handles users' SSH private keys, so security beats convenience in every trade-off.

## Commands

```bash
npm test                                    # unit + local end-to-end (real rsync, fake local "ssh", no network)
npm ci && npm run typecheck                 # type checks of files with // @ts-check (needs the devDependencies)
node --test test/lib.test.js                # a single test file
node scripts/build-docs.js --out /tmp/site  # docs site build; needs GITHUB_TOKEN (GitHub Markdown API)
```

Integration tests (`.github/workflows/integration.yml`) run only in CI. Don't try to reproduce them locally.

## Hard rules

- **Zero runtime npm dependencies.** Node.js built-ins only; `src/workflow.js` replaces `@actions/core`.
  The only devDependencies are `typescript` and `@types/node` (types of the oldest supported Node.js line),
  pinned exactly, with `package-lock.json` and `ignore-scripts=true`. `test/deps.test.js` fails otherwise.
- **Errors carry codes.** Throw `new MddError('MDD-xxx', message)` (`src/errors.js`), never `new Error()`. A new
  code goes into the catalog and into `docs/errors.md` / `docs/pl/errors.md`; a published code never changes
  its meaning. `test/errors.test.js` checks all of it.
- **Types in JSDoc.** New and changed modules start with `// @ts-check`; no `.ts` files.
- **No build step.** `action.yml` runs `src/main.js` (with `src/post.js` as the post step) directly on `node24`.
  Code must run on Node 22.12+ (`engines`, the CLI) and on the action's `node24`. CI tests on Node 22, 24 and 26.
- **ESM** (`"type": "module"`).
- **Module map and trust boundaries** are in `docs/architecture.md`; keep it in sync when moving code.
- **Pin GitHub Actions to a full commit SHA** with a `# vX.Y.Z` comment, never to a tag.
  `test/readme-pins.test.js` checks that the SHAs in the READMEs and `docs/` examples match the workflows.
- **Never let secrets reach logs.** Mask generated keys line by line (`::add-mask::`) before use. Never echo
  user-controlled text that could be read as a workflow command (`::…::`). Clean up temporary keys,
  including on cancellation.
- **Remote commands run on FreeBSD 14 (bash login shell, OpenSSH 9.9).** Use POSIX `sh` and BSD-compatible
  tool flags. The default `node` there is old, so pin versions by absolute path.
  The verified server facts are in `design/mydevil-server-tests.md` of the private repository
  `hebda-dev/mydevil-deploy-docs` (checked out next to this one, in `../mydevil-deploy-docs`).

## Documentation

- Bilingual: `README.md` ↔ `README.pl.md`, `docs/*.md` ↔ `docs/pl/*.md`. A change to one language needs
  the same change in the other, in the same commit. Polish docs are natural Polish, not word-for-word.
- Every page must be listed in a section of `docs/site.json` (the site's menu), with the same sections and
  pages for both languages.
- `test/docs.test.js` checks relative links and anchors. Run `npm test` after doc edits.
- Docs are user-facing and published at https://mydevil-deploy.hebda.dev (see `docs/docs-site.md`).
- Design drafts (server agent, forced-command guard) live only in the private `hebda-dev/mydevil-deploy-docs`.
  Never copy them back here, and never describe anything they plan as existing behavior.

## Privacy

This repository is public. Never commit the maintainer's MyDevil login, server number (`sX`), real domains
(use `example.com`), uid or any server output that has not been anonymized.

## Working agreements

- Don't connect to a real MyDevil server or run `verify-server.sh` (in the private docs repository) without
  asking first. It changes the account with `--cron-test`, `--ssh-test` or `--web-test`. Prepare the command
  for the user instead.
- New behavior needs tests. Prefer the local e2e harness in `test/e2e.test.js` / `test/cli.test.js`,
  which uses real rsync with a substituted ssh, over mocks.
- Every setting is defined once in `src/settings.js` (action input, CLI option, `--help` text, summaries).
  Change it there first, then `action.yml`, `docs/inputs.md`, `docs/cli.md` and their Polish versions;
  `test/settings.test.js` fails until they agree. `--help` is compared with `test/fixtures/cli-help.txt`.
