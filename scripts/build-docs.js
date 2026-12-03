#!/usr/bin/env node
// Builds the documentation site from docs/*.md into static HTML. Zero dependencies: Markdown is
// rendered by GitHub's own Markdown API (README-file rendering, output is sanitized), everything else
// is Node.js built-ins.
//
// Usage: node scripts/build-docs.js --out <empty dir> [--docs <docs dir>] [--ref <git ref for source links>]
// Environment: GITHUB_TOKEN (recommended, raises the API rate limit), GITHUB_API_URL (optional).

import fs from 'node:fs';
import path from 'node:path';

const STRINGS = {
  en: { label: 'unofficial', unofficial: 'Unofficial — not affiliated with MyDevil.net.', built: 'Built from', notFound: 'Page not found', back: 'Back to the documentation' },
  pl: { label: 'nieoficjalny', unofficial: 'Projekt nieoficjalny — niezwiązany z MyDevil.net.', built: 'Zbudowano z', notFound: 'Nie znaleziono strony', back: 'Wróć do dokumentacji' },
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(lt|gt|quot|amp);/g, (_, n) => ({ lt: '<', gt: '>', quot: '"', amp: '&' })[n]);
}

/** GitHub-style heading anchor: lower case, punctuation removed, each space becomes "-". */
function slug(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Gives every heading an id (with GitHub's -1, -2 … suffixes for duplicates) and a self-link. */
function addHeadingIds(html) {
  const seen = new Map();
  // GitHub may add attributes such as dir="auto"; only those without an id are kept.
  return html.replace(/<h([1-6])((?:\s+(?!id=)[a-z-]+="[^"]*")*)>([\s\S]*?)<\/h\1>/g, (_, level, attrs, inner) => {
    const base = slug(decodeEntities(inner.replace(/<[^>]*>/g, '')));
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    const id = n === 0 ? base : `${base}-${n}`;
    return `<h${level} id="${id}"${attrs}><a class="anchor" href="#${id}" aria-hidden="true">#</a>${inner}</h${level}>`;
  });
}

/**
 * Rewrites links in a rendered page:
 * - links to other docs pages (x.md, ../x.md#a) -> x.html,
 * - links to files outside docs/ (../SECURITY.md) -> the file on GitHub at the built ref,
 * - absolute URLs and in-page anchors are left alone.
 * A link to a .md file inside docs/ that is not a site page fails the build.
 */
function rewriteLinks(html, { pageFile, pages, repository, ref }) {
  const dir = path.posix.dirname(pageFile);
  return html.replace(/href="([^"]*)"/g, (whole, rawHref) => {
    const href = decodeEntities(rawHref);
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//')) return whole;
    const [target, hash = ''] = href.split(/(?=#)/);
    const repoPath = path.posix.normalize(path.posix.join('docs', dir, target));
    if (repoPath.startsWith('..')) throw new Error(`${pageFile}: link leaves the repository: ${href}`);
    if (!repoPath.startsWith('docs/')) {
      const url = `https://github.com/${repository}/blob/${encodeURIComponent(ref)}/${repoPath.split('/').map(encodeURIComponent).join('/')}`;
      return `href="${escapeHtml(url + hash)}"`;
    }
    const inDocs = repoPath.slice('docs/'.length);
    if (!inDocs.endsWith('.md') || !pages.has(inDocs)) {
      throw new Error(`${pageFile}: link to ${href} is not a page of the site (see docs/site.json)`);
    }
    const rel = path.posix.relative(dir, inDocs.replace(/\.md$/, '.html')) || path.posix.basename(inDocs).replace(/\.md$/, '.html');
    return `href="${escapeHtml(rel + hash)}"`;
  });
}

// README rendering wraps every heading in <div class="markdown-heading"> and puts GitHub's own permalink after it
// (an empty <a class="anchor"> whose id="user-content-…" only github.com's JavaScript resolves). addHeadingIds
// gives the heading a working id and anchor, so the wrapper and that extra focusable link are dropped first.
const GITHUB_HEADING =
  /<div class="markdown-heading"[^>]*>(<h([1-6])\b[^>]*>(?:(?!<\/h\2>)[\s\S])*<\/h\2>)<a\b[^>]*\bclass="anchor"[^>]*>(?:(?!<\/a>)[\s\S])*<\/a><\/div>/g;

function postProcess(html, opts) {
  return rewriteLinks(addHeadingIds(html.replace(GITHUB_HEADING, '$1')), opts)
    .replace(/<\/?markdown-accessiblity-table>/g, '');
}

// Mode 'markdown' renders like a README file on github.com. Mode 'gfm' renders like an issue comment and
// turns every newline inside a paragraph into <br>, which breaks the hard-wrapped docs mid-sentence.
// 'markdown' keeps tables and syntax highlighting but shows alerts (> [!NOTE]) as a plain blockquote and
// links footnotes to ids it does not emit, so test/docs.test.js keeps both out of the docs.
async function renderMarkdown(text, { apiUrl, token }) {
  const headers = { accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28' };
  if (token) headers.authorization = `Bearer ${token}`;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${apiUrl}/markdown`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text, mode: 'markdown' }),
      signal: AbortSignal.timeout(30000),
    });
    if (res.ok) return res.text();
    const body = (await res.text()).slice(0, 200);
    if (attempt >= 3 || (res.status < 500 && res.status !== 429)) {
      throw new Error(`GitHub Markdown API answered HTTP ${res.status}: ${body}`);
    }
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

function pageTitle(markdown, fallback) {
  const m = markdown.match(/^# (.+)$/m);
  return m ? m[1].replace(/[`*_]/g, '').trim() : fallback;
}

// The logo mark (docs/assets/logo.svg without the wordmark), inline so CSS colors it for light and dark mode:
// the previous release (dashed) and the new one on MyDevil (with horns).
const LOGO_MARK =
  '<svg class="logo-mark" viewBox="0 0 68 48" width="34" height="24" aria-hidden="true" focusable="false">' +
  '<circle class="logo-old" cx="22" cy="28" r="16" stroke-dasharray="5 4.4"/><circle class="logo-new" cx="46" cy="28" r="16"/>' +
  '<path class="logo-horns" d="M33.6 18.6C29.5 15 29 9 32 3.2C32.6 9 34.6 13 38.6 15.4ZM58.4 18.6C62.5 15 63 9 60 3.2C59.4 9 57.4 13 53.4 15.4Z"/></svg>';

function layout({ lang, langs, site, page, title, body, ref, pageFile }) {
  const t = STRINGS[lang.code] || STRINGS.en;
  const depth = pageFile.split('/').length - 1;
  const root = '../'.repeat(depth);
  const prefix = (l) => (l.dir ? `${l.dir}/` : '');
  const nav = lang.pages
    .map((p) => {
      const current = p === page ? ' aria-current="page"' : '';
      return `<li><a href="${root}${prefix(lang)}${p}.html"${current}>${escapeHtml(lang.titles[p])}</a></li>`;
    })
    .join('\n');
  const switcher = langs
    .map((l) =>
      l.code === lang.code
        ? `<strong>${escapeHtml(l.label)}</strong>`
        : `<a href="${root}${prefix(l)}${l.pages.includes(page) ? page : 'index'}.html" hreflang="${l.code}" lang="${l.code}">${escapeHtml(l.label)}</a>`,
    )
    .join(' | ');
  const short = ref.slice(0, 12);
  const source = `https://github.com/${site.repository}/tree/${encodeURIComponent(ref)}`;
  return `<!doctype html>
<html lang="${lang.code}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${escapeHtml(page === 'index' ? site.title : `${title} — ${site.title}`)}</title>
<link rel="stylesheet" href="${root}style.css">
<link rel="icon" href="${root}favicon.svg" type="image/svg+xml">
</head>
<body>
<header class="top">
<a class="brand" href="${root}${prefix(lang)}index.html" aria-label="${escapeHtml(site.title)}">${LOGO_MARK}<span class="brand-name">mydevil<span class="brand-accent">-deploy</span></span></a>
<span class="unofficial" title="${escapeHtml(t.unofficial)}">${escapeHtml(t.label)}</span>
<nav class="lang" aria-label="Language">${switcher}</nav>
</header>
<div class="layout">
<nav class="sidebar" aria-label="Documentation">
<ul>
${nav}
</ul>
</nav>
<main class="markdown-body">
${body}
</main>
</div>
<footer>${escapeHtml(t.unofficial)} ${escapeHtml(t.built)} <a href="${escapeHtml(source)}">${escapeHtml(site.repository)}@${escapeHtml(short)}</a>.</footer>
</body>
</html>
`;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!['--out', '--docs', '--ref'].includes(key) || argv[i + 1] === undefined) {
      throw new Error(`Usage: build-docs.js --out <dir> [--docs <dir>] [--ref <ref>] (bad argument: ${key})`);
    }
    args[key.slice(2)] = argv[i + 1];
  }
  if (!args.out) throw new Error('--out is required');
  return args;
}

async function build({ docsDir, outDir, ref, apiUrl, token, log = () => {} }) {
  const site = JSON.parse(fs.readFileSync(path.join(docsDir, 'site.json'), 'utf8'));
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(site.repository || '')) throw new Error('site.json: invalid repository');
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) throw new Error(`Output directory is not empty: ${outDir}`);

  const langs = site.languages.map((l) => ({ ...l, titles: {} }));
  const pages = new Set();
  for (const l of langs) {
    if (!/^[a-z]{2}$/.test(l.code) || !/^([a-z]{2})?$/.test(l.dir)) throw new Error(`site.json: invalid language ${l.code}`);
    for (const p of l.pages) {
      if (!/^[a-z0-9-]+$/.test(p)) throw new Error(`site.json: invalid page name ${p}`);
      pages.add(l.dir ? `${l.dir}/${p}.md` : `${p}.md`);
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const sources = new Map();
  for (const l of langs) {
    for (const p of l.pages) {
      const file = l.dir ? `${l.dir}/${p}.md` : `${p}.md`;
      const md = fs.readFileSync(path.join(docsDir, file), 'utf8');
      l.titles[p] = pageTitle(md, p);
      sources.set(file, { lang: l, page: p, md });
    }
  }

  for (const [file, { lang, page, md }] of sources) {
    log(`render ${file}`);
    const html = postProcess(await renderMarkdown(md, { apiUrl, token }), {
      pageFile: file,
      pages,
      repository: site.repository,
      ref,
    });
    const out = path.join(outDir, file.replace(/\.md$/, '.html'));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, layout({ lang, langs, site, page, title: lang.titles[page], body: html, ref, pageFile: file }));
  }

  fs.copyFileSync(path.join(import.meta.dirname, 'docs-assets', 'style.css'), path.join(outDir, 'style.css'));
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'docs', 'assets', 'favicon.svg'), path.join(outDir, 'favicon.svg'));
  // The config file schema, at the address its $id and the docs give (https://<site>/schema/v1.json).
  fs.mkdirSync(path.join(outDir, 'schema'));
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'schema', 'v1.json'), path.join(outDir, 'schema', 'v1.json'));
  const en = langs[0];
  const t = STRINGS[en.code] || STRINGS.en;
  // 404 page: absolute links, it can be served from any path.
  fs.writeFileSync(
    path.join(outDir, '404.html'),
    layout({ lang: en, langs: [en], site, page: '', title: t.notFound, ref, pageFile: '404.md', body: `<h1>${escapeHtml(t.notFound)}</h1>\n<p><a href="/">${escapeHtml(t.back)}</a></p>` }).replace(/href="(?!\/|https?:|#)/g, 'href="/'),
  );
  fs.writeFileSync(path.join(outDir, 'version.txt'), `${ref}\n`);
  return { pages: sources.size };
}

if (import.meta.main) {
  (async () => {
    const args = parseArgs(process.argv.slice(2));
    const result = await build({
      docsDir: path.resolve(args.docs || path.join(import.meta.dirname, '..', 'docs')),
      outDir: path.resolve(args.out),
      ref: args.ref || process.env.SOURCE_SHA || 'main',
      apiUrl: (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
      token: process.env.GITHUB_TOKEN || '',
      log: (m) => process.stdout.write(`${m}\n`),
    });
    process.stdout.write(`Built ${result.pages} pages into ${args.out}\n`);
  })().catch((err) => {
    process.stderr.write(`build-docs: ${err.message}\n`);
    process.exit(1);
  });
}

export { slug, addHeadingIds, rewriteLinks, postProcess, escapeHtml, build };
