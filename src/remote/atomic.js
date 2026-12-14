// @ts-check
// Atomic mode: every deployment is a release in "<target>.releases/<id>", swapped in with two renames; the
// previous live release moves into "<target>.releases/<its id>" (design: m2-releases-plan.md, M2-D1).
import { assertSafeRemotePath, printable, remoteSh } from './sh.js';
import { PATH_SEGMENT_RE } from '../validate.js';
import { MddError } from '../errors.js';

/**
 * Paths used by atomic mode, derived from a validated target ("a/b/" -> live a/b, releases a/b.releases).
 * The new release's directory (`next`) is added by the deployment, which knows the release id.
 *
 * @param {string} target
 * @returns {{ live: string, releases: string, name: string }}
 */
function atomicPaths(target) {
  const live = assertSafeRemotePath(target.replace(/\/+$/, ''));
  const segments = live.split('/').filter((s) => s !== '');
  const name = /** @type {string} */ (segments.pop());
  // <target>.releases is created next to the target. Inside a web root it would be served publicly: old code
  // could be executed and preserved files (.env) downloaded.
  if (segments.some((s) => s.startsWith('public_'))) {
    throw new MddError('MDD-112', 
      `atomic: true cannot be used for "${target}" because it is inside a web root (public_*): ` +
        'the .releases directory would be publicly accessible. Use the web root itself as target, ' +
        'e.g. domains/example.com/public_html',
    );
  }
  return { live, releases: `${live}.releases`, name };
}

/**
 * True if a command refers to the live directory itself. In atomic mode commands run inside the new release
 * (<target>.releases/<id>), so such a command would modify the running release instead of the new one.
 */
/**
 * @param {string} command
 * @param {{ live: string, name: string }} paths
 * @returns {boolean}
 */
function refersToLiveDir(command, { live, name }) {
  const esc = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const end = '(?![A-Za-z0-9._@+-])';
  // The full path (also matches ~/..., $HOME/..., /usr/home/login/...) or "../<name>" (also "../../<name>",
  // which from inside <target>.releases/<id> leads straight back to the live directory).
  return (
    new RegExp(`${esc(live.replace(/^\/+/, ''))}${end}`).test(command) ||
    new RegExp(`\\.\\./${esc(name)}${end}`).test(command)
  );
}

// The release marker in every release: it describes that release only, so it is never carried
// over, preserved or shared. A copy would make a release that fails before activation look finished (kept, and
// picked by rollback), and pass a "failed" mark on to every later release.
const MARKER_DIR = '.mydevil-deploy';

/** @param {string} what @param {string} raw */
const markerError = (what, raw) => `${what} must not include "${raw}": ${MARKER_DIR}/ is the release marker of mydevil-deploy`;

// Exclude patterns are reused in a remote script in atomic mode, so they are limited to the characters
// rsync patterns actually need (no quotes, $, backslashes, spaces or other shell syntax).
const ATOMIC_PATTERN_RE = /^[A-Za-z0-9._@+*?/[\]-]+$/;

/**
 * @param {string[]} patterns
 * @returns {string[]}
 */
function validateAtomicExcludes(patterns) {
  for (const p of patterns) {
    if (!ATOMIC_PATTERN_RE.test(p)) {
      throw new MddError('MDD-108', 
        `With atomic: true, exclude patterns may only contain letters, digits and . _ @ + - * ? / [ ]: "${p}"`,
      );
    }
  }
  return patterns;
}

/**
 * Copies everything matching the exclude patterns from the live release into the new one, so that
 * excluded paths behave as in the default mode: owned by the server and never dropped by a deploy
 * (e.g. uploads/). Runs right after the upload, before preserve and prepare_command.
 * Files are copied, not hard-linked: build tools in prepare_command must never be able to modify
 * the running release through a shared inode.
 */
/**
 * `skip`: paths (relative to the target) that are never carried over, e.g. shared paths, which the release
 * links to instead. Nor is the release marker (MARKER_DIR, always excluded).
 *
 * @param {{ live: string, next: string, excludes: string[], skip?: string[] }} opts
 * @returns {string}
 */
function atomicCarryOverScript({ live, next, excludes, skip = [] }) {
  [live, next].forEach(assertSafeRemotePath);
  validateAtomicExcludes(excludes);
  // rsync uses the first matching rule, so the marker and the skipped paths go first.
  const filters = [`"--exclude=/${MARKER_DIR}/"`, ...validateShared(skip).map((p) => `"--exclude=/${p}"`), '"--include=*/"'];
  for (const p of excludes) {
    const base = p.replace(/\/+$/, '');
    filters.push(`"--include=${p}"`, `"--include=${base}/***"`);
  }
  filters.push('"--exclude=*"');
  return remoteSh(
    `set -e; if test -d ${live}; then rsync -a --ignore-existing --prune-empty-dirs ${filters.join(' ')} ` +
      `${live}/ ${next}/; fi`,
  );
}

/**
 * Relative paths (files or directories) carried over from the live release into the new one,
 * e.g. ".env" or "uploads". Same character rules as the target path.
 */
/**
 * @param {string[]} paths
 * @returns {string[]}
 */
function validatePreserve(paths) {
  return paths.map((raw) => {
    const p = raw.replace(/\/+$/, '');
    if (p === '' || p.startsWith('/')) throw new MddError('MDD-111', `preserve paths must be relative: "${raw}"`);
    if (p.split('/')[0] === MARKER_DIR) throw new MddError('MDD-111', markerError('preserve', raw));
    for (const seg of p.split('/')) {
      if (!PATH_SEGMENT_RE.test(seg) || seg === '.' || seg === '..' || seg.startsWith('-')) {
        throw new MddError('MDD-111', `Disallowed preserve path segment: "${seg}"`);
      }
    }
    return p;
  });
}

/**
 * Prepares the directory of the new release. Releases without a marker, or still marked pending (the swap that
 * would have made them live never happened), are leftovers of deployments that failed before activation and are
 * removed. Then releases are removed until `keep - 1` remain: those marked
 * failed first (decision M2-D8), then the oldest, so after the swap (which adds the release that was live)
 * there are `keep`, and the server never holds more than `keep + 1` copies of the site (decision M2-D3; ids
 * sort by time).
 *
 * @param {{ releases: string, next: string, keep: number }} opts
 * @returns {string}
 */
function releasesPrepareScript({ releases, next, keep }) {
  assertSafeRemotePath(releases);
  assertSafeRemotePath(next);
  if (!Number.isInteger(keep) || keep < 1 || keep > 20) throw new MddError('MDD-902', `Invalid keep_releases: ${keep}`);
  return remoteSh(
    `set -e; mkdir -p ${releases}; ` +
      `for d in ${releases}/*; do if test -d "$d"; then if test -f "$d/.mydevil-deploy/pending"; then rm -rf "$d"; ` +
        `elif test -f "$d/.mydevil-deploy/release.json"; then :; else rm -rf "$d"; fi; fi; done; ` +
      `x=$(( $(ls -1 ${releases} | wc -l) - ${keep - 1} )); ` +
      `if test "$x" -gt 0; then { ` +
      `for d in ${releases}/*; do if test -f "$d/.mydevil-deploy/failed"; then echo "\${d##*/}"; fi; done | LC_ALL=C sort; ` +
      `for d in ${releases}/*; do if test -f "$d/.mydevil-deploy/failed"; then :; elif test -e "$d"; then echo "\${d##*/}"; fi; done | LC_ALL=C sort; ` +
      `} | head -n "$x" | while read -r d; do rm -rf "${releases}/$d"; done; fi; ` +
      `mkdir ${next}`,
  );
}

/**
 * Reports directories of the layout before releases (<target>.next, <target>.prev), which nothing uses any
 * more: one "LEGACY <path>" line each (decision M2-D10).
 *
 * @param {{ live: string }} opts
 * @returns {string}
 */
function legacyCheckScript({ live }) {
  assertSafeRemotePath(live);
  return remoteSh(`for d in ${live}.next ${live}.prev; do if test -e "$d"; then echo "LEGACY $d"; fi; done; true`);
}

/**
 * Validates `shared` paths (decision M2-D4): relative to the target, the same characters as `preserve`, none
 * inside another, none also in `preserve`. A trailing "/" marks a directory, which is created when it exists
 * nowhere yet.
 *
 * @param {string[]} raw
 * @param {string[]} [preserve]
 * @returns {string[]} the paths without the trailing "/"
 */
function validateShared(raw, preserve = []) {
  const paths = raw.map((p) => {
    if (p.replace(/^\/+/, '').split('/')[0] === MARKER_DIR) throw new MddError('MDD-127', markerError('shared', p));
    try {
      return validatePreserve([p])[0];
    } catch {
      throw new MddError('MDD-127', `Invalid shared path "${p}": use a path relative to the target, without ".."`);
    }
  });
  for (const [i, a] of paths.entries()) {
    for (const b of paths.slice(i + 1)) {
      if (a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`)) {
        throw new MddError('MDD-127', `shared paths must not overlap: "${a}" and "${b}"`);
      }
    }
    if (preserve.includes(a)) throw new MddError('MDD-127', `"${a}" is both in shared and in preserve; keep it in shared only`);
  }
  return paths;
}

/**
 * Links the shared paths of the new release to <target>.shared (decisions M2-D2, M2-D4). A path missing from
 * <target>.shared is first seeded from the live release (a real copy, never a symlink, so the live release
 * keeps working on its own data until the swap), else from the uploaded release; a directory (trailing "/")
 * that exists nowhere is created. Then the path in the new release is replaced by an absolute symlink to the
 * physical path (`pwd -P`: PHP compares open_basedir with the real path), which survives the move from
 * <target>.releases/<id> to the target. Prints "SHARED <absolute shared dir>", "CREATED" when that directory
 * is new, and "MISSING <path>" for a file that exists nowhere (its link waits for the app to create it).
 *
 * @param {{ live: string, next: string, shared: string[] }} opts `shared` as given (a trailing "/" marks a directory)
 * @returns {string | null}
 */
function sharedLinkScript({ live, next, shared }) {
  if (shared.length === 0) return null;
  [live, next].forEach(assertSafeRemotePath);
  const dir = assertSafeRemotePath(`${live}.shared`);
  const parts = [
    'set -e',
    `if test -d ${dir}; then :; else mkdir -p ${dir}; echo CREATED; fi`,
    `S=$(cd ${dir} && pwd -P)`,
    'echo "SHARED $S"',
  ];
  for (const raw of shared) {
    const p = validateShared([raw])[0];
    const isDir = raw.endsWith('/');
    const parent = p.includes('/') ? `/${p.slice(0, p.lastIndexOf('/'))}` : '';
    const [l, n] = [assertSafeRemotePath(`${live}/${p}`), assertSafeRemotePath(`${next}/${p}`)];
    // The seed is the first of: the live copy, the uploaded copy; never a symlink (no "!" in remote scripts).
    parts.push(
      `src=; if test -L ${l}; then :; elif test -e ${l}; then src=${l}; fi`,
      `if test -n "$src" || test -L ${n}; then :; elif test -e ${n}; then src=${n}; fi`,
      `if test -e "$S/${p}" || test -L "$S/${p}"; then :; ` +
        `elif test -n "$src"; then mkdir -p "$S${parent}"; cp -Rp "$src" "$S/${p}"; ` +
        (isDir ? `else mkdir -p "$S/${p}"; ` : `else mkdir -p "$S${parent}"; echo "MISSING ${p}"; `) +
        'fi',
      `rm -rf ${n}`,
      ...(parent ? [`mkdir -p ${next}${parent}`] : []),
      `ln -s "$S/${p}" ${n}`,
    );
  }
  return remoteSh(parts.join('; '));
}

/**
 * @param {{ live: string, next: string, preserve: string[] }} opts
 * @returns {string | null}
 */
function atomicPreserveScript({ live, next, preserve }) {
  if (preserve.length === 0) return null;
  const parts = ['set -e'];
  for (const p of preserve) {
    const from = assertSafeRemotePath(`${live}/${p}`);
    const to = assertSafeRemotePath(`${next}/${p}`);
    const parent = to.slice(0, to.lastIndexOf('/'));
    // The server's copy wins over an uploaded one (e.g. a placeholder committed to the repo).
    parts.push(`if test -e ${from}; then rm -rf ${to}; mkdir -p ${parent}; cp -Rp ${from} ${to}; fi`);
  }
  return remoteSh(parts.join('; '));
}

/**
 * Activates the new release with two renames: the live release moves into <target>.releases/<its id> (read
 * from its marker; "unmarked-<new id>" without one, which the next deployment removes), then the new release
 * takes its place. The site is unavailable only between the renames (milliseconds). If the second rename
 * fails, the previous release is moved back. Once live, the release is no longer pending (markerScript). Prints
 * the id the previous release was stored under.
 *
 * @param {{ live: string, releases: string, next: string, id: string }} opts
 * @returns {string}
 */
function releasesSwapScript({ live, releases, next, id }) {
  [live, releases, next].forEach(assertSafeRemotePath);
  if (!RELEASE_ID_RE.test(id)) throw new MddError('MDD-902', `Invalid release id: ${id}`);
  return remoteSh(
    `set -e; old=; if test -e ${live}; then ` +
      `old=$(sed -n "s/.*\\"id\\":\\"\\([0-9A-Za-z-]*\\)\\".*/\\1/p" ${live}/.mydevil-deploy/release.json 2>/dev/null || true); ` +
      `if test -z "$old" || test -e "${releases}/$old"; then old=unmarked-${id}; fi; ` +
      `mv ${live} "${releases}/$old"; fi; ` +
      `mv ${next} ${live} || { if test -n "$old"; then mv "${releases}/$old" ${live}; fi; exit 1; }; ` +
      `rm -f ${live}/.mydevil-deploy/pending; echo "PREVIOUS $old"`,
  );
}

/**
 * Marks a release as failed (decision M2-D8): an automatic rollback replaced it. `releases` shows it, the
 * default `rollback` target skips it, and pruning removes it first.
 *
 * @param {{ dir: string }} opts
 * @returns {string}
 */
function markFailedScript({ dir }) {
  assertSafeRemotePath(dir);
  return remoteSh(`set -e; mkdir -p ${dir}/.mydevil-deploy; : > ${dir}/.mydevil-deploy/failed`);
}

/**
 * Lists the releases for `releases` and `rollback`: "LIVE <marker json>" for the live release, then
 * "REL <name> <0|1> <marker json>" for each kept release with a marker (1: marked failed, decision M2-D8). A release
 * still marked pending never went live and is not listed.
 *
 * @param {{ live: string, releases: string }} opts
 * @returns {string}
 */
function releasesListScript({ live, releases }) {
  [live, releases].forEach(assertSafeRemotePath);
  return remoteSh(
    `if test -f ${live}/.mydevil-deploy/release.json; then printf "LIVE "; head -n 1 ${live}/.mydevil-deploy/release.json; fi; ` +
      `if test -d ${releases}; then for d in ${releases}/*; do if test -f "$d/.mydevil-deploy/pending"; then :; ` +
      `elif test -f "$d/.mydevil-deploy/release.json"; then ` +
      `f=0; if test -f "$d/.mydevil-deploy/failed"; then f=1; fi; ` +
      `printf "REL %s %s " "\${d##*/}" "$f"; head -n 1 "$d/.mydevil-deploy/release.json"; fi; done; fi; true`,
  );
}

/**
 * @typedef {{ id: string, time: string, commit: string, strategy: string, tool: string, live: boolean, failed: boolean }} ReleaseInfo
 */

/**
 * Parses the output of releasesListScript: the live release first, then the kept ones, oldest first.
 * A kept release is listed under its directory name, which is what `rollback --to` takes.
 *
 * @param {string} out
 * @returns {ReleaseInfo[]}
 */
function parseReleasesList(out) {
  /** @param {string} json */
  const marker = (json) => {
    try {
      const m = JSON.parse(json);
      return m && typeof m === 'object' ? m : {};
    } catch {
      return {};
    }
  };
  /** @type {ReleaseInfo[]} */
  const list = [];
  for (const line of out.split('\n')) {
    const liveLine = /^LIVE (.*)$/.exec(line);
    const rel = /^REL (\S+) ([01]) (.*)$/.exec(line);
    const m = liveLine ? marker(liveLine[1]) : rel ? marker(rel[3]) : null;
    if (!m) continue;
    // Markers and directory names are written on the server: every value is quoted in messages, so printable.
    const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? printable(v) : '');
    list.push({
      id: rel ? printable(rel[1]) : str(m.id),
      time: str(m.time),
      commit: str(m.commit),
      strategy: str(m.strategy),
      tool: str(m.tool),
      live: Boolean(liveLine),
      failed: rel ? rel[2] === '1' : false,
    });
  }
  const [live, kept] = [list.filter((r) => r.live), list.filter((r) => !r.live)];
  return [...live, ...kept.sort((a, b) => (age(a) < age(b) ? -1 : age(a) > age(b) ? 1 : 0))];
}

/**
 * Sort key of a release: the deployment time from its marker (milliseconds), then the id. The id alone has whole
 * seconds and a random suffix, so two deployments in one second would sort at random.
 *
 * @param {ReleaseInfo} r
 * @returns {string}
 */
function age(r) {
  return `${r.time}|${r.id}`;
}

/**
 * The release `rollback` activates (decision M2-D9): `to` when given, which must be a kept release; otherwise
 * the newest kept release older than the live one that is not marked failed. Throws MDD-408 when there is none.
 *
 * @param {ReleaseInfo[]} list from parseReleasesList
 * @param {string} to
 * @returns {ReleaseInfo}
 */
function rollbackTarget(list, to) {
  const live = list.find((r) => r.live);
  const kept = list.filter((r) => !r.live);
  if (to) {
    const found = kept.find((r) => r.id === to);
    if (found) return found;
    const why = live?.id === to ? 'it is the live release' : `kept releases: ${kept.map((r) => r.id).join(', ') || 'none'}`;
    throw new MddError('MDD-408', `Cannot roll back to ${to}: ${why}`);
  }
  const older = kept.filter((r) => !r.failed && RELEASE_ID_RE.test(r.id) && (!live || age(r) < age(live)));
  const target = older.at(-1);
  if (!target) {
    throw new MddError('MDD-408',
      `No earlier release to roll back to (live: ${live?.id ?? 'none'}; kept: ${kept.map((r) => r.id).join(', ') || 'none'}). ` +
        'Pick one with --to (rollback_to in the action), or deploy an older version again.');
  }
  return target;
}

/** A release id: UTC time and four random characters, e.g. 20261201-101500-ab12. */
const RELEASE_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;

export {
  atomicPaths,
  refersToLiveDir,
  ATOMIC_PATTERN_RE,
  validateAtomicExcludes,
  atomicCarryOverScript,
  validatePreserve,
  RELEASE_ID_RE,
  releasesPrepareScript,
  legacyCheckScript,
  atomicPreserveScript,
  validateShared,
  sharedLinkScript,
  releasesSwapScript,
  releasesListScript,
  markFailedScript,
  parseReleasesList,
  rollbackTarget,
};
