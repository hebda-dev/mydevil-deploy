#!/usr/bin/env node
// CLI entry point: `npx mydevil-deploy --host ... --username ... --target ...`.
// Same settings, validation and deployment flow as the GitHub Action (src/deploy.js).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { info, setFailed, setOutput, setSecret } from '../src/workflow.js';
import { resolveSource } from '../src/validate.js';
import { childEnv, localSshOptions, normalizeKnownHosts, normalizePrivateKey, runProcess, sshOptions, writeKeyFiles } from '../src/ssh.js';
import { readConfig, deploy, unlock, releases } from '../src/deploy.js';
import { configHidePatterns } from '../src/rsync.js';
import { stepLogger } from '../src/steps.js';
import { jsonLines } from '../src/report.js';
import { HELP, parseCommandLine, resolveArgs, accessor, localFile } from '../src/cli.js';
import { DEFAULT_CONFIG_FILE, describeSettings, presetInfo, readConfigFile, resolveSettings } from '../src/config.js';
import { runInit } from '../src/init.js';
import { openUrl } from '../src/init/signup.js';
import { sshConfig } from '../src/init/server.js';
import { brandOf } from '../src/brand.js';
import { offlineChecks, remoteChecks, countFindings, formatFindings } from '../src/doctor.js';
import { chooseLang, t } from '../src/messages.js';
import { MddError } from '../src/errors.js';
import { exportGitSource } from '../src/git.js';
import { runUpgrade } from '../src/upgrade.js';
import { VERSION } from '../src/version.js';

const IN_GITHUB_ACTIONS = process.env.GITHUB_ACTIONS === 'true';
// --json: events as JSON lines on stdout; everything else (log lines, ssh and rsync output) goes to stderr.
// Read from argv directly, so that even an error in the options themselves is reported as JSON.
const JSON_MODE = process.argv.slice(2).includes('--json');
const emitJson = jsonLines((text) => process.stdout.write(text));
const say = JSON_MODE ? (/** @type {string} */ msg) => process.stderr.write(`${msg}\n`) : info;
// Workflow commands (masks, errors) go where the stop-commands lines go: with --json, stdout is data a workflow
// may save, and ::add-mask:: carries the key itself.
const commandStream = JSON_MODE ? process.stderr : process.stdout;

/** Private temporary directories (key, known_hosts): one per connection setup, since check and doctor without --env
 * set up one per environment. All are removed by cleanup(), also on cancellation. */
const tmpDirs = [];
/** The commit exported for --source-git (removed at the end and on cancellation). */
let gitDir = null;
let currentChild = null;
/** ssh arguments that release the server lock while this run holds it. */
let lockRelease = null;

function cleanup() {
  if (gitDir) {
    fs.rmSync(gitDir, { recursive: true, force: true });
    gitDir = null;
  }
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
}

function fail(msg, code = '') {
  if (JSON_MODE) emitJson({ type: 'error', code, message: msg.replace(/^MDD-\d{3}: /, '') });
  if (IN_GITHUB_ACTIONS) setFailed(msg, commandStream);
  else process.stderr.write(`mydevil-deploy: error: ${msg}\n`);
  process.exitCode = 1;
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (currentChild && currentChild.exitCode === null && currentChild.signalCode === null) {
      try {
        currentChild.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
    // Release the server lock before a temporary key is removed; bounded, so Ctrl+C never hangs.
    // As for every other child: no MYDEVIL_SSH_KEY; the agent only in local mode, as in sshSetup.
    if (lockRelease) spawnSync(lockRelease[0], lockRelease[1], { stdio: 'ignore', timeout: 5000, env: childEnv({ agent: !process.env.MYDEVIL_SSH_KEY }) });
    cleanup();
    fail(`Deployment cancelled (${sig})`);
    process.exit(1);
  });
}

async function init(argv) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        output: { type: 'string', short: 'o', default: DEFAULT_CONFIG_FILE },
        force: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        'dry-run': { type: 'boolean' },
        preset: { type: 'string' },
        host: { type: 'string' },
        username: { type: 'string' },
        account: { type: 'string', multiple: true },
        domain: { type: 'string' },
        env: { type: 'string' },
        ci: { type: 'string' },
        lang: { type: 'string' },
        'no-server': { type: 'boolean' },
        'no-deploy-key': { type: 'boolean' },
        'no-openbasedir': { type: 'boolean' },
        'key-file': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (e) {
    throw new MddError('MDD-118', `${e.message}\nRun "mydevil-deploy --help" for usage.`);
  }
  if (args.help) return void process.stdout.write(HELP);
  if (args.lang !== undefined && args.lang !== 'en' && args.lang !== 'pl') throw new MddError('MDD-118', `--lang must be en or pl, not "${args.lang}"`);
  const lang = chooseLang(args.lang, process.env);
  await runInit({
    input: process.stdin,
    output: process.stdout,
    cwd: process.cwd(),
    file: args.output,
    force: Boolean(args.force),
    // Questions only in a terminal: without one (scripts, agents, CI) a missing answer is an error, never a wait.
    interactive: !args.yes && Boolean(process.stdin.isTTY && process.stdout.isTTY),
    dryRun: Boolean(args['dry-run']),
    flags: {
      preset: args.preset, host: args.host, username: args.username, account: args.account, domain: args.domain, env: args.env, ci: args.ci,
      noServer: Boolean(args['no-server']), noDeployKey: Boolean(args['no-deploy-key']),
      noOpenbasedir: Boolean(args['no-openbasedir']), keyFile: args['key-file'],
    },
    lang,
    // ssh and ssh-keygen with the user's own setup (agent, ~/.ssh/config, known_hosts); output is read, not shown.
    run: (cmd, cmdArgs, opts = {}) => runProcess(cmd, cmdArgs, { ...opts, agent: true }),
    // A link of the new-account offer, after the user typed its number (src/init/signup.js).
    open: (url) => openUrl(url),
    doctor: async (file, env, { workflows = true } = {}) => {
      const { findings, resolved, cfg } = offlineChecks({ load: () => loadSettings({ config: file, env }), where: file, cwd: process.cwd(), today: new Date(), lang, workflows });
      if (resolved && cfg) findings.push(...(await doctorRemote(cfg, resolved, {}, lang)));
      return formatFindings(findings, lang);
    },
    version: VERSION,
    // The config is meant for this CLI, which may run in local mode, so a ~/.ssh/config alias is fine.
    validate: (file, env) => {
      const r = resolveSettings({ file, env });
      readConfig(accessor(r.values), { allowHostAlias: true, preset: presetInfo(r.preset) });
    },
  });
}

/** mydevil-deploy config upgrade: rewrites the config file and the CI files after a change of the contract (src/upgrade.js). */
async function configUpgrade(argv) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        config: { type: 'string', short: 'c' },
        preset: { type: 'string' },
        yes: { type: 'boolean', short: 'y' },
        'dry-run': { type: 'boolean' },
        check: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (e) {
    throw new MddError('MDD-118', `${e.message}\nRun "mydevil-deploy --help" for usage.`);
  }
  if (args.help) return void process.stdout.write(HELP);
  // Questions only in a terminal: without one each takes the answer that keeps the current behavior.
  const terminal = Boolean(process.stdin.isTTY && process.stderr.isTTY);
  process.exitCode = await runUpgrade({
    cwd: process.cwd(),
    file: args.config ?? DEFAULT_CONFIG_FILE,
    preset: args.preset,
    yes: args.yes,
    dryRun: args['dry-run'],
    check: args.check,
    ask: terminal ? (q) => confirm(q.text, q.def) : undefined,
    confirm: terminal ? (question) => confirm(question) : undefined,
    out: (text) => process.stdout.write(text),
    log: (line) => process.stderr.write(`${line}\n`),
  });
}

async function main() {
  if (process.argv[2] === 'init') return init(process.argv.slice(3));
  if (process.argv[2] === 'config' && process.argv[3] === 'upgrade') return configUpgrade(process.argv.slice(4));
  // mydevil-deploy unlock --force <settings>: removes a lock left by a deployment that was killed.
  // mydevil-deploy releases / rollback [--to <id>] [--yes] <settings>: kept releases (strategy atomic).
  // mydevil-deploy config print [--show-origin] | config validate <settings>: no connection.
  // mydevil-deploy check [--lang en|pl] <settings>: findings without connecting; doctor: also read-only on the server.
  const sub = ['unlock', 'releases', 'rollback', 'config', 'check', 'doctor'].includes(process.argv[2]) ? process.argv[2] : '';
  const isUnlock = sub === 'unlock';
  const configCommand = sub === 'config' ? process.argv[3] : '';
  if (sub === 'config' && configCommand !== 'print' && configCommand !== 'validate') {
    throw new MddError('MDD-118', `config needs print, validate or upgrade, not "${configCommand ?? ''}"\nRun "mydevil-deploy --help" for usage.`);
  }
  const args = parseCommandLine(process.argv.slice(sub === 'config' ? 4 : sub ? 3 : 2), { unlock: isUnlock, rollback: sub === 'rollback', doctor: sub === 'check' || sub === 'doctor' });
  // As in the action: without --config, ./mydevil-deploy.json is read when it exists.
  const foundConfig = args.config === undefined && fs.existsSync(DEFAULT_CONFIG_FILE);
  if (foundConfig) args.config = DEFAULT_CONFIG_FILE;
  if (isUnlock && !args.help && !args.force) {
    throw new MddError('MDD-118', 'unlock removes the lock of another deployment, even a running one; run it with --force');
  }
  if (args.help) return void process.stdout.write(HELP);
  if (args.version) return void process.stdout.write(`${VERSION}\n`);
  if (process.platform === 'win32') {
    throw new MddError('MDD-121', 'Windows is not supported — run mydevil-deploy from WSL, Linux or macOS');
  }

  if (sub === 'check' || sub === 'doctor') return void (await checks(sub, args));
  const resolved = resolveArgs(args);
  const settings = resolved.values;
  if (configCommand === 'print') return void printConfig(resolved, Boolean(args['show-origin']));
  // ~/.ssh/config (and with it a Host alias) only applies in local mode, not with MYDEVIL_SSH_KEY.
  const cfg = readConfig(accessor(settings), { allowHostAlias: !process.env.MYDEVIL_SSH_KEY, preset: presetInfo(resolved.preset) });
  if (configCommand === 'validate') {
    const where = typeof args.config === 'string' ? args.config : 'the command line';
    if (JSON_MODE) return void emitJson({ type: 'config_valid', file: where, env: resolved.env });
    return void say(`Settings from ${where}${resolved.env ? ` (environment ${resolved.env})` : ''} are valid.`);
  }
  if (foundConfig) say(`Config: ${DEFAULT_CONFIG_FILE}${resolved.env ? `, environment ${resolved.env}` : ''} (found in the current directory)`);
  const cwd = process.cwd();
  let sourceDir = resolveSource(accessor(settings).str('source') || '.', cwd, 'the current directory');
  cfg.hide = configHidePatterns(sourceDir, typeof args.config === 'string' ? args.config : '');
  let baseDir = cwd;
  if (args['allow-dirty'] && !cfg.sourceGit) throw new MddError('MDD-118', '--allow-dirty needs --source-git');

  const { sshOpts, run } = sshSetup(cfg, args, settings);

  if (isUnlock) return void (await unlock({ cfg, sshOpts, io: { run, info: say } }));
  if (sub === 'releases') return void showReleases(await releases({ cfg, sshOpts, io: { run, info: say } }));
  let rollback = null;
  if (sub === 'rollback') {
    const to = typeof args.to === 'string' ? args.to : '';
    if (to && !/^[0-9A-Za-z-]{1,64}$/.test(to)) throw new MddError('MDD-128', `--to is not a release id: "${to}"`);
    // A rollback changes the live site: it asks first, unless --yes. Without a terminal there is no one to ask.
    if (!args.yes && !process.stdin.isTTY && !cfg.dryRun) {
      throw new MddError('MDD-409', 'rollback asks for confirmation in a terminal; pass --yes to roll back without asking');
    }
    rollback = { to, confirm: args.yes ? undefined : confirm };
  }

  // --source-git: the committed state (before the upload, so a refusal changes nothing on the server).
  let commit = '';
  if (cfg.sourceGit && sub === '') {
    const exported = await exportGitSource({ sourceDir, run, allowDirty: Boolean(args['allow-dirty']) });
    gitDir = exported.dir;
    for (const line of exported.changes) say(`Warning: not uploaded, not committed: ${line.slice(3)}`);
    say(`source_git: uploading commit ${exported.commit}`);
    ({ sourceDir, commit } = exported);
    baseDir = path.join(gitDir, 'tree');
  }

  const result = await deploy({
    cfg,
    sourceDir,
    baseDir,
    sshOpts,
    io: {
      run,
      info: say,
      setOutput,
      event: JSON_MODE ? emitJson : stepLogger(info, { groups: IN_GITHUB_ACTIONS }),
      // The outputs go to GITHUB_OUTPUT when it is set (inside GitHub Actions), as in the action.
      report: (summary) => {
        if (summary.release_id) setOutput('release_id', summary.release_id);
        setOutput('url', summary.url);
        if (summary.changed_files !== null) setOutput('changed_files', summary.changed_files);
        if (JSON_MODE) emitJson(summary);
      },
      lock: (lockArgs) => {
        lockRelease = lockArgs;
      },
    },
    meta: { owner: `cli ${os.hostname()}`, version: VERSION, commit },
    rollback,
  });
  if (result.dbBackupFile) say(`Database backup file: ~/${result.dbBackupFile}`);
}

/**
 * The ssh options of this run (CI mode with MYDEVIL_SSH_KEY, or the local ssh setup) and a process runner that
 * follows the output mode. Temporary key files go into a directory of tmpDirs, removed by cleanup().
 */
function sshSetup(cfg, args, settings) {
  // known_hosts from the config file pins the host key; --known-hosts and MYDEVIL_KNOWN_HOSTS override it.
  const fileKnownHosts = accessor(settings).str('known_hosts');
  let sshOpts;
  let interactive = false;
  const envKey = process.env.MYDEVIL_SSH_KEY;
  if (envKey) {
    // CI mode: same isolation as the GitHub Action.
    if (args.identity) throw new MddError('MDD-119', 'Use either MYDEVIL_SSH_KEY or --identity, not both');
    if (IN_GITHUB_ACTIONS) setSecret(envKey, commandStream);
    const privateKey = normalizePrivateKey(envKey);
    const knownHostsText = args['known-hosts']
      ? fs.readFileSync(localFile(args['known-hosts'], 'known_hosts file'), 'utf8')
      : process.env.MYDEVIL_KNOWN_HOSTS || fileKnownHosts;
    if (!knownHostsText) throw new MddError('MDD-119', 'MYDEVIL_SSH_KEY requires MYDEVIL_KNOWN_HOSTS, --known-hosts or known_hosts in the config file');
    const knownHosts = normalizeKnownHosts(knownHostsText);
    const tmpDir = writeKeyFiles(os.tmpdir(), { privateKey, knownHosts });
    tmpDirs.push(tmpDir);
    sshOpts = sshOptions({
      keyFile: path.join(tmpDir, 'id_deploy'),
      knownHostsFile: path.join(tmpDir, 'known_hosts'),
      port: cfg.port,
    });
  } else {
    sshOpts = localSshOptions({
      port: cfg.port,
      identityFile: args.identity ? localFile(args.identity, 'Identity file') : '',
      knownHostsFile: args['known-hosts']
        ? localFile(args['known-hosts'], 'known_hosts file')
        : fileKnownHosts ? writeKnownHosts(normalizeKnownHosts(fileKnownHosts)) : '',
    });
    // Let ssh ask for a key passphrase / confirm an agent key when a person is at the terminal.
    interactive = Boolean(process.stdin.isTTY);
  }

  const run = (cmd, cmdArgs, opts = {}) =>
    runProcess(cmd, cmdArgs, {
      ...opts,
      stopCommands: IN_GITHUB_ACTIONS,
      toStderr: JSON_MODE,
      interactive,
      agent: !envKey,
      onSpawn: (child) => {
        currentChild = child;
      },
    }).finally(() => {
      currentChild = null;
    });
  return { sshOpts, run };
}

/** The settings of a command line (or of a config file and environment), validated as for a deployment. */
function loadSettings(args) {
  const r = resolveArgs(args);
  return { resolved: r, cfg: readConfig(accessor(r.values), { allowHostAlias: !process.env.MYDEVIL_SSH_KEY, preset: presetInfo(r.preset) }) };
}

/** doctor's checks on the server, over the deployment's ssh setup; a setup error is one finding. */
async function doctorRemote(cfg, resolved, args, lang) {
  try {
    const { sshOpts, run } = sshSetup(cfg, args, resolved.values);
    const remote = `${cfg.user}@${cfg.host}`;
    const capture = (command) => run('ssh', [...sshOpts, '-T', '--', remote, command], { capture: true });
    // A Host alias of ~/.ssh/config (local mode only): the brand comes from the server it stands for. ssh -G only
    // prints the resolved configuration and connects nowhere.
    const hostname = brandOf(cfg.host) || process.env.MYDEVIL_SSH_KEY ? cfg.host
      : await sshConfig(cfg.host, run).then((c) => c.hostname, () => cfg.host);
    return await remoteChecks({ cfg, resolved, capture, lang, hostname });
  } catch (err) {
    if (!(err instanceof MddError)) throw err;
    return [{ status: 'error', check: 'ssh', code: err.code, message: err.detail }];
  }
}

/**
 * The environments of a config file, for check and doctor without --env; none when the file cannot be read (the
 * check of the settings then reports why).
 */
function fileEnvironments(file) {
  try {
    const envs = readConfigFile(file).environments;
    return envs && typeof envs === 'object' && !Array.isArray(envs) ? Object.keys(envs) : [];
  } catch {
    return [];
  }
}

/**
 * mydevil-deploy check / doctor: findings as text (or one JSON object with --json); exit code 1 on an error.
 * Without --env, a config file with several environments is checked environment by environment (M11), each over
 * its own account; the CI files of the project only once. Deploy, rollback and unlock still need --env.
 */
async function checks(sub, args) {
  if (args.lang !== undefined && args.lang !== 'en' && args.lang !== 'pl') throw new MddError('MDD-118', `--lang must be en or pl, not "${args.lang}"`);
  const lang = chooseLang(typeof args.lang === 'string' ? args.lang : undefined, process.env);
  const where = typeof args.config === 'string' ? args.config : 'the command line';
  const all = typeof args.env !== 'string' && typeof args.config === 'string' ? fileEnvironments(args.config) : [];
  const runs = all.length > 1 ? all : [typeof args.env === 'string' ? args.env : undefined];
  const total = { ok: 0, warning: 0, error: 0 };
  for (const [i, env] of runs.entries()) {
    const a = env === undefined ? args : { ...args, env };
    const { findings, resolved, cfg } = offlineChecks({ load: () => loadSettings(a), where, cwd: process.cwd(), today: new Date(), lang, workflows: i === 0 });
    if (sub === 'doctor' && resolved && cfg) findings.push(...(await doctorRemote(cfg, resolved, a, lang)));
    const counts = countFindings(findings);
    for (const k of /** @type {const} */ (['ok', 'warning', 'error'])) total[k] += counts[k];
    const name = env ?? resolved?.env ?? '';
    if (JSON_MODE) emitJson({ type: sub, ...(name ? { env: name } : {}), lang, findings, summary: counts });
    else process.stdout.write(`${runs.length > 1 ? `${i > 0 ? '\n' : ''}${t(lang, 'checks.env', { env: name })}\n` : ''}${formatFindings(findings, lang)}`);
  }
  if (runs.length > 1 && !JSON_MODE) process.stdout.write(`\n${t(lang, 'summary.all', { envs: runs.join(', '), ...total })}\n`);
  if (total.error > 0) process.exitCode = 1;
}

/** Writes known_hosts from the config file into a private temporary file for ssh (removed by cleanup). */
function writeKnownHosts(text) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mydevil-deploy-'));
  tmpDirs.push(tmpDir);
  fs.chmodSync(tmpDir, 0o700);
  const file = path.join(tmpDir, 'known_hosts');
  fs.writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`, { mode: 0o600, flag: 'wx' });
  return file;
}

/**
 * mydevil-deploy config print: the settings a deployment would use, as JSON (only values that are set), or with
 * --show-origin one line per setting with its source.
 */
function printConfig(resolved, showOrigin) {
  const all = describeSettings(resolved);
  const shown = (v) => (Array.isArray(v) ? v.join(', ') : String(v));
  const hasRuntime = Object.keys(resolved.runtime).length > 0;
  const preset = presetInfo(resolved.preset)?.id ?? '';
  if (JSON_MODE) return emitJson({ type: 'config', env: resolved.env, preset, runtime: resolved.runtime, settings: showOrigin ? all : resolved.values });
  if (!showOrigin) {
    const out = { ...(preset ? { preset } : {}), ...(hasRuntime ? { runtime: resolved.runtime } : {}), ...resolved.values };
    return void process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  }
  if (resolved.env) process.stdout.write(`# environment: ${resolved.env}\n`);
  if (preset) process.stdout.write(`# preset: ${preset}\n`);
  if (hasRuntime) process.stdout.write(`# runtime: ${Object.entries(resolved.runtime).map(([k, v]) => `${k} ${v}`).join(', ')}\n`);
  const width = Math.max(...Object.keys(all).map((k) => k.length));
  for (const [name, { value, origin }] of Object.entries(all)) {
    const text = name === 'known_hosts' && value ? `${String(value).split('\n').length} line(s)` : shown(value);
    process.stdout.write(`${name.padEnd(width)}  ${(text || '-').padEnd(30)}  ${origin}\n`);
  }
}

/**
 * Asks a yes/no question in the terminal (on stderr, so that stdout stays JSON with --json, or the diff of config
 * upgrade). An empty or other answer takes the default.
 */
async function confirm(question, def = false) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question(`${question} ${def ? '[Y/n]' : '[y/N]'} `)).trim();
    return /^y(es)?$/i.test(answer) || (def && !/^no?$/i.test(answer));
  } finally {
    rl.close();
  }
}

/** mydevil-deploy releases: a table, or one JSON object with --json. */
function showReleases(list) {
  if (JSON_MODE) return emitJson({ type: 'releases', releases: list });
  if (list.length === 0) return say('No releases yet.');
  const rows = list.map((r) => [r.live ? '*' : ' ', r.id, r.time || '-', r.commit ? r.commit.slice(0, 12) : '-', r.live ? 'live' : r.failed ? 'failed' : '']);
  const width = (i) => Math.max(...rows.map((r) => r[i].length));
  process.stdout.write(`  ${'ID'.padEnd(width(1))}  ${'TIME'.padEnd(width(2))}  COMMIT\n`);
  for (const r of rows) {
    process.stdout.write(`${r[0]} ${r[1].padEnd(width(1))}  ${r[2].padEnd(width(2))}  ${r[3].padEnd(width(3))}  ${r[4]}`.trimEnd() + '\n');
  }
}

main()
  .catch((err) => fail(err && err.message ? err.message : String(err), typeof err?.code === 'string' && /^MDD-/.test(err.code) ? err.code : ''))
  .finally(cleanup);
