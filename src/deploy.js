// Deployment flow shared by the GitHub Action (src/main.js) and the CLI (bin/mydevil-deploy.js).
// Nothing in here knows where the settings came from or how output is reported: every validation
// rule lives in readConfig(), every step in deploy(), so the two front ends cannot drift apart.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateDomain, validateExcludes, validateHealthExpect, validateHealthUrl, validateHost, validatePort, validateSshHost, validateStrategy, validateTarget, validateUsername } from './validate.js';
import { buildRsyncArgs, configHidePatterns } from './rsync.js';
import { atomicCarryOverScript, atomicPaths, atomicPreserveScript, legacyCheckScript, sharedLinkScript, validateShared, releasesListScript, parseReleasesList, rollbackTarget, markFailedScript, refersToLiveDir, releasesPrepareScript, releasesSwapScript, validateAtomicExcludes, validatePreserve } from './remote/atomic.js';
import { backupTimestamp, dbBackupScript, dbRestoreHint, validateBackupDir, validateBackupKeep, validateDbEngine, validateDbIdentifier } from './remote/db.js';
import { MddError, detailOf } from './errors.js';
import { parseWwwList, findSite, defaultTarget, RESTARTABLE } from './remote/devil.js';
import { guardPaths, lockAcquireScript, lockReleaseScript, lockForceReleaseScript, lockStatusScript, markerScript, adoptionCheckScript, adoptScript } from './remote/guard.js';
import { buildListArgs, checkUpload, compileAllowFiles, describe, parseFileList } from './upload-guard.js';
import { randomToken } from './ssh.js';
import { printable } from './remote/sh.js';
import { previewStep, runSteps, stepLogger } from './steps.js';
import { isChangedFileLine, stepRecorder } from './report.js';

const DEFAULT_EXCLUDES = ['.github/'];

/**
 * Validates all deployment settings. `get` reads settings by their action input name
 * (e.g. "prepare_command"): get.str(name, { required }), get.bool(name), get.list(name).
 * get.list returns null when the setting was not given at all (the default exclude list applies).
 * Does not touch the file system or the server; SSH credentials and the source directory are
 * resolved by the caller. `preset` ("node@1" and its website type) comes from the config file, for preflight.
 */
function readConfig(get, { allowHostAlias = false, preset = null } = {}) {
  const host = validateSshHost(get.str('host', { required: true }), { allowAlias: allowHostAlias });
  const port = validatePort(get.str('port') || '22');
  const user = validateUsername(get.str('username', { required: true }));
  const del = get.bool('delete');
  const dryRun = get.bool('dry_run');
  const sourceGit = get.bool('source_git');
  const adopt = get.bool('adopt');
  const strategy = validateStrategy(get.str('strategy'));
  const atomic = strategy === 'atomic';
  if (atomic && del) {
    throw new MddError('MDD-123', 'delete works only with strategy: sync; with strategy: atomic the new release replaces the old one anyway');
  }
  const domainRaw = get.str('domain');
  const domain = domainRaw ? validateDomain(domainRaw) : '';
  const restart = validateRestart(get.str('restart'));
  if (restart === 'true' && !domain) throw new MddError('MDD-124', 'restart: true needs domain (the website to restart)');
  const targetRaw = get.str('target');
  if (!targetRaw && !domain) throw new MddError('MDD-101', 'Missing required setting: target (or domain, to use the website\'s public directory)');
  const excludes = validateExcludes(get.list('exclude') ?? DEFAULT_EXCLUDES);
  const preserve = validatePreserve(get.list('preserve') ?? []);
  const keepRaw = get.str('keep_releases');
  if (keepRaw && !atomic) throw new MddError('MDD-126', 'keep_releases can only be used with strategy: atomic');
  const keep = validateKeepReleases(keepRaw);
  // rollback_on_failure: empty means true; ignored with strategy sync, which keeps no earlier release.
  const rofRaw = get.str('rollback_on_failure').toLowerCase();
  if (!['', 'true', 'false'].includes(rofRaw)) throw new MddError('MDD-102', 'rollback_on_failure must be true or false');
  const rollbackOnFailure = rofRaw !== 'false';
  const allow = compileAllowFiles(get.list('allow_files') ?? []);
  if (preserve.length > 0 && !atomic) throw new MddError('MDD-111', 'preserve can only be used with strategy: atomic');
  // As given (a trailing "/" marks a directory) for the server script, and without it for everything else.
  const sharedRaw = get.list('shared') ?? [];
  const shared = validateShared(sharedRaw, preserve);
  if (shared.length > 0 && !atomic) throw new MddError('MDD-127', 'shared can only be used with strategy: atomic');
  const prepareCmd = get.str('prepare_command');
  const afterCmd = get.str('after_activate_command');
  // health_url: "off" disables the check; without a value, a domain is checked at https://<domain>/.
  const healthRaw = get.str('health_url');
  const healthUrl =
    healthRaw.toLowerCase() === 'off' ? '' : healthRaw ? validateHealthUrl(healthRaw) : domain ? `https://${domain}/` : '';
  const healthExpect = validateHealthExpect(get.str('health_expect'));

  // Migrations: any tool, run on the server. Optional database backup right before them.
  const migrateCmd = get.str('migrate_command');

  if (atomic) validateAtomicExcludes(excludes);
  const dbEngine = validateDbEngine(get.str('db_backup'));
  let db = null;
  if (dbEngine) {
    if (!migrateCmd) throw new MddError('MDD-114', 'db_backup requires migrate_command');
    const name = validateDbIdentifier(get.str('db_name', { required: true }), 'db_name');
    db = {
      engine: dbEngine,
      host: validateHost(get.str('db_host', { required: true })),
      db: name,
      user: validateDbIdentifier(get.str('db_user') || name, 'db_user'),
      dir: validateBackupDir(get.str('db_backup_dir') || 'mydevil-deploy-backups'),
      keep: validateBackupKeep(get.str('db_backup_keep') || '10'),
    };
  }

  const cfg = {
    host, port, user, target: '', del, dryRun, sourceGit, strategy, atomic, adopt, paths: null, excludes, preserve, shared, sharedRaw, allow, keep, rollbackOnFailure,
    prepareCmd, migrateCmd, afterCmd, db, domain, restart, healthUrl, healthExpect, preset,
    // Never uploaded (the config file): the caller sets it from the source and the file in use.
    hide: configHidePatterns('.'),
  };
  // Without target, the target (and everything that depends on it) is set in preflight from the website.
  if (targetRaw) setTarget(cfg, targetRaw);
  return cfg;
}

/**
 * Sets the target and checks everything that depends on it, before anything changes on the server.
 * Atomic mode always replaces the whole directory, so it gets the same depth guard as delete.
 */
function setTarget(cfg, raw) {
  cfg.target = validateTarget(raw, { allowDelete: cfg.del || cfg.atomic });
  cfg.paths = cfg.atomic ? atomicPaths(cfg.target) : null;
  if (cfg.paths) {
    for (const [name, cmd] of [['prepare_command', cfg.prepareCmd], ['migrate_command', cfg.migrateCmd]]) {
      if (cmd && refersToLiveDir(cmd, cfg.paths)) {
        throw new MddError('MDD-113',
          `${name} refers to the live directory ${cfg.paths.live}. In atomic mode it already runs inside ` +
            `${cfg.paths.releases}/<id> (the new release); remove the cd/path to the live directory from the command.`,
        );
      }
    }
  }
}

/** keep_releases: how many earlier releases stay on the server (decision M2-D3: 2 by default). */
function validateKeepReleases(raw) {
  const v = raw.trim() || '2';
  if (!/^\d{1,2}$/.test(v) || Number(v) < 1 || Number(v) > 20) {
    throw new MddError('MDD-126', `keep_releases must be a whole number from 1 to 20, not "${raw}"`);
  }
  return Number(v);
}

/** restart: auto (by site type), true or false. */
function validateRestart(raw) {
  const v = raw.trim().toLowerCase() || 'auto';
  if (!['auto', 'true', 'false'].includes(v)) throw new MddError('MDD-124', `restart must be auto, true or false, not "${raw}"`);
  return v;
}

/**
 * Runs the deployment as the fixed list of steps in src/steps.js.
 *   cfg       — result of readConfig()
 *   sourceDir — resolved local directory (resolveSource), with a trailing separator
 *   baseDir   — directory the source is shown relative to in the log
 *   sshOpts   — options for ssh/rsync (sshOptions or localSshOptions)
 *   io        — { run(cmd, args, opts?): Promise<string>, info(msg), setOutput(name, value), event?(stepEvent),
 *                 lock?(releaseArgs | null), report?(summary) }
 *               without `event`, steps and warnings are reported as plain lines through `info`; `lock` receives
 *               the ssh arguments that release the server lock while it is held (for cancellation), then null;
 *               `report` receives the summary (src/report.js) at the end, also when a step failed
 *   meta      — { owner, version, commit }: who deploys, written into the lock and the release marker
 *   rollback  — null for a deployment; { to, confirm? } to activate a kept release instead (decisions M2-D5,
 *               M2-D9): the same steps, with upload, shared, prepare and migrate skipped. `to` is a release id or
 *               '' for the default; `confirm(question)` resolves to true to go ahead (the CLI asks in the
 *               terminal; without it the rollback goes ahead, as in the action)
 */
async function deploy({ cfg, sourceDir, baseDir, sshOpts, io, meta = {}, rollback = null }) {
  if (rollback && !cfg.atomic) throw new MddError('MDD-128', 'rollback needs strategy: atomic (strategy: sync keeps no releases)');
  const { host, user, del, dryRun, atomic, excludes, preserve, prepareCmd, migrateCmd, afterCmd, db } = cfg;
  const remote = `${user}@${host}`;
  const log = io.event ?? stepLogger(io.info, { groups: false });
  const recorder = stepRecorder();
  const emit = (e) => {
    recorder.record(e);
    log(e);
  };
  const warn = (message, code) => emit({ type: 'warning', message, ...(code ? { code } : {}) });
  let changedFiles = null;
  let health = null;
  const now = new Date();
  // One id per deployment: the release directory (atomic), the marker and the release_id output.
  const releaseId = `${now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${randomToken().slice(0, 4)}`;
  let previousId = '';
  /** @type {string} the release a rollback activates */
  let rollbackId = '';
  /** True once the new release is live: a failure after that is rolled back (rollback_on_failure). */
  let activated = false;
  let rolledBackTo = '';

  const ssh = (command) => io.run('ssh', [...sshOpts, '-T', '--', remote, command]);
  const sshCapture = (command) => io.run('ssh', [...sshOpts, '-T', '--', remote, command], { capture: true });
  // The itemized lines of the upload are counted for the summary (changed_files) while they are shown.
  const rsync = (opts) => {
    changedFiles = 0;
    return io.run('rsync', buildRsyncArgs({ sourceDir, user, host, sshOpts, excludes, hide: cfg.hide, dryRun, ...opts }), {
      onLine: (line) => {
        if (isChangedFileLine(line)) changedFiles += 1;
      },
    });
  };
  const sourceLabel = `${path.relative(baseDir, sourceDir) || '.'}/`;
  /** A step that runs (`run`, with `plan` saying what it does) or is skipped with the reason `skip`. */
  const step = (name, run, skip, plan) => (run ? { name, run, plan } : { name, skip });
  // A check that would stop a real deployment: an error, or in a dry run a warning that says so.
  const stop = (code, why) => {
    if (!dryRun) throw new MddError(code, why);
    warn(`The deployment would stop here (${code}): ${why}`, code);
  };

  // preflight: checks before anything changes on the server. Without dry run it also takes the lock.
  let siteType = '';
  // A PHP website (known from devil www list) answers from its old compiled scripts for a moment after the files
  // change (opcache; seen on MyDevil 2026-12-02): wait, and retry a wrong answer instead of failing at once.
  const healthOptions = () => (siteType === 'php' ? { settleMs: PHP_SETTLE_MS, retryMismatch: true } : {});
  /** @type {string | null} the token of the lock this deployment holds */
  let lockToken = null;
  const safe = (v) => String(v ?? '').replace(/[^A-Za-z0-9 ._:@+=,/-]/g, '_').slice(0, 120);
  const releaseLock = async () => {
    if (!lockToken) return;
    const token = lockToken;
    lockToken = null;
    // Cleared before the release is sent, not after: a release on cancellation running beside this one could
    // remove the lock between this one's token check and its rm -rf, and this rm -rf would then remove the lock
    // another deployment takes meanwhile (test/verify/lock.js). A cancellation before this release reaches the
    // server leaves the lock behind instead, which fails closed (unlock --force).
    io.lock?.(null);
    await ssh(lockReleaseScript({ live: live(), token }));
  };
  const live = () => cfg.target.replace(/\/+$/, '');
  const preflight = step('preflight', async () => {
    if (cfg.domain) {
      const site = findSite(parseWwwList(await sshCapture('devil www list')), cfg.domain);
      siteType = site.type;
      if (cfg.preset && site.type !== cfg.preset.siteType) {
        stop('MDD-410', `${cfg.domain} is a "${site.type}" website, but preset ${cfg.preset.id} is made for "${cfg.preset.siteType}" websites`);
      }
      if (!cfg.target) setTarget(cfg, defaultTarget(site));
      if (cfg.restart === 'true' && !RESTARTABLE.includes(site.type)) {
        throw new MddError('MDD-124', `restart: true, but ${cfg.domain} is a "${site.type}" website, which devil cannot restart`);
      }
      io.info(`Website ${cfg.domain}: type ${site.type}, target ${cfg.target}`);
    }
    if (rollback) {
      // Chosen before the lock is taken, so that a question in the terminal never keeps it.
      const list = parseReleasesList(await sshCapture(releasesListScript({ live: live(), releases: cfg.paths.releases })));
      const target = rollbackTarget(list, rollback.to);
      const current = list.find((r) => r.live)?.id ?? 'none';
      rollbackId = target.id;
      cfg.paths.next = `${cfg.paths.releases}/${target.id}`;
      const question = `Roll back ${live()} from release ${current} to ${target.id}${target.time ? ` (${target.time})` : ''}?`;
      io.info(question.replace(/^Roll back/, 'Rollback:').replace(/\?$/, ''));
      if (!dryRun && rollback.confirm && !(await rollback.confirm(question))) {
        throw new MddError('MDD-409', 'Rollback cancelled; nothing was changed');
      }
    } else {
      if (atomic) cfg.paths.next = `${cfg.paths.releases}/${releaseId}`;
      await uploadGuard({ cfg, sourceDir, io, stop, warn });
    }
    // A target whose directory is missing (usually a typo in target), not writable, or on a full quota cannot even
    // hold the lock: said as such, never as another deployment's lock.
    const noLock = (/** @type {string} */ why) => `Cannot take the lock ${live()}.lock: ${why}`;
    const parent = guardPaths(live()).parent;
    if (dryRun) {
      const [state, ...owner] = (await sshCapture(lockStatusScript({ live: live() }))).trim().split('\n');
      if (state === 'LOCKED') {
        stop('MDD-406', `Another deployment holds the lock ${live()}.lock (${lockOwner(owner)}).`);
      } else if (state === 'NODIR') {
        stop('MDD-411', noLock(`${parent} does not exist on the server. Check target.`));
      } else if (state === 'NOWRITE') {
        stop('MDD-411', noLock(`${parent} is not writable.`));
      }
    } else {
      const token = randomToken();
      // Held from before the acquire is sent: a cancellation, or an answer that never comes, while the script runs
      // on the server must still release the lock it may have taken. A release whose token does not hold the lock
      // removes nothing.
      lockToken = token;
      io.lock?.(['ssh', [...sshOpts, '-T', '--', remote, lockReleaseScript({ live: live(), token })]]);
      const answer = await sshCapture(
        lockAcquireScript({ live: live(), token, owner: safe(meta.owner || 'unknown'), since: now.toISOString() }),
      );
      if (!answer.startsWith('ACQUIRED')) {
        // The script ran and did not take the lock: nothing to release.
        lockToken = null;
        io.lock?.(null);
      }
      if (answer.startsWith('NODIR')) throw new MddError('MDD-411', noLock(`${parent} does not exist on the server. Check target.`));
      if (answer.startsWith('NOLOCK')) {
        // mkdir's own message (e.g. "Disc quota exceeded"): one line, shortened, never more of the output.
        const why = printable(answer.split('\n')[0].slice('NOLOCK'.length).trim().slice(0, 200));
        throw new MddError('MDD-411', noLock(why || `mkdir failed in ${parent}`));
      }
      if (!answer.startsWith('ACQUIRED')) {
        throw new MddError('MDD-406', `Another deployment holds the lock ${live()}.lock (${lockOwner(answer.split('\n'))}). If it is gone, remove the lock with "mydevil-deploy unlock --force".`);
      }
      io.info(`Lock taken: ${live()}.lock`);
    }
    if (atomic && !rollback) {
      for (const line of (await sshCapture(legacyCheckScript({ live: live() }))).split('\n')) {
        if (line.startsWith('LEGACY ')) {
          const dir = line.slice(7);
          warn(`${dir} is left over from an earlier version and no longer used (releases are kept in ${cfg.paths.releases}/). Remove it with: rm -rf ${dir}`);
        }
      }
      const [state, ...entries] = (await sshCapture(adoptionCheckScript({ live: live() }))).trim().split('\n');
      if (state === 'UNMANAGED') {
        const list = entries.slice(0, 20).map(printable).join(', ') + (entries.length > 20 ? ', …' : '');
        if (!cfg.adopt) {
          stop('MDD-407',
            `${live()} already has files that mydevil-deploy did not deploy (${list}). With strategy: atomic, files ` +
            'that are not in the source and not excluded would be removed on the second deployment. Add what the ' +
            `server must keep to exclude, or set adopt: true once to keep a copy in ${live()}.pre-mydevil-deploy.`);
        }
        else if (dryRun) {
          io.info(`adopt: would copy ${live()} to ${live()}.pre-mydevil-deploy first`);
        } else {
          io.info(`adopt: copying ${live()} to ${live()}.pre-mydevil-deploy (kept; never deleted by this tool)`);
          await ssh(adoptScript({ live: live() }));
        }
      }
    }
  });
  const marker = (dir, pending = false) =>
    ssh(markerScript({
      dir,
      pending,
      release: {
        id: releaseId,
        time: now.toISOString(),
        tool: safe(`mydevil-deploy ${meta.version || ''}`.trim()),
        strategy: cfg.strategy,
        ...(meta.commit ? { commit: safe(meta.commit) } : {}),
      },
    }));
  const restartStep = {
    name: 'restart',
    lazy: () => {
      if (!cfg.domain) return { skip: 'domain not set' };
      if (cfg.restart === 'false') return { skip: 'restart: false' };
      if (!RESTARTABLE.includes(siteType)) return { skip: `${siteType} websites have no restart` };
      return {
        run: async () => {
          io.info(`Restart: devil www restart ${cfg.domain}`);
          await ssh(`devil www restart ${cfg.domain}`);
        },
        plan: () => `run devil www restart ${cfg.domain}`,
      };
    },
  };

  // What the shared link script found: files that exist nowhere yet, and a new shared directory, which a PHP
  // website cannot read until php_openbasedir lists it (decision M2-D11; it takes minutes, so never here).
  const sharedReport = (out) => {
    const dir = /^SHARED (\S+)$/m.exec(out)?.[1] ?? '';
    for (const [, p] of out.matchAll(/^MISSING (\S+)$/gm)) {
      warn(`shared: ${p} exists nowhere yet; the release links to ${dir}/${p}, which the application can create`);
    }
    const php = siteType ? siteType === 'php' : cfg.paths.name === 'public_html';
    if (/^CREATED$/m.test(out) && php && dir) {
      const liveAbs = dir.replace(/\.shared$/, '');
      warn(
        `${dir} is new: PHP can read it only once php_openbasedir lists it. Run once on the server, then wait ` +
          `about 5 minutes: devil www options ${cfg.domain || '<domain>'} php_openbasedir ${liveAbs}:${dir}`,
      );
    }
  };

  let backupFile = null;
  const steps = [
    preflight,
    step('upload', async () => {
      const { target, paths } = cfg;
      if (atomic) {
        io.info(`Atomic deploy: release ${releaseId}: ${sourceLabel} -> ${host}:${paths.next}/, then swap into ${paths.live}/`);
        await ssh(releasesPrepareScript({ releases: paths.releases, next: paths.next, keep: cfg.keep }));
        await rsync({ target: `${paths.next}/`, del: false, copyDest: `../../${paths.name}` });
      } else {
        io.info(`Deploy: ${sourceLabel} -> ${host}:${target}${del ? ' (delete)' : ''}`);
        await rsync({ target, del });
        await marker(live());
      }
    }),
    step(
      'shared',
      atomic &&
        (async () => {
          // Excluded paths belong to the server (as in the default mode): copy them into the new release.
          // Shared paths are not copied: the release links to them below.
          io.info(`Carrying over excluded paths from the live release: ${excludes.join(', ')}`);
          await ssh(atomicCarryOverScript({ ...cfg.paths, excludes, skip: cfg.shared }));
          const linkScript = sharedLinkScript({ ...cfg.paths, shared: cfg.sharedRaw });
          if (linkScript) {
            io.info(`Linking shared paths to ${cfg.paths.live}.shared/: ${cfg.shared.join(', ')}`);
            sharedReport(await sshCapture(linkScript));
          }
          const preserveScript = atomicPreserveScript({ ...cfg.paths, preserve });
          if (preserveScript) {
            io.info(`Carrying over from the live release: ${preserve.join(', ')}`);
            await ssh(preserveScript);
          }
        }),
      'only with strategy: atomic',
      () =>
        `copy ${[...excludes, ...preserve].join(', ')} from ${cfg.paths.live}/ into ${cfg.paths.next}/` +
        (cfg.shared.length ? `, and link ${cfg.shared.join(', ')} to ${cfg.paths.live}.shared/` : ''),
    ),
    step(
      'prepare',
      prepareCmd &&
        (async () => {
          if (atomic) {
            // Runs inside the new release, before it goes live (e.g. npm ci does not touch the running app).
            io.info(`Running prepare_command in ${cfg.paths.next}/ ...`);
            await ssh(userCommand(prepareCmd, cfg.paths.next));
          } else {
            io.info('Running prepare_command on the server...');
            await ssh(userCommand(prepareCmd));
          }
        }),
      'prepare_command not set',
      () => `run prepare_command${atomic ? ` in ${cfg.paths.next}/` : ''}`,
    ),
    step(
      'migrate',
      migrateCmd &&
        (async () => {
          // The backup file is known as soon as it exists, so the summary shows it when the migration fails.
          await backupAndMigrate(ssh, io, db, migrateCmd, atomic ? cfg.paths.next : null, (file) => {
            backupFile = file;
          });
        }),
      'migrate_command not set',
      () => `${db ? `back up the ${db.engine} database ${db.db}, then ` : ''}run migrate_command${atomic ? ` in ${cfg.paths.next}/` : ''}`,
    ),
    step(
      'activate',
      atomic &&
        (async () => {
          // A rollback activates a kept release as it is: its marker stays the one it was deployed with. A new
          // release stays pending until the swap makes it live, so if the swap never happens (a lost connection),
          // the next deployment removes it and rollback never picks it.
          if (!rollback) await marker(cfg.paths.next, true);
          const id = rollback ? rollbackId : releaseId;
          const out = await sshCapture(releasesSwapScript({ ...cfg.paths, id }));
          previousId = /^PREVIOUS (\S*)/m.exec(out)?.[1] ?? '';
          activated = true;
          io.info(`Release ${id} is live${previousId ? `; the previous one is kept in ${cfg.paths.releases}/${previousId}/` : ''}`);
        }),
      'files are live after the upload (strategy: sync)',
      () =>
        rollback
          ? `swap ${cfg.paths.next}/ in as ${cfg.paths.live}/, keeping the live release in ${cfg.paths.releases}/`
          : `swap ${cfg.paths.next}/ in as ${cfg.paths.live}/, keeping the previous release in ${cfg.paths.releases}/ (keep_releases: ${cfg.keep})`,
    ),
    step(
      'after_activate',
      afterCmd &&
        (async () => {
          if (atomic) {
            io.info(`Running after_activate_command in ${cfg.paths.live}/ ...`);
            await ssh(userCommand(afterCmd, cfg.paths.live));
          } else {
            io.info('Running after_activate_command on the server...');
            await ssh(userCommand(afterCmd));
          }
        }),
      'after_activate_command not set',
      () => `run after_activate_command${atomic ? ` in ${cfg.paths.live}/` : ''}`,
    ),
    restartStep,
    step(
      'health',
      cfg.healthUrl && (async () => {
        health = { url: cfg.healthUrl, status: await healthCheck(io, cfg.healthUrl, cfg.healthExpect, healthOptions()) };
      }),
      'health_url not set (or off)',
      () => `request ${cfg.healthUrl} and expect ${expectText(cfg.healthExpect)}`,
    ),
    step('cleanup', async () => {
      await releaseLock();
      io.info(rollback ? `Rollback finished: release ${rollbackId} is live.` : 'Deployment finished successfully.');
    }),
  ];
  if (rollback) {
    // The release is already on the server: nothing to upload or prepare. Migrations are not reverted.
    for (const i of [1, 2, 3, 4]) steps[i] = step(steps[i].name, null, 'rollback: the release is already on the server');
  }

  const plan = dryRun
    ? [
        // Only reads on the server. The other steps report what they would do, from the same definitions.
        // In atomic mode the preview compares against the live directory: that is what will change.
        // Preserved paths are carried over, so they are excluded (and thus protected from --delete).
        preflight,
        rollback ? steps[1] : step('upload', async () => {
          io.info(`Dry run: ${sourceLabel} -> ${host}:${cfg.target}${atomic ? ' (atomic)' : del ? ' (delete)' : ''}`);
          const previewExcludes = atomic ? [...excludes, ...[...preserve, ...cfg.shared].map((p) => `/${p}`)] : excludes;
          await rsync({ target: cfg.target, del: del || atomic, excludes: previewExcludes });
        }),
        ...steps.slice(2, -1).map(previewStep),
        step('cleanup', async () => {
          io.info('Dry run — nothing was changed on the server.');
        }),
      ]
    : steps;

  let error = null;
  try {
    await runSteps(plan, emit);
  } catch (err) {
    error = activated && !rollback && cfg.rollbackOnFailure ? await autoRollback(err) : err;
    throw error;
  } finally {
    // A failed step must not leave the lock behind; releasing is best effort.
    await releaseLock().catch((e) => warn(`Could not release the lock: ${detailOf(e)}`));
    io.report?.({
      type: 'summary',
      ok: !error,
      dry_run: dryRun,
      strategy: cfg.strategy,
      target: cfg.target,
      release_id: dryRun ? '' : rollback ? rollbackId : releaseId,
      previous_release_id: previousId,
      rolled_back_to: rolledBackTo,
      url: siteUrl(cfg),
      changed_files: changedFiles,
      db_backup_file: backupFile ?? '',
      health,
      steps: recorder.steps(),
      ...(error ? { error: { code: typeof error.code === 'string' ? error.code : '', message: detailOf(error) } } : {}),
    });
  }
  return { ...(backupFile ? { dbBackupFile: backupFile } : {}), changedFiles, url: siteUrl(cfg) };

  /**
   * A step after the swap failed (decisions M2-D5, M2-D6): marks the new release failed, swaps the previous one
   * back in, and runs after_activate_command, the restart and the health check for it, without another
   * rollback. Returns the error to report: the original code, with what happened appended.
   */
  async function autoRollback(err) {
    const code = typeof err?.code === 'string' && /^MDD-\d{3}$/.test(err.code) ? err.code : 'MDD-401';
    const detail = detailOf(err);
    if (!previousId) {
      warn(`No earlier release to roll back to: release ${releaseId} stays live.`);
      return err;
    }
    const to = previousId;
    warn(`A step after the swap failed: rolling back to release ${to}.`);
    let swapped = false;
    let failure = '';
    try {
      await ssh(markFailedScript({ dir: cfg.paths.live }));
      await sshCapture(releasesSwapScript({ ...cfg.paths, next: `${cfg.paths.releases}/${to}`, id: to }));
      swapped = true;
      rolledBackTo = to;
      io.info(`Release ${to} is live again; ${releaseId} is kept in ${cfg.paths.releases}/ and marked failed`);
      if (afterCmd) {
        io.info(`Running after_activate_command in ${cfg.paths.live}/ ...`);
        await ssh(userCommand(afterCmd, cfg.paths.live));
      }
      const restart = restartStep.lazy();
      if (restart.run) await restart.run();
      if (cfg.healthUrl) health = { url: cfg.healthUrl, status: await healthCheck(io, cfg.healthUrl, cfg.healthExpect, healthOptions()) };
    } catch (e) {
      failure = detailOf(e);
    }
    emit({ type: 'rollback', from: releaseId, to, ok: !failure });
    const outcome = !swapped
      ? `The automatic rollback to ${to} failed (${failure}); release ${releaseId} may still be live.`
      : failure
        ? `Rolled back to release ${to}, but a step after the rollback failed too (${failure}); check the site.`
        : `Rolled back: release ${to} is live again.`;
    return new MddError(code, `${detail.replace(/\.?$/, '.')} ${outcome}`);
  }
}

/** The website's address for the url output: https://<domain>/, or the origin of health_url. */
function siteUrl(cfg) {
  if (cfg.domain) return `https://${cfg.domain}/`;
  return cfg.healthUrl ? `${new URL(cfg.healthUrl).origin}/` : '';
}

/** The owner lines of a lock ("owner=…", "since=…"), without its token. */
function lockOwner(lines) {
  return lines.filter((l) => /^(owner|since)=/.test(l)).map(printable).join(', ') || 'unknown owner';
}

/** health_expect as text: "HTTP 200-399", or that and the text the page must contain. */
function expectText(expect) {
  const range = expect.min === expect.max ? `HTTP ${expect.min}` : `HTTP ${expect.min}-${expect.max}`;
  return expect.text ? `${range} with "${expect.text}"` : range;
}

/**
 * The upload guard (src/upload-guard.js): lists the files the upload would send, with a local rsync dry run,
 * and checks their names. Files that look like secrets in a directory the web server serves stop the
 * deployment (`stop`), unless allow_files lets them through; the rest is reported.
 */
async function uploadGuard({ cfg, sourceDir, io, stop, warn }) {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mydevil-deploy-list-'));
  let out;
  try {
    out = await io.run('rsync', buildListArgs({ sourceDir, excludes: cfg.excludes, hide: cfg.hide, emptyDir }), {
      capture: true,
      captureLimit: 64 * 1024 * 1024,
    });
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
  const files = parseFileList(out);
  const { blocked, warned, allowed } = checkUpload(files, { target: cfg.target, allow: cfg.allow });
  const list = (items) => items.slice(0, 20).map(describe).join(', ') + (items.length > 20 ? `, and ${items.length - 20} more` : '');
  io.info(`Upload guard: ${files.length} file${files.length === 1 ? '' : 's'} checked`);
  if (allowed.length) io.info(`Upload guard: let through by allow_files: ${list(allowed)}`);
  for (const f of warned) {
    warn(`Upload guard: ${describe(f)} will be uploaded${f.public ? ' to a public directory' : ''}`);
  }
  if (blocked.length) {
    stop('MDD-302',
      `Files that look like secrets would be uploaded to a public directory (${cfg.target}): ${list(blocked)}. ` +
      'Remove them from the source or add them to exclude; if they are meant to be uploaded, list them in allow_files.');
  }
}

/**
 * mydevil-deploy releases: the live release and the kept ones (read-only). Returns the list (newest kept last).
 */
async function releases({ cfg, sshOpts, io }) {
  if (!cfg.atomic) throw new MddError('MDD-128', 'releases needs strategy: atomic (strategy: sync keeps no releases)');
  const remote = `${cfg.user}@${cfg.host}`;
  const capture = (command) => io.run('ssh', [...sshOpts, '-T', '--', remote, command], { capture: true });
  if (!cfg.target) setTarget(cfg, defaultTarget(findSite(parseWwwList(await capture('devil www list')), cfg.domain)));
  return parseReleasesList(await capture(releasesListScript({ live: cfg.paths.live, releases: cfg.paths.releases })));
}

/**
 * mydevil-deploy unlock --force: removes the server lock whoever holds it, after showing its owner.
 */
async function unlock({ cfg, sshOpts, io }) {
  const remote = `${cfg.user}@${cfg.host}`;
  const capture = (command) => io.run('ssh', [...sshOpts, '-T', '--', remote, command], { capture: true });
  if (!cfg.target) setTarget(cfg, defaultTarget(findSite(parseWwwList(await capture('devil www list')), cfg.domain)));
  const live = cfg.target.replace(/\/+$/, '');
  const out = (await capture(lockForceReleaseScript({ live }))).trim().split('\n');
  if (out.at(-1) === 'REMOVED') {
    io.info(`Removed the lock ${live}.lock (${out.slice(0, -1).filter((l) => !l.startsWith('token=')).map(printable).join(', ') || 'no owner file'}).`);
  } else {
    io.info(`No lock at ${live}.lock.`);
  }
}

/**
 * A command of the user (prepare_command, migrate_command, after_activate_command) as run over ssh: in `dir` when
 * given, with NO_COLOR=1 (https://no-color.org/). Even without a terminal, programs built on Symfony Console
 * (artisan, Composer) print colour codes when TERM is xterm*, and those end up in the CI log.
 *
 * @param {string} cmd
 * @param {string | null} [dir]
 * @returns {string}
 */
function userCommand(cmd, dir = null) {
  return `export NO_COLOR=1; ${dir ? `cd ${dir} && ` : ''}${cmd}`;
}

/**
 * Backs up the database (if configured) and runs the migration command. In atomic mode the command
 * runs inside the new release, before it goes live; if it fails, the swap never happens.
 * `onBackup` receives the backup file path (relative to $HOME) once the backup is made.
 */
async function backupAndMigrate(ssh, io, db, migrateCmd, releaseDir, onBackup) {
  if (!migrateCmd) return null;
  let backup = null;
  if (db) {
    const { script, file } = dbBackupScript({ ...db, timestamp: backupTimestamp() });
    io.info(`Database backup (${db.engine}: ${db.db}) -> ~/${file}`);
    try {
      await ssh(script);
    } catch (err) {
      throw new MddError('MDD-501', `Database backup failed: ${detailOf(err)}. migrate_command was not run.`);
    }
    backup = { ...db, file };
    io.setOutput('db_backup_file', file);
    onBackup(file);
  }
  io.info(`Running migrate_command${releaseDir ? ` in ${releaseDir}/` : ''}...`);
  try {
    await ssh(userCommand(migrateCmd, releaseDir));
  } catch (err) {
    const where = releaseDir ? ' The new release was NOT activated; the previous one is still live.' : '';
    const restore = backup
      ? ` If the migration left the database half-applied, restore the backup on the server with: cd && ${dbRestoreHint(backup)}`
      : '';
    throw new MddError('MDD-402', `Migration failed: ${detailOf(err)}.${where}${restore}`);
  }
  return backup ? backup.file : null;
}

// How long PHP may keep answering from the files that were live before (opcache checks a script's timestamp
// every opcache.revalidate_freq seconds, 2 by default).
const PHP_SETTLE_MS = 3000;

/**
 * Health check: requests the site after deployment, which also spares the first visitor the application's
 * cold start. Redirects are followed; the final response must match `expect` (a status range, and a text the
 * body must contain when one is set). 5xx and network errors are retried, since the app may still be starting;
 * any other mismatch fails at once, because it will not fix itself (e.g. a 404 after a broken deployment),
 * unless `retryMismatch` (PHP websites, whose first answers may still come from the previous files). `settleMs`
 * waits before the first request.
 */
async function healthCheck(io, url, expect, { attempts = 3, timeoutMs = 60000, delayMs = 3000, settleMs = 0, retryMismatch = false } = {}) {
  const wanted = expectText({ ...expect, text: '' });
  let lastError = '';
  if (settleMs > 0) {
    io.info(`Waiting ${settleMs / 1000} s for PHP to pick up the new files (opcache)`);
    await new Promise((r) => setTimeout(r, settleMs));
  }
  for (let i = 1; i <= attempts; i++) {
    io.info(`Health check ${i}/${attempts}: GET ${url}`);
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
      const body = expect.text ? await res.text() : (await res.body?.cancel(), '');
      io.info(`Health check response: HTTP ${res.status}`);
      const statusOk = res.status >= expect.min && res.status <= expect.max;
      if (statusOk && (!expect.text || body.includes(expect.text))) return res.status;
      if (statusOk) {
        throw new MddError('MDD-403', `Health check failed: ${url} answered HTTP ${res.status} without the text "${expect.text}"`);
      }
      if (res.status < 500) {
        throw new MddError('MDD-403', `Health check failed: ${url} answered HTTP ${res.status}, expected ${wanted}. Point health_url at a page that should answer that.`);
      }
    } catch (e) {
      if (e instanceof MddError && e.code === 'MDD-403') {
        if (!retryMismatch || i === attempts) throw e;
        io.info(`Health check: ${e.detail.replace(/^Health check failed: /, '')}; PHP may still answer from the previous files, trying again`);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      lastError = `${e.message} ${e.cause?.code ?? ''}`;
      io.info(`Health check request failed: ${e.message}${e.cause?.code ? ` (${e.cause.code})` : ''}`);
    }
    if (i < attempts) await new Promise((r) => setTimeout(r, delayMs));
  }
  // A new website has no certificate at first (seen on MyDevil, 2026-12-01): say how to check it anyway.
  const certHint = /CERT|certificate/i.test(lastError)
    ? ' The site has no valid HTTPS certificate yet: set health_url to an http:// URL, or "off", until it has one.'
    : '';
  throw new MddError('MDD-403', `Health check failed: ${url} did not answer with ${wanted} after ${attempts} attempts.${certHint}`);
}

export { readConfig, deploy, unlock, releases, setTarget, lockOwner, DEFAULT_EXCLUDES };
