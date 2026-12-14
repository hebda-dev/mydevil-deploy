// @ts-check
// Scripts that protect the server: a lock against two deployments at once, the release marker that tells
// directories managed by this tool from others, and the adoption guard for a first atomic deployment.
// Decisions M1-D4, M1-D5 and M1-D8 (design/m1-contract-plan.md in the private repository).
import { assertSafeRemotePath, remoteSh } from './sh.js';
import { MddError } from '../errors.js';

/** Text that may go into a remote script: no quotes, no shell syntax. */
const SAFE_TEXT_RE = /^[A-Za-z0-9 ._:@+=,\/-]*$/;

/**
 * @param {string} value
 * @param {string} what
 */
function safeText(value, what) {
  if (!SAFE_TEXT_RE.test(value)) throw new MddError('MDD-902', `Unsafe characters in ${what}`);
  return value;
}

/** Paths derived from the live directory (a validated target without the trailing slash). */
function guardPaths(/** @type {string} */ live) {
  assertSafeRemotePath(live);
  const cut = live.lastIndexOf('/');
  return {
    lock: `${live}.lock`,
    marker: `${live}/.mydevil-deploy`,
    backup: `${live}.pre-mydevil-deploy`,
    // The directory the target lies in (and the lock next to it): "." for a target directly in $HOME.
    parent: cut > 0 ? live.slice(0, cut) : cut === 0 ? '/' : '.',
  };
}

/**
 * Takes the lock: `mkdir` is atomic, so of two deployments only one succeeds. Prints one of:
 * - "ACQUIRED", only once owner.txt is written (else the release, which checks the token there, could never
 *   remove the lock); when the write fails (a full quota), the lock is removed again and the answer is "NOLOCK".
 *   Not checked by reading owner.txt back: between the write and such a check, a release on cancellation may
 *   remove the lock and another deployment take a new one, which the removal would then hit;
 * - "LOCKED", followed by the owner file of the deployment that holds it (if it has one);
 * - "NODIR" when the directory of the target does not exist, so no lock can be made there;
 * - "NOLOCK <mkdir's error>" when it exists but the lock still cannot be made (no write permission, a full quota).
 * Always exits 0; the caller decides.
 *
 * @param {{ live: string, token: string, owner: string, since: string }} opts
 * @returns {string}
 */
function lockAcquireScript({ live, token, owner, since }) {
  const { lock, parent } = guardPaths(live);
  safeText(token, 'lock token');
  safeText(owner, 'lock owner');
  safeText(since, 'lock time');
  return remoteSh(
    `if e=$(mkdir ${lock} 2>&1); then ` +
      `if printf "%s\\n" "token=${token}" "owner=${owner}" "since=${since}" > ${lock}/owner.txt; then echo ACQUIRED; ` +
      `else rm -rf ${lock}; echo "NOLOCK cannot write ${lock}/owner.txt"; fi; ` +
      `elif test -d ${lock}; then echo LOCKED; cat ${lock}/owner.txt 2>/dev/null || true; ` +
      `elif test -d ${parent}; then echo "NOLOCK $e"; else echo NODIR; fi`,
  );
}

/**
 * Releases the lock, but only if it is still ours (its token matches).
 *
 * @param {{ live: string, token: string }} opts
 * @returns {string}
 */
function lockReleaseScript({ live, token }) {
  const { lock } = guardPaths(live);
  safeText(token, 'lock token');
  return remoteSh(`if grep -qx token=${token} ${lock}/owner.txt 2>/dev/null; then rm -rf ${lock}; fi`);
}

/**
 * Removes the lock whoever holds it (mydevil-deploy unlock --force). Prints the owner file first.
 *
 * @param {{ live: string }} opts
 * @returns {string}
 */
function lockForceReleaseScript({ live }) {
  const { lock } = guardPaths(live);
  return remoteSh(`if test -d ${lock}; then cat ${lock}/owner.txt 2>/dev/null; rm -rf ${lock}; echo REMOVED; else echo NONE; fi`);
}

/**
 * Reads the lock without taking it (dry run, doctor): prints "FREE", "LOCKED" followed by the owner file (if any),
 * or, when a real deployment could not take the lock, "NODIR" (the directory of the target does not exist) or
 * "NOWRITE" (it is not writable). A full quota shows only when a deployment tries to take the lock.
 *
 * @param {{ live: string }} opts
 * @returns {string}
 */
function lockStatusScript({ live }) {
  const { lock, parent } = guardPaths(live);
  return remoteSh(
    `if test -d ${lock}; then echo LOCKED; cat ${lock}/owner.txt 2>/dev/null || true; ` +
      `elif test -w ${parent}; then echo FREE; elif test -d ${parent}; then echo NOWRITE; else echo NODIR; fi`,
  );
}

/**
 * Writes the release marker into a release directory: .mydevil-deploy/release.json (a dot directory, so the
 * web server refuses to serve it). `pending` (a new atomic release, before its swap) also writes
 * .mydevil-deploy/pending first, which the swap removes once the release is live: a release that keeps it never
 * went live, so the next deployment removes it and rollback never picks it.
 *
 * @param {{ dir: string, release: Record<string, string>, pending?: boolean }} opts
 * @returns {string}
 */
function markerScript({ dir, release, pending = false }) {
  assertSafeRemotePath(dir);
  const json = `{${Object.entries(release)
    .map(([k, v]) => `\\"${safeText(k, 'marker key')}\\":\\"${safeText(v, `marker value ${k}`)}\\"`)
    .join(',')}}`;
  return remoteSh(
    `set -e; mkdir -p ${dir}/.mydevil-deploy; ${pending ? `: > ${dir}/.mydevil-deploy/pending; ` : ''}` +
      `printf "%s\\n" "${json}" > ${dir}/.mydevil-deploy/release.json`,
  );
}

/**
 * Reports the state of the live directory for the adoption guard: MISSING, EMPTY, MANAGED (has the marker),
 * or UNMANAGED followed by up to 50 of its entries.
 *
 * @param {{ live: string }} opts
 * @returns {string}
 */
function adoptionCheckScript({ live }) {
  const { marker } = guardPaths(live);
  return remoteSh(
    `if test -f ${marker}/release.json; then echo MANAGED; ` +
      `elif test -d ${live}; then if test -z "$(ls -A ${live})"; then echo EMPTY; else echo UNMANAGED; ls -A ${live} | head -n 50; fi; ` +
      `else echo MISSING; fi`,
  );
}

/**
 * adopt: true keeps a copy of the directory as it was before the first deployment, which the tool never
 * deletes. Refuses when such a copy already exists.
 *
 * @param {{ live: string }} opts
 * @returns {string}
 */
function adoptScript({ live }) {
  const { backup } = guardPaths(live);
  return remoteSh(
    `set -e; if test -e ${backup}; then echo "${backup} already exists" >&2; exit 1; fi; cp -Rp ${live} ${backup}`,
  );
}

export {
  guardPaths,
  lockAcquireScript,
  lockReleaseScript,
  lockForceReleaseScript,
  lockStatusScript,
  markerScript,
  adoptionCheckScript,
  adoptScript,
};
