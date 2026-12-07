// Brands on DevilWEB (src/brand.js): the registry in data/mydevil-facts.json and recognising the brand from `host`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { brands, brandOf, serverNames } from '../src/brand.js';
import { facts } from '../src/runtime.js';
import { sshConfig } from '../src/init/server.js';

test('data/mydevil-facts.json brands: public facts, each domain owned by one brand', () => {
  assert.match(facts().brands_source, /\d{4}-\d{2}-\d{2}/);
  assert.deepEqual(brands().map((b) => b.id), ['mydevil', 'small', 'hostuno']);
  const owner = new Map();
  for (const b of brands()) {
    assert.ok(b.name, b.id);
    assert.ok(b.ssh_domains.length > 0, `${b.id}: ssh_domains`);
    for (const d of b.ssh_domains) {
      assert.match(d, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, `${b.id}: ${d}`);
      assert.ok(!owner.has(d), `${d} in ${owner.get(d)} and ${b.id}`);
      owner.set(d, b.id);
    }
    for (const key of /** @type {const} */ (['site', 'help', 'signup'])) {
      assert.equal(new URL(b[key]).protocol, 'https:', `${b.id}: ${key}`);
    }
    // A referral link is optional (D23.6), points at the brand's own site and is never the only way to sign up.
    if (b.referral !== null) {
      assert.equal(new URL(b.referral).hostname, new URL(b.site).hostname, `${b.id}: referral`);
      assert.notEqual(b.referral, b.signup, `${b.id}: signup without the code`);
    }
    if (b.checked_on_account !== null) assert.match(b.checked_on_account, /^\d{4}-\d{2}-\d{2}$/, b.id);
    assert.equal(b.servers.name.split('{n}').length, 2, `${b.id}: one {n} in ${b.servers.name}`);
    assert.ok(Number.isInteger(b.servers.first) && b.servers.first >= 0 && b.servers.first <= b.servers.last, b.id);
  }
});

test('brandOf: the brand from the domain of the SSH server, any case, with or without the final dot', () => {
  assert.equal(brandOf('s1.mydevil.net')?.id, 'mydevil');
  assert.equal(brandOf('s1.small.pl')?.name, 'SMALL.PL');
  assert.equal(brandOf('S1.HostUNO.com.')?.id, 'hostuno');
  assert.equal(brandOf('s1.mydevil.net')?.help, 'https://pomoc.mydevil.net/');
});

test('brandOf: unknown host, alias, address, look-alike domain or no host: undefined', () => {
  for (const host of [
    'example.com', 'mydevil', 'deploy-alias', '192.0.2.1', '2001:db8::1', '', undefined,
    'mydevil.net', 'notmydevil.net', 's1.mydevil.net.example.com', 's1.mydevil.network', 's1.small.pl.example.com',
  ]) {
    assert.equal(brandOf(host), undefined, String(host));
  }
});

test('brandOf: a ~/.ssh/config alias is recognised through the host name ssh -G resolves', async () => {
  /** @type {(cmd: string, args: string[]) => Promise<string>} */
  const run = async (cmd, args) => {
    assert.deepEqual([cmd, ...args], ['ssh', '-G', '--', 'shop']);
    return 'user deploy\nhostname s1.small.pl\nport 22\n';
  };
  assert.equal(brandOf('shop'), undefined);
  assert.equal(brandOf((await sshConfig('shop', run)).hostname)?.id, 'small');
});

test('serverNames: every public server name of a brand, each recognised as that brand', () => {
  for (const b of brands()) {
    const names = serverNames(b);
    assert.equal(names.length, b.servers.last - b.servers.first + 1, b.id);
    assert.equal(new Set(names).size, names.length, `${b.id}: duplicates`);
    for (const n of names) {
      assert.match(n, /^s\d+\./, n);
      assert.equal(brandOf(n)?.id, b.id, n);
    }
  }
  assert.ok(serverNames(/** @type {any} */ (brandOf('s1.mydevil.net'))).includes('s1.mydevil.net'));
});
