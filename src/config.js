// @ts-check
// The config file (mydevil-deploy.json, design: m3-config-presets-plan.md §2): the settings of the registry under
// their action input names, plus `$schema`, `preset` (src/presets/), `runtime` (src/runtime.js) and `environments`. Layers, lowest first:
// built-in defaults, the preset, the file's top level, the chosen environment, then flags (CLI) or inputs (action). A higher layer replaces a
// lower one's value; a list that contains "..." keeps the lower layers' list in its place. Every value remembers its origin, for
// `config print --show-origin`.
import fs from 'node:fs';
import { SETTINGS, CONFIG_KEYS, SECRET_KEYS, RENAMED, suggest } from './settings.js';
import { MddError } from './errors.js';
import { COMMAND_SETTINGS, expandPlaceholders, validateRuntime } from './runtime.js';
import { findPreset, presetId, checkRequired } from './presets/index.js';
import { VERSION } from './version.js';

/** Keys of the file that are not settings. */
// The file the action and the CLI read when none is named (if it exists), and that init writes.
const DEFAULT_CONFIG_FILE = 'mydevil-deploy.json';
const STRUCTURAL_KEYS = Object.freeze(['$schema', 'preset', 'runtime', 'environments']);
const ENV_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * @typedef {{ value: unknown, origin: string }} Resolved
 * @typedef {{
 *   values: Record<string, unknown>, origins: Record<string, string>, env: string, runtime: Record<string, string>,
 *   preset: Readonly<import('./presets/define.js').Preset> | null,
 * }} ResolvedSettings
 */

/**
 * Checks the keys of one level of the file (the top level, or one environment).
 *
 * @param {Record<string, unknown>} data
 * @param {string} where for messages: the file, or "<file>, environment staging"
 * @param {boolean} top
 */
function checkKeys(data, where, top) {
  for (const key of Object.keys(data)) {
    if (top && STRUCTURAL_KEYS.includes(key)) continue;
    if (STRUCTURAL_KEYS.includes(key)) throw new MddError('MDD-115', `${key} can only be set at the top level of the file, not in ${where}`);
    if (SECRET_KEYS.has(key)) {
      throw new MddError('MDD-116', `${key} must not be stored in a config file (${where}) — use ssh-agent, --identity or MYDEVIL_SSH_KEY`);
    }
    if (key in RENAMED) throw new MddError('MDD-122', `${key} in ${where} is now ${RENAMED[key]} (npx --yes mydevil-deploy@${VERSION} config upgrade renames it)`);
    if (!CONFIG_KEYS.has(key)) {
      const near = suggest(key, top ? [...CONFIG_KEYS, ...STRUCTURAL_KEYS] : CONFIG_KEYS);
      throw new MddError('MDD-115', `Unknown setting in ${where}: ${key}${near ? ` (did you mean ${near}?)` : ''}`);
    }
  }
}

/**
 * Reads and checks a config file: a JSON object of settings, `$schema` and `environments`.
 *
 * @param {string} file
 * @returns {Record<string, unknown>}
 */
function readConfigFile(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new MddError('MDD-115', `Cannot read config file ${file}: ${/** @type {Error} */ (e).message}`);
  }
  return checkConfigData(data, file);
}

/**
 * Checks the parsed content of a config file (readConfigFile; config upgrade before it writes): the keys of each
 * level, `$schema`, the preset, the runtime versions and the environments. The values of the settings are checked
 * later, with the flags, for the environment a command uses.
 *
 * @param {unknown} data
 * @param {string} file for messages
 * @returns {Record<string, unknown>}
 */
function checkConfigData(data, file) {
  if (!isObject(data)) throw new MddError('MDD-115', `Config file ${file} must contain a JSON object`);
  checkKeys(data, file, true);
  if (data.$schema !== undefined && typeof data.$schema !== 'string') throw new MddError('MDD-115', `$schema in ${file} must be a string`);
  findPreset(data.preset, file);
  validateRuntime(data.runtime, file);
  if (data.environments !== undefined) {
    if (!isObject(data.environments) || Object.keys(data.environments).length === 0) {
      throw new MddError('MDD-129', `environments in ${file} must be an object with at least one environment`);
    }
    for (const [name, env] of Object.entries(data.environments)) {
      if (!ENV_NAME_RE.test(name)) {
        throw new MddError('MDD-129', `Invalid environment name in ${file}: "${name}" (lowercase letters, digits, - and _)`);
      }
      if (!isObject(env)) throw new MddError('MDD-129', `Environment ${name} in ${file} must be an object of settings`);
      checkKeys(env, `${file}, environment ${name}`, false);
    }
  }
  return data;
}

/**
 * The environment to use (decision M3-D4): the one asked for; with none asked for, the only one; otherwise an
 * error, because a default environment could deploy to the wrong site.
 *
 * @param {Record<string, unknown>} data
 * @param {string} wanted
 * @param {string} file
 * @returns {string}
 */
function chooseEnvironment(data, wanted, file) {
  const envs = isObject(data.environments) ? Object.keys(data.environments) : [];
  if (wanted) {
    if (envs.length === 0) throw new MddError('MDD-129', `Environment ${wanted} was asked for, but ${file || 'the configuration'} has no environments`);
    if (!envs.includes(wanted)) throw new MddError('MDD-129', `No environment ${wanted} in ${file}; it has: ${envs.join(', ')}`);
    return wanted;
  }
  if (envs.length === 1) return envs[0];
  if (envs.length > 1) throw new MddError('MDD-129', `${file} has several environments (${envs.join(', ')}): choose one with --env`);
  return '';
}

/** Settings whose value is a list: a higher layer replaces the lower one's list, unless it contains INHERIT. */
const LIST_KEYS = new Set(SETTINGS.filter((s) => s.type === 'list').map((s) => s.name));
/** The list item that stands for the list of the layers below (the preset, the file's top level, or the default). */
const INHERIT = '...';

/**
 * The items of a list value as every layer gives it: a JSON array (file, preset, CLI) or one item per line
 * (action input). Blank lines and # comments are dropped, as in the accessor of src/cli.js. Not a list: null.
 *
 * @param {unknown} value
 * @returns {string[] | null}
 */
function listItems(value) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : null;
  if (!items || items.some((x) => typeof x !== 'string')) return null;
  return items.map((s) => s.trim()).filter((s) => s !== '' && !s.startsWith('#'));
}

/**
 * A list that contains INHERIT ("...") with that item replaced by the list of the layers below: what an earlier
 * layer set, or else the setting's built-in default. Duplicates keep their first place. Without INHERIT: null
 * (the list replaces the one below, as every other setting does).
 *
 * @param {string} key
 * @param {unknown} value
 * @param {Record<string, unknown>} values the layers merged so far
 * @param {Record<string, string>} origins
 * @returns {{ value: string[], origin: string } | null}
 */
function inheritList(key, value, values, origins) {
  const items = listItems(value);
  if (!items || !items.includes(INHERIT)) return null;
  if (items.filter((s) => s === INHERIT).length > 1) throw new MddError('MDD-117', `${key}: "${INHERIT}" may appear only once`);
  const below = key in values ? values[key] : (SETTINGS.find((s) => s.name === key)?.default ?? '');
  const lower = listItems(below);
  if (!lower) throw new MddError('MDD-117', `${key} must be a list of strings`);
  const merged = items.flatMap((s) => (s === INHERIT ? lower : [s]));
  return { value: [...new Set(merged)], origin: key in origins ? origins[key] : 'default' };
}

/**
 * Merges the layers, then expands the placeholders of the commands with the file's runtime. `flags` are the values given on the command line (or as action inputs), by setting name;
 * undefined means not given.
 *
 * @param {{ file?: string, env?: string, flags?: Record<string, unknown> }} opts
 * @returns {ResolvedSettings}
 */
function resolveSettings({ file = '', env = '', flags = {} }) {
  const data = file ? readConfigFile(file) : {};
  const chosen = chooseEnvironment(data, env, file);
  /** @type {Record<string, unknown>} */
  const values = {};
  /** @type {Record<string, string>} */
  const origins = {};
  /** @param {Record<string, unknown>} layer @param {string} origin */
  const apply = (layer, origin) => {
    for (const [key, value] of Object.entries(layer)) {
      if (STRUCTURAL_KEYS.includes(key) || value === undefined) continue;
      const inherited = LIST_KEYS.has(key) ? inheritList(key, value, values, origins) : null;
      values[key] = inherited ? inherited.value : value;
      origins[key] = inherited ? `${origin} + ${inherited.origin}` : origin;
    }
  };
  const preset = findPreset(data.preset, file);
  if (preset) apply(preset.settings, `preset ${presetId(preset)}`);
  apply(data, 'file');
  if (chosen) apply(/** @type {Record<string, Record<string, unknown>>} */ (data.environments)[chosen], `env:${chosen}`);
  apply(flags, 'flag');
  if (preset) checkRequired(preset, values);
  // Placeholders ({php}, {npm}…) become absolute paths of the runtime versions, whatever layer set the command.
  // The file's runtime overrides the preset's version by version.
  const runtime = { ...preset?.runtime, ...validateRuntime(data.runtime, file) };
  for (const name of COMMAND_SETTINGS) {
    if (typeof values[name] === 'string') values[name] = expandPlaceholders(/** @type {string} */ (values[name]), runtime, name);
  }
  return { values, origins, env: chosen, runtime, preset };
}

/**
 * Every setting a config file may hold, with its effective value and origin ("default" when nothing set it), for
 * `config print`.
 *
 * @param {ResolvedSettings} resolved
 * @returns {Record<string, Resolved>}
 */
function describeSettings(resolved) {
  /** @type {Record<string, Resolved>} */
  const out = {};
  for (const s of SETTINGS) {
    if (!CONFIG_KEYS.has(s.name)) continue;
    out[s.name] = s.name in resolved.values
      ? { value: resolved.values[s.name], origin: resolved.origins[s.name] }
      : { value: (s.default ?? '').replace(/\n$/, ''), origin: 'default' };
  }
  return out;
}

/**
 * What a deployment needs to know of the preset: its id and the website type it is made for (checked in preflight).
 *
 * @param {ResolvedSettings['preset']} preset
 * @returns {{ id: string, siteType: string } | null}
 */
function presetInfo(preset) {
  return preset ? { id: presetId(preset), siteType: preset.site_type } : null;
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export { DEFAULT_CONFIG_FILE, STRUCTURAL_KEYS, INHERIT, listItems, readConfigFile, checkConfigData, isObject, chooseEnvironment, resolveSettings, describeSettings, presetInfo };
