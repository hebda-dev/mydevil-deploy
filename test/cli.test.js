// Network-free tests of the CLI (bin/mydevil-deploy.js): "ssh" is replaced with a script that runs the
// remote command locally (with $HOME set to the "server" directory), so the real rsync syncs files.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI = path.join(import.meta.dirname, '..', 'bin', 'mydevil-deploy.js');
const FAKE_KEY_BODY = Buffer.concat([
  Buffer.from('openssh-key-v1\0', 'latin1'),
  Buffer.from([0, 0, 0, 4]),
  Buffer.from('none', 'latin1'),
  Buffer.from('FAKE-KEY-MATERIAL-FOR-TESTS', 'latin1'),
]).toString('base64');
const FAKE_KEY = `-----BEGIN OPENSSH PRIVATE KEY-----\n${FAKE_KEY_BODY}\n-----END OPENSSH PRIVATE KEY-----`;
const KNOWN_HOSTS = 's1.mydevil.net ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeHostKeyForTestsOnly000000000000000000';

const hasRsync = spawnSync('rsync', ['--version']).status === 0;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-'));
  const d = { root, log: path.join(root, 'ssh.log'), envLog: path.join(root, 'ssh.env') };
  for (const n of ['project', 'remote', 'temp', 'bin']) {
    d[n] = path.join(root, n);
    fs.mkdirSync(d[n]);
  }
  fs.writeFileSync(
    path.join(d.bin, 'ssh'),
    `#!/bin/sh
echo "$@" >> '${d.log}'
env >> '${d.envLog}'
# ssh -G prints the configuration for a host (doctor resolves a ~/.ssh/config alias with it); ssh-G.txt plays it.
if [ "$1" = "-G" ]; then cat '${root}/ssh-G.txt' 2>/dev/null; exit 0; fi
case "$*" in *StrictHostKeyChecking=yes*) ;; *) echo "missing StrictHostKeyChecking" >&2; exit 99;; esac
while [ $# -gt 0 ]; do
  case "$1" in
    -F|-i|-p|-o|-l) shift 2 ;;
    -T|--) shift ;;
    *) break ;;
  esac
done
shift # user@host
# /usr/local/bin on the "server" (runtime binaries, as in doctor) is the bin directory of the test.
cd '${d.remote}' && HOME='${d.remote}' exec sh -c "$(printf '%s' "$*" | sed 's#/usr/local/bin/#${d.bin}/#g')"
`,
    { mode: 0o755 },
  );
  for (const site of ['example.com', 'other.com']) fs.mkdirSync(path.join(d.remote, 'domains', site), { recursive: true });
  fs.mkdirSync(path.join(d.project, 'dist', '.git'), { recursive: true });
  fs.mkdirSync(path.join(d.project, '.github'));
  fs.writeFileSync(path.join(d.project, 'dist', 'index.html'), 'hello');
  fs.writeFileSync(path.join(d.project, 'dist', '.git', 'config'), '[core]');
  fs.writeFileSync(path.join(d.project, '.github', 'ci.yml'), 'x');
  return d;
}

function cli(d, args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: d.project,
    encoding: 'utf8',
    env: { PATH: `${d.bin}:${process.env.PATH}`, HOME: d.root, TMPDIR: d.temp, ...env },
  });
}

// Written for strategy sync; the atomic default is tested end to end in test/e2e.test.js.
const BASE = ['--host', 's1.mydevil.net', '--username', 'login', '--target', 'domains/example.com/public_html', '--strategy', 'sync'];

test('CLI --help and --version', () => {
  const d = setup();
  const help = cli(d, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: mydevil-deploy/);
  const version = cli(d, ['--version']);
  assert.equal(version.stdout.trim(), JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'))).version);
});

test('CLI rejects unknown options and invalid settings before touching the server', () => {
  const d = setup();
  const unknown = cli(d, [...BASE, '--bogus']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown option '--bogus'/);
  const shallow = cli(d, ['--host', 's1.mydevil.net', '--username', 'login', '--target', 'domains', '--strategy', 'sync', '--delete']);
  assert.equal(shallow.status, 1);
  assert.match(shallow.stderr, /too shallow/);
  const outside = cli(d, [...BASE, '--source', '..']);
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /inside the current directory/);
  assert.equal(fs.existsSync(d.log), false);
});

test('CLI uses the local ssh setup (agent, config) with strict host keys', { skip: !hasRsync }, () => {
  const d = setup();
  const r = cli(d, [...BASE, '--source', 'dist', '--prepare-command', 'echo done > post.txt'], {
    SSH_AUTH_SOCK: '/tmp/agent.sock',
    MYDEVIL_UNRELATED_SECRET: 'nope',
  });
  assert.equal(r.status, 0, r.stderr);
  const target = path.join(d.remote, 'domains', 'example.com', 'public_html');
  assert.equal(fs.readFileSync(path.join(target, 'index.html'), 'utf8'), 'hello');
  assert.equal(fs.existsSync(path.join(target, '.git')), false);
  assert.equal(fs.readFileSync(path.join(d.remote, 'post.txt'), 'utf8').trim(), 'done');
  const log = fs.readFileSync(d.log, 'utf8');
  assert.match(log, /PasswordAuthentication=no/);
  assert.doesNotMatch(log, /IdentityAgent=none|-F \/dev\/null/);
  const env = fs.readFileSync(d.envLog, 'utf8');
  assert.match(env, /^SSH_AUTH_SOCK=\/tmp\/agent\.sock$/m);
  assert.doesNotMatch(env, /MYDEVIL_UNRELATED_SECRET/);
  assert.doesNotMatch(r.stdout, /::stop-commands::/);
});

test('CLI --identity and --known-hosts pin the key and the known_hosts file', { skip: !hasRsync }, () => {
  const d = setup();
  const key = path.join(d.root, 'id_test');
  const kh = path.join(d.root, 'kh');
  fs.writeFileSync(key, FAKE_KEY, { mode: 0o600 });
  fs.writeFileSync(kh, KNOWN_HOSTS);
  const r = cli(d, [...BASE, '--source', 'dist', '-i', key, '--known-hosts', kh]);
  assert.equal(r.status, 0, r.stderr);
  const log = fs.readFileSync(d.log, 'utf8');
  assert.match(log, new RegExp(`-i ${key} -o IdentitiesOnly=yes`));
  assert.match(log, new RegExp(`UserKnownHostsFile=${kh}`));
  const missing = cli(d, [...BASE, '-i', path.join(d.root, 'nope')]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Identity file not found/);
});

test('CLI --config file, overridden by the command line; secrets and typos are rejected', { skip: !hasRsync }, () => {
  const d = setup();
  const cfg = path.join(d.project, 'mydevil-deploy.json');
  fs.writeFileSync(
    cfg,
    JSON.stringify({ host: 's1.mydevil.net', username: 'login', target: 'domains/example.com/public_html', source: 'dist', dry_run: true }),
  );
  const r = cli(d, ['-c', cfg, '--target', 'domains/other.com/public_html']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Dry run: dist\/ -> s1\.mydevil\.net:domains\/other\.com\/public_html\//);
  assert.equal(fs.existsSync(path.join(d.remote, 'domains', 'other.com', 'public_html', 'index.html')), false);

  fs.writeFileSync(cfg, JSON.stringify({ host: 's1.mydevil.net', ssh_private_key: 'x' }));
  assert.match(cli(d, ['-c', cfg]).stderr, /ssh_private_key must not be stored in a config file/);
  fs.writeFileSync(cfg, JSON.stringify({ hots: 's1.mydevil.net' }));
  assert.match(cli(d, ['-c', cfg]).stderr, /Unknown setting in .*: hots/);
});

test('CLI never uploads the config file (default name and the one in use), and removes a copy with --delete', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const settings = { host: 's1.mydevil.net', username: 'login', target: 'domains/example.com/public_html', strategy: 'sync', delete: true };
    fs.writeFileSync(path.join(d.project, 'mydevil-deploy.json'), JSON.stringify(settings));
    fs.mkdirSync(path.join(d.project, 'deploy'));
    fs.writeFileSync(path.join(d.project, 'deploy', 'prod[1].json'), JSON.stringify(settings));
    const live = path.join(d.remote, 'domains', 'example.com', 'public_html');
    fs.mkdirSync(live, { recursive: true });
    fs.writeFileSync(path.join(live, 'mydevil-deploy.json'), 'uploaded by an earlier version');

    const r = cli(d, ['-c', path.join('deploy', 'prod[1].json')]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(live, 'dist', 'index.html'), 'utf8'), 'hello');
    assert.equal(fs.existsSync(path.join(live, 'mydevil-deploy.json')), false, 'the default name is hidden and the old copy deleted');
    assert.equal(fs.existsSync(path.join(live, 'deploy', 'prod[1].json')), false, 'the file in use is hidden');

    // Atomic (the default): not in the release either.
    fs.writeFileSync(path.join(d.project, 'mydevil-deploy.json'), JSON.stringify({ ...settings, strategy: 'atomic', delete: false, target: 'domains/other.com/public_html' }));
    const atomic = cli(d, ['-c', 'mydevil-deploy.json']);
    assert.equal(atomic.status, 0, atomic.stderr);
    const release = path.join(d.remote, 'domains', 'other.com', 'public_html');
    assert.equal(fs.readFileSync(path.join(release, 'dist', 'index.html'), 'utf8'), 'hello');
    assert.equal(fs.existsSync(path.join(release, 'mydevil-deploy.json')), false);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('CLI reads ./mydevil-deploy.json without --config, as the action does; --config picks another file', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const base = { host: 's1.mydevil.net', username: 'login', source: 'dist', strategy: 'sync' };
    fs.writeFileSync(path.join(d.project, 'mydevil-deploy.json'), JSON.stringify({ ...base, target: 'domains/example.com/public_html' }));
    fs.writeFileSync(path.join(d.project, 'other.json'), JSON.stringify({ ...base, target: 'domains/other.com/public_html' }));

    const r = cli(d, []);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Config: mydevil-deploy\.json \(found in the current directory\)$/m);
    assert.equal(fs.readFileSync(path.join(d.remote, 'domains', 'example.com', 'public_html', 'index.html'), 'utf8'), 'hello');

    // config print stays plain JSON (no Config line), from the same file.
    const print = cli(d, ['config', 'print']);
    assert.equal(print.status, 0, print.stderr);
    assert.equal(JSON.parse(print.stdout).target, 'domains/example.com/public_html');

    const other = cli(d, ['-c', 'other.json']);
    assert.equal(other.status, 0, other.stderr);
    assert.doesNotMatch(other.stdout, /^Config:/m);
    assert.ok(fs.existsSync(path.join(d.remote, 'domains', 'other.com', 'public_html', 'index.html')));

    assert.match(cli(d, ['-c', 'missing.json']).stderr, /MDD-115/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('CLI CI mode (MYDEVIL_SSH_KEY): isolated ssh, temporary key removed, workflow commands blocked', { skip: !hasRsync }, () => {
  const d = setup();
  const noHosts = cli(d, [...BASE], { MYDEVIL_SSH_KEY: FAKE_KEY });
  assert.equal(noHosts.status, 1);
  assert.match(noHosts.stderr, /requires MYDEVIL_KNOWN_HOSTS/);

  const r = cli(d, [...BASE, '--source', 'dist'], {
    MYDEVIL_SSH_KEY: FAKE_KEY,
    MYDEVIL_KNOWN_HOSTS: KNOWN_HOSTS,
    GITHUB_ACTIONS: 'true',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const log = fs.readFileSync(d.log, 'utf8');
  assert.match(log, /-F \/dev\/null/);
  assert.match(log, /IdentityAgent=none/);
  assert.match(r.stdout, /::add-mask::/);
  assert.match(r.stdout, /::stop-commands::[0-9a-f]{32}/);
  const sshEnv = fs.readFileSync(d.envLog, 'utf8');
  assert.doesNotMatch(sshEnv, /MYDEVIL_SSH_KEY/);
  assert.ok(!sshEnv.includes(FAKE_KEY_BODY), 'the key (its base64 body, as the variable holds it) never reaches ssh');
  assert.deepEqual(fs.readdirSync(d.temp).filter((n) => n.startsWith('mydevil-deploy-')), []);
});

test('CLI --json in GitHub Actions: workflow commands on stderr, stdout only JSON and never the key', { skip: !hasRsync }, () => {
  const d = setup();
  const env = { MYDEVIL_SSH_KEY: FAKE_KEY, MYDEVIL_KNOWN_HOSTS: KNOWN_HOSTS, GITHUB_ACTIONS: 'true' };
  // A failed deployment: the key is masked and the error reported, both where the runner reads them.
  const r = cli(d, [...BASE, '--source', 'dist', '--json', '--prepare-command', 'exit 3'], env);
  assert.equal(r.status, 1);
  for (const line of r.stdout.split('\n').filter(Boolean)) assert.doesNotThrow(() => JSON.parse(line), line);
  assert.ok(!r.stdout.includes(FAKE_KEY_BODY), 'a workflow that saves the JSON lines must never save the key');
  assert.match(r.stderr, new RegExp(`::add-mask::${FAKE_KEY_BODY.replace(/[+/]/g, '\\$&')}`));
  assert.match(r.stderr, /::stop-commands::[0-9a-f]{32}/);
  assert.match(r.stderr, /::error::MDD-401: ssh exited with 3/);
  fs.rmSync(d.root, { recursive: true, force: true });
});

test('CLI never uploads group- or world-writable modes (local umask 002)', { skip: !hasRsync }, () => {
  const d = setup();
  const src = path.join(d.project, 'dist');
  fs.mkdirSync(path.join(src, 'sub'));
  fs.writeFileSync(path.join(src, 'sub', 'run.sh'), '#!/bin/sh\n');
  fs.chmodSync(path.join(src, 'sub', 'run.sh'), 0o777);
  fs.chmodSync(path.join(src, 'index.html'), 0o666);
  fs.chmodSync(path.join(src, 'sub'), 0o777);
  fs.chmodSync(src, 0o775);
  const target = path.join(d.remote, 'domains', 'example.com', 'public_html');
  // A loose mode already on the server (from an earlier deployment) is tightened too.
  fs.mkdirSync(target);
  fs.chmodSync(target, 0o777);
  const r = cli(d, [...BASE, '--source', 'dist']);
  assert.equal(r.status, 0, r.stderr);
  const mode = (p) => fs.statSync(path.join(target, p)).mode & 0o777;
  assert.equal(mode('.'), 0o755);
  assert.equal(mode('sub'), 0o755);
  assert.equal(mode('index.html'), 0o644);
  assert.equal(mode('sub/run.sh'), 0o755, 'execute bits are kept');
});

test('CLI accepts a ~/.ssh/config Host alias in local mode only', { skip: !hasRsync }, () => {
  const d = setup();
  const r = cli(d, ['--host', 'mydevil', '--username', 'login', '--target', 'domains/example.com/public_html', '--source', 'dist']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(d.log, 'utf8'), /-l login mydevil rsync --server /);
  assert.equal(fs.readFileSync(path.join(d.remote, 'domains', 'example.com', 'public_html', 'index.html'), 'utf8'), 'hello');
  // With MYDEVIL_SSH_KEY ~/.ssh/config is ignored, so an alias could never resolve.
  const ci = cli(d, ['--host', 'mydevil', '--username', 'login', '--target', 'domains/example.com/public_html'], {
    MYDEVIL_SSH_KEY: FAKE_KEY,
    MYDEVIL_KNOWN_HOSTS: KNOWN_HOSTS,
  });
  assert.equal(ci.status, 1);
  assert.match(ci.stderr, /Invalid host: mydevil/);
  assert.match(cli(d, ['--host=-oProxyCommand=x', '--username', 'login', '--target', 'domains/example.com/public_html']).stderr, /Invalid host/);
});

test('CLI rejects renamed options and config keys with the new name', () => {
  const d = setup();
  try {
    for (const [args, hint] of [
      [['--atomic'], '--atomic is now --strategy atomic'],
      [['--post-deploy-command', 'x'], '--post-deploy-command is now --prepare-command'],
      [['--warmup-url=https://example.com/'], '--warmup-url is now --health-url'],
    ]) {
      const r = cli(d, [...BASE, ...args]);
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`MDD-122: ${hint}`));
    }
    const file = path.join(d.project, 'old.json');
    fs.writeFileSync(file, JSON.stringify({ post_deploy_command: 'npm ci' }));
    const r = cli(d, [...BASE, '--config', file]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /MDD-122: post_deploy_command in .*old\.json is now prepare_command/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('CLI --json: events, warnings and a summary as JSON lines on stdout; logs and rsync output on stderr', { skip: !hasRsync }, () => {
  const d = setup();
  fs.writeFileSync(path.join(d.project, 'dist', 'app.js.map'), '{}');
  const lines = (out) => out.trim().split('\n').map((l) => JSON.parse(l));

  const ok = cli(d, [...BASE, '--source', 'dist', '--json']);
  assert.equal(ok.status, 0, ok.stderr);
  const events = lines(ok.stdout);
  assert.deepEqual(events[0], { type: 'step_start', step: 'preflight', index: 1, total: 10 });
  assert.ok(events.some((e) => e.type === 'step_skip' && e.step === 'shared' && e.reason === 'only with strategy: atomic'));
  assert.ok(events.some((e) => e.type === 'warning' && /app\.js\.map/.test(e.message)));
  const summary = events.at(-1);
  assert.equal(summary.type, 'summary');
  assert.equal(summary.ok, true);
  assert.equal(summary.changed_files, 2, ok.stderr);
  assert.equal(summary.target, 'domains/example.com/public_html/');
  assert.deepEqual(summary.steps.map((s) => s.status), ['done', 'done', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped', 'done']);
  assert.match(ok.stderr, /Deploy: dist\/ -> s1\.mydevil\.net:domains\/example\.com\/public_html/);
  assert.match(ok.stderr, /<f\+{9,} index\.html/);

  // A failing step: step_end with its code, an error event, and a summary with the steps that did not run.
  const failed = cli(d, [...BASE, '--source', 'dist', '--json', '--prepare-command', 'exit 3']);
  assert.equal(failed.status, 1);
  const fe = lines(failed.stdout);
  assert.ok(fe.some((e) => e.type === 'step_end' && e.step === 'prepare' && e.ok === false && e.code === 'MDD-401'));
  const fs2 = fe.find((e) => e.type === 'summary');
  assert.equal(fs2.ok, false);
  assert.deepEqual(fs2.error, { code: 'MDD-401', message: 'ssh exited with 3' });
  assert.equal(fs2.steps.find((s) => s.step === 'prepare').status, 'failed');
  assert.equal(fs2.steps.find((s) => s.step === 'cleanup').status, 'not_run');
  assert.deepEqual(fe.at(-1), { type: 'error', code: 'MDD-401', message: 'ssh exited with 3' });

  // Even an error in the options is a JSON line.
  const bad = cli(d, ['--json', '--bogus']);
  assert.equal(bad.status, 1);
  const [err] = lines(bad.stdout);
  assert.equal(err.type, 'error');
  assert.equal(err.code, 'MDD-118');
  fs.rmSync(d.root, { recursive: true, force: true });
});

test('CLI releases and rollback: a table or JSON, a question without --yes, --to', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const atomic = ['--host', 's1.mydevil.net', '--username', 'login', '--target', 'domains/example.com/public_html', '--source', 'dist'];
    const ids = [];
    for (const content of ['v1', 'v2']) {
      fs.writeFileSync(path.join(d.project, 'dist', 'index.html'), content);
      const r = cli(d, [...atomic, '--json']);
      assert.equal(r.status, 0, r.stderr);
      ids.push(JSON.parse(r.stdout.trim().split('\n').at(-1)).release_id);
    }
    const live = path.join(d.remote, 'domains', 'example.com', 'public_html');

    const table = cli(d, ['releases', ...atomic]);
    assert.equal(table.status, 0, table.stderr);
    const lines = table.stdout.trimEnd().split('\n');
    assert.match(lines[0], /^ {2}ID +TIME +COMMIT$/);
    assert.match(lines[1], new RegExp(`^\\* ${ids[1]} .* live$`));
    assert.match(lines[2], new RegExp(`^  ${ids[0]} `));
    const json = JSON.parse(cli(d, ['releases', ...atomic, '--json']).stdout);
    assert.equal(json.type, 'releases');
    assert.deepEqual(json.releases.map((r) => [r.id, r.live]), [[ids[1], true], [ids[0], false]]);

    // No terminal and no --yes: refused before anything is changed.
    const ask = cli(d, ['rollback', ...atomic]);
    assert.equal(ask.status, 1);
    assert.match(ask.stderr, /MDD-409: rollback asks for confirmation in a terminal; pass --yes/);
    assert.equal(fs.readFileSync(path.join(live, 'index.html'), 'utf8'), 'v2');

    const back = cli(d, ['rollback', '--yes', ...atomic]);
    assert.equal(back.status, 0, back.stderr);
    assert.match(back.stdout, new RegExp(`Rollback: domains/example\\.com/public_html from release ${ids[1]} to ${ids[0]}`));
    assert.equal(fs.readFileSync(path.join(live, 'index.html'), 'utf8'), 'v1');

    const forward = cli(d, ['rollback', '-y', '--to', ids[1], ...atomic, '--json']);
    assert.equal(forward.status, 0, forward.stderr);
    assert.equal(JSON.parse(forward.stdout.trim().split('\n').at(-1)).release_id, ids[1]);
    assert.equal(fs.readFileSync(path.join(live, 'index.html'), 'utf8'), 'v2');

    const bad = cli(d, ['rollback', '--yes', '--to', 'a/b', ...atomic]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /MDD-128: --to is not a release id/);
    const unknown = cli(d, ['releases', '--to', 'x', ...atomic]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /MDD-118/);
    const sync = cli(d, ['releases', ...atomic, '--strategy', 'sync']);
    assert.match(sync.stderr, /MDD-128: releases needs strategy: atomic/);
    // command and rollback_to are action inputs; the config file does not take them.
    const cfg = path.join(d.project, 'c.json');
    fs.writeFileSync(cfg, JSON.stringify({ command: 'rollback' }));
    assert.match(cli(d, ['-c', cfg, ...atomic]).stderr, /MDD-115: Unknown setting in .*: command/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('CLI --source-git: the last commit; --allow-dirty leaves uncommitted changes out and lists them', { skip: !hasRsync || spawnSync('git', ['--version']).status !== 0 }, () => {
  const d = setup();
  try {
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: d.project, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    fs.rmSync(path.join(d.project, 'dist', '.git'), { recursive: true });
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    fs.writeFileSync(path.join(d.project, 'dist', 'index.html'), 'edited locally');
    const live = path.join(d.remote, 'domains', 'example.com', 'public_html');

    const refused = cli(d, [...BASE, '--source', 'dist', '--source-git']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /MDD-206: .*uncommitted changes \(dist\/index\.html\)/);

    const r = cli(d, [...BASE, '--source', 'dist', '--source-git', '--allow-dirty']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Warning: not uploaded, not committed: dist\/index\.html/);
    assert.equal(fs.readFileSync(path.join(live, 'index.html'), 'utf8'), 'hello');
    assert.equal(JSON.parse(fs.readFileSync(path.join(live, '.mydevil-deploy', 'release.json'), 'utf8')).commit, git('rev-parse', 'HEAD'));
    assert.deepEqual(fs.readdirSync(d.temp).filter((f) => f.startsWith('mydevil-deploy-git-')), [], 'the export is removed');

    const lone = cli(d, [...BASE, '--allow-dirty']);
    assert.equal(lone.status, 1);
    assert.match(lone.stderr, /MDD-118: --allow-dirty needs --source-git/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('CLI config file v1: environments, config print --show-origin, config validate, known_hosts pinned from the file', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    const cfg = path.join(d.project, 'mydevil-deploy.json');
    const kh = 's1.mydevil.net ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeHostKeyForTestsOnly000000000000000000';
    fs.writeFileSync(cfg, JSON.stringify({
      $schema: 'https://mydevil-deploy.hebda.dev/schema/v1.json',
      host: 's1.mydevil.net', username: 'login', source: 'dist', strategy: 'sync', known_hosts: kh,
      environments: {
        production: { target: 'domains/example.com/public_html' },
        staging: { target: 'domains/other.com/public_html', dry_run: true },
      },
    }));

    // Several environments: --env is required.
    const none = cli(d, ['-c', cfg]);
    assert.equal(none.status, 1);
    assert.match(none.stderr, /MDD-129: .* has several environments \(production, staging\): choose one with --env/);

    const print = cli(d, ['config', 'print', '-c', cfg, '--env', 'staging', '--show-origin', '--username', 'other']);
    assert.equal(print.status, 0, print.stderr);
    assert.match(print.stdout, /^# environment: staging$/m);
    assert.match(print.stdout, /^target +domains\/other\.com\/public_html +env:staging$/m);
    assert.match(print.stdout, /^username +other +flag$/m);
    assert.match(print.stdout, /^host +s1\.mydevil\.net +file$/m);
    assert.match(print.stdout, /^port +22 +default$/m);
    assert.match(print.stdout, /^known_hosts +1 line\(s\) +file$/m, 'host keys are not printed in full');
    const plain = JSON.parse(cli(d, ['config', 'print', '-c', cfg, '--env', 'production']).stdout);
    assert.equal(plain.target, 'domains/example.com/public_html');
    const json = JSON.parse(cli(d, ['config', 'print', '-c', cfg, '--env', 'production', '--show-origin', '--json']).stdout);
    assert.deepEqual(json.settings.target, { value: 'domains/example.com/public_html', origin: 'env:production' });

    const valid = cli(d, ['config', 'validate', '-c', cfg, '--env', 'production']);
    assert.equal(valid.status, 0, valid.stderr);
    assert.match(valid.stdout, /Settings from .*mydevil-deploy\.json \(environment production\) are valid\./);
    const invalid = cli(d, ['config', 'validate', '-c', cfg, '--env', 'production', '--port', 'x']);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /MDD-104/);
    assert.match(cli(d, ['config', 'show']).stderr, /MDD-118: config needs print, validate or upgrade/);

    // runtime: placeholders become absolute paths in print; a version MyDevil lacks fails validate.
    const rt = path.join(d.project, 'runtime.json');
    fs.writeFileSync(rt, JSON.stringify({ host: 's1.mydevil.net', username: 'login', target: 't', runtime: { node: '24' }, prepare_command: '{npm} ci' }));
    const rtPlain = JSON.parse(cli(d, ['config', 'print', '-c', rt]).stdout);
    assert.deepEqual(rtPlain.runtime, { node: '24' });
    assert.equal(rtPlain.prepare_command, '/usr/local/bin/npm24 ci');
    const rtOrigin = cli(d, ['config', 'print', '-c', rt, '--show-origin']).stdout;
    assert.match(rtOrigin, /^# runtime: node 24$/m);
    assert.match(rtOrigin, /^prepare_command +\/usr\/local\/bin\/npm24 ci +file$/m);
    assert.deepEqual(JSON.parse(cli(d, ['config', 'print', '-c', rt, '--json']).stdout).runtime, { node: '24' });
    fs.writeFileSync(rt, JSON.stringify({ host: 's1.mydevil.net', username: 'login', target: 't', preset: 'node@1' }));
    const pr = cli(d, ['config', 'print', '-c', rt, '--show-origin']).stdout;
    assert.match(pr, /^# preset: node@1$/m);
    assert.match(pr, /^prepare_command +\/usr\/local\/bin\/npm24 ci --omit=dev +preset node@1$/m);
    assert.equal(JSON.parse(cli(d, ['config', 'print', '-c', rt]).stdout).preset, 'node@1');
    fs.writeFileSync(rt, JSON.stringify({ host: 's1.mydevil.net', username: 'login', target: 't', runtime: { node: '14' } }));
    assert.match(cli(d, ['config', 'validate', '-c', rt]).stderr, /MDD-130: node 14 is not available on DevilWEB servers/);

    // A deployment pins the host key from the file (local mode) and removes the temporary file afterwards.
    const r = cli(d, ['-c', cfg, '--env', 'production']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(fs.readFileSync(d.log, 'utf8'), /UserKnownHostsFile=\S*mydevil-deploy-[^/\s]+\/known_hosts -o GlobalKnownHostsFile=\/dev\/null/);
    assert.deepEqual(fs.readdirSync(d.temp).filter((f) => f.startsWith('mydevil-deploy-')), []);
    assert.ok(fs.existsSync(path.join(d.remote, 'domains', 'example.com', 'public_html', 'index.html')));
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('CLI config upgrade: --check and --dry-run change nothing, no terminal needs --yes, --yes writes', () => {
  const d = setup();
  const fixtures = path.join(import.meta.dirname, 'fixtures', 'upgrade');
  const cfg = path.join(d.project, 'mydevil-deploy.json');
  const wf = path.join(d.project, '.github', 'workflows', 'deploy.yml');
  fs.mkdirSync(path.dirname(wf));
  fs.copyFileSync(path.join(fixtures, 'old-names.json'), cfg);
  fs.copyFileSync(path.join(fixtures, 'deploy.yml'), wf);
  fs.chmodSync(cfg, 0o640);
  const old = [fs.readFileSync(cfg, 'utf8'), fs.readFileSync(wf, 'utf8')];
  const unchanged = () => assert.deepEqual([fs.readFileSync(cfg, 'utf8'), fs.readFileSync(wf, 'utf8')], old);
  const { version } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));

  // A deployment does not rewrite the file; it names the command that does, at its own version.
  const deploy = cli(d, ['config', 'validate']);
  assert.equal(deploy.status, 1);
  assert.match(deploy.stderr, new RegExp(`MDD-122: post_deploy_command in mydevil-deploy\\.json is now prepare_command \\(npx --yes mydevil-deploy@${version.replace(/\./g, '\\.')} config upgrade renames it\\)`));

  const check = cli(d, ['config', 'upgrade', '--check']);
  assert.equal(check.status, 1, check.stderr);
  assert.equal(check.stdout, '');
  assert.match(check.stderr, /^Changes:\n {2}mydevil-deploy\.json: post_deploy_command → prepare_command\n/);
  assert.match(check.stderr, /\n {2}\.github\/workflows\/deploy\.yml:21: restart_domain → domain, health_url: 'off' added\n/);
  unchanged();

  const dry = cli(d, ['config', 'upgrade', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^--- a\/mydevil-deploy\.json\n\+\+\+ b\/mydevil-deploy\.json\n@@ /);
  assert.match(dry.stdout, /\n-  "atomic": true,\n/);
  assert.match(dry.stdout, /\n--- a\/\.github\/workflows\/deploy\.yml\n/);
  unchanged();

  // spawnSync gives no terminal: the questions take their defaults, and writing needs --yes.
  const ask = cli(d, ['config', 'upgrade']);
  assert.equal(ask.status, 1);
  assert.match(ask.stderr, /MDD-133: config upgrade asks before it writes; pass --yes/);
  assert.equal(ask.stdout, dry.stdout);
  unchanged();

  const yes = cli(d, ['config', 'upgrade', '--yes']);
  assert.equal(yes.status, 0, yes.stderr);
  assert.match(yes.stderr, /Written: mydevil-deploy\.json, \.github\/workflows\/deploy\.yml\./);
  assert.equal(fs.readFileSync(cfg, 'utf8'), fs.readFileSync(path.join(fixtures, 'old-names.upgraded.json'), 'utf8'));
  assert.equal(fs.readFileSync(wf, 'utf8'), fs.readFileSync(path.join(fixtures, 'deploy.upgraded.yml'), 'utf8'));
  assert.equal(fs.statSync(cfg).mode & 0o777, 0o640);
  assert.deepEqual(fs.readdirSync(d.project).filter((f) => f.endsWith('.upgrade')), []);
  const valid = cli(d, ['config', 'validate']);
  assert.equal(valid.status, 0, valid.stderr);

  const again = cli(d, ['config', 'upgrade', '--check']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stderr, 'Nothing to upgrade: mydevil-deploy.json, .github/workflows/deploy.yml are up to date.\n');
});

test('CLI config file: whole numbers as JSON numbers, true and false as JSON booleans where they are values', () => {
  const d = setup();
  const cfg = path.join(d.project, 'mydevil-deploy.json');
  const file = { host: 's1.mydevil.net', username: 'login', domain: 'example.com', port: 2222, keep_releases: 3, restart: false, rollback_on_failure: false };
  fs.writeFileSync(cfg, JSON.stringify(file));
  const valid = cli(d, ['config', 'validate']);
  assert.equal(valid.status, 0, valid.stderr);
  const print = JSON.parse(cli(d, ['config', 'print']).stdout);
  assert.deepEqual([print.port, print.keep_releases, print.restart, print.rollback_on_failure], [2222, 3, false, false]);
  fs.writeFileSync(cfg, JSON.stringify({ ...file, strategy: true }));
  assert.match(cli(d, ['config', 'validate']).stderr, /MDD-117: strategy must be a string/);
});

test('CLI config upgrade: what is left by hand gives exit code 1; a wrong --preset or option is an error', () => {
  const d = setup();
  const other = path.join(d.project, 'other.json');
  fs.writeFileSync(other, `${JSON.stringify({ preset: 'node@1', host: 's1.mydevil.net', atomic: true, warmup_url: 'https://example.com/', health_url: 'https://example.com/up' }, null, 2)}\n`);
  const r = cli(d, ['config', 'upgrade', '-c', 'other.json', '--yes']);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /To change by hand:\n {2}other\.json: warmup_url: health_url is set too; keep health_url and remove warmup_url\n/);
  assert.match(r.stderr, /Written: other\.json\./);
  assert.equal(JSON.parse(fs.readFileSync(other, 'utf8')).strategy, 'atomic');

  assert.match(cli(d, ['config', 'upgrade', '-c', 'other.json', '--preset', 'node@1']).stderr, /MDD-132: --preset node@1 is not newer than node@1/);
  assert.match(cli(d, ['config', 'upgrade', '-c', 'missing.json']).stderr, /MDD-115: Cannot read config file missing\.json/);
  assert.match(cli(d, ['config', 'upgrade', '--json']).stderr, /MDD-118: Unknown option '--json'/);
});

test('CLI check and doctor: findings in English or Polish, JSON, exit code 1 only on an error', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    // A fake devil on the "server" (www list from a file), and two of the three node@1 binaries.
    fs.writeFileSync(path.join(d.bin, 'devil'), `#!/bin/sh\ncat "$HOME/www-list.txt"\n`, { mode: 0o755 });
    const sites = (type) => fs.writeFileSync(path.join(d.remote, 'www-list.txt'),
      `Nazwa domeny                           Typ      Katalog / Adres docelowy\n\nexample.com                            ${type.padEnd(9)}/usr/home/login/domains/example.com\n`);
    sites('nodejs');
    for (const b of ['node24', 'npm24']) fs.writeFileSync(path.join(d.bin, b), '#!/bin/sh\n', { mode: 0o755 });
    const cfg = path.join(d.project, 'mydevil-deploy.json');
    fs.writeFileSync(cfg, JSON.stringify({ preset: 'node@1', host: 's1.mydevil.net', username: 'login', domain: 'example.com', known_hosts: KNOWN_HOSTS }));

    // check: offline, no ssh at all.
    const check = cli(d, ['check', '-c', cfg]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /^\[ OK \] config   Settings from .*mydevil-deploy\.json are valid$/m);
    assert.match(check.stdout, /^\[ OK \] runtime  node 24 is on MyDevil, supported until 2028-04-30/m);
    assert.equal(fs.existsSync(d.log), false, 'check never connects');
    const pl = cli(d, ['check', '-c', cfg], { LANG: 'pl_PL.UTF-8' });
    assert.match(pl.stdout, /^\[ OK \] preset   Preset node@1 to najnowsza wersja$/m);
    assert.match(cli(d, ['check', '-c', cfg, '--lang', 'en'], { LANG: 'pl_PL.UTF-8' }).stdout, /is the newest version/);
    assert.match(cli(d, ['check', '--lang', 'de']).stderr, /MDD-118: --lang must be en or pl/);

    // doctor: read-only checks on the server; a missing runtime binary is an error.
    const doc = cli(d, ['doctor', '-c', cfg]);
    assert.equal(doc.status, 1, doc.stdout + doc.stderr);
    assert.match(doc.stdout, /^\[ OK \] hosting  s1\.mydevil\.net is a MyDevil server$/m);
    assert.match(doc.stdout, /^\[ OK \] ssh      Connected to s1\.mydevil\.net as login; the host key matches$/m);
    assert.match(doc.stdout, /^\[ OK \] site     Website example\.com: type nodejs, directory domains\/example\.com\/public_nodejs$/m);
    assert.match(doc.stdout, /^\[FAIL\] runtime  MDD-130: Missing on the server: npx24$/m);
    assert.match(doc.stdout, /^\[ OK \] target   domains\/example\.com\/public_nodejs does not exist yet or is empty/m);
    assert.match(doc.stdout, /^\[ OK \] lock     No deployment holds the lock$/m);
    assert.match(doc.stdout, /^\[ OK \] releases 0 kept release\(s\), 0 MB in domains\/example\.com\/public_nodejs\.releases$/m);
    assert.match(doc.stdout, /^\[ OK \] disk     \d+ MB free/m);

    // With every binary, a held lock is a warning only (exit 0); a website of the wrong type is an error.
    fs.writeFileSync(path.join(d.bin, 'npx24'), '#!/bin/sh\n', { mode: 0o755 });
    fs.mkdirSync(path.join(d.remote, 'domains', 'example.com', 'public_nodejs.lock'));
    fs.writeFileSync(path.join(d.remote, 'domains', 'example.com', 'public_nodejs.lock', 'owner.txt'), 'token=x\nowner=cli laptop\nsince=2026-12-02T10:00:00Z\n');
    const json = cli(d, ['doctor', '-c', cfg, '--json']);
    assert.equal(json.status, 0, json.stdout + json.stderr);
    const out = JSON.parse(json.stdout);
    assert.equal(out.type, 'doctor');
    assert.deepEqual(out.summary, { ok: 10, warning: 1, error: 0 });
    assert.deepEqual(out.findings.find((f) => f.check === 'lock'), {
      status: 'warning', check: 'lock', code: 'MDD-406',
      message: 'domains/example.com/public_nodejs.lock is held (owner=cli laptop, since=2026-12-02T10:00:00Z)',
      fix: 'Wait for that deployment to end; if it was killed, run mydevil-deploy unlock --force.',
    });
    sites('php');
    const wrong = cli(d, ['doctor', '-c', cfg, '--lang', 'pl']);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stdout, /^\[FAIL\] site     MDD-410: example\.com is a "php" website, but preset node@1 is made for "nodejs" websites$/m);
    assert.match(wrong.stdout, /^ +→ Wybierz preset dla tego typu strony/m);
    // A Host alias of ~/.ssh/config: the brand comes from the server ssh -G resolves it to.
    fs.writeFileSync(cfg, JSON.stringify({ preset: 'node@1', host: 'mydevil', username: 'login', domain: 'example.com', known_hosts: KNOWN_HOSTS }));
    fs.writeFileSync(path.join(d.root, 'ssh-G.txt'), 'hostname s1.small.pl\nport 22\n');
    assert.match(cli(d, ['doctor', '-c', cfg]).stdout, /^\[ OK \] hosting  mydevil \(s1\.small\.pl\) is a SMALL\.PL server; mydevil-deploy has not been tested on a SMALL\.PL account yet/m);
    fs.writeFileSync(path.join(d.root, 'ssh-G.txt'), 'hostname 192.0.2.10\nport 22\n');
    const unknown = cli(d, ['doctor', '-c', cfg]);
    assert.match(unknown.stdout, /^\[WARN\] hosting  mydevil \(192\.0\.2\.10\) is not a server of MyDevil, SMALL\.PL or hostUNO$/m);
    assert.match(unknown.stdout, /^\[ OK \] ssh      Connected to mydevil as login/m, 'the checks go on');
    // Nothing was changed on the server.
    assert.deepEqual(fs.readdirSync(path.join(d.remote, 'domains', 'example.com')).sort(), ['public_nodejs.lock']);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('CLI check and doctor without --env: every environment of the file, each over its own settings', { skip: !hasRsync }, () => {
  const d = setup();
  try {
    fs.writeFileSync(path.join(d.bin, 'devil'), `#!/bin/sh\ncat "$HOME/www-list.txt"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(d.remote, 'www-list.txt'), [
      'Nazwa domeny                           Typ      Katalog / Adres docelowy', '',
      ...['example.com', 'other.com'].map((dom) => `${dom.padEnd(39)}${'nodejs'.padEnd(9)}/usr/home/login/domains/${dom}`), '',
    ].join('\n'));
    for (const b of ['node24', 'npm24', 'npx24']) fs.writeFileSync(path.join(d.bin, b), '#!/bin/sh\n', { mode: 0o755 });
    // A workflow with a tag: one warning for the project, not one per environment.
    fs.mkdirSync(path.join(d.project, '.github', 'workflows'));
    fs.writeFileSync(path.join(d.project, '.github', 'workflows', 'deploy.yml'), 'jobs:\n  d:\n    steps:\n      - uses: hebda-dev/mydevil-deploy@v0.1.2\n');
    const cfg = path.join(d.project, 'mydevil-deploy.json');
    fs.writeFileSync(cfg, JSON.stringify({
      preset: 'node@1', host: 's1.mydevil.net', username: 'login', known_hosts: KNOWN_HOSTS,
      environments: { production: { domain: 'example.com' }, staging: { domain: 'missing.example.com' } },
    }));

    const check = cli(d, ['check', '-c', cfg]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /^Environment production:\n\[ OK \] config   Settings from .*mydevil-deploy\.json, production are valid$/m);
    assert.match(check.stdout, /^\nEnvironment staging:\n\[ OK \] config   Settings from .*mydevil-deploy\.json, staging are valid$/m);
    assert.equal(check.stdout.match(/^\[WARN\] workflow /gm).length, 1);
    assert.match(check.stdout, /\n\nAll environments \(production, staging\): \d+ ok, 1 warning\(s\), 0 error\(s\)\n$/);
    assert.equal(fs.existsSync(d.log), false, 'check never connects');

    // doctor: an error in one environment fails the command; each environment connects.
    const doc = cli(d, ['doctor', '-c', cfg]);
    assert.equal(doc.status, 1, doc.stdout + doc.stderr);
    assert.match(doc.stdout, /^\[ OK \] site     Website example\.com: type nodejs/m);
    assert.match(doc.stdout, /^Environment staging:\n(?:.*\n)*?\[FAIL\] site     MDD-405: No website missing\.example\.com on this account/m);
    assert.equal(fs.readFileSync(d.log, 'utf8').trim().split('\n').filter((l) => l.includes('login@s1.mydevil.net')).length > 1, true);
    assert.match(cli(d, ['doctor', '-c', cfg, '--lang', 'pl']).stdout, /^Środowisko production:$/m);
    // One private temporary directory per environment (known_hosts, and the key in CI mode): none is left.
    assert.deepEqual(fs.readdirSync(d.temp), []);
    const ci = cli(d, ['doctor', '-c', cfg], { MYDEVIL_SSH_KEY: FAKE_KEY });
    assert.match(ci.stdout, /^Environment staging:$/m, ci.stderr);
    assert.equal(fs.readFileSync(d.log, 'utf8').split('\n').filter((l) => / -i \S+id_deploy /.test(l)).length > 1, true, 'a key file for each environment');
    assert.deepEqual(fs.readdirSync(d.temp), [], 'no key is left on disk');

    // --env: one environment, as before; --json: one object per environment, with env.
    const one = cli(d, ['doctor', '-c', cfg, '--env', 'production']);
    assert.equal(one.status, 0, one.stdout + one.stderr);
    assert.doesNotMatch(one.stdout, /Environment |All environments/);
    const json = cli(d, ['doctor', '-c', cfg, '--json']);
    assert.equal(json.status, 1);
    const lines = json.stdout.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.type, l.env]), [['doctor', 'production'], ['doctor', 'staging']]);
    assert.equal(lines[0].summary.error, 0);
    assert.equal(lines[1].summary.error, 1);
    assert.equal(JSON.parse(cli(d, ['check', '-c', cfg, '--env', 'staging', '--json']).stdout).env, 'staging');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

