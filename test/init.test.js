// `mydevil-deploy init` v2: detection, questions (in a terminal), flags without one, --dry-run, the files it
// writes for each CI platform, and the pins in them.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { runInit, presetArg, serverArg, envsArg } from '../src/init.js';
import { platformOf, detectProject } from '../src/init/detect.js';
import { ciFiles, codeownersLines, configObject } from '../src/init/files.js';
import { ACTIONS, NODE_IMAGE, releaseRef } from '../src/init/pins.js';
import { workflowFindings } from '../src/doctor.js';

const ROOT = path.join(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin', 'mydevil-deploy.js');
const APPS = path.join(ROOT, 'test', 'fixtures', 'apps');
const hasGit = spawnSync('git', ['--version']).status === 0;
const SHA = 'a'.repeat(40);

/** A copy of a mini-app in a git repository with the given origin. */
function project(app, origin = 'git@github.com:acme/site.git') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'init-'));
  fs.cpSync(path.join(APPS, app), dir, { recursive: true });
  if (hasGit) {
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    if (origin) spawnSync('git', ['remote', 'add', 'origin', origin], { cwd: dir });
  }
  return dir;
}

/** init without the server step (tested on the fake server below). */
function init(cwd, args, env = {}) {
  return spawnSync(process.execPath, [CLI, 'init', '--no-server', ...args], {
    cwd, input: '', encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd, ...env },
  });
}

const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const FLAGS = ['--host', 's1.mydevil.net', '--username', 'login', '--domain', 'example.com'];

test('init without a terminal: asks nothing, names the missing flags, never waits', { skip: !hasGit }, () => {
  const dir = project('node');
  try {
    const r = init(dir, []);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /MDD-603: init without questions needs: --host, --username, --domain$/m);
    assert.match(r.stdout, /^Detected: git github, preset node@1$/m);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['.git', 'app.js', 'package-lock.json', 'package.json']);
    const empty = project('node', '');
    fs.rmSync(path.join(empty, 'app.js'));
    fs.writeFileSync(path.join(empty, 'package.json'), '{}');
    assert.match(init(empty, FLAGS).stderr, /MDD-603: init without questions needs: --preset \(nothing detected\)/);
    fs.rmSync(empty, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init --yes: the config file and a GitHub workflow per environment; the CLI accepts the file', { skip: !hasGit }, () => {
  const dir = project('static');
  try {
    const r = init(dir, ['--yes', ...FLAGS.slice(0, 4), '--env', 'production,staging', '--domain', 'example.com,staging.example.com']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(JSON.parse(read(dir, 'mydevil-deploy.json')), {
      $schema: 'https://mydevil-deploy.hebda.dev/schema/v1.json',
      preset: 'static@1',
      host: 's1.mydevil.net',
      username: 'login',
      environments: { production: { domain: 'example.com' }, staging: { domain: 'staging.example.com' } },
    });
    const prod = read(dir, '.github/workflows/deploy-production.yml');
    assert.match(prod, /^on:\n {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:\n/m);
    assert.match(prod, /^ {2}build:\n {4}runs-on: ubuntu-latest\n/m);
    assert.match(prod, /^ {6}- run: npm install\n {6}- run: npm run build$/m, 'no lockfile: npm install');
    assert.match(prod, /^ {10}path: dist\/$/m);
    assert.match(prod, /^ {4}environment:\n {6}name: production\n {6}url: \$\{\{ steps\.deploy\.outputs\.url \}\}$/m);
    assert.match(prod, /^ {8}uses: hebda-dev\/mydevil-deploy@<full-commit-sha> # v\d+\.\d+\.\d+$/m);
    assert.match(prod, /^ {10}ssh_private_key: \$\{\{ secrets\.MYDEVIL_SSH_KEY \}\}\n {10}env: production$/m);
    // Only the deploy job sees the secret; the build job runs third-party code (npm install scripts).
    const build = prod.slice(prod.indexOf('  build:'), prod.indexOf('  deploy:'));
    assert.doesNotMatch(build, /secrets/);
    assert.doesNotMatch(prod, /pull_request/);
    const staging = read(dir, '.github/workflows/deploy-staging.yml');
    assert.match(staging, /^on:\n {2}workflow_dispatch:\n\n/m, 'environments after the first deploy by hand');
    assert.match(r.stdout, /^ {2}2\. Add a deploy key as the secret MYDEVIL_SSH_KEY of the GitHub environment production/m);
    assert.match(r.stdout, /This copy of mydevil-deploy was not installed from npm/);

    // The written file is valid for the CLI, in each environment.
    for (const env of ['production', 'staging']) {
      const v = spawnSync(process.execPath, [CLI, 'config', 'validate', '-c', 'mydevil-deploy.json', '--env', env], { cwd: dir, encoding: 'utf8' });
      assert.equal(v.status, 0, v.stderr);
    }
    // check reports the placeholder until the release commit is filled in.
    assert.equal(workflowFindings(dir, 'en').filter((f) => f.status === 'warning').length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init: an existing config is updated (other settings kept), existing CI files and CODEOWNERS', { skip: !hasGit }, () => {
  const dir = project('php', 'https://gitlab.com/acme/site.git');
  try {
    fs.writeFileSync(path.join(dir, 'mydevil-deploy.json'), JSON.stringify({
      preset: 'php@1', host: 'old.mydevil.net', username: 'login', keep_releases: '3',
      environments: { production: { domain: 'old.example.com', dry_run: true } },
    }));
    fs.writeFileSync(path.join(dir, '.gitlab-ci.yml'), 'mine: {}\n');
    fs.writeFileSync(path.join(dir, 'CODEOWNERS'), '# owners\n* @acme/web\n');
    const r = init(dir, ['--yes', ...FLAGS, '--lang', 'pl']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ {2}zaktualizuj mydevil-deploy\.json \(pozostałe ustawienia zostają\)$/m);
    assert.match(r.stdout, /^ {2}zostaw {6}\.gitlab-ci\.yml \(istnieje; --force go zastąpi\)$/m);
    assert.deepEqual(JSON.parse(read(dir, 'mydevil-deploy.json')), {
      $schema: 'https://mydevil-deploy.hebda.dev/schema/v1.json',
      preset: 'php@1', host: 's1.mydevil.net', username: 'login', keep_releases: '3',
      environments: { production: { domain: 'example.com', dry_run: true } },
    });
    assert.equal(read(dir, '.gitlab-ci.yml'), 'mine: {}\n', 'an existing CI file is kept');
    assert.equal(read(dir, 'CODEOWNERS'), '# owners\n* @acme/web\n/mydevil-deploy.json @acme/web\n/.gitlab-ci.yml @acme/web\n');

    // --force replaces the CI file; CODEOWNERS gets nothing twice.
    const forced = init(dir, ['--yes', ...FLAGS, '--force']);
    assert.equal(forced.status, 0, forced.stderr);
    assert.match(read(dir, '.gitlab-ci.yml'), /^ {2}- remote: https:\/\/raw\.githubusercontent\.com\/hebda-dev\/mydevil-deploy\/<full-commit-sha>\/ci\/gitlab\.yml$/m);
    assert.equal(read(dir, 'CODEOWNERS').match(/mydevil-deploy\.json/g).length, 1);
    assert.equal(JSON.parse(read(dir, 'mydevil-deploy.json')).keep_releases, undefined, '--force starts the config over');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init --dry-run: shows the files and their contents, writes nothing', { skip: !hasGit }, () => {
  const dir = project('laravel');
  try {
    const before = fs.readdirSync(dir).sort();
    const r = init(dir, ['--dry-run', '--yes', ...FLAGS, '--ci', 'bitbucket']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^--- bitbucket-pipelines\.yml$/m);
    assert.match(r.stdout, /^ {2}"preset": "laravel@1",$/m);
    assert.match(r.stdout, /^Dry run: nothing was written\.$/m);
    assert.deepEqual(fs.readdirSync(dir).sort(), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init in a terminal: questions with detected defaults, a wrong answer asked again, a final yes', async () => {
  const dir = project('node');
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (b) => (text += b));
  const answers = ['', '', 'login', 'login@s1.mydevil.net', 'app.example.com', 'none', 'y'];
  for (const a of answers) input.write(`${a}\n`);
  try {
    const written = await runInit({
      input, output, cwd: dir, file: 'mydevil-deploy.json', force: false, interactive: true, dryRun: false,
      flags: {}, lang: 'en', version: '1.0.0', validate: () => {}, home: dir,
    });
    assert.deepEqual(written, ['mydevil-deploy.json']);
    assert.match(text, /Kind of site \(preset\)\n {2}One of: static, php, node, laravel, wordpress, wordpress-theme, wordpress-plugin, django\.\n> \[node@1\] /);
    assert.match(text, /! Write it as login@server, e.g\. login@s1\.mydevil\.net/);
    assert.match(text, /Deploy from this computer: mydevil-deploy -c mydevil-deploy\.json --env production/);
    assert.deepEqual(JSON.parse(read(dir, 'mydevil-deploy.json')).environments, { production: { domain: 'app.example.com' } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Answering n at the end writes nothing.
  const dir2 = project('node');
  const in2 = new PassThrough();
  for (const a of ['', '', 'login@s1.mydevil.net', 'app.example.com', 'none', 'n']) in2.write(`${a}\n`);
  try {
    await assert.rejects(runInit({
      input: in2, output: new PassThrough(), cwd: dir2, file: 'mydevil-deploy.json', force: false, interactive: true,
      dryRun: false, flags: {}, lang: 'en', version: '1.0.0', validate: () => {}, home: dir2,
    }), /MDD-601: Nothing written/);
    assert.ok(!fs.existsSync(path.join(dir2, 'mydevil-deploy.json')));
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('init --account: an account per environment; one shared account stays at the top level', { skip: !hasGit }, () => {
  const dir = project('static');
  const config = () => JSON.parse(read(dir, 'mydevil-deploy.json'));
  const BASE = ['--yes', '--force', '--env', 'production,staging', '--domain', 'example.com,staging.example.com'];
  try {
    // Two accounts: each environment gets its own, the top level none.
    let r = init(dir, [...BASE, '--account', 'production=client@s1.mydevil.net', '--account', 'staging=stage@s1.small.pl']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(config(), {
      $schema: 'https://mydevil-deploy.hebda.dev/schema/v1.json',
      preset: 'static@1',
      environments: {
        production: { host: 's1.mydevil.net', username: 'client', domain: 'example.com' },
        staging: { host: 's1.small.pl', username: 'stage', domain: 'staging.example.com' },
      },
    });
    assert.match(r.stdout, /add known_hosts to mydevil-deploy\.json .*only to s1\.mydevil\.net\./);
    assert.match(r.stdout, /add known_hosts to mydevil-deploy\.json .*only to s1\.small\.pl\./);
    for (const env of ['production', 'staging']) {
      const v = spawnSync(process.execPath, [CLI, 'config', 'print', '-c', 'mydevil-deploy.json', '--env', env], { cwd: dir, encoding: 'utf8' });
      assert.equal(v.status, 0, v.stderr);
      assert.equal(JSON.parse(v.stdout).username, env === 'production' ? 'client' : 'stage');
    }

    // --host and --username for the rest; the same account everywhere goes to the top level.
    r = init(dir, [...BASE, ...FLAGS.slice(0, 4), '--account', 'staging=login@s1.mydevil.net']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(config().environments, { production: { domain: 'example.com' }, staging: { domain: 'staging.example.com' } });
    assert.equal(config().username, 'login');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init --account: unknown environment, wrong form, twice, and what is missing without it', { skip: !hasGit }, () => {
  const dir = project('static');
  const BASE = ['--yes', '--env', 'production,staging', '--domain', 'example.com,staging.example.com'];
  try {
    for (const [args, msg] of [
      [['--account', 'test=login@s1.mydevil.net'], /MDD-606: --account names test, but init sets up production, staging \(name the environments with --env\)/],
      [['--account', 'production'], /MDD-602: Write --account as <env>=login@server/],
      [['--account', 'production=s1.mydevil.net'], /MDD-602: Write it as login@server/],
      [['--account', 'staging=a@s1.mydevil.net', '--account', 'staging=b@s1.mydevil.net'], /MDD-602: --account staging= is given twice/],
      [['--account', 'production=login@s1.mydevil.net'], /MDD-603: init without questions needs: --host, --username$/m],
    ]) {
      const r = init(dir, [...BASE, ...args]);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, msg, args.join(' '));
    }
    assert.ok(!fs.existsSync(path.join(dir, 'mydevil-deploy.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init: an environment it does not set up keeps the account and host key it used', { skip: !hasGit }, () => {
  const dir = project('static');
  const KNOWN = 's1.mydevil.net ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeHostKeyForTestsOnly000000000000000000';
  try {
    fs.writeFileSync(path.join(dir, 'mydevil-deploy.json'), JSON.stringify({
      preset: 'static@1', host: 's1.mydevil.net', username: 'login', known_hosts: KNOWN,
      environments: { production: { domain: 'example.com' }, staging: { domain: 'staging.example.com', dry_run: true } },
    }));
    const r = init(dir, ['--yes', '--env', 'production', '--domain', 'example.com', '--account', 'production=client@s1.mydevil.net']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(JSON.parse(read(dir, 'mydevil-deploy.json')), {
      $schema: 'https://mydevil-deploy.hebda.dev/schema/v1.json',
      preset: 'static@1', host: 's1.mydevil.net', username: 'client', known_hosts: KNOWN,
      environments: {
        production: { domain: 'example.com' },
        staging: { host: 's1.mydevil.net', username: 'login', known_hosts: KNOWN, domain: 'staging.example.com', dry_run: true },
      },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init in a terminal: accounts found on this computer by number, the one before as the default', async () => {
  const dir = project('node');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'init-home-'));
  fs.mkdirSync(path.join(home, '.ssh'));
  fs.writeFileSync(path.join(home, '.ssh', 'config'), 'Host shop\n  HostName s1.mydevil.net\n  User client\nHost work\n  HostName git.example.com\n  User me\n');
  fs.writeFileSync(path.join(home, '.ssh', 'known_hosts'), 's1.small.pl ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeHostKeyForTestsOnly000000000000000000\n');
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (b) => (text += b));
  for (const a of ['', 'production, staging', '1', 'example.com', '', 'staging.example.com', 'none', 'y']) input.write(`${a}\n`);
  try {
    await runInit({
      input, output, cwd: dir, file: 'mydevil-deploy.json', force: false, interactive: true, dryRun: false,
      flags: {}, lang: 'en', version: '1.0.0', validate: () => {}, home,
    });
    assert.match(text, /^Account of production \(login@server\)\n.*\n {2}Found on this computer \(type the number\): 1\) client@shop \(s1\.mydevil\.net\)\n {2}Servers in your known_hosts or ~\/\.ssh\/config, without a login: s1\.small\.pl\n> \[client@shop\] $/m);
    assert.match(text, /^Account of staging \(login@server\)\n(?: {2}.*\n)+> \[client@shop\] $/m);
    assert.doesNotMatch(text, /me@work/, 'a Host of another server is not offered');
    const cfg = JSON.parse(read(dir, 'mydevil-deploy.json'));
    // Without the server step the alias stays: ssh -G resolves it only when init reads the server.
    assert.equal(cfg.host, 'shop');
    assert.equal(cfg.username, 'client');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('init: answers are parsed strictly', () => {
  assert.equal(presetArg('laravel'), 'laravel@1');
  assert.equal(presetArg('django@1'), 'django@1');
  assert.throws(() => presetArg('rails'), /MDD-132: Unknown preset: rails/);
  assert.deepEqual(serverArg('login@s1.mydevil.net'), { username: 'login', host: 's1.mydevil.net' });
  assert.deepEqual(serverArg('login@mydevil'), { username: 'login', host: 'mydevil' }, 'a ~/.ssh/config alias');
  assert.throws(() => serverArg('s1.mydevil.net'), /MDD-602/);
  assert.throws(() => serverArg('a b@host'), /MDD-602/);
  assert.deepEqual(envsArg('production, staging,production'), ['production', 'staging']);
  assert.throws(() => envsArg('Prod'), /MDD-129/);
  assert.throws(() => envsArg(' , '), /MDD-602/);
});

test('detect: the platform of the origin remote, the build and its output directory', { skip: !hasGit }, () => {
  for (const [url, p] of [
    ['git@github.com:a/b.git', 'github'], ['https://github.com/a/b', 'github'], ['https://gitlab.com/a/b', 'gitlab'],
    ['ssh://git@gitlab.example.com:2222/a/b.git', 'gitlab'], ['https://codeberg.org/a/b', 'forgejo'],
    ['https://forgejo.example.com/a/b', 'forgejo'], ['git@bitbucket.org:a/b.git', 'bitbucket'],
    ['https://repo1.mydevil.net/git/priv/login/site/', 'mydevil'], ['https://git.example.com/a', 'other'], ['', 'none'],
  ]) {
    assert.equal(platformOf(url), p, url);
  }
  const dir = project('static', 'https://codeberg.org/acme/site.git');
  try {
    assert.deepEqual(detectProject(dir), {
      platform: 'forgejo', ci: 'forgejo', branch: 'main', presets: ['static@1'], packageManager: 'npm', lockfile: false, build: true, buildDir: 'dist',
    });
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
    fs.renameSync(path.join(dir, 'dist'), path.join(dir, 'build'));
    const d = detectProject(dir);
    assert.deepEqual([d.packageManager, d.lockfile, d.build, d.buildDir], ['pnpm', true, true, 'build']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CI files: pinned actions and image, the release commit, unverified platforms marked', () => {
  const o = { envs: [{ name: 'production', domain: 'example.com' }], branch: 'main', packageManager: 'pnpm', build: true, buildDir: 'dist', version: '1.2.3', commit: SHA };
  const [gh] = ciFiles('github', o);
  assert.equal(gh.path, '.github/workflows/deploy-production.yml');
  assert.match(gh.content, new RegExp(`uses: hebda-dev/mydevil-deploy@${SHA} # v1\\.2\\.3$`, 'm'));
  assert.match(gh.content, /- run: corepack enable\n {6}- run: pnpm install --frozen-lockfile\n {6}- run: pnpm run build/);
  for (const [, ref] of gh.content.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);

  const [fj] = ciFiles('forgejo', o);
  assert.equal(fj.path, '.forgejo/workflows/deploy-production.yml');
  assert.match(fj.content, /not yet verified in CI on this platform/);
  assert.match(fj.content, new RegExp(`uses: https://github\\.com/hebda-dev/mydevil-deploy@${SHA} # v1\\.2\\.3$`, 'm'));
  assert.match(fj.content, new RegExp(`image: ${NODE_IMAGE.replace(/[.@]/g, '\\$&')}`));

  const [gl] = ciFiles('gitlab', { ...o, envs: [...o.envs, { name: 'staging', domain: 'staging.example.com' }] });
  assert.match(gl.content, new RegExp(`- remote: https://raw\\.githubusercontent\\.com/hebda-dev/mydevil-deploy/${SHA}/ci/gitlab\\.yml`));
  assert.match(gl.content, /^deploy-staging:\n(?: {2}.*\n)+ {6}when: manual$/m);
  assert.match(gl.content, /MYDEVIL_DEPLOY_VERSION: "1\.2\.3"/);

  const [bb] = ciFiles('bitbucket', { ...o, build: false });
  assert.match(bb.content, /not yet verified in CI on this platform/);
  assert.match(bb.content, /MYDEVIL_SSH_KEY="\$\(printf '%s' "\$MYDEVIL_SSH_KEY_B64" \| base64 -d\)" npx --yes mydevil-deploy@1\.2\.3 --config mydevil-deploy\.json --env production$/m);
  assert.doesNotMatch(bb.content, /Build/);
  assert.deepEqual(ciFiles('none', o), []);
});

test('pins: the same commits as this repository\'s workflows, the same image as ci/gitlab.yml', () => {
  const used = new Set(
    fs.readdirSync(path.join(ROOT, '.github', 'workflows'))
      .flatMap((f) => [...read(ROOT, `.github/workflows/${f}`).matchAll(/uses: (\S+@[0-9a-f]{40} # v\S+)/g)].map((m) => m[1])),
  );
  for (const pin of Object.values(ACTIONS)) assert.ok(used.has(pin), `${pin} is not what the workflows use`);
  const template = read(ROOT, 'ci/gitlab.yml');
  assert.match(template, new RegExp(`^ {2}image: ${NODE_IMAGE.replace(/[.@]/g, '\\$&')}$`, 'm'));
  // The template never prints the key: it reaches the CLI only as an environment variable of one command.
  assert.doesNotMatch(template, /echo[^\n]*MYDEVIL_SSH_KEY_FILE"?\)|cat "\$MYDEVIL_SSH_KEY_FILE"\s*$/m);
  assert.match(template, /MYDEVIL_SSH_KEY="\$\(cat "\$MYDEVIL_SSH_KEY_FILE"\)" npx --yes "mydevil-deploy@\$MYDEVIL_DEPLOY_VERSION"/);
  // A git checkout has no release commit; the publish workflow writes it into the package.
  assert.deepEqual(releaseRef('1.0.0'), { version: '1.0.0', commit: '' });
  assert.match(read(ROOT, '.github/workflows/publish.yml'), /> data\/release\.json/);
});

test('codeownersLines and configObject', () => {
  assert.equal(codeownersLines('* @a @b\n', ['mydevil-deploy.json']), '/mydevil-deploy.json @a @b');
  assert.equal(codeownersLines('/docs/ @docs\n', ['x']), '/x @docs', 'the first rule without a catch-all');
  assert.equal(codeownersLines('# nothing\n', ['x']), '');
  assert.equal(codeownersLines('* @a\n/x @a\n', ['x']), '');
  assert.deepEqual(configObject({ preset: 'static@1', envs: [{ name: 'p', domain: 'd', host: 'h', username: 'u' }], source: 'build' }), {
    $schema: 'https://mydevil-deploy.hebda.dev/schema/v1.json', preset: 'static@1', host: 'h', username: 'u', source: 'build', environments: { p: { domain: 'd' } },
  });
});

test('CI files: every shell line of the GitLab template and the generated files is valid sh', () => {
  const o = { envs: [{ name: 'production', domain: 'example.com' }], branch: 'main', packageManager: 'npm', build: true, buildDir: 'dist', version: '1.0.0', commit: SHA };
  const texts = [read(ROOT, 'ci/gitlab.yml'), ...['gitlab', 'bitbucket', 'github', 'forgejo'].flatMap((ci) => ciFiles(ci, o).map((f) => f.content))];
  const lines = texts.flatMap((t) => [...t.matchAll(/^\s+- (?:run: )?((?!uses:|step:|remote:|if:|id:)[^\n]+)$/gm)].map((m) => m[1]))
    .filter((l) => !/^[a-z-]+:/.test(l) && !l.startsWith('[') && !l.startsWith('dist/') && l !== 'build');
  assert.ok(lines.length >= 10, `found ${lines.length} lines`);
  for (const line of lines) {
    const r = spawnSync('sh', ['-n', '-c', line], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${line}\n${r.stderr}`);
  }
});
