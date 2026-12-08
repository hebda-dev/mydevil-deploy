// @ts-check
// The result of a deployment: one summary built from the step events, shown as the job summary on GitHub
// (Markdown), as the last JSON line of the CLI's --json output, and as the action's outputs.
import { STEP_NAMES } from './steps.js';

/** @typedef {import('./steps.js').StepEvent} StepEvent */

/**
 * @typedef {{ step: string, status: 'done' | 'failed' | 'skipped' | 'planned' | 'not_run', ms?: number,
 *   reason?: string, plan?: string }} StepResult
 * @typedef {{ type: 'summary', ok: boolean, dry_run: boolean, strategy: string, target: string,
 *   release_id: string, previous_release_id: string, rolled_back_to: string, url: string,
 *   changed_files: number | null, db_backup_file: string, health: { url: string, status: number } | null,
 *   steps: StepResult[], error?: { code: string, message: string } }} Summary
 */

/**
 * Collects the step events of one deployment.
 *
 * @returns {{ record: (e: StepEvent) => void, steps: () => StepResult[] }}
 */
function stepRecorder() {
  /** @type {Map<string, StepResult>} */
  const results = new Map();
  return {
    record(e) {
      if (e.type === 'step_start') results.set(e.step, { step: e.step, status: 'not_run' });
      else if (e.type === 'step_end') results.set(e.step, { step: e.step, status: e.ok ? 'done' : 'failed', ms: e.ms });
      else if (e.type === 'step_skip') {
        results.set(e.step, e.plan
          ? { step: e.step, status: 'planned', plan: e.plan }
          : { step: e.step, status: 'skipped', reason: e.reason });
      }
    },
    // Every step, in order; those a failure kept from running are "not_run".
    steps: () => STEP_NAMES.map((step) => results.get(step) ?? { step, status: 'not_run' }),
  };
}

/**
 * Text for the job summary: Markdown and HTML characters become entities, line breaks spaces, so a value
 * (a path, an error message with a file name) cannot change the page around it.
 *
 * @param {unknown} s
 * @returns {string}
 */
function md(s) {
  return String(s)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\`*_[\]{}()<>#+!|&~]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * The summary as Markdown for $GITHUB_STEP_SUMMARY.
 *
 * @param {Summary} s
 * @returns {string}
 */
function summaryMarkdown(s) {
  const title = s.dry_run
    ? (s.ok ? 'Dry run' : 'Dry run failed')
    : s.ok ? 'Deployed' : `Deployment failed${s.error ? ` (${s.error.code})` : ''}`;
  const rows = [
    ['Strategy', s.strategy],
    ['Target', s.target],
    ...(s.release_id ? [['Release', s.release_id]] : []),
    ...(s.previous_release_id ? [['Previous release', s.previous_release_id]] : []),
    ...(s.rolled_back_to ? [['Rolled back to', s.rolled_back_to]] : []),
    ...(s.url ? [['URL', s.url]] : []),
    ...(s.changed_files !== null ? [[s.dry_run ? 'Files that would change' : 'Changed files', String(s.changed_files)]] : []),
    ...(s.health ? [['Health check', `HTTP ${s.health.status} from ${s.health.url}`]] : []),
    ...(s.db_backup_file ? [['Database backup', `~/${s.db_backup_file}`]] : []),
  ];
  const result = (/** @type {StepResult} */ r) =>
    r.status === 'done' ? 'done'
      : r.status === 'failed' ? '**failed**'
      : r.status === 'planned' ? `would ${md(r.plan)}`
      : r.status === 'skipped' ? `skipped: ${md(r.reason)}`
      : 'not run';
  return [
    `### mydevil-deploy: ${title}`,
    '',
    '| | |',
    '|---|---|',
    ...rows.map(([k, v]) => `| ${k} | ${md(v)} |`),
    '',
    '| Step | Result | Time |',
    '|---|---|---|',
    ...s.steps.map((r) => `| ${md(r.step)} | ${result(r)} |${r.ms === undefined ? ' ' : ` ${(r.ms / 1000).toFixed(1)} s `}|`),
    ...(s.error ? ['', `**Error:** ${md(s.error.code)}: ${md(s.error.message)}`] : []),
    '',
  ].join('\n');
}

/**
 * The CLI's --json output: one JSON object per line on stdout.
 *
 * @param {(text: string) => void} write
 * @returns {(e: object) => void}
 */
function jsonLines(write) {
  return (e) => write(`${JSON.stringify(e)}\n`);
}

/**
 * Counts the files an rsync --itemize-changes line reports as sent or deleted. Lines for directories and
 * for files whose content is unchanged (only times or permissions: ".f…") are not counted. The number of
 * attribute columns depends on the build: 9 on Linux, 10 on FreeBSD (seen with rsync 3.5.2).
 *
 * @param {string} line
 * @returns {boolean}
 */
function isChangedFileLine(line) {
  if (/^\*deleting {2,}/.test(line)) return !line.endsWith('/');
  return /^[<>ch]f[^ ]{9,11} /.test(line);
}

export { stepRecorder, md, summaryMarkdown, jsonLines, isChangedFileLine };
