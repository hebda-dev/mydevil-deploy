// Every script the tool runs on the server (FreeBSD sh) is generated here for a set of configurations and
// checked with `dash -n` (syntax of a strict POSIX shell) and `shellcheck -s sh -S warning`. Locally a missing tool only
// skips its check; CI sets REQUIRE_SHELL_LINT=1, so there a missing tool is a failure.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  atomicPaths,
  releasesPrepareScript,
  legacyCheckScript,
  atomicCarryOverScript,
  atomicPreserveScript,
  releasesSwapScript,
  sharedLinkScript,
  releasesListScript,
  markFailedScript,
} from '../src/remote/atomic.js';
import { dbBackupScript } from '../src/remote/db.js';
import { binariesScript, sizeScript, freeSpaceScript } from '../src/remote/doctor.js';
import { appendAuthorizedKeyScript, sharedEnvScript, homeScript, deployKeysScript } from '../src/remote/init.js';
import { lockAcquireScript, lockReleaseScript, lockForceReleaseScript, lockStatusScript, markerScript, adoptionCheckScript, adoptScript } from '../src/remote/guard.js';

const REQUIRED = process.env.REQUIRE_SHELL_LINT === '1';

/** The POSIX script inside `sh -c '…'`. */
function inner(wrapped) {
  const m = /^sh -c '([^']*)'$/.exec(wrapped);
  assert.ok(m, `not a wrapped remote script: ${wrapped}`);
  return m[1];
}

function scripts() {
  /** @type {Record<string, string>} */
  const out = {};
  const targets = {
    relative: 'domains/example.com/public_html/',
    absolute: '/usr/home/login/domains/example.com/public_nodejs/',
  };
  for (const [name, target] of Object.entries(targets)) {
    const base = atomicPaths(target);
    const paths = { ...base, next: `${base.releases}/20261201-101500-ab12` };
    out[`releases-prepare-${name}`] = releasesPrepareScript({ ...paths, keep: 2 });
    out[`releases-swap-${name}`] = releasesSwapScript({ ...paths, id: '20261201-101500-ab12' });
    out[`legacy-check-${name}`] = legacyCheckScript(paths);
    out[`releases-list-${name}`] = releasesListScript(paths);
    out[`mark-failed-${name}`] = markFailedScript({ dir: paths.next });
    out[`shared-link-${name}`] = /** @type {string} */ (sharedLinkScript({ ...paths, shared: ['storage/', '.env', 'public/uploads/', 'logs/app.log'] }));
    out[`atomic-carry-over-${name}`] = atomicCarryOverScript({
      ...paths,
      skip: ['storage', 'public/uploads'],
      excludes: ['.git', '.github/', 'uploads/', '*.log', 'node_modules/', 'public/[a-z]*'],
    });
    const live = target.replace(/\/$/, '');
    out[`lock-acquire-${name}`] = lockAcquireScript({ live, token: '0123abcd', owner: 'github-actions o/r run 42', since: '2026-12-01T10:00:00.000Z' });
    out[`lock-release-${name}`] = lockReleaseScript({ live, token: '0123abcd' });
    out[`lock-force-release-${name}`] = lockForceReleaseScript({ live });
    out[`lock-status-${name}`] = lockStatusScript({ live });
    out[`marker-${name}`] = markerScript({ dir: paths.next, release: { id: '20261201-100000-ab12', strategy: 'atomic', commit: 'abc123' } });
    out[`marker-pending-${name}`] = markerScript({ dir: paths.next, release: { id: '20261201-100000-ab12' }, pending: true });
    out[`adoption-check-${name}`] = adoptionCheckScript({ live });
    out[`adopt-${name}`] = adoptScript({ live });
    out[`doctor-size-${name}`] = sizeScript({ dir: live });
    out[`init-shared-env-${name}`] = sharedEnvScript({ live });
    out[`atomic-preserve-${name}`] = /** @type {string} */ (
      atomicPreserveScript({ ...paths, preserve: ['.env', 'storage/app', 'config/local.json'] })
    );
  }
  for (const engine of ['mysql', 'postgresql']) {
    const { script } = dbBackupScript({
      engine,
      host: `${engine === 'mysql' ? 'mysql' : 'pgsql'}1.mydevil.net`,
      user: 'm1234_app',
      db: 'm1234_app',
      dir: 'mydevil-deploy-backups',
      keep: 10,
      timestamp: '20261201-120000000Z',
    });
    out[`db-backup-${engine}`] = script;
  }
  out['doctor-binaries'] = binariesScript({ dir: '/usr/local/bin', names: ['node24', 'npm24', 'php84', 'composer', 'python3.13', 'pip'] });
  out['doctor-free-space'] = freeSpaceScript();
  out['init-authorized-key'] = appendAuthorizedKeyScript();
  out['init-home'] = homeScript();
  out['doctor-deploy-keys'] = deployKeysScript();
  return out;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdv-remote-scripts-'));
const files = Object.entries(scripts()).map(([name, wrapped]) => {
  const file = path.join(dir, `${name}.sh`);
  fs.writeFileSync(file, `#!/bin/sh\n${inner(wrapped).replace(/; /g, ';\n')}\n`);
  return file;
});
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const have = (cmd) => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).error === undefined;

test('remote scripts: generated for every configuration', () => {
  assert.equal(files.length, 43);
});

test('remote scripts: valid POSIX sh syntax (dash -n)', (t) => {
  if (!have('dash') && !fs.existsSync('/bin/dash')) {
    if (REQUIRED) assert.fail('dash is required (REQUIRE_SHELL_LINT=1)');
    return t.skip('dash not installed');
  }
  for (const file of files) {
    const r = spawnSync('dash', ['-n', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${path.basename(file)}: ${r.stderr}`);
  }
});

test('remote scripts: shellcheck -s sh finds no warnings', (t) => {
  if (!have('shellcheck')) {
    if (REQUIRED) assert.fail('shellcheck is required (REQUIRE_SHELL_LINT=1)');
    return t.skip('shellcheck not installed');
  }
  try {
    // Warnings and errors only: style notes (e.g. SC2012 on the "ls -1t | tail" retention) are not defects here.
    // SC2088 is excluded because "~/.my.cnf" in an error message is text for the user, not a path to expand.
    execFileSync('shellcheck', ['-s', 'sh', '-S', 'warning', '-e', 'SC2088', '-f', 'gcc', ...files], { encoding: 'utf8' });
  } catch (e) {
    assert.fail(`shellcheck:\n${String(e.stdout).replaceAll(dir + path.sep, '')}`);
  }
});
