// Brands on DevilWEB (src/brand.js): the registry in data/mydevil-facts.json and recognising the brand from `host`.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PLATFORM, brands, brandOf, brandNames, hostingName, serverNames } from '../src/brand.js';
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
    for (const key of /** @type {const} */ (['site', 'help', 'fingerprints', 'signup'])) {
      assert.equal(new URL(b[key]).protocol, 'https:', `${b.id}: ${key}`);
    }
    // The host keys are on the brand's own help site; init points there before the first connection (M12).
    assert.equal(new URL(b.fingerprints).hostname, new URL(b.help).hostname, `${b.id}: fingerprints`);
    // One line about the brand for the new-account offer in init, in both languages, with nothing a terminal reads.
    for (const lang of /** @type {const} */ (['en', 'pl'])) assert.match(b.about[lang], /^[\p{L}\p{N} ,.()/-]{5,80}$/u, `${b.id}: about.${lang}`);
    // A referral link is optional (D23.6), points at the brand's own site, carries its code and is never the only
    // way to sign up.
    assert.equal(b.referral === null, b.referral_code === null, `${b.id}: referral and referral_code`);
    if (b.referral !== null) {
      assert.equal(new URL(b.referral).hostname, new URL(b.site).hostname, `${b.id}: referral`);
      assert.notEqual(b.referral, b.signup, `${b.id}: signup without the code`);
      assert.match(/** @type {string} */ (b.referral_code), /^[A-Z0-9]{4,32}$/, `${b.id}: referral_code`);
      assert.ok(b.referral.includes(/** @type {string} */ (b.referral_code)), `${b.id}: the code in the link`);
    }
    if (b.checked_on_account !== null) assert.match(b.checked_on_account, /^\d{4}-\d{2}-\d{2}$/, b.id);
    assert.equal(b.servers.name.split('{n}').length, 2, `${b.id}: one {n} in ${b.servers.name}`);
    assert.ok(Number.isInteger(b.servers.first) && b.servers.first >= 0 && b.servers.first <= b.servers.last, b.id);
  }
});

test('referral links in the READMEs and docs are the ones in the brand registry', () => {
  const root = path.join(import.meta.dirname, '..');
  const known = new Set(brands().map((b) => b.referral).filter(Boolean));
  const files = ['README.md', 'README.pl.md', ...fs.readdirSync(path.join(root, 'docs'), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.md')).map((f) => path.join('docs', f))];
  let count = 0;
  for (const f of files) {
    for (const [link] of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/https?:\/\/[^\s)>\]"']*\/pp\/[^\s)>\]"']*/g)) {
      count++;
      assert.ok(known.has(link), `${f}: ${link}`);
    }
  }
  assert.ok(count > 0, 'the docs link the referral program');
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

test('hostingName and brandNames: the brand of a host for messages, DevilWEB when unknown; all brands as one phrase', () => {
  assert.equal(hostingName('s1.mydevil.net'), 'MyDevil');
  assert.equal(hostingName('S3.SMALL.PL'), 'SMALL.PL');
  assert.equal(hostingName('s0.hostuno.com'), 'hostUNO');
  for (const host of ['mydevil', '192.0.2.10', 'example.com', '', undefined]) assert.equal(hostingName(host), PLATFORM);
  assert.equal(PLATFORM, 'DevilWEB');
  assert.equal(brandNames('en'), 'MyDevil, SMALL.PL or hostUNO');
  assert.equal(brandNames('pl'), 'MyDevil, SMALL.PL albo hostUNO');
});

test('no text the tool shows names MyDevil alone: a brand comes from the host, the panel is DevilWEB (D23.5)', () => {
  const root = path.join(import.meta.dirname, '..');
  /** @param {string} dir @returns {string[]} */
  const js = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? js(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);
  const offending = [];
  for (const rel of [...js('src'), ...js('bin'), 'action.yml']) {
    fs.readFileSync(path.join(root, rel), 'utf8').split('\n').forEach((line, i) => {
      const code = line.trim();
      // Comments may say what was seen on MyDevil; the product's own name (the action's name) stays (D23.3).
      if (/^(\/\/|\*|\/\*|#)/.test(code) || code === "name: 'MyDevil Deploy'") return;
      if (/MyDevil/.test(code) && !(code.includes('SMALL.PL') && code.includes('hostUNO'))) offending.push(`${rel}:${i + 1}: ${code}`);
    });
  }
  assert.deepEqual(offending, [], 'name the brand of the host (hostingName), all brands, or the DevilWEB panel');
});
