// GitHub Action entry point: reads INPUT_*, writes the SSH key to RUNNER_TEMP and runs deploy().
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendSummary, getInput, info, saveState, setFailed, setOutput, setSecret } from './workflow.js';
import { resolveSource } from './validate.js';
import { configHidePatterns } from './rsync.js';
import { childEnv, normalizeKnownHosts, normalizePrivateKey, runProcess, sshOptions, writeKeyFiles } from './ssh.js';
import { readConfig, deploy } from './deploy.js';
import { stepLogger } from './steps.js';
import { summaryMarkdown } from './report.js';
import { RENAMED, SETTINGS } from './settings.js';
import { DEFAULT_CONFIG_FILE, resolveSettings, presetInfo } from './config.js';
import { accessor } from './cli.js';
import { MddError } from './errors.js';
import { exportGitSource } from './git.js';
import { VERSION } from './version.js';

let tmpDir = null;
/** The commit exported for source_git (removed at the end and on cancellation). */
let gitDir = null;
let currentChild = null;
/** ssh arguments that release the server lock while this run holds it (see deploy's io.lock). */
let lockRelease = null;

function cleanup() {
  if (gitDir) {
    fs.rmSync(gitDir, { recursive: true, force: true });
    gitDir = null;
  }
  if (tmpDir) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* post.js will try again */
    }
    tmpDir = null;
  }
}

// On job cancellation also stop the running rsync/ssh and remove the key. This stops the upload; a remote
// command keeps running on the server until it next writes output (one that writes nothing runs to the end),
// because a session without a terminal gets no SIGHUP from sshd when the connection closes.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (currentChild && currentChild.exitCode === null && currentChild.signalCode === null) {
      try {
        currentChild.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
    // Release the server lock before the key is removed; bounded, as the runner kills the job soon after.
    // The same minimal environment as every other child: INPUT_SSH_PRIVATE_KEY is never passed on.
    if (lockRelease) spawnSync(lockRelease[0], lockRelease[1], { stdio: 'ignore', timeout: 5000, env: childEnv() });
    cleanup();
    setFailed(`Deployment cancelled (${sig})`);
    process.exit(1);
  });
}

/**
 * Runs a program without a shell. Its output is wrapped in ::stop-commands::,
 * so e.g. a malicious file name cannot trigger a runner workflow command.
 */
function run(cmd, args, opts = {}) {
  return runProcess(cmd, args, {
    ...opts,
    stopCommands: true,
    onSpawn: (child) => {
      currentChild = child;
    },
  }).finally(() => {
    currentChild = null;
  });
}

async function main() {
  if (process.platform === 'win32') {
    throw new MddError('MDD-121', 'Windows runners are not supported — use a Linux or macOS runner (e.g. ubuntu-latest)');
  }

  // --- Inputs and validation ----------------------------------------------
  const rawKey = getInput('ssh_private_key', { required: true });
  setSecret(rawKey);
  const privateKey = normalizePrivateKey(rawKey);

  // Inputs renamed before 1.0: the runner still passes them (with an "Unexpected input" warning), so say what to use.
  for (const [old, now] of Object.entries(RENAMED)) {
    if (getInput(old) !== '') throw new MddError('MDD-122', `Input ${old} is now ${now}`);
  }
  const workspace = process.env.GITHUB_WORKSPACE ?? '';
  // Settings: inputs set in the workflow > the config file's environment > its top level > built-in defaults.
  // Every action.yml default is empty (decision M3-D3), so an input left out never hides the file.
  /** @type {Record<string, unknown>} */
  const inputs = {};
  for (const s of SETTINGS) {
    if (s.secret || s.actionOnly) continue;
    const v = getInput(s.name);
    if (v !== '') inputs[s.name] = v;
  }
  const file = configFile(workspace, getInput('config'));
  const resolved = resolveSettings({ file, env: getInput('env'), flags: inputs });
  if (file) {
    // Audit trail (plan §8.8): which file, which version of it, which environment.
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
    const runtime = Object.entries(resolved.runtime).map(([k, v]) => `${k} ${v}`).join(', ');
    const preset = presetInfo(resolved.preset)?.id;
    info(`Config: ${path.relative(workspace, file)} (sha256 ${hash})${preset ? `, preset ${preset}` : ''}${resolved.env ? `, environment ${resolved.env}` : ''}${runtime ? `, runtime ${runtime}` : ''}`);
  }
  const settings = accessor(resolved.values, {
    missing: (name) => `Missing required input: ${name} (set it in the workflow or in the config file)`,
  });
  const cfg = readConfig(settings, { preset: presetInfo(resolved.preset) });
  const knownHosts = normalizeKnownHosts(settings.str('known_hosts', { required: true }));
  // command: rollback makes a kept release live again (no upload); rollback_to picks it (empty: the default).
  const command = (getInput('command') || 'deploy').toLowerCase();
  if (command !== 'deploy' && command !== 'rollback') throw new MddError('MDD-128', `command must be deploy or rollback, not "${getInput('command')}"`);
  const rollbackTo = getInput('rollback_to');
  if (rollbackTo && command !== 'rollback') throw new MddError('MDD-128', 'rollback_to needs command: rollback');
  if (rollbackTo && !/^[0-9A-Za-z-]{1,64}$/.test(rollbackTo)) throw new MddError('MDD-128', `rollback_to is not a release id: "${rollbackTo}"`);
  let sourceDir = resolveSource(settings.str('source') || '.', workspace);
  cfg.hide = configHidePatterns(sourceDir, file);
  let baseDir = workspace;
  let commit = process.env.GITHUB_SHA ?? '';

  // --- Temporary key files (0700 / 0600) ------------------------------------
  const base = process.env.RUNNER_TEMP;
  if (!base) throw new MddError('MDD-901', 'RUNNER_TEMP is not set — this action must run on a GitHub Actions runner');
  tmpDir = writeKeyFiles(base, { privateKey, knownHosts });
  saveState('tmp_dir', tmpDir);

  // --- source_git: the committed state, in RUNNER_TEMP ----------------------
  if (cfg.sourceGit && command === 'deploy') {
    const exported = await exportGitSource({ sourceDir, run, tmpBase: base });
    gitDir = exported.dir;
    if (commit && commit !== exported.commit) info(`source_git: HEAD is ${exported.commit}, not GITHUB_SHA ${commit}; uploading HEAD`);
    info(`source_git: uploading commit ${exported.commit}`);
    ({ sourceDir, commit } = exported);
    baseDir = path.join(gitDir, 'tree');
  }

  const sshOpts = sshOptions({
    keyFile: path.join(tmpDir, 'id_deploy'),
    knownHostsFile: path.join(tmpDir, 'known_hosts'),
    port: cfg.port,
  });

  await deploy({
    cfg,
    sourceDir,
    baseDir,
    sshOpts,
    io: {
      run,
      info,
      setOutput,
      event: stepLogger(info, { groups: true }),
      lock: (args) => {
        lockRelease = args;
      },
      // Outputs and the job summary, also after a failed step (the summary then shows where it stopped).
      report: (summary) => {
        if (summary.release_id) setOutput('release_id', summary.release_id);
        setOutput('url', summary.url);
        if (summary.changed_files !== null) setOutput('changed_files', summary.changed_files);
        appendSummary(summaryMarkdown(summary));
      },
    },
    rollback: command === 'rollback' ? { to: rollbackTo } : null,
    meta: {
      owner: `github-actions ${process.env.GITHUB_REPOSITORY ?? ''} run ${process.env.GITHUB_RUN_ID ?? '?'}`,
      version: VERSION,
      commit,
    },
  });
}

/**
 * The config file: the `config` input (it must exist), else mydevil-deploy.json when it exists, else none.
 * Either way it must be inside the workspace.
 *
 * @param {string} workspace
 * @param {string} input
 * @returns {string}
 */
function configFile(workspace, input) {
  const file = path.resolve(workspace, input || DEFAULT_CONFIG_FILE);
  const rel = path.relative(workspace, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new MddError('MDD-115', `The config file must be inside the workspace: ${input}`);
  if (fs.existsSync(file)) return file;
  if (input) throw new MddError('MDD-115', `Config file not found: ${input}`);
  return '';
}

main()
  .catch((err) => setFailed(err && err.message ? err.message : String(err)))
  .finally(cleanup);
