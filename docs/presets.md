# Presets

A preset holds the settings for a common kind of site, so the config file only adds what is yours:

```json
{
  "$schema": "https://mydevil-deploy.hebda.dev/schema/v1.json",
  "preset": "node@1",
  "host": "s1.mydevil.net",
  "username": "login",
  "known_hosts": "s1.mydevil.net ssh-ed25519 AAAA…",
  "domain": "example.com"
}
```

## How presets work

- **Always with a version.** `"preset": "node@1"`, never just `"node"`. A published version never changes,
  so an upgrade of mydevil-deploy cannot change your deployment. Improvements come as a new version
  (`node@2`), which you pick yourself: [`config upgrade --preset node@2`](cli.md#upgrading-the-config-file) shows
  the differences and keeps the values of the old version unless you take the new ones.
- **Your settings win.** The preset sits right above the built-in defaults: the file, its environment, and
  command-line options or workflow inputs all override it (see [Which value wins](config.md#which-value-wins)).
  `config print --show-origin` marks its values as `preset node@1`. A list of yours replaces the preset's list;
  to add to it instead, include `"..."`, e.g. `"exclude": ["...", ".npmrc"]` (see
  [Lists: replace or extend](config.md#lists-replace-or-extend)).
- **Runtime versions.** A preset picks the Node.js, PHP or Python version its commands use, through
  [placeholders](config.md#runtime-versions-and-placeholders). Your own `runtime` overrides that version, e.g.
  `"runtime": { "php": "8.3" }` with `php@1`.
- **The website type is checked.** With `domain`, the deployment stops before the upload if the website in the
  DevilWEB panel is of another type than the preset is made for ([MDD-410](errors.md#mdd-410)).
- `preset` belongs to the top level of the file and applies to every environment.

## `static@1`

A site built in the workflow (Vite, Astro, Hugo…) and served as plain files from `public_html`. Build it in an
earlier step of the job; the contents of `dist/` are uploaded.

| Setting | Value |
|---|---|
| website type | `php` |
| `source` | `dist` |

## `php@1`

A PHP site in `public_html`. When the project has a `composer.json`, its dependencies are installed on the
server from `composer.lock`, with the chosen PHP, so `vendor/` is never uploaded. Choose the same PHP version
for the website in the DevilWEB panel as `runtime.php`: Composer installs packages for that version, and its
platform check stops the site when the website runs another one.

| Setting | Value |
|---|---|
| website type | `php` |
| `runtime` | `php` `8.4` |
| `exclude` | `.github/`, `vendor/` |
| `prepare_command` | `if test -f composer.json; then {composer} install --no-dev --optimize-autoloader --no-interaction; fi` |

## `node@1`

A Node.js application (a "Node.js" website, in `public_nodejs`). Dependencies are installed on the server
with the npm of the chosen Node.js version, and `devil` restarts the application after the swap. Choose the
same Node.js version in the DevilWEB panel as `runtime.node`: native modules are built for that version.

| Setting | Value |
|---|---|
| website type | `nodejs` |
| `runtime` | `node` `24` |
| `exclude` | `.github/`, `node_modules/` |
| `prepare_command` | `{npm} ci --omit=dev` |

The application needs a `package-lock.json` (for `npm ci`). If it is built first (TypeScript, Next.js), build
it in the workflow and upload the result, or add the build to your own `prepare_command`, e.g.
`{npm} ci && {npm} run build && {npm} prune --omit=dev`.

## `wordpress-theme@1` and `wordpress-plugin@1`

One theme or plugin of an existing WordPress site, uploaded into its own directory. That directory is inside the
web root, so it is synced in place (`strategy: sync`) instead of swapped as a release. `target` is required and
must be the theme's or plugin's directory: the website's default target would be the whole web root.

| Setting | Value |
|---|---|
| website type | `php` |
| `strategy` | `sync` |
| `exclude` | `.github/`, `node_modules/` |
| `target` | required, e.g. `domains/example.com/public_html/wp-content/themes/<name>` |

`wordpress-plugin@1` has the same settings, with `target` like
`domains/example.com/public_html/wp-content/plugins/<name>`. Add `delete: true` to remove files the theme or
plugin no longer has.

## `laravel@1`

A Laravel application in `public_html`. The whole application is uploaded, and a `.htaccess` in its root
(created on the server if the repository has none) sends every request into `public/`, so `.env`, `vendor/`
and `storage/` cannot be fetched from the web. Dependencies are installed on the server with the chosen PHP;
migrations run before the swap, the caches are built after it.

| Setting | Value |
|---|---|
| website type | `php` |
| `runtime` | `php` `8.4` |
| `exclude` | `.github/`, `vendor/`, `node_modules/`, `.env` |
| `shared` | `storage/`, `.env` |
| `prepare_command` | `{composer} install --no-dev --optimize-autoloader --no-interaction && if test -f .htaccess; then :; else printf '%s\n' 'RewriteEngine On' 'RewriteRule ^(?!public/)(.*)$ public/$1 [L]' > .htaccess; fi` |
| `migrate_command` | `{php} artisan migrate --force` |
| `after_activate_command` | `{php} artisan config:cache && {php} artisan route:cache && {php} artisan view:cache && {php} artisan queue:restart` |

Before the first deployment:

1. Set the website's PHP version in the DevilWEB panel to `runtime.php` (8.4), as with `php@1`.
2. Put the production `.env` on the server, at `domains/example.com/public_html.shared/.env` (mode `600`).
   The local `.env` is never uploaded.
3. Let PHP read the shared directory: `php_openbasedir`, as described in [Shared paths](atomic.md#shared-paths).
   The first deployment prints the exact command.
4. Build front-end assets (Vite) in the workflow before the deployment; `public/build/` is uploaded with the rest.

Add a database backup before the migrations with `db_backup` (see [Database migrations](migrations.md)).

## Not yet verified on a server

The layout of `wordpress@1` is checked on a MyDevil server: files of the release and uploads through the shared
link are served, the linked `wp-config.php` is not, and PHP reads the shared directory once `php_openbasedir`
lists it (shown with `laravel@1`). A whole WordPress site has not been deployed with it yet, so try it on a test
subdomain first.

## `wordpress@1`

A whole WordPress site kept in the repository: core, themes and plugins. `wp-config.php` and
`wp-content/uploads/` stay on the server, shared by all releases, and the local copies are never uploaded.
A first deployment into an existing site (with `adopt`) takes both from it.

| Setting | Value |
|---|---|
| website type | `php` |
| `exclude` | `.github/`, `wp-config.php`, `wp-content/uploads/`, `wp-content/cache/`, `wp-content/upgrade/` |
| `shared` | `wp-content/uploads/`, `wp-config.php` |

Each deployment replaces the code, so updates made in the admin panel are lost with the next one. Install and
update WordPress, themes and plugins in the repository, and turn the panel's updates off in `wp-config.php`:
`define('DISALLOW_FILE_MODS', true);`. As with Laravel, PHP needs `php_openbasedir` for the shared directory.

## `django@1`

A Django application (a "Python" website, in `public_python`). Each release gets its own virtual environment
(`venv/`), built on the server with the chosen Python. The numbered Pythons on MyDevil have no pip, so the venv
is made without one and filled by the server's pip (`pip --python`). Static files are collected into
`public/static/`, migrations run before the swap, and `devil` restarts the application after it.

| Setting | Value |
|---|---|
| website type | `python` |
| `runtime` | `python` `3.13` |
| `exclude` | `.github/`, `venv/`, `.venv/`, `__pycache__/`, `.env`, `public/media/`, `public/static/` |
| `shared` | `public/media/`, `.env` |
| `prepare_command` | `if test -f passenger_wsgi.py; then :; else echo 'django@1 needs passenger_wsgi.py in the project root' >&2; exit 1; fi && {python} -m venv --clear --without-pip venv && /usr/local/bin/pip --python venv/bin/python install --no-input --disable-pip-version-check -r requirements.txt && venv/bin/python manage.py collectstatic --noinput` |
| `migrate_command` | `venv/bin/python manage.py migrate --noinput` |

Keep this `passenger_wsgi.py` in the project root, with your settings module. It runs the application with the
release's venv, found next to the file itself, so a release keeps working after the swap renames its directory:

```python
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
VENV_PYTHON = os.path.join(HERE, "venv", "bin", "python")

# Passenger starts the website's Python; run again with the release's venv (the Python of runtime.python).
if sys.prefix == sys.base_prefix and os.path.exists(VENV_PYTHON):
    os.execl(VENV_PYTHON, VENV_PYTHON, *sys.argv)

sys.path.insert(0, HERE)
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "mysite.settings")

from django.core.wsgi import get_wsgi_application  # noqa: E402

application = get_wsgi_application()
```

In `settings.py`, set `STATIC_ROOT = BASE_DIR / "public" / "static"` and `MEDIA_ROOT = BASE_DIR / "public" / "media"`:
MyDevil serves `public/` directly. Read secrets from `.env` (e.g. with `django-environ`), and put the production
`.env` on the server at `domains/example.com/public_python.shared/.env` (mode `600`). The local `.env` is never
uploaded.
