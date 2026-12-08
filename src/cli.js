// @ts-check
// Command-line settings of the CLI: options, --help, the --config file and access to the merged values.
// Same settings and validation as the GitHub Action (src/deploy.js reads them through `accessor`).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_EXCLUDES } from './deploy.js';
import { SETTINGS, setting, flag, RENAMED } from './settings.js';
import { resolveSettings } from './config.js';
import { MddError } from './errors.js';

// Deployment settings come from the registry (src/settings.js); the options below are the CLI's own.
const STRING_SETTINGS = SETTINGS.filter((s) => s.cli && s.type === 'string').map((s) => s.name);
const BOOLEAN_SETTINGS = SETTINGS.filter((s) => s.cli && s.type === 'boolean').map((s) => s.name);
const LIST_SETTINGS = SETTINGS.filter((s) => s.cli && s.type === 'list').map((s) => s.name);

/** One --help entry: "  --name, -s <arg>" padded to the text column, then the registry's help lines. */
const HELP_COLUMN = 31;
/**
 * @param {string} left
 * @param {string[]} text
 */
const helpEntry = (left, text) => {
  const head = `  ${left}`;
  // An option too long for the column gets its text on the next line.
  const first = head.length < HELP_COLUMN - 1 ? [head.padEnd(HELP_COLUMN) + text[0]] : [head, ' '.repeat(HELP_COLUMN) + text[0]];
  return [...first, ...text.slice(1).map((t) => ' '.repeat(HELP_COLUMN) + t)].join('\n');
};
/** @param {string} name */
const helpFor = (name) => {
  const { cli } = setting(name);
  if (!cli || !cli.help) throw new MddError('MDD-902', `${name} has no --help text`);
  const left = `--${flag(name)}${cli.short ? `, -${cli.short}` : ''}${cli.arg ? ` ${cli.arg}` : ''}`;
  return helpEntry(left, cli.help.map((t) => t.replace('{defaultExcludes}', DEFAULT_EXCLUDES.join(', '))));
};
/** Settings without their own --help text, listed on one line. */
const helpCombined = (/** @type {string[]} */ names) => `  ${names.map((n) => `--${flag(n)}`).join(', ')}`;

const HELP = `Usage: mydevil-deploy --host <host> --username <login> --target <dir> [options]
       mydevil-deploy [--config <file>] [options]
       mydevil-deploy init [--output <file>] [--force]
       mydevil-deploy unlock --force --host <host> --username <login> --target <dir>
       mydevil-deploy config print [--show-origin] | config validate [options]
       mydevil-deploy config upgrade [--preset <name@N>] [--yes | --dry-run | --check]
       mydevil-deploy releases [options]
       mydevil-deploy rollback [--to <id>] [--yes] [options]

Deploys a local directory to MyDevil.net, SMALL.PL or hostUNO via rsync over SSH (unofficial).

Connection:
${helpFor('host')}
${helpFor('port')}
${helpFor('username')}
${helpEntry('--identity, -i <file>', ['Private key to use (default: ssh-agent / ~/.ssh/config)'])}
${helpEntry('--known-hosts <file>', ['known_hosts file to verify the server with', '(default: ~/.ssh/known_hosts; verification is always strict)'])}

What and where:
${helpFor('source')}
${helpFor('source_git')}
${helpEntry('--allow-dirty', ['With --source-git: upload the last commit even if tracked files have', 'uncommitted changes (they are left out)'])}
${helpFor('domain')}
${helpFor('target')}
${helpFor('strategy')}
${helpFor('keep_releases')}
${helpFor('rollback_on_failure')}
${helpFor('adopt')}
${helpFor('exclude')}
${helpFor('allow_files')}
${helpFor('delete')}
${helpFor('shared')}
${helpFor('preserve')}
${helpFor('dry_run')}

After the upload (run on the server):
${helpFor('prepare_command')}
${helpFor('migrate_command')}
${helpFor('db_backup')}
${helpCombined(['db_host', 'db_name', 'db_user', 'db_backup_dir', 'db_backup_keep'])}
${helpFor('after_activate_command')}
${helpFor('restart')}
${helpFor('health_url')}
${helpFor('health_expect')}

Setup:
${helpEntry('init', ['Detect the project, ask for the rest, read the server (your ssh), then write', 'mydevil-deploy.json and a CI workflow and, after a yes, make a deploy key and set up the server'])}
${helpEntry('  --yes, -y', ['Ask nothing: take --preset, --host, --username, --env, --domain (one per', 'environment, comma-separated), --ci; a missing one is an error (also without a terminal)'])}
${helpEntry('  --account <env>=<login@server>', ['The account of one environment, when they differ (repeat it);', 'the others take --host and --username'])}
${helpEntry('  --dry-run', ['Show the files, their contents and the server changes; change nothing'])}
${helpEntry('  --no-server', ['Do not connect: no host key, website check, deploy key or server changes'])}
${helpEntry('  --no-deploy-key', ['Connect and set up the server, but make no deploy key'])}
${helpEntry('  --no-openbasedir', ['Do not set php_openbasedir (it replaces the current value, which devil', 'cannot show); the next steps give the command to run yourself'])}
${helpEntry('  --key-file <file>', ['Write the new deploy key to this 0600 file instead of storing it with', 'gh/glab (one environment; delete the file once the key is in CI)'])}
${helpEntry('  --output, -o <file>', ['Config file (default mydevil-deploy.json; an existing one is updated);', '--force replaces it and existing CI files; --lang <en|pl>'])}
${helpEntry('unlock --force', ['Remove the server lock left by a deployment that was killed', '(takes the same connection settings and target or domain)'])}

Config file (see https://mydevil-deploy.hebda.dev/config.html):
${helpEntry('config print', ['Print the settings a deployment would use; --show-origin adds where', 'each value comes from (flag, env:<name>, file, default)'])}
${helpEntry('config validate', ['Check the config file and the settings without connecting'])}
${helpEntry('config upgrade', ['Rename old settings in the config file and the CI files, show the diff', 'and write after a yes; questions keep the current behavior by default'])}
${helpEntry('  --preset <name@N>', ['Also move to a newer version of the preset, keeping the values of the', 'old one unless you take the new ones'])}
${helpEntry('  --yes, -y', ['Write without asking (needed without a terminal)'])}
${helpEntry('  --dry-run', ['Only show the diff'])}
${helpEntry('  --check', ['Change nothing; exit code 1 when anything is left to do'])}

Checks (nothing is changed; exit code 1 when there is an error):
${helpEntry('check', ['The settings, preset, runtime versions (end of life) and the action pins', 'in .github/workflows, without connecting'])}
${helpEntry('doctor', ['All of check, then read-only checks on the server: hosting brand, host key,', 'website and its type, runtime binaries, target, lock, releases, free space'])}
${helpEntry('  --lang <en|pl>', ['Language of the findings (default: from LANG)'])}

Releases (strategy atomic; take the same settings as a deployment):
${helpEntry('releases', ['List the live release and the earlier ones kept on the server'])}
${helpEntry('rollback', ['Make an earlier release live again (by default the newest one older', 'than the live release), then run after_activate_command, the restart and', 'the health check; asks for confirmation. Migrations are not reverted'])}
${helpEntry('  --to <id>', ['The release to roll back to (see releases)'])}
${helpEntry('  --yes, -y', ['Do not ask (needed without a terminal)'])}

Other:
${helpEntry('--config, -c <file>', ['JSON file with the settings above (snake_case keys, e.g. "dry_run");', 'command-line options override it (default: mydevil-deploy.json, read when it exists)'])}
${helpEntry('--env <name>', ['Environment of the config file to use (needed when it has several;', 'without it check and doctor go through all of them)'])}
${helpEntry('--json', ['Print the steps, warnings, errors and a summary as JSON lines on stdout;', 'logs and the output of ssh and rsync go to stderr (format not stable before 1.0)'])}
${helpEntry('--help, -h', ['Show this help'])}
${helpEntry('--version, -v', ['Show the version'])}

CI without ssh-agent: set MYDEVIL_SSH_KEY (private key) and MYDEVIL_KNOWN_HOSTS (known_hosts
entries); the key is written to a temporary 0600 file and removed afterwards, and ~/.ssh/config
is ignored — the same isolation as the GitHub Action.
`;

/**
 * @param {string[]} argv
 * @param {{ unlock?: boolean, rollback?: boolean, doctor?: boolean }} [mode] unlock: also accept --force (mydevil-deploy
 *   unlock); rollback: also accept --to and --yes (mydevil-deploy rollback); doctor: also accept --lang (check, doctor)
 * @returns {Record<string, string | boolean | (string | boolean)[] | undefined>}
 */
function parseCommandLine(argv, { unlock = false, rollback = false, doctor = false } = {}) {
  /** @type {Record<string, import('node:util').ParseArgsOptionDescriptor>} */
  const options = {
    identity: { type: 'string', short: 'i' },
    'known-hosts': { type: 'string' },
    config: { type: 'string', short: 'c' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
    json: { type: 'boolean' },
    env: { type: 'string' },
    'show-origin': { type: 'boolean' },
    'allow-dirty': { type: 'boolean' },
    ...(unlock ? { force: { type: 'boolean' } } : {}),
    ...(rollback ? { to: { type: 'string' }, yes: { type: 'boolean', short: 'y' } } : {}),
    ...(doctor ? { lang: { type: 'string' } } : {}),
  };
  for (const n of STRING_SETTINGS) options[flag(n)] = { type: 'string' };
  for (const n of BOOLEAN_SETTINGS) options[flag(n)] = { type: 'boolean' };
  for (const n of LIST_SETTINGS) options[flag(n)] = { type: 'string', multiple: true };
  for (const s of SETTINGS) if (s.cli?.short) options[flag(s.name)].short = s.cli.short;
  for (const arg of argv) {
    const old = /^--([a-z-]+)(?:=|$)/.exec(arg)?.[1]?.replace(/-/g, '_');
    if (old && old in RENAMED) {
      throw new MddError('MDD-122', `--${flag(old)} is now --${RENAMED[old].replace(/_/g, '-').replace(': ', ' ')}`);
    }
  }
  try {
    return parseArgs({ args: argv, options, strict: true, allowPositionals: false }).values;
  } catch (e) {
    throw new MddError('MDD-118', `${/** @type {Error} */ (e).message}\nRun "mydevil-deploy --help" for usage.`);
  }
}

/**
 * Settings from the config file and its environment, overridden by the command line. Keys are action input names.
 *
 * @param {Record<string, unknown>} args
 * @returns {import('./config.js').ResolvedSettings}
 */
function resolveArgs(args) {
  /** @type {Record<string, unknown>} */
  const flags = {};
  for (const s of SETTINGS) {
    if (s.cli && args[flag(s.name)] !== undefined) flags[s.name] = args[flag(s.name)];
  }
  return resolveSettings({
    file: typeof args.config === 'string' ? args.config : '',
    env: typeof args.env === 'string' ? args.env : '',
    flags,
  });
}

/**
 * The merged settings (see resolveArgs), without their origins.
 *
 * @param {Record<string, unknown>} args
 * @returns {Record<string, unknown>}
 */
function mergeSettings(args) {
  return resolveArgs(args).values;
}

/** String settings whose values include "true" and "false": a config file may give them as JSON booleans. */
const TRUE_FALSE = new Set(SETTINGS.filter((s) => s.values?.includes('true') && s.values.includes('false')).map((s) => s.name));

/**
 * The str/bool/list reader that readConfig (src/deploy.js) takes, over merged settings (CLI or action).
 *
 * @param {Record<string, unknown>} settings
 * @param {{ missing?: (name: string) => string }} [opts] the message for a missing required setting
 */
function accessor(settings, { missing = (name) => `Missing required option: --${flag(name)}` } = {}) {
  /** @param {string} name @param {{ required?: boolean }} [opts] */
  const str = (name, { required = false } = {}) => {
    const v = settings[name];
    // A number is fine for any string ("keep_releases": 3); true and false only where they are values.
    if (typeof v === 'boolean' && TRUE_FALSE.has(name)) return String(v);
    if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number') {
      throw new MddError('MDD-117', `${name} must be a string`);
    }
    const s = v === undefined || v === null ? '' : String(v).trim();
    if (required && s === '') throw new MddError('MDD-101', missing(name));
    return s;
  };
  /** @param {string} name */
  const bool = (name) => {
    const raw = settings[name];
    const v = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
    if (v === undefined || v === '' || v === false || v === 'false') return false;
    if (v === true || v === 'true') return true;
    throw new MddError('MDD-102', `${name} must be true or false`);
  };
  /** @param {string} name */
  const list = (name) => {
    const v = settings[name];
    if (v === undefined || v === null) return null;
    const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : null;
    if (!items || items.some((x) => typeof x !== 'string')) throw new MddError('MDD-117', `${name} must be a list of strings`);
    return items.map((s) => s.trim()).filter((s) => s !== '' && !s.startsWith('#'));
  };
  return { str, bool, list };
}

/**
 * Absolute path to an existing local file; rejected if ssh could not take it as one option value.
 *
 * @param {string} file
 * @param {string} what
 * @returns {string}
 */
function localFile(file, what) {
  const abs = path.resolve(file);
  if (/\s/.test(abs)) throw new MddError('MDD-120', `${what} path must not contain whitespace: ${abs}`);
  if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) throw new MddError('MDD-120', `${what} not found: ${abs}`);
  return abs;
}

export { resolveArgs, HELP, parseCommandLine, mergeSettings, accessor, localFile };
