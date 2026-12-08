// Runtimes and placeholders (src/runtime.js): data/mydevil-facts.json, the config file's `runtime` object and the
// expansion of {php}, {npm}… in the commands. The CLI side (config print) is tested in test/cli.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { facts, validateRuntime, expandPlaceholders, PLACEHOLDERS, COMMAND_SETTINGS } from '../src/runtime.js';
import { resolveSettings } from '../src/config.js';
import { configSchema } from '../src/schema.js';

function withFile(data, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
  try {
    const file = path.join(dir, 'mydevil-deploy.json');
    fs.writeFileSync(file, JSON.stringify(data));
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('data/mydevil-facts.json: verified public facts, each default among its versions', () => {
  const f = facts();
  assert.match(f.verified, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(f.bin_dir, '/usr/local/bin');
  assert.deepEqual(Object.keys(f.runtimes).sort(), ['node', 'php', 'python']);
  for (const [name, r] of Object.entries(f.runtimes)) {
    assert.ok(r.versions.includes(r.default), `${name}: default ${r.default}`);
    for (const v of r.versions) assert.match(v, /^\d+(\.\d+)?$/, `${name} ${v}`);
    assert.equal(new Set(r.versions).size, r.versions.length, `${name}: duplicates`);
  }
  // Every placeholder needs a runtime the facts know.
  for (const p of Object.values(PLACEHOLDERS)) assert.ok(p.runtime in f.runtimes, p.runtime);
  // Public data only: nothing that looks like a login, a server number or a home directory (server names of the
  // brands are a pattern, s{n}.mydevil.net, see test/brand.test.js).
  assert.doesNotMatch(JSON.stringify(f), /\bs\d+\.(mydevil|small|hostuno)|\/usr\/home\/|\/home\//);
});

test('validateRuntime: known runtimes, quoted versions that exist on MyDevil', () => {
  assert.deepEqual(validateRuntime(undefined, 'f'), {});
  assert.deepEqual(validateRuntime({ php: '8.4', node: '24', python: '3.13' }, 'f'), { php: '8.4', node: '24', python: '3.13' });
  for (const [raw, msg] of [
    ['8.4', /MDD-130: runtime in f must be an object/],
    [['php'], /MDD-130: runtime in f must be an object/],
    [null, /MDD-130/],
    [{ ruby: '3.4' }, /MDD-130: Unknown runtime in f: ruby \(known: node, php, python\)/],
    [{ php: 8.4 }, /MDD-130: runtime\.php in f must be a string, e\.g\. "8\.3" \(in quotes\)/],
    [{ node: '27' }, /MDD-130: node 27 is not available on DevilWEB servers \(f\); available: 16, .*, 26$/],
    [{ php: '8' }, /MDD-130: php 8 is not available/],
  ]) {
    assert.throws(() => validateRuntime(raw, 'f'), msg, JSON.stringify(raw));
  }
});

test('expandPlaceholders: absolute paths of the chosen versions; ${var} and other braces stay', () => {
  const rt = { node: '24', php: '8.4', python: '3.13' };
  const x = (cmd) => expandPlaceholders(cmd, rt, 'prepare_command');
  assert.equal(x('{npm} ci && {npm} run build'), '/usr/local/bin/npm24 ci && /usr/local/bin/npm24 run build');
  assert.equal(x('{node} server.js; {npx} prisma migrate deploy'), '/usr/local/bin/node24 server.js; /usr/local/bin/npx24 prisma migrate deploy');
  assert.equal(x('{php} artisan migrate --force'), '/usr/local/bin/php84 artisan migrate --force');
  assert.equal(x('{composer} install --no-dev'), '/usr/local/bin/php84 /usr/local/bin/composer install --no-dev');
  assert.equal(x('{python} manage.py migrate'), '/usr/local/bin/python3.13 manage.py migrate');
  assert.equal(x('{pip} install -r requirements.txt'), '/usr/local/bin/pip --python /usr/local/bin/python3.13 install -r requirements.txt');
  assert.equal(expandPlaceholders('{php} -v', { php: '5.6' }, 'x'), '/usr/local/bin/php56 -v');
  // Shell syntax that is not a placeholder.
  for (const cmd of ['echo ${HOME} ${foo}', 'cp a.{js,css} b/', 'find . -exec rm {} +', "awk '{ print $1 }' f", 'echo {X}', 'plain']) {
    assert.equal(x(cmd), cmd);
  }
  assert.throws(() => x('{nmp} ci'), /MDD-131: Unknown placeholder \{nmp\} in prepare_command; known: \{node\}, \{npm\}/);
  assert.throws(() => x("awk '{print}' f"), /MDD-131: Unknown placeholder \{print\}/);
  assert.throws(() => expandPlaceholders('{npm} ci', { php: '8.4' }, 'prepare_command'),
    /MDD-131: \{npm\} in prepare_command needs runtime\.node in the config file, e\.g\. "runtime": \{ "node": "22" \}/);
});

test('resolveSettings: runtime from the file expands the commands of every layer', () => {
  const data = {
    runtime: { php: '8.4', node: '24' },
    prepare_command: '{composer} install',
    environments: { production: { after_activate_command: '{php} artisan optimize' } },
  };
  withFile(data, (f) => {
    const r = resolveSettings({ file: f, flags: { migrate_command: '{php} artisan migrate --force', health_url: 'https://example.com/{x}' } });
    assert.deepEqual(r.runtime, { php: '8.4', node: '24' });
    assert.equal(r.values.prepare_command, '/usr/local/bin/php84 /usr/local/bin/composer install');
    assert.equal(r.values.after_activate_command, '/usr/local/bin/php84 artisan optimize');
    assert.equal(r.values.migrate_command, '/usr/local/bin/php84 artisan migrate --force');
    assert.equal(r.origins.migrate_command, 'flag');
    // Only the commands take placeholders.
    assert.equal(r.values.health_url, 'https://example.com/{x}');
    assert.ok(!('runtime' in r.values));
  });
  // A placeholder without a config file has no runtime.
  assert.throws(() => resolveSettings({ flags: { prepare_command: '{npm} ci' } }), /MDD-131: \{npm\} in prepare_command needs runtime\.node/);
  assert.deepEqual(COMMAND_SETTINGS, ['prepare_command', 'migrate_command', 'after_activate_command']);
});

test('schema: runtime lists the versions of the facts, top level only', () => {
  const s = configSchema();
  assert.deepEqual(s.properties.runtime.properties.php.enum, facts().runtimes.php.versions);
  assert.equal(s.properties.runtime.additionalProperties, false);
  assert.ok(!('runtime' in s.properties.environments.additionalProperties.properties));
});
