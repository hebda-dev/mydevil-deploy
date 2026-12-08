// A new account from init (src/init/signup.js, design: m12-new-account-plan.md, D19 and D23.6): when the offer shows,
// both links of a referral always together, the browser only after a number, and nothing sent anywhere.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runInit } from '../src/init.js';
import { NEW_ACCOUNT, isSet, offersSignup, signupLinks, linkArg, openerEnv, openUrl } from '../src/init/signup.js';

const NONE = { accounts: [], servers: [] };
const REFERRAL = 'https://www.mydevil.net/pp/50Z9OOPPVA';

test('offersSignup: only in a terminal, outside CI, with no account found or given', () => {
  assert.equal(offersSignup({ interactive: true, env: {}, found: NONE, given: false }), true);
  assert.equal(offersSignup({ interactive: true, env: { CI: 'false' }, found: NONE, given: false }), true);
  assert.equal(offersSignup({ interactive: false, env: {}, found: NONE, given: false }), false, '--yes or no terminal');
  assert.equal(offersSignup({ interactive: true, env: { CI: 'true' }, found: NONE, given: false }), false, 'CI');
  assert.equal(offersSignup({ interactive: true, env: { CI: '1' }, found: NONE, given: false }), false, 'CI');
  assert.equal(offersSignup({ interactive: true, env: {}, found: NONE, given: true }), false, 'flags or the config file');
  assert.equal(offersSignup({ interactive: true, env: {}, found: { accounts: [{}], servers: [] }, given: false }), false, 'an account');
  assert.equal(offersSignup({ interactive: true, env: {}, found: { accounts: [], servers: [{}] }, given: false }), false, 'a server');
  for (const v of [undefined, '', '0', 'false', 'no', 'NO']) assert.equal(isSet(v), false, String(v));
  for (const v of ['1', 'true', 'yes']) assert.equal(isSet(v), true, v);
  assert.ok(NEW_ACCOUNT.test('new') && NEW_ACCOUNT.test('Nowe') && !NEW_ACCOUNT.test('news') && !NEW_ACCOUNT.test('new@s1.mydevil.net'));
});

test('signupLinks: every brand, the referral link only next to its page without a code; MYDEVIL_DEPLOY_NO_REFERRAL leaves it out', () => {
  const links = signupLinks({ env: {} });
  assert.deepEqual(links.map((l) => [l.brand.id, l.referral, l.url]), [
    ['mydevil', true, REFERRAL],
    ['mydevil', false, 'https://www.mydevil.net/nasza-oferta/'],
    ['small', false, 'https://www.small.pl/#oferta'],
    ['hostuno', false, 'https://www.hostuno.com/our-offer/'],
  ]);
  for (const off of [{ MYDEVIL_DEPLOY_NO_REFERRAL: '1' }, { MYDEVIL_DEPLOY_NO_REFERRAL: 'true' }]) {
    const plain = signupLinks({ env: off });
    assert.ok(plain.every((l) => !l.referral && !l.url.includes('/pp/')));
    assert.deepEqual(plain.map((l) => l.brand.id), ['mydevil', 'small', 'hostuno']);
  }
  assert.equal(signupLinks({ env: { MYDEVIL_DEPLOY_NO_REFERRAL: '0' } }).length, 4);
});

test('linkArg: a link number or nothing', () => {
  assert.equal(linkArg('', 4), 0);
  assert.equal(linkArg('4', 4), 4);
  for (const v of ['0', '5', 'y', '1.5', '-1', 'https://example.com/']) assert.throws(() => linkArg(v, 4), /MDD-602: Type a number from 1 to 4, or nothing/);
});

test('openUrl: the platform opener without a shell, detached, without secret variables; false when it cannot start', async () => {
  /** @type {any[]} */
  const calls = [];
  /** A spawn that starts (or fails with ENOENT) on the next tick. @param {boolean} ok */
  const fake = (ok) => /** @type {any} */ ((/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ opts) => {
    calls.push({ cmd, args, opts });
    const child = Object.assign(new EventEmitter(), { unref: () => calls.push('unref') });
    process.nextTick(() => (ok ? child.emit('spawn') : child.emit('error', new Error('spawn xdg-open ENOENT'))));
    return child;
  });
  const env = { PATH: '/usr/bin', DISPLAY: ':0', MYDEVIL_SSH_KEY: 'secret', GITHUB_TOKEN: 'secret', AWS_SECRET_ACCESS_KEY: 'secret' };
  assert.equal(await openUrl(REFERRAL, { platform: 'linux', env, start: fake(true) }), true);
  assert.equal(calls[0].cmd, 'xdg-open');
  assert.deepEqual(calls[0].args, [REFERRAL]);
  assert.equal(calls[0].opts.shell, undefined);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.stdio, 'ignore');
  assert.deepEqual(calls[0].opts.env, { PATH: '/usr/bin', DISPLAY: ':0' });
  assert.equal(calls[1], 'unref');
  calls.length = 0;
  await openUrl(REFERRAL, { platform: 'darwin', env: {}, start: fake(true) });
  await openUrl(REFERRAL, { platform: 'win32', env: {}, start: fake(true) });
  assert.deepEqual(calls.filter((c) => c !== 'unref').map((c) => [c.cmd, ...c.args]), [
    ['open', REFERRAL],
    ['rundll32', 'url.dll,FileProtocolHandler', REFERRAL],
  ]);
  assert.equal(await openUrl(REFERRAL, { platform: 'linux', env: {}, start: fake(false) }), false);
  assert.equal(await openUrl(REFERRAL, { platform: 'linux', env: {}, start: /** @type {any} */ (() => { throw new Error('EPERM'); }) }), false);
  // Only a plain https link from the registry: nothing a shell or cmd.exe would read reaches the opener.
  for (const url of ['http://www.mydevil.net/', 'https://www.mydevil.net/?a=1&b=2', 'https://x.example/"a', 'file:///etc/passwd', 'https://x.example/ a']) {
    await assert.rejects(() => openUrl(url, { start: fake(true) }), /MDD-902/, url);
  }
  assert.deepEqual(openerEnv({ HOME: '/h', XAUTHORITY: '/h/.Xauthority', SSH_AUTH_SOCK: '/s', MYDEVIL_KNOWN_HOSTS: 'x', NPM_TOKEN: 'x', DB_PASSWORD: 'x' }),
    { HOME: '/h', XAUTHORITY: '/h/.Xauthority', SSH_AUTH_SOCK: '/s' });
});

test('signup.js makes no network request: no http, net, dns or fetch', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'init', 'signup.js'), 'utf8');
  assert.doesNotMatch(src, /node:(https?|http2|net|tls|dns|dgram)|\bfetch\(|XMLHttpRequest|WebSocket/);
});

/**
 * init in a terminal, in a fresh project and a fresh home, with the given answers; ends with "write: no".
 *
 * @param {string[]} answers
 * @param {{ lang?: 'en' | 'pl', env?: NodeJS.ProcessEnv, flags?: object, home?: (dir: string) => void, config?: object }} [o]
 */
async function terminal(answers, { lang = 'en', env = {}, flags = {}, home, config } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signup-'));
  fs.mkdirSync(path.join(dir, '.ssh'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<p>hi</p>\n');
  if (config) fs.writeFileSync(path.join(dir, 'mydevil-deploy.json'), JSON.stringify(config));
  home?.(dir);
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (b) => (text += b));
  for (const a of [...answers, 'n']) input.write(`${a}\n`);
  /** @type {string[]} */
  const opened = [];
  try {
    await assert.rejects(runInit({
      input, output, cwd: dir, file: 'mydevil-deploy.json', force: false, interactive: true, dryRun: false,
      flags, lang, version: '1.0.0', validate: () => {}, home: dir, env,
      open: async (url) => {
        opened.push(url);
        return url !== REFERRAL;
      },
    }), /MDD-601: Nothing written/);
    return { text, opened };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('init without any account: one line offers a new account; "new" shows where, opens nothing without a number, then asks again', async () => {
  const { text, opened } = await terminal(['static', '', 'new', '', 'login@s1.mydevil.net', 'example.com', 'none']);
  assert.match(text, /^Account of production \(login@server\)\n {2}Your login and server[^\n]*\n {2}Creating a new account \(MyDevil, SMALL\.PL, hostUNO\)\? Type new\.\n> /m);
  assert.match(text, /^An account is created in your browser, on the brand's website: [^\n]*mydevil-deploy fills in and sends nothing there\./m);
  // The referral link and the same page without the code, side by side, with who gets what.
  assert.match(text, new RegExp([
    '^ {2}MyDevil: Poland, in Polish, prices in PLN',
    ' {4}1\\) with a referral code: https://www\\.mydevil\\.net/pp/50Z9OOPPVA',
    ' {7}With the code you get 20% off the first payment, and the author of mydevil-deploy gets points for MyDevil services\\. If the order\'s referral code field is empty, type 50Z9OOPPVA\\.',
    ' {4}2\\) without a code: https://www\\.mydevil\\.net/nasza-oferta/',
    ' {2}SMALL\\.PL: Poland, in Polish, prices in PLN',
    ' {4}3\\) https://www\\.small\\.pl/#oferta',
    ' {2}hostUNO: worldwide, in English, prices in EUR, USD or PLN',
    ' {4}4\\) https://www\\.hostuno\\.com/our-offer/$',
  ].join('\n'), 'm'));
  assert.match(text, /^Open a link in your browser\?\n {2}Type its number, or press Enter to open nothing\.\n> /m);
  assert.deepEqual(opened, [], 'Enter opens nothing');
  assert.match(text, /^ {2}- before the first connection, compare the server's key with the brand's list: MyDevil https:\/\/pomoc\.mydevil\.net\/Fingerprint\/, SMALL\.PL https:\/\/pomoc\.small\.pl\/Fingerprint\/, hostUNO https:\/\/docs\.hostuno\.com\/Fingerprint\/;$/m);
  assert.match(text, /never into mydevil-deploy;$/m);
  // The account question comes back, still with the offer, and the account typed then is used.
  assert.equal(text.match(/^Account of production \(login@server\)$/gm)?.length, 2);
  assert.equal(text.match(/Type new\./g)?.length, 2);
  assert.match(text, /^Website of production/m);
});

test('init: a link number opens that link only; a failure says to copy it; a wrong number is asked again', async () => {
  const one = await terminal(['static', '', 'new', '7', '3', 'login@s1.mydevil.net', 'example.com', 'none']);
  assert.match(one.text, /! Type a number from 1 to 4, or nothing/);
  assert.deepEqual(one.opened, ['https://www.small.pl/#oferta']);
  assert.doesNotMatch(one.text, /No browser could be opened/);
  const two = await terminal(['static', '', 'new', '1', 'login@s1.mydevil.net', 'example.com', 'none']);
  assert.deepEqual(two.opened, [REFERRAL]);
  assert.match(two.text, /! No browser could be opened from here; copy the link\./);
});

test('init: MYDEVIL_DEPLOY_NO_REFERRAL=1 shows every brand without the referral link or code', async () => {
  const { text } = await terminal(['static', '', 'new', '', 'login@s1.mydevil.net', 'example.com', 'none'], { env: { MYDEVIL_DEPLOY_NO_REFERRAL: '1' } });
  assert.doesNotMatch(text, /pp\/|50Z9OOPPVA|referral|without a code/);
  assert.match(text, /^ {4}1\) https:\/\/www\.mydevil\.net\/nasza-oferta\/\n {2}SMALL\.PL[^\n]*\n {4}2\) https:\/\/www\.small\.pl\/#oferta$/m);
});

test('init in Polish: "nowe" and "new" both work, and the text is Polish', async () => {
  for (const word of ['nowe', 'new']) {
    const { text } = await terminal(['static', '', word, '', 'login@s1.mydevil.net', 'example.com', 'none'], { lang: 'pl' });
    assert.match(text, /^ {2}Zakładasz nowe konto \(MyDevil, SMALL\.PL, hostUNO\)\? Wpisz nowe\.$/m);
    assert.match(text, /^ {4}1\) z kodem polecającym: https:\/\/www\.mydevil\.net\/pp\/50Z9OOPPVA\n {7}Z kodem dostajesz 20% zniżki na pierwszą płatność, a autor mydevil-deploy dostaje punkty na usługi MyDevil\./m);
    assert.match(text, /^ {4}2\) bez kodu: https:\/\/www\.mydevil\.net\/nasza-oferta\/$/m);
    assert.match(text, /^Gdy konto będzie gotowe:$/m);
  }
});

test('init: no offer in CI, with an account in the flags, the config file, ~/.ssh/config or known_hosts, or for a second environment', async () => {
  const answers = ['static', '', 'login@s1.mydevil.net', 'example.com', 'none'];
  const cases = {
    CI: { env: { CI: 'true' } },
    flags: { flags: { host: 's1.mydevil.net', username: 'login' } },
    'config file': { config: { host: 's1.mydevil.net', username: 'login', environments: { production: { domain: 'example.com' } } } },
    '~/.ssh/config': { home: (/** @type {string} */ d) => fs.writeFileSync(path.join(d, '.ssh', 'config'), 'Host shop\n  HostName s1.small.pl\n  User client\n') },
    known_hosts: { home: (/** @type {string} */ d) => fs.writeFileSync(path.join(d, '.ssh', 'known_hosts'), 's1.hostuno.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeHostKeyForTestsOnly000000000000000000\n') },
  };
  for (const [name, o] of Object.entries(cases)) {
    const { text } = await terminal(name === 'config file' ? ['static', '', '', '', 'none'] : answers, o);
    assert.match(text, /^Account of production/m, name);
    assert.doesNotMatch(text, /Type new|An account is created/, name);
  }
  // Not offered, "new" is not an answer; with two environments, only until the first account is given.
  const { text } = await terminal(['static', 'production, staging', 'new', 'login@s1.mydevil.net', 'example.com', '', 'staging.example.com', 'none'], { env: { CI: '1' } });
  assert.match(text, /! Write it as login@server/);
  const two = await terminal(['static', 'production, staging', 'login@s1.mydevil.net', 'example.com', '', 'staging.example.com', 'none']);
  assert.equal(two.text.match(/Type new\./g)?.length, 1);
  assert.match(two.text, /^Account of staging \(login@server\)\n {2}Your login and server[^\n]*\n> \[login@s1\.mydevil\.net\] /m);
});
