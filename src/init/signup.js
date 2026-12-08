// @ts-check
// A new account from init (design: m12-new-account-plan.md, D19 and D23.6). Offered only in a terminal, outside CI,
// when nothing on this computer points at an account. The tool only shows where an account is created: that happens
// in the browser, on the brand's website, and the tool fills in and sends nothing there, makes no network request
// and counts nothing. A referral link is shown only where the brand has a program, always next to the same page
// without it and with who gets what; MYDEVIL_DEPLOY_NO_REFERRAL=1 leaves it out. The browser opens only after the
// user types a link's number, with a link from the brand registry, never text from elsewhere.
import { spawn } from 'node:child_process';
import { brands } from '../brand.js';
import { MddError } from '../errors.js';

/** The answer to the account question that asks to create an account. */
const NEW_ACCOUNT = /^(new|nowe)$/i;

/** A link that may reach a browser opener: https, a plain host and path, nothing a shell or cmd.exe reads. */
const SAFE_URL = /^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9/._~#-]*$/;

/** Variables a browser started from here does not get: secrets a shell may hold while init runs. */
const SECRET_ENV = /^MYDEVIL_|TOKEN|SECRET|PASSW|CREDENTIAL|KEY/i;

/**
 * @typedef {{ brand: import('../brand.js').Brand, url: string, referral: boolean }} Link
 * @typedef {(url: string) => Promise<boolean>} Opener opens a link in the browser; false when none could start
 */

/**
 * Whether an environment variable is set to something other than off.
 *
 * @param {string | undefined} v
 * @returns {boolean}
 */
function isSet(v) {
  return v !== undefined && v !== '' && !/^(0|false|no)$/i.test(v);
}

/**
 * Whether init offers to create an account: in a terminal, not in CI (`CI`), and only when no account or server was
 * found on this computer and none was given (flags, the config file). Detection may miss an account, so the offer
 * is one neutral line next to the account question.
 *
 * @param {{ interactive: boolean, env: NodeJS.ProcessEnv, found: { accounts: unknown[], servers: unknown[] }, given: boolean }} o
 * @returns {boolean}
 */
function offersSignup({ interactive, env, found, given }) {
  return interactive && !isSet(env.CI) && !given && found.accounts.length === 0 && found.servers.length === 0;
}

/**
 * A link of the brand registry, checked before it is shown or opened.
 *
 * @param {string} url
 * @returns {string}
 */
function safeUrl(url) {
  if (!SAFE_URL.test(url)) throw new MddError('MDD-902', `Unexpected link in the brand registry: ${url}`);
  return url;
}

/**
 * The links to show, numbered in this order: per brand, the referral link where the brand has a program and the user
 * has not turned it off (MYDEVIL_DEPLOY_NO_REFERRAL), then the same brand's page without a code. A referral link is
 * never the only link of its brand.
 *
 * @param {{ env: NodeJS.ProcessEnv }} o
 * @returns {Link[]}
 */
function signupLinks({ env }) {
  const noReferral = isSet(env.MYDEVIL_DEPLOY_NO_REFERRAL);
  /** @type {Link[]} */
  const links = [];
  for (const brand of brands()) {
    if (brand.referral && brand.referral_code && !noReferral) links.push({ brand, url: safeUrl(brand.referral), referral: true });
    links.push({ brand, url: safeUrl(brand.signup), referral: false });
  }
  return links;
}

/**
 * The answer to "open a link?": a link's number, or nothing (0).
 *
 * @param {string} v
 * @param {number} count
 * @returns {number}
 */
function linkArg(v, count) {
  if (v === '') return 0;
  const n = /^\d+$/.test(v) ? Number(v) : 0;
  if (n < 1 || n > count) throw new MddError('MDD-602', `Type a number from 1 to ${count}, or nothing`);
  return n;
}

/**
 * The environment of the browser opener: the user's own, without variables that may hold secrets, because a browser
 * started here keeps them for as long as it runs.
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
function openerEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.test(k)));
}

/**
 * Opens a link in the default browser: `open` on macOS, `rundll32 url.dll,FileProtocolHandler` on Windows, else
 * `xdg-open`. No shell, detached, output ignored. Resolves to false when the opener could not start.
 *
 * @param {string} url
 * @param {{ platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, start?: typeof spawn }} [o]
 * @returns {Promise<boolean>}
 */
async function openUrl(url, { platform = process.platform, env = process.env, start = spawn } = {}) {
  safeUrl(url);
  const [cmd, args] = platform === 'darwin' ? ['open', [url]]
    : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  return new Promise((resolve) => {
    let child;
    try {
      child = start(cmd, args, { stdio: 'ignore', detached: true, env: openerEnv(env) });
    } catch {
      return resolve(false);
    }
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

export { NEW_ACCOUNT, isSet, offersSignup, signupLinks, linkArg, openerEnv, openUrl };
