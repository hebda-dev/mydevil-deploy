// @ts-check
// The key ssh uses for a MyDevil account from this computer (design: m11-accounts-plan.md, PR 3). With several
// accounts on one server, or many keys in the agent, ssh offers the keys one by one and the server may end the login
// before it reaches the right one. init can pin a key to an account with a block in ~/.ssh/mydevil-deploy.conf:
//
//   Match host s1.mydevil.net user login
//     IdentityFile ~/.ssh/id_login
//     IdentitiesOnly yes
//
// and one `Include ~/.ssh/mydevil-deploy.conf` line at the top of ~/.ssh/config, keeping a copy of that file. The
// user's own entries are never changed; undoing it means removing the file and that line. Placed at the top, `Match
// host` sees the server name ssh was given, as the config file stores it (login@s1.mydevil.net); an alias of
// ~/.ssh/config keeps its own settings. (`Match final` would cover aliases too, but an OpenSSH that does not know it
// rejects the whole ~/.ssh/config.) Nothing here connects anywhere: ssh -G and ssh-add -L only read.
import fs from 'node:fs';
import path from 'node:path';
import { MddError } from '../errors.js';

const CONF = 'mydevil-deploy.conf';
const INCLUDE_LINE = `Include ~/.ssh/${CONF}`;
const BACKUP = 'config.before-mydevil-deploy';
const HEADER = [
  '# The key ssh uses for each account of MyDevil, SMALL.PL or hostUNO, written by mydevil-deploy init.',
  '# ~/.ssh/config includes this file from its first line; to undo, remove both.',
];
/** A key file name init offers and writes: nothing ssh_config would split, expand (%, ${}) or need quotes for. */
const SAFE_NAME = /^[A-Za-z0-9._@+-]+$/;
/** The same for an IdentityFile value with directories. */
const SAFE_IDENTITY = /^(?:~\/|\/)?[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/;
const KEY_TYPE = /^(?:ssh-(?:ed25519|rsa)|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)$/;
const BLOB = /^[A-Za-z0-9+/]+={0,2}$/;
const SERVER = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

/**
 * @typedef {(cmd: string, args: string[], opts?: { capture?: boolean, input?: string }) => Promise<string>} Run
 * @typedef {{ name: string, file: string, type: string, agent: boolean }} Key  file: the private key
 * @typedef {{ hostname: string, username: string, identity: string }} Pin  identity: the IdentityFile value
 * @typedef {{
 *   conf: { path: string, content: string, mode: 'new' | 'update' } | null,
 *   include: { path: string, content: string, backup: string } | null,
 * }} SshPlan
 *   A file that is a link (dotfiles) or not a plain file is left to the user: conf is null then, and so is include
 *   (also when ~/.ssh/config already includes the file). backup is '' when there was no ~/.ssh/config.
 */

/**
 * The keys of ~/.ssh: each `<name>.pub` with its private key `<name>` next to it, sorted by name. Certificates,
 * unknown key types and names ssh_config would need quotes for are left out.
 *
 * @param {string} home
 * @param {string[]} [agentBlobs] the keys the agent holds (base64), to mark them
 * @returns {Key[]}
 */
function listKeys(home, agentBlobs = []) {
  const dir = path.join(home, '.ssh');
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  /** @type {Key[]} */
  const keys = [];
  for (const pub of names.filter((n) => n.endsWith('.pub') && !n.endsWith('-cert.pub')).sort()) {
    const name = pub.slice(0, -'.pub'.length);
    const file = path.join(dir, name);
    if (!SAFE_NAME.test(name) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    let fields;
    try {
      fields = fs.readFileSync(path.join(dir, pub), 'utf8').split(/\r?\n/)[0].trim().split(/\s+/);
    } catch {
      continue;
    }
    if (!KEY_TYPE.test(fields[0] ?? '') || !BLOB.test(fields[1] ?? '')) continue;
    keys.push({ name, file, type: fields[0], agent: agentBlobs.includes(fields[1]) });
  }
  return keys;
}

/**
 * The keys the user's ssh-agent holds (base64 of each public key); none without an agent.
 *
 * @param {Run} run
 * @returns {Promise<string[]>}
 */
async function agentKeys(run) {
  let out;
  try {
    out = await run('ssh-add', ['-L'], { capture: true });
  } catch {
    return []; // no agent (exit 2), no keys (exit 1), no ssh-add
  }
  return out.split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => KEY_TYPE.test(f[0]) && BLOB.test(f[1] ?? '')).map((f) => f[1]);
}

/**
 * What ssh would use for login@host, from ssh -G (nothing connects): the server, and whether a key is pinned already
 * (IdentitiesOnly yes, from ~/.ssh/config or an earlier init).
 *
 * @param {{ host: string, username: string, run: Run }} o
 * @returns {Promise<{ hostname: string, pinned: boolean }>} hostname: '' when ssh gives an odd one
 */
async function accountSsh({ host, username, run }) {
  const out = await run('ssh', ['-G', '--', `${username}@${host}`], { capture: true });
  /** @param {string} k */
  const value = (k) => new RegExp(`^${k}\\s+(.*)$`, 'mi').exec(out)?.[1].trim() ?? '';
  const hostname = value('hostname').toLowerCase();
  return { hostname: SERVER.test(hostname) ? hostname : '', pinned: value('identitiesonly').toLowerCase() === 'yes' };
}

/**
 * A key as written in IdentityFile: ~/.ssh/<name> or ~/<path> inside the home directory, else the absolute path.
 *
 * @param {string} file the private key
 * @param {string} home
 * @returns {string}
 */
function identityOf(file, home) {
  const rel = path.relative(home, file);
  const value = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel.split(path.sep).join('/')}` : file;
  if (!SAFE_IDENTITY.test(value)) {
    throw new MddError('MDD-602', 'Use a key whose path has only letters, digits and . _ - @ + (no spaces), or rename it');
  }
  return value;
}

/**
 * The answer to the key question: a number from the list, a path to a private key, or nothing (ssh chooses).
 *
 * @param {string} v
 * @param {Key[]} keys
 * @param {string} home
 * @returns {string} the private key file, '' for none
 */
function keyArg(v, keys, home) {
  if (v === '') return '';
  if (/^\d+$/.test(v)) {
    const key = keys[Number(v) - 1];
    if (!key) throw new MddError('MDD-602', `Type a number from 1 to ${keys.length}, a path to a private key, or nothing`);
    return key.file;
  }
  if (v.endsWith('.pub')) throw new MddError('MDD-602', 'Give the private key, the file without .pub');
  const file = v.startsWith('~/') ? path.join(home, v.slice(2)) : path.resolve(v);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new MddError('MDD-602', `No such key file: ${file}`);
  identityOf(file, home);
  return file;
}

/**
 * The block that pins a key to an account.
 *
 * @param {Pin} pin
 * @returns {string[]}
 */
function matchBlock({ hostname, username, identity }) {
  if (!SERVER.test(hostname) || !/^[a-z_][a-z0-9_.-]{0,31}$/i.test(username) || !/^(?:~\/|\/)?\S+$/.test(identity)) {
    throw new MddError('MDD-902', 'Unexpected value in an ssh Match block');
  }
  return [`Match host ${hostname} user ${username}`, `  IdentityFile ${identity}`, '  IdentitiesOnly yes'];
}

/**
 * ~/.ssh/mydevil-deploy.conf with these blocks: an account's block is replaced where it is, a new one is added at the
 * end; anything else in the file stays.
 *
 * @param {string} current
 * @param {Pin[]} pins
 * @returns {string}
 */
function confText(current, pins) {
  const lines = current.trim() === '' ? [...HEADER] : current.replace(/\r?\n$/, '').split(/\r?\n/);
  /** @param {string} l */
  const norm = (l) => l.trim().split(/\s+/).join(' ').toLowerCase();
  for (const pin of pins) {
    const block = matchBlock(pin);
    const start = lines.findIndex((l) => norm(l) === norm(block[0]));
    if (start >= 0) {
      let end = start + 1;
      while (end < lines.length && /^\s+\S/.test(lines[end])) end++;
      lines.splice(start, end - start, ...block);
    } else {
      if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('');
      lines.push(...block);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Whether an ssh_config text already has an Include of ~/.ssh/mydevil-deploy.conf (written as init writes it, relative
 * to ~/.ssh, or as an absolute path).
 *
 * @param {string} text
 * @param {string} home
 * @returns {boolean}
 */
function includesConf(text, home) {
  const names = new Set([`~/.ssh/${CONF}`, CONF, path.join(home, '.ssh', CONF)]);
  return text.split(/\r?\n/).some((l) => {
    const m = /^\s*include(?:\s*=\s*|\s+)(.*)$/i.exec(l);
    return Boolean(m) && [...(m?.[1] ?? '').matchAll(/"([^"]*)"|(\S+)/g)].some((a) => names.has(a[1] ?? a[2]));
  });
}

/**
 * Whether ~/.ssh/config (also through a link) includes ~/.ssh/mydevil-deploy.conf.
 *
 * @param {string} home
 * @returns {boolean}
 */
function hasInclude(home) {
  try {
    return includesConf(fs.readFileSync(path.join(home, '.ssh', 'config'), 'utf8'), home);
  } catch {
    return false;
  }
}

/**
 * What writing these blocks changes in ~/.ssh; read only.
 *
 * @param {{ home: string, pins: Pin[] }} o
 * @returns {SshPlan}
 */
function sshPlan({ home, pins }) {
  const dir = path.join(home, '.ssh');
  /** @param {string} file @returns {string | null} '' when missing, null when not a plain file */
  const read = (file) => {
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st) return '';
    return st.isFile() ? fs.readFileSync(file, 'utf8') : null;
  };
  const confPath = path.join(dir, CONF);
  const configPath = path.join(dir, 'config');
  const conf = read(confPath);
  const config = read(configPath);
  const exists = fs.existsSync(configPath);
  let backup = '';
  if (exists) {
    backup = path.join(dir, BACKUP);
    for (let n = 2; fs.lstatSync(backup, { throwIfNoEntry: false }); n++) backup = path.join(dir, `${BACKUP}.${n}`);
  }
  const eol = config?.includes('\r\n') ? '\r\n' : '\n';
  return {
    conf: conf === null ? null : { path: confPath, content: confText(conf, pins), mode: fs.existsSync(confPath) ? 'update' : 'new' },
    include: config === null || includesConf(config, home) ? null : { path: configPath, content: `${INCLUDE_LINE}${eol}${config}`, backup },
  };
}

/**
 * Writes a file whole: a temporary file next to it, then a rename, so it is never half written.
 *
 * @param {string} file
 * @param {string} content
 * @param {number} mode
 */
function replaceFile(file, content, mode) {
  const tmp = `${file}.mydevil-deploy-${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode, flag: 'wx' });
    fs.chmodSync(tmp, mode); // the umask may have taken bits away
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Carries out an SshPlan: ~/.ssh (0700) if missing, mydevil-deploy.conf (0600), then a copy of ~/.ssh/config (0600) and
 * the config with the Include line, in its own mode.
 *
 * @param {SshPlan} plan
 */
function writeSsh({ conf, include }) {
  if (conf) {
    fs.mkdirSync(path.dirname(conf.path), { recursive: true, mode: 0o700 });
    replaceFile(conf.path, conf.content, 0o600);
  }
  if (include) {
    fs.mkdirSync(path.dirname(include.path), { recursive: true, mode: 0o700 });
    let mode = 0o600;
    if (include.backup) {
      mode = fs.statSync(include.path).mode & 0o777;
      fs.copyFileSync(include.path, include.backup, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(include.backup, 0o600);
    }
    replaceFile(include.path, include.content, mode);
  }
}

export { CONF, INCLUDE_LINE, listKeys, agentKeys, accountSsh, identityOf, keyArg, matchBlock, confText, includesConf, hasInclude, sshPlan, writeSsh };
