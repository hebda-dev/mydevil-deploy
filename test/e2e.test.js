// Network-free end-to-end test: "ssh" is replaced with a script that runs the remote command locally
// (with $HOME set to the "server" directory), so the real rsync actually syncs files.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { SETTINGS } from '../src/settings.js';

const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.js');
// The runner passes every input that has a default, set or not: so do the tests, or a check that only fails
// with a default value (e.g. keep_releases with strategy sync) would pass here and break every real run.
const INPUT_DEFAULTS = Object.fromEntries(
  SETTINGS.filter((s) => s.action.default !== '').map((s) => [`INPUT_${s.name.toUpperCase()}`, s.action.default]),
);
const POST = path.join(import.meta.dirname, '..', 'src', 'post.js');
// Synthetic unencrypted OpenSSH key (magic + "none" cipher + a recognisable marker).
const FAKE_KEY_BODY = Buffer.concat([
  Buffer.from('openssh-key-v1\0', 'latin1'),
  Buffer.from([0, 0, 0, 4]),
  Buffer.from('none', 'latin1'),
  Buffer.from('FAKE-KEY-MATERIAL-FOR-TESTS', 'latin1'),
]).toString('base64');
const FAKE_KEY = `-----BEGIN OPENSSH PRIVATE KEY-----\n${FAKE_KEY_BODY}\n-----END OPENSSH PRIVATE KEY-----`;

const hasRsync = spawnSync('rsync', ['--version']).status === 0;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
  const dirs = {};
  for (const d of ['ws', 'remote', 'temp', 'bin']) {
    dirs[d] = path.join(root, d);
    fs.mkdirSync(dirs[d]);
  }
  // Fake ssh: skips options, checks strict known_hosts is enforced, runs the command in "remote".
  const log = path.join(root, 'ssh.log');
  fs.writeFileSync(
    path.join(dirs.bin, 'ssh'),
    `#!/bin/sh
echo "$@" >> '${log}'
case "$*" in *StrictHostKeyChecking=yes*) ;; *) echo "missing StrictHostKeyChecking" >&2; exit 99;; esac
while [ $# -gt 0 ]; do
  case "$1" in
    -F|-i|-p|-o|-l) shift 2 ;;
    -T|--) shift ;;
    *) break ;;
  esac
done
shift # user@host
# The runtimes of MyDevil (/usr/local/bin/npm24, php84…) are the recording stubs next to this script.
cd '${dirs.remote}' && HOME='${dirs.remote}' exec sh -c "$(printf '%s' "$*" | sed 's#/usr/local/bin/#${dirs.bin}/#g')"
`,
    { mode: 0o755 },
  );
  // Recording runtime stubs: "<directory> <arguments>" per call, in $HOME/<tool>.args.
  for (const tool of ['npm24', 'php84', 'php83', 'python3.13', 'pip']) {
    fs.writeFileSync(path.join(dirs.bin, tool), `#!/bin/sh\necho "$(basename "$PWD") $*" >> "$HOME/${tool}.args"\n`, { mode: 0o755 });
  }
  // "python3.13 -m venv … <dir>" also creates <dir>/bin/python, a recording stub like the others.
  fs.appendFileSync(path.join(dirs.bin, 'python3.13'), `if [ "$1 $2" = "-m venv" ]; then
  for a in "$@"; do d=$a; done
  mkdir -p "$d/bin"
  printf '#!/bin/sh\\necho "$(basename "$PWD") $*" >> "$HOME/venv-python.args"\\n' > "$d/bin/python"
  chmod 755 "$d/bin/python"
fi
`);
  // Fake "devil" CLI on the server: "www list" prints $HOME/devil-www-list.txt (see siteList), the rest is logged.
  fs.writeFileSync(
    path.join(dirs.bin, 'devil'),
    `#!/bin/sh
if [ "$1 $2" = "www list" ]; then
  if [ -f "$HOME/devil-www-list.txt" ]; then cat "$HOME/devil-www-list.txt"; else printf 'Nazwa domeny  Typ  Katalog / Adres docelowy\\n\\n'; fi
  exit 0
fi
echo "devil $*" > '${dirs.remote}/devil.log'
`,
    { mode: 0o755 },
  );
  // Fake dump tools: record their arguments and write a dump to the requested file.
  for (const [tool, fileFlag] of [['mysqldump', '--result-file='], ['pg_dump', '--file=']]) {
    fs.writeFileSync(
      path.join(dirs.bin, tool),
      `#!/bin/sh
echo "$@" >> "$HOME/${tool}.args"
# With $HOME/dump.fail present it fails like the real tool on a wrong login: the file is created, then exit 2.
for a in "$@"; do case "$a" in ${fileFlag}*)
  if [ -e "$HOME/dump.fail" ]; then : > "\${a#${fileFlag}}"; echo "${tool}: Access denied" >&2; exit 2; fi
  echo "-- dump $(date +%s%N)" > "\${a#${fileFlag}}";; esac; done
`,
      { mode: 0o755 },
    );
  }
  fs.mkdirSync(path.join(dirs.ws, 'dist', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dirs.ws, 'dist', 'index.html'), 'hello');
  fs.mkdirSync(path.join(dirs.ws, 'dist', '.git'));
  fs.writeFileSync(path.join(dirs.ws, 'dist', '.git', 'config'), '[core]');
  fs.writeFileSync(path.join(dirs.ws, 'dist', 'sub', 'a.txt'), 'a');
  fs.writeFileSync(path.join(dirs.ws, 'dist', 'secret.env'), 'x');
  return { root, log, ...dirs };
}

function actionEnv(d, inputs) {
  const stateFile = path.join(d.root, 'state');
  fs.writeFileSync(stateFile, '');
  return {
    PATH: `${d.bin}:${process.env.PATH}`,
    HOME: d.root,
    GITHUB_WORKSPACE: d.ws,
    RUNNER_TEMP: d.temp,
    GITHUB_STATE: stateFile,
    ...INPUT_DEFAULTS,
    INPUT_HOST: 's1.mydevil.net',
    INPUT_PORT: '22',
    INPUT_USERNAME: 'jan',
    INPUT_SSH_PRIVATE_KEY: FAKE_KEY,
    INPUT_KNOWN_HOSTS: 's1.mydevil.net ssh-ed25519 AAAAC3Nza',
    INPUT_SOURCE: 'dist',
    INPUT_TARGET: 'domains/x.pl/public_html',
    INPUT_EXCLUDE: '*.env',
    INPUT_DELETE: 'false',
    INPUT_DRY_RUN: 'false',
    // The tests below were written for strategy sync; the atomic default has its own tests.
    INPUT_STRATEGY: 'sync',
    ...inputs,
  };
}

/** The steps in the order the log reports them: "run <step>" for a log group, "skip <step>" for a skipped one. */
function stepLines(stdout) {
  return [...stdout.matchAll(/^(?:::group::(\S+) \(\d+\/10\)|    (\S+): skipped \()/gm)].map((m) =>
    m[1] ? `run ${m[1]}` : `skip ${m[2]}`,
  );
}

/** Websites the fake devil lists: [domain, type] pairs, in the layout of the real "devil www list". */
function siteList(d, sites) {
  const rows = sites.map(([domain, type]) => `${domain.padEnd(39)}${type.padEnd(9)}/usr/home/jan/domains/${domain}`);
  fs.writeFileSync(path.join(d.remote, 'devil-www-list.txt'), ['Nazwa domeny                           Typ      Katalog / Adres docelowy', '', ...rows, ''].join('\n'));
}

function runAction(d, inputs) {
  return spawnSync(process.execPath, [MAIN], { env: actionEnv(d, inputs), encoding: 'utf8' });
}

// Async variant, needed when the test process itself must keep serving (e.g. a local HTTP server).
function runActionAsync(d, inputs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN], { env: actionEnv(d, inputs) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('e2e: rsync + prepare_command + restart, key removed', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.mkdirSync(path.join(d.remote, 'domains', 'x.pl', 'public_html'), { recursive: true });
    fs.writeFileSync(path.join(d.remote, 'domains', 'x.pl', 'public_html', 'old.txt'), 'old');

    siteList(d, [['x.pl', 'nodejs']]);
    const r = runAction(d, {
      INPUT_DELETE: 'true',
      INPUT_PREPARE_COMMAND: 'echo ok > after.txt && printf %s "$NO_COLOR" > no-color.txt',
      INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: 'off',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);

    const pub = path.join(d.remote, 'domains', 'x.pl', 'public_html');
    assert.equal(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), 'hello');
    assert.equal(fs.readFileSync(path.join(pub, 'sub', 'a.txt'), 'utf8'), 'a');
    assert.ok(!fs.existsSync(path.join(pub, 'secret.env')), 'exclude did not work');
    // The user's exclude ("*.env") replaces the defaults, but .git must still never be uploaded.
    assert.ok(!fs.existsSync(path.join(pub, '.git')), '.git was uploaded');
    assert.ok(!fs.existsSync(path.join(pub, 'old.txt')), 'delete did not work');
    assert.equal(fs.readFileSync(path.join(d.remote, 'after.txt'), 'utf8').trim(), 'ok');
    assert.equal(fs.readFileSync(path.join(d.remote, 'no-color.txt'), 'utf8'), '1', 'commands run with NO_COLOR=1');
    assert.equal(fs.readFileSync(path.join(d.remote, 'devil.log'), 'utf8').trim(), 'devil www restart x.pl');

    // The key was removed and did not leak into the log.
    assert.deepEqual(fs.readdirSync(d.temp), []);
    const leaked = (r.stdout + r.stderr).split('\n').filter((l) => l.includes(FAKE_KEY_BODY) && !l.startsWith('::add-mask::'));
    assert.deepEqual(leaked, []);
    // Child process output is wrapped in stop-commands.
    assert.match(r.stdout, /::stop-commands::[0-9a-f]{32}/);
    // Steps in the fixed order: the ones that ran as log groups, the others skipped with a reason.
    assert.deepEqual(stepLines(r.stdout), [
      'run preflight', 'run upload', 'skip shared', 'run prepare', 'skip migrate', 'skip activate',
      'skip after_activate', 'run restart', 'skip health', 'run cleanup',
    ]);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: dry_run changes nothing', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const r = runAction(d, { INPUT_DRY_RUN: 'true', INPUT_PREPARE_COMMAND: 'touch should-not-exist' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!fs.existsSync(path.join(d.remote, 'domains', 'x.pl', 'public_html', 'index.html')));
    assert.ok(!fs.existsSync(path.join(d.remote, 'should-not-exist')));
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: malicious target rejected before connecting', () => {
  const d = setup();
  try {
    const r = runAction(d, { INPUT_TARGET: 'x; touch pwned' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /::error::/);
    assert.ok(!fs.existsSync(d.log), 'ssh must not be called');
    assert.deepEqual(fs.readdirSync(d.temp), []);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: cancelling while the lock is taken still leaves it free', { skip: !hasRsync }, async () => {
  // Found by test/verify/lock.js. The fake ssh stalls once after the server took the lock, before the answer
  // arrives (as a slow network does); then the job is cancelled.
  const d = setup();
  try {
    fs.mkdirSync(path.join(d.remote, 'domains', 'x.pl', 'public_html'), { recursive: true });
    const ssh = path.join(d.bin, 'ssh');
    fs.renameSync(ssh, `${ssh}.real`);
    const stalled = path.join(d.root, 'stalled');
    fs.writeFileSync(ssh, `#!/bin/sh
case "$*" in
  *"echo ACQUIRED"*) if [ ! -e '${stalled}' ]; then '${ssh}.real' "$@"; : > '${stalled}'; exec sleep 30; fi ;;
esac
exec '${ssh}.real' "$@"
`, { mode: 0o755 });
    const stateFile = path.join(d.root, 'state');
    fs.writeFileSync(stateFile, '');
    const child = spawn(process.execPath, [MAIN], {
      env: {
        PATH: `${d.bin}:${process.env.PATH}`,
        HOME: d.root,
        GITHUB_WORKSPACE: d.ws,
        RUNNER_TEMP: d.temp,
        GITHUB_STATE: stateFile,
        INPUT_HOST: 's1.mydevil.net',
        INPUT_USERNAME: 'jan',
        INPUT_SSH_PRIVATE_KEY: FAKE_KEY,
        INPUT_KNOWN_HOSTS: 's1.mydevil.net ssh-ed25519 AAAAC3Nza',
        INPUT_SOURCE: 'dist',
        INPUT_TARGET: 'domains/x.pl/public_html',
        INPUT_EXCLUDE: '*.env',
      },
      stdio: 'ignore',
    });
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(stalled)) {
      if (Date.now() > deadline) throw new Error('the lock was never taken');
      await new Promise((r) => setTimeout(r, 50));
    }
    const lock = path.join(d.remote, 'domains', 'x.pl', 'public_html.lock');
    assert.ok(fs.existsSync(lock), 'the lock is held when the job is cancelled');
    child.kill('SIGINT');
    assert.equal(await exited, 1);
    assert.ok(!fs.existsSync(lock), 'the lock is left after cancel');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: cancelling the job stops the running remote command', { skip: !hasRsync }, async () => {
  const d = setup();
  try {
    fs.mkdirSync(path.join(d.remote, 'domains', 'x.pl', 'public_html'), { recursive: true });
    // Every ssh call records its environment: the one that releases the lock on cancellation too.
    const envLog = path.join(d.root, 'ssh.env');
    const ssh = path.join(d.bin, 'ssh');
    fs.writeFileSync(ssh, fs.readFileSync(ssh, 'utf8').replace('#!/bin/sh\n', `#!/bin/sh\nenv >> '${envLog}'\n`));
    const pidFile = path.join(d.remote, 'cmd.pid');
    const stateFile = path.join(d.root, 'state');
    fs.writeFileSync(stateFile, '');
    const child = spawn(process.execPath, [MAIN], {
      env: {
        PATH: `${d.bin}:${process.env.PATH}`,
        HOME: d.root,
        GITHUB_WORKSPACE: d.ws,
        RUNNER_TEMP: d.temp,
        GITHUB_STATE: stateFile,
        INPUT_HOST: 's1.mydevil.net',
        INPUT_USERNAME: 'jan',
        INPUT_SSH_PRIVATE_KEY: FAKE_KEY,
        INPUT_KNOWN_HOSTS: 's1.mydevil.net ssh-ed25519 AAAAC3Nza',
        INPUT_SOURCE: 'dist',
        INPUT_TARGET: 'domains/x.pl/public_html',
        INPUT_EXCLUDE: '*.env',
        // The fake ssh execs the command, so this pid is the pid of the "ssh" child itself.
        INPUT_PREPARE_COMMAND: `echo $$ > '${pidFile}'; exec sleep 30`,
      },
      stdio: 'ignore',
    });
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

    // Wait until the remote command is running.
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, 'utf8').trim() === '') {
      if (Date.now() > deadline) throw new Error('remote command did not start');
      await new Promise((r) => setTimeout(r, 50));
    }
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());

    child.kill('SIGINT');
    assert.equal(await exited, 1);

    // The child is gone (give the kernel a moment to reap it).
    const isAlive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const until = Date.now() + 3000;
    while (isAlive() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    assert.equal(isAlive(), false, 'remote command still running after cancel');
    assert.deepEqual(fs.readdirSync(d.temp), [], 'key not removed after cancel');
    assert.ok(!fs.existsSync(path.join(d.remote, 'domains', 'x.pl', 'public_html.lock')), 'lock not released after cancel');
    const env = fs.readFileSync(envLog, 'utf8');
    assert.doesNotMatch(env, /INPUT_/, 'no ssh call gets the inputs');
    assert.ok(!env.includes(FAKE_KEY_BODY), 'no ssh call gets the key (its base64 body, as the variable holds it)');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('post.js only removes its own directory in RUNNER_TEMP', () => {
  const d = setup();
  try {
    const mine = fs.mkdtempSync(path.join(d.temp, 'mydevil-deploy-'));
    const other = path.join(d.root, 'ws');
    const env = { PATH: process.env.PATH, RUNNER_TEMP: d.temp };
    spawnSync(process.execPath, [POST], { env: { ...env, STATE_tmp_dir: other } });
    assert.ok(fs.existsSync(other));
    spawnSync(process.execPath, [POST], { env: { ...env, STATE_tmp_dir: mine } });
    assert.ok(!fs.existsSync(mine));
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Atomic mode
// ---------------------------------------------------------------------------

/** Marks a directory as deployed by this tool before (the release marker), so the adoption guard lets it be. */
function markManaged(dir, id = '20261130-120000-0000') {
  fs.mkdirSync(path.join(dir, '.mydevil-deploy'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.mydevil-deploy', 'release.json'), `{"id":"${id}"}\n`);
}

function siteDirs(d) {
  const domain = path.join(d.remote, 'domains', 'x.pl');
  return {
    domain,
    live: path.join(domain, 'public_html'),
    releases: path.join(domain, 'public_html.releases'),
  };
}

/** The ids of the releases kept in <target>.releases, oldest first. */
function releaseIds(s) {
  return fs.existsSync(s.releases) ? fs.readdirSync(s.releases).sort() : [];
}

/** The directory of the newest kept release: the one that was live before the last deployment. */
function prevDir(s) {
  return path.join(s.releases, releaseIds(s).at(-1));
}

test('e2e atomic: swap, preserve, post command runs in the new release', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(path.join(s.live, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(s.live, 'old.txt'), 'old');
    fs.writeFileSync(path.join(s.live, 'index.html'), 'hello'); // unchanged -> copied on the server
    fs.writeFileSync(path.join(s.live, '.env'), 'SECRET=server');
    fs.writeFileSync(path.join(s.live, 'uploads', 'photo.jpg'), 'jpg');
    // A placeholder committed to the repo must not overwrite the server's uploads.
    fs.mkdirSync(path.join(d.ws, 'dist', 'uploads'));
    fs.writeFileSync(path.join(d.ws, 'dist', 'uploads', '.gitkeep'), '');

    siteList(d, [['x.pl', 'nodejs']]);
    markManaged(s.live); // deployed by this tool before
    const r = runAction(d, {
      INPUT_STRATEGY: 'atomic',
      INPUT_PRESERVE: '.env\nuploads/\nmissing-dir',
      INPUT_PREPARE_COMMAND: 'pwd > built.txt && test ! -e old.txt && printf %s "$NO_COLOR" > no-color.txt',
      INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: 'off',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(stepLines(r.stdout), [
      'run preflight', 'run upload', 'run shared', 'run prepare', 'skip migrate', 'run activate',
      'skip after_activate', 'run restart', 'skip health', 'run cleanup',
    ]);

    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'hello');
    assert.equal(fs.readFileSync(path.join(s.live, 'sub', 'a.txt'), 'utf8'), 'a');
    assert.ok(!fs.existsSync(path.join(s.live, 'old.txt')), 'stale file survived the swap');
    assert.ok(!fs.existsSync(path.join(s.live, '.git')), '.git was uploaded');
    assert.ok(!fs.existsSync(path.join(s.live, 'secret.env')), 'exclude did not work');
    assert.equal(fs.readFileSync(path.join(s.live, '.env'), 'utf8'), 'SECRET=server');
    assert.equal(fs.readFileSync(path.join(s.live, 'uploads', 'photo.jpg'), 'utf8'), 'jpg');
    assert.ok(!fs.existsSync(path.join(s.live, 'uploads', '.gitkeep')), 'server copy of uploads/ must win');
    // prepare_command ran inside the new release, before it went live, with NO_COLOR=1 (no colour codes in the CI log).
    assert.equal(fs.readFileSync(path.join(s.live, 'no-color.txt'), 'utf8'), '1');
    assert.match(fs.readFileSync(path.join(s.live, 'built.txt'), 'utf8').trim(), /public_html\.releases\/\d{8}-\d{6}-[0-9a-f]{4}$/);
    // Previous release kept for rollback under its id, no leftovers.
    assert.deepEqual(releaseIds(s), ['20261130-120000-0000']);
    assert.equal(fs.readFileSync(path.join(prevDir(s), 'old.txt'), 'utf8'), 'old');
    const first = JSON.parse(fs.readFileSync(path.join(s.live, '.mydevil-deploy', 'release.json'), 'utf8')).id;
    assert.match(r.stdout, new RegExp(`Release ${first} is live; the previous one is kept in domains/x\\.pl/public_html\\.releases/20261130-120000-0000/`));
    assert.equal(fs.readFileSync(path.join(d.remote, 'devil.log'), 'utf8').trim(), 'devil www restart x.pl');

    // Second deployment: the first atomic release is kept under its id.
    const r2 = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_PRESERVE: '.env' });
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.deepEqual(releaseIds(s), ['20261130-120000-0000', first]);
    assert.ok(fs.existsSync(path.join(prevDir(s), 'built.txt')));
    assert.ok(!fs.existsSync(path.join(prevDir(s), 'old.txt')));
    assert.equal(fs.readFileSync(path.join(s.live, '.env'), 'utf8'), 'SECRET=server');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: first deployment without a live directory', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.domain, { recursive: true });
    const r = runAction(d, { INPUT_STRATEGY: 'atomic' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'hello');
    assert.deepEqual(releaseIds(s), [], 'nothing was live before, so nothing is kept');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: failing prepare_command leaves the live site untouched', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    fs.writeFileSync(path.join(s.live, 'old.txt'), 'old');
    siteList(d, [['x.pl', 'nodejs']]);
    markManaged(s.live); // deployed by this tool before
    const r = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_PREPARE_COMMAND: 'exit 3', INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: 'off' });
    assert.equal(r.status, 1);
    assert.equal(fs.readFileSync(path.join(s.live, 'old.txt'), 'utf8'), 'old');
    assert.ok(!fs.existsSync(path.join(s.live, 'index.html')));
    assert.ok(!fs.existsSync(path.join(d.remote, 'devil.log')), 'must not restart after a failure');
    // The failed step closes its log group and names the error code; no later step starts.
    assert.deepEqual(stepLines(r.stdout), ['run preflight', 'run upload', 'run shared', 'run prepare']);
    assert.match(r.stdout, /::endgroup::\n    prepare: failed after [\d.]+ s \(MDD-401\)\n[\s\S]*::error::MDD-401: ssh exited with 3/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: the release marker is never carried over into a new release', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.domain, { recursive: true });
    const deploy = (content, extra = {}) => {
      fs.writeFileSync(path.join(d.ws, 'dist', 'index.html'), content);
      return runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_HEALTH_URL: 'off', ...extra });
    };
    const built = { INPUT_PREPARE_COMMAND: 'echo built > built.txt' };
    let r = deploy('v1', built);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    // A release that fails before activation has no marker of its own: it must not get the live one either.
    r = deploy('v2-broken', { INPUT_PREPARE_COMMAND: 'exit 3' });
    assert.equal(r.status, 1);
    const [broken] = releaseIds(s);
    assert.ok(broken && !fs.existsSync(path.join(s.releases, broken, '.mydevil-deploy')), 'no copy of the live marker');
    r = deploy('v3', built);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!releaseIds(s).includes(broken), 'the failed build is removed as a leftover, never kept');
    // So the default rollback goes back to v1, not to the half-built v2.
    r = deploy('v4', { INPUT_COMMAND: 'rollback' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'v1');
    assert.ok(fs.existsSync(path.join(s.live, 'built.txt')));

    // A live release marked failed (e.g. made live again with rollback --to) does not pass the mark on.
    fs.writeFileSync(path.join(s.live, '.mydevil-deploy', 'failed'), '');
    r = deploy('v5', built);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'v5');
    assert.ok(!fs.existsSync(path.join(s.live, '.mydevil-deploy', 'failed')), 'the new release is not marked failed');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: a release whose swap never happened is never picked by rollback, and the next deployment removes it', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.domain, { recursive: true });
    const deploy = (content, extra = {}) => {
      fs.writeFileSync(path.join(d.ws, 'dist', 'index.html'), content);
      return runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_HEALTH_URL: 'off', ...extra });
    };
    let r = deploy('v1');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const markerOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.mydevil-deploy', 'release.json'), 'utf8'));
    const v1 = markerOf(s.live);
    assert.ok(!fs.existsSync(path.join(s.live, '.mydevil-deploy', 'pending')), 'a live release is not pending');
    r = deploy('v2');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!fs.existsSync(path.join(s.live, '.mydevil-deploy', 'pending')));
    // What a deployment leaves when the connection is lost after its marker, before the swap: a complete release,
    // marked, still pending. Its time lies between v1 and v2, so without the pending mark rollback would pick it.
    const leftoverId = v1.id.replace(/-[0-9a-f]{4}$/, '-ffff');
    const leftover = path.join(s.releases, leftoverId);
    fs.cpSync(path.join(s.releases, v1.id), leftover, { recursive: true });
    fs.writeFileSync(path.join(leftover, 'index.html'), 'never live');
    fs.writeFileSync(path.join(leftover, '.mydevil-deploy', 'release.json'),
      `${JSON.stringify({ ...v1, id: leftoverId, time: new Date(Date.parse(v1.time) + 1).toISOString() })}\n`);
    fs.writeFileSync(path.join(leftover, '.mydevil-deploy', 'pending'), '');

    r = deploy('v3', { INPUT_COMMAND: 'rollback' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'v1', 'rollback goes back to v1, not to the pending release');
    r = deploy('v4');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!releaseIds(s).includes(leftoverId), 'the next deployment removes the pending release');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: dry run changes nothing', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    fs.writeFileSync(path.join(s.live, 'old.txt'), 'old');
    markManaged(s.live); // deployed by this tool before
    const r = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_DRY_RUN: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /deleting\s+old\.txt/);
    assert.deepEqual(fs.readdirSync(s.domain), ['public_html'], 'a dry run takes no lock');
    assert.deepEqual(fs.readdirSync(s.live).sort(), ['.mydevil-deploy', 'old.txt']);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: preserve without atomic and shallow atomic target are rejected', () => {
  const d = setup();
  try {
    const r1 = runAction(d, { INPUT_PRESERVE: '.env' });
    assert.equal(r1.status, 1);
    assert.match(r1.stdout, /preserve can only be used with strategy: atomic/);
    const r2 = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_TARGET: 'domains' });
    assert.equal(r2.status, 1);
    assert.match(r2.stdout, /too shallow/);
    assert.ok(!fs.existsSync(d.log), 'ssh must not be called');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: health check succeeds on 200, retries 5xx, fails at once on 4xx, checks health_expect', { skip: !hasRsync }, async () => {
  let status = 200;
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.writeHead(status).end('ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const d = setup();
  try {
    fs.mkdirSync(siteDirs(d).live, { recursive: true });
    const ok = await runActionAsync(d, { INPUT_HEALTH_URL: url });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.equal(hits, 1);
    assert.match(ok.stdout, /Health check response: HTTP 200/);

    status = 503;
    hits = 0;
    const bad = await runActionAsync(d, { INPUT_HEALTH_URL: url });
    assert.equal(bad.status, 1);
    assert.equal(hits, 3, '5xx is retried');
    assert.match(bad.stdout, /Health check failed/);

    // 4xx will not fix itself: fail at once, without retries.
    status = 404;
    hits = 0;
    const notFound = await runActionAsync(d, { INPUT_HEALTH_URL: url });
    assert.equal(notFound.status, 1);
    assert.equal(hits, 1, '4xx is not retried');
    assert.match(notFound.stdout, /answered HTTP 404/);

    // health_expect: a status range, or a text the body must contain.
    status = 404;
    const expected404 = await runActionAsync(d, { INPUT_HEALTH_URL: url, INPUT_HEALTH_EXPECT: '404' });
    assert.equal(expected404.status, 0, expected404.stdout + expected404.stderr);
    status = 200;
    const textOk = await runActionAsync(d, { INPUT_HEALTH_URL: url, INPUT_HEALTH_EXPECT: 'ok' });
    assert.equal(textOk.status, 0, textOk.stdout + textOk.stderr);
    hits = 0;
    const textMissing = await runActionAsync(d, { INPUT_HEALTH_URL: url, INPUT_HEALTH_EXPECT: 'release 42' });
    assert.equal(textMissing.status, 1);
    assert.equal(hits, 1, 'a missing text is not retried');
    assert.match(textMissing.stdout, /MDD-403: Health check failed: .* without the text "release 42"/);
  } finally {
    server.close();
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Database backup + migrations
// ---------------------------------------------------------------------------

const MYSQL_INPUTS = {
  INPUT_DB_BACKUP: 'mysql',
  INPUT_DB_HOST: 'mysql1.mydevil.net',
  INPUT_DB_NAME: 'm1111_app',
  INPUT_DB_USER: 'm1111',
};

function backupFiles(d, dir = 'mydevil-deploy-backups') {
  const p = path.join(d.remote, dir);
  return fs.existsSync(p) ? fs.readdirSync(p).sort() : [];
}

test('e2e migrate (atomic): backup first, migrate in the new release, then swap', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    fs.writeFileSync(path.join(d.remote, '.my.cnf'), '[client]\npassword=x\n', { mode: 0o600 });
    const outFile = path.join(d.root, 'output');
    fs.writeFileSync(outFile, '');

    markManaged(s.live); // deployed by this tool before

    const r = runAction(d, {
      ...MYSQL_INPUTS,
      GITHUB_OUTPUT: outFile,
      INPUT_STRATEGY: 'atomic',
      // Proves the backup exists before migrations run, and that they run in the new release.
      INPUT_MIGRATE_COMMAND: 'ls "$HOME"/mydevil-deploy-backups/m1111_app-*.sql.gz && pwd > migrated.txt',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);

    const files = backupFiles(d);
    assert.equal(files.length, 1);
    assert.match(files[0], /^m1111_app-\d{8}-\d{9}Z\.sql\.gz$/);
    const args = fs.readFileSync(path.join(d.remote, 'mysqldump.args'), 'utf8');
    for (const flag of ['--host=mysql1.mydevil.net', '--user=m1111', '--single-transaction', '--no-tablespaces', 'm1111_app']) {
      assert.ok(args.includes(flag), `missing ${flag}`);
    }
    assert.ok(!/password/i.test(args), 'no password on the command line');
    // Backups are private (umask 077) and outside the web root.
    assert.equal(fs.statSync(path.join(d.remote, 'mydevil-deploy-backups', files[0])).mode & 0o077, 0);
    assert.match(fs.readFileSync(path.join(s.live, 'migrated.txt'), 'utf8').trim(), /public_html\.releases\/\d{8}-\d{6}-[0-9a-f]{4}$/);
    assert.match(fs.readFileSync(outFile, 'utf8'), new RegExp(`^db_backup_file=mydevil-deploy-backups/${files[0].replace(/\./g, '\\.')}\nrelease_id=\\d{8}-\\d{6}-[0-9a-f]{4}\nurl=\nchanged_files=2\n$`));
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e migrate (atomic): failed migration keeps the old release live', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    fs.writeFileSync(path.join(s.live, 'old.txt'), 'old');
    fs.writeFileSync(path.join(d.remote, '.my.cnf'), '[client]\n', { mode: 0o600 });
    siteList(d, [['x.pl', 'nodejs']]);
    markManaged(s.live); // deployed by this tool before
    const r = runAction(d, { ...MYSQL_INPUTS, INPUT_STRATEGY: 'atomic', INPUT_MIGRATE_COMMAND: 'exit 7', INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: 'off' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /Migration failed.*NOT activated.*gunzip -c mydevil-deploy-backups\/m1111_app-.*\| mysql/);
    assert.equal(fs.readFileSync(path.join(s.live, 'old.txt'), 'utf8'), 'old');
    assert.ok(!fs.existsSync(path.join(s.live, 'index.html')));
    assert.ok(!fs.existsSync(path.join(d.remote, 'devil.log')), 'must not restart after a failed migration');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e migrate: missing ~/.my.cnf stops before migrations', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.mkdirSync(siteDirs(d).live, { recursive: true });
    markManaged(siteDirs(d).live); // deployed by this tool before
    const r = runAction(d, { ...MYSQL_INPUTS, INPUT_MIGRATE_COMMAND: 'touch migrated.txt' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /\.my\.cnf.*not found/, 'server errors are in the stop-commands stream');
    assert.ok(!fs.existsSync(path.join(d.remote, 'migrated.txt')), 'migrations must not run without a backup');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

for (const [engine, cred, host, ext] of [
  ['mysql', '.my.cnf', 'mysql1.mydevil.net', '.sql.gz'],
  ['postgresql', '.pgpass', 'pgsql1.mydevil.net', '.dump'],
]) {
  test(`e2e migrate (${engine}): failed dump leaves no file, skips migrations, keeps older backups`, { skip: !hasRsync }, () => {
    const d = setup();
    try {
      const s = siteDirs(d);
      fs.mkdirSync(s.live, { recursive: true });
      fs.writeFileSync(path.join(s.live, 'old.txt'), 'old');
      markManaged(s.live); // deployed by this tool before
      fs.writeFileSync(path.join(d.remote, cred), 'x\n', { mode: 0o600 });
      const inputs = {
        INPUT_DB_BACKUP: engine,
        INPUT_DB_HOST: host,
        INPUT_DB_NAME: 'm1111_app',
        INPUT_DB_USER: 'm1111',
        INPUT_DB_BACKUP_KEEP: '1',
        INPUT_STRATEGY: 'atomic',
        INPUT_MIGRATE_COMMAND: 'touch "$HOME/migrated"',
      };
      const ok = runAction(d, inputs);
      assert.equal(ok.status, 0, ok.stdout + ok.stderr);
      const good = backupFiles(d);
      assert.equal(good.length, 1);
      fs.rmSync(path.join(d.remote, 'migrated'));

      fs.writeFileSync(path.join(d.remote, 'dump.fail'), '');
      for (let i = 0; i < 2; i++) {
        const r = runAction(d, inputs);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(!fs.existsSync(path.join(d.remote, 'migrated')), 'migrations must not run without a backup');
      }
      // No partial file, and the failed attempts did not push the good backup out of retention.
      assert.deepEqual(backupFiles(d), good);
      assert.ok(good[0].endsWith(ext));
      assert.ok(fs.existsSync(path.join(s.live, 'index.html')), 'the first deploy stays live');
    } finally {
      fs.rmSync(d.root, { recursive: true, force: true });
    }
  });
}

test('e2e migrate: postgresql backup and retention', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.mkdirSync(siteDirs(d).live, { recursive: true });
    fs.writeFileSync(path.join(d.remote, '.pgpass'), 'pgsql1.mydevil.net:5432:p1111_app:p1111_app:x\n', { mode: 0o600 });
    // An unrelated database's backup with a similar prefix must survive retention.
    fs.mkdirSync(path.join(d.remote, 'mydevil-deploy-backups'));
    fs.writeFileSync(path.join(d.remote, 'mydevil-deploy-backups', 'p1111_app2-20200101-000000000Z.dump'), 'other');
    const inputs = {
      INPUT_DB_BACKUP: 'postgresql',
      INPUT_DB_HOST: 'pgsql1.mydevil.net',
      INPUT_DB_NAME: 'p1111_app',
      INPUT_DB_BACKUP_KEEP: '2',
      INPUT_MIGRATE_COMMAND: 'true',
    };
    for (let i = 0; i < 3; i++) {
      const r = runAction(d, inputs);
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
    const files = backupFiles(d);
    assert.equal(files.filter((f) => /^p1111_app-.*\.dump$/.test(f)).length, 2, files.join(','));
    assert.ok(files.includes('p1111_app2-20200101-000000000Z.dump'));
    const args = fs.readFileSync(path.join(d.remote, 'pg_dump.args'), 'utf8');
    for (const flag of ['--host=pgsql1.mydevil.net', '--username=p1111_app', '--no-password', '--format=custom']) {
      assert.ok(args.includes(flag), `missing ${flag}`);
    }
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e migrate: dry run skips backup and migrations; invalid settings rejected', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.mkdirSync(siteDirs(d).live, { recursive: true });
    fs.writeFileSync(path.join(d.remote, '.my.cnf'), '[client]\n', { mode: 0o600 });
    const dry = runAction(d, { ...MYSQL_INPUTS, INPUT_DRY_RUN: 'true', INPUT_MIGRATE_COMMAND: 'touch migrated.txt' });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.deepEqual(backupFiles(d), []);
    assert.ok(!fs.existsSync(path.join(d.remote, 'migrated.txt')));

    for (const [inputs, msg] of [
      [{ ...MYSQL_INPUTS }, /db_backup requires migrate_command/],
      [{ ...MYSQL_INPUTS, INPUT_MIGRATE_COMMAND: 'true', INPUT_DB_NAME: 'x;rm' }, /Invalid db_name/],
      [{ ...MYSQL_INPUTS, INPUT_MIGRATE_COMMAND: 'true', INPUT_DB_BACKUP_DIR: 'domains/x.pl/public_html/b' }, /web root/],
      [{ ...MYSQL_INPUTS, INPUT_MIGRATE_COMMAND: 'true', INPUT_DB_BACKUP: 'mongodb' }, /db_backup must be one of/],
    ]) {
      const r = runAction(d, inputs);
      assert.equal(r.status, 1, JSON.stringify(inputs));
      assert.match(r.stdout, msg);
    }
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Atomic mode safety guards
// ---------------------------------------------------------------------------

test('e2e atomic: dry run does not report preserved files as deleted', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    fs.writeFileSync(path.join(s.live, '.env'), 'SECRET=server');
    fs.writeFileSync(path.join(s.live, 'old.txt'), 'old');
    markManaged(s.live); // deployed by this tool before
    const r = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_PRESERVE: '.env', INPUT_DRY_RUN: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /deleting\s+\.env/);
    assert.match(r.stdout, /deleting\s+old\.txt/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: target inside a web root and commands touching the live dir are rejected', () => {
  const d = setup();
  try {
    const nested = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_TARGET: 'domains/x.pl/public_html/app' });
    assert.equal(nested.status, 1);
    assert.match(nested.stdout, /inside a web root/);
    const live = runAction(d, {
      INPUT_STRATEGY: 'atomic',
      INPUT_PREPARE_COMMAND: 'cd /usr/home/jan/domains/x.pl/public_html && npm ci',
    });
    assert.equal(live.status, 1);
    assert.match(live.stdout, /prepare_command refers to the live directory/);
    assert.ok(!fs.existsSync(d.log), 'ssh must not be called');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: keep_releases bounds the copies of the site during and after a deployment', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    markManaged(s.live, '20261130-150000-0003');
    for (const id of ['20261130-120000-0001', '20261130-130000-0002']) {
      fs.mkdirSync(path.join(s.releases, id), { recursive: true });
      markManaged(path.join(s.releases, id), id);
    }
    fs.mkdirSync(path.join(s.releases, '20261130-140000-dead')); // a failed upload: no marker
    const r = runAction(d, {
      INPUT_STRATEGY: 'atomic',
      INPUT_PREPARE_COMMAND: 'ls -a ../.. > ../../dirs-during-deploy.txt; ls .. > ../../releases-during-deploy.txt',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const during = fs.readFileSync(path.join(s.domain, 'dirs-during-deploy.txt'), 'utf8').split('\n').filter((l) => l.startsWith('public_html'));
    assert.deepEqual(during.sort(), ['public_html', 'public_html.lock', 'public_html.releases']);
    // keep_releases 2 (the default): the newest kept release and the new one, so three copies with the live one.
    const releasesDuring = fs.readFileSync(path.join(s.domain, 'releases-during-deploy.txt'), 'utf8').trim().split('\n');
    assert.equal(releasesDuring.length, 2);
    assert.equal(releasesDuring[0], '20261130-130000-0002');
    assert.match(releasesDuring[1], /^\d{8}-\d{6}-[0-9a-f]{4}$/);
    assert.deepEqual(releaseIds(s), ['20261130-130000-0002', '20261130-150000-0003']);
    assert.ok(!fs.existsSync(path.join(s.domain, 'public_html.lock')), 'the lock is released at the end');

    // keep_releases: 1 keeps only the release that was live; strategy sync refuses it.
    const one = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_KEEP_RELEASES: '1' });
    assert.equal(one.status, 0, one.stdout + one.stderr);
    assert.equal(releaseIds(s).length, 1);
    for (const [inputs, msg] of [
      [{ INPUT_STRATEGY: 'sync', INPUT_KEEP_RELEASES: '3' }, /MDD-126: keep_releases can only be used with strategy: atomic/],
      [{ INPUT_STRATEGY: 'atomic', INPUT_KEEP_RELEASES: '0' }, /MDD-126: keep_releases must be a whole number from 1 to 20/],
      [{ INPUT_STRATEGY: 'atomic', INPUT_KEEP_RELEASES: 'all' }, /MDD-126/],
    ]) {
      const bad = runAction(d, inputs);
      assert.equal(bad.status, 1);
      assert.match(bad.stdout, msg);
    }
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: directories of the layout before releases (.next, .prev) are reported, not used', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    markManaged(s.live);
    fs.mkdirSync(path.join(s.domain, 'public_html.prev'));
    const r = runAction(d, { INPUT_STRATEGY: 'atomic' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /::warning::domains\/x\.pl\/public_html\.prev is left over from an earlier version and no longer used .*rm -rf domains\/x\.pl\/public_html\.prev/);
    assert.ok(fs.existsSync(path.join(s.domain, 'public_html.prev')), 'never removed by the tool');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: rsync rule syntax in exclude is rejected (would re-include .git)', () => {
  const d = setup();
  try {
    for (const pattern of ['!', '+ .git', '- foo']) {
      const r = runAction(d, { INPUT_EXCLUDE: pattern });
      assert.equal(r.status, 1, pattern);
      assert.match(r.stdout, /must not start with/);
    }
    assert.ok(!fs.existsSync(d.log), 'ssh must not be called');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e migrate: credentials file readable by others stops the backup', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.mkdirSync(siteDirs(d).live, { recursive: true });
    fs.writeFileSync(path.join(d.remote, '.my.cnf'), '[client]\npassword=x\n', { mode: 0o644 });
    fs.chmodSync(path.join(d.remote, '.my.cnf'), 0o644);
    const r = runAction(d, { ...MYSQL_INPUTS, INPUT_MIGRATE_COMMAND: 'touch migrated.txt' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /readable or writable by other users\. Run: chmod 600 ~\/\.my\.cnf/);
    assert.ok(!fs.existsSync(path.join(d.remote, 'migrated.txt')));
    assert.deepEqual(backupFiles(d), []);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: workflow commands are resumed even if remote output has no trailing newline', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.mkdirSync(siteDirs(d).live, { recursive: true });
    const r = runAction(d, { INPUT_PREPARE_COMMAND: 'printf no-newline' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const stops = r.stdout.match(/^::stop-commands::([0-9a-f]{32})$/gm) || [];
    const resumes = r.stdout.match(/^::[0-9a-f]{32}::$/gm) || [];
    assert.ok(stops.length >= 2);
    assert.equal(resumes.length, stops.length, 'every stop-commands must be resumed on its own line');
    assert.match(r.stdout, /no-newline\n::[0-9a-f]{32}::\n/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Atomic mode: excluded paths are carried over (same meaning as in the default mode)
// ---------------------------------------------------------------------------

test('e2e atomic: excluded server data survives repeated deployments', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(path.join(s.live, 'uploads', '2026'), { recursive: true });
    fs.writeFileSync(path.join(s.live, 'uploads', '2026', 'photo.jpg'), 'jpg');
    fs.writeFileSync(path.join(s.live, 'old.php'), 'old');
    const inputs = { INPUT_STRATEGY: 'atomic', INPUT_EXCLUDE: 'uploads/\n*.env' };

    markManaged(s.live); // deployed by this tool before

    const dry = runAction(d, { ...inputs, INPUT_DRY_RUN: 'true' });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.doesNotMatch(dry.stdout, /deleting\s+uploads/);
    assert.match(dry.stdout, /deleting\s+old\.php/);

    for (let i = 1; i <= 2; i++) {
      const r = runAction(d, inputs);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(fs.readFileSync(path.join(s.live, 'uploads', '2026', 'photo.jpg'), 'utf8'), 'jpg', `deploy ${i}`);
      assert.ok(!fs.existsSync(path.join(s.live, 'old.php')), 'files that are not excluded are still replaced');
    }
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: rebuilding a carried-over dir never touches the live release', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(path.join(s.live, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(s.live, 'node_modules', 'pkg', 'index.js'), 'v1');
    // Overwrites the carried-over file IN PLACE (like some package managers do), then adds a new one.
    markManaged(s.live); // deployed by this tool before
    const r = runAction(d, {
      INPUT_STRATEGY: 'atomic',
      INPUT_EXCLUDE: 'node_modules/\n*.env',
      INPUT_PREPARE_COMMAND: 'test -f node_modules/pkg/index.js && printf v2 > node_modules/pkg/index.js && touch node_modules/new.js',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'v2');
    assert.ok(fs.existsSync(path.join(s.live, 'node_modules', 'new.js')));
    // The previous release (which was live while the command ran) still has its own copy.
    assert.equal(fs.readFileSync(path.join(prevDir(s), 'node_modules', 'pkg', 'index.js'), 'utf8'), 'v1');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: unsafe exclude characters and ../<target> commands are rejected', () => {
  const d = setup();
  try {
    const bad = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_EXCLUDE: 'a"; touch pwned; "' });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /exclude patterns may only contain/);
    const rel = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_PREPARE_COMMAND: 'cd ../public_html && npm ci' });
    assert.equal(rel.status, 1);
    assert.match(rel.stdout, /refers to the live directory/);
    assert.ok(!fs.existsSync(d.log), 'ssh must not be called');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: renamed inputs are rejected with the new name', () => {
  const d = setup();
  try {
    for (const [input, hint] of [
      ['INPUT_POST_DEPLOY_COMMAND', 'post_deploy_command is now prepare_command'],
      ['INPUT_ATOMIC', 'atomic is now strategy: atomic'],
      ['INPUT_WARMUP_URL', 'warmup_url is now health_url'],
      ['INPUT_RESTART_DOMAIN', 'restart_domain is now domain'],
    ]) {
      const r = runAction(d, { [input]: 'true' });
      assert.equal(r.status, 1);
      assert.match(r.stdout, new RegExp(`::error::MDD-122: Input ${hint}`));
    }
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e: strategy is atomic or sync; delete works only with sync', () => {
  const d = setup();
  try {
    const bad = runAction(d, { INPUT_STRATEGY: 'blue-green' });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /MDD-123: strategy must be atomic or sync/);
    const both = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_DELETE: 'true' });
    assert.equal(both.status, 1);
    assert.match(both.stdout, /MDD-123: delete works only with strategy: sync/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e atomic: after_activate_command runs in the live directory after the swap', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    markManaged(s.live); // deployed by this tool before
    const r = runAction(d, {
      INPUT_STRATEGY: 'atomic',
      INPUT_AFTER_ACTIVATE_COMMAND: 'pwd > activated.txt && test -e index.html && test -d ../public_html.releases',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(s.live, 'activated.txt'), 'utf8'), /public_html\n$/);
    assert.deepEqual(stepLines(r.stdout).filter((l) => l.startsWith('run')), [
      'run preflight', 'run upload', 'run shared', 'run activate', 'run after_activate', 'run cleanup',
    ]);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e domain: target from the website, restart only for app websites, checked before uploading', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.mkdirSync(siteDirs(d).live, { recursive: true });
    siteList(d, [['app.x.pl', 'nodejs'], ['x.pl', 'php'], ['api.x.pl', 'proxy']]);
    const noTarget = { INPUT_TARGET: '', INPUT_HEALTH_URL: 'off' };

    // A PHP website: target is its public_html, and devil cannot restart it.
    const php = runAction(d, { ...noTarget, INPUT_DOMAIN: 'x.pl' });
    assert.equal(php.status, 0, php.stdout + php.stderr);
    assert.match(php.stdout, /Website x\.pl: type php, target domains\/x\.pl\/public_html\//);
    assert.equal(fs.readFileSync(path.join(siteDirs(d).live, 'index.html'), 'utf8'), 'hello');
    assert.match(php.stdout, /restart: skipped \(php websites have no restart\)/);
    assert.ok(!fs.existsSync(path.join(d.remote, 'devil.log')));

    // restart: true where devil cannot restart, a missing website, a proxy without target: refused in preflight.
    for (const [inputs, msg] of [
      [{ INPUT_DOMAIN: 'x.pl', INPUT_RESTART: 'true' }, /MDD-124: restart: true, but x\.pl is a "php" website/],
      [{ INPUT_DOMAIN: 'missing.x.pl' }, /MDD-405: No website missing\.x\.pl on this account/],
      [{ INPUT_DOMAIN: 'api.x.pl' }, /MDD-405: api\.x\.pl is a "proxy" website.*set target/],
    ]) {
      fs.rmSync(path.join(siteDirs(d).live, 'index.html'));
      const r = runAction(d, { ...noTarget, ...inputs });
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stdout, msg);
      assert.ok(!fs.existsSync(path.join(siteDirs(d).live, 'index.html')), 'nothing may be uploaded after a failed preflight');
      fs.writeFileSync(path.join(siteDirs(d).live, 'index.html'), 'hello');
    }

    // An app website is restarted unless restart: false.
    const off = runAction(d, { INPUT_DOMAIN: 'app.x.pl', INPUT_RESTART: 'false', INPUT_HEALTH_URL: 'off' });
    assert.equal(off.status, 0, off.stdout + off.stderr);
    assert.match(off.stdout, /restart: skipped \(restart: false\)/);
    const on = runAction(d, { INPUT_DOMAIN: 'app.x.pl', INPUT_HEALTH_URL: 'off' });
    assert.equal(on.status, 0, on.stdout + on.stderr);
    assert.equal(fs.readFileSync(path.join(d.remote, 'devil.log'), 'utf8').trim(), 'devil www restart app.x.pl');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e domain: unexpected devil output stops the deployment (MDD-404)', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.writeFileSync(path.join(d.remote, 'devil-www-list.txt'), 'Something else entirely\n');
    const r = runAction(d, { INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: 'off' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /MDD-404: Unexpected output of "devil www list"/);
    assert.deepEqual(stepLines(r.stdout), ['run preflight']);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e guards: atomic by default; a directory this tool did not deploy needs adopt once', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    fs.writeFileSync(path.join(s.live, 'wp-config.php'), 'keep me');
    const byDefault = { INPUT_STRATEGY: '' }; // no strategy given: atomic

    const refused = runAction(d, byDefault);
    assert.equal(refused.status, 1);
    assert.match(refused.stdout, /::error::MDD-407: domains\/x\.pl\/public_html already has files that mydevil-deploy did not deploy \(wp-config\.php\)/);
    assert.deepEqual(fs.readdirSync(s.domain), ['public_html'], 'nothing changed, lock released');

    const adopted = runAction(d, { ...byDefault, INPUT_ADOPT: 'true' });
    assert.equal(adopted.status, 0, adopted.stdout + adopted.stderr);
    assert.equal(fs.readFileSync(path.join(s.domain, 'public_html.pre-mydevil-deploy', 'wp-config.php'), 'utf8'), 'keep me');
    const marker = JSON.parse(fs.readFileSync(path.join(s.live, '.mydevil-deploy', 'release.json'), 'utf8'));
    assert.equal(marker.strategy, 'atomic');
    assert.match(marker.id, /^\d{8}-\d{6}-[0-9a-f]{4}$/);

    // Now the directory is managed: the next deployment needs no adopt.
    const again = runAction(d, byDefault);
    assert.equal(again.status, 0, again.stdout + again.stderr);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e guards: a held lock stops the deployment; unlock --force removes it', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    const lock = path.join(s.domain, 'public_html.lock');
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'owner.txt'), 'token=other\nowner=github-actions run 7\nsince=2026-12-01T10:00:00.000Z\n');

    const r = runAction(d, {});
    assert.equal(r.status, 1);
    assert.match(r.stdout, /::error::MDD-406: Another deployment holds the lock domains\/x\.pl\/public_html\.lock \(owner=github-actions run 7, since=2026-12-01T10:00:00\.000Z\)/);
    assert.ok(fs.existsSync(path.join(lock, 'owner.txt')), 'another deployment\'s lock is never removed');
    assert.ok(!fs.existsSync(path.join(s.live, 'index.html')), 'nothing uploaded');

    const cli = (args) =>
      spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'mydevil-deploy.js'), ...args], {
        cwd: d.ws,
        encoding: 'utf8',
        env: { PATH: `${d.bin}:${process.env.PATH}`, HOME: d.root, TMPDIR: d.temp },
      });
    const target = ['--host', 's1.mydevil.net', '--username', 'jan', '--target', 'domains/x.pl/public_html'];
    const noForce = cli(['unlock', ...target]);
    assert.equal(noForce.status, 1);
    assert.match(noForce.stderr, /MDD-118: unlock removes the lock of another deployment/);
    const forced = cli(['unlock', '--force', ...target]);
    assert.equal(forced.status, 0, forced.stdout + forced.stderr);
    assert.match(forced.stdout, /Removed the lock domains\/x\.pl\/public_html\.lock \(owner=github-actions run 7/);
    assert.doesNotMatch(forced.stdout, /token=/);
    assert.ok(!fs.existsSync(lock));
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e guards: a lock without an owner file, and a target whose directory is missing', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    // A deployment killed between taking the lock and writing its owner: still MDD-406, with the way out.
    const lock = path.join(s.domain, 'public_html.lock');
    fs.mkdirSync(lock, { recursive: true });
    let r = runAction(d, {});
    assert.equal(r.status, 1);
    assert.match(r.stdout, /::error::MDD-406: Another deployment holds the lock domains\/x\.pl\/public_html\.lock \(unknown owner\)\. If it is gone, remove the lock with "mydevil-deploy unlock --force"\./);
    r = runAction(d, { INPUT_DRY_RUN: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /::warning::The deployment would stop here \(MDD-406\): Another deployment holds the lock .*\(unknown owner\)/);
    fs.rmSync(lock, { recursive: true });

    // A typo in target: its directory does not exist, so the lock cannot be taken. Said so, nothing created.
    const typo = { INPUT_TARGET: 'domains/x.lp/public_html' };
    r = runAction(d, typo);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /::error::MDD-411: Cannot take the lock domains\/x\.lp\/public_html\.lock: domains\/x\.lp does not exist on the server\. Check target\./);
    assert.ok(!fs.existsSync(path.join(d.remote, 'domains', 'x.lp')));
    r = runAction(d, { ...typo, INPUT_DRY_RUN: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /::warning::The deployment would stop here \(MDD-411\): Cannot take the lock domains\/x\.lp\/public_html\.lock/);

    // The directory exists but takes no new files (no write permission here; a full quota alike): mkdir's own
    // message, never "another deployment holds the lock". Root writes anyway, so this part needs another user.
    if (process.getuid?.() !== 0) {
      fs.chmodSync(s.domain, 0o555);
      try {
        r = runAction(d, {});
        assert.equal(r.status, 1);
        assert.match(r.stdout, /::error::MDD-411: Cannot take the lock domains\/x\.pl\/public_html\.lock: mkdir: .*[Pp]ermission denied/);
        assert.doesNotMatch(r.stdout, /MDD-406/);
        r = runAction(d, { INPUT_DRY_RUN: 'true' });
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.match(r.stdout, /::warning::The deployment would stop here \(MDD-411\): Cannot take the lock domains\/x\.pl\/public_html\.lock: domains\/x\.pl is not writable\./);
      } finally {
        fs.chmodSync(s.domain, 0o755);
      }
    }
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e guards: sync writes the marker and delete never removes it', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    for (let i = 0; i < 2; i++) {
      const r = runAction(d, { INPUT_STRATEGY: 'sync', INPUT_DELETE: 'true' });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(JSON.parse(fs.readFileSync(path.join(s.live, '.mydevil-deploy', 'release.json'), 'utf8')).strategy, 'sync');
    }
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e upload guard: a secret in public_html stops before anything changes; allow_files lets it through', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    fs.writeFileSync(path.join(d.ws, 'dist', 'site.pem'), 'KEY');
    fs.writeFileSync(path.join(d.ws, 'dist', 'app.js.map'), '{}');

    const r = runAction(d, {});
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /::error::MDD-302: Files that look like secrets would be uploaded to a public directory \(domains\/x\.pl\/public_html\/\): site\.pem \(key or certificate\)/);
    assert.deepEqual(stepLines(r.stdout), ['run preflight']);
    assert.deepEqual(fs.readdirSync(s.domain), ['public_html'], 'the guard runs before the lock is taken');
    assert.deepEqual(fs.readdirSync(s.live), [], 'nothing uploaded');

    const ok = runAction(d, { INPUT_ALLOW_FILES: '/site.pem' });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /Upload guard: let through by allow_files: site\.pem \(key or certificate\)/);
    assert.match(ok.stdout, /::warning::Upload guard: app\.js\.map \(source map \(reveals the source code\)\) will be uploaded to a public directory/);
    assert.equal(fs.readFileSync(path.join(s.live, 'site.pem'), 'utf8'), 'KEY');

    // Excluded files are not checked: the list comes from rsync with the same excludes.
    fs.rmSync(path.join(s.live, 'site.pem'));
    const excluded = runAction(d, { INPUT_EXCLUDE: '*.env\n*.pem' });
    assert.equal(excluded.status, 0, excluded.stdout + excluded.stderr);
    assert.ok(!fs.existsSync(path.join(s.live, 'site.pem')));

    const bad = runAction(d, { INPUT_ALLOW_FILES: '../site.pem' });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /MDD-125: Invalid allow_files pattern/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e dry run: the step plan, the guards\' findings and a held lock, with nothing changed', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    fs.writeFileSync(path.join(s.live, 'old.html'), 'old');
    fs.mkdirSync(path.join(s.domain, 'public_html.lock'));
    fs.writeFileSync(path.join(s.domain, 'public_html.lock', 'owner.txt'), 'token=0123abcd\nowner=cli laptop\nsince=2026-12-01T10:00:00.000Z\n');
    fs.writeFileSync(path.join(d.ws, 'dist', 'site.pem'), 'KEY');
    const snapshot = () =>
      fs.readdirSync(d.remote, { recursive: true }).sort().map((f) => {
        const st = fs.lstatSync(path.join(d.remote, f));
        return `${f} ${st.mode} ${st.size} ${st.mtimeMs}`;
      });
    const before = snapshot();

    const r = runAction(d, {
      INPUT_STRATEGY: 'atomic',
      INPUT_DRY_RUN: 'true',
      INPUT_PREPARE_COMMAND: 'touch prepared',
      INPUT_HEALTH_URL: 'https://x.pl/up',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /::warning::The deployment would stop here \(MDD-302\): .*site\.pem/);
    assert.match(r.stdout, /::warning::The deployment would stop here \(MDD-406\): Another deployment holds the lock domains\/x\.pl\/public_html\.lock \(owner=cli laptop, since=2026-12-01T10:00:00\.000Z\)/);
    assert.match(r.stdout, /::warning::The deployment would stop here \(MDD-407\): .*old\.html/);
    assert.doesNotMatch(r.stdout, /token=/);
    assert.match(r.stdout, /    shared: dry run, would copy .*from domains\/x\.pl\/public_html\/ into domains\/x\.pl\/public_html\.releases\/\d{8}-\d{6}-[0-9a-f]{4}\//);
    assert.match(r.stdout, /    prepare: dry run, would run prepare_command in domains\/x\.pl\/public_html\.releases\/\d{8}-\d{6}-[0-9a-f]{4}\//);
    assert.match(r.stdout, /    migrate: skipped \(migrate_command not set\)/);
    assert.match(r.stdout, /    activate: dry run, would swap domains\/x\.pl\/public_html\.releases\/\d{8}-\d{6}-[0-9a-f]{4}\/ in as domains\/x\.pl\/public_html\/, keeping the previous release in domains\/x\.pl\/public_html\.releases\/ \(keep_releases: 2\)/);
    assert.match(r.stdout, /    health: dry run, would request https:\/\/x\.pl\/up and expect HTTP 200-399/);
    assert.match(r.stdout, /deleting\s+old\.html/, 'the file changes are listed');
    assert.deepEqual(stepLines(r.stdout), [
      'run preflight', 'run upload', 'skip migrate', 'skip after_activate', 'skip restart', 'run cleanup',
    ]);
    assert.deepEqual(snapshot(), before, 'nothing changed on the server');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e outputs and job summary: url, changed_files, steps with times; written after a failure too', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    siteList(d, [['x.pl', 'php']]);
    const outFile = path.join(d.root, 'output');
    const summaryFile = path.join(d.root, 'summary.md');
    const files = { GITHUB_OUTPUT: outFile, GITHUB_STEP_SUMMARY: summaryFile };
    for (const f of [outFile, summaryFile]) fs.writeFileSync(f, '');

    const r = runAction(d, { ...files, INPUT_TARGET: '', INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: 'off' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(outFile, 'utf8'), /^release_id=\d{8}-\d{6}-[0-9a-f]{4}\nurl=https:\/\/x\.pl\/\nchanged_files=2\n$/);
    const md = fs.readFileSync(summaryFile, 'utf8');
    assert.match(md, /^### mydevil-deploy: Deployed\n/);
    assert.match(md, /\| Changed files \| 2 \|/);
    assert.match(md, /\| Release \| \d{8}-\d{6}-[0-9a-f]{4} \|/);
    assert.match(md, /\| URL \| https:\/\/x\.pl\/ \|/);
    assert.match(md, /\| preflight \| done \| \d+\.\d s \|/);
    assert.match(md, /\| restart \| skipped: php websites have no restart \| \|/);

    // Same files again: nothing changed. A failing step: the summary shows it and what did not run.
    for (const f of [outFile, summaryFile]) fs.writeFileSync(f, '');
    const failed = runAction(d, { ...files, INPUT_TARGET: '', INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: 'off', INPUT_PREPARE_COMMAND: 'exit 3' });
    assert.equal(failed.status, 1);
    assert.match(fs.readFileSync(outFile, 'utf8'), /^release_id=\d{8}-\d{6}-[0-9a-f]{4}\nurl=https:\/\/x\.pl\/\nchanged_files=0\n$/);
    const fmd = fs.readFileSync(summaryFile, 'utf8');
    assert.match(fmd, /^### mydevil-deploy: Deployment failed \(MDD-401\)\n/);
    assert.match(fmd, /\| prepare \| \*\*failed\*\* \|/);
    assert.match(fmd, /\| cleanup \| not run \| \|/);
    assert.match(fmd, /\*\*Error:\*\* MDD-401: ssh exited with 3/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e shared: seeded once, linked in every release, never copied; PHP gets the php_openbasedir command', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    const S = path.join(s.domain, 'public_html.shared');
    fs.mkdirSync(path.join(s.live, 'storage', 'app'), { recursive: true });
    fs.writeFileSync(path.join(s.live, 'storage', 'app', 'photo.jpg'), 'live');
    markManaged(s.live);
    fs.mkdirSync(path.join(d.ws, 'dist', 'storage', 'framework'), { recursive: true });
    fs.writeFileSync(path.join(d.ws, 'dist', 'storage', 'framework', '.gitkeep'), '');
    siteList(d, [['x.pl', 'php']]);
    const inputs = {
      INPUT_STRATEGY: 'atomic', INPUT_TARGET: '', INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: 'off',
      INPUT_SHARED: 'storage/\npublic/uploads/',
      // The application writes through the link while the release is being prepared.
      INPUT_PREPARE_COMMAND: 'test -L storage && echo built > storage/app/from-prepare.txt',
    };

    const r = runAction(d, inputs);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const physical = fs.realpathSync(S);
    assert.equal(fs.readlinkSync(path.join(s.live, 'storage')), path.join(physical, 'storage'));
    assert.equal(fs.readFileSync(path.join(s.live, 'storage', 'app', 'photo.jpg'), 'utf8'), 'live');
    assert.equal(fs.readFileSync(path.join(S, 'storage', 'app', 'from-prepare.txt'), 'utf8'), 'built\n');
    assert.ok(!fs.existsSync(path.join(S, 'storage', 'framework')), 'the live copy wins over the upload');
    assert.deepEqual(fs.readdirSync(path.join(S, 'public', 'uploads')), []);
    // The release that was live keeps its own real copy.
    assert.ok(fs.lstatSync(path.join(prevDir(s), 'storage')).isDirectory());
    const hint = `devil www options x.pl php_openbasedir ${physical.replace(/\.shared$/, '')}:${physical}`;
    assert.ok(r.stdout.includes(hint), r.stdout);

    // Second deployment: data written meanwhile is kept; no copy, no hint any more.
    fs.writeFileSync(path.join(S, 'storage', 'app', 'later.jpg'), 'later');
    const r2 = runAction(d, inputs);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'storage', 'app', 'later.jpg'), 'utf8'), 'later');
    assert.ok(fs.lstatSync(path.join(prevDir(s), 'storage')).isSymbolicLink(), 'the previous release links too');
    assert.doesNotMatch(r2.stdout, /php_openbasedir/);

    // A dry run does not list the shared paths as deleted.
    const dry = runAction(d, { ...inputs, INPUT_DRY_RUN: 'true' });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.doesNotMatch(dry.stdout, /deleting\s+storage/);
    assert.match(dry.stdout, /shared: dry run, would copy .*and link storage, public\/uploads to domains\/x\.pl\/public_html\.shared\//);

    for (const [extra, msg] of [
      [{ INPUT_STRATEGY: 'sync' }, /MDD-127: shared can only be used with strategy: atomic/],
      [{ INPUT_SHARED: 'storage\nstorage/app' }, /MDD-127: shared paths must not overlap/],
      [{ INPUT_PRESERVE: 'storage' }, /MDD-127: "storage" is both in shared and in preserve/],
    ]) {
      const bad = runAction(d, { ...inputs, ...extra });
      assert.equal(bad.status, 1);
      assert.match(bad.stdout, msg);
    }
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e rollback (action): a marker written on the server cannot add a workflow command to the log', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    // Anything running as the account (e.g. a compromised website) can write the markers next to the web root.
    for (const [dir, id, time] of [
      [s.live, '20261202-100000-aaaa\n::error::from the live marker', '2026-12-02T10:00:00Z'],
      [path.join(s.releases, '20261201-100000-bbbb'), '20261201-100000-bbbb', '2026-12-01T10:00:00Z\n::warning title=from the server::injected'],
    ]) {
      fs.mkdirSync(path.join(dir, '.mydevil-deploy'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.mydevil-deploy', 'release.json'), `${JSON.stringify({ id, time })}\n`);
    }
    const r = runAction(d, { INPUT_STRATEGY: 'atomic', INPUT_COMMAND: 'rollback', INPUT_HEALTH_URL: 'off', INPUT_DRY_RUN: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^Rollback: domains\/x\.pl\/public_html from release 20261202-100000-aaaa\?::error::from the live marker to 20261201-100000-bbbb \(2026-12-01T10:00:00Z\?::warning title=from the server::injected\)$/m);
    // The runner splits lines at \n and \r and trims leading space: no such line may start a workflow command.
    const injected = r.stdout.split(/\r\n|\r|\n/).filter((l) => /^\s*::(error|warning title=from the server)::/.test(l));
    assert.deepEqual(injected, []);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e rollback (action): an earlier release goes live again without an upload, and forward again with rollback_to', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.domain, { recursive: true });
    const base = { INPUT_STRATEGY: 'atomic', INPUT_AFTER_ACTIVATE_COMMAND: 'cat index.html > ../after.txt' };
    const idOf = (r) => /release_id=(\S+)/.exec(fs.readFileSync(path.join(d.root, 'out'), 'utf8'))?.[1] ?? assert.fail(r.stdout);
    const run = (inputs) => {
      fs.writeFileSync(path.join(d.root, 'out'), '');
      return runAction(d, { ...base, GITHUB_OUTPUT: path.join(d.root, 'out'), ...inputs });
    };

    // Nothing to roll back to after the first deployment.
    const first = run({});
    assert.equal(first.status, 0, first.stdout + first.stderr);
    const v1 = idOf(first);
    const none = run({ INPUT_COMMAND: 'rollback' });
    assert.equal(none.status, 1);
    assert.match(none.stdout, /MDD-408: No earlier release to roll back to/);

    fs.writeFileSync(path.join(d.ws, 'dist', 'index.html'), 'v2');
    const second = run({});
    assert.equal(second.status, 0, second.stdout + second.stderr);
    const v2 = idOf(second);

    // A dry run changes nothing.
    const dry = run({ INPUT_COMMAND: 'rollback', INPUT_DRY_RUN: 'true' });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, new RegExp(`Rollback: domains/x\\.pl/public_html from release ${v2} to ${v1}`));
    assert.match(dry.stdout, /activate: dry run, would swap .* keeping the live release in/);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'v2');

    const back = run({ INPUT_COMMAND: 'rollback' });
    assert.equal(back.status, 0, back.stdout + back.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'hello');
    assert.equal(fs.readFileSync(path.join(s.domain, 'after.txt'), 'utf8'), 'hello', 'after_activate_command ran after the swap');
    assert.equal(idOf(back), v1);
    assert.deepEqual(releaseIds(s), [v2]);
    assert.deepEqual(stepLines(back.stdout), [
      'run preflight', 'skip upload', 'skip shared', 'skip prepare', 'skip migrate', 'run activate',
      'run after_activate', 'skip restart', 'skip health', 'run cleanup',
    ]);
    assert.match(back.stdout, /upload: skipped \(rollback: the release is already on the server\)/);
    assert.match(back.stdout, new RegExp(`Rollback finished: release ${v1} is live\\.`));
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.live, '.mydevil-deploy', 'release.json'), 'utf8')).id, v1, 'its own marker');

    // Forward again: the default target is older than the live release, so the newer one needs rollback_to.
    const again = run({ INPUT_COMMAND: 'rollback' });
    assert.equal(again.status, 1);
    assert.match(again.stdout, /MDD-408/);
    const forward = run({ INPUT_COMMAND: 'rollback', INPUT_ROLLBACK_TO: v2 });
    assert.equal(forward.status, 0, forward.stdout + forward.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'v2');
    assert.ok(!fs.existsSync(path.join(s.domain, 'public_html.lock')), 'the lock is released');

    for (const [inputs, msg] of [
      [{ INPUT_COMMAND: 'undo' }, /MDD-128: command must be deploy or rollback/],
      [{ INPUT_ROLLBACK_TO: v1 }, /MDD-128: rollback_to needs command: rollback/],
      [{ INPUT_COMMAND: 'rollback', INPUT_ROLLBACK_TO: '../x' }, /MDD-128: rollback_to is not a release id/],
      [{ INPUT_COMMAND: 'rollback', INPUT_STRATEGY: 'sync' }, /MDD-128: rollback needs strategy: atomic/],
      [{ INPUT_COMMAND: 'rollback', INPUT_ROLLBACK_TO: '20261201-000000-zzzz' }, /MDD-408: Cannot roll back to 20261201-000000-zzzz/],
    ]) {
      const bad = run(inputs);
      assert.equal(bad.status, 1, JSON.stringify(inputs));
      assert.match(bad.stdout, msg);
    }
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'v2', 'failed rollbacks change nothing');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e health check on a PHP website: waits for opcache, then retries a wrong answer', { skip: !hasRsync }, async () => {
  // PHP answers from its previous compiled scripts for a moment after the files change: the first answer is stale.
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.writeHead(200).end(hits === 1 ? 'Demo OK - old' : 'Demo OK - new');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const d = setup();
  try {
    siteList(d, [['x.pl', 'php']]);
    fs.mkdirSync(siteDirs(d).domain, { recursive: true });
    const started = Date.now();
    const r = await runActionAsync(d, { INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: url, INPUT_HEALTH_EXPECT: 'new' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Waiting 3 s for PHP to pick up the new files \(opcache\)/);
    assert.match(r.stdout, /Health check: .*without the text "new"; PHP may still answer from the previous files, trying again/);
    assert.equal(hits, 2);
    assert.ok(Date.now() - started >= 6000, 'the wait and one retry delay');

    // Still wrong after every attempt: the error of the last answer.
    hits = 10;
    const bad = await runActionAsync(d, { INPUT_DOMAIN: 'x.pl', INPUT_HEALTH_URL: url, INPUT_HEALTH_EXPECT: 'missing' });
    assert.equal(bad.status, 1);
    assert.equal(hits, 13, 'three attempts');
    assert.match(bad.stdout, /::error::MDD-403: Health check failed: .* without the text "missing"/);
  } finally {
    server.close();
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e auto-rollback: a failed step after the swap brings the previous release back', { skip: !hasRsync }, async () => {
  const d = setup();
  // The "site": 404 while the second version is live, 200 otherwise.
  const s = siteDirs(d);
  const server = http.createServer((req, res) => {
    const live = fs.existsSync(path.join(s.live, 'index.html')) ? fs.readFileSync(path.join(s.live, 'index.html'), 'utf8') : '';
    res.writeHead(live === 'v2' ? 404 : 200).end(live);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    fs.mkdirSync(s.domain, { recursive: true });
    const summary = path.join(d.root, 'summary.md');
    const run = (inputs) => {
      fs.writeFileSync(summary, '');
      return runActionAsync(d, { INPUT_STRATEGY: 'atomic', INPUT_HEALTH_URL: url, GITHUB_STEP_SUMMARY: summary, ...inputs });
    };
    const liveId = () => JSON.parse(fs.readFileSync(path.join(s.live, '.mydevil-deploy', 'release.json'), 'utf8')).id;

    // The first deployment has nothing to go back to: it stays live and the job fails.
    fs.writeFileSync(path.join(d.ws, 'dist', 'index.html'), 'v2');
    const first = await run({});
    assert.equal(first.status, 1);
    assert.match(first.stdout, /::warning::No earlier release to roll back to: release \S+ stays live\./);
    assert.match(first.stdout, /::error::MDD-403: Health check failed/);
    const v0 = liveId();
    fs.writeFileSync(path.join(d.ws, 'dist', 'index.html'), 'hello');
    const ok = await run({});
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const v1 = liveId();

    // A failing health check: the previous release is live again, checked again, and the job still fails.
    fs.writeFileSync(path.join(d.ws, 'dist', 'index.html'), 'v2');
    const bad = await run({ INPUT_AFTER_ACTIVATE_COMMAND: 'cat index.html >> ../after.log; echo >> ../after.log' });
    assert.equal(bad.status, 1);
    assert.equal(liveId(), v1);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'hello');
    assert.match(bad.stdout, new RegExp(`::error::MDD-403: Health check failed: .* Rolled back: release ${v1} is live again\\.`));
    assert.match(bad.stdout, new RegExp(`::warning::Automatic rollback from release \\S+ to ${v1}: done`));
    assert.match(bad.stdout, /Health check response: HTTP 404[\s\S]*Health check response: HTTP 200/);
    assert.equal(fs.readFileSync(path.join(s.domain, 'after.log'), 'utf8'), 'v2\nhello\n', 'after_activate_command ran for both');
    const failed = releaseIds(s).find((id) => fs.existsSync(path.join(s.releases, id, '.mydevil-deploy', 'failed')));
    assert.ok(failed, 'the failed release is kept and marked');
    assert.equal(fs.readFileSync(path.join(s.releases, failed, 'index.html'), 'utf8'), 'v2');
    assert.match(fs.readFileSync(summary, 'utf8'), new RegExp(`\\| Rolled back to \\| ${v1} \\|`));
    // A plain rollback skips the failed release: its default target is the older v0 (never rolled back, so not marked).
    const plain = await run({ INPUT_COMMAND: 'rollback', INPUT_HEALTH_URL: 'off', INPUT_DRY_RUN: 'true' });
    assert.equal(plain.status, 0, plain.stdout + plain.stderr);
    assert.match(plain.stdout, new RegExp(`Rollback: domains/x\\.pl/public_html from release ${v1} to ${v0}`));

    // A failing after_activate_command, also after the rollback: reported, but no second rollback.
    const twice = await run({ INPUT_AFTER_ACTIVATE_COMMAND: 'exit 3', INPUT_HEALTH_URL: 'off' });
    assert.equal(twice.status, 1);
    assert.equal(liveId(), v1);
    assert.match(twice.stdout, new RegExp(`MDD-401: ssh exited with 3\\. Rolled back to release ${v1}, but a step after the rollback failed too \\(ssh exited with 3\\); check the site\\.`));
    assert.match(twice.stdout, /Automatic rollback from release \S+ to \S+: not completed/);

    // rollback_on_failure: false keeps the new release live.
    const off = await run({ INPUT_ROLLBACK_ON_FAILURE: 'false' });
    assert.equal(off.status, 1);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'v2');
    assert.doesNotMatch(off.stdout, /Automatic rollback/);
    const invalid = await run({ INPUT_ROLLBACK_ON_FAILURE: 'maybe' });
    assert.match(invalid.stdout, /MDD-102: rollback_on_failure must be true or false/);
  } finally {
    server.close();
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

const hasGit = spawnSync('git', ['--version']).status === 0;

/** Turns the test workspace into a git repository with one commit; returns a function that runs git in it. */
function gitRepo(d) {
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd: d.ws, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  fs.rmSync(path.join(d.ws, 'dist', '.git'), { recursive: true }); // the fixture's fake .git, which git refuses
  fs.writeFileSync(path.join(d.ws, '.gitattributes'), 'dist/sub export-ignore\n');
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  return git;
}

test('e2e source_git: uploads the last commit, honours export-ignore, refuses uncommitted changes', { skip: !hasRsync || !hasGit }, () => {
  const d = setup();
  try {
    const s = siteDirs(d);
    fs.mkdirSync(s.live, { recursive: true });
    const git = gitRepo(d);
    const head = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(d.ws, 'dist', 'untracked.txt'), 'local only');

    const r = runAction(d, { INPUT_SOURCE_GIT: 'true', GITHUB_SHA: head });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`source_git: uploading commit ${head}`));
    assert.match(r.stdout, /Deploy: dist\/ -> /, 'the label is the path inside the repository');
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'hello');
    assert.ok(!fs.existsSync(path.join(s.live, 'sub')), 'export-ignore applies');
    assert.ok(!fs.existsSync(path.join(s.live, 'untracked.txt')), 'untracked files are not part of the commit');
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.live, '.mydevil-deploy', 'release.json'), 'utf8')).commit, head);
    assert.deepEqual(fs.readdirSync(d.temp).filter((f) => f.startsWith('mydevil-deploy-git-')), [], 'the export is removed');

    // A change to a tracked file would not be uploaded: refused before anything changes on the server.
    fs.writeFileSync(path.join(d.ws, 'dist', 'index.html'), 'edited');
    const sshBefore = fs.readFileSync(d.log, 'utf8');
    const dirty = runAction(d, { INPUT_SOURCE_GIT: 'true' });
    assert.equal(dirty.status, 1);
    assert.match(dirty.stdout, /::error::MDD-206: source_git uploads the last commit, but 1 tracked file has uncommitted changes \(dist\/index\.html\)/);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'hello');
    assert.equal(fs.readFileSync(d.log, 'utf8'), sshBefore, 'no connection was made for the refused deployment');

    // Committed, it goes through.
    git('checkout', '--', 'dist/index.html');
    fs.writeFileSync(path.join(d.ws, 'dist', 'index.html'), 'v2');
    git('commit', '-q', '-am', 'second');
    const second = runAction(d, { INPUT_SOURCE_GIT: 'true' });
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.equal(fs.readFileSync(path.join(s.live, 'index.html'), 'utf8'), 'v2');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e source_git: a source outside a git repository is refused', { skip: !hasRsync || !hasGit }, () => {
  const d = setup();
  try {
    // HOME (d.root) is not a repository either; GIT_CEILING_DIRECTORIES keeps git from finding one above it.
    const r = runAction(d, { INPUT_SOURCE_GIT: 'true', GIT_CEILING_DIRECTORIES: path.dirname(d.root) });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /MDD-206: source_git: .* is not inside a git repository/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e config file in the action: environments, inputs win, empty inputs never hide the file, audit line', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const domains = path.join(d.remote, 'domains');
    for (const site of ['x.pl', 'staging.x.pl', 'input.x.pl']) fs.mkdirSync(path.join(domains, site, 'public_html'), { recursive: true });
    fs.mkdirSync(path.join(d.ws, 'dist', '.github'));
    fs.writeFileSync(path.join(d.ws, 'dist', '.github', 'ci.yml'), 'x');
    fs.rmSync(path.join(d.ws, 'dist', 'secret.env')); // with only the built-in exclude, the upload guard would stop it
    fs.writeFileSync(path.join(d.ws, 'mydevil-deploy.json'), JSON.stringify({
      host: 's1.mydevil.net', username: 'jan', known_hosts: 's1.mydevil.net ssh-ed25519 AAAAC3Nza', source: 'dist', strategy: 'sync',
      environments: {
        production: { target: 'domains/x.pl/public_html' },
        staging: { target: 'domains/staging.x.pl/public_html' },
      },
    }));
    // Only the key in the workflow; everything else from the file. Empty inputs are what the runner passes.
    const empty = {
      INPUT_HOST: '', INPUT_USERNAME: '', INPUT_KNOWN_HOSTS: '', INPUT_SOURCE: '', INPUT_TARGET: '',
      INPUT_STRATEGY: '', INPUT_EXCLUDE: '', INPUT_DELETE: '', INPUT_DRY_RUN: '', INPUT_PORT: '',
    };

    const none = runAction(d, empty);
    assert.equal(none.status, 1);
    assert.match(none.stdout, /::error::MDD-129: .*mydevil-deploy\.json has several environments \(production, staging\): choose one with --env/);

    const staging = runAction(d, { ...empty, INPUT_ENV: 'staging' });
    assert.equal(staging.status, 0, staging.stdout + staging.stderr);
    assert.match(staging.stdout, /^Config: mydevil-deploy\.json \(sha256 [0-9a-f]{12}\), environment staging$/m);
    assert.equal(fs.readFileSync(path.join(domains, 'staging.x.pl', 'public_html', 'index.html'), 'utf8'), 'hello');
    assert.ok(!fs.existsSync(path.join(domains, 'x.pl', 'public_html', 'index.html')));
    assert.ok(!fs.existsSync(path.join(domains, 'staging.x.pl', 'public_html', '.github')), 'the built-in exclude applies when no layer sets one');

    // An input set in the workflow wins over the file and its environment.
    const input = runAction(d, { ...empty, INPUT_ENV: 'production', INPUT_TARGET: 'domains/input.x.pl/public_html' });
    assert.equal(input.status, 0, input.stdout + input.stderr);
    assert.ok(fs.existsSync(path.join(domains, 'input.x.pl', 'public_html', 'index.html')));
    assert.ok(!fs.existsSync(path.join(domains, 'x.pl', 'public_html', 'index.html')));

    // The whole workspace as the source: the config file stays out of the web root.
    const whole = runAction(d, { ...empty, INPUT_ENV: 'production', INPUT_SOURCE: '.' });
    assert.equal(whole.status, 0, whole.stdout + whole.stderr);
    assert.equal(fs.readFileSync(path.join(domains, 'x.pl', 'public_html', 'dist', 'index.html'), 'utf8'), 'hello');
    assert.ok(!fs.existsSync(path.join(domains, 'x.pl', 'public_html', 'mydevil-deploy.json')), 'the config file is never uploaded');

    for (const [inputs, msg] of [
      [{ ...empty, INPUT_CONFIG: 'missing.json' }, /MDD-115: Config file not found: missing\.json/],
      [{ ...empty, INPUT_CONFIG: '../outside.json' }, /MDD-115: The config file must be inside the workspace: \.\.\/outside\.json/],
      [{ ...empty, INPUT_ENV: 'dev' }, /MDD-129: No environment dev in .*; it has: production, staging/],
    ]) {
      const bad = runAction(d, inputs);
      assert.equal(bad.status, 1, JSON.stringify(inputs));
      assert.match(bad.stdout, msg);
    }
    // Neither the workflow nor the file: the message says where it can go.
    fs.rmSync(path.join(d.ws, 'mydevil-deploy.json'));
    const missing = runAction(d, { ...empty, INPUT_TARGET: 'domains/x.pl/public_html', INPUT_KNOWN_HOSTS: 's1.mydevil.net ssh-ed25519 AAAAC3Nza' });
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /::error::MDD-101: Missing required input: host \(set it in the workflow or in the config file\)/);
    assert.doesNotMatch(missing.stdout, /^Config:/m, 'no file, no audit line');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('e2e presets: each mini-app deploys with its preset, pinned runtimes and the website type checked', { skip: !hasRsync }, () => {
  const APPS = path.join(import.meta.dirname, 'fixtures', 'apps');
  // Inputs left empty, as the runner passes them, so that the file and its preset decide.
  const empty = {
    INPUT_SOURCE: '', INPUT_TARGET: '', INPUT_STRATEGY: '', INPUT_EXCLUDE: '', INPUT_DELETE: '', INPUT_DRY_RUN: '',
    INPUT_HEALTH_URL: 'off',
  };
  for (const [preset, type, dir] of [['static@1', 'php', 'public_html'], ['php@1', 'php', 'public_html'], ['node@1', 'nodejs', 'public_nodejs']]) {
    const d = setup();
    try {
      fs.rmSync(d.ws, { recursive: true });
      fs.cpSync(path.join(APPS, preset.split('@')[0]), d.ws, { recursive: true });
      fs.writeFileSync(path.join(d.ws, 'mydevil-deploy.json'), JSON.stringify({ preset, domain: 'x.pl' }));
      fs.mkdirSync(path.join(d.remote, 'domains', 'x.pl'), { recursive: true });
      siteList(d, [['x.pl', type]]);
      const r = runAction(d, empty);
      assert.equal(r.status, 0, `${preset}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, new RegExp(`^Config: mydevil-deploy\\.json \\(sha256 [0-9a-f]{12}\\), preset ${preset}`, 'm'));
      const live = path.join(d.remote, 'domains', 'x.pl', dir);
      const args = (tool) => (fs.existsSync(path.join(d.remote, `${tool}.args`)) ? fs.readFileSync(path.join(d.remote, `${tool}.args`), 'utf8') : '');
      // Commands run inside the new release (its directory name is the release id).
      const release = /^\d{8}-\d{6}-[0-9a-z]{4} /;
      if (preset === 'static@1') {
        assert.equal(fs.readFileSync(path.join(live, 'index.html'), 'utf8'), '<!doctype html><title>static</title>\n');
        assert.ok(!fs.existsSync(path.join(live, 'package.json')), 'only dist/ is uploaded');
      } else if (preset === 'php@1') {
        assert.ok(fs.existsSync(path.join(live, 'index.php')));
        assert.match(args('php84'), release);
        assert.match(args('php84'), new RegExp(`${d.bin}/composer install --no-dev --optimize-autoloader --no-interaction$`, 'm'));
      } else {
        assert.ok(fs.existsSync(path.join(live, 'app.js')));
        assert.match(args('npm24'), release);
        assert.match(args('npm24'), / ci --omit=dev$/m);
        assert.equal(fs.readFileSync(path.join(d.remote, 'devil.log'), 'utf8').trim(), 'devil www restart x.pl');
      }

      // The same preset on a website of another type stops in preflight, before the upload.
      siteList(d, [['x.pl', type === 'php' ? 'nodejs' : 'php']]);
      const wrong = runAction(d, empty);
      assert.equal(wrong.status, 1);
      assert.match(wrong.stdout, new RegExp(`::error::MDD-410: x\\.pl is a "\\w+" website, but preset ${preset} is made for "${type}" websites`));
      assert.doesNotMatch(wrong.stdout, /::group::upload/);
    } finally {
      fs.rmSync(d.root, { recursive: true, force: true });
    }
  }
});

test('e2e presets (Laravel, WordPress): shared paths, commands with pinned PHP, themes synced in place', { skip: !hasRsync }, () => {
  const APPS = path.join(import.meta.dirname, 'fixtures', 'apps');
  const empty = {
    INPUT_SOURCE: '', INPUT_TARGET: '', INPUT_STRATEGY: '', INPUT_EXCLUDE: '', INPUT_DELETE: '', INPUT_DRY_RUN: '',
    INPUT_HEALTH_URL: 'off',
  };
  const deploy = (app, config, inputs = {}) => {
    const d = setup();
    fs.rmSync(d.ws, { recursive: true });
    fs.cpSync(path.join(APPS, app), d.ws, { recursive: true });
    fs.writeFileSync(path.join(d.ws, 'mydevil-deploy.json'), JSON.stringify({ domain: 'x.pl', ...config }));
    fs.mkdirSync(path.join(d.remote, 'domains', 'x.pl'), { recursive: true });
    siteList(d, [['x.pl', 'php']]);
    return { d, r: () => runAction(d, { ...empty, ...inputs }) };
  };
  const pub = (d) => path.join(d.remote, 'domains', 'x.pl', 'public_html');
  const shared = (d) => path.join(d.remote, 'domains', 'x.pl', 'public_html.shared');

  // Laravel: the whole app in public_html, a root .htaccess into public/, storage/ and .env shared, PHP 8.4.
  let { d, r } = deploy('laravel', { preset: 'laravel@1' });
  try {
    const res = r();
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(fs.readFileSync(path.join(pub(d), '.htaccess'), 'utf8'), 'RewriteEngine On\nRewriteRule ^(?!public/)(.*)$ public/$1 [L]\n');
    assert.ok(fs.lstatSync(path.join(pub(d), 'storage')).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(shared(d), 'storage', 'logs', '.gitignore')), 'storage/ seeded from the upload');
    assert.ok(fs.lstatSync(path.join(pub(d), '.env')).isSymbolicLink());
    assert.ok(!fs.existsSync(path.join(shared(d), '.env')), 'the local .env is never uploaded');
    assert.match(res.stdout, /::warning::shared: \.env exists nowhere yet; the release links to \S+\/public_html\.shared\/\.env/);
    const calls = fs.readFileSync(path.join(d.remote, 'php84.args'), 'utf8').trim().split('\n').map((l) => l.replace(/^\S+ /, ''));
    assert.deepEqual(calls, [
      `${d.bin}/composer install --no-dev --optimize-autoloader --no-interaction`,
      'artisan migrate --force',
      'artisan config:cache', 'artisan route:cache', 'artisan view:cache', 'artisan queue:restart',
    ]);
    // after_activate runs in the live directory, the rest in the new release.
    const dirs = fs.readFileSync(path.join(d.remote, 'php84.args'), 'utf8').trim().split('\n').map((l) => l.split(' ')[0]);
    assert.match(dirs[0], /^\d{8}-\d{6}-[0-9a-z]{4}$/);
    assert.deepEqual(dirs.slice(2), ['public_html', 'public_html', 'public_html', 'public_html']);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }

  // WordPress: wp-config.php and uploads stay on the server, the local ones are never uploaded.
  ({ d, r } = deploy('wordpress', { preset: 'wordpress@1' }));
  try {
    const res = r();
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.ok(fs.existsSync(path.join(pub(d), 'wp-includes', 'version.php')));
    assert.ok(fs.lstatSync(path.join(pub(d), 'wp-config.php')).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(pub(d), 'wp-content', 'uploads')).isSymbolicLink());
    assert.ok(!fs.existsSync(path.join(shared(d), 'wp-config.php')), 'the local wp-config.php is never uploaded');
    assert.deepEqual(fs.readdirSync(path.join(shared(d), 'wp-content', 'uploads')), [], 'local uploads are never uploaded');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }

  // A theme: synced into its directory of the live site; without that target the preset refuses to run.
  for (const [app, kind] of [['wordpress-theme', 'themes'], ['wordpress-plugin', 'plugins']]) {
    const target = `domains/x.pl/public_html/wp-content/${kind}/example`;
    ({ d, r } = deploy(app, { preset: `${app}@1` }));
    try {
      const none = r();
      assert.equal(none.status, 1);
      assert.match(none.stdout, new RegExp(`::error::MDD-132: preset ${app}@1 needs target like`));
      fs.mkdirSync(path.join(d.remote, target), { recursive: true });
      fs.writeFileSync(path.join(pub(d), 'index.php'), 'site');
      const res = runAction(d, { ...empty, INPUT_TARGET: target });
      assert.equal(res.status, 0, res.stdout + res.stderr);
      assert.ok(fs.existsSync(path.join(d.remote, target, app === 'wordpress-theme' ? 'style.css' : 'example-plugin.php')));
      assert.equal(fs.readFileSync(path.join(pub(d), 'index.php'), 'utf8'), 'site', 'the rest of the site is untouched');
      assert.ok(!fs.existsSync(path.join(d.remote, 'domains', 'x.pl', 'public_html.releases')), 'synced in place');
    } finally {
      fs.rmSync(d.root, { recursive: true, force: true });
    }
  }
});

test('e2e preset django@1: a venv per release from the server pip, migrations before the swap, restart', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.rmSync(d.ws, { recursive: true });
    fs.cpSync(path.join(import.meta.dirname, 'fixtures', 'apps', 'django'), d.ws, { recursive: true });
    fs.writeFileSync(path.join(d.ws, 'mydevil-deploy.json'), JSON.stringify({ preset: 'django@1', domain: 'x.pl' }));
    fs.mkdirSync(path.join(d.remote, 'domains', 'x.pl'), { recursive: true });
    siteList(d, [['x.pl', 'python']]);
    const empty = {
      INPUT_SOURCE: '', INPUT_TARGET: '', INPUT_STRATEGY: '', INPUT_EXCLUDE: '', INPUT_DELETE: '', INPUT_DRY_RUN: '',
      INPUT_HEALTH_URL: 'off',
    };
    const r = runAction(d, empty);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const live = path.join(d.remote, 'domains', 'x.pl', 'public_python');
    const read = (f) => fs.readFileSync(path.join(d.remote, f), 'utf8').trim().split('\n');
    const release = /^\d{8}-\d{6}-[0-9a-z]{4}$/;
    // The venv of the release, filled by the server's pip for it, then Django's own commands with its python.
    const [py] = read('python3.13.args');
    assert.match(py.split(' ')[0], release);
    assert.equal(py.replace(/^\S+ /, ''), '-m venv --clear --without-pip venv');
    const [pip] = read('pip.args');
    assert.equal(pip.replace(/^\S+ /, ''), '--python venv/bin/python install --no-input --disable-pip-version-check -r requirements.txt');
    assert.deepEqual(read('venv-python.args').map((l) => l.replace(/^\S+ /, '')), ['manage.py collectstatic --noinput', 'manage.py migrate --noinput']);
    assert.ok(read('venv-python.args').every((l) => release.test(l.split(' ')[0])), 'both run in the new release, before the swap');
    assert.ok(fs.existsSync(path.join(live, 'passenger_wsgi.py')));
    assert.ok(fs.lstatSync(path.join(live, 'public', 'media')).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(live, '.env')).isSymbolicLink());
    assert.ok(!fs.existsSync(path.join(d.remote, 'domains', 'x.pl', 'public_python.shared', '.env')), 'the local .env is never uploaded');
    assert.equal(fs.readFileSync(path.join(d.remote, 'devil.log'), 'utf8').trim(), 'devil www restart x.pl');

    // Without passenger_wsgi.py the release stops before anything goes live.
    fs.rmSync(path.join(d.ws, 'passenger_wsgi.py'));
    const none = runAction(d, empty);
    assert.equal(none.status, 1);
    assert.match(none.stdout + none.stderr, /django@1 needs passenger_wsgi\.py in the project root/);
    assert.ok(fs.existsSync(path.join(live, 'passenger_wsgi.py')), 'the live release is untouched');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

