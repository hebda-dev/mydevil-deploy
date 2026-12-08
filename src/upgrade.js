// @ts-check
// mydevil-deploy config upgrade (design: v1.0-plan.md §6.10, D24; m10-rc-plan.md §2). After a change of the contract
// it rewrites the config file and the CI files of a project: old setting names (the table of MDD-122), the steps of
// the file version ($schema), and, only on request, a newer version of the preset. Where a change would alter what
// a deployment does, it asks, and the answer without one keeps the current behavior. upgradeConfig, upgradeCiFile
// and unifiedDiff work on text only; runUpgrade reads and writes the files, and asks through the functions the CLI
// gives it (bin/mydevil-deploy.js), only when a person is at the terminal. Deployments never rewrite a file.
import fs from 'node:fs';
import path from 'node:path';
import { MddError } from './errors.js';
import { SETTINGS, flag } from './settings.js';
import { PRESETS, presetId } from './presets/index.js';
import { SCHEMA_ID } from './schema.js';
import { INHERIT, checkConfigData, isObject } from './config.js';

/**
 * @typedef {{ id: string, text: string, def: boolean }} Question  a yes/no question; `def` is the answer when none is given
 * @typedef {Record<string, boolean>} Answers  by question id
 * @typedef {{ changes: string[], manual: string[], questions: Question[], notes: string[] }} Report
 * @typedef {Report & { text: string }} Upgrade  the new text (the old one when nothing changed) and what was found
 * @typedef {{ change: (msg: string) => void, manual: (msg: string) => void, note: (msg: string) => void, ask: (q: Question) => boolean }} Ctx
 * @typedef {{ to: number, apply: (data: Record<string, unknown>, ctx: Ctx) => void }} Step  makes a file of version
 *   to - 1 a file of version `to`; it must leave a valid file and change nothing when run again
 * @typedef {Readonly<import('./presets/define.js').Preset>} Preset
 */

/**
 * How each old name of RENAMED (src/settings.js) becomes the new one. `value` maps the old value (undefined: no
 * mapping, the user decides); `keepOff` names a setting the new name turns on by default, which the upgrade sets to
 * "off" when the user keeps the current behavior. test/upgrade.test.js checks that every old name has a rule.
 *
 * @type {Readonly<Record<string, { to: string, value?: (v: unknown) => unknown, keepOff?: string }>>}
 */
const RENAME_RULES = Object.freeze({
  post_deploy_command: { to: 'prepare_command' },
  warmup_url: { to: 'health_url' },
  atomic: { to: 'strategy', value: (v) => (v === true || v === 'true' ? 'atomic' : v === false || v === 'false' ? 'sync' : undefined) },
  // domain also sets the defaults of health_url (https://<domain>/) and target; restart_domain only restarted.
  restart_domain: { to: 'domain', keepOff: 'health_url' },
});

/**
 * The names that set a setting: its own and the old names that become it (health_url: also warmup_url).
 *
 * @param {string} name
 * @returns {string[]}
 */
const namesOf = (name) => [name, ...Object.entries(RENAME_RULES).filter(([, r]) => r.to === name).map(([old]) => old)];

/**
 * The steps between file versions, in order. Empty while the file is at version 1: the contract review before 1.0
 * (m10-contract-review.md) changes nothing in the file. A breaking change of the file adds a step here, a new
 * schema/vN.json and a fixture test, in the same pull request.
 *
 * @type {readonly Step[]}
 */
const STEPS = Object.freeze([]);

/** The file version this mydevil-deploy writes, from its schema URL (…/schema/v1.json). */
const FILE_VERSION = Number(/\/v(\d+)\.json$/.exec(SCHEMA_ID)?.[1]);

/**
 * The version of a config file from its `$schema` (…/v2.json is 2). A file without one, or with a URL that names no
 * version, is version 1.
 *
 * @param {unknown} schema
 * @returns {number}
 */
function fileVersion(schema) {
  const m = typeof schema === 'string' ? /\/v(\d+)\.json$/.exec(schema) : null;
  return m ? Number(m[1]) : 1;
}

/** @param {unknown} v */
const show = (v) => (v === undefined ? '(not set)' : JSON.stringify(v));

/**
 * A copy of an object with `old` replaced by `key` at the same place, followed by `extra`.
 *
 * @param {Record<string, unknown>} obj
 * @param {string} old
 * @param {string} key
 * @param {unknown} value
 * @param {Record<string, unknown>} [extra]
 * @returns {Record<string, unknown>}
 */
function replaceKey(obj, old, key, value, extra = {}) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === old) Object.assign(out, { [key]: value }, extra);
    else out[k] = v;
  }
  return out;
}

/**
 * A copy of the top level of a file with a new setting before `environments`, so the environments stay last.
 *
 * @param {Record<string, unknown>} obj
 * @param {string} key
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function insertKey(obj, key, value) {
  if (!('environments' in obj)) return { ...obj, [key]: value };
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'environments') out[key] = value;
    out[k] = v;
  }
  return out;
}

/**
 * Old names in one level of the file (the top level or one environment).
 *
 * @param {Record<string, unknown>} section
 * @param {string} where "" for the top level, "environments.<name>" for an environment
 * @param {Record<string, unknown>} top the top level, already upgraded (an environment inherits from it)
 * @param {Ctx} ctx
 * @returns {Record<string, unknown>}
 */
function renameSection(section, where, top, ctx) {
  let out = section;
  for (const [old, rule] of Object.entries(RENAME_RULES)) {
    if (!(old in out)) continue;
    const at = where ? `${where}.${old}` : old;
    if (rule.to in out) {
      ctx.manual(`${at}: ${rule.to} is set too; keep ${rule.to} and remove ${old}`);
      continue;
    }
    const value = rule.value ? rule.value(out[old]) : out[old];
    if (value === undefined) {
      ctx.manual(`${at}: ${show(out[old])} has no ${rule.to} to match; set ${rule.to} and remove ${old}`);
      continue;
    }
    /** @type {Record<string, unknown>} */
    const extra = {};
    if (rule.keepOff && !namesOf(rule.keepOff).some((n) => n in out || (where && n in top))) {
      const keep = ctx.ask({
        id: `config:${at}`,
        text: `${at} becomes ${rule.to}, which also turns on ${rule.keepOff} (https://<domain>/). Keep ${rule.keepOff} off, as it is now?`,
        def: true,
      });
      if (keep) extra[rule.keepOff] = 'off';
    }
    out = replaceKey(out, old, rule.to, value, extra);
    const added = Object.entries(extra).map(([k, v]) => `, ${k}: ${show(v)} added`).join('');
    ctx.change(`${at} → ${where ? `${where}.` : ''}${rule.to}${rule.value ? `: ${show(value)}` : ''}${added}`);
  }
  return out;
}

/**
 * The default value of a setting as the file writes it (a list as an array).
 *
 * @param {string} name
 * @returns {unknown}
 */
function settingDefault(name) {
  const s = SETTINGS.find((x) => x.name === name);
  const d = s?.default ?? '';
  if (s?.type === 'list') return String(d).split('\n').filter(Boolean);
  if (s?.type === 'boolean') return d === 'true';
  return d;
}

/**
 * The move to a newer version of the same preset. Differences of settings and runtime versions are questions whose
 * default keeps the current behavior: the value of the old version goes into the file. A value the file already sets
 * itself (without "...") needs no question. What a value cannot keep (another website type, new required settings)
 * is for the user.
 *
 * @param {Record<string, unknown>} data
 * @param {string} wanted e.g. "laravel@2"
 * @param {readonly Preset[]} presets
 * @param {string} file
 * @param {Ctx} ctx
 * @returns {Record<string, unknown>}
 */
function upgradePreset(data, wanted, presets, file, ctx) {
  const current = presets.find((p) => presetId(p) === data.preset);
  if (!current) {
    throw new MddError('MDD-132', `--preset ${wanted} needs a preset in ${file} to start from; it has ${typeof data.preset === 'string' ? `"${data.preset}", which is unknown` : 'none'}`);
  }
  const from = presetId(current);
  const next = presets.find((p) => presetId(p) === wanted);
  const versions = presets.filter((p) => p.name === current.name).map(presetId).join(', ');
  if (!next || next.name !== current.name) throw new MddError('MDD-132', `--preset must be a version of ${current.name} (${versions}), not ${wanted}`);
  if (next.version <= current.version) throw new MddError('MDD-132', `--preset ${wanted} is not newer than ${from}, which ${file} uses`);
  const to = presetId(next);
  let out = data;

  for (const key of new Set([...Object.keys(current.settings), ...Object.keys(next.settings)])) {
    const before = current.settings[key];
    const after = next.settings[key];
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    const own = out[key];
    const inherits = Array.isArray(own) && own.includes(INHERIT);
    if (own !== undefined && !inherits) continue; // the file's own value wins with either version
    const take = ctx.ask({ id: `preset:${key}`, text: `${key}: ${show(before)} in ${from}, ${show(after)} in ${to}. Take the value of ${to}?`, def: false });
    if (take) {
      ctx.change(`${key}: the value of ${to}, ${show(after)}`);
      continue;
    }
    const kept = before ?? settingDefault(key);
    if (inherits) {
      const items = Array.isArray(kept) ? kept : [];
      out = { ...out, [key]: /** @type {unknown[]} */ (own).flatMap((x) => (x === INHERIT ? items : [x])) };
      ctx.change(`${key}: "${INHERIT}" replaced by the list of ${from}, ${show(items)}`);
    } else {
      out = insertKey(out, key, kept);
      ctx.change(`${key}: ${show(kept)} added, the value of ${from}`);
    }
  }

  const runtime = isObject(out.runtime) ? out.runtime : {};
  /** @type {Record<string, unknown>} */
  const keepRuntime = {};
  for (const [name, after] of Object.entries(next.runtime)) {
    const before = current.runtime[name];
    if (before === undefined && !(name in runtime)) ctx.note(`${to} also uses ${name} ${after}, which ${from} did not`);
    if (before === undefined || before === after || name in runtime) continue;
    const take = ctx.ask({ id: `preset:runtime.${name}`, text: `runtime.${name}: "${before}" in ${from}, "${after}" in ${to}. Take ${after}?`, def: false });
    if (take) ctx.change(`runtime.${name}: ${after}, the version of ${to}`);
    else keepRuntime[name] = before;
  }
  if (Object.keys(keepRuntime).length > 0) {
    out = 'runtime' in out ? { ...out, runtime: { ...runtime, ...keepRuntime } } : replaceKey(out, 'preset', 'preset', out.preset, { runtime: keepRuntime });
    for (const [name, v] of Object.entries(keepRuntime)) ctx.change(`runtime.${name}: "${v}" added, the version of ${from}`);
  }

  if (next.site_type !== current.site_type) {
    ctx.manual(`${to} is made for "${next.site_type}" websites, ${from} for "${current.site_type}": change the website type in the DevilWEB panel before the next deployment`);
  }
  for (const [key, need] of Object.entries(next.requires ?? {})) {
    if (JSON.stringify(current.requires?.[key]) !== JSON.stringify(need)) ctx.manual(`${to} needs ${key} like ${need.example}: check it in ${file}`);
  }
  ctx.change(`preset: ${from} → ${to}`);
  return { ...out, preset: to };
}

/**
 * The indentation and line ending of a JSON text, to write it back the same way (two spaces by default).
 *
 * @param {string} text
 */
function jsonStyle(text) {
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? '  ';
  return { indent, eol: text.includes('\r\n') ? '\r\n' : '\n', final: /\n$/.test(text) };
}

/**
 * Upgrades the text of a config file. `answers` answers the questions by id; a question without an answer takes its
 * default, which keeps the current behavior, and is listed in `questions`, so the CLI can ask and run it again. When
 * nothing changes, the text comes back as it was, byte for byte.
 *
 * @param {string} text
 * @param {{ file: string, answers?: Answers, preset?: string, presets?: readonly Preset[], steps?: readonly Step[], version?: number }} o
 *   preset: the version to move to; steps and version: the migration steps and the file version this tool writes
 * @returns {Upgrade}
 */
function upgradeConfig(text, { file, answers = {}, preset = '', presets = PRESETS, steps = STEPS, version = FILE_VERSION }) {
  /** @type {Report} */
  const report = { changes: [], manual: [], questions: [], notes: [] };
  /** @type {Ctx} */
  const ctx = {
    change: (msg) => report.changes.push(msg),
    manual: (msg) => report.manual.push(msg),
    note: (msg) => report.notes.push(msg),
    ask: (q) => {
      report.questions.push(q);
      return answers[q.id] ?? q.def;
    },
  };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new MddError('MDD-115', `Cannot read config file ${file}: ${/** @type {Error} */ (e).message}`);
  }
  if (!isObject(parsed)) throw new MddError('MDD-115', `Config file ${file} must contain a JSON object`);
  const from = fileVersion(parsed.$schema);
  if (from > version) {
    throw new MddError('MDD-115', `${file} is a version ${from} config file, newer than this mydevil-deploy knows (${version}); use a newer mydevil-deploy`);
  }

  // A step changes the data in place: on a copy, so that `parsed` stays what the file says.
  let data = renameSection(structuredClone(parsed), '', parsed, ctx);
  if (isObject(data.environments)) {
    const top = data;
    /** @type {Record<string, unknown>} */
    const envs = {};
    for (const [name, env] of Object.entries(data.environments)) envs[name] = isObject(env) ? renameSection(env, `environments.${name}`, top, ctx) : env;
    data = { ...data, environments: envs };
  }

  for (const step of [...steps].sort((a, b) => a.to - b.to)) {
    if (step.to <= from) continue;
    step.apply(data, ctx);
    const schema = (typeof data.$schema === 'string' && /\/v\d+\.json$/.test(data.$schema) ? data.$schema : SCHEMA_ID).replace(/\/v\d+\.json$/, `/v${step.to}.json`);
    // An existing $schema keeps its place; a missing one goes first.
    data = '$schema' in data ? { ...data, $schema: schema } : { $schema: schema, ...data };
    ctx.change(`$schema: version ${step.to - 1} → ${step.to}`);
  }

  if (preset) {
    data = upgradePreset(data, preset, presets, file, ctx);
  } else if (typeof data.preset === 'string') {
    // A newer version only when asked for: a question whose default is no, and a note without a terminal.
    const current = presets.find((p) => presetId(p) === data.preset);
    const newest = current && presets.filter((p) => p.name === current.name).sort((a, b) => b.version - a.version)[0];
    if (current && newest && newest.version > current.version) {
      const [from, to] = [presetId(current), presetId(newest)];
      const move = ctx.ask({ id: 'preset', text: `preset ${from} has a newer version, ${to}. Move to it? For each value that differs you choose; by default it keeps the value of ${from}.`, def: false });
      if (move) data = upgradePreset(data, to, presets, file, ctx);
      else ctx.note(`preset ${from} has a newer version, ${to}: --preset ${to} shows the differences (${from} keeps working)`);
    }
  }

  if (JSON.stringify(data) === JSON.stringify(parsed)) return { text, ...report };
  const style = jsonStyle(text);
  const out = JSON.stringify(data, null, style.indent).split('\n').join(style.eol);
  return { text: style.final ? `${out}${style.eol}` : out, ...report };
}

/** A step of a workflow that uses this action: `uses: hebda-dev/mydevil-deploy@…`, as a list item or not. */
const USES_RE = /^\s*(-\s+)?uses:\s*['"]?hebda-dev\/mydevil-deploy@/;

/** @param {string} line the indentation of a line */
const indentOf = (line) => /^\s*/.exec(line)?.[0].length ?? 0;
/** @param {string} line the column of the key of a YAML line, after the "- " of a list item */
const keyColumn = (line) => /^\s*(-\s+)?/.exec(line)?.[0].length ?? 0;
/** @param {string} line */
const blank = (line) => line.trim() === '' || line.trim().startsWith('#');
/** @param {string} name a flag in a command line, as a whole word (also --name=value) */
const flagRe = (name) => new RegExp(`(^|\\s)--${flag(name)}(?=[=\\s]|$)`);

/**
 * Old names in a CI file, line by line, without a YAML parser: keys under `with:` of a step that uses this action,
 * and flags in a command that runs `mydevil-deploy` (lines ending with a backslash continue the command). What it
 * cannot rewrite for sure is left for the user. Question ids and messages carry the line numbers of the file as it
 * was, so they stay the same whatever the answers.
 *
 * @param {string} text
 * @param {{ file: string, answers?: Answers }} o
 * @returns {Upgrade}
 */
function upgradeCiFile(text, { file, answers = {} }) {
  /** @type {Report} */
  const report = { changes: [], manual: [], questions: [], notes: [] };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  /** @type {Map<number, string>} lines to add after a line, by its index */
  const after = new Map();
  /** @param {Question} q */
  const ask = (q) => {
    report.questions.push(q);
    return answers[q.id] ?? q.def;
  };
  /** @param {string} at @param {string} old @param {string} to @param {string} off @returns {Question} */
  const keepOffQuestion = (at, old, to, off) => ({
    id: `ci:${at}`,
    text: `${at}: ${old} becomes ${to}, which also turns on ${off} (https://<domain>/). Keep ${off} off, as it is now?`,
    def: true,
  });

  // Inputs of the action: the `with:` block of each step that uses it.
  for (let i = 0; i < lines.length; i++) {
    if (!USES_RE.test(lines[i])) continue;
    const col = keyColumn(lines[i]);
    // The step: from its "- " line to the first line indented less than its keys.
    let start = i;
    if (indentOf(lines[i]) === col) {
      for (let j = i - 1; j >= 0; j--) {
        if (blank(lines[j]) || indentOf(lines[j]) >= col) continue;
        if (keyColumn(lines[j]) === col) start = j;
        break;
      }
    }
    let end = i + 1;
    while (end < lines.length && (blank(lines[end]) || indentOf(lines[end]) >= col)) end++;
    let w = -1;
    for (let j = start; j < end; j++) if (keyColumn(lines[j]) === col && /^\s*(-\s+)?with:\s*(#.*)?$/.test(lines[j])) w = j;
    if (w < 0) continue;
    /** @type {Map<string, number>} the inputs, by name, at the indentation of the first one */
    const keys = new Map();
    let inputCol = -1;
    for (let j = w + 1; j < end; j++) {
      if (blank(lines[j])) continue;
      if (indentOf(lines[j]) <= col) break;
      if (inputCol < 0) inputCol = indentOf(lines[j]);
      const k = indentOf(lines[j]) === inputCol ? /^\s*([A-Za-z_][\w-]*):/.exec(lines[j])?.[1] : undefined;
      if (k) keys.set(k, j);
    }
    for (const [old, rule] of Object.entries(RENAME_RULES)) {
      const at = keys.get(old);
      if (at === undefined) continue;
      const where = `${file}:${at + 1}`;
      if (keys.has(rule.to)) {
        report.manual.push(`${where}: ${rule.to} is set too; keep ${rule.to} and remove ${old}`);
        continue;
      }
      const km = /^(\s*)[\w-]+:(\s*)(.*?)(\s+#.*)?$/.exec(lines[at]);
      if (!km) continue;
      let value = km[3];
      if (rule.value) {
        const mapped = rule.value(value.replace(/^(['"])(.*)\1$/, '$2'));
        if (typeof mapped !== 'string') {
          report.manual.push(`${where}: ${old}: ${value} has no ${rule.to} to match; set ${rule.to} and remove ${old}`);
          continue;
        }
        value = mapped;
      }
      lines[at] = `${km[1]}${rule.to}:${km[2] || ' '}${value}${km[4] ?? ''}`;
      let added = '';
      if (rule.keepOff && !namesOf(rule.keepOff).some((n) => keys.has(n)) && ask(keepOffQuestion(where, old, rule.to, rule.keepOff))) {
        after.set(at, `${km[1]}${rule.keepOff}: 'off'`);
        added = `, ${rule.keepOff}: 'off' added`;
      }
      report.changes.push(`${where}: ${old} → ${rule.to}${rule.value ? `: ${value}` : ''}${added}`);
    }
  }

  // Flags of a command that runs mydevil-deploy (not a uses: line, and not mydevil-deploy.json).
  /** @type {number[]} */
  let command = [];
  for (let i = 0; i < lines.length; i++) {
    command.push(i);
    if (/\\\s*$/.test(lines[i]) && i < lines.length - 1) continue;
    const whole = command.map((n) => lines[n]).join('\n');
    if (/mydevil-deploy(?![-.\w/])/.test(whole) && !command.some((n) => USES_RE.test(lines[n]))) {
      for (const [old, rule] of Object.entries(RENAME_RULES)) {
        const at = command.find((n) => flagRe(old).test(lines[n]));
        if (at === undefined) continue;
        const where = `${file}:${at + 1}`;
        const oldFlag = `--${flag(old)}`;
        const newFlag = `--${flag(rule.to)}`;
        if (flagRe(rule.to).test(whole)) {
          report.manual.push(`${where}: ${newFlag} is given too; keep ${newFlag} and remove ${oldFlag}`);
          continue;
        }
        if (rule.value) {
          // A switch (--atomic) meant true; --atomic=<value> is for the user.
          if (new RegExp(`${oldFlag}=`).test(lines[at])) {
            report.manual.push(`${where}: ${oldFlag} with a value has no ${newFlag} to match; set ${newFlag} and remove ${oldFlag}`);
            continue;
          }
          const value = /** @type {string} */ (rule.value(true));
          lines[at] = lines[at].replace(flagRe(old), `$1${newFlag} ${value}`);
          report.changes.push(`${where}: ${oldFlag} → ${newFlag} ${value}`);
          continue;
        }
        let added = '';
        const offFlag = rule.keepOff ? `--${flag(rule.keepOff)}` : '';
        // The flag that keeps it off goes before the new one, so a value on the next line stays where it is.
        const keep = rule.keepOff && !namesOf(rule.keepOff).some((n) => flagRe(n).test(whole)) && ask(keepOffQuestion(where, oldFlag, newFlag, offFlag));
        lines[at] = lines[at].replace(flagRe(old), `$1${keep ? `${offFlag} off ` : ''}${newFlag}`);
        if (keep) added = `, ${offFlag} off added`;
        report.changes.push(`${where}: ${oldFlag} → ${newFlag}${added}`);
      }
    }
    command = [];
  }

  // In the order of the lines (the inputs were read first, then the commands); the sort is stable.
  /** @param {string} msg */
  const lineOf = (msg) => Number(msg.slice(file.length + 1).split(':')[0]);
  for (const list of [report.changes, report.manual]) list.sort((a, b) => lineOf(a) - lineOf(b));
  if (report.changes.length === 0) return { text, ...report };
  const out = lines.flatMap((l, n) => (after.has(n) ? [l, /** @type {string} */ (after.get(n))] : [l]));
  return { text: out.join(eol), ...report };
}

/**
 * A unified diff of two texts, with three lines of context, for the user to read before anything is written.
 *
 * @param {string} before
 * @param {string} after
 * @param {string} file
 * @returns {string}
 */
function unifiedDiff(before, after, file) {
  if (before === after) return '';
  const a = before.replace(/\r?\n$/, '').split(/\r?\n/);
  const b = after.replace(/\r?\n$/, '').split(/\r?\n/);
  /** @type {{ op: ' ' | '-' | '+', line: string, ai: number, bi: number }[]} */
  const ops = [];
  if (a.length * b.length > 4_000_000) {
    a.forEach((line, i) => ops.push({ op: '-', line, ai: i, bi: 0 }));
    b.forEach((line, i) => ops.push({ op: '+', line, ai: a.length, bi: i }));
  } else {
    // Longest common subsequence, then a walk from the start.
    const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) ops.push({ op: ' ', line: a[i++], ai: i - 1, bi: j++ });
      else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) ops.push({ op: '-', line: a[i++], ai: i - 1, bi: j });
      else ops.push({ op: '+', line: b[j++], ai: i, bi: j - 1 });
    }
  }
  const out = [`--- a/${file}`, `+++ b/${file}`];
  const CONTEXT = 3;
  let k = 0;
  while (k < ops.length) {
    if (ops[k].op === ' ') {
      k++;
      continue;
    }
    const start = Math.max(0, k - CONTEXT);
    let end = k;
    // Extend the hunk while the next change is close enough to share context.
    for (let n = k; n < ops.length; n++) {
      if (ops[n].op !== ' ') end = n;
      else if (n - end > CONTEXT * 2) break;
    }
    end = Math.min(ops.length - 1, end + CONTEXT);
    const hunk = ops.slice(start, end + 1);
    const aStart = hunk.find((o) => o.op !== '+')?.ai ?? hunk[0].ai;
    const bStart = hunk.find((o) => o.op !== '-')?.bi ?? hunk[0].bi;
    const aLen = hunk.filter((o) => o.op !== '+').length;
    const bLen = hunk.filter((o) => o.op !== '-').length;
    out.push(`@@ -${aLen ? aStart + 1 : aStart},${aLen} +${bLen ? bStart + 1 : bStart},${bLen} @@`);
    for (const o of hunk) out.push(`${o.op}${o.line}`);
    k = end + 1;
  }
  return `${out.join('\n')}\n`;
}

/**
 * The CI files of a project that config upgrade reads, relative to its directory: the GitHub and Forgejo workflows,
 * .gitlab-ci.yml and bitbucket-pipelines.yml.
 *
 * @param {string} cwd
 * @returns {string[]}
 */
function ciFiles(cwd) {
  /** @type {string[]} */
  const out = [];
  for (const dir of ['.github/workflows', '.forgejo/workflows']) {
    try {
      out.push(...fs.readdirSync(path.join(cwd, dir)).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => `${dir}/${f}`));
    } catch {
      // no such CI
    }
  }
  for (const f of ['.gitlab-ci.yml', 'bitbucket-pipelines.yml']) if (fs.existsSync(path.join(cwd, f))) out.push(f);
  return out;
}

/**
 * Replaces a file through a temporary file in the same directory and a rename, with the same mode, so that an
 * interrupted write leaves the old file. A symbolic link is followed, not replaced.
 *
 * @param {string} file
 * @param {string} text
 */
function replaceFile(file, text) {
  const target = fs.realpathSync(file);
  const mode = fs.statSync(target).mode & 0o7777;
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.upgrade`);
  try {
    fs.writeFileSync(tmp, text, { mode, flag: 'wx' });
    fs.chmodSync(tmp, mode); // not narrowed by the umask
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * @typedef {Upgrade & { file: string, before: string }} FileUpgrade
 * @typedef {{
 *   cwd: string, file: string, preset?: string, yes?: boolean, dryRun?: boolean, check?: boolean,
 *   ask?: (q: Question) => Promise<boolean>, confirm?: (question: string) => Promise<boolean>,
 *   out: (text: string) => void, log: (line: string) => void,
 * }} RunOptions  ask and confirm only when a person is at the terminal; out: the diff (stdout); log: the rest (stderr)
 */

/**
 * mydevil-deploy config upgrade: reads the config file and the CI files, asks the questions (in a terminal; without
 * one every question takes the answer that keeps the current behavior), shows the changes and the diff, and writes
 * after a yes (or --yes). The upgraded config file must pass the checks of a config file. The exit code is 1 when
 * something is left to change by hand, and with --check also when there is anything to change.
 *
 * @param {RunOptions} o
 * @returns {Promise<number>}
 */
async function runUpgrade({ cwd, file, preset = '', yes = false, dryRun = false, check = false, ask, confirm, out, log }) {
  /** @param {string} rel */
  const read = (rel) => fs.readFileSync(path.resolve(cwd, rel), 'utf8');
  let configText;
  try {
    configText = read(file);
  } catch (e) {
    throw new MddError('MDD-115', `Cannot read config file ${file}: ${/** @type {Error} */ (e).message}`);
  }
  const ci = ciFiles(cwd).map((rel) => ({ file: rel, text: read(rel) }));
  /** @param {Answers} answers @returns {FileUpgrade[]} */
  const run = (answers) => [
    { file, before: configText, ...upgradeConfig(configText, { file, answers, preset }) },
    ...ci.map((c) => ({ file: c.file, before: c.text, ...upgradeCiFile(c.text, { file: c.file, answers }) })),
  ];
  /** @type {Answers} */
  const answers = {};
  let results = run(answers);
  // An answer may bring a new question (an environment, once the top level no longer turns health_url off).
  /** @param {FileUpgrade[]} rs */
  const open = (rs) => rs.flatMap((r) => r.questions).filter((q) => !(q.id in answers));
  if (ask && !yes && !dryRun && !check) {
    for (let qs = open(results); qs.length > 0; qs = open(results)) {
      for (const q of qs) answers[q.id] = await ask(q);
      results = run(answers);
    }
  }

  const [config] = results;
  // Prefixed with the file name, as the lines of the CI files are.
  const changes = results.flatMap((r) => (r === config ? r.changes.map((c) => `${file}: ${c}`) : r.changes));
  const manual = results.flatMap((r) => (r === config ? r.manual.map((m) => `${file}: ${m}`) : r.manual));
  if (config.manual.length === 0) {
    try {
      checkConfigData(JSON.parse(config.text), file);
    } catch (e) {
      if (!(e instanceof MddError)) throw e;
      manual.push(e.message);
    }
  }
  for (const note of results.flatMap((r) => r.notes)) log(`Note: ${note}`);
  const changed = results.filter((r) => r.text !== r.before);
  if (changed.length === 0 && manual.length === 0) {
    log(`Nothing to upgrade: ${[file, ...ci.map((c) => c.file)].join(', ')} ${ci.length > 0 ? 'are' : 'is'} up to date.`);
    return 0;
  }
  if (changes.length > 0) log(['Changes:', ...changes.map((c) => `  ${c}`)].join('\n'));
  if (manual.length > 0) log(['To change by hand:', ...manual.map((m) => `  ${m}`)].join('\n'));
  if (check) {
    if (changed.length > 0) log('Run "mydevil-deploy config upgrade" to make these changes.');
    return 1;
  }
  for (const r of changed) out(unifiedDiff(r.before, r.text, r.file));
  if (dryRun || changed.length === 0) return manual.length > 0 ? 1 : 0;
  const names = changed.map((r) => r.file).join(', ');
  if (!yes) {
    if (!confirm) throw new MddError('MDD-133', 'config upgrade asks before it writes; pass --yes to write without asking, or --dry-run to only see the changes');
    if (!(await confirm(`Write the changes to ${names}?`))) throw new MddError('MDD-133', 'Upgrade cancelled; nothing was written');
  }
  for (const r of changed) replaceFile(path.resolve(cwd, r.file), r.text);
  log(`Written: ${names}.`);
  return manual.length > 0 ? 1 : 0;
}

export { RENAME_RULES, STEPS, FILE_VERSION, fileVersion, upgradeConfig, upgradeCiFile, unifiedDiff, ciFiles, runUpgrade };
