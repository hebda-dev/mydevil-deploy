// config upgrade (src/upgrade.js): old names, file version steps, a newer preset, CI files and the diff.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RENAME_RULES, FILE_VERSION, fileVersion, upgradeConfig, upgradeCiFile, unifiedDiff, ciFiles, runUpgrade } from '../src/upgrade.js';
import { RENAMED } from '../src/settings.js';
import { PRESETS } from '../src/presets/index.js';
import { definePreset } from '../src/presets/define.js';
import { checkConfigData } from '../src/config.js';
import laravel1 from '../src/presets/laravel@1.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'upgrade');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const json = (data, indent = 2) => `${JSON.stringify(data, null, indent)}\n`;
const FILE = 'mydevil-deploy.json';

test('every old name of RENAMED has a rule, to the name MDD-122 gives', () => {
  assert.deepEqual(Object.keys(RENAME_RULES).sort(), Object.keys(RENAMED).sort());
  for (const [old, rule] of Object.entries(RENAME_RULES)) assert.equal(rule.to, RENAMED[old].split(':')[0], old);
});

test('the file version comes from $schema; without one it is 1', () => {
  assert.equal(FILE_VERSION, 1);
  assert.equal(fileVersion('https://mydevil-deploy.hebda.dev/schema/v1.json'), 1);
  assert.equal(fileVersion('./node_modules/mydevil-deploy/schema/v3.json'), 3);
  assert.equal(fileVersion(undefined), 1);
  assert.equal(fileVersion('https://example.com/schema.json'), 1);
});

test('old names: the fixture becomes a valid file, and a second pass changes nothing', () => {
  const old = fixture('old-names.json');
  assert.throws(() => checkConfigData(JSON.parse(old), FILE), (e) => e.code === 'MDD-122');
  const up = upgradeConfig(old, { file: FILE });
  assert.equal(up.text, fixture('old-names.upgraded.json'));
  assert.doesNotThrow(() => checkConfigData(JSON.parse(up.text), FILE));
  assert.deepEqual(up.changes, [
    'post_deploy_command → prepare_command',
    'atomic → strategy: "atomic"',
    'restart_domain → domain, health_url: "off" added',
    'environments.staging.warmup_url → environments.staging.health_url',
    'environments.staging.restart_domain → environments.staging.domain',
  ]);
  // Only the top level asks: staging sets health_url itself (as warmup_url).
  assert.deepEqual(up.questions.map((q) => [q.id, q.def]), [['config:restart_domain', true]]);
  assert.deepEqual(up.manual, []);

  const again = upgradeConfig(up.text, { file: FILE });
  assert.equal(again.text, up.text);
  assert.deepEqual([again.changes, again.questions, again.manual], [[], [], []]);
});

test('old names: "no" to keeping health_url off leaves it to domain', () => {
  const up = upgradeConfig(fixture('old-names.json'), { file: FILE, answers: { 'config:restart_domain': false } });
  const data = JSON.parse(up.text);
  assert.equal(data.domain, 'example.com');
  assert.equal('health_url' in data, false);
  // staging is still not asked: it sets health_url itself (as warmup_url).
  assert.deepEqual(up.questions.map((q) => q.id), ['config:restart_domain']);
});

test('old names: an environment that inherits health_url from the top level is not asked', () => {
  const text = json({ host: 'h', health_url: 'https://example.com/up', environments: { prod: { restart_domain: 'example.com' } } });
  const up = upgradeConfig(text, { file: FILE });
  assert.deepEqual(up.questions, []);
  assert.deepEqual(JSON.parse(up.text).environments.prod, { domain: 'example.com' });

  const alone = upgradeConfig(json({ environments: { prod: { target: 't', restart_domain: 'example.com' } } }), { file: FILE });
  assert.deepEqual(alone.questions.map((q) => q.id), ['config:environments.prod.restart_domain']);
  assert.deepEqual(JSON.parse(alone.text).environments.prod, { target: 't', domain: 'example.com', health_url: 'off' });
});

test('old names: atomic false is strategy sync; values and conflicts it cannot map are for the user', () => {
  assert.equal(JSON.parse(upgradeConfig(json({ atomic: false }), { file: FILE }).text).strategy, 'sync');
  assert.equal(JSON.parse(upgradeConfig(json({ atomic: 'true' }), { file: FILE }).text).strategy, 'atomic');

  const text = json({ atomic: 'maybe', warmup_url: 'https://example.com/', health_url: 'https://example.com/up' });
  const up = upgradeConfig(text, { file: FILE });
  assert.equal(up.text, text);
  assert.deepEqual(up.changes, []);
  assert.deepEqual(up.manual, [
    'warmup_url: health_url is set too; keep health_url and remove warmup_url',
    'atomic: "maybe" has no strategy to match; set strategy and remove atomic',
  ]);
});

test('the text is written back the way it was: indentation, line endings, final newline; unchanged means byte for byte', () => {
  const four = upgradeConfig(json({ host: 'h', atomic: true }, 4), { file: FILE });
  assert.equal(four.text, json({ host: 'h', strategy: 'atomic' }, 4));
  const tabs = upgradeConfig(json({ host: 'h', atomic: true }, '\t'), { file: FILE });
  assert.equal(tabs.text, json({ host: 'h', strategy: 'atomic' }, '\t'));
  const crlf = upgradeConfig(json({ host: 'h', atomic: true }).replace(/\n/g, '\r\n').trimEnd(), { file: FILE });
  assert.equal(crlf.text, JSON.stringify({ host: 'h', strategy: 'atomic' }, null, 2).replace(/\n/g, '\r\n'));

  const odd = '{"host":"h",   "preset": "node@1"}';
  assert.equal(upgradeConfig(odd, { file: FILE }).text, odd);
});

test('a file newer than this mydevil-deploy, or not a JSON object, is MDD-115', () => {
  const v2 = json({ $schema: 'https://mydevil-deploy.hebda.dev/schema/v2.json' });
  assert.throws(() => upgradeConfig(v2, { file: FILE }), (e) => e.code === 'MDD-115' && /version 2 config file/.test(e.message));
  assert.throws(() => upgradeConfig('[]', { file: FILE }), (e) => e.code === 'MDD-115');
  assert.throws(() => upgradeConfig('{', { file: FILE }), (e) => e.code === 'MDD-115');
});

test('file version steps: applied once, in order, from the version of the file; $schema follows', () => {
  /** A synthetic breaking change: version 2 moves keep_releases into an object (not a real plan). */
  const steps = [
    {
      to: 2,
      apply: (data, ctx) => {
        if ('keep_releases' in data) {
          data.releases = { keep: data.keep_releases };
          delete data.keep_releases;
          ctx.change('keep_releases → releases.keep');
        }
      },
    },
  ];
  const text = json({ $schema: 'https://mydevil-deploy.hebda.dev/schema/v1.json', host: 'h', keep_releases: '3' });
  const up = upgradeConfig(text, { file: FILE, steps, version: 2 });
  assert.deepEqual(JSON.parse(up.text), { $schema: 'https://mydevil-deploy.hebda.dev/schema/v2.json', host: 'h', releases: { keep: '3' } });
  assert.deepEqual(up.changes, ['keep_releases → releases.keep', '$schema: version 1 → 2']);
  const again = upgradeConfig(up.text, { file: FILE, steps, version: 2 });
  assert.equal(again.text, up.text);
  assert.deepEqual(again.changes, []);

  // Without $schema the file is version 1 and gets one; a step that finds nothing still moves the version.
  const bare = upgradeConfig(json({ host: 'h' }), { file: FILE, steps, version: 2 });
  assert.equal(bare.text, json({ $schema: 'https://mydevil-deploy.hebda.dev/schema/v2.json', host: 'h' }));
  // With no steps, a file without $schema stays without one.
  assert.equal(upgradeConfig(json({ host: 'h' }), { file: FILE }).text, json({ host: 'h' }));
});

/** A synthetic next version of laravel (not a real plan): every kind of difference upgradePreset handles. */
const laravel2 = definePreset({
  ...laravel1,
  version: 2,
  runtime: { php: '8.5', node: '24' },
  settings: {
    exclude: [...laravel1.settings.exclude, 'tests/'],
    shared: laravel1.settings.shared,
    prepare_command: laravel1.settings.prepare_command,
    migrate_command: '{php} artisan migrate --force --isolated',
    health_expect: 'ok',
  },
});
const presets = [...PRESETS, laravel2];
const LARAVEL = {
  preset: 'laravel@1',
  host: 's1.mydevil.net',
  username: 'deploy',
  target: 'domains/example.com/public_html',
  exclude: ['...', 'storage/logs/'],
  environments: { prod: {} },
};

test('a newer preset: by default every difference keeps the value of the old version', () => {
  const up = upgradeConfig(json(LARAVEL), { file: FILE, preset: 'laravel@2', presets });
  const data = JSON.parse(up.text);
  assert.deepEqual(Object.keys(data), ['preset', 'runtime', 'host', 'username', 'target', 'exclude', 'migrate_command', 'after_activate_command', 'health_expect', 'environments']);
  assert.equal(data.preset, 'laravel@2');
  assert.deepEqual(data.runtime, { php: '8.4' });
  assert.deepEqual(data.exclude, [...laravel1.settings.exclude, 'storage/logs/']);
  assert.equal(data.migrate_command, laravel1.settings.migrate_command);
  assert.equal(data.after_activate_command, laravel1.settings.after_activate_command);
  assert.equal(data.health_expect, '200-399'); // laravel@1 left it to the default
  assert.deepEqual(up.questions.map((q) => [q.id, q.def]), [
    ['preset:exclude', false],
    ['preset:migrate_command', false],
    ['preset:after_activate_command', false],
    ['preset:health_expect', false],
    ['preset:runtime.php', false],
  ]);
  assert.deepEqual(up.notes, ['laravel@2 also uses node 24, which laravel@1 did not']);
  assert.deepEqual(up.manual, []);
  assert.equal(up.changes.at(-1), 'preset: laravel@1 → laravel@2');
});

test('a newer preset: "yes" takes the new value, and a value the file sets itself is not asked', () => {
  const yes = Object.fromEntries(['exclude', 'migrate_command', 'after_activate_command', 'health_expect', 'runtime.php'].map((k) => [`preset:${k}`, true]));
  const up = upgradeConfig(json(LARAVEL), { file: FILE, preset: 'laravel@2', presets, answers: yes });
  assert.deepEqual(JSON.parse(up.text), { ...LARAVEL, preset: 'laravel@2' });

  const own = upgradeConfig(json({ ...LARAVEL, migrate_command: 'true', runtime: { php: '8.3' } }), { file: FILE, preset: 'laravel@2', presets });
  const ids = own.questions.map((q) => q.id);
  assert.ok(!ids.includes('preset:migrate_command') && !ids.includes('preset:runtime.php'), ids.join());
  assert.deepEqual(JSON.parse(own.text).runtime, { php: '8.3' });
});

test('a newer preset: another website type or new required settings are for the user', () => {
  const other = definePreset({
    ...laravel1,
    version: 3,
    site_type: 'nodejs',
    requires: { target: { pattern: '^domains/[^/]+/public_nodejs/?$', example: 'domains/example.com/public_nodejs' } },
  });
  const up = upgradeConfig(json(LARAVEL), { file: FILE, preset: 'laravel@3', presets: [...PRESETS, other] });
  assert.deepEqual(up.manual, [
    'laravel@3 is made for "nodejs" websites, laravel@1 for "php": change the website type in the DevilWEB panel before the next deployment',
    `laravel@3 needs target like domains/example.com/public_nodejs: check it in ${FILE}`,
  ]);
});

test('a newer preset: the wrong target is MDD-132; without --preset it is only a note', () => {
  const text = json(LARAVEL);
  for (const [preset, re] of [
    ['laravel@1', /not newer than laravel@1/],
    ['node@1', /must be a version of laravel \(laravel@1, laravel@2\), not node@1/],
    ['laravel@9', /must be a version of laravel/],
  ]) {
    assert.throws(() => upgradeConfig(text, { file: FILE, preset, presets }), (e) => e.code === 'MDD-132' && re.test(e.message), preset);
  }
  assert.throws(() => upgradeConfig(json({ host: 'h' }), { file: FILE, preset: 'laravel@2', presets }), (e) => e.code === 'MDD-132' && /it has none/.test(e.message));

  const plain = upgradeConfig(text, { file: FILE, presets });
  assert.equal(plain.text, text);
  assert.deepEqual(plain.questions.map((q) => [q.id, q.def]), [['preset', false]]);
  assert.deepEqual(plain.notes, ['preset laravel@1 has a newer version, laravel@2: --preset laravel@2 shows the differences (laravel@1 keeps working)']);
  assert.deepEqual(upgradeConfig(text, { file: FILE }).notes, []); // the real registry has only @1
  // "yes" in a terminal is --preset laravel@2.
  const moved = upgradeConfig(text, { file: FILE, presets, answers: { preset: true } });
  assert.equal(moved.text, upgradeConfig(text, { file: FILE, presets, preset: 'laravel@2' }).text);
  assert.deepEqual(moved.notes, ['laravel@2 also uses node 24, which laravel@1 did not']);
});

test('CI file: inputs of the action and flags of the CLI; a second pass changes nothing', () => {
  const file = '.github/workflows/deploy.yml';
  const up = upgradeCiFile(fixture('deploy.yml'), { file });
  assert.equal(up.text, fixture('deploy.upgraded.yml'));
  assert.deepEqual(up.changes, [
    `${file}:18: post_deploy_command → prepare_command`,
    `${file}:20: atomic → strategy: atomic`,
    `${file}:21: restart_domain → domain, health_url: 'off' added`,
    `${file}:25: --restart-domain → --domain`,
    `${file}:26: --warmup-url → --health-url`,
    `${file}:26: --atomic → --strategy atomic`,
  ]);
  // The command line sets --warmup-url, so --restart-domain needs no question.
  assert.deepEqual(up.questions.map((q) => q.id), [`ci:${file}:21`]);
  const again = upgradeCiFile(up.text, { file });
  assert.equal(again.text, up.text);
  assert.deepEqual(again.changes, []);
});

test('CI file: question ids keep the line numbers of the file, whatever the answers', () => {
  const step = (domain) => ['      - uses: hebda-dev/mydevil-deploy@1111111111111111111111111111111111111111', '        with:', `          restart_domain: ${domain}`];
  const text = ['jobs:', '  a:', '    steps:', ...step('a.example.com'), ...step('b.example.com'), ''].join('\n');
  const ids = upgradeCiFile(text, { file: 'w.yml' }).questions.map((q) => q.id);
  assert.deepEqual(ids, ['ci:w.yml:6', 'ci:w.yml:9']);
  const up = upgradeCiFile(text, { file: 'w.yml', answers: { 'ci:w.yml:6': false } });
  assert.deepEqual(up.questions.map((q) => q.id), ids);
  assert.match(up.text, /domain: a\.example\.com\n {6}- uses/);
  assert.match(up.text, /domain: b\.example\.com\n {10}health_url: 'off'\n$/);
});

test('CI file: with: before uses:, CRLF, a command on --flag= and a CLI step without the old flags', () => {
  const text = ['steps:', '  - name: Deploy', '    with:', '      warmup_url: https://example.com/', '    uses: hebda-dev/mydevil-deploy@v0', '  - run: npx mydevil-deploy deploy --warmup-url=https://example.com/ --restart-domain example.com', ''].join('\r\n');
  const up = upgradeCiFile(text, { file: 'w.yml' });
  assert.equal(up.text, text.replace('warmup_url:', 'health_url:').replace('--warmup-url=', '--health-url=').replace('--restart-domain', '--domain'));
  assert.deepEqual(up.questions, []);

  const keep = upgradeCiFile('script:\n  - npx --yes mydevil-deploy@0.2.0 deploy --restart-domain example.com\n', { file: '.gitlab-ci.yml' });
  assert.equal(keep.text, 'script:\n  - npx --yes mydevil-deploy@0.2.0 deploy --health-url off --domain example.com\n');
});

test('CI file: expressions, --atomic=<value> and conflicts are for the user; other tools are left alone', () => {
  const text = [
    '- uses: hebda-dev/mydevil-deploy@v0',
    '  with:',
    '    atomic: ${{ inputs.atomic }}',
    '    warmup_url: https://example.com/',
    '    health_url: https://example.com/up',
    '- run: mydevil-deploy deploy --atomic=false',
    '- run: other-tool --atomic --warmup-url x -c mydevil-deploy.json',
    '',
  ].join('\n');
  const up = upgradeCiFile(text, { file: 'w.yml' });
  assert.equal(up.text, text);
  assert.deepEqual(up.manual, [
    'w.yml:3: atomic: ${{ inputs.atomic }} has no strategy to match; set strategy and remove atomic',
    'w.yml:4: health_url is set too; keep health_url and remove warmup_url',
    'w.yml:6: --atomic with a value has no --strategy to match; set --strategy and remove --atomic',
  ]);
});

test('unifiedDiff: hunks with three lines of context, removed lines first', () => {
  assert.equal(unifiedDiff('a\n', 'a\n', 'f'), '');
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  const after = [...before];
  after[1] = 'two';
  after[17] = 'eighteen';
  assert.equal(
    unifiedDiff(`${before.join('\n')}\n`, `${after.join('\n')}\n`, 'f.json'),
    [
      '--- a/f.json',
      '+++ b/f.json',
      '@@ -1,5 +1,5 @@',
      ' line 1',
      '-line 2',
      '+two',
      ' line 3',
      ' line 4',
      ' line 5',
      '@@ -15,6 +15,6 @@',
      ' line 15',
      ' line 16',
      ' line 17',
      '-line 18',
      '+eighteen',
      ' line 19',
      ' line 20',
      '',
    ].join('\n'),
  );
  // Close changes share one hunk; an added line counts only on the + side.
  const near = unifiedDiff('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n', 'g');
  assert.equal(near, '--- a/g\n+++ b/g\n@@ -1,4 +1,5 @@\n a\n-b\n+B\n c\n d\n+e\n');
});

test('runUpgrade in a terminal: an answer may bring the next question; "no" to writing is MDD-133', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-'));
  const text = json({ host: 's1.mydevil.net', username: 'u', target: 't', restart_domain: 'example.com', environments: { prod: { target: 'p', restart_domain: 'prod.example.com' } } });
  fs.writeFileSync(path.join(cwd, FILE), text);
  /** @type {string[]} */
  const asked = [];
  const log = [];
  const out = [];
  const io = {
    cwd,
    file: FILE,
    ask: async (q) => {
      asked.push(q.id);
      return q.id !== 'config:restart_domain'; // health_url on at the top level, off in prod
    },
    out: (t) => out.push(t),
    log: (l) => log.push(l),
  };
  await assert.rejects(runUpgrade({ ...io, confirm: async () => false }), (e) => e.code === 'MDD-133' && /nothing was written/.test(e.message));
  assert.equal(fs.readFileSync(path.join(cwd, FILE), 'utf8'), text);
  assert.deepEqual(asked, ['config:restart_domain', 'config:environments.prod.restart_domain']);
  assert.match(out.join(''), /^--- a\/mydevil-deploy\.json\n/);

  asked.length = 0;
  assert.equal(await runUpgrade({ ...io, confirm: async () => true }), 0);
  const data = JSON.parse(fs.readFileSync(path.join(cwd, FILE), 'utf8'));
  assert.equal('health_url' in data, false);
  assert.deepEqual(data.environments.prod, { target: 'p', domain: 'prod.example.com', health_url: 'off' });
  assert.equal(log.at(-1), `Written: ${FILE}.`);

  // --yes, --dry-run and --check ask nothing.
  fs.writeFileSync(path.join(cwd, FILE), text);
  asked.length = 0;
  for (const mode of [{ dryRun: true }, { check: true }, { yes: true }]) await runUpgrade({ ...io, ...mode });
  assert.deepEqual(asked, []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, FILE), 'utf8')).health_url, 'off');
});

test('ciFiles: GitHub and Forgejo workflows, .gitlab-ci.yml and bitbucket-pipelines.yml', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-'));
  assert.deepEqual(ciFiles(cwd), []);
  for (const f of ['.github/workflows/b.yml', '.github/workflows/a.yaml', '.github/workflows/notes.md', '.forgejo/workflows/deploy.yml', '.gitlab-ci.yml', 'bitbucket-pipelines.yml']) {
    fs.mkdirSync(path.join(cwd, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(cwd, f), '');
  }
  assert.deepEqual(ciFiles(cwd), ['.github/workflows/a.yaml', '.github/workflows/b.yml', '.forgejo/workflows/deploy.yml', '.gitlab-ci.yml', 'bitbucket-pipelines.yml']);
});
