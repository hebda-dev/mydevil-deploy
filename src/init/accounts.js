// @ts-check
// The accounts init can offer (design: m11-accounts-plan.md, D18), found on this computer and only read: nothing
// leaves it and nothing is changed. Host blocks of ~/.ssh/config (with Include) whose server belongs to a known
// brand give login@alias; the config file gives the accounts it already uses; known_hosts gives the servers the
// user has connected to, without a login. Hashed known_hosts entries (HashKnownHosts yes) are matched against the
// public server names of the brands, the same HMAC-SHA1 that `ssh-keygen -F` computes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { brandOf, brands, serverNames } from '../brand.js';
import { validateSshHost, validateUsername } from '../validate.js';

/**
 * @typedef {{ username: string, host: string, hostname: string, brand?: string, from: 'config' | 'ssh_config' }} Account
 *   host: what the user types (an alias of ~/.ssh/config or the server); hostname: the server itself
 * @typedef {{ hostname: string, brand: string }} Server
 * @typedef {{ hostname?: string, user?: string }} HostFacts
 */

/** OpenSSH stops at this depth of Include too. */
const MAX_INCLUDE_DEPTH = 16;
/** A Host pattern that names one host: no wildcard, negation or token. */
const LITERAL_HOST = /^[A-Za-z0-9._-]+$/;

/**
 * The arguments of an ssh_config line: whitespace-separated, "double quotes" keep spaces.
 *
 * @param {string} s
 * @returns {string[]}
 */
function splitArgs(s) {
  return [...s.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

/**
 * The files of an Include argument: ~ expanded, relative to ~/.ssh, a * or ? in the last part matched in its
 * directory (sorted, as OpenSSH does).
 *
 * @param {string} arg
 * @param {string} home
 * @returns {string[]}
 */
function includeFiles(arg, home) {
  const abs = arg.startsWith('~/') ? path.join(home, arg.slice(2)) : path.isAbsolute(arg) ? arg : path.join(home, '.ssh', arg);
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  if (!/[*?]/.test(base)) return [abs];
  if (/[*?[]/.test(dir)) return []; // wildcards in directories: rare, left out
  const re = new RegExp(`^${base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => re.test(n)).sort().map((n) => path.join(dir, n));
}

/**
 * The aliases of ~/.ssh/config and what their own Host blocks say: HostName and User, the first value of each as
 * in ssh. Blocks with patterns (`Host *`, `!x`) and Match blocks are left out, so these are suggestions, not what ssh
 * would resolve in every case; init resolves the chosen one with ssh -G.
 *
 * @param {string} file
 * @param {string} home
 * @param {Map<string, HostFacts>} [hosts]
 * @param {number} [depth]
 * @param {Set<string>} [seen]
 * @returns {Map<string, HostFacts>}
 */
function parseSshConfig(file, home, hosts = new Map(), depth = 0, seen = new Set()) {
  if (depth > MAX_INCLUDE_DEPTH || seen.has(file)) return hosts;
  seen.add(file);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return hosts;
  }
  /** @type {string[]} the literal aliases of the current Host block; empty in Match blocks and before any Host */
  let current = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.*?)\s*$/.exec(raw);
    if (!m || raw.trimStart().startsWith('#')) continue;
    const key = m[1].toLowerCase();
    const args = splitArgs(m[2]);
    if (key === 'host') {
      // A block with a negated pattern is left out as a whole: it is not one plain alias.
      current = args.some((a) => a.startsWith('!')) ? [] : args.filter((a) => LITERAL_HOST.test(a)).map((a) => a.toLowerCase());
      for (const a of current) if (!hosts.has(a)) hosts.set(a, {});
    } else if (key === 'match') {
      current = [];
    } else if (key === 'include') {
      for (const arg of args) for (const f of includeFiles(arg, home)) parseSshConfig(f, home, hosts, depth + 1, seen);
    } else if ((key === 'hostname' || key === 'user') && args[0]) {
      for (const alias of current) {
        const facts = /** @type {HostFacts} */ (hosts.get(alias));
        const value = key === 'hostname' ? args[0].replace(/%h/g, alias).toLowerCase() : args[0];
        if (key === 'hostname' && facts.hostname === undefined && !value.includes('%')) facts.hostname = value;
        if (key === 'user' && facts.user === undefined && !value.includes('%')) facts.user = value;
      }
    }
  }
  return hosts;
}

/**
 * The servers of known brands in known_hosts files: plain names (also `[host]:port`) and hashed entries that match
 * a public server name.
 *
 * @param {string[]} files
 * @returns {string[]} host names, lowercase
 */
function knownServers(files) {
  const candidates = brands().flatMap(serverNames);
  /** @type {Set<string>} */
  const found = new Set();
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const first = line.trim().split(/\s+/)[0];
      if (!first || first.startsWith('#') || first.startsWith('@')) continue; // comments, @revoked, @cert-authority
      for (const name of first.split(',')) {
        const hashed = /^\|1\|([A-Za-z0-9+/=]+)\|([A-Za-z0-9+/=]+)$/.exec(name);
        if (hashed) {
          const salt = Buffer.from(hashed[1], 'base64');
          const hit = candidates.find((c) => !found.has(c) && crypto.createHmac('sha1', salt).update(c).digest('base64') === hashed[2]);
          if (hit) found.add(hit);
          continue;
        }
        const plain = name.replace(/^\[([^\]]+)\]:\d+$/, '$1').toLowerCase();
        if (!/[*?!]/.test(plain) && brandOf(plain)) found.add(plain);
      }
    }
  }
  return [...found];
}

/**
 * Accounts and servers init can offer, from the config file it updates, ~/.ssh/config and known_hosts.
 *
 * @param {{ home: string, existing?: Record<string, any> }} o
 * @returns {{ accounts: Account[], servers: Server[] }}
 */
function detectAccounts({ home, existing = {} }) {
  /** @type {Account[]} */
  const accounts = [];
  /** Only what init would accept as an answer, so nothing odd from these files reaches the terminal. @param {Account} a */
  const add = (a) => {
    try {
      validateUsername(a.username);
      validateSshHost(a.host, { allowAlias: true });
    } catch {
      return;
    }
    if (!accounts.some((b) => b.username === a.username && (b.host === a.host || b.hostname === a.hostname))) accounts.push(a);
  };
  for (const level of [existing, ...Object.values(existing.environments ?? {})]) {
    if (typeof level?.host === 'string' && typeof level?.username === 'string' && level.host && level.username) {
      add({ username: level.username, host: level.host, hostname: level.host.toLowerCase(), brand: brandOf(level.host)?.id, from: 'config' });
    }
  }
  /** @type {Set<string>} servers that are only an account's server here */
  const named = new Set();
  for (const [alias, facts] of parseSshConfig(path.join(home, '.ssh', 'config'), home)) {
    const hostname = facts.hostname ?? alias;
    const brand = brandOf(hostname);
    if (!brand) continue;
    if (facts.user) add({ username: facts.user, host: alias, hostname, brand: brand.id, from: 'ssh_config' });
    else named.add(hostname);
  }
  const order = brands().map((b) => b.id);
  const known = knownServers([path.join(home, '.ssh', 'known_hosts'), path.join(home, '.ssh', 'known_hosts2')]);
  const servers = [...new Set([...named, ...known])]
    .filter((h) => !accounts.some((a) => a.hostname === h))
    .map((h) => ({ hostname: h, brand: /** @type {string} */ (brandOf(h)?.id) }))
    .sort((a, b) => order.indexOf(a.brand) - order.indexOf(b.brand) || a.hostname.localeCompare(b.hostname, 'en', { numeric: true }));
  return { accounts, servers };
}

export { detectAccounts, parseSshConfig, knownServers };
