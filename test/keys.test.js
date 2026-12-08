// The key ssh uses for an account (src/init/keys.js): keys of ~/.ssh and the agent, the answer to the key question,
// the Match block in ~/.ssh/mydevil-deploy.conf and the Include line at the top of ~/.ssh/config, on a fake HOME.
// The real ssh -G (no connection) checks that the blocks give each account its own key.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  INCLUDE_LINE, listKeys, agentKeys, accountSsh, identityOf, keyArg, matchBlock, confText, includesConf, hasInclude, sshPlan, writeSsh,
} from '../src/init/keys.js';

const hasSsh = spawnSync('ssh', ['-V']).error === undefined;
const BLOB_A = 'AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyAForTestsOnly00000000000000000000';
const BLOB_B = 'AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyBForTestsOnly00000000000000000000';

function home(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keys-'));
  for (const [name, text] of Object.entries(files)) {
    const f = path.join(dir, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
  return dir;
}

test('listKeys: .pub files with their private key, sorted, marked when the agent holds them', () => {
  const h = home({
    '.ssh/id_login': 'private', '.ssh/id_login.pub': `ssh-ed25519 ${BLOB_A} me@laptop\n`,
    '.ssh/client_rsa': 'private', '.ssh/client_rsa.pub': `ssh-rsa ${BLOB_B}\n`,
    '.ssh/orphan.pub': `ssh-ed25519 ${BLOB_A}\n`, // no private key
    '.ssh/id_login-cert.pub': `ssh-ed25519-cert-v01@openssh.com ${BLOB_A}\n`,
    '.ssh/odd name': 'private', '.ssh/odd name.pub': `ssh-ed25519 ${BLOB_A}\n`,
    '.ssh/junk': 'private', '.ssh/junk.pub': 'not a key\n',
    '.ssh/config': 'Host x\n',
  });
  const keys = listKeys(h, [BLOB_A]);
  assert.deepEqual(keys, [
    { name: 'client_rsa', file: path.join(h, '.ssh', 'client_rsa'), type: 'ssh-rsa', agent: false },
    { name: 'id_login', file: path.join(h, '.ssh', 'id_login'), type: 'ssh-ed25519', agent: true },
  ]);
  assert.deepEqual(listKeys(home()), [], 'no ~/.ssh');
});

test('agentKeys and accountSsh: what ssh-add -L and ssh -G say, read only', async () => {
  /** @type {string[][]} */
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'ssh-add') return `ssh-ed25519 ${BLOB_A} a\nssh-ed25519-cert-v01@openssh.com ${BLOB_B} cert\nssh-rsa ${BLOB_B} b\n`;
    return 'user login\nhostname S1.MyDevil.net\nport 22\nidentitiesonly yes\n';
  };
  assert.deepEqual(await agentKeys(run), [BLOB_A, BLOB_B]);
  assert.deepEqual(await agentKeys(async () => { throw new Error('The agent has no identities.'); }), []);
  assert.deepEqual(await accountSsh({ host: 'shop', username: 'login', run }), { hostname: 's1.mydevil.net', pinned: true });
  assert.deepEqual(calls[1], ['ssh', '-G', '--', 'login@shop']);
  const odd = async () => 'hostname bad;name\nidentitiesonly no\n';
  assert.deepEqual(await accountSsh({ host: 'x', username: 'login', run: odd }), { hostname: '', pinned: false });
});

test('keyArg and identityOf: a number, a path, or nothing; IdentityFile as ~/ when it can be', () => {
  const h = home({ '.ssh/id_login': 'private', 'keys/deploy': 'private', 'keys/with space': 'private', '.ssh/id_login.pub': 'x' });
  const keys = [{ name: 'id_login', file: path.join(h, '.ssh', 'id_login'), type: 'ssh-ed25519', agent: false }];
  assert.equal(keyArg('', keys, h), '');
  assert.equal(keyArg('1', keys, h), path.join(h, '.ssh', 'id_login'));
  assert.throws(() => keyArg('2', keys, h), /from 1 to 1/);
  assert.equal(keyArg('~/keys/deploy', keys, h), path.join(h, 'keys', 'deploy'));
  assert.equal(keyArg(path.join(h, 'keys', 'deploy'), keys, h), path.join(h, 'keys', 'deploy'));
  assert.throws(() => keyArg('~/.ssh/id_login.pub', keys, h), /without \.pub/);
  assert.throws(() => keyArg('~/keys/missing', keys, h), /No such key file/);
  assert.throws(() => keyArg('~/keys/with space', keys, h), /no spaces/);

  assert.equal(identityOf(path.join(h, '.ssh', 'id_login'), h), '~/.ssh/id_login');
  assert.equal(identityOf(path.join(h, 'keys', 'deploy'), h), '~/keys/deploy');
  assert.equal(identityOf('/srv/keys/deploy', h), '/srv/keys/deploy');
  assert.throws(() => identityOf('/srv/keys/%d', h), /MDD-602|no spaces/);
});

test('matchBlock and confText: a block per account, replaced where it is; the rest of the file stays', () => {
  const login = { hostname: 's1.mydevil.net', username: 'login', identity: '~/.ssh/id_login' };
  const client = { hostname: 's1.mydevil.net', username: 'client', identity: '~/.ssh/id_client' };
  assert.deepEqual(matchBlock(login), ['Match host s1.mydevil.net user login', '  IdentityFile ~/.ssh/id_login', '  IdentitiesOnly yes']);
  assert.throws(() => matchBlock({ ...login, hostname: 's1.mydevil.net\nHost *' }), /MDD-902|Unexpected/);
  assert.throws(() => matchBlock({ ...login, username: 'login user' }), /Unexpected/);

  const first = confText('', [login]);
  assert.match(first, /^# The key ssh uses for each account of MyDevil, SMALL\.PL or hostUNO, written by mydevil-deploy init\.\n# .*\n\nMatch host s1\.mydevil\.net user login\n {2}IdentityFile ~\/\.ssh\/id_login\n {2}IdentitiesOnly yes\n$/);
  // The user's comment stays; login gets its new key in place; client is added at the end.
  const edited = first.replace('Match host', '# my note\nMatch host');
  const next = confText(edited, [{ ...login, identity: '~/.ssh/id_new' }, client]);
  assert.equal(next, edited.replace('id_login', 'id_new') + '\nMatch host s1.mydevil.net user client\n  IdentityFile ~/.ssh/id_client\n  IdentitiesOnly yes\n');
  assert.equal(confText(next, [client, login]), next.replace('id_new', 'id_login'), 'the same accounts again: no new blocks');
});

test('includesConf and sshPlan: the Include line at the top, once; a copy of ~/.ssh/config; links left to the user', () => {
  assert.ok(includesConf('Host x\n  User y\ninclude   ~/.ssh/mydevil-deploy.conf other.conf\n', '/h'));
  assert.ok(includesConf('Include="/h/.ssh/mydevil-deploy.conf"\n', '/h'));
  assert.ok(includesConf('Include mydevil-deploy.conf\n', '/h'));
  assert.ok(!includesConf('# Include ~/.ssh/mydevil-deploy.conf\nInclude ~/.ssh/other.conf\n', '/h'));

  const pins = [{ hostname: 's1.mydevil.net', username: 'login', identity: '~/.ssh/id_login' }];
  // A fresh computer: both files are new, no copy.
  const fresh = home();
  const p1 = sshPlan({ home: fresh, pins });
  assert.equal(p1.conf?.mode, 'new');
  assert.deepEqual(p1.include, { path: path.join(fresh, '.ssh', 'config'), content: `${INCLUDE_LINE}\n`, backup: '' });

  // An existing config (CRLF): the line goes first, in its line endings; the copy gets a free name.
  const h = home({ '.ssh/config': 'Host *\r\n  ServerAliveInterval 30\r\n', '.ssh/config.before-mydevil-deploy': 'older' });
  const p2 = sshPlan({ home: h, pins });
  assert.equal(p2.include?.content, `${INCLUDE_LINE}\r\nHost *\r\n  ServerAliveInterval 30\r\n`);
  assert.equal(p2.include?.backup, path.join(h, '.ssh', 'config.before-mydevil-deploy.2'));

  // Already included: only the blocks change.
  const done = home({ '.ssh/config': `${INCLUDE_LINE}\nHost x\n`, '.ssh/mydevil-deploy.conf': confText('', pins) });
  const p3 = sshPlan({ home: done, pins });
  assert.equal(p3.include, null);
  assert.equal(p3.conf?.mode, 'update');
  assert.ok(hasInclude(done));

  // Links (dotfiles): not changed, but a linked config that has the line counts.
  const linked = home({ 'dotfiles/config': 'Host x\n', 'dotfiles/conf': '' });
  fs.mkdirSync(path.join(linked, '.ssh'));
  fs.symlinkSync(path.join(linked, 'dotfiles', 'config'), path.join(linked, '.ssh', 'config'));
  fs.symlinkSync(path.join(linked, 'dotfiles', 'conf'), path.join(linked, '.ssh', 'mydevil-deploy.conf'));
  const p4 = sshPlan({ home: linked, pins });
  assert.equal(p4.conf, null);
  assert.equal(p4.include, null);
  assert.ok(!hasInclude(linked));
  fs.writeFileSync(path.join(linked, 'dotfiles', 'config'), `${INCLUDE_LINE}\n`);
  assert.ok(hasInclude(linked));
});

test('writeSsh: the file 0600, ~/.ssh/config in its own mode with the line on top, the copy 0600 and unchanged', () => {
  const pins = [{ hostname: 's1.mydevil.net', username: 'login', identity: '~/.ssh/id_login' }];
  const original = 'Host shop\n  HostName s1.mydevil.net\n';
  const h = home({ '.ssh/config': original });
  fs.chmodSync(path.join(h, '.ssh', 'config'), 0o644);
  writeSsh(sshPlan({ home: h, pins }));
  const conf = path.join(h, '.ssh', 'mydevil-deploy.conf');
  assert.equal(fs.statSync(conf).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(conf, 'utf8'), /^Match host s1\.mydevil\.net user login$/m);
  assert.equal(fs.readFileSync(path.join(h, '.ssh', 'config'), 'utf8'), `${INCLUDE_LINE}\n${original}`);
  assert.equal(fs.statSync(path.join(h, '.ssh', 'config')).mode & 0o777, 0o644);
  const backup = path.join(h, '.ssh', 'config.before-mydevil-deploy');
  assert.equal(fs.readFileSync(backup, 'utf8'), original);
  assert.equal(fs.statSync(backup).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.join(h, '.ssh')).sort(), ['config', 'config.before-mydevil-deploy', 'mydevil-deploy.conf']);

  // Again: the line is there, so ~/.ssh/config and its copy stay as they are.
  writeSsh(sshPlan({ home: h, pins: [{ ...pins[0], username: 'client', identity: '~/.ssh/id_client' }] }));
  assert.equal(fs.readFileSync(path.join(h, '.ssh', 'config'), 'utf8'), `${INCLUDE_LINE}\n${original}`);
  assert.equal(fs.readdirSync(path.join(h, '.ssh')).length, 3);
  assert.equal(fs.readFileSync(conf, 'utf8').match(/^Match /gm)?.length, 2);

  // A fresh computer: ~/.ssh is made 0700.
  const fresh = home();
  writeSsh(sshPlan({ home: fresh, pins }));
  assert.equal(fs.statSync(path.join(fresh, '.ssh')).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(path.join(fresh, '.ssh', 'config'), 'utf8'), `${INCLUDE_LINE}\n`);
});

test('the real ssh -G: each login on a shared server gets its own key, other logins and the user\'s Host * stay', { skip: !hasSsh }, () => {
  const h = home({ '.ssh/config': 'Host shop\n  HostName s101.mydevil.net\n  User login\nHost *\n  IdentityFile ~/.ssh/id_other\n' });
  writeSsh(sshPlan({
    home: h,
    pins: [
      { hostname: 's101.mydevil.net', username: 'login', identity: '~/.ssh/id_login' },
      { hostname: 's101.mydevil.net', username: 'client', identity: '~/.ssh/id_client' },
    ],
  }));
  // ssh expands ~ in Include to the real home directory, not $HOME: point the line at the fake one for this check.
  const config = path.join(h, '.ssh', 'config');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace(INCLUDE_LINE, `Include ${path.join(h, '.ssh', 'mydevil-deploy.conf')}`));
  const g = (target) => {
    const r = spawnSync('ssh', ['-G', '-F', config, '--', target], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return {
      only: /^identitiesonly (\S+)$/m.exec(r.stdout)?.[1],
      files: [...r.stdout.matchAll(/^identityfile (\S+)$/gm)].map((m) => m[1]),
    };
  };
  assert.deepEqual(g('login@s101.mydevil.net'), { only: 'yes', files: ['~/.ssh/id_login', '~/.ssh/id_other'] });
  assert.deepEqual(g('client@s101.mydevil.net'), { only: 'yes', files: ['~/.ssh/id_client', '~/.ssh/id_other'] });
  assert.deepEqual(g('other@s101.mydevil.net'), { only: 'no', files: ['~/.ssh/id_other'] });
  // An alias keeps its own settings: the block sees the name ssh was given (see the module comment).
  assert.deepEqual(g('shop'), { only: 'no', files: ['~/.ssh/id_other'] });
});
