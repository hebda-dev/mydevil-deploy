// @ts-check
// `mydevil-deploy init` (design: m3-config-presets-plan.md §6): finds out what it can about the project (git
// platform, preset, build), asks only for the rest (account, environments and their websites, CI platform), then
// writes mydevil-deploy.json and a CI file for the platform. Nothing on the server is changed (that comes with the
// deploy key in a later step), and no secret is asked for or written. Without a terminal, or with --yes, it asks
// nothing: a missing answer is an error that names the flags, never a prompt that waits forever.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { validateDomain, validateSshHost, validateUsername } from './validate.js';
import { localSshOptions } from './ssh.js';
import { parseWwwList, findSite, defaultTarget } from './remote/devil.js';
import { appendAuthorizedKeyScript, sharedEnvScript, sharedEnvStateScript, homeScript } from './remote/init.js';
import { adoptionCheckScript } from './remote/guard.js';
import { assertSafeRemotePath, printable } from './remote/sh.js';
import { KEY_DAYS, sshConfig, knownHostLine, newDeployKey, authorizedKeyLine, keyComment } from './init/server.js';
import { storeSecret, secretTool, writeKeyFile } from './init/secrets.js';
import { MddError, detailOf } from './errors.js';
import { DEFAULT_CONFIG_FILE, readConfigFile } from './config.js';
import { PRESETS, presetId } from './presets/index.js';
import { detectProject, CI_PLATFORMS } from './init/detect.js';
import { detectAccounts } from './init/accounts.js';
import { NEW_ACCOUNT, linkArg, offersSignup, signupLinks } from './init/signup.js';
import { brandOf, brands } from './brand.js';
import { CONF, INCLUDE_LINE, accountSsh, agentKeys, hasInclude, identityOf, keyArg, listKeys, matchBlock, sshPlan, writeSsh } from './init/keys.js';
import { SHA_PLACEHOLDER, configObject, ciFiles, codeownersLines } from './init/files.js';
import { releaseRef } from './init/pins.js';
import { t } from './messages.js';

/**
 * Line-based prompter. Works on a terminal and on piped input: lines that arrive before the
 * question is asked are queued, not lost. Throws when the input ends before an answer.
 *
 * @param {NodeJS.ReadableStream & { isTTY?: boolean }} input
 * @param {NodeJS.WritableStream & { isTTY?: boolean }} output
 */
function createPrompter(input, output) {
  const rl = readline.createInterface({ input, output, terminal: Boolean(input.isTTY && output.isTTY) });
  /** @type {string[]} */
  const lines = [];
  /** @type {{ resolve: (line: string) => void, reject: (err: Error) => void } | null} */
  let waiting = null;
  let closed = false;
  rl.on('line', (line) => {
    if (waiting) {
      const w = waiting;
      waiting = null;
      w.resolve(line);
    } else lines.push(line);
  });
  let cancelled = false;
  // On a terminal readline catches Ctrl+C itself; without this the prompt would only pause.
  rl.on('SIGINT', () => {
    cancelled = true;
    output.write('\n');
    rl.close();
  });
  const endError = () => new MddError('MDD-601', cancelled ? 'Cancelled — nothing written' : 'Input ended before all questions were answered');
  rl.on('close', () => {
    closed = true;
    if (waiting) waiting.reject(endError());
  });

  /** @returns {Promise<string>} */
  function nextLine() {
    if (lines.length > 0) return Promise.resolve(/** @type {string} */ (lines.shift()));
    if (closed) return Promise.reject(endError());
    return new Promise((resolve, reject) => {
      waiting = { resolve, reject };
    });
  }

  const say = (text = '') => output.write(`${text}\n`);

  /**
   * Asks until `check(answer)` accepts it (it returns the value to keep or throws with the reason).
   * An empty answer means `def` (shown in brackets).
   *
   * @template T
   * @param {{ title: string, help: string[], def?: string, check: (v: string) => T }} q
   * @returns {Promise<T>}
   */
  async function ask({ title, help, def = '', check }) {
    say();
    say(title);
    for (const l of help) say(`  ${l}`);
    for (;;) {
      output.write(`> ${def !== '' ? `[${def}] ` : ''}`);
      const raw = (await nextLine()).trim();
      const answer = raw === '' ? def : raw;
      try {
        return check(answer);
      } catch (e) {
        say(`  ! ${detailOf(e)}`); // asked again: the code adds nothing here
      }
    }
  }

  /** @param {{ title: string, help: string[], def?: boolean }} q */
  async function yesNo({ title, help, def = false }) {
    return ask({
      title,
      help,
      def: def ? 'y' : 'n',
      check: (v) => {
        if (/^(y|yes|t|tak)$/i.test(v)) return true;
        if (/^(n|no|nie)$/i.test(v)) return false;
        throw new MddError('MDD-602', 'Answer y or n');
      },
    });
  }

  return { ask, yesNo, say, close: () => rl.close() };
}

const ENV_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * A preset as the user may name it: "laravel" (the newest version) or "laravel@1".
 *
 * @param {string} v
 * @returns {string}
 */
function presetArg(v) {
  const found = PRESETS.filter((p) => p.name === v || presetId(p) === v).sort((a, b) => b.version - a.version)[0];
  if (!found) throw new MddError('MDD-132', `Unknown preset: ${v}; presets: ${[...new Set(PRESETS.map((p) => p.name))].join(', ')}`);
  return presetId(found);
}

/**
 * "login@server" (or "login@alias"): the username and the host.
 *
 * @param {string} v
 * @returns {{ username: string, host: string }}
 */
function serverArg(v) {
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(v.trim());
  if (!m) throw new MddError('MDD-602', 'Write it as login@server, e.g. login@s1.mydevil.net');
  return { username: validateUsername(m[1]), host: validateSshHost(m[2], { allowAlias: true }) };
}

/**
 * --account <env>=login@server, each for one of the environments init sets up.
 *
 * @param {string[]} list
 * @param {string[]} envs
 * @returns {Record<string, { username: string, host: string }>}
 */
function accountFlags(list, envs) {
  /** @type {Record<string, { username: string, host: string }>} */
  const out = {};
  for (const v of list) {
    const m = /^([^=\s]+)=(.*)$/.exec(v.trim());
    if (!m) throw new MddError('MDD-602', `Write --account as <env>=login@server, e.g. production=login@s1.mydevil.net, not "${v}"`);
    if (!envs.includes(m[1])) throw new MddError('MDD-606', `--account names ${m[1]}, but init sets up ${envs.join(', ')} (name the environments with --env)`);
    if (out[m[1]]) throw new MddError('MDD-602', `--account ${m[1]}= is given twice`);
    out[m[1]] = serverArg(m[2]);
  }
  return out;
}

/** @param {string} v @returns {string[]} */
function envsArg(v) {
  const names = v.split(',').map((s) => s.trim()).filter(Boolean);
  if (names.length === 0) throw new MddError('MDD-602', 'Name at least one environment, e.g. production');
  for (const n of names) if (!ENV_RE.test(n)) throw new MddError('MDD-129', `Invalid environment name: "${n}" (lowercase letters, digits, - and _)`);
  return [...new Set(names)];
}

/** @param {string} v @returns {string} */
function ciArg(v) {
  if (!CI_PLATFORMS.includes(v)) throw new MddError('MDD-602', `CI platform must be one of ${CI_PLATFORMS.join(', ')}, not "${v}"`);
  return v;
}

/**
 * @typedef {{
 *   preset?: string, host?: string, username?: string, account?: string[], domain?: string, env?: string, ci?: string,
 *   noServer?: boolean, noDeployKey?: boolean, noOpenbasedir?: boolean, keyFile?: string,
 * }} InitFlags
 * @typedef {(cmd: string, args: string[], opts?: { capture?: boolean, input?: string }) => Promise<string>} Run
 * @typedef {{ hostname: string, port: string, knownLine: string, sites: import('./remote/devil.js').Site[],
 *   capture: (cmd: string, input?: string) => Promise<string> }} Remote
 * @typedef {{ username: string, host: string }} Account
 * @typedef {{ name: string, domain: string, account: Account, remote: Remote | null }} Env
 */

/**
 * The read-only look at the server: the host and port ssh uses, the host key the user already trusts, a test
 * connection with the user's own ssh setup (with only the key chosen for the account, if any), and the websites of the
 * account.
 *
 * @param {{ host: string, username: string, identityFile?: string, run: Run, say: (s?: string) => void, lang: import('./messages.js').Lang }} o
 * @returns {Promise<Remote>}
 */
async function readServer({ host, username, identityFile = '', run, say, lang }) {
  const conf = await sshConfig(host, run);
  const knownLine = await knownHostLine(conf, run);
  if (!knownLine) throw new MddError('MDD-604', `${conf.hostname} is not in your known_hosts`);
  const brand = brandOf(conf.hostname);
  say(brand ? t(lang, 'init.server.reading.brand', { host: conf.hostname, brand: brand.name }) : t(lang, 'init.server.reading', { host: conf.hostname }));
  say(t(lang, 'init.server.known', { host: conf.hostname, type: knownLine.split(' ')[1] }));
  const sshArgs = [...localSshOptions({ port: Number(conf.port), identityFile }), '-T', '--', `${username}@${host}`];
  /** @param {string} cmd @param {string} [input] */
  const capture = (cmd, input) => run('ssh', [...sshArgs, cmd], { capture: true, input });
  const sites = parseWwwList(await capture('devil www list'));
  say(t(lang, 'init.server.sites', { list: sites.map((x) => `${x.domain} (${x.type})`).join(', ') || '-' }));
  return { hostname: conf.hostname, port: conf.port, knownLine, sites, capture };
}

/**
 * Runs init. `interactive`: ask questions (a terminal, and no --yes). `validate(file, env)` must throw when the
 * CLI would reject the settings of that environment of the file. `run` runs local programs (ssh, ssh-keygen); with
 * it and without --no-server, init reads the server and offers the server changes. `doctor(file, env)` returns the
 * text of mydevil-deploy doctor. `home` holds the ~/.ssh whose accounts and keys are offered in the questions, and where
 * a chosen key is pinned. `env` gives CI and MYDEVIL_DEPLOY_NO_REFERRAL; `open(url)` opens a link of the new-account
 * offer in the browser (without it the links are only shown). Returns the paths it wrote in the project (none in a dry
 * run).
 *
 * @param {{
 *   input: NodeJS.ReadableStream, output: NodeJS.WritableStream, cwd: string, file: string, force: boolean,
 *   interactive: boolean, dryRun: boolean, flags: InitFlags, lang: import('./messages.js').Lang, version: string,
 *   validate: (file: string, env: string) => void, run?: Run,
 *   doctor?: (file: string, env: string, opts?: { workflows?: boolean }) => Promise<string>,
 *   today?: Date, home?: string, env?: NodeJS.ProcessEnv, open?: import('./init/signup.js').Opener,
 * }} opts
 * @returns {Promise<string[]>}
 */
async function runInit({ input, output, cwd, file, force, interactive, dryRun, flags, lang, version, validate, run, doctor, today = new Date(), home = os.homedir(), env: processEnv = process.env, open }) {
  const p = createPrompter(input, output);
  const say = p.say;
  try {
    const out = path.resolve(cwd, file);
    if (!fs.statSync(path.dirname(out), { throwIfNoEntry: false })?.isDirectory()) {
      throw new MddError('MDD-120', `Directory for the config file does not exist: ${path.dirname(out)}`);
    }
    const rel = path.relative(cwd, out) || out;
    const update = fs.existsSync(out) && !force;
    /** @type {Record<string, any>} */
    const existing = update ? readConfigFile(out) : {};
    const detected = detectProject(cwd);
    const useServer = Boolean(run) && !flags.noServer;

    say(t(lang, 'init.intro'));
    const facts = [
      detected.platform !== 'none' ? `git ${detected.platform}` : '',
      detected.presets.length ? `preset ${detected.presets.join(' / ')}` : '',
      detected.build ? `${detected.packageManager} run build → ${detected.buildDir}/` : '',
      update ? rel : '',
    ].filter(Boolean);
    say(t(lang, 'init.detected', { what: facts.join(', ') || t(lang, 'init.detected.none') }));
    if (interactive) say(t(lang, 'init.enter'));

    // Defaults: flags, then the existing file, then what was detected.
    const existingEnvs = Object.keys(existing.environments ?? {});
    const firstEnv = flags.env?.split(',')[0]?.trim() || existingEnvs[0] || 'production';
    const defaults = {
      preset: flags.preset ? presetArg(flags.preset) : existing.preset || (detected.presets.length === 1 ? detected.presets[0] : ''),
      envs: flags.env || (existingEnvs.length ? existingEnvs.join(', ') : 'production'),
      ci: flags.ci ? ciArg(flags.ci) : detected.ci,
    };
    // --domain: one per environment, comma-separated in the order of --env.
    const flagDomains = (flags.domain ?? '').split(',').map((d) => d.trim());
    const flagEnvs = flags.env ? flags.env.split(',').map((e) => e.trim()) : [firstEnv];
    const domainOf = (/** @type {string} */ env) => flagDomains[flagEnvs.indexOf(env)] || existing.environments?.[env]?.domain || '';

    // 1. The preset and the environments.
    let preset;
    /** @type {string[]} */
    let names;
    if (interactive) {
      const presetList = [...new Set(PRESETS.map((x) => x.name))].join(', ');
      preset = await p.ask({ title: t(lang, 'init.q.preset'), help: [t(lang, 'init.q.preset.help', { list: presetList })], def: defaults.preset, check: presetArg });
      names = await p.ask({ title: t(lang, 'init.q.envs'), help: [t(lang, 'init.q.envs.help', { branch: detected.branch })], def: defaults.envs, check: envsArg });
    } else {
      preset = defaults.preset;
      names = envsArg(defaults.envs);
    }
    const presetData = /** @type {any} */ (PRESETS.find((x) => presetId(x) === preset));

    // The account of each environment: --account <env>=…, then --host and --username, then the existing file (the
    // environment's own, or the file's).
    const flagAccounts = accountFlags(flags.account ?? [], names);
    /** @param {string} env @returns {Account} */
    const accountOf = (env) => {
      const own = existing.environments?.[env] ?? {};
      return flagAccounts[env] ?? {
        host: flags.host ? validateSshHost(flags.host, { allowAlias: true }) : own.host ?? existing.host ?? '',
        username: flags.username ? validateUsername(flags.username) : own.username ?? existing.username ?? '',
      };
    };
    if (!interactive) {
      const accounts = names.map(accountOf);
      const missing = [
        !preset && `--preset (${detected.presets.length > 1 ? `detected several: ${detected.presets.join(', ')}` : 'nothing detected'})`,
        accounts.some((a) => !a.host) && '--host',
        accounts.some((a) => !a.username) && '--username',
        names.some((e) => !domainOf(e)) && '--domain',
      ].filter(Boolean);
      if (missing.length > 0) throw new MddError('MDD-603', `init without questions needs: ${missing.join(', ')}`);
    }

    // 2. Per environment: the account, its key, its server (read only, once per account) and the website.
    /** @type {Map<string, string>} the private key chosen for each account; '' leaves the choice to ssh */
    const chosenKeys = new Map();
    /** @type {import('./init/keys.js').Pin[]} keys to pin in ~/.ssh/mydevil-deploy.conf, after the last yes */
    const pins = [];
    /** @type {import('./init/keys.js').Pin[]} blocks the next steps give to add by hand */
    const manualPins = [];
    /** @type {Map<string, Promise<Remote>>} */
    const remotes = new Map();
    /** @param {Account} a @returns {Promise<Remote | null>} */
    const remoteOf = async (a) => {
      if (!useServer) return null;
      const key = `${a.username}@${a.host}`;
      if (!remotes.has(key)) {
        remotes.set(key, readServer({ host: a.host, username: a.username, identityFile: chosenKeys.get(key), run: /** @type {Run} */ (run), say, lang }));
      }
      return /** @type {Promise<Remote>} */ (remotes.get(key));
    };
    /** A domain must be a website of the account, of the preset's type. @param {Remote | null} remote */
    const checkDomain = (remote) => (/** @type {string} */ v) => {
      const domain = validateDomain(v);
      if (!remote) return domain;
      const site = findSite(remote.sites, domain);
      if (site.type !== presetData.site_type) {
        throw new MddError('MDD-410', `${domain} is a "${site.type}" website, but preset ${preset} is made for "${presetData.site_type}" websites`);
      }
      return domain;
    };

    // 3. Environments: the account and the website of each; then the CI platform.
    /** @type {Env[]} */
    const envs = [];
    let ci;
    if (interactive) {
      // Accounts found on this computer can be chosen by number.
      const found = detectAccounts({ home, existing });
      const accountHelp = [
        t(lang, 'init.q.server.help'),
        ...(found.accounts.length ? [t(lang, 'init.q.account.found', {
          list: found.accounts.map((a, i) => `${i + 1}) ${a.username}@${a.host}${a.hostname !== a.host.toLowerCase() ? ` (${a.hostname})` : ''}`).join(', '),
        })] : []),
        ...(found.servers.length ? [t(lang, 'init.q.account.servers', { list: found.servers.map((x) => x.hostname).join(', ') })] : []),
      ];
      /** @param {string} v @returns {Account} */
      const checkAccount = (v) => {
        const a = /^\d+$/.test(v) ? found.accounts[Number(v) - 1] : undefined;
        return a ? { username: a.username, host: a.host } : serverArg(v);
      };
      // Nothing on this computer points at an account: the account question also offers to create one (M12, D19),
      // until the first account is given.
      const signup = offersSignup({
        interactive, env: processEnv, found, given: names.some((n) => { const a = accountOf(n); return Boolean(a.host || a.username); }),
      });
      // Where an account is created; the tool only shows the links and, after a number, opens one.
      const newAccount = async () => {
        const links = signupLinks({ env: processEnv });
        say();
        say(t(lang, 'init.signup.intro'));
        links.forEach((l, i) => {
          const several = links.filter((x) => x.brand.id === l.brand.id).length > 1;
          if (links.findIndex((x) => x.brand.id === l.brand.id) === i) say(`  ${l.brand.name}: ${l.brand.about[lang]}`);
          say(`    ${i + 1}) ${several ? `${t(lang, l.referral ? 'init.signup.with_code' : 'init.signup.without_code')} ` : ''}${l.url}`);
          if (l.referral) say(`       ${t(lang, 'init.signup.referral', { brand: l.brand.name, code: /** @type {string} */ (l.brand.referral_code) })}`);
        });
        if (open) {
          const n = await p.ask({ title: t(lang, 'init.q.open'), help: [t(lang, 'init.q.open.help')], check: (v) => linkArg(v, links.length) });
          if (n > 0 && !(await open(links[n - 1].url))) say(`  ! ${t(lang, 'init.signup.open_failed')}`);
        }
        say();
        say(t(lang, 'init.signup.next'));
        for (const line of [
          t(lang, 'init.signup.next.login'),
          t(lang, 'init.signup.next.key'),
          t(lang, 'init.signup.next.fingerprint', { list: brands().map((b) => `${b.name} ${b.fingerprints}`).join(', ') }),
          t(lang, 'init.signup.next.then'),
        ]) say(`  - ${line}`);
      };
      /** @type {{ username: string, hostname: string }[]} the accounts chosen so far, on their servers */
      const chosen = [];
      // Which key ssh uses for an account: asked when ssh may offer the wrong keys first (another account on the
      // server, or several keys in the agent) and nothing pins one yet. Once per account; the read uses the key.
      /** @param {Account} a */
      const chooseKey = async (a) => {
        const id = `${a.username}@${a.host}`;
        if (!run || chosenKeys.has(id)) return;
        chosenKeys.set(id, '');
        let ssh;
        try {
          ssh = await accountSsh({ host: a.host, username: a.username, run });
        } catch {
          return; // ssh -G failed: the read says why
        }
        const others = [...found.accounts, ...chosen].filter((x) => x.hostname === ssh.hostname && x.username !== a.username);
        chosen.push({ username: a.username, hostname: ssh.hostname });
        if (ssh.pinned || !ssh.hostname) return;
        const agent = await agentKeys(run);
        const reason = others.length > 0
          ? t(lang, 'init.q.key.server', { server: ssh.hostname, accounts: [...new Set(others.map((x) => x.username))].join(', ') })
          : agent.length > 1 ? t(lang, 'init.q.key.agent', { count: agent.length }) : '';
        const keys = reason ? listKeys(home, agent) : [];
        if (keys.length === 0) return;
        const file = await p.ask({
          title: t(lang, 'init.q.key', { account: `${a.username}@${ssh.hostname}` }),
          help: [
            reason,
            t(lang, 'init.q.key.list', { list: keys.map((k, i) => `${i + 1}) ${k.name} (${k.type.replace(/^ssh-/, '')}${k.agent ? t(lang, 'init.q.key.in_agent') : ''})`).join(', ') }),
            t(lang, 'init.q.key.help'),
          ],
          check: (v) => keyArg(v, keys, home),
        });
        if (!file) return;
        chosenKeys.set(id, file);
        const pin = { hostname: ssh.hostname, username: a.username, identity: identityOf(file, home) };
        const write = dryRun || await p.yesNo({
          title: t(lang, 'init.q.key.write'),
          help: [...matchBlock(pin).map((l) => `  ${l}`), t(lang, 'init.q.key.write.help', { conf: `~/.ssh/${CONF}`, include: INCLUDE_LINE })],
          def: true,
        });
        (write ? pins : manualPins).push(pin);
      };
      /** @type {Account | undefined} */
      let previous;
      for (const name of names) {
        // The default: this environment's account from the flags or the file, else the one of the environment before,
        // else the only account found.
        const known = accountOf(name);
        const only = found.accounts.length === 1 ? found.accounts[0] : undefined;
        const def = known.host && known.username ? known : previous ?? only;
        const offer = signup && !previous;
        /** @type {Account | null} */
        let account = null;
        while (!account) {
          account = await p.ask({
            title: t(lang, 'init.q.account', { env: name }),
            help: offer ? [...accountHelp, t(lang, 'init.q.account.new', { brands: brands().map((b) => b.name).join(', ') })] : accountHelp,
            def: def ? `${def.username}@${def.host}` : '',
            check: (v) => (offer && NEW_ACCOUNT.test(v) ? null : checkAccount(v)),
          });
          if (!account) await newAccount();
        }
        await chooseKey(account);
        const remote = await remoteOf(account);
        const domain = await p.ask({ title: t(lang, 'init.q.domain', { env: name }), help: [t(lang, 'init.q.domain.help')], def: domainOf(name), check: checkDomain(remote) });
        envs.push({ name, domain, account, remote });
        previous = account;
      }
      ci = await p.ask({ title: t(lang, 'init.q.ci'), help: [t(lang, 'init.q.ci.help')], def: defaults.ci, check: ciArg });
    } else {
      for (const name of names) {
        const account = accountOf(name);
        const remote = await remoteOf(account);
        envs.push({ name, domain: checkDomain(remote)(domainOf(name)), account, remote });
      }
      ci = defaults.ci;
      // Nothing is asked and ~/.ssh is not changed: accounts of these environments that share a server get the block
      // to add by hand, unless ssh pins a key for them already.
      const server = (/** @type {Env} */ e) => (e.remote?.hostname ?? e.account.host).toLowerCase();
      const accounts = [...new Map(envs.map((e) => [`${e.account.username}@${server(e)}`, e])).values()];
      for (const e of accounts) {
        if (!accounts.some((o) => server(o) === server(e) && o.account.username !== e.account.username)) continue;
        if (run && (await accountSsh({ host: e.account.host, username: e.account.username, run }).catch(() => null))?.pinned) continue;
        manualPins.push({ hostname: server(e), username: e.account.username, identity: `~/.ssh/${t(lang, 'init.key.placeholder')}` });
      }
    }
    if (flags.keyFile && envs.length > 1) throw new MddError('MDD-602', '--key-file works with one environment; run init once per environment');

    // static@1 uploads dist/; a build that writes elsewhere sets the source.
    const source = preset.startsWith('static@') && detected.buildDir && detected.buildDir !== 'dist' ? detected.buildDir : undefined;
    const config = configObject({
      preset, source, existing,
      // The file keeps the server itself, not a ~/.ssh/config alias, so CI connects without that file.
      envs: envs.map((e) => ({
        name: e.name, domain: e.domain, username: e.account.username,
        host: e.remote && e.remote.hostname !== e.account.host ? e.remote.hostname : e.account.host, knownHosts: e.remote?.knownLine,
      })),
    });
    const configText = `${JSON.stringify(config, null, 2)}\n`;
    checkConfig(configText, envs, validate);

    const { commit } = releaseRef(version);
    const ciList = ciFiles(ci, { envs, branch: detected.branch, packageManager: detected.packageManager || 'npm', lockfile: detected.lockfile, build: detected.build, buildDir: detected.buildDir, version, commit });
    /** @type {{ path: string, content: string, mode: 'new' | 'update' | 'keep' | 'append' }[]} */
    const plan = [{ path: rel, content: configText, mode: update ? 'update' : 'new' }];
    for (const f of ciList) plan.push({ ...f, mode: fs.existsSync(path.join(cwd, f.path)) && !force ? 'keep' : 'new' });
    const owners = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'].find((f) => fs.existsSync(path.join(cwd, f)));
    if (owners) {
      const add = codeownersLines(fs.readFileSync(path.join(cwd, owners), 'utf8'), [rel, ...ciList.map((f) => f.path)]);
      if (add) plan.push({ path: owners, content: `${add}\n`, mode: 'append' });
    }

    // 4. The changes on the server, each shown before it is made.
    /** @type {{ label: string, apply: () => Promise<string> }[]} */
    const changes = [];
    /** @type {Record<string, string>} where each environment's key went */
    const stored = {};
    /** @type {{ env: string, target: string, entries: string }[]} targets the first atomic deployment would refuse (MDD-407) */
    const adopt = [];
    /** @type {{ domain: string, command: string }[]} php_openbasedir left to the user (--no-openbasedir or a no) */
    const openbasedir = [];
    let keyNote = '';
    if (useServer) {
      const expires = new Date(today.getTime() + KEY_DAYS * 24 * 60 * 60 * 1000);
      const tool = flags.keyFile ? '' : secretTool(ci);
      if (!flags.noDeployKey && (tool || flags.keyFile)) {
        for (const env of envs) {
          const remote = /** @type {Remote} */ (env.remote);
          const where = flags.keyFile ? t(lang, 'init.where.file', { file: flags.keyFile }) : ci === 'github' ? `GitHub (${env.name})` : `GitLab (${env.name})`;
          changes.push({
            label: t(lang, 'init.change.key', { env: env.name, account: `${env.account.username}@${remote.hostname}`, date: expires.toISOString().slice(0, 10), where }),
            apply: async () => {
              const key = await newDeployKey({ comment: keyComment(cwd, today), run: /** @type {Run} */ (run) });
              try {
                // The secret first: a key the server accepts but no CI has would only be a risk.
                stored[env.name] = flags.keyFile
                  ? (writeKeyFile(path.resolve(cwd, flags.keyFile), key.privateKey), flags.keyFile)
                  : await storeSecret({ ci, env: env.name, privateKey: key.privateKey, cwd });
                const answer = await remote.capture(appendAuthorizedKeyScript(), `${authorizedKeyLine(key.publicKey, expires)}\n`);
                return `${answer.trim() === 'EXISTS' ? 'kept' : 'added'}: deploy key of ${env.name}`;
              } finally {
                key.cleanup();
              }
            },
          });
        }
      } else if (!flags.noDeployKey) {
        keyNote = t(lang, 'init.key.none', {
          reason: ci === 'github' || ci === 'gitlab' ? t(lang, 'init.key.no_tool', { tool: ci === 'github' ? 'gh' : 'glab' }) : t(lang, 'init.key.no_cli', { platform: ci }),
        });
      }
      for (const env of envs) {
        const remote = /** @type {Remote} */ (env.remote);
        const site = findSite(remote.sites, env.domain);
        const live = defaultTarget(site).replace(/\/+$/, '');
        const shared = /** @type {readonly string[]} */ (presetData.settings.shared ?? []);
        // A new MyDevil website holds the panel's default page, so the first atomic deployment would stop with
        // MDD-407: say how to adopt it once, before that deployment fails in CI.
        const strategy = existing.environments?.[env.name]?.strategy ?? existing.strategy ?? presetData.settings.strategy ?? 'atomic';
        if (strategy === 'atomic') {
          const [state, ...entries] = (await remote.capture(adoptionCheckScript({ live }))).trim().split('\n');
          if (state === 'UNMANAGED') {
            adopt.push({ env: env.name, target: live, entries: entries.slice(0, 5).map(printable).join(', ') + (entries.length > 5 ? ', …' : '') });
          }
        }
        // Only a missing .env is created; an existing one is the user's and stays as it is.
        if (shared.includes('.env') && (await remote.capture(sharedEnvStateScript({ live }))).trim() !== 'EXISTS') {
          changes.push({
            label: t(lang, 'init.change.env', { file: `${live}.shared/.env`, env: env.name }),
            apply: async () => `${(await remote.capture(sharedEnvScript({ live }))).trim().toLowerCase()}: ${live}.shared/.env`,
          });
        }
        if (shared.length > 0 && site.type === 'php') {
          const home = (await remote.capture(homeScript())).trim();
          assertSafeRemotePath(home);
          const abs = live.startsWith('/') ? live : `${home}/${live}`;
          const value = `${abs}:${abs}.shared`;
          assertSafeRemotePath(abs);
          const command = `devil www options ${env.domain} php_openbasedir ${value}`;
          // devil can set php_openbasedir but not show it, so the new value replaces directories the user may
          // have added: in a terminal ask for this change on its own; --no-openbasedir leaves it to the user.
          const set = !flags.noOpenbasedir && (!interactive || dryRun || await p.yesNo({
            title: t(lang, 'init.q.openbasedir', { domain: env.domain, value }),
            help: [t(lang, 'init.q.openbasedir.help', { domain: env.domain })],
            def: true,
          }));
          if (set) {
            changes.push({
              label: t(lang, 'init.change.openbasedir', { domain: env.domain, value }),
              apply: async () => `${(await remote.capture(command)).trim().split('\n')[0]}`,
            });
          } else {
            openbasedir.push({ domain: env.domain, command });
          }
        }
      }
    }

    // ~/.ssh: the keys pinned to accounts, written with the other files after the last yes.
    const sshFound = pins.length > 0 ? sshPlan({ home, pins }) : null;
    // mydevil-deploy.conf is a link (or not a file): all of it is left to the user, the Include line too.
    const ssh = sshFound?.conf ? sshFound : null;
    if (sshFound && !ssh) manualPins.push(...pins);
    /** @param {string} f */
    const tilde = (f) => `~/${path.relative(home, f).split(path.sep).join('/')}`;
    const sshFiles = [
      ...(ssh?.conf ? [t(lang, /** @type {any} */ (`init.file.${ssh.conf.mode}`), { file: `~/.ssh/${CONF}` })] : []),
      ...(ssh?.include ? [ssh.include.backup
        ? t(lang, 'init.file.include', { line: INCLUDE_LINE, backup: tilde(ssh.include.backup) })
        : t(lang, 'init.file.include.new', { line: INCLUDE_LINE })] : []),
    ];

    say();
    say(t(lang, 'init.files'));
    for (const f of plan) say(t(lang, /** @type {any} */ (`init.file.${f.mode}`), { file: f.path }));
    for (const line of sshFiles) say(line);
    if (changes.length > 0) {
      say(t(lang, 'init.changes'));
      for (const c of changes) say(c.label);
    }
    if (keyNote) say(`! ${keyNote}`);
    if (dryRun) {
      for (const f of plan.filter((x) => x.mode !== 'keep')) {
        say();
        say(`--- ${f.path}`);
        say(f.content.trimEnd());
      }
      if (ssh?.conf) {
        say();
        say(`--- ~/.ssh/${CONF}`);
        say(ssh.conf.content.trimEnd());
      }
      if (ssh?.include) {
        say();
        say(`--- ~/.ssh/config (${t(lang, 'init.dry_run.include')})`);
        say(INCLUDE_LINE);
      }
      say();
      say(t(lang, 'init.dry_run'));
      return [];
    }
    if (interactive && !(await p.yesNo({ title: t(lang, changes.length ? 'init.q.apply' : 'init.q.write'), help: [], def: true }))) {
      throw new MddError('MDD-601', 'Nothing written');
    }

    const written = [];
    for (const f of plan) {
      if (f.mode === 'keep') continue;
      const target = path.join(cwd, f.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (f.mode === 'append') {
        const current = fs.readFileSync(target, 'utf8');
        fs.appendFileSync(target, `${current.endsWith('\n') || current === '' ? '' : '\n'}${f.content}`);
      } else {
        fs.writeFileSync(target, f.content, { flag: f.mode === 'new' && !force ? 'wx' : 'w' });
      }
      written.push(f.path);
    }
    let pinned = false;
    if (ssh) {
      try {
        writeSsh(ssh);
        pinned = true;
      } catch (err) {
        say(`! ${t(lang, 'init.ssh.failed', { error: detailOf(err) })}`);
        manualPins.push(...pins);
      }
    }
    // The blocks work only with the Include line: when init did not add it (a link, a failure, blocks left to the user).
    const includeByHand = (pinned || manualPins.length > 0) && !hasInclude(home);
    let failed = 0;
    if (changes.length > 0) say();
    for (const c of changes) {
      try {
        say(t(lang, 'init.done', { what: await c.apply() }));
      } catch (err) {
        failed++;
        say(t(lang, 'init.failed', { what: c.label.trim(), error: detailOf(err) }));
      }
    }

    say();
    if (!commit && ciList.length > 0) say(`! ${t(lang, 'init.no_commit', { placeholder: SHA_PLACEHOLDER })}`);
    for (const f of ciList) if (ci === 'forgejo' || ci === 'bitbucket') say(`! ${t(lang, 'init.unverified', { file: f.path })}`);
    const env = envs[0].name;
    const steps = [
      ...envs.filter((e) => !e.remote).map((e) => t(lang, 'init.next.known_hosts', { file: rel, host: e.account.host })),
      ...envs.map((e) => (stored[e.name]
        ? flags.keyFile ? t(lang, 'init.next.keyfile', { file: flags.keyFile }) : t(lang, 'init.next.secret.done', { env: e.name, where: stored[e.name] })
        : t(lang, /** @type {any} */ (`init.next.secret.${ci}`), { env: e.name, file: rel }))),
      ...(doctor && envs[0].remote ? [] : [t(lang, 'init.next.doctor', { file: rel, env })]),
      ...adopt.map((a) => t(lang, 'init.next.adopt', { env: a.env, target: a.target, entries: a.entries, file: rel })),
      ...openbasedir.map((o) => t(lang, 'init.next.openbasedir', o)),
      ...(manualPins.length > 0 ? [t(lang, 'init.next.pin', {
        conf: `~/.ssh/${CONF}`, blocks: manualPins.flatMap((x) => matchBlock(x)).map((l) => `\n       ${l}`).join(''),
      })] : []),
      ...(includeByHand ? [t(lang, 'init.next.include', { line: INCLUDE_LINE })] : []),
      ...(written.length ? [t(lang, 'init.next.commit', { files: written.join(' ') })] : []),
    ];
    if (doctor && envs[0].remote) {
      // Every environment, each over its own account; the CI files only once.
      say(t(lang, 'init.doctor'));
      for (const [i, e] of envs.entries()) {
        if (envs.length > 1) say(t(lang, 'checks.env', { env: e.name }));
        say((await doctor(out, e.name, { workflows: i === 0 })).trimEnd());
        say();
      }
    }
    say(t(lang, 'init.next'));
    [...new Set(steps)].forEach((s, i) => say(`  ${i + 1}. ${s}`));
    if (failed > 0) throw new MddError('MDD-605', `${failed} server change(s) failed; the files were written`);
    return written;
  } finally {
    p.close();
  }
}

/**
 * The CLI must accept every environment of the file it writes: checked on a temporary copy.
 *
 * @param {string} text
 * @param {{ name: string }[]} envs
 * @param {(file: string, env: string) => void} validate
 */
function checkConfig(text, envs, validate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mydevil-deploy-init-'));
  try {
    const file = path.join(dir, DEFAULT_CONFIG_FILE);
    fs.writeFileSync(file, text, { mode: 0o600 });
    for (const e of envs) {
      try {
        validate(file, e.name);
      } catch (err) {
        throw new MddError(err instanceof MddError ? /** @type {any} */ (err).code : 'MDD-601', `The answers do not form a valid configuration (${e.name}): ${detailOf(err)}`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export { runInit, presetArg, serverArg, envsArg };
