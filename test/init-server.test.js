// `mydevil-deploy init` with the server step, on a fake server: "ssh" runs the remote command locally (with $HOME
// set to the "server" directory), ssh-keygen is real (the deploy key and the known_hosts lookup), gh and glab are
// stubs that record their arguments and stdin. Ends with the quick start: a deployment with the key gh received.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { runInit } from '../src/init.js';
import { runProcess } from '../src/ssh.js';

const ROOT = path.join(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin', 'mydevil-deploy.js');
const hasTools = ['rsync', 'ssh-keygen', 'git'].every((t) => spawnSync(t, t === 'ssh-keygen' ? ['-?'] : ['--version']).error === undefined);
const HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeHostKeyForTestsOnly000000000000000000';
const BLOB_A = 'AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyAForTestsOnly00000000000000000000';
const BLOB_B = 'AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyBForTestsOnly00000000000000000000';

function setup(app = 'node', sites = [['example.com', 'nodejs']]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'init-srv-'));
  const d = { root };
  for (const n of ['project', 'remote', 'home', 'bin', 'temp']) {
    d[n] = path.join(root, n);
    fs.mkdirSync(d[n]);
  }
  fs.cpSync(path.join(ROOT, 'test', 'fixtures', 'apps', app), d.project, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: d.project });
  spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/shop.git'], { cwd: d.project });
  // The user connected once before: the host key is in their known_hosts.
  fs.mkdirSync(path.join(d.home, '.ssh'), { mode: 0o700 });
  fs.writeFileSync(path.join(d.home, '.ssh', 'known_hosts'), `s1.mydevil.net ${HOST_KEY}\n`);
  fs.writeFileSync(path.join(d.bin, 'ssh'), `#!/bin/sh
if [ "$1" = "-G" ]; then
  target="$3"; login=""
  case "$target" in *@*) login="\${target%%@*}"; target="\${target#*@}" ;; esac
  printf 'hostname %s\\nport 22\\nuserknownhostsfile %s/.ssh/known_hosts\\n' "$target" "$HOME"
  # A key is pinned when init's own block names this account.
  if [ -n "$login" ] && grep -qx "Match host $target user $login" "$HOME/.ssh/mydevil-deploy.conf" 2>/dev/null; then
    echo 'identitiesonly yes'
  else
    echo 'identitiesonly no'
  fi
  exit 0
fi
echo "$@" >> '${root}/ssh.log'
while [ $# -gt 0 ]; do
  case "$1" in
    -F|-i|-p|-o|-l) shift 2 ;;
    -T|--) shift ;;
    *) break ;;
  esac
done
login="\${1%%@*}"
shift
R='${d.remote}'
[ -d '${root}/remote-'"$login" ] && R='${root}/remote-'"$login"
cd "$R" && HOME="$R" exec sh -c "$(printf '%s' "$*" | sed 's#/usr/local/bin/#${d.bin}/#g')"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(d.bin, 'devil'), `#!/bin/sh
if [ "$1 $2" = "www list" ]; then cat "$HOME/www-list.txt"; exit 0; fi
echo "devil $*" >> "$HOME/devil.log"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(d.remote, 'www-list.txt'), [
    'Nazwa domeny                           Typ      Katalog / Adres docelowy', '',
    ...sites.map(([dom, type]) => `${dom.padEnd(39)}${type.padEnd(9)}/usr/home/login/domains/${dom}`), '',
  ].join('\n'));
  for (const [dom] of sites) fs.mkdirSync(path.join(d.remote, 'domains', dom), { recursive: true });
  for (const tool of ['gh', 'glab']) {
    fs.writeFileSync(path.join(d.bin, tool), `#!/bin/sh
printf '%s\\n' "$*" >> '${root}/${tool}.args'
case "$1 $2" in "secret set"|"variable set") cat > '${root}/${tool}.stdin' ;; esac
if [ -e '${root}/${tool}.fail' ] && [ "$1" != "--version" ]; then echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi
exit 0
`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(d.bin, 'npm24'), '#!/bin/sh\n', { mode: 0o755 });
  // The agent holds the keys listed in ~/agent.txt (none by default), never the developer's own agent.
  fs.writeFileSync(path.join(d.bin, 'ssh-add'), `#!/bin/sh
[ -s "$HOME/agent.txt" ] && exec cat "$HOME/agent.txt"
echo 'The agent has no identities.'
exit 1
`, { mode: 0o755 });
  return d;
}

function cli(d, args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: d.project, input: '', encoding: 'utf8',
    env: { PATH: `${d.bin}:${process.env.PATH}`, HOME: d.home, TMPDIR: d.temp, ...env },
  });
}

const ACCOUNT = ['--host', 's1.mydevil.net', '--username', 'login', '--domain', 'example.com'];

test('init with the server: host key from known_hosts, a restricted deploy key via gh stdin, then a deployment with it', { skip: !hasTools }, () => {
  const d = setup();
  try {
    const r = cli(d, ['init', '--yes', ...ACCOUNT]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^Host key of s1\.mydevil\.net from your known_hosts: ssh-ed25519$/m);
    assert.match(r.stdout, /^Websites on the server: example\.com \(nodejs\)$/m);
    assert.match(r.stdout, /^ {2}deploy key for production: a line in ~\/\.ssh\/authorized_keys of login@s1\.mydevil\.net \(restrict, expires \d{4}-\d{2}-\d{2}\); the private key goes to GitHub \(production\)$/m);
    assert.match(r.stdout, /^ {2}done {4}added: deploy key of production$/m);
    assert.match(r.stdout, /^Checks \(doctor\):$/m);
    assert.match(r.stdout, /^\[ OK \] key {6}Deploy key "mydevil-deploy project \d{4}-\d{2}-\d{2}" is valid until/m);

    const cfg = JSON.parse(fs.readFileSync(path.join(d.project, 'mydevil-deploy.json'), 'utf8'));
    assert.equal(cfg.known_hosts, `s1.mydevil.net ${HOST_KEY}`, 'the host key the user trusts, never ssh-keyscan');

    // The private key went to gh on stdin only; never in an argument, never on the terminal, never left on disk.
    const key = fs.readFileSync(path.join(d.root, 'gh.stdin'), 'utf8');
    assert.match(key, /^-----BEGIN OPENSSH PRIVATE KEY-----\n/);
    const ghArgs = fs.readFileSync(path.join(d.root, 'gh.args'), 'utf8');
    assert.match(ghArgs, /^api --method PUT repos\/\{owner\}\/\{repo\}\/environments\/production --silent$/m);
    assert.match(ghArgs, /^secret set MYDEVIL_SSH_KEY --env production$/m);
    assert.doesNotMatch(ghArgs + r.stdout + r.stderr, /PRIVATE KEY|b3BlbnNzaC1rZXktdjE/);
    assert.deepEqual(fs.readdirSync(d.temp), [], 'the key directory is removed');
    assert.doesNotMatch(fs.readFileSync(path.join(d.root, 'ssh.log'), 'utf8'), /PRIVATE KEY|AAAAC3NzaC1lZDI1NTE5[A-Za-z0-9+/]{40,} mydevil-deploy/);

    // On the server: one restricted line with an expiry date, for the key gh holds.
    const ak = fs.readFileSync(path.join(d.remote, '.ssh', 'authorized_keys'), 'utf8').trim().split('\n');
    assert.equal(ak.length, 1);
    assert.match(ak[0], /^restrict,expiry-time="\d{8}" ssh-ed25519 \S+ mydevil-deploy project \d{4}-\d{2}-\d{2}$/);
    const pub = spawnSync('ssh-keygen', ['-y', '-f', '/dev/stdin'], { input: key, encoding: 'utf8' });
    if (pub.status === 0) assert.ok(ak[0].includes(pub.stdout.trim().split(' ')[1]), 'the line holds the public half of that key');
    assert.equal(fs.statSync(path.join(d.remote, '.ssh', 'authorized_keys')).mode & 0o777, 0o600);

    // Quick start: the workflow would now run the action with this key; the CLI in CI mode does the same.
    const deploy = cli(d, ['-c', 'mydevil-deploy.json', '--env', 'production', '--health-url', 'off'], { MYDEVIL_SSH_KEY: key });
    assert.equal(deploy.status, 0, deploy.stdout + deploy.stderr);
    assert.ok(fs.existsSync(path.join(d.remote, 'domains', 'example.com', 'public_nodejs', 'app.js')));
    assert.equal(fs.readFileSync(path.join(d.remote, 'devil.log'), 'utf8').trim(), 'devil www restart example.com');
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('init names the brand of the server it reads; a host of no known brand is read as before', { skip: !hasTools }, () => {
  const d = setup();
  try {
    fs.appendFileSync(path.join(d.home, '.ssh', 'known_hosts'), `s2.small.pl ${HOST_KEY}\nssh.example.org ${HOST_KEY}\n`);
    const flags = (host) => ['init', '--yes', '--dry-run', '--host', host, '--username', 'login', '--domain', 'example.com'];
    const small = cli(d, flags('s2.small.pl'));
    assert.equal(small.status, 0, small.stdout + small.stderr);
    assert.match(small.stdout, /^Reading s2\.small\.pl, a SMALL\.PL server \(read only\)…$/m);
    const other = cli(d, flags('ssh.example.org'));
    assert.equal(other.status, 0, other.stdout + other.stderr);
    assert.match(other.stdout, /^Reading ssh\.example\.org \(read only\)…$/m);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('init with the server: two environments on two accounts of one server, each with its own read, key and secret', { skip: !hasTools }, () => {
  const d = setup();
  // A second account on the same server: the fake ssh serves root/remote-stage for the login stage.
  const stage = path.join(d.root, 'remote-stage');
  fs.mkdirSync(path.join(stage, 'domains', 'staging.example.com'), { recursive: true });
  fs.writeFileSync(path.join(stage, 'www-list.txt'), [
    'Nazwa domeny                           Typ      Katalog / Adres docelowy', '',
    `${'staging.example.com'.padEnd(39)}${'nodejs'.padEnd(9)}/usr/home/stage/domains/staging.example.com`, '',
  ].join('\n'));
  try {
    const r = cli(d, ['init', '--yes', '--preset', 'node', '--env', 'production,staging', '--domain', 'example.com,staging.example.com',
      '--account', 'production=login@s1.mydevil.net', '--account', 'staging=stage@s1.mydevil.net']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout.match(/^Reading s1\.mydevil\.net, a MyDevil server \(read only\)/gm).length, 2, 'one read per account');
    assert.match(r.stdout, /^Websites on the server: staging\.example\.com \(nodejs\)$/m);
    assert.match(r.stdout, /^ {2}deploy key for production: a line in ~\/\.ssh\/authorized_keys of login@s1\.mydevil\.net /m);
    assert.match(r.stdout, /^ {2}deploy key for staging: a line in ~\/\.ssh\/authorized_keys of stage@s1\.mydevil\.net /m);
    const log = fs.readFileSync(path.join(d.root, 'ssh.log'), 'utf8');
    assert.match(log, / login@s1\.mydevil\.net /);
    assert.match(log, / stage@s1\.mydevil\.net /);

    const cfg = JSON.parse(fs.readFileSync(path.join(d.project, 'mydevil-deploy.json'), 'utf8'));
    const known = `s1.mydevil.net ${HOST_KEY}`;
    assert.equal(cfg.host, undefined);
    assert.deepEqual(cfg.environments, {
      production: { host: 's1.mydevil.net', username: 'login', known_hosts: known, domain: 'example.com' },
      staging: { host: 's1.mydevil.net', username: 'stage', known_hosts: known, domain: 'staging.example.com' },
    });
    // Each account holds only the key of its own environment; each key went to its own environment secret.
    const prodKeys = fs.readFileSync(path.join(d.remote, '.ssh', 'authorized_keys'), 'utf8').trim().split('\n');
    const stageKeys = fs.readFileSync(path.join(stage, '.ssh', 'authorized_keys'), 'utf8').trim().split('\n');
    assert.equal(prodKeys.length, 1);
    assert.equal(stageKeys.length, 1);
    assert.notEqual(prodKeys[0].split(' ')[2], stageKeys[0].split(' ')[2]);
    const ghArgs = fs.readFileSync(path.join(d.root, 'gh.args'), 'utf8');
    assert.match(ghArgs, /^secret set MYDEVIL_SSH_KEY --env production$/m);
    assert.match(ghArgs, /^secret set MYDEVIL_SSH_KEY --env staging$/m);
    assert.deepEqual(fs.readdirSync(d.temp), [], 'the key directories are removed');
    // doctor at the end: every environment over its own account.
    assert.match(r.stdout, /^Checks \(doctor\):\nEnvironment production:\n/m);
    assert.match(r.stdout, /^Environment staging:\n(?:.*\n)*?\[ OK \] ssh {6}Connected to s1\.mydevil\.net as stage;/m);
    // The two logins share a server: without a terminal ~/.ssh is not changed, and the next steps give the blocks.
    assert.match(r.stdout, /^ {2}\d+\. So that ssh uses the right key for each account, add to ~\/\.ssh\/mydevil-deploy\.conf:\n {7}Match host s1\.mydevil\.net user login\n {9}IdentityFile ~\/\.ssh\/<key>\n {9}IdentitiesOnly yes\n {7}Match host s1\.mydevil\.net user stage\n/m);
    assert.match(r.stdout, /^ {2}\d+\. Add this line at the top of ~\/\.ssh\/config, so ssh reads those blocks: Include ~\/\.ssh\/mydevil-deploy\.conf$/m);
    assert.deepEqual(fs.readdirSync(path.join(d.home, '.ssh')), ['known_hosts']);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

/** Runs fn with the fake tools first in PATH and the fake HOME (runProcess passes both on), then removes d. */
async function withFakeEnv(d, fn) {
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  process.env.PATH = `${d.bin}:${process.env.PATH}`;
  process.env.HOME = d.home;
  try {
    await fn();
  } finally {
    process.env.PATH = saved.PATH;
    process.env.HOME = saved.HOME;
    fs.rmSync(d.root, { recursive: true, force: true });
  }
}

/** init in a terminal on the fake server (node, login@s1.mydevil.net, no deploy key) with these answers; what it printed. */
async function inTerminal(d, answers, { dryRun = false } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (b) => (text += b));
  for (const a of answers) input.write(`${a}\n`);
  await runInit({
    input, output, cwd: d.project, file: 'mydevil-deploy.json', force: true, interactive: true, dryRun, home: d.home,
    flags: { preset: 'node', host: 's1.mydevil.net', username: 'login', domain: 'example.com', ci: 'github', noDeployKey: true },
    lang: 'en', version: '1.0.0', validate: () => {}, run: (cmd, args, opts = {}) => runProcess(cmd, args, opts),
  });
  return text;
}

/** A key pair in the fake ~/.ssh (only the public half is read). */
function addKey(d, name, blob) {
  fs.writeFileSync(path.join(d.home, '.ssh', name), 'private\n', { mode: 0o600 });
  fs.writeFileSync(path.join(d.home, '.ssh', `${name}.pub`), `ssh-ed25519 ${blob} ${name}\n`);
}

test('init in a terminal: another account on the server; the chosen key reads the server and is pinned in ~/.ssh', { skip: !hasTools }, async () => {
  const d = setup();
  const ssh = path.join(d.home, '.ssh');
  const original = 'Host client\n  HostName s1.mydevil.net\n  User client\n';
  fs.writeFileSync(path.join(ssh, 'config'), original, { mode: 0o644 });
  fs.chmodSync(path.join(ssh, 'config'), 0o644);
  addKey(d, 'id_client', BLOB_A);
  addKey(d, 'id_login', BLOB_B);
  fs.writeFileSync(path.join(d.home, 'agent.txt'), `ssh-ed25519 ${BLOB_A} id_client\n`);
  await withFakeEnv(d, async () => {
    // Preset, environments and account: the defaults; key 2; pin it: yes; website and CI: the defaults; write: yes.
    let text = await inTerminal(d, ['', '', '', '2', '', '', '', 'y']);
    assert.match(text, /^Key for login@s1\.mydevil\.net$/m);
    assert.match(text, /^ {2}There is another account on s1\.mydevil\.net \(client\): ssh offers your keys one by one/m);
    assert.match(text, /^ {2}Keys in ~\/\.ssh \(type the number, or a path to a private key\): 1\) id_client \(ed25519, in the agent\), 2\) id_login \(ed25519\)$/m);
    assert.match(text, /^Pin this key to the account in ~\/\.ssh\?\n {4}Match host s1\.mydevil\.net user login\n {6}IdentityFile ~\/\.ssh\/id_login\n {6}IdentitiesOnly yes\n/m);
    assert.match(text, /^ {2}create {2}~\/\.ssh\/mydevil-deploy\.conf$/m);
    assert.match(text, /^ {2}update {2}~\/\.ssh\/config \(one line at the top: Include ~\/\.ssh\/mydevil-deploy\.conf; a copy goes to ~\/\.ssh\/config\.before-mydevil-deploy\)$/m);
    assert.doesNotMatch(text, /git add [^\n]*\.ssh/, '~/.ssh is not part of the project');
    // Every connection of the read used only that key.
    const log = fs.readFileSync(path.join(d.root, 'ssh.log'), 'utf8').trim().split('\n');
    assert.ok(log.every((l) => l.includes(` -i ${path.join(ssh, 'id_login')} -o IdentitiesOnly=yes `)), log.join('\n'));

    assert.equal(fs.readFileSync(path.join(ssh, 'mydevil-deploy.conf'), 'utf8').split('\n\n')[1], 'Match host s1.mydevil.net user login\n  IdentityFile ~/.ssh/id_login\n  IdentitiesOnly yes\n');
    assert.equal(fs.statSync(path.join(ssh, 'mydevil-deploy.conf')).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(path.join(ssh, 'config'), 'utf8'), `Include ~/.ssh/mydevil-deploy.conf\n${original}`);
    assert.equal(fs.statSync(path.join(ssh, 'config')).mode & 0o777, 0o644);
    assert.equal(fs.readFileSync(path.join(ssh, 'config.before-mydevil-deploy'), 'utf8'), original);
    assert.equal(JSON.parse(fs.readFileSync(path.join(d.project, 'mydevil-deploy.json'), 'utf8')).host, 's1.mydevil.net', 'the server itself, for CI');

    // Again: ssh pins the key now, so nothing is asked, the read needs no -i and ~/.ssh stays as it is.
    fs.rmSync(path.join(d.root, 'ssh.log'));
    text = await inTerminal(d, ['', '', '', '', '', 'y']);
    assert.doesNotMatch(text, /Key for|update {2}~\/\.ssh\/config/);
    assert.doesNotMatch(fs.readFileSync(path.join(d.root, 'ssh.log'), 'utf8'), / -i /);
    assert.equal(fs.readFileSync(path.join(ssh, 'config'), 'utf8'), `Include ~/.ssh/mydevil-deploy.conf\n${original}`);
    assert.deepEqual(fs.readdirSync(ssh).sort(), [
      'config', 'config.before-mydevil-deploy', 'id_client', 'id_client.pub', 'id_login', 'id_login.pub', 'known_hosts', 'mydevil-deploy.conf',
    ]);
  });
});

test('init in a terminal: several keys in the agent; no leaves ~/.ssh to the user, a dry run shows it, empty keeps ssh as it is', { skip: !hasTools }, async () => {
  const d = setup();
  const ssh = path.join(d.home, '.ssh');
  addKey(d, 'id_work', BLOB_A);
  fs.writeFileSync(path.join(d.home, 'agent.txt'), `ssh-ed25519 ${BLOB_A} work\nssh-ed25519 ${BLOB_B} other\n`);
  const untouched = ['id_work', 'id_work.pub', 'known_hosts'];
  await withFakeEnv(d, async () => {
    // Key 1, pin it: no.
    let text = await inTerminal(d, ['', '', '', '1', 'n', '', '', 'y']);
    assert.match(text, /^ {2}Keys in your ssh-agent: 2\. ssh offers them one by one/m);
    assert.match(text, /: 1\) id_work \(ed25519, in the agent\)$/m);
    assert.match(fs.readFileSync(path.join(d.root, 'ssh.log'), 'utf8'), / -i \S+\/id_work -o IdentitiesOnly=yes /, 'the read uses the key anyway');
    assert.deepEqual(fs.readdirSync(ssh).sort(), untouched);
    assert.match(text, /^ {2}\d+\. So that ssh uses the right key for each account, add to ~\/\.ssh\/mydevil-deploy\.conf:\n {7}Match host s1\.mydevil\.net user login\n {9}IdentityFile ~\/\.ssh\/id_work\n {9}IdentitiesOnly yes\n {2}\d+\. Add this line at the top of ~\/\.ssh\/config, so ssh reads those blocks: Include ~\/\.ssh\/mydevil-deploy\.conf$/m);

    // A dry run shows both changes and writes neither; it does not ask about pinning.
    text = await inTerminal(d, ['', '', '', '1', '', ''], { dryRun: true });
    assert.match(text, /^--- ~\/\.ssh\/mydevil-deploy\.conf\n# .*\n# .*\n\nMatch host s1\.mydevil\.net user login\n {2}IdentityFile ~\/\.ssh\/id_work\n {2}IdentitiesOnly yes\n\n--- ~\/\.ssh\/config \(a line at the top\)\nInclude ~\/\.ssh\/mydevil-deploy\.conf$/m);
    assert.deepEqual(fs.readdirSync(ssh).sort(), untouched);

    // Empty: ssh chooses as before; nothing about ~/.ssh.
    fs.rmSync(path.join(d.root, 'ssh.log'));
    text = await inTerminal(d, ['', '', '', '', '', '', 'y']);
    assert.doesNotMatch(fs.readFileSync(path.join(d.root, 'ssh.log'), 'utf8'), / -i /);
    assert.doesNotMatch(text, /Pin this key|mydevil-deploy\.conf/);
    assert.deepEqual(fs.readdirSync(ssh).sort(), untouched);

    // mydevil-deploy.conf is a link (dotfiles): a yes changes nothing in ~/.ssh, ~/.ssh/config included; the next
    // steps give the block and the line.
    fs.writeFileSync(path.join(d.home, 'dotfiles.conf'), '');
    fs.symlinkSync(path.join(d.home, 'dotfiles.conf'), path.join(ssh, 'mydevil-deploy.conf'));
    fs.writeFileSync(path.join(ssh, 'config'), 'Host x\n');
    text = await inTerminal(d, ['', '', '', '1', '', '', '', 'y']);
    assert.doesNotMatch(text, /^ {2}(create|update) {2}~\/\.ssh/m);
    assert.equal(fs.readFileSync(path.join(ssh, 'config'), 'utf8'), 'Host x\n');
    assert.equal(fs.readFileSync(path.join(d.home, 'dotfiles.conf'), 'utf8'), '');
    assert.match(text, /add to ~\/\.ssh\/mydevil-deploy\.conf:\n {7}Match host s1\.mydevil\.net user login\n/);
    assert.match(text, /^ {2}\d+\. Add this line at the top of ~\/\.ssh\/config, so ssh reads those blocks: /m);
  });
});

test('init with the server: Laravel gets a private .env and php_openbasedir; GitLab gets a File variable', { skip: !hasTools }, () => {
  const d = setup('laravel', [['shop.example.com', 'php']]);
  try {
    // A new MyDevil website: the panel's default page in public_html.
    const live = path.join(d.remote, 'domains', 'shop.example.com', 'public_html');
    fs.mkdirSync(live);
    fs.writeFileSync(path.join(live, 'index.html'), '<h1>MyDevil</h1>\n');
    const r = cli(d, ['init', '--yes', '--host', 's1.mydevil.net', '--username', 'login', '--domain', 'shop.example.com', '--ci', 'gitlab']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ {2}create domains\/shop\.example\.com\/public_html\.shared\/\.env \(0600\)/m);
    // The first deployment would stop with MDD-407: init says how to adopt the default page once.
    assert.match(r.stdout, /^ {2}\d\. The first deployment of production needs adopt once: domains\/shop\.example\.com\/public_html has files this tool did not deploy \(index\.html; .*Add "adopt": true to environments\.production in mydevil-deploy\.json/m);
    const env = path.join(d.remote, 'domains', 'shop.example.com', 'public_html.shared', '.env');
    assert.equal(fs.statSync(env).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(env, 'utf8'), /^# Production settings of this website/);
    assert.match(fs.readFileSync(path.join(d.remote, 'devil.log'), 'utf8'),
      new RegExp(`^devil www options shop\\.example\\.com php_openbasedir ${d.remote}/domains/shop\\.example\\.com/public_html:${d.remote}/domains/shop\\.example\\.com/public_html\\.shared$`, 'm'));
    assert.match(fs.readFileSync(path.join(d.root, 'glab.args'), 'utf8'), /^variable set MYDEVIL_SSH_KEY_FILE --type file --protected --raw --scope production$/m);
    assert.match(fs.readFileSync(path.join(d.root, 'glab.stdin'), 'utf8'), /^-----BEGIN OPENSSH PRIVATE KEY-----/);

    // Run again: nothing is added twice, the .env is kept.
    fs.writeFileSync(env, 'APP_KEY=mine\n');
    const again = cli(d, ['init', '--yes', '--force', '--host', 's1.mydevil.net', '--username', 'login', '--domain', 'shop.example.com', '--ci', 'gitlab', '--no-deploy-key']);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout, /\.env \(0600\)|: domains\/shop\.example\.com\/public_html\.shared\/\.env/, 'an existing .env is not a change');
    assert.equal(fs.readFileSync(env, 'utf8'), 'APP_KEY=mine\n');

    // --no-openbasedir: devil is not called again; the next steps give the command instead.
    const devilLog = path.join(d.remote, 'devil.log');
    const before = fs.readFileSync(devilLog, 'utf8');
    const skip = cli(d, ['init', '--yes', '--force', '--host', 's1.mydevil.net', '--username', 'login', '--domain', 'shop.example.com', '--ci', 'gitlab', '--no-deploy-key', '--no-openbasedir']);
    assert.equal(skip.status, 0, skip.stdout + skip.stderr);
    assert.equal(fs.readFileSync(devilLog, 'utf8'), before, '--no-openbasedir changed php_openbasedir');
    assert.doesNotMatch(skip.stdout, /^ {2}php_openbasedir of /m, 'not listed as a change');
    assert.match(skip.stdout, new RegExp(`^ {2}\\d\\. PHP of shop\\.example\\.com can read the shared directory only after php_openbasedir lists it\\. .*run: devil www options shop\\.example\\.com php_openbasedir ${d.remote}/domains/shop\\.example\\.com/public_html:`, 'm'));

    // The suggested config is valid, and with it a deployment adopts the default page (CLI with the key).
    const cfgPath = path.join(d.project, 'mydevil-deploy.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.environments.production.adopt = true;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    const check = cli(d, ['check']);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.equal(fs.readFileSync(path.join(d.remote, '.ssh', 'authorized_keys'), 'utf8').trim().split('\n').length, 1);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('init with the server: Ctrl+C while gh holds the key leaves no key on disk', { skip: !hasTools }, async () => {
  const d = setup();
  const ghPid = path.join(d.root, 'gh.pid');
  try {
    // gh stays busy with the key: the seconds in which a user may press Ctrl+C.
    fs.writeFileSync(path.join(d.bin, 'gh'), `#!/bin/sh
case "$1 $2" in "secret set") echo $$ > '${ghPid}'; exec sleep 30 ;; esac
exit 0
`, { mode: 0o755 });
    const child = spawn(process.execPath, [CLI, 'init', '--yes', ...ACCOUNT], {
      cwd: d.project, stdio: 'ignore',
      env: { PATH: `${d.bin}:${process.env.PATH}`, HOME: d.home, TMPDIR: d.temp },
    });
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    const keyDirs = () => fs.readdirSync(d.temp).filter((n) => n.startsWith('mydevil-deploy-key-'));
    const deadline = Date.now() + 20000;
    while (!fs.existsSync(ghPid) || fs.readFileSync(ghPid, 'utf8').trim() === '') {
      if (Date.now() > deadline) throw new Error('gh secret set did not start');
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(keyDirs().length, 1, 'the key is on disk while gh holds it');
    child.kill('SIGINT');
    assert.equal(await exited, 1);
    assert.deepEqual(keyDirs(), [], 'Ctrl+C removes the key directory too');
  } finally {
    try {
      process.kill(Number(fs.readFileSync(ghPid, 'utf8')));
    } catch {
      /* gh never started, or is gone */
    }
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('init with the server: unknown host key, wrong website, no gh, a failing gh, --key-file, --dry-run', { skip: !hasTools }, () => {
  const d = setup();
  try {
    // The host key is not trusted yet: init never fetches one with ssh-keyscan.
    fs.writeFileSync(path.join(d.home, '.ssh', 'known_hosts'), '');
    let r = cli(d, ['init', '--yes', ...ACCOUNT]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /MDD-604: s1\.mydevil\.net is not in your known_hosts/);
    fs.writeFileSync(path.join(d.home, '.ssh', 'known_hosts'), `s1.mydevil.net ${HOST_KEY}\n`);

    // A website the account does not have, or of another type than the preset.
    r = cli(d, ['init', '--yes', '--host', 's1.mydevil.net', '--username', 'login', '--domain', 'other.com']);
    assert.match(r.stderr, /MDD-405: No website other\.com on this account/);
    r = cli(d, ['init', '--yes', '--preset', 'php', ...ACCOUNT]);
    assert.match(r.stderr, /MDD-410: example\.com is a "nodejs" website, but preset php@1 is made for "php" websites/);
    assert.ok(!fs.existsSync(path.join(d.project, 'mydevil-deploy.json')), 'nothing written before the answers are valid');

    // --dry-run reads the server and shows the changes, but makes none.
    r = cli(d, ['init', '--yes', '--dry-run', ...ACCOUNT]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Changes on the server:\n {2}deploy key for production/m);
    assert.ok(!fs.existsSync(path.join(d.remote, '.ssh')));
    assert.ok(!fs.existsSync(path.join(d.root, 'gh.stdin')));

    // gh fails: the key is not added to the server (it would be a key nobody holds), and init says so.
    fs.writeFileSync(path.join(d.root, 'gh.fail'), '');
    r = cli(d, ['init', '--yes', ...ACCOUNT]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /failed  deploy key for production: .*gh api --method failed: HTTP 403/);
    assert.match(r.stderr, /MDD-605: 1 server change\(s\) failed; the files were written/);
    assert.ok(!fs.existsSync(path.join(d.remote, '.ssh', 'authorized_keys')));
    assert.deepEqual(fs.readdirSync(d.temp), []);

    // Without gh: no key, and the way to get one. (A stub that is "not installed": the test must never reach a real
    // gh further down the PATH, which could be logged in to real repositories.)
    fs.writeFileSync(path.join(d.bin, 'gh'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
    r = cli(d, ['init', '--yes', '--force', ...ACCOUNT]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^! No deploy key is made: gh is not installed\. Pass --key-file <file>/m);

    // --key-file: a new 0600 file, never over an existing one; one environment only.
    r = cli(d, ['init', '--yes', '--force', ...ACCOUNT, '--key-file', 'deploy_key']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.statSync(path.join(d.project, 'deploy_key')).mode & 0o777, 0o600);
    assert.match(r.stdout, /Store the key from deploy_key as the CI secret/);
    r = cli(d, ['init', '--yes', '--force', ...ACCOUNT, '--key-file', 'deploy_key']);
    assert.match(r.stdout, /failed  deploy key for production: .*: Cannot write the key file/);
    r = cli(d, ['init', '--yes', '--force', '--host', 's1.mydevil.net', '--username', 'login', '--env', 'production,staging', '--domain', 'example.com,example.com', '--key-file', 'k2']);
    assert.match(r.stderr, /MDD-602: --key-file works with one environment/);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test('init with the server, in a terminal: php_openbasedir is asked for on its own; no leaves it to the user', { skip: !hasTools }, async () => {
  const d = setup('laravel', [['shop.example.com', 'php']]);
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  process.env.PATH = `${d.bin}:${process.env.PATH}`;
  process.env.HOME = d.home;
  try {
    const answer = async (answers) => {
      const input = new PassThrough();
      const output = new PassThrough();
      let text = '';
      output.on('data', (b) => (text += b));
      for (const a of answers) input.write(`${a}\n`);
      await runInit({
        input, output, cwd: d.project, file: 'mydevil-deploy.json', force: true, interactive: true, dryRun: false,
        flags: { preset: 'laravel', host: 's1.mydevil.net', username: 'login', domain: 'shop.example.com', ci: 'github', noDeployKey: true },
        lang: 'en', version: '1.0.0', validate: () => {}, run: (cmd, args, opts = {}) => runProcess(cmd, args, opts),
      });
      return text;
    };
    const devilLog = path.join(d.remote, 'devil.log');
    // Defaults for preset, server, environments, domain and CI; then no to php_openbasedir, yes to the rest.
    let text = await answer(['', '', '', '', '', 'n', 'y']);
    assert.match(text, /Set php_openbasedir of shop\.example\.com to \/.*\/public_html:\/.*\/public_html\.shared\?/);
    assert.match(text, /This replaces the current value, which devil cannot show/);
    assert.ok(!fs.existsSync(devilLog) || !/php_openbasedir/.test(fs.readFileSync(devilLog, 'utf8')), 'a no still changed php_openbasedir');
    assert.match(text, /\d\. PHP of shop\.example\.com can read the shared directory only after php_openbasedir lists it\. .*run: devil www options shop\.example\.com php_openbasedir /);
    // Yes (the default): set, and listed with the other changes.
    text = await answer(['', '', '', '', '', '', 'y']);
    assert.match(fs.readFileSync(devilLog, 'utf8'), /^devil www options shop\.example\.com php_openbasedir .*public_html\.shared$/m);
    assert.match(text, /^ {2}php_openbasedir of shop\.example\.com: /m);
    assert.doesNotMatch(text, /can read the shared directory only after/);
  } finally {
    process.env.PATH = saved.PATH;
    process.env.HOME = saved.HOME;
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});
