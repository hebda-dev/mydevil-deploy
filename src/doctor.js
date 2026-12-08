// @ts-check
// mydevil-deploy check and doctor (design: m3-config-presets-plan.md §5). check works offline, without a key: the
// settings, the preset, the runtime versions and the action pins in the workflows. doctor adds read-only checks on
// the server over the user's SSH connection: the hosting brand of the server, the host key, the website and its type,
// the runtime binaries, the target directory, the lock, the releases and the free space. Nothing here changes
// anything, locally or remotely.
// Every finding is ok, warning or error, with an error code where one applies and one sentence on how to fix it.
import fs from 'node:fs';
import path from 'node:path';
import { CODES, MddError } from './errors.js';
import { t } from './messages.js';
import { facts, runtimeBinaries, COMMAND_SETTINGS } from './runtime.js';
import { PRESETS, presetId } from './presets/index.js';
import { parseWwwList, findSite, defaultTarget, PUBLIC_DIR } from './remote/devil.js';
import { adoptionCheckScript, guardPaths, lockStatusScript } from './remote/guard.js';
import { printable } from './remote/sh.js';
import { releasesListScript, parseReleasesList } from './remote/atomic.js';
import { binariesScript, sizeScript, freeSpaceScript } from './remote/doctor.js';
import { deployKeysScript } from './remote/init.js';
import { setTarget, lockOwner } from './deploy.js';
import { INHERIT, listItems } from './config.js';
import { PLATFORM, brandOf, brandNames, hostingName } from './brand.js';
import { VERSION } from './version.js';

/**
 * @typedef {'ok' | 'warning' | 'error'} Status
 * @typedef {{ status: Status, check: string, code?: string, message: string, fix?: string }} Finding
 * @typedef {import('./messages.js').Lang} Lang
 * @typedef {import('./config.js').ResolvedSettings} Resolved
 */

const DAY = 24 * 60 * 60 * 1000;
/** A deploy key that expires within this many days is a warning. */
const KEY_WARNING_DAYS = 14;
/** A runtime that reaches its end of life within this many days is a warning. */
const EOL_WARNING_DAYS = 90;
const ACTION_USE_RE = /^\s*-?\s*uses:\s*['"]?hebda-dev\/mydevil-deploy@([^\s'"#]+)/gm;
/** The GitLab template included from this repository (ci/gitlab.yml), at a ref. */
const GITLAB_INCLUDE_RE = /raw\.githubusercontent\.com\/hebda-dev\/mydevil-deploy\/([^\s'"#/]+)\/ci\/gitlab\.yml/g;

/**
 * An error as a finding: its code, its message without the code, and the fix from the catalog in the language.
 *
 * @param {string} check
 * @param {unknown} err
 * @param {Lang} lang
 * @returns {Finding}
 */
function errorFinding(check, err, lang) {
  if (err instanceof MddError) {
    return { status: 'error', check, code: err.code, message: err.detail, fix: CODES[/** @type {keyof typeof CODES} */ (err.code)].fix[lang] };
  }
  throw err;
}

/**
 * The checks that need neither the network nor a key. `load` resolves and validates the settings (it throws an
 * MddError for invalid ones); the other checks need them, so they run only when it succeeds. `workflows: false`
 * leaves out the CI files of the project, already checked for an earlier environment.
 *
 * @param {{ load: () => { resolved: Resolved, cfg: any }, where: string, cwd: string, today: Date, lang: Lang, workflows?: boolean }} opts
 * @returns {{ findings: Finding[], resolved: Resolved | null, cfg: any }}
 */
function offlineChecks({ load, where, cwd, today, lang, workflows = true }) {
  /** @type {Finding[]} */
  const findings = [];
  let loaded;
  try {
    loaded = load();
  } catch (err) {
    findings.push(errorFinding('config', err, lang));
    return { findings, resolved: null, cfg: null };
  }
  const { resolved, cfg } = loaded;
  findings.push({ status: 'ok', check: 'config', message: t(lang, 'config.ok', { where: resolved.env ? `${where}, ${resolved.env}` : where }) });

  if (resolved.preset) {
    const id = presetId(resolved.preset);
    const newest = PRESETS.filter((p) => p.name === resolved.preset?.name).sort((a, b) => b.version - a.version)[0];
    findings.push(newest.version > resolved.preset.version
      ? { status: 'warning', check: 'preset', message: t(lang, 'preset.newer', { id, newest: presetId(newest) }), fix: t(lang, 'preset.newer.fix', { id, newest: presetId(newest), version: VERSION }) }
      : { status: 'ok', check: 'preset', message: t(lang, 'preset.ok', { id }) });
    findings.push(...presetListFindings(resolved, lang));
  }

  findings.push(...composerLockFindings(resolved, cwd, lang));
  const hosting = hostingName(String(resolved.values.host ?? ''));
  for (const [name, version] of Object.entries(resolved.runtime)) findings.push(runtimeFinding(name, version, today, lang, hosting));
  if (workflows) findings.push(...workflowFindings(cwd, lang));
  return { findings, resolved, cfg };
}

/** `composer install` in a command, also after {composer} became "<php> /usr/local/bin/composer". */
const COMPOSER_INSTALL_RE = /(?:^|[\s/])composer(?:\.phar)?\s+install\b/;

/**
 * A warning when a command runs `composer install` while the source has composer.json but no composer.lock:
 * Composer then resolves the newest versions on the server at every deployment, so two deployments of the same
 * commit can install different code.
 *
 * @param {Resolved} resolved
 * @param {string} cwd
 * @param {Lang} lang
 * @returns {Finding[]}
 */
function composerLockFindings(resolved, cwd, lang) {
  const command = COMMAND_SETTINGS.find((name) => COMPOSER_INSTALL_RE.test(String(resolved.values[name] ?? '')));
  if (!command) return [];
  const source = path.resolve(cwd, String(resolved.values.source ?? '') || '.');
  if (!fs.existsSync(path.join(source, 'composer.json')) || fs.existsSync(path.join(source, 'composer.lock'))) return [];
  const rel = path.relative(cwd, source);
  const vars = { command, lock: `${rel ? `${rel}/` : './'}composer.lock` };
  return [{ status: 'warning', check: 'composer', message: t(lang, 'composer.nolock', vars), fix: t(lang, 'composer.nolock.fix', vars) }];
}

/**
 * A warning for each list of the preset (exclude, shared…) that a higher layer replaced without "...", leaving
 * out some of the preset's entries: easy to miss (an own exclude in a Laravel project uploads vendor/).
 *
 * @param {Resolved} resolved
 * @param {Lang} lang
 * @returns {Finding[]}
 */
function presetListFindings(resolved, lang) {
  const preset = resolved.preset;
  if (!preset) return [];
  /** @type {Finding[]} */
  const out = [];
  for (const [name, value] of Object.entries(preset.settings)) {
    const own = listItems(value);
    if (!Array.isArray(value) || !own) continue;
    const final = new Set(listItems(resolved.values[name]) ?? []);
    const missing = own.filter((item) => !final.has(item));
    if (missing.length === 0) continue;
    const vars = { setting: name, origin: resolved.origins[name] ?? '', id: presetId(preset), missing: missing.join(', '), inherit: INHERIT };
    out.push({ status: 'warning', check: 'preset', message: t(lang, 'preset.list.dropped', vars), fix: t(lang, 'preset.list.dropped.fix', vars) });
  }
  return out;
}

/**
 * The end of life of a runtime version (from data/mydevil-facts.json), and the version supported longest.
 *
 * @param {string} name
 * @param {string} version
 * @param {Date} today
 * @param {Lang} lang
 * @param {string} [hosting] the brand of the host, or DevilWEB (hostingName in src/brand.js)
 * @returns {Finding}
 */
function runtimeFinding(name, version, today, lang, hosting = PLATFORM) {
  const f = facts().runtimes[name];
  const eol = f.eol[version];
  const newest = f.versions.reduce((best, v) => (f.eol[v] > f.eol[best] ? v : best), version);
  const days = Math.ceil((Date.parse(`${eol}T00:00:00Z`) - today.getTime()) / DAY);
  const vars = { name, version, eol, days, newest, hosting };
  if (days < 0) return { status: 'warning', check: 'runtime', message: t(lang, 'runtime.past', vars), fix: t(lang, 'runtime.fix', vars) };
  if (days <= EOL_WARNING_DAYS) return { status: 'warning', check: 'runtime', message: t(lang, 'runtime.soon', vars), fix: t(lang, 'runtime.fix', vars) };
  return { status: 'ok', check: 'runtime', message: t(lang, newest === version ? 'runtime.ok' : 'runtime.newer', vars) };
}

/**
 * Steps of the project's GitHub workflows that use this action, and a .gitlab-ci.yml that includes this repository's
 * GitLab template, must name a commit SHA, never a tag or a branch.
 *
 * @param {string} cwd
 * @param {Lang} lang
 * @returns {Finding[]}
 */
function workflowFindings(cwd, lang) {
  const dir = path.join(cwd, '.github', 'workflows');
  /** @type {string[]} */
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();
  } catch {
    // no GitHub workflows
  }
  /** @type {Finding[]} */
  const out = [];
  let pinned = 0;
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const [, ref] of text.matchAll(ACTION_USE_RE)) {
      if (/^[0-9a-f]{40}$/.test(ref)) {
        pinned++;
      } else {
        const rel = path.posix.join('.github/workflows', file);
        out.push({ status: 'warning', check: 'workflow', message: t(lang, 'workflow.tag', { file: rel, ref }), fix: t(lang, 'workflow.tag.fix') });
      }
    }
  }
  let gitlab = '';
  try {
    gitlab = fs.readFileSync(path.join(cwd, '.gitlab-ci.yml'), 'utf8');
  } catch {
    // no GitLab CI
  }
  for (const [, ref] of gitlab.matchAll(GITLAB_INCLUDE_RE)) {
    if (/^[0-9a-f]{40}$/.test(ref)) pinned++;
    else out.push({ status: 'warning', check: 'workflow', message: t(lang, 'workflow.tag', { file: '.gitlab-ci.yml', ref }), fix: t(lang, 'workflow.gitlab.fix') });
  }
  if (pinned > 0) out.unshift({ status: 'ok', check: 'workflow', message: t(lang, 'workflow.ok', { count: pinned }) });
  return out;
}

/**
 * The hosting brand of the server (D23.2), from the name ssh connects to: `hostname` is the host after ~/.ssh/config
 * (an alias resolved), `host` the setting. A brand not yet tried on a real account says so; a host of no known brand
 * is a warning only, because a deployment there works as before.
 *
 * @param {{ host: string, hostname?: string, lang: Lang }} o
 * @returns {Finding}
 */
function hostingFinding({ host, hostname = host, lang }) {
  const shown = hostname.toLowerCase() === host.toLowerCase() ? host : `${host} (${hostname})`;
  const brand = brandOf(hostname);
  if (!brand) {
    return { status: 'warning', check: 'hosting', message: t(lang, 'hosting.unknown', { host: shown, brands: brandNames(lang) }), fix: t(lang, 'hosting.unknown.fix') };
  }
  return { status: 'ok', check: 'hosting', message: t(lang, brand.checked_on_account ? 'hosting.ok' : 'hosting.untested', { host: shown, brand: brand.name }) };
}

/**
 * Read-only checks on the server. `capture` runs one command over SSH and returns its output (it throws an
 * MddError when ssh fails). A failed connection ends the checks; any other failure is one error finding. `hostname`
 * is the host ssh really connects to, when the setting is a ~/.ssh/config alias.
 *
 * @param {{ cfg: any, resolved: Resolved, capture: (cmd: string) => Promise<string>, lang: Lang, today?: Date, hostname?: string }} opts
 * @returns {Promise<Finding[]>}
 */
async function remoteChecks({ cfg, resolved, capture, lang, today = new Date(), hostname = cfg.host }) {
  /** @type {Finding[]} */
  const findings = [hostingFinding({ host: cfg.host, hostname, lang })];
  /** @param {string} check @param {() => Promise<void>} fn */
  const guarded = async (check, fn) => {
    try {
      await fn();
      return true;
    } catch (err) {
      findings.push(errorFinding(check, err, lang));
      return false;
    }
  };

  const connected = await guarded('ssh', async () => {
    const out = await capture('echo mydevil-deploy-ok');
    if (!out.includes('mydevil-deploy-ok')) throw new MddError('MDD-401', 'the server did not answer the test command');
    findings.push({ status: 'ok', check: 'ssh', message: t(lang, 'ssh.ok', { host: cfg.host, user: cfg.user }) });
  });
  if (!connected) return findings;

  let siteType = '';
  if (cfg.domain) {
    const found = await guarded('site', async () => {
      const site = findSite(parseWwwList(await capture('devil www list')), cfg.domain);
      siteType = site.type;
      if (!cfg.target) setTarget(cfg, defaultTarget(site));
      if (cfg.preset && site.type !== cfg.preset.siteType) {
        throw new MddError('MDD-410', `${cfg.domain} is a "${site.type}" website, but preset ${cfg.preset.id} is made for "${cfg.preset.siteType}" websites`);
      }
      findings.push({ status: 'ok', check: 'site', message: t(lang, 'site.ok', { domain: cfg.domain, type: site.type, target: cfg.target.replace(/\/+$/, '') }) });
    });
    if (!found && !cfg.target) return findings;
  }

  const binaries = runtimeBinaries(resolved.runtime);
  if (binaries.length > 0) {
    await guarded('runtime', async () => {
      const out = await capture(binariesScript({ dir: facts().bin_dir, names: binaries }));
      const missing = binaries.filter((b) => !out.split('\n').includes(`yes ${b}`));
      findings.push(missing.length === 0
        ? { status: 'ok', check: 'runtime', message: t(lang, 'bin.ok', { list: binaries.join(', ') }) }
        : { status: 'error', check: 'runtime', code: 'MDD-130', message: t(lang, 'bin.missing', { list: missing.join(', ') }), fix: t(lang, 'bin.missing.fix') });
    });
  }

  const live = cfg.target.replace(/\/+$/, '');
  await guarded('target', async () => {
    const [state, ...entries] = (await capture(adoptionCheckScript({ live }))).trim().split('\n');
    if (state === 'MANAGED') {
      findings.push({ status: 'ok', check: 'target', message: t(lang, 'target.managed', { target: live }) });
    } else if (state === 'UNMANAGED' && cfg.atomic && !cfg.adopt) {
      const list = entries.slice(0, 10).map(printable).join(', ') + (entries.length > 10 ? ', …' : '');
      findings.push({ status: 'warning', check: 'target', code: 'MDD-407', message: t(lang, 'target.unmanaged', { target: live, entries: list }), fix: CODES['MDD-407'].fix[lang] });
    } else if (state === 'UNMANAGED') {
      findings.push({ status: 'ok', check: 'target', message: t(lang, 'target.exists', { target: live }) });
    } else {
      findings.push({ status: 'ok', check: 'target', message: t(lang, 'target.new', { target: live }) });
    }
  });

  await guarded('lock', async () => {
    const [state, ...owner] = (await capture(lockStatusScript({ live }))).trim().split('\n');
    findings.push(state === 'LOCKED'
      ? { status: 'warning', check: 'lock', code: 'MDD-406', message: t(lang, 'lock.held', { lock: `${live}.lock`, owner: lockOwner(owner) }), fix: t(lang, 'lock.held.fix') }
      : state === 'NODIR' || state === 'NOWRITE'
        ? { status: 'error', check: 'lock', code: 'MDD-411', message: t(lang, state === 'NODIR' ? 'lock.nodir' : 'lock.nowrite', { dir: guardPaths(live).parent, lock: `${live}.lock` }), fix: CODES['MDD-411'].fix[lang] }
        : { status: 'ok', check: 'lock', message: t(lang, 'lock.free') });
  });

  let releaseKb = 0;
  if (cfg.atomic) {
    await guarded('releases', async () => {
      const list = parseReleasesList(await capture(releasesListScript({ live, releases: cfg.paths.releases })));
      const kept = list.filter((r) => !r.live);
      const kb = Number((await capture(sizeScript({ dir: cfg.paths.releases }))).trim()) || 0;
      releaseKb = kept.length > 0 ? kb / kept.length : 0;
      findings.push({ status: 'ok', check: 'releases', message: t(lang, 'releases.ok', { count: kept.length, size: Math.round(kb / 1024), dir: cfg.paths.releases }) });
      const failed = list.filter((r) => r.failed).map((r) => r.id);
      if (failed.length > 0) findings.push({ status: 'warning', check: 'releases', message: t(lang, 'releases.failed', { ids: failed.join(', ') }), fix: t(lang, 'releases.failed.fix') });
    });
  }

  await guarded('disk', async () => {
    const freeKb = Number((await capture(freeSpaceScript())).trim()) || 0;
    const liveKb = Number((await capture(sizeScript({ dir: live }))).trim()) || 0;
    // A deployment writes a full copy of the site (atomic mode), plus room for the build in prepare_command.
    const needKb = Math.max(liveKb, releaseKb) * 2 + 100 * 1024;
    const vars = { free: Math.round(freeKb / 1024), need: Math.round(needKb / 1024) };
    findings.push(freeKb >= needKb
      ? { status: 'ok', check: 'disk', message: t(lang, 'disk.ok', vars) }
      : { status: 'warning', check: 'disk', message: t(lang, 'disk.low', vars), fix: t(lang, 'disk.low.fix') });
  });

  // Deploy keys made by init carry an expiry date; one that is about to stop working is worth a warning.
  await guarded('key', async () => {
    for (const line of (await capture(deployKeysScript())).split('\n')) {
      const m = /expiry-time="(\d{4})(\d{2})(\d{2})[^"]*".* (mydevil-deploy \S+ \d{4}-\d{2}-\d{2})$/.exec(line.trim());
      if (!m) continue;
      const date = `${m[1]}-${m[2]}-${m[3]}`;
      const days = Math.ceil((Date.parse(`${date}T00:00:00Z`) - today.getTime()) / DAY);
      const vars = { name: m[4], date, days };
      findings.push(days < 0 ? { status: 'warning', check: 'key', message: t(lang, 'key.expired', vars), fix: t(lang, 'key.fix') }
        : days <= KEY_WARNING_DAYS ? { status: 'warning', check: 'key', message: t(lang, 'key.soon', vars), fix: t(lang, 'key.fix') }
          : { status: 'ok', check: 'key', message: t(lang, 'key.ok', vars) });
    }
  });

  // PHP can read a shared directory only after php_openbasedir lists it, which devil cannot show (M2-D11).
  const php = siteType ? siteType === 'php' : path.posix.basename(live) === PUBLIC_DIR.php;
  if (cfg.atomic && cfg.shared.length > 0 && php) {
    findings.push({ status: 'ok', check: 'shared', message: t(lang, 'shared.php', { dir: `${live}.shared` }) });
  }
  return findings;
}

/**
 * @param {Finding[]} findings
 * @returns {Record<Status, number>}
 */
function countFindings(findings) {
  /** @type {Record<Status, number>} */
  const n = { ok: 0, warning: 0, error: 0 };
  for (const f of findings) n[f.status]++;
  return n;
}

/**
 * The findings as text lines: a mark, the check, the message, and the fix on the next line.
 *
 * @param {Finding[]} findings
 * @param {Lang} lang
 * @returns {string}
 */
function formatFindings(findings, lang) {
  const mark = { ok: '[ OK ]', warning: '[WARN]', error: '[FAIL]' };
  const lines = findings.flatMap((f) => [
    // The message may quote the server (an error, a file name): one printable line, whatever it holds.
    `${mark[f.status]} ${f.check.padEnd(8)} ${f.code ? `${f.code}: ` : ''}${printable(f.message)}`,
    ...(f.fix ? [`${' '.repeat(16)}→ ${f.fix}`] : []),
  ]);
  return `${[...lines, '', t(lang, 'summary', countFindings(findings))].join('\n')}\n`;
}

export { offlineChecks, remoteChecks, hostingFinding, runtimeFinding, workflowFindings, countFindings, formatFindings, EOL_WARNING_DAYS };
