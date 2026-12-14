import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as workflow from '../src/workflow.js';
import * as validate from '../src/validate.js';
import * as ssh from '../src/ssh.js';
import * as rsync from '../src/rsync.js';
import * as remoteSh from '../src/remote/sh.js';
import * as atomic from '../src/remote/atomic.js';
import * as db from '../src/remote/db.js';
import * as guard from '../src/remote/guard.js';

// The building blocks of the action and the CLI, tested together (they lived in src/lib.js until M0).
const lib = { ...workflow, ...validate, ...ssh, ...rsync, ...remoteSh, ...atomic, ...db };

test('getInput / getBooleanInput / getMultilineInput', () => {
  const env = { INPUT_HOST: '  s1.mydevil.net ', INPUT_DELETE: 'true', INPUT_EXCLUDE: 'a\n\n# c\nb\r\n' };
  assert.equal(lib.getInput('host', { env }), 's1.mydevil.net');
  assert.throws(() => lib.getInput('missing', { env, required: true }));
  assert.equal(lib.getBooleanInput('delete', { env }), true);
  assert.equal(lib.getBooleanInput('nope', { env }), false);
  assert.throws(() => lib.getBooleanInput('host', { env }));
  assert.deepEqual(lib.getMultilineInput('exclude', { env }), ['a', 'b']);
});

test('escapeData prevents newline injection', () => {
  assert.equal(lib.escapeData('a\n::set-output::x%'), 'a%0A::set-output::x%25');
});

test('validateHost / validateDomain', () => {
  assert.equal(lib.validateHost('S1.MyDevil.net'), 's1.mydevil.net');
  for (const bad of ['', 'localhost', '-oProxyCommand=x', 'a b.pl', 'a;b.pl', 'host.pl:22', 'x@y.pl']) {
    assert.throws(() => lib.validateHost(bad), bad);
  }
  assert.equal(lib.validateSshHost('s1.mydevil.net'), 's1.mydevil.net');
  assert.throws(() => lib.validateSshHost('mydevil'), /Invalid host/);
  assert.equal(lib.validateSshHost('MyDevil', { allowAlias: true }), 'mydevil');
  assert.equal(lib.validateSshHost('my_devil-2', { allowAlias: true }), 'my_devil-2');
  for (const bad of ['', '-oProxyCommand=x', '-x', 'a b', 'a;b', 'host:22', 'x@y', 'a*', '.pl']) {
    assert.throws(() => lib.validateSshHost(bad, { allowAlias: true }), /expected a host name or a Host alias/, bad);
  }
  assert.equal(lib.validateDomain('example.com'), 'example.com');
  assert.throws(() => lib.validateDomain('example.com; rm -rf ~'));
});

test('validatePort', () => {
  assert.equal(lib.validatePort('22'), 22);
  for (const bad of ['0', '65536', '-1', '22 ', 'abc', '1e3']) assert.throws(() => lib.validatePort(bad), bad);
});

test('validateUsername', () => {
  assert.equal(lib.validateUsername('jan_kowalski'), 'jan_kowalski');
  for (const bad of ['-oX', 'a b', 'a@b', 'a;b', '']) assert.throws(() => lib.validateUsername(bad), bad);
});

test('validateTarget', () => {
  assert.equal(lib.validateTarget('domains/example.com/public_html'), 'domains/example.com/public_html/');
  assert.equal(lib.validateTarget('/usr/home/jan/domains/x.pl/public_nodejs/'), '/usr/home/jan/domains/x.pl/public_nodejs/');
  assert.equal(lib.validateTarget('domains//x.pl'), 'domains/x.pl/');
  for (const bad of ['', '/', '../etc', 'domains/../..', 'a b', '~/x', 'x;rm', '$(id)', '`id`', '-x/y', 'a/./b', 'a\nb']) {
    assert.throws(() => lib.validateTarget(bad), JSON.stringify(bad));
  }
});

test('validateTarget with delete=true requires a specific directory', () => {
  assert.throws(() => lib.validateTarget('domains', { allowDelete: true }));
  assert.throws(() => lib.validateTarget('/usr/home/jan', { allowDelete: true }));
  assert.ok(lib.validateTarget('domains/x.pl/public_html', { allowDelete: true }));
  assert.ok(lib.validateTarget('/usr/home/jan/domains', { allowDelete: true }));
});

test('resolveSource does not escape the workspace', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'out-'));
  try {
    fs.mkdirSync(path.join(ws, 'dist'));
    fs.writeFileSync(path.join(ws, 'file.txt'), 'x');
    fs.symlinkSync(outside, path.join(ws, 'link'));
    assert.equal(lib.resolveSource('.', ws), fs.realpathSync(ws) + path.sep);
    assert.equal(lib.resolveSource('dist', ws), path.join(fs.realpathSync(ws), 'dist') + path.sep);
    assert.throws(() => lib.resolveSource('..', ws));
    assert.throws(() => lib.resolveSource(outside, ws));
    assert.throws(() => lib.resolveSource('link', ws));
    assert.throws(() => lib.resolveSource('file.txt', ws));
    assert.throws(() => lib.resolveSource('nope', ws));
    // A line break in the path could start a log line the runner reads as a workflow command.
    fs.mkdirSync(path.join(ws, 'a\n::warning::x'));
    fs.symlinkSync(path.join(ws, 'a\n::warning::x'), path.join(ws, 'plain'));
    assert.throws(() => lib.resolveSource('a\n::warning::x', ws), /MDD-107: Source directory must not contain control characters/);
    assert.throws(() => lib.resolveSource('plain', ws), /MDD-107: Source directory must not contain control characters/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

// Minimal synthetic OpenSSH key: magic + ciphername (enough for the cipher check).
function fakeOpensshKey(cipher, eol = '\n') {
  const name = Buffer.from(cipher, 'latin1');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(name.length);
  const body = Buffer.concat([Buffer.from('openssh-key-v1\0', 'latin1'), len, name, Buffer.alloc(32)]);
  return `-----BEGIN OPENSSH PRIVATE KEY-----${eol}${body.toString('base64')}${eol}-----END OPENSSH PRIVATE KEY-----`;
}

test('normalizePrivateKey', () => {
  const key = fakeOpensshKey('none', '\r\n');
  assert.equal(lib.normalizePrivateKey(`  ${key}  `), key.replace(/\r\n/g, '\n') + '\n');
  assert.throws(() => lib.normalizePrivateKey(fakeOpensshKey('aes256-ctr')), /Passphrase-protected/);
  assert.throws(() => lib.normalizePrivateKey('-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----'));
  assert.throws(() =>
    lib.normalizePrivateKey('-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\nabc\n-----END RSA PRIVATE KEY-----'),
    /Passphrase-protected/,
  );
  assert.ok(lib.normalizePrivateKey('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----'));
  assert.throws(() => lib.normalizePrivateKey('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END EC PRIVATE KEY-----'));
  assert.throws(() => lib.normalizePrivateKey('ssh-ed25519 AAAA public'));
  assert.throws(() =>
    lib.normalizePrivateKey('-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc\n-----END ENCRYPTED PRIVATE KEY-----'),
  );
});

test('normalizePrivateKey with real ssh-keygen keys', { skip: spawnSync('ssh-keygen', ['-?']).error !== undefined }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keys-'));
  try {
    const gen = (name, pass) => {
      const r = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', pass, '-C', '', '-f', path.join(dir, name)]);
      assert.equal(r.status, 0, String(r.stderr));
      return fs.readFileSync(path.join(dir, name), 'utf8');
    };
    assert.ok(lib.normalizePrivateKey(gen('plain', '')));
    assert.throws(() => lib.normalizePrivateKey(gen('enc', 'secret-pass')), /Passphrase-protected/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateExcludes always excludes .git', () => {
  assert.deepEqual(lib.validateExcludes([]), ['.git', '/.mydevil-deploy/']);
  assert.deepEqual(lib.validateExcludes(['node_modules/', '.git']), ['.git', '/.mydevil-deploy/', 'node_modules/']);
  assert.throws(() => lib.validateExcludes(['a\nb']));
  for (const bad of ['!', '+ .git', '+ .git/***', '- x', '-x']) assert.throws(() => lib.validateExcludes([bad]), bad);
  assert.deepEqual(lib.validateExcludes(['*.log', 'node_modules/']), ['.git', '/.mydevil-deploy/', '*.log', 'node_modules/']);
});

test('runProcess with stopCommands: stderr goes into the same stream, inside stop/resume', () => {
  // A line the program writes to stderr just before it exits must never be read by the runner after the resume line.
  const code = `import('${path.join(import.meta.dirname, '..', 'src', 'ssh.js')}').then((m) => m.runProcess('sh', ['-c', 'echo out; echo "::warning::from stderr" >&2'], { stopCommands: true }))`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '', 'nothing goes around the stop-commands stream');
  const lines = r.stdout.split('\n').filter(Boolean);
  const token = /^::stop-commands::([0-9a-f]{32})$/.exec(lines[0])?.[1];
  assert.ok(token, r.stdout);
  assert.equal(lines.at(-1), `::${token}::`);
  assert.ok(lines.slice(1, -1).includes('::warning::from stderr'), r.stdout);
});

test('normalizeKnownHosts', () => {
  assert.equal(lib.normalizeKnownHosts('# c\n\ns1.mydevil.net ssh-ed25519 AAAA\n'), 's1.mydevil.net ssh-ed25519 AAAA\n');
  assert.throws(() => lib.normalizeKnownHosts(''));
  assert.throws(() => lib.normalizeKnownHosts('garbage'));
});

test('sshOptions enforces strict host key checking', () => {
  const opts = lib.sshOptions({ keyFile: '/t/k', knownHostsFile: '/t/kh', port: 22 }).join(' ');
  assert.match(opts, /StrictHostKeyChecking=yes/);
  assert.match(opts, /UserKnownHostsFile=\/t\/kh/);
  assert.match(opts, /-F \/dev\/null/);
  assert.match(opts, /BatchMode=yes/);
  assert.doesNotMatch(opts, /StrictHostKeyChecking=no/);
});

test('quoteForRsyncShell', () => {
  assert.equal(lib.quoteForRsyncShell('/a/b'), '/a/b');
  assert.equal(lib.quoteForRsyncShell('/a b/c'), "'/a b/c'");
  assert.throws(() => lib.quoteForRsyncShell("/a'b"));
});

test('buildRsyncArgs', () => {
  const args = lib.buildRsyncArgs({
    sourceDir: '/ws/',
    target: 'domains/x.pl/public_html/',
    user: 'jan',
    host: 's1.mydevil.net',
    sshOpts: ['-p', '22'],
    excludes: ['.git/'],
    del: true,
    dryRun: true,
  });
  assert.ok(args.includes('--safe-links'));
  assert.ok(args.includes('--chmod=go-w'));
  assert.ok(args.includes('--delete-after'));
  assert.ok(args.includes('--dry-run'));
  assert.ok(args.includes('--exclude=.git/'));
  assert.deepEqual(args.slice(-3), ['--', '/ws/', 'jan@s1.mydevil.net:domains/x.pl/public_html/']);
  assert.equal(args[args.indexOf('--rsh') + 1], 'ssh -p 22');
});

test('buildRsyncArgs: --checksum always, --copy-dest only when given', () => {
  const base = { sourceDir: '/ws/', target: 't/', user: 'u', host: 'h.pl', sshOpts: [], excludes: [] };
  assert.ok(lib.buildRsyncArgs(base).includes('--checksum'));
  assert.ok(!lib.buildRsyncArgs(base).some((a) => a.startsWith('--copy-dest')));
  assert.ok(lib.buildRsyncArgs({ ...base, copyDest: '../public_html' }).includes('--copy-dest=../public_html'));
});

test('atomicPaths', () => {
  assert.deepEqual(lib.atomicPaths('domains/x.pl/public_html/'), {
    live: 'domains/x.pl/public_html',
    releases: 'domains/x.pl/public_html.releases',
    name: 'public_html',
  });
  assert.equal(lib.atomicPaths('/usr/home/jan/domains/x.pl/public_nodejs/').name, 'public_nodejs');
  assert.throws(() => lib.atomicPaths("a/b'c/"));
  assert.throws(() => lib.atomicPaths('a/../b/'));
});

test('validatePreserve', () => {
  assert.deepEqual(lib.validatePreserve(['.env', 'uploads/', 'storage/app']), ['.env', 'uploads', 'storage/app']);
  for (const bad of ['/etc/passwd', '../x', 'a/../b', 'a b', '$(id)', '-rf', 'a/./b', '/']) {
    assert.throws(() => lib.validatePreserve([bad]), bad);
  }
  // The release marker describes one release: preserving or sharing it would mix up releases.
  for (const marker of ['.mydevil-deploy', '.mydevil-deploy/', '.mydevil-deploy/release.json']) {
    assert.throws(() => lib.validatePreserve([marker]), /MDD-111: preserve must not include ".*": \.mydevil-deploy\/ is the release marker/);
    assert.throws(() => lib.validateShared([marker]), /MDD-127: shared must not include ".*": \.mydevil-deploy\/ is the release marker/);
  }
  assert.deepEqual(lib.validatePreserve(['app/.mydevil-deploy']), ['app/.mydevil-deploy'], 'only the marker at the release root');
});

test('remoteSh / assertSafeRemotePath reject shell syntax', () => {
  assert.equal(lib.remoteSh('echo hi'), "sh -c 'echo hi'");
  for (const bad of ["a'b", 'a!b', 'a\nb']) assert.throws(() => lib.remoteSh(bad), JSON.stringify(bad));
  for (const bad of ['a;b', 'a b', '$x', '-x', 'a/../b', '`id`']) assert.throws(() => lib.assertSafeRemotePath(bad), bad);
});

test('atomic scripts', () => {
  const paths = { ...lib.atomicPaths('d/x.pl/public_html/'), next: 'd/x.pl/public_html.releases/20261201-101500-ab12' };
  assert.equal(lib.atomicPreserveScript({ ...paths, preserve: [] }), null);
  assert.match(
    lib.atomicPreserveScript({ ...paths, preserve: ['a/b'] }),
    /cp -Rp d\/x\.pl\/public_html\/a\/b d\/x\.pl\/public_html\.releases\/20261201-101500-ab12\/a\/b/,
  );
  for (const keep of [0, 21, 1.5]) {
    assert.throws(() => lib.releasesPrepareScript({ ...paths, keep }), /MDD-902/, String(keep));
  }
  assert.throws(() => lib.releasesSwapScript({ ...paths, id: '../x' }), /MDD-902/);
  assert.ok(lib.RELEASE_ID_RE.test('20261201-101500-ab12'));
});

// Runs the generated remote scripts with the real /bin/sh against a temporary "server".
function runRemote(script, cwd) {
  return spawnSync('/bin/sh', ['-c', script], { cwd, encoding: 'utf8' });
}

/** A finished release: a directory with a marker. */
function release(dir, id, content = id) {
  fs.mkdirSync(path.join(dir, '.mydevil-deploy'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.mydevil-deploy', 'release.json'), `{"id":"${id}","strategy":"atomic"}\n`);
  fs.writeFileSync(path.join(dir, 'v'), content);
}

test('releasesPrepareScript: removes unfinished releases and the oldest beyond keep - 1, then creates the new one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-'));
  try {
    const R = path.join(dir, 'site', 'www.releases');
    const ids = ['20261201-100000-aaaa', '20261201-110000-bbbb', '20261201-120000-cccc'];
    for (const id of ids) release(path.join(R, id), id);
    fs.mkdirSync(path.join(R, '20261201-125959-dead')); // a failed upload: no marker
    const next = 'site/www.releases/20261201-130000-dddd';
    const r = runRemote(lib.releasesPrepareScript({ releases: 'site/www.releases', next, keep: 2 }), dir);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fs.readdirSync(R).sort(), ['20261201-120000-cccc', '20261201-130000-dddd']);

    // First deployment: no releases directory yet.
    const first = runRemote(lib.releasesPrepareScript({ releases: 'site/new.releases', next: 'site/new.releases/x', keep: 3 }), dir);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'site', 'new.releases')), ['x']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lockAcquireScript: ACQUIRED only once owner.txt is written; a failed write removes the lock again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'));
  try {
    fs.mkdirSync(path.join(dir, 'site'));
    const script = guard.lockAcquireScript({ live: 'site/www', token: '0123abcd', owner: 'me', since: '2026-12-01T10:00:00.000Z' });
    const body = /^sh -c '([^']*)'$/.exec(script)?.[1] ?? '';
    const lock = path.join(dir, 'site', 'www.lock');
    // A full quota (found by test/verify/lock.js): a lock whose owner.txt lacks the token could never be released
    // by its own deployment. printf fails as dash and bash do when the write fails (printf … > /dev/full).
    const r = runRemote(`printf() { return 1; }\n${body}`, dir);
    assert.match(r.stdout, /^NOLOCK cannot write site\/www\.lock\/owner\.txt$/m);
    assert.ok(!fs.existsSync(lock), 'the lock is removed again');
    const ok = runRemote(script, dir);
    assert.equal(ok.stdout, 'ACQUIRED\n');
    assert.match(fs.readFileSync(path.join(lock, 'owner.txt'), 'utf8'), /^token=0123abcd$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('releasesSwapScript: the live release moves under its id, the new one takes its place; a failed swap is undone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-'));
  try {
    const live = path.join(dir, 'site', 'www');
    const R = path.join(dir, 'site', 'www.releases');
    release(live, '20261201-100000-aaaa', '1');
    fs.mkdirSync(R);
    const paths = { live: 'site/www', releases: 'site/www.releases', next: 'site/www.releases/20261201-110000-bbbb' };

    // Failure: the new release does not exist -> the live one must be moved back.
    const fail = runRemote(lib.releasesSwapScript({ ...paths, id: '20261201-110000-bbbb' }), dir);
    assert.notEqual(fail.status, 0);
    assert.equal(fs.readFileSync(path.join(live, 'v'), 'utf8'), '1');
    assert.deepEqual(fs.readdirSync(R), []);

    // Success.
    release(path.join(R, '20261201-110000-bbbb'), '20261201-110000-bbbb', '2');
    const ok = runRemote(lib.releasesSwapScript({ ...paths, id: '20261201-110000-bbbb' }), dir);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, 'PREVIOUS 20261201-100000-aaaa\n');
    assert.equal(fs.readFileSync(path.join(live, 'v'), 'utf8'), '2');
    assert.deepEqual(fs.readdirSync(R), ['20261201-100000-aaaa']);
    assert.equal(fs.readFileSync(path.join(R, '20261201-100000-aaaa', 'v'), 'utf8'), '1');

    // A live directory without a marker is kept as unmarked-<new id>; no live directory at all is fine.
    fs.rmSync(path.join(live, '.mydevil-deploy'), { recursive: true });
    release(path.join(R, '20261201-120000-cccc'), '20261201-120000-cccc', '3');
    const unmarked = runRemote(lib.releasesSwapScript({ ...paths, next: 'site/www.releases/20261201-120000-cccc', id: '20261201-120000-cccc' }), dir);
    assert.equal(unmarked.stdout, 'PREVIOUS unmarked-20261201-120000-cccc\n');
    fs.rmSync(live, { recursive: true });
    release(path.join(R, '20261201-130000-dddd'), '20261201-130000-dddd', '4');
    const none = runRemote(lib.releasesSwapScript({ ...paths, next: 'site/www.releases/20261201-130000-dddd', id: '20261201-130000-dddd' }), dir);
    assert.equal(none.status, 0, none.stderr);
    assert.equal(none.stdout, 'PREVIOUS \n');
    assert.equal(fs.readFileSync(path.join(live, 'v'), 'utf8'), '4');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacyCheckScript: reports <target>.next and <target>.prev', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-'));
  try {
    fs.mkdirSync(path.join(dir, 'www.prev'));
    assert.equal(runRemote(lib.legacyCheckScript({ live: 'www' }), dir).stdout, 'LEGACY www.prev\n');
    fs.rmSync(path.join(dir, 'www.prev'), { recursive: true });
    const none = runRemote(lib.legacyCheckScript({ live: 'www' }), dir);
    assert.equal(none.status, 0);
    assert.equal(none.stdout, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateHealthUrl', () => {
  assert.equal(lib.validateHealthUrl('https://example.com'), 'https://example.com/');
  for (const bad of ['ftp://x.pl', 'file:///etc/passwd', 'https://u:p@x.pl/', 'not a url']) {
    assert.throws(() => lib.validateHealthUrl(bad), bad);
  }
});

test('database backup validation', () => {
  assert.equal(lib.validateDbEngine(''), null);
  assert.equal(lib.validateDbEngine('none'), null);
  assert.equal(lib.validateDbEngine('MySQL'), 'mysql');
  assert.throws(() => lib.validateDbEngine('sqlite'));
  assert.equal(lib.validateDbIdentifier('m1111_app', 'db_name'), 'm1111_app');
  for (const bad of ['', 'a-b', 'a b', 'a;b', '$x', 'x'.repeat(65)]) {
    assert.throws(() => lib.validateDbIdentifier(bad, 'db_name'), JSON.stringify(bad));
  }
  assert.equal(lib.validateBackupDir('backups/db/'), 'backups/db');
  for (const bad of ['/abs', '../x', 'domains/x.pl/public_html/b', 'public_nodejs', 'a b', '-x']) {
    assert.throws(() => lib.validateBackupDir(bad), bad);
  }
  assert.equal(lib.validateBackupKeep('10'), 10);
  for (const bad of ['0', '1001', '-1', 'x', '1.5']) assert.throws(() => lib.validateBackupKeep(bad), bad);
  assert.equal(lib.backupTimestamp(new Date('2026-11-29T15:30:00.123Z')), '20261129-153000123Z');
});

test('dbBackupScript: no credentials on the command line, private files, retention', () => {
  const base = { host: 'mysql1.mydevil.net', user: 'm1111', db: 'm1111_app', dir: 'bk', keep: 3, timestamp: '20261129-153000123Z' };
  const mysql = lib.dbBackupScript({ ...base, engine: 'mysql' });
  assert.equal(mysql.file, 'bk/m1111_app-20261129-153000123Z.sql.gz');
  assert.match(mysql.script, /umask 077/);
  assert.match(mysql.script, /--no-tablespaces/);
  assert.match(mysql.script, /--loose-set-gtid-purged=OFF --loose-column-statistics=0 /);
  assert.match(mysql.script, /find \.my\.cnf .*-perm -004.*chmod 600 ~\/\.my\.cnf/);
  assert.match(mysql.script, /tail -n \+4/);
  assert.doesNotMatch(mysql.script, /mysqldump[^;]*(--password|\s-p)/);
  const pg = lib.dbBackupScript({ ...base, engine: 'postgresql', host: 'pgsql1.mydevil.net' });
  assert.equal(pg.file, 'bk/m1111_app-20261129-153000123Z.dump');
  assert.match(pg.script, /--no-password --format=custom/);
  assert.throws(() => lib.dbBackupScript({ ...base, engine: 'mysql', db: 'x;y' }));
  assert.throws(() => lib.dbBackupScript({ ...base, engine: 'mongodb' }));
  assert.match(lib.dbRestoreHint({ ...base, engine: 'mysql', file: mysql.file }), /^gunzip -c bk\/.* \| mysql /);
  assert.match(lib.dbRestoreHint({ ...base, engine: 'postgresql', file: pg.file }), /^pg_restore .*--clean/);
});

test('atomicPaths refuses targets nested inside a web root', () => {
  assert.equal(lib.atomicPaths('domains/x.pl/public_html/').name, 'public_html');
  assert.equal(lib.atomicPaths('/usr/home/jan/domains/x.pl/public_nodejs').name, 'public_nodejs');
  for (const bad of ['domains/x.pl/public_html/app/', '/usr/home/jan/domains/x.pl/public_python/a/b']) {
    assert.throws(() => lib.atomicPaths(bad), /inside a web root/, bad);
  }
});

test('refersToLiveDir', () => {
  const paths = lib.atomicPaths('domains/x.pl/public_nodejs/');
  for (const cmd of ['cd /usr/home/jan/domains/x.pl/public_nodejs && npm ci', 'cp a domains/x.pl/public_nodejs/b']) {
    assert.ok(lib.refersToLiveDir(cmd, paths), cmd);
  }
  assert.ok(lib.refersToLiveDir('cd ../public_nodejs && npm ci', paths));
  assert.ok(lib.refersToLiveDir('cd ../../public_nodejs && npm ci', paths));
  for (const cmd of ['npm ci', 'ls domains/x.pl/public_nodejs.releases', 'ls domains/x.pl/public_nodejs2', 'cd ../public_nodejs.shared', 'ls ../public_nodejs2']) {
    assert.ok(!lib.refersToLiveDir(cmd, paths), cmd);
  }
  const abs = lib.atomicPaths('/usr/home/jan/domains/x.pl/public_html');
  assert.ok(lib.refersToLiveDir('cd /usr/home/jan/domains/x.pl/public_html && php artisan migrate', abs));
});

test('atomic carry-over: allowed pattern characters and generated filters', () => {
  assert.deepEqual(lib.validateAtomicExcludes(['.git', 'uploads/', '*.log', 'cache/[ab]?', 'a/b-c_d@e+f']), [
    '.git', 'uploads/', '*.log', 'cache/[ab]?', 'a/b-c_d@e+f',
  ]);
  for (const bad of ['a b', 'a"b', '$HOME', '`id`', 'a\\b', 'a;b', 'a|b', '{a,b}']) {
    assert.throws(() => lib.validateAtomicExcludes([bad]), bad);
  }
  const paths = { ...lib.atomicPaths('d/x.pl/public_html/'), next: 'd/x.pl/public_html.releases/20261201-101500-ab12' };
  const script = lib.atomicCarryOverScript({ ...paths, excludes: ['.git', 'uploads/'] });
  // The release marker describes the live release: it is excluded first, before any include.
  assert.match(script, /if test -d d\/x\.pl\/public_html; then rsync -a --ignore-existing --prune-empty-dirs "--exclude=\/\.mydevil-deploy\/" "--include=\*\/"/);
  assert.match(script, /"--include=uploads\/" "--include=uploads\/\*\*\*" "--exclude=\*" d\/x\.pl\/public_html\/ d\/x\.pl\/public_html\.releases\/20261201-101500-ab12\//);
  assert.doesNotMatch(script, /--link-dest/, 'carried-over files must be copies, not hard links');
});

test('validateHealthExpect: a status code or range, or one line of text', () => {
  assert.deepEqual(lib.validateHealthExpect(''), { min: 200, max: 399, text: '' });
  assert.deepEqual(lib.validateHealthExpect('200'), { min: 200, max: 200, text: '' });
  assert.deepEqual(lib.validateHealthExpect('200-299'), { min: 200, max: 299, text: '' });
  assert.deepEqual(lib.validateHealthExpect('Welcome'), { min: 200, max: 399, text: 'Welcome' });
  for (const bad of ['399-200', '700', 'a\nb', 'x'.repeat(201)]) {
    assert.throws(() => lib.validateHealthExpect(bad), /MDD-110/, bad);
  }
});

test('validateStrategy: atomic or sync, atomic by default', () => {
  assert.equal(lib.validateStrategy(''), 'atomic');
  assert.equal(lib.validateStrategy('ATOMIC'), 'atomic');
  assert.throws(() => lib.validateStrategy('blue-green'), /MDD-123/);
});

test('validateShared: relative paths, no overlap, not also in preserve', () => {
  assert.deepEqual(lib.validateShared(['storage/', '.env', 'public/uploads/']), ['storage', '.env', 'public/uploads']);
  for (const [paths, preserve, msg] of [
    [['../x'], [], /Invalid shared path/],
    [['/etc'], [], /Invalid shared path/],
    [['a b'], [], /Invalid shared path/],
    [['storage', 'storage/app'], [], /must not overlap/],
    [['public/uploads/', 'public'], [], /must not overlap/],
    [['x', 'x/'], [], /must not overlap/],
    [['.env'], ['.env'], /both in shared and in preserve/],
  ]) {
    assert.throws(() => lib.validateShared(paths, preserve), msg, JSON.stringify(paths));
  }
  // Shared paths go first in the carry-over filters, so they are never copied.
  const script = lib.atomicCarryOverScript({ live: 'a/www', next: 'a/www.releases/x', excludes: ['storage/'], skip: ['storage'] });
  assert.match(script, /"--exclude=\/storage" "--include=\*\/" "--include=storage\/"/);
  assert.equal(lib.sharedLinkScript({ live: 'a/www', next: 'a/www.releases/x', shared: [] }), null);
});

test('sharedLinkScript: seeds from the live release, else the upload; links to the physical path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-'));
  try {
    const real = path.join(dir, 'real');
    fs.mkdirSync(path.join(real, 'site', 'www', 'storage', 'app'), { recursive: true });
    fs.symlinkSync(real, path.join(dir, 'alias')); // like /home -> /usr/home on MyDevil
    const home = path.join(dir, 'alias');
    const live = path.join(real, 'site', 'www');
    const next = path.join(real, 'site', 'www.releases', 'r1');
    fs.writeFileSync(path.join(live, 'storage', 'app', 'photo.jpg'), 'live');
    fs.writeFileSync(path.join(live, '.env'), 'SECRET=live');
    fs.mkdirSync(path.join(next, 'storage'), { recursive: true });
    fs.writeFileSync(path.join(next, 'storage', 'skeleton'), 'upload');
    fs.mkdirSync(path.join(next, 'cache'));
    fs.writeFileSync(path.join(next, 'cache', 'seed'), 'upload');
    const paths = { live: 'site/www', next: 'site/www.releases/r1', shared: ['storage/', '.env', 'cache/', 'public/uploads/', 'logs/app.log'] };

    const r = runRemote(lib.sharedLinkScript(paths), home);
    assert.equal(r.status, 0, r.stderr);
    const S = path.join(real, 'site', 'www.shared');
    assert.equal(r.stdout, `CREATED\nSHARED ${S}\nMISSING logs/app.log\n`);
    // Seeds: live wins over the upload; the upload when the live release has nothing; empty dir otherwise.
    assert.equal(fs.readFileSync(path.join(S, 'storage', 'app', 'photo.jpg'), 'utf8'), 'live');
    assert.ok(!fs.existsSync(path.join(S, 'storage', 'skeleton')));
    assert.equal(fs.readFileSync(path.join(S, '.env'), 'utf8'), 'SECRET=live');
    assert.equal(fs.readFileSync(path.join(S, 'cache', 'seed'), 'utf8'), 'upload');
    assert.deepEqual(fs.readdirSync(path.join(S, 'public', 'uploads')), []);
    // The live release is untouched; the new one links with absolute physical paths.
    assert.ok(fs.lstatSync(path.join(live, 'storage')).isDirectory());
    for (const p of paths.shared.map((x) => x.replace(/\/$/, ''))) {
      assert.equal(fs.readlinkSync(path.join(next, p)), path.join(S, p), p);
    }

    // The next release: the shared copy wins over the upload, and a link in the live release is never a seed.
    const next2 = path.join(real, 'site', 'www.releases', 'r2');
    fs.mkdirSync(path.join(next2, 'storage'), { recursive: true });
    fs.writeFileSync(path.join(next2, 'storage', 'skeleton'), 'upload2');
    fs.rmSync(live, { recursive: true });
    fs.renameSync(next, live);
    fs.writeFileSync(path.join(S, 'storage', 'app', 'new.jpg'), 'written by the app');
    const r2 = runRemote(lib.sharedLinkScript({ ...paths, next: 'site/www.releases/r2' }), home);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, `SHARED ${S}\nMISSING logs/app.log\n`);
    assert.equal(fs.readFileSync(path.join(next2, 'storage', 'app', 'new.jpg'), 'utf8'), 'written by the app');
    assert.ok(!fs.existsSync(path.join(S, 'storage', 'skeleton')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('releasesListScript + parseReleasesList: live first, kept releases oldest first, failed marked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'list-'));
  try {
    const R = path.join(dir, 'www.releases');
    release(path.join(dir, 'www'), '20261201-130000-cccc');
    release(path.join(R, '20261201-120000-bbbb'), '20261201-120000-bbbb');
    release(path.join(R, '20261201-100000-aaaa'), '20261201-100000-aaaa');
    fs.writeFileSync(path.join(R, '20261201-120000-bbbb', '.mydevil-deploy', 'failed'), '');
    fs.mkdirSync(path.join(R, 'no-marker'));
    const r = runRemote(lib.releasesListScript({ live: 'www', releases: 'www.releases' }), dir);
    assert.equal(r.status, 0, r.stderr);
    const list = lib.parseReleasesList(r.stdout);
    assert.deepEqual(list.map((x) => [x.id, x.live, x.failed]), [
      ['20261201-130000-cccc', true, false],
      ['20261201-100000-aaaa', false, false],
      ['20261201-120000-bbbb', false, true],
    ]);
    assert.equal(list[0].strategy, 'atomic');
    // Nothing deployed yet: an empty list, no error.
    const none = runRemote(lib.releasesListScript({ live: 'nope', releases: 'nope.releases' }), dir);
    assert.equal(none.status, 0);
    assert.deepEqual(lib.parseReleasesList(none.stdout), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // A broken marker line is kept with empty fields rather than failing the listing.
  assert.deepEqual(lib.parseReleasesList('REL x 0 {broken\nnoise\n').map((x) => x.id), ['x']);
  // Markers and names are written on the server: no value may carry a line break (JSON.parse makes one of "\n"),
  // a carriage return, ESC or another control character into a message.
  const hostile = JSON.stringify({ id: 'a\n::error::x', time: 't\r::warning::y', commit: '\u001b]0;z\u0007', tool: 'k\u009bm' });
  const [live, kept] = lib.parseReleasesList(`LIVE ${hostile}\nREL r\u001bx 0 ${hostile}\n`);
  assert.deepEqual([live.id, live.time, live.commit, live.tool], ['a?::error::x', 't?::warning::y', '?]0;z?', 'k?m']);
  assert.equal(kept.id, 'r?x');
  assert.equal(lib.printable('ok: plain text, ł €'), 'ok: plain text, ł €', 'printable text and non-ASCII stay as they are');
});

test('lockOwner: the owner lines, one printable line, never the token', async () => {
  const { lockOwner } = await import('../src/deploy.js');
  assert.equal(lockOwner(['token=secret', 'owner=github-actions o/r run 7', 'since=2026-12-01']), 'owner=github-actions o/r run 7, since=2026-12-01');
  assert.equal(lockOwner(['owner=x\r::error::y', 'since=\u001b[2J']), 'owner=x?::error::y, since=?[2J');
  assert.equal(lockOwner([]), 'unknown owner');
});

test('rollbackTarget: --to, else the newest kept release older than the live one and not failed', () => {
  const rel = (id, extra = {}) => ({ id, time: '', commit: '', strategy: 'atomic', tool: '', live: false, failed: false, ...extra });
  const list = [
    rel('20261201-130000-cccc', { live: true }),
    rel('20261201-100000-aaaa'),
    rel('20261201-110000-bbbb'),
    rel('20261201-120000-dead', { failed: true }),
    rel('20261201-140000-dddd'), // newer than the live one (after an earlier rollback)
  ];
  assert.equal(lib.rollbackTarget(list, '').id, '20261201-110000-bbbb');
  assert.equal(lib.rollbackTarget(list, '20261201-140000-dddd').id, '20261201-140000-dddd');
  assert.throws(() => lib.rollbackTarget(list, '20261201-130000-cccc'), /MDD-408: .*it is the live release/);
  assert.throws(() => lib.rollbackTarget(list, '20261201-000000-zzzz'), /MDD-408: .*kept releases: 20261201-100000-aaaa/);
  assert.throws(() => lib.rollbackTarget([rel('20261201-130000-cccc', { live: true })], ''), /MDD-408: No earlier release/);
  assert.equal(lib.rollbackTarget([rel('20261201-100000-aaaa')], '').id, '20261201-100000-aaaa', 'no live release: the newest kept');
});

test('markFailedScript and pruning: failed releases are removed before older ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'failed-'));
  try {
    const R = path.join(dir, 'www.releases');
    for (const id of ['20261201-100000-aaaa', '20261201-110000-bbbb', '20261201-120000-cccc']) release(path.join(R, id), id);
    const mark = runRemote(lib.markFailedScript({ dir: 'www.releases/20261201-120000-cccc' }), dir);
    assert.equal(mark.status, 0, mark.stderr);
    assert.ok(fs.existsSync(path.join(R, '20261201-120000-cccc', '.mydevil-deploy', 'failed')));
    // keep 3: two may stay, so one goes: the failed one, although it is the newest.
    const r = runRemote(lib.releasesPrepareScript({ releases: 'www.releases', next: 'www.releases/20261201-130000-dddd', keep: 3 }), dir);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fs.readdirSync(R).sort(), ['20261201-100000-aaaa', '20261201-110000-bbbb', '20261201-130000-dddd']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
