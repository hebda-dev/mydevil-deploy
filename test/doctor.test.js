// check and doctor (src/doctor.js, src/messages.js): the text catalog in both languages, the language choice,
// the end-of-life thresholds, the action pins in workflows and the output. The commands themselves, on the fake
// server, are tested in test/cli.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MESSAGES, chooseLang, t } from '../src/messages.js';
import { runtimeFinding, workflowFindings, formatFindings, countFindings, offlineChecks, EOL_WARNING_DAYS } from '../src/doctor.js';
import { facts, runtimeBinaries } from '../src/runtime.js';
import { MddError } from '../src/errors.js';
import { resolveSettings } from '../src/config.js';

test('messages: every text in English and Polish, with the same {names}', () => {
  const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, m] of Object.entries(MESSAGES)) {
    assert.ok(m.en && m.pl, key);
    assert.deepEqual(names(m.pl), names(m.en), key);
    assert.notEqual(m.pl, m.en, `${key}: not translated`);
  }
  assert.equal(t('pl', 'lock.free'), 'Żaden deploy nie trzyma blokady');
  assert.equal(t('en', 'summary', { ok: 1, warning: 2, error: 0 }), '1 ok, 2 warning(s), 0 error(s)');
});

test('chooseLang: --lang, then LC_ALL, LC_MESSAGES, LANG; English otherwise', () => {
  assert.equal(chooseLang('pl', {}), 'pl');
  assert.equal(chooseLang('en', { LANG: 'pl_PL.UTF-8' }), 'en');
  assert.equal(chooseLang(undefined, { LANG: 'pl_PL.UTF-8' }), 'pl');
  assert.equal(chooseLang(undefined, { LC_ALL: 'en_US.UTF-8', LANG: 'pl_PL.UTF-8' }), 'en');
  assert.equal(chooseLang(undefined, { LC_MESSAGES: 'pl' }), 'pl');
  assert.equal(chooseLang(undefined, { LANG: 'C.UTF-8' }), 'en');
  assert.equal(chooseLang(undefined, { LANG: 'plt_XX' }), 'en');
});

test('facts: an end-of-life date for every version', () => {
  for (const [name, r] of Object.entries(facts().runtimes)) {
    assert.deepEqual(Object.keys(r.eol).sort(), [...r.versions].sort(), name);
    for (const d of Object.values(r.eol)) assert.match(d, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.match(facts().eol_source, /endoflife\.date/);
});

test('runtimeFinding: past end of life and the next 90 days are warnings, with the version supported longest', () => {
  const day = (s) => new Date(`${s}T12:00:00Z`);
  const past = runtimeFinding('php', '8.1', day('2026-12-02'), 'en');
  assert.equal(past.status, 'warning');
  assert.equal(past.message, 'php 8.1 reached its end of life on 2025-12-31');
  assert.equal(past.fix, 'Set runtime.php to 8.5 and the same version for the website in the DevilWEB panel.');
  const soon = runtimeFinding('php', '8.2', day('2026-12-02'), 'pl');
  assert.equal(soon.status, 'warning');
  assert.equal(soon.message, 'php 8.2 kończy wsparcie 2026-12-31 (za 29 dni)');
  assert.equal(runtimeFinding('node', '22', day('2027-01-30'), 'en').status, 'warning', `${EOL_WARNING_DAYS} days before`);
  assert.equal(runtimeFinding('node', '22', day('2027-01-29'), 'en').status, 'ok');
  assert.equal(runtimeFinding('node', '26', day('2026-12-02'), 'en', 'MyDevil').message, 'node 26 is on MyDevil, supported until 2029-04-30');
  // The brand of the host names the hosting; without one (an alias, another domain) it is the platform.
  assert.equal(runtimeFinding('node', '26', day('2026-12-02'), 'pl', 'SMALL.PL').message, 'node 26 jest na SMALL.PL, wspierany do 2029-04-30');
  assert.equal(runtimeFinding('node', '26', day('2026-12-02'), 'en').message, 'node 26 is on DevilWEB, supported until 2029-04-30');
  assert.equal(runtimeFinding('python', '3.13', day('2026-12-02'), 'en', 'hostUNO').message, 'python 3.13 is on hostUNO, supported until 2029-10-31; 3.15 is supported longer');
});

test('workflowFindings: a tag or branch is a warning, a commit SHA is fine; no workflows, no findings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-'));
  try {
    assert.deepEqual(workflowFindings(dir, 'en'), []);
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.github', 'workflows', 'a.yml'), [
      'jobs:',
      '  d:',
      '    steps:',
      '      - uses: actions/checkout@v4',
      `      - uses: hebda-dev/mydevil-deploy@${'a'.repeat(40)} # v1.0.0`,
      "      - uses: 'hebda-dev/mydevil-deploy@main'",
      '        with: { x: 1 }',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, '.github', 'workflows', 'notes.txt'), 'uses: hebda-dev/mydevil-deploy@v1');
    const found = workflowFindings(dir, 'en');
    assert.deepEqual(found.map((f) => [f.status, f.message]), [
      ['ok', '1 workflow step(s) pin mydevil-deploy to a commit SHA'],
      ['warning', '.github/workflows/a.yml uses mydevil-deploy@main, not a commit SHA'],
    ]);

    // GitLab: the included template must be pinned too (init writes a placeholder when it knows no release).
    fs.rmSync(path.join(dir, '.github'), { recursive: true });
    const include = (ref) => `include:\n  - remote: https://raw.githubusercontent.com/hebda-dev/mydevil-deploy/${ref}/ci/gitlab.yml\n`;
    fs.writeFileSync(path.join(dir, '.gitlab-ci.yml'), include('<full-commit-sha>'));
    assert.deepEqual(workflowFindings(dir, 'en').map((f) => [f.status, f.message]), [
      ['warning', '.gitlab-ci.yml uses mydevil-deploy@<full-commit-sha>, not a commit SHA'],
    ]);
    fs.writeFileSync(path.join(dir, '.gitlab-ci.yml'), include('v0.1.0'));
    assert.match(workflowFindings(dir, 'pl')[0].fix, /^Dołącz ci\/gitlab\.yml z pełnym SHA commita/);
    fs.writeFileSync(path.join(dir, '.gitlab-ci.yml'), include('b'.repeat(40)));
    assert.deepEqual(workflowFindings(dir, 'en').map((f) => [f.status, f.message]), [['ok', '1 workflow step(s) pin mydevil-deploy to a commit SHA']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('offlineChecks: an invalid configuration is one error with its code and fix; nothing else is checked', () => {
  const r = offlineChecks({
    load: () => { throw new MddError('MDD-130', 'node 14 is not available on DevilWEB servers (f)'); },
    where: 'f', cwd: os.tmpdir(), today: new Date(), lang: 'pl',
  });
  assert.equal(r.resolved, null);
  assert.deepEqual(r.findings, [{
    status: 'error', check: 'config', code: 'MDD-130', message: 'node 14 is not available on DevilWEB servers (f)',
    fix: 'Ustaw runtime na najwyższym poziomie pliku konfiguracyjnego jako obiekt wersji dostępnych na serwerach DevilWEB, w cudzysłowach, np. { "php": "8.4", "node": "24" }.',
  }]);
  assert.throws(() => offlineChecks({ load: () => { throw new TypeError('bug'); }, where: 'f', cwd: os.tmpdir(), today: new Date(), lang: 'en' }), TypeError);
});

test('runtimeBinaries: what the placeholders of a runtime run on the server', () => {
  assert.deepEqual(runtimeBinaries({ node: '24' }), ['node24', 'npm24', 'npx24']);
  assert.deepEqual(runtimeBinaries({ php: '8.4', python: '3.13' }), ['php84', 'composer', 'python3.13', 'pip']);
  assert.deepEqual(runtimeBinaries({}), []);
});

test('formatFindings: a mark, the check, the code and message, the fix below, and a summary', () => {
  const findings = [
    { status: 'ok', check: 'config', message: 'fine' },
    { status: 'error', check: 'site', code: 'MDD-410', message: 'wrong type', fix: 'change it' },
  ];
  assert.deepEqual(countFindings(findings), { ok: 1, warning: 0, error: 1 });
  assert.equal(formatFindings(findings, 'en'), [
    '[ OK ] config   fine',
    '[FAIL] site     MDD-410: wrong type',
    '                → change it',
    '',
    '1 ok, 0 warning(s), 1 error(s)',
    '',
  ].join('\n'));
  // A message that quotes the server (a file name, an error) stays one printable line.
  const quoted = formatFindings([{ status: 'warning', check: 'target', message: 'holds (a\n::error::x, b\r::warning::y, \u001b[2J)' }], 'en');
  assert.equal(quoted.split('\n')[0], '[WARN] target   holds (a?::error::x, b?::warning::y, ?[2J)');
  assert.doesNotMatch(quoted, /[\r\u001b]/);
});

test('remoteChecks: a fake server answers each read-only command; findings for every state', async () => {
  const { remoteChecks } = await import('../src/doctor.js');
  const { atomicPaths } = await import('../src/remote/atomic.js');
  const cfg = (over = {}) => ({
    host: 's1.mydevil.net', user: 'login', domain: 'example.com', target: '', paths: null, atomic: true, adopt: false,
    shared: ['storage/', '.env'], preset: { id: 'laravel@1', siteType: 'php' }, ...over,
  });
  const resolved = { runtime: { php: '8.4' } };
  /** Answers by what the command is; `state` changes the answers. */
  const server = (state) => async (cmd) => {
    if (cmd === 'echo mydevil-deploy-ok') return state.ssh ?? 'mydevil-deploy-ok\n';
    if (cmd === 'devil www list') return 'Nazwa domeny  Typ  Katalog / Adres docelowy\n\nexample.com  php  /usr/home/login/domains/example.com\n';
    if (cmd.includes('test -x')) return 'yes php84\nyes composer\n';
    if (cmd.includes('UNMANAGED')) return state.target ?? 'MANAGED\n';
    if (cmd.includes('LOCKED')) return state.lock ?? 'FREE\n';
    if (cmd.includes('printf "LIVE "')) return state.releases ?? '';
    if (cmd.includes('du -sk')) return cmd.includes('.releases') ? '204800\n' : '102400\n';
    if (cmd.includes('df -k')) return state.free ?? '50000000\n';
    if (cmd.includes('authorized_keys')) return state.keys ?? '';
    throw new Error(`unexpected command: ${cmd}`);
  };
  const statuses = (findings) => findings.map((f) => `${f.check}:${f.status}`);

  let f = await remoteChecks({ cfg: cfg(), resolved, capture: server({}), lang: 'en' });
  assert.deepEqual(statuses(f), ['hosting:ok', 'ssh:ok', 'site:ok', 'runtime:ok', 'target:ok', 'lock:ok', 'releases:ok', 'disk:ok', 'shared:ok']);
  assert.match(f.at(-1).message, /PHP reads domains\/example\.com\/public_html\.shared only when php_openbasedir lists it/);

  // Files the tool did not deploy, a failed release kept, little free space.
  f = await remoteChecks({
    cfg: cfg(),
    resolved,
    capture: server({
      target: 'UNMANAGED\nindex.php\nwp-config.php\n',
      releases: 'REL 20261201-100000-ab12 1 {"id":"20261201-100000-ab12","time":"2026-12-01T10:00:00Z"}\nREL 20261201-110000-cd34 0 {"id":"20261201-110000-cd34","time":"2026-12-01T11:00:00Z"}\n',
      free: '1024\n',
    }),
    lang: 'en',
  });
  assert.deepEqual(statuses(f), ['hosting:ok', 'ssh:ok', 'site:ok', 'runtime:ok', 'target:warning', 'lock:ok', 'releases:ok', 'releases:warning', 'disk:warning', 'shared:ok']);
  assert.equal(f[4].code, 'MDD-407');
  assert.match(f[4].message, /\(index\.php, wp-config\.php\)$/);
  assert.equal(f[6].message, '2 kept release(s), 200 MB in domains/example.com/public_html.releases');
  assert.equal(f[7].message, 'Failed release(s) kept: 20261201-100000-ab12');
  assert.equal(f[8].message, 'Only 1 MB free on the account’s disk; a deployment needs about 300 MB');

  // With adopt (or strategy sync) existing files are fine; sync has no releases and no shared reminder.
  f = await remoteChecks({ cfg: cfg({ adopt: true }), resolved, capture: server({ target: 'UNMANAGED\nindex.php\n' }), lang: 'en' });
  assert.equal(f.find((x) => x.check === 'target').status, 'ok');
  f = await remoteChecks({ cfg: cfg({ atomic: false, shared: [], preset: null }), resolved: { runtime: {} }, capture: server({ target: 'UNMANAGED\nx\n' }), lang: 'en' });
  assert.deepEqual(statuses(f), ['hosting:ok', 'ssh:ok', 'site:ok', 'target:ok', 'lock:ok', 'disk:ok']);

  // The directory of the target missing (a typo in target): a deployment could not even take the lock.
  f = await remoteChecks({ cfg: cfg(), resolved, capture: server({ target: 'MISSING\n', lock: 'NODIR\n' }), lang: 'en' });
  const lock = f.find((x) => x.check === 'lock');
  assert.deepEqual([lock.status, lock.code], ['error', 'MDD-411']);
  assert.equal(lock.message, 'domains/example.com does not exist on the server: a deployment could not take the lock domains/example.com/public_html.lock');
  f = await remoteChecks({ cfg: cfg(), resolved, capture: server({ lock: 'NOWRITE\n' }), lang: 'pl' });
  const ro = f.find((x) => x.check === 'lock');
  assert.deepEqual([ro.status, ro.code], ['error', 'MDD-411']);
  assert.equal(ro.message, 'W domains/example.com nie można zapisywać: deploy nie mógłby założyć blokady domains/example.com/public_html.lock');

  // A failed connection ends the checks; a strange answer counts as one too.
  f = await remoteChecks({ cfg: cfg(), resolved, capture: async () => { throw new MddError('MDD-401', 'ssh exited with 255'); }, lang: 'en' });
  assert.deepEqual(f.map((x) => [x.check, x.status, x.code]), [['hosting', 'ok', undefined], ['ssh', 'error', 'MDD-401']]);
  f = await remoteChecks({ cfg: cfg(), resolved, capture: server({ ssh: 'Welcome!\n' }), lang: 'en' });
  assert.deepEqual(statuses(f), ['hosting:ok', 'ssh:error']);

  // A website that does not exist: no target to look at, so the server checks stop there.
  f = await remoteChecks({ cfg: cfg({ domain: 'other.com' }), resolved, capture: server({}), lang: 'en' });
  assert.deepEqual(statuses(f), ['hosting:ok', 'ssh:ok', 'site:error']);
  // With a target set, the other checks still run.
  const withTarget = cfg({ domain: 'other.com', target: 'domains/other.com/public_html', paths: atomicPaths('domains/other.com/public_html') });
  f = await remoteChecks({ cfg: withTarget, resolved, capture: server({}), lang: 'en' });
  assert.equal(f[2].status, 'error');
  assert.ok(f.length > 4);
});

test('hostingFinding: the brand from the server name, an alias resolved by ssh, an unknown host a warning', async () => {
  const { hostingFinding } = await import('../src/doctor.js');
  assert.deepEqual(hostingFinding({ host: 's1.mydevil.net', lang: 'en' }), { status: 'ok', check: 'hosting', message: 's1.mydevil.net is a MyDevil server' });
  // A brand not yet tried on a real account (checked_on_account: null) says so.
  const small = hostingFinding({ host: 'S2.Small.PL', lang: 'pl' });
  assert.equal(small.status, 'ok');
  assert.equal(small.message, 'S2.Small.PL to serwer SMALL.PL; mydevil-deploy nie był jeszcze sprawdzony na koncie SMALL.PL, więc zgłoś, jeśli coś działa inaczej');
  // An alias of ~/.ssh/config: the name ssh resolves decides, and both are shown.
  assert.match(hostingFinding({ host: 'uno', hostname: 's0.hostuno.com', lang: 'en' }).message, /^uno \(s0\.hostuno\.com\) is a hostUNO server; /);
  const unknown = hostingFinding({ host: 'mydevil', hostname: '192.0.2.10', lang: 'en' });
  assert.deepEqual([unknown.status, unknown.message], ['warning', 'mydevil (192.0.2.10) is not a server of MyDevil, SMALL.PL or hostUNO']);
  assert.match(unknown.fix, /^mydevil-deploy is made for hosting on DevilWEB/);
  assert.equal(hostingFinding({ host: 'example.com', lang: 'pl' }).message, 'example.com nie jest serwerem MyDevil, SMALL.PL albo hostUNO');
  // A look-alike domain is no brand.
  assert.equal(hostingFinding({ host: 's1.notmydevil.net', lang: 'en' }).status, 'warning');
});

test('remoteChecks: deploy keys made by init, by their expiry date', async () => {
  const { remoteChecks } = await import('../src/doctor.js');
  const cfg = { host: 'h', user: 'u', domain: '', target: 'domains/x/public_html', paths: { releases: 'domains/x/public_html.releases' }, atomic: false, adopt: false, shared: [], preset: null };
  const keys = [
    'restrict,expiry-time="20270302" mydevil-deploy shop 2026-12-02',
    'restrict,expiry-time="20261210" mydevil-deploy blog 2026-09-11',
    'restrict,expiry-time="20261101" mydevil-deploy old 2026-08-03',
    'restrict mydevil-deploy no-expiry 2026-01-01',
  ].join('\n');
  const capture = async (cmd) => (cmd === 'echo mydevil-deploy-ok' ? 'mydevil-deploy-ok' : cmd.includes('authorized_keys') ? keys : cmd.includes('UNMANAGED') ? 'MISSING' : cmd.includes('LOCKED') ? 'FREE' : '0');
  const f = (await remoteChecks({ cfg, resolved: { runtime: {} }, capture, lang: 'en', today: new Date('2026-12-02T12:00:00Z') })).filter((x) => x.check === 'key');
  assert.deepEqual(f.map((x) => [x.status, x.message]), [
    ['ok', 'Deploy key "mydevil-deploy shop 2026-12-02" is valid until 2027-03-02'],
    ['warning', 'Deploy key "mydevil-deploy blog 2026-09-11" expires on 2026-12-10 (in 8 days)'],
    ['warning', 'Deploy key "mydevil-deploy old 2026-08-03" expired on 2026-11-01'],
  ]);
  assert.match(f[1].fix, /Run mydevil-deploy init again for a new key/);
});


test('offlineChecks: a list that leaves out entries of the preset is a warning; with "..." it is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-list-'));
  try {
    const file = path.join(dir, 'mydevil-deploy.json');
    const run = (data, lang = 'en') => {
      fs.writeFileSync(file, JSON.stringify({ preset: 'laravel@1', ...data }));
      return offlineChecks({ load: () => ({ resolved: resolveSettings({ file }), cfg: null }), where: 'f', cwd: dir, today: new Date('2026-12-04'), lang })
        .findings.filter((x) => x.check === 'preset' && x.status === 'warning');
    };
    let w = run({ exclude: ['.npmrc'], shared: ['storage/'] });
    assert.equal(w.length, 2);
    assert.equal(w[0].message, 'exclude (file) replaces the list of preset laravel@1 and leaves out: .github/, vendor/, node_modules/, .env');
    assert.match(w[0].fix, /put "\.\.\." in exclude, e\.g\. \["\.\.\.", "\.npmrc"\]/);
    assert.equal(w[1].message, 'shared (file) replaces the list of preset laravel@1 and leaves out: .env');
    assert.match(run({ exclude: ['.npmrc'] }, 'pl')[0].message, /^exclude \(file\) zastępuje listę presetu laravel@1 i pomija: \.github\//);
    assert.deepEqual(run({ exclude: ['...', '.npmrc'], shared: ['...'] }), []);
    assert.deepEqual(run({ exclude: ['vendor/', '.github/', 'node_modules/', '.env', '.npmrc'] }), [], 'every entry repeated: fine');
    assert.deepEqual(run({}), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('offlineChecks: composer install without composer.lock is a warning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-lock-'));
  try {
    const file = path.join(dir, 'mydevil-deploy.json');
    const run = (data, lang = 'en') => {
      fs.writeFileSync(file, JSON.stringify(data));
      return offlineChecks({ load: () => ({ resolved: resolveSettings({ file }), cfg: null }), where: 'f', cwd: dir, today: new Date('2026-12-04'), lang })
        .findings.filter((x) => x.check === 'composer');
    };
    // No composer.json: nothing to lock.
    assert.deepEqual(run({ preset: 'laravel@1' }), []);
    fs.writeFileSync(path.join(dir, 'composer.json'), '{}');
    let w = run({ preset: 'laravel@1' });
    assert.equal(w.length, 1);
    assert.equal(w[0].status, 'warning');
    assert.equal(w[0].message, 'prepare_command runs composer install without ./composer.lock (composer.json is there): every deployment installs the newest versions allowed');
    assert.match(w[0].fix, /commit composer\.lock/);
    assert.match(run({ preset: 'php@1' }, 'pl')[0].message, /^prepare_command uruchamia composer install bez \.\/composer\.lock/);
    // An own command, and a source directory.
    fs.mkdirSync(path.join(dir, 'app'));
    fs.writeFileSync(path.join(dir, 'app', 'composer.json'), '{}');
    w = run({ source: 'app', after_activate_command: 'composer.phar install --no-dev' });
    assert.equal(w[0].message.split(' ')[0], 'after_activate_command');
    assert.match(w[0].message, / app\/composer\.lock /);
    // A command without composer install, or the lock file present: fine.
    assert.deepEqual(run({ prepare_command: 'composer dump-autoload' }), []);
    fs.writeFileSync(path.join(dir, 'composer.lock'), '{}');
    assert.deepEqual(run({ preset: 'laravel@1' }), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
