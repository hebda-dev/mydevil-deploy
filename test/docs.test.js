// Documentation: offline checks of docs/*.md (links, anchors, page list) and tests of the site
// builder against a fake GitHub Markdown API.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as docs from '../scripts/build-docs.js';

const ROOT = path.join(import.meta.dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const BUILD = path.join(ROOT, 'scripts', 'build-docs.js');
const site = JSON.parse(fs.readFileSync(path.join(DOCS, 'site.json'), 'utf8'));
const languages = site.languages.map(docs.sitePages);

// ---------------------------------------------------------------------------
// Offline link check over the Markdown sources
// ---------------------------------------------------------------------------

function stripCode(md) {
  return md.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, (m) => m.replace(/[[\]()]/g, ' '));
}

function anchors(md) {
  const seen = new Map();
  const out = new Set();
  for (const line of md.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').split('\n')) {
    const m = line.match(/^#{1,6} (.+)$/);
    if (!m) continue;
    const text = m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    const base = docs.slug(text);
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

const MD_FILES = [
  'README.md',
  'README.pl.md',
  ...languages.flatMap((l) => l.pages.map((p) => path.join('docs', l.dir, `${p}.md`))),
];

test('site.json lists the same pages in the same sections for every language, and every page file exists', () => {
  const [first, ...rest] = site.languages;
  const shape = (l) => l.sections.map((s) => ({ titled: s.title !== '', pages: s.pages }));
  for (const l of rest) assert.deepEqual(shape(l), shape(first), `${l.code} sections differ from ${first.code}`);
  assert.equal(first.sections[0].pages[0], 'index', 'the home page comes first');
  for (const f of MD_FILES) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} is missing`);
});

test('every docs page is listed in site.json (nothing is silently left out of the site)', () => {
  const listed = new Set(MD_FILES.filter((f) => f.startsWith('docs')).map((f) => path.normalize(f)));
  for (const l of languages) {
    const dir = path.join(DOCS, l.dir);
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
      assert.ok(listed.has(path.join('docs', l.dir, f)), `docs/${l.dir ? `${l.dir}/` : ''}${f} is not in site.json`);
    }
  }
});

test('docs pages use no GitHub alerts or footnotes (the site cannot render them)', () => {
  // The builder renders in 'markdown' mode (see renderMarkdown): > [!NOTE] and the like become a plain
  // blockquote, and footnote links point at ids the API does not emit.
  const problems = [];
  for (const f of MD_FILES.filter((x) => x.startsWith('docs'))) {
    const md = stripCode(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    if (/^[ \t]*>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/im.test(md)) problems.push(`${f}: alert (use > **Note:** …)`);
    if (/\[\^[^\]\s]+\]/.test(md)) problems.push(`${f}: footnote`);
  }
  assert.deepEqual(problems, []);
});

test('relative links in the READMEs and docs point to existing files and anchors', () => {
  const problems = [];
  for (const file of MD_FILES) {
    const md = fs.readFileSync(path.join(ROOT, file), 'utf8');
    // Images in HTML (the logo's <picture>): src and srcset must exist too.
    for (const [, src] of stripCode(md).matchAll(/\s(?:src|srcset)="([^"]+)"/g)) {
      if (!/^https?:/.test(src) && !fs.existsSync(path.join(ROOT, path.dirname(file), src))) problems.push(`${file}: ${src} (no such file)`);
    }
    for (const [, href] of stripCode(md).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:)/.test(href)) continue;
      const [target, anchor] = href.split('#');
      const resolved = target ? path.join(path.dirname(file), target) : file;
      if (!fs.existsSync(path.join(ROOT, resolved))) {
        problems.push(`${file}: ${href} (no such file)`);
        continue;
      }
      if (anchor && resolved.endsWith('.md')) {
        const known = anchors(fs.readFileSync(path.join(ROOT, resolved), 'utf8'));
        if (!known.has(anchor)) problems.push(`${file}: ${href} (no such heading in ${resolved})`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------
// Site builder
// ---------------------------------------------------------------------------

test('slug follows GitHub: lower case, punctuation dropped, spaces to dashes, letters kept', () => {
  assert.equal(docs.slug('Atomic deployments (near zero-downtime)'), 'atomic-deployments-near-zero-downtime');
  assert.equal(docs.slug('4. Workflow'), '4-workflow');
  assert.equal(docs.slug('Przykład: deploy przy GitHub Release'), 'przykład-deploy-przy-github-release');
  assert.equal(docs.slug('`db_backup` & co'), 'db_backup--co');
});

test('addHeadingIds adds ids with GitHub-style suffixes for duplicates', () => {
  const html = docs.addHeadingIds('<h2>Usage</h2><h3 dir="auto">Usage</h3><h2><code>a&amp;b</code> x</h2>');
  assert.match(html, /<h2 id="usage">/);
  assert.match(html, /<h3 id="usage-1" dir="auto">/);
  assert.match(html, /<h2 id="ab-x">/);
});

test('postProcess drops the wrapper and permalink that README rendering adds to every heading', () => {
  const gh = (h, text, id) =>
    `<div class="markdown-heading"><${h} class="heading-element">${text}</${h}><a id="user-content-${id}" class="anchor" aria-label="Permalink: ${text}" href="#${id}"><span aria-hidden="true" class="octicon octicon-link"></span></a></div>`;
  const opts = { pageFile: 'index.md', pages: new Set(['index.md']), repository: 'o/r', ref: 'abc123' };
  assert.equal(
    docs.postProcess(`${gh('h2', 'Usage', 'usage')}\n<p>x</p>\n${gh('h3', '<code>a</code> b', 'a-b')}`, opts),
    '<h2 id="usage" class="heading-element"><a class="anchor" href="#usage" aria-hidden="true">#</a>Usage</h2>\n<p>x</p>\n' +
      '<h3 id="a-b" class="heading-element"><a class="anchor" href="#a-b" aria-hidden="true">#</a><code>a</code> b</h3>',
  );
});

test('rewriteLinks maps pages to .html, repository files to GitHub, and rejects unknown pages', () => {
  const opts = { pageFile: 'pl/atomic.md', pages: new Set(['index.md', 'atomic.md', 'pl/index.md', 'pl/atomic.md']), repository: 'o/r', ref: 'abc123' };
  const html = docs.rewriteLinks(
    '<a href="index.md#a">1</a><a href="../atomic.md">2</a><a href="../../SECURITY.md">3</a><a href="https://x.test/a.md">4</a><a href="#local">5</a>',
    opts,
  );
  assert.match(html, /href="index\.html#a"/);
  assert.match(html, /href="\.\.\/atomic\.html"/);
  assert.match(html, /href="https:\/\/github\.com\/o\/r\/blob\/abc123\/SECURITY\.md"/);
  assert.match(html, /href="https:\/\/x\.test\/a\.md"/);
  assert.match(html, /href="#local"/);
  assert.throws(() => docs.rewriteLinks('<a href="design/x.md">x</a>', { ...opts, pageFile: 'index.md' }), /not a page of the site/);
  assert.throws(() => docs.rewriteLinks('<a href="../../../etc/passwd">x</a>', opts), /leaves the repository/);
});

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function runBuild(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BUILD, ...args], { env: { PATH: process.env.PATH, ...env } });
    let out = '';
    child.stdout.on('data', (b) => (out += b));
    child.stderr.on('data', (b) => (out += b));
    child.on('close', (status) => resolve({ status, out }));
  });
}

test('build renders every page through the API and writes a complete static site', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-build-'));
  const src = path.join(tmp, 'docs');
  fs.mkdirSync(path.join(src, 'pl'), { recursive: true });
  fs.writeFileSync(
    path.join(src, 'site.json'),
    JSON.stringify({
      title: 'T & Co',
      repository: 'o/r',
      languages: [
        { code: 'en', dir: '', label: 'English', sections: [{ title: '', pages: ['index'] }, { title: 'Guides & more', pages: ['guide'] }] },
        { code: 'pl', dir: 'pl', label: 'Polski', sections: [{ title: '', pages: ['index'] }, { title: 'Przewodniki', pages: ['guide'] }] },
      ],
    }),
  );
  for (const [f, title] of [['index.md', 'Home'], ['guide.md', 'Guide <b>'], ['pl/index.md', 'Start'], ['pl/guide.md', 'Przewodnik']]) {
    fs.writeFileSync(path.join(src, f), `# ${title}\n\nbody of ${f}\n`);
  }
  const seen = [];
  const api = await listen((req, res) => {
    let body = '';
    req.on('data', (b) => (body += b));
    req.on('end', () => {
      const { text, mode, context } = JSON.parse(body);
      seen.push({ url: req.url, auth: req.headers.authorization, mode, context, text });
      const title = text.split('\n')[0].slice(2).replace(/</g, '&lt;');
      // Shaped like README rendering: a wrapper div and GitHub's own permalink after the heading.
      const permalink = `<a id="user-content-x" class="anchor" aria-label="Permalink: ${title}" href="#x"><span aria-hidden="true" class="octicon octicon-link"></span></a>`;
      res.end(`<div class="markdown-heading"><h1 class="heading-element">${title}</h1>${permalink}</div>\n<p><a href="guide.md#guide">g</a> <a href="${text.includes('pl/') ? '../../' : '../'}LICENSE">l</a></p>`);
    });
  });
  try {
    const out = path.join(tmp, 'site');
    const r = await runBuild(['--docs', src, '--out', out, '--ref', 'deadbeef'], {
      GITHUB_API_URL: `http://127.0.0.1:${api.address().port}`,
      GITHUB_TOKEN: 'test-token',
    });
    assert.equal(r.status, 0, r.out);
    assert.equal(seen.length, 4);
    // README-file rendering: 'gfm' would turn the newlines of hard-wrapped paragraphs into <br>.
    assert.ok(seen.every((s) => s.url === '/markdown' && s.auth === 'Bearer test-token' && s.mode === 'markdown' && s.context === undefined));

    for (const f of ['index.html', 'guide.html', 'pl/index.html', 'pl/guide.html', 'style.css', 'theme.js', 'favicon.svg', '404.html', 'version.txt', 'schema/v1.json']) {
      assert.ok(fs.existsSync(path.join(out, f)), `${f} missing`);
    }
    const guide = fs.readFileSync(path.join(out, 'guide.html'), 'utf8');
    assert.match(guide, /<title>Guide &lt;b&gt; — T &amp; Co<\/title>/);
    assert.match(guide, /<h1 id="guide-b" class="heading-element"><a class="anchor" href="#guide-b" aria-hidden="true">#<\/a>Guide &lt;b><\/h1>\n<p>/);
    assert.ok(!/markdown-heading|user-content-/.test(guide), "GitHub's own heading permalink is dropped");
    assert.match(guide, /href="guide\.html#guide"/);
    assert.match(guide, /href="https:\/\/github\.com\/o\/r\/blob\/deadbeef\/LICENSE"/);
    assert.match(guide, /<a href="guide\.html" aria-current="page">/);
    // The sidebar groups pages into the sections of site.json; an untitled section has no heading.
    assert.match(guide, /<nav class="sidebar" aria-label="Documentation">\n<ul>\n<li><a href="index\.html">Home<\/a><\/li>\n<\/ul>\n<section>\n<h2>Guides &amp; more<\/h2>\n<ul>\n<li><a href="guide\.html"/);
    // A link to the repository in the header, in the page's language.
    assert.match(guide, /<a class="github" href="https:\/\/github\.com\/o\/r" title="Source code on GitHub" aria-label="Source code on GitHub"><svg class="github-mark"/);
    assert.match(guide, /href="pl\/guide\.html" hreflang="pl"/);
    assert.match(guide, /Content-Security-Policy" content="default-src 'none'/);
    // The only script is the site's own theme.js (CSP script-src 'self'): no inline or external code.
    assert.match(guide, /Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self';/);
    assert.deepEqual(guide.match(/<script[^>]*>/gi), ['<script src="theme.js">']);
    assert.match(guide, /<script src="theme\.js"><\/script>\n<\/head>/);
    assert.ok(!/ on[a-z]+="/i.test(guide), 'no inline event handlers');
    // The light/dark switch is hidden until theme.js shows it: without JavaScript the system setting applies.
    assert.match(guide, /<button class="theme-toggle" type="button" aria-pressed="false" aria-label="Dark mode" title="Dark mode" hidden><svg class="icon-moon"/);
    // The logo: an inline mark (no external image, no inline style the CSP would block) and the favicon.
    assert.match(guide, /<a class="brand" href="index\.html" aria-label="T &amp; Co"><svg class="logo-mark"/);
    assert.match(guide, /<link rel="icon" href="favicon\.svg" type="image\/svg\+xml">/);
    // Next to the mark on every page, in the page's language: this is not MyDevil's own product.
    assert.match(guide, /<span class="unofficial" title="Unofficial — not affiliated with MyDevil\.net\.">unofficial<\/span>/);
    assert.ok(!/ style="/.test(guide), 'no inline style attributes');
    // The inline mark draws the same circles and horns as docs/assets/logo.svg (the README logo).
    const logo = fs.readFileSync(path.join(ROOT, 'docs', 'assets', 'logo.svg'), 'utf8');
    for (const shape of logo.matchAll(/<circle cx="[\d.]+" cy="[\d.]+" r="[\d.]+"|<path fill="#E14D3A" d="M33[^"]+"/g)) {
      const geometry = shape[0].replace(/^<path fill="#E14D3A" /, '').replace(/^<circle /, '');
      assert.ok(guide.includes(geometry), `the site's logo mark lacks ${geometry}`);
    }

    const plGuide = fs.readFileSync(path.join(out, 'pl', 'guide.html'), 'utf8');
    assert.match(plGuide, /<html lang="pl">/);
    assert.match(plGuide, />nieoficjalny<\/span>/);
    assert.match(plGuide, /<h2>Przewodniki<\/h2>/);
    assert.match(plGuide, /aria-label="Kod źródłowy na GitHubie"/);
    assert.match(plGuide, /aria-label="Tryb ciemny"/);
    assert.match(plGuide, /<script src="\.\.\/theme\.js"><\/script>/);
    assert.match(plGuide, /href="\.\.\/style\.css"/);
    assert.match(plGuide, /href="\.\.\/guide\.html" hreflang="en"/);

    assert.equal(fs.readFileSync(path.join(out, 'version.txt'), 'utf8'), 'deadbeef\n');
    assert.match(fs.readFileSync(path.join(out, '404.html'), 'utf8'), /href="\/style\.css"/);
    assert.match(fs.readFileSync(path.join(out, '404.html'), 'utf8'), /href="\/favicon\.svg"/);
    assert.match(fs.readFileSync(path.join(out, '404.html'), 'utf8'), /<script src="\/theme\.js">/);

    // A second build into the same, now non-empty, directory is refused.
    const again = await runBuild(['--docs', src, '--out', out], { GITHUB_API_URL: `http://127.0.0.1:${api.address().port}` });
    assert.equal(again.status, 1);
    assert.match(again.out, /not empty/);
  } finally {
    api.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('style.css: the dark colors from the system setting and from the switch are the same', () => {
  const css = fs.readFileSync(path.join(ROOT, 'scripts', 'docs-assets', 'style.css'), 'utf8');
  const vars = (block) => block.match(/--[a-z-]+: [^;]+;/g).join('\n');
  const fromSystem = css.match(/@media \(prefers-color-scheme: dark\) \{\n  :root:not\(\[data-theme="light"\]\) \{([^}]*)\}/);
  const fromSwitch = css.match(/\n:root\[data-theme="dark"\] \{([^}]*)\}/);
  assert.ok(fromSystem && fromSwitch, 'both dark color blocks are present');
  assert.equal(vars(fromSwitch[1]), vars(fromSystem[1]));
});

test('build fails with the API status when GitHub rejects the request', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-build-'));
  const api = await listen((req, res) => res.writeHead(401).end('{"message":"Bad credentials"}'));
  try {
    const r = await runBuild(['--out', path.join(tmp, 'site')], { GITHUB_API_URL: `http://127.0.0.1:${api.address().port}` });
    assert.equal(r.status, 1);
    assert.match(r.out, /HTTP 401/);
  } finally {
    api.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
