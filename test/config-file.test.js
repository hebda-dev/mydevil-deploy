// The config file (src/config.js) and its schema (src/schema.js): keys, environments, layers and origins.
// The CLI commands that use them (config print / validate, --env) are tested in test/cli.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readConfigFile, resolveSettings, describeSettings } from '../src/config.js';
import { configSchema, configSchemaText } from '../src/schema.js';
import { CONFIG_KEYS, SETTINGS, setting, suggest } from '../src/settings.js';
import { accessor } from '../src/cli.js';
import { readConfig } from '../src/deploy.js';
import { DB_ENGINES } from '../src/remote/db.js';

const ROOT = path.join(import.meta.dirname, '..');

function withFile(data, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  try {
    const file = path.join(dir, 'mydevil-deploy.json');
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('readConfigFile: settings, $schema and environments; unknown keys get a suggestion', () => {
  withFile({ $schema: 'x', host: 's1.mydevil.net', known_hosts: 'k', environments: { staging: { domain: 'a.example.com' } } }, (f) => {
    assert.equal(readConfigFile(f).host, 's1.mydevil.net');
  });
  for (const [data, msg] of [
    [{ helth_url: 'x' }, /MDD-115: Unknown setting in .*: helth_url \(did you mean health_url\?\)/],
    [{ environment: {} }, /MDD-115: Unknown setting in .*: environment \(did you mean environments\?\)/],
    [{ zzzzzzzz: 1 }, /MDD-115: Unknown setting in .*: zzzzzzzz$/],
    [{ ssh_private_key: 'x' }, /MDD-116: ssh_private_key must not be stored in a config file/],
    [{ warmup_url: 'x' }, /MDD-122: warmup_url in .* is now health_url/],
    [{ command: 'rollback' }, /MDD-115: Unknown setting in .*: command/],
    [{ environments: {} }, /MDD-129: environments in .* must be an object with at least one environment/],
    [{ environments: { Prod: {} } }, /MDD-129: Invalid environment name in .*: "Prod"/],
    [{ environments: { prod: 'x' } }, /MDD-129: Environment prod in .* must be an object/],
    [{ environments: { prod: { environments: {} } } }, /MDD-115: environments can only be set at the top level of the file, not in .*, environment prod/],
    [{ environments: { prod: { runtime: { php: '8.4' } } } }, /MDD-115: runtime can only be set at the top level/],
    [{ runtime: { php: '9.9' } }, /MDD-130: php 9\.9 is not available on DevilWEB servers/],
    [{ environments: { prod: { ssh_private_key: 'x' } } }, /MDD-116/],
    [{ $schema: 1 }, /MDD-115: \$schema in .* must be a string/],
    ['[1]', /MDD-115: Config file .* must contain a JSON object/],
    ['{', /MDD-115: Cannot read config file/],
  ]) {
    withFile(data, (f) => assert.throws(() => readConfigFile(f), msg, JSON.stringify(data)));
  }
  assert.equal(suggest('hots', CONFIG_KEYS), 'host');
  assert.equal(suggest('target_dir', CONFIG_KEYS), 'target');
});

test('resolveSettings: default < file < environment < flag, each with its origin', () => {
  const data = {
    host: 's1.mydevil.net', username: 'file-user', domain: 'example.com', keep_releases: '3',
    environments: { production: { username: 'prod-user' }, staging: { domain: 'staging.example.com', username: 'stage-user' } },
  };
  withFile(data, (f) => {
    const r = resolveSettings({ file: f, env: 'staging', flags: { username: 'flag-user', dry_run: true, port: undefined } });
    assert.equal(r.env, 'staging');
    assert.deepEqual(r.values, { host: 's1.mydevil.net', username: 'flag-user', domain: 'staging.example.com', keep_releases: '3', dry_run: true });
    assert.deepEqual(r.origins, { host: 'file', username: 'flag', domain: 'env:staging', keep_releases: 'file', dry_run: 'flag' });
    const all = describeSettings(r);
    assert.deepEqual(all.port, { value: '22', origin: 'default' });
    assert.deepEqual(all.exclude, { value: '.github/', origin: 'default' });
    assert.deepEqual(all.domain, { value: 'staging.example.com', origin: 'env:staging' });
    assert.ok(!('ssh_private_key' in all) && !('command' in all), 'only what a config file may hold');

    // Several environments and none chosen: an error, never a default (M3-D4).
    assert.throws(() => resolveSettings({ file: f }), /MDD-129: .* has several environments \(production, staging\): choose one with --env/);
    assert.throws(() => resolveSettings({ file: f, env: 'dev' }), /MDD-129: No environment dev in .*; it has: production, staging/);
  });
  // The only environment is used without asking.
  withFile({ host: 'h', environments: { production: { domain: 'example.com' } } }, (f) => {
    const r = resolveSettings({ file: f });
    assert.equal(r.env, 'production');
    assert.equal(r.origins.domain, 'env:production');
  });
  withFile({ host: 'h' }, (f) => {
    assert.throws(() => resolveSettings({ file: f, env: 'production' }), /MDD-129: Environment production was asked for, but .* has no environments/);
  });
  // No file: flags only.
  assert.deepEqual(resolveSettings({ flags: { host: 'h' } }), { values: { host: 'h' }, origins: { host: 'flag' }, env: '', runtime: {}, preset: null });
});

test('schema/v1.json is generated from the registry and covers every config key', () => {
  assert.equal(fs.readFileSync(path.join(ROOT, 'schema', 'v1.json'), 'utf8'), configSchemaText(), 'regenerate schema/v1.json from src/schema.js');
  const schema = configSchema();
  for (const key of CONFIG_KEYS) assert.ok(key in schema.properties, key);
  assert.deepEqual(Object.keys(schema.properties.environments.additionalProperties.properties).sort(), [...CONFIG_KEYS].sort());
  assert.equal(schema.properties.exclude.type, 'array');
  assert.equal(schema.properties.dry_run.type, 'boolean');
  assert.ok(!('ssh_private_key' in schema.properties));
});

test('schema: whole numbers as numbers or strings, the values of strategy, restart, db_backup and rollback_on_failure', () => {
  const p = configSchema().properties;
  assert.deepEqual(p.keep_releases.anyOf, [{ type: 'integer', minimum: 1, maximum: 20 }, { type: 'string', pattern: '^[0-9]*$' }]);
  assert.deepEqual(p.port.anyOf[0], { type: 'integer', minimum: 1, maximum: 65535 });
  assert.deepEqual(p.db_backup_keep.anyOf[0], { type: 'integer', minimum: 1, maximum: 1000 });
  assert.deepEqual(p.strategy.enum, ['atomic', 'sync']);
  assert.deepEqual(p.db_backup.enum, ['none', 'mysql', 'postgresql']);
  assert.deepEqual(p.restart, { type: ['string', 'boolean'], enum: ['auto', 'true', 'false', true, false], description: setting('restart').action.description });
  assert.deepEqual(p.rollback_on_failure.enum, ['true', 'false', true, false]);
  // Environments take the same.
  assert.deepEqual(configSchema().properties.environments.additionalProperties.properties.restart, p.restart);
});

test('registry values and ranges are what the deployment accepts; true and false as JSON booleans', () => {
  assert.deepEqual(setting('db_backup').values, ['none', ...DB_ENGINES]);
  const base = { host: 's1.mydevil.net', username: 'login', target: 'domains/example.com/public_nodejs', domain: 'example.com', migrate_command: 'true', db_name: 'app', db_host: 'mysql1.mydevil.net' };
  const read = (values) => readConfig(accessor({ ...base, ...values }));
  for (const s of SETTINGS.filter((x) => x.values)) {
    for (const v of s.values) assert.doesNotThrow(() => read({ [s.name]: v }), `${s.name}: ${v}`);
    assert.throws(() => read({ [s.name]: 'other' }), /MDD-1\d\d/, s.name);
  }
  for (const s of SETTINGS.filter((x) => x.integer)) {
    const { minimum, maximum } = /** @type {{ minimum: number, maximum: number }} */ (s.integer);
    const extra = s.name === 'db_backup_keep' ? { db_backup: 'mysql' } : {}; // read only with a backup
    for (const n of [minimum, maximum, String(maximum)]) assert.doesNotThrow(() => read({ ...extra, [s.name]: n }), `${s.name}: ${n}`);
    for (const n of [minimum - 1, maximum + 1]) assert.throws(() => read({ ...extra, [s.name]: n }), /MDD-1\d\d/, `${s.name}: ${n}`);
  }
  assert.equal(read({ restart: false }).restart, 'false');
  assert.equal(read({ restart: true }).restart, 'true');
  assert.equal(read({ rollback_on_failure: false }).rollbackOnFailure, false);
  assert.equal(read({ keep_releases: 3 }).keep, 3);
  // Only where true and false are values: elsewhere a boolean is still MDD-117.
  for (const name of ['strategy', 'host', 'db_backup']) assert.throws(() => read({ [name]: true }), /MDD-117/, name);
});

test('resolveSettings: a list replaces the one below; "..." keeps it in place, on every layer', () => {
  const laravel = ['.github/', 'vendor/', 'node_modules/', '.env'];
  // Without "...": the file's list replaces the preset's (and vendor/ would be uploaded).
  withFile({ preset: 'laravel@1', exclude: ['.npmrc'] }, (f) => {
    const r = resolveSettings({ file: f });
    assert.deepEqual(r.values.exclude, ['.npmrc']);
    assert.equal(r.origins.exclude, 'file');
  });
  // File over preset, environment over file, flag (action input: one item per line) over environment.
  withFile({ preset: 'laravel@1', exclude: ['...', '.npmrc'], environments: { prod: { exclude: ['.cache/', '...'], shared: ['...', 'public/uploads/'] } } }, (f) => {
    let r = resolveSettings({ file: f, env: 'prod' });
    assert.deepEqual(r.values.exclude, ['.cache/', ...laravel, '.npmrc']);
    assert.equal(r.origins.exclude, 'env:prod + file + preset laravel@1');
    assert.deepEqual(r.values.shared, ['storage/', '.env', 'public/uploads/']);
    assert.equal(r.origins.shared, 'env:prod + preset laravel@1');
    r = resolveSettings({ file: f, env: 'prod', flags: { exclude: '...\n# a comment\n\n.npmrc\nbuild/' } });
    assert.deepEqual(r.values.exclude, ['.cache/', ...laravel, '.npmrc', 'build/'], 'duplicates keep their first place');
    assert.equal(r.origins.exclude, 'flag + env:prod + file + preset laravel@1');
    // A CLI option: an array.
    assert.deepEqual(resolveSettings({ file: f, env: 'prod', flags: { exclude: ['x/'] } }).values.exclude, ['x/']);
  });
  // Nothing below: the built-in default; a list without a default: nothing.
  let r = resolveSettings({ flags: { exclude: ['...', 'x/'], allow_files: ['...', 'public/robots.txt'] } });
  assert.deepEqual(r.values.exclude, ['.github/', 'x/']);
  assert.equal(r.origins.exclude, 'flag + default');
  assert.deepEqual(r.values.allow_files, ['public/robots.txt']);
  // "..." only once; a string is not a list to extend.
  assert.throws(() => resolveSettings({ flags: { exclude: ['...', 'x/', '...'] } }), /MDD-117: exclude: "\.\.\." may appear only once/);
  r = resolveSettings({ flags: { host: '...' } });
  assert.equal(r.values.host, '...', 'only lists treat "..." specially');
});
