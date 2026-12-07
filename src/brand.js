// @ts-check
// Brands on DevilWEB (design: m15-devil-brands-plan.md, D23). MyDevil, SMALL.PL and hostUNO belong to one operator
// and share the panel, `devil` and the layout on the server, so a brand is only data from data/mydevil-facts.json:
// its name, the domains of its SSH servers, its help pages and where to create an account. The brand comes from the
// `host` setting alone, with no setting of its own; a host of no known brand works as before.
import { facts } from './runtime.js';

/** @typedef {import('./runtime.js').BrandFacts & { id: string }} Brand */

/**
 * Every known brand, in the order of the facts file.
 *
 * @returns {Brand[]}
 */
function brands() {
  return Object.entries(facts().brands).map(([id, b]) => ({ id, ...b }));
}

/**
 * The brand of an SSH server, from its domain: `s1.small.pl` is SMALL.PL. Give it the host name ssh really uses
 * (`sshConfig` in src/init/server.js resolves a ~/.ssh/config alias); an alias, an IP address or another domain
 * gives undefined.
 *
 * @param {string | undefined} host
 * @returns {Brand | undefined}
 */
function brandOf(host) {
  if (typeof host !== 'string') return undefined;
  const name = host.toLowerCase().replace(/\.$/, '');
  return brands().find((b) => b.ssh_domains.some((d) => name.endsWith(`.${d}`)));
}

/**
 * The public names of a brand's SSH servers (`sN.mydevil.net`), to look them up in a hashed known_hosts with
 * `ssh-keygen -F` (M11). The range comes from the brand's Fingerprint help page.
 *
 * @param {Brand} brand
 * @returns {string[]}
 */
function serverNames(brand) {
  const { name, first, last } = brand.servers;
  return Array.from({ length: last - first + 1 }, (_, i) => name.replace('{n}', String(first + i)));
}

export { brands, brandOf, serverNames };
