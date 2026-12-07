// Accounts init can offer (src/init/accounts.js): ~/.ssh/config with Include, known_hosts (plain and hashed) and the
// config file, read on a fake HOME.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectAccounts, parseSshConfig, knownServers } from '../src/init/accounts.js';

const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeHostKeyForTestsOnly000000000000000000';
const hasKeygen = spawnSync('ssh-keygen', ['-?']).error === undefined;

function home(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-'));
  for (const [name, text] of Object.entries(files)) {
    const f = path.join(dir, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
  return dir;
}

/** A known_hosts name hashed as ssh-keygen -H does. */
function hashed(name, salt = crypto.randomBytes(20)) {
  return `|1|${salt.toString('base64')}|${crypto.createHmac('sha1', salt).update(name).digest('base64')}`;
}

test('parseSshConfig: plain aliases with their first HostName and User; patterns, negations and Match left out', () => {
  const h = home({
    '.ssh/config': [
      '# a comment',
      'Host shop shop-prod',
      '  HostName s1.mydevil.net',
      '  User login',
      '  User other',
      'host Blog',
      '\tHOSTNAME=s1.small.pl',
      '  user = "blogger"',
      'Host *.mydevil.net',
      '  User wildcard',
      'Host !bastion jump',
      '  User skipped',
      'Match host s1.mydevil.net user second',
      '  HostName ignored.example.com',
      'Host shop',
      '  HostName later.example.com',
      'Host %h-token',
      '  User x',
      'Host s1.hostuno.com',
      '  User uno',
      'Host tokenized',
      '  HostName %h.mydevil.net',
      '',
    ].join('\n'),
  });
  const hosts = Object.fromEntries(parseSshConfig(path.join(h, '.ssh', 'config'), h));
  assert.deepEqual(hosts, {
    shop: { hostname: 's1.mydevil.net', user: 'login' },
    'shop-prod': { hostname: 's1.mydevil.net', user: 'login' },
    blog: { hostname: 's1.small.pl', user: 'blogger' },
    's1.hostuno.com': { user: 'uno' },
    tokenized: { hostname: 'tokenized.mydevil.net' },
  });
});

test('parseSshConfig: Include relative to ~/.ssh, with ~ and wildcards, sorted; a loop and a missing file are harmless', () => {
  const h = home({
    '.ssh/config': 'Include conf.d/*.conf ~/extra/more.conf missing.conf\nInclude config\nHost last\n  User l\n  HostName s109.mydevil.net\n',
    '.ssh/conf.d/b.conf': 'Host second\n  HostName s102.mydevil.net\n  User two\n',
    '.ssh/conf.d/a.conf': 'Host first\n  HostName s1.mydevil.net\n  User one\n',
    '.ssh/conf.d/a.txt': 'Host notincluded\n  User no\n',
    'extra/more.conf': 'Host third\n  HostName s103.mydevil.net\n  User three\n',
  });
  assert.deepEqual([...parseSshConfig(path.join(h, '.ssh', 'config'), h).keys()], ['first', 'second', 'third', 'last']);
});

test('knownServers: plain names, [host]:port, hashed entries of known brands; markers, patterns, other domains left out', () => {
  const h = home({
    '.ssh/known_hosts': [
      `s1.mydevil.net,192.0.2.1 ${KEY}`,
      `[s1.small.pl]:2222 ${KEY}`,
      `${hashed('s2.hostuno.com')} ${KEY}`,
      `${hashed('example.com')} ${KEY}`,
      `@revoked s103.mydevil.net ${KEY}`,
      `@cert-authority *.mydevil.net ${KEY}`,
      `*.small.pl ${KEY}`,
      `github.com ${KEY}`,
      '# s104.mydevil.net',
      '',
    ].join('\n'),
  });
  assert.deepEqual(knownServers([path.join(h, '.ssh', 'known_hosts'), path.join(h, '.ssh', 'missing')]).sort(), ['s1.mydevil.net', 's1.small.pl', 's2.hostuno.com']);
});

test('knownServers: a known_hosts hashed by the real ssh-keygen -H', { skip: !hasKeygen }, () => {
  const h = home({ '.ssh/known_hosts': `s1.mydevil.net ${KEY}\ns1.small.pl ${KEY}\nexample.com ${KEY}\n` });
  const file = path.join(h, '.ssh', 'known_hosts');
  assert.equal(spawnSync('ssh-keygen', ['-H', '-f', file], { encoding: 'utf8' }).status, 0);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /mydevil|small/);
  assert.deepEqual(knownServers([file]).sort(), ['s1.mydevil.net', 's1.small.pl']);
});

test('detectAccounts: the config file first, then ~/.ssh/config; servers without a login from both and known_hosts', () => {
  const h = home({
    '.ssh/config': [
      'Host shop', '  HostName s1.mydevil.net', '  User login',
      'Host client', '  HostName S102.MyDevil.net', '  User client',
      'Host nologin', '  HostName s103.mydevil.net',
      'Host work', '  HostName git.example.com', '  User me',
      'Host s1.mydevil.net', '  User login',
      '',
    ].join('\n'),
    '.ssh/known_hosts': `s1.mydevil.net ${KEY}\n${hashed('s1.small.pl')} ${KEY}\ns1000.mydevil.net ${KEY}\ns104.mydevil.net ${KEY}\n`,
  });
  const existing = { host: 's1.mydevil.net', username: 'login', environments: { staging: { host: 's1.hostuno.com', username: 'stage' }, production: {} } };
  const { accounts, servers } = detectAccounts({ home: h, existing });
  assert.deepEqual(accounts, [
    { username: 'login', host: 's1.mydevil.net', hostname: 's1.mydevil.net', brand: 'mydevil', from: 'config' },
    { username: 'stage', host: 's1.hostuno.com', hostname: 's1.hostuno.com', brand: 'hostuno', from: 'config' },
    { username: 'client', host: 'client', hostname: 's102.mydevil.net', brand: 'mydevil', from: 'ssh_config' },
  ]);
  // s1.mydevil.net already has an account; MyDevil before SMALL.PL, numbers in numeric order.
  assert.deepEqual(servers.map((s) => s.hostname), ['s103.mydevil.net', 's104.mydevil.net', 's1000.mydevil.net', 's1.small.pl']);
});

test('detectAccounts: nothing on a fresh computer', () => {
  assert.deepEqual(detectAccounts({ home: home({}) }), { accounts: [], servers: [] });
});
