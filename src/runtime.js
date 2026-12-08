// @ts-check
// Runtimes and placeholders (design: m3-config-presets-plan.md, M3-D6 and M3-D7). The config file's `runtime`
// object pins language versions ({ "php": "8.4" }); placeholders such as {php} or {npm} in the commands become the
// absolute paths of those versions on the server, because the unnumbered `php`, `node` and `npm` there are old
// defaults. The versions that exist on MyDevil come from data/mydevil-facts.json, shipped with the package, so
// everything here is checked before connecting.
import fs from 'node:fs';
import { MddError } from './errors.js';

/**
 * @typedef {{ default: string, versions: string[], eol: Record<string, string> }} RuntimeFacts
 * @typedef {{ name: string, ssh_domains: string[], servers: { name: string, first: number, last: number },
 *   site: string, help: string, fingerprints: string, about: { en: string, pl: string }, signup: string,
 *   referral: string | null, referral_code: string | null, checked_on_account: string | null }} BrandFacts
 * @typedef {{ verified: string, source: string, eol_source: string, bin_dir: string, runtimes: Record<string, RuntimeFacts>,
 *   brands_source: string, brands: Record<string, BrandFacts> }} Facts
 */

/** @type {Facts | undefined} */
let cached;

/** @returns {Facts} */
function facts() {
  cached ??= JSON.parse(fs.readFileSync(new URL('../data/mydevil-facts.json', import.meta.url), 'utf8'));
  return /** @type {Facts} */ (cached);
}

/** The settings that run on the server and may hold placeholders. */
const COMMAND_SETTINGS = Object.freeze(['prepare_command', 'migrate_command', 'after_activate_command']);

/**
 * Each placeholder: the runtime it needs and what it becomes, from the binary directory and the version.
 * Composer has no numbered binaries, so it runs with the chosen PHP. Only the default Python has pip on MyDevil (the
 * numbered ones have no pip module), so {pip} is that pip working for the chosen Python (pip --python, pip 22.3+).
 *
 * @type {Readonly<Record<string, { runtime: string, expand: (bin: string, v: string) => string }>>}
 */
const PLACEHOLDERS = Object.freeze({
  node: { runtime: 'node', expand: (bin, v) => `${bin}/node${v}` },
  npm: { runtime: 'node', expand: (bin, v) => `${bin}/npm${v}` },
  npx: { runtime: 'node', expand: (bin, v) => `${bin}/npx${v}` },
  php: { runtime: 'php', expand: (bin, v) => `${bin}/php${v.replace('.', '')}` },
  composer: { runtime: 'php', expand: (bin, v) => `${bin}/php${v.replace('.', '')} ${bin}/composer` },
  python: { runtime: 'python', expand: (bin, v) => `${bin}/python${v}` },
  pip: { runtime: 'python', expand: (bin, v) => `${bin}/pip --python ${bin}/python${v}` },
});

// {name} in lowercase; ${name} is shell parameter expansion and stays as it is.
const PLACEHOLDER_RE = /(?<!\$)\{([a-z][a-z0-9_]*)\}/g;

/**
 * Checks the `runtime` object of a config file against the MyDevil facts.
 *
 * @param {unknown} raw
 * @param {string} where for messages
 * @returns {Record<string, string>}
 */
function validateRuntime(raw, where) {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MddError('MDD-130', `runtime in ${where} must be an object such as { "php": "8.4" }`);
  }
  const known = facts().runtimes;
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, version] of Object.entries(raw)) {
    const f = known[name];
    if (!f) throw new MddError('MDD-130', `Unknown runtime in ${where}: ${name} (known: ${Object.keys(known).join(', ')})`);
    if (typeof version !== 'string') {
      throw new MddError('MDD-130', `runtime.${name} in ${where} must be a string, e.g. "${f.default}" (in quotes)`);
    }
    if (!f.versions.includes(version)) {
      throw new MddError('MDD-130', `${name} ${version} is not available on DevilWEB servers (${where}); available: ${f.versions.join(', ')}`);
    }
    out[name] = version;
  }
  return out;
}

/**
 * Replaces the placeholders of one command. An unknown placeholder, or one whose runtime is not set, is an error.
 *
 * @param {string} command
 * @param {Record<string, string>} runtime
 * @param {string} name the setting, for messages
 * @returns {string}
 */
function expandPlaceholders(command, runtime, name) {
  const bin = facts().bin_dir;
  return command.replace(PLACEHOLDER_RE, (_, key) => {
    const p = PLACEHOLDERS[key];
    if (!p) {
      throw new MddError('MDD-131', `Unknown placeholder {${key}} in ${name}; known: ${Object.keys(PLACEHOLDERS).map((k) => `{${k}}`).join(', ')}`);
    }
    const v = runtime[p.runtime];
    if (!v) throw new MddError('MDD-131', `{${key}} in ${name} needs runtime.${p.runtime} in the config file, e.g. "runtime": { "${p.runtime}": "${facts().runtimes[p.runtime].default}" }`);
    return p.expand(bin, v);
  });
}

/**
 * The server binaries the placeholders of a runtime use (e.g. node24, npm24, npx24), for doctor to look for.
 *
 * @param {Record<string, string>} runtime
 * @returns {string[]}
 */
function runtimeBinaries(runtime) {
  const bin = facts().bin_dir;
  const names = new Set();
  for (const p of Object.values(PLACEHOLDERS)) {
    const v = runtime[p.runtime];
    if (!v) continue;
    for (const word of p.expand(bin, v).split(' ')) if (word.startsWith(`${bin}/`)) names.add(word.slice(bin.length + 1));
  }
  return [...names];
}

export { COMMAND_SETTINGS, PLACEHOLDERS, facts, validateRuntime, expandPlaceholders, runtimeBinaries };
