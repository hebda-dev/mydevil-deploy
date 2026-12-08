// The deployment summary (src/report.js): built from step events, escaped for the job summary, and the
// count of changed files from rsync's itemized output. End to end in test/e2e.test.js and test/cli.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { isChangedFileLine, jsonLines, md, stepRecorder, summaryMarkdown } from '../src/report.js';

test('stepRecorder: every step in order, with its result; steps after a failure are not_run', () => {
  const r = stepRecorder();
  r.record({ type: 'step_start', step: 'preflight', index: 1, total: 10 });
  r.record({ type: 'step_end', step: 'preflight', ms: 300, ok: true });
  r.record({ type: 'warning', message: 'x' });
  r.record({ type: 'step_skip', step: 'shared', reason: 'only with strategy: atomic' });
  r.record({ type: 'step_skip', step: 'prepare', reason: 'dry run', plan: 'run prepare_command' });
  r.record({ type: 'step_start', step: 'upload', index: 2, total: 10 });
  r.record({ type: 'step_end', step: 'upload', ms: 10, ok: false, code: 'MDD-301' });
  const steps = r.steps();
  assert.equal(steps.length, 10);
  assert.deepEqual(steps.slice(0, 4), [
    { step: 'preflight', status: 'done', ms: 300 },
    { step: 'upload', status: 'failed', ms: 10 },
    { step: 'shared', status: 'skipped', reason: 'only with strategy: atomic' },
    { step: 'prepare', status: 'planned', plan: 'run prepare_command' },
  ]);
  assert.deepEqual(steps.at(-1), { step: 'cleanup', status: 'not_run' });
});

test('md: a value cannot add Markdown, HTML, table cells or lines to the job summary', () => {
  assert.equal(md('a|b <img src=x> [l](u) `c` *x*\n## h'), 'a&#124;b &#60;img src=x&#62; &#91;l&#93;&#40;u&#41; &#96;c&#96; &#42;x&#42; &#35;&#35; h');
});

test('summaryMarkdown: title, the facts that are known, every step, and the error', () => {
  const base = {
    type: 'summary', ok: true, dry_run: false, strategy: 'atomic', target: 'domains/example.com/public_html/', url: '',
    changed_files: null, db_backup_file: '', health: null,
    steps: [{ step: 'preflight', status: 'done', ms: 1234 }, { step: 'migrate', status: 'skipped', reason: 'migrate_command not set' }],
  };
  const ok = summaryMarkdown({ ...base, url: 'https://example.com/', changed_files: 3, health: { url: 'https://example.com/', status: 200 }, db_backup_file: 'b/x.sql.gz' });
  assert.match(ok, /^### mydevil-deploy: Deployed$/m);
  assert.match(ok, /^\| Health check \| HTTP 200 from https:\/\/example\.com\/ \|$/m);
  assert.match(ok, /^\| Database backup \| &#126;\/b\/x\.sql\.gz \|$/m);
  assert.match(ok, /^\| preflight \| done \| 1\.2 s \|$/m);
  assert.match(ok, /^\| migrate \| skipped: migrate&#95;command not set \| \|$/m);
  const quiet = summaryMarkdown(base);
  assert.doesNotMatch(quiet, /URL|Changed files|Health|Database/);
  const dry = summaryMarkdown({ ...base, dry_run: true, changed_files: 1, steps: [{ step: 'prepare', status: 'planned', plan: 'run prepare_command' }] });
  assert.match(dry, /^### mydevil-deploy: Dry run$/m);
  assert.match(dry, /^\| Files that would change \| 1 \|$/m);
  assert.match(dry, /^\| prepare \| would run prepare&#95;command \| \|$/m);
  assert.match(summaryMarkdown({ ...base, dry_run: true, ok: false }), /Dry run failed/);
  const failed = summaryMarkdown({ ...base, ok: false, error: { code: 'MDD-302', message: 'a|b.pem' } });
  assert.match(failed, /^### mydevil-deploy: Deployment failed \(MDD-302\)$/m);
  assert.match(failed, /^\*\*Error:\*\* MDD-302: a&#124;b\.pem$/m);
  assert.match(summaryMarkdown({ ...base, ok: false }), /^### mydevil-deploy: Deployment failed$/m);
});

test('isChangedFileLine: sent and deleted files count; directories and unchanged content do not', () => {
  for (const l of ['<f+++++++++ index.html', '>fcs....... b', 'cf+++++++++ c', 'hf+++++++++ h', '*deleting   old.html', '<f.st...... a b.txt', '<f++++++++++ freebsd.html', '>fcs........ b2']) {
    assert.ok(isChangedFileLine(l), l);
  }
  for (const l of ['.f..t...... same.html', '.d..t...... ./', 'cd+++++++++ sub/', '*deleting   sub/', 'Number of files: 5', '', 'sent 236 bytes']) {
    assert.ok(!isChangedFileLine(l), l);
  }
});

test('jsonLines: one JSON object per line', () => {
  let out = '';
  const emit = jsonLines((t) => (out += t));
  emit({ type: 'warning', message: 'a\nb' });
  emit({ type: 'error', code: 'MDD-101', message: 'x' });
  assert.deepEqual(out.trim().split('\n').map((l) => JSON.parse(l)), [{ type: 'warning', message: 'a\nb' }, { type: 'error', code: 'MDD-101', message: 'x' }]);
});
