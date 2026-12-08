# Atomic deployments (near zero-downtime)

MyDevil has no built-in maintenance mode, and a plain rsync replaces files one by one. With `strategy: atomic`
every deployment is a new release, prepared next to the live one and swapped in only when it is complete:

1. rsync uploads to `<target>.releases/<id>/`, where `<id>` is the time and four random characters, e.g.
   `20261201-101500-ab12`. Unchanged files are copied on the server from the live directory (`--copy-dest`), so
   only changed files travel over the network.
2. Everything matching `exclude` (e.g. `uploads/`, `node_modules/`, `.env`) is copied from the live release into
   the new one, so excluded paths belong to the server exactly as in the default mode. Paths in `preserve` are
   copied too, and their server copy replaces the uploaded one. The release marker (`.mydevil-deploy/`) is never
   copied: it describes the live release only.
3. `prepare_command` runs **inside the new release**, before anything goes live — e.g. `npm ci`
   no longer modifies `node_modules` under the running application. If it fails, the live site is untouched.
4. Two renames swap the directories: the live `<target>` moves to `<target>.releases/<its id>`, and the new
   release takes its place. The site is unavailable only between the two renames (milliseconds). If the second
   rename fails, the previous release is moved back.
5. `after_activate_command` runs in the live directory (e.g. `php artisan queue:restart`). With `domain`
   set, Node.js, Python and Ruby apps are restarted; `health_url` then requests the site from the runner, so the first visitor does not pay for
   the cold start. It doubles as a smoke test: the answer must match `health_expect` (default 2xx/3xx); 5xx is
   retried while the app starts, and any other mismatch (e.g. a 404 after a broken deployment) fails at once.

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          target: domains/example.com/public_nodejs
          strategy: atomic
          exclude: |
            .github/
            node_modules/
          preserve: |
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev   # runs in the new release; npm of the site's Node.js
          domain: example.com
          health_url: https://example.com/
```

**Before you switch it on:**

- **Server-only files that are not excluded are dropped.** Anything on the server that matches `exclude` is
  carried over; any other file that is not part of the upload disappears with the swap (it stays in the previous
  release in `<target>.releases`). Run a `dry_run` first: it lists exactly which files would be deleted.
- **Carried-over data is copied, not linked**, so build steps in the new release can never modify the running one.
  Large or frequently written directories (user uploads, SQLite databases) are therefore better kept outside the
  release directory, e.g. in `domains/example.com/storage`: they are copied on every deployment, and files written
  into them while a deployment runs end up in the previous release instead of the new one.
- **Exclude patterns are limited** in atomic mode to letters, digits and `. _ @ + - * ? / [ ]`, because they are
  reused in a command on the server.
- **No absolute paths to the new release.** `prepare_command` runs in `<target>.releases/<id>`; anything that
  bakes the current absolute path into generated files (e.g. framework config caches, a Python virtualenv) would
  point to a directory that no longer exists after the swap. Generate such files in `after_activate_command`,
  at runtime, or with relative paths.
- **Rollback**: the previous release is ready in `<target>.releases`; making it live again is instant and needs
  no upload — see [Rollback](rollback.md). When a step after the swap fails (e.g. the health check), the
  deployment does it by itself ([Automatic rollback](rollback.md#automatic-rollback)). Or redeploy an older tag
  (see the release example above).
- **Set `domain` for Node.js, Python and Ruby apps.** On a MyDevil server (checked in December 2026) PHP and
  static sites serve the new release right after the swap, but an app keeps running its old code until it is
  restarted; with `domain` that restart happens automatically.
- **The target must be the web root itself** (e.g. `domains/example.com/public_html`) or lie outside any web root.
  A target nested inside `public_*` is rejected, because `<target>.releases` would be publicly accessible.
- **Commands already run inside the new release.** If you switch an existing workflow to `strategy: atomic`, remove
  any `cd` to the live directory from `prepare_command` and `migrate_command`. Otherwise they would modify the
  running site instead of the new release; the action refuses commands that mention the live directory.
- `atomic` implies an exact copy (like `delete: true`) and uses the same safety check for shallow paths.

## Releases and disk usage

```text
domains/example.com/
  public_html/                    the live release (a real directory)
  public_html.releases/
    20261201-101500-ab12/         earlier releases, oldest first
    20261201-120000-cd34/
```

- **`keep_releases`** (default 2) is how many earlier releases stay. Before each upload the oldest ones are
  removed, so the server never holds more than `keep_releases + 1` copies of the site: during a deployment
  the live release, the kept ones and the new one. MyDevil's file system does not share blocks between
  copies, so every release costs its full size; keep large data out of the release (`exclude`).
- **A release whose upload or commands failed** is left in `<target>.releases` until the next deployment
  removes it; it never went live.
- **Every release has its id in the marker** (`.mydevil-deploy/release.json`), and the action returns it as the
  `release_id` [output](inputs.md#outputs).
- **Directories from earlier versions of this tool** (`<target>.next`, `<target>.prev`) are no longer used. A
  deployment reports them with the command that removes them, but never removes them itself.
- **The layout is stable from 1.0**: `<target>.releases/<id>` (ids `YYYYMMDD-HHMMSS-xxxx`), `<target>.shared`,
  `<target>.lock`, `<target>.pre-mydevil-deploy` and the marker `.mydevil-deploy/release.json` keep their names
  and meaning, so your own scripts may rely on them (for example on files in `<target>.shared`).

## Shared paths

Data that must survive every deployment and should not be copied each time (user uploads, Laravel's
`storage/`, SQLite databases, a `.env` that lives only on the server) belongs in `shared`:

```yaml
          shared: |
            storage/
            public/uploads/
            .env
```

- The data lives in `<target>.shared/` (next to the web root, never in it). Every release gets a symlink in its
  place, so a deployment copies nothing and loses nothing, and every release (including the previous one after
  a rollback) sees the same data.
- **The first deployment** fills `<target>.shared/<path>` from the live release; if the live release does not have
  it, from the upload (e.g. the `storage/` skeleton committed to the repository). The live release keeps working
  on its own copy until the swap. Once `<target>.shared/<path>` exists, it always wins over the upload.
- A trailing `/` marks a directory, which is created empty if it exists nowhere yet. A file that exists nowhere
  (e.g. a log) is linked anyway, and the application creates it through the link.
- The links are absolute and point to the physical path of your home directory (`/usr/home/<login>/…`), because
  a release moves between `<target>.releases/<id>` and the target, and a relative link would break.
- Shared paths are never carried over as excluded paths, and a path cannot be both in `shared` and in `preserve`.
  Neither of them may include the release marker `.mydevil-deploy/`, which belongs to one release only.
- **PHP websites** read files only inside the directories that the `php_openbasedir` option lists, by default the
  web root alone. The deployment that creates `<target>.shared` prints the command that adds it, for example:

  ```bash
  devil www options example.com php_openbasedir /usr/home/<login>/domains/example.com/public_html:/usr/home/<login>/domains/example.com/public_html.shared
  ```

  Run it once on the server. PHP picks the change up after about 5 minutes; until then the site cannot read the
  shared files, so make that first deployment when a short outage is acceptable, or run the command before it.
  Node.js, Python and Ruby apps and static files need nothing: the web server and the apps follow the links.

## First deployment, the lock and the release marker

`strategy: atomic` is the default. Every release gets a marker, `.mydevil-deploy/release.json` (id, time, tool
version, strategy, commit). A directory whose name starts with a dot is not served by MyDevil's web server.

- **The first deployment into a directory without the marker** stops if the directory has files, and lists them:
  files that are neither in the source nor in `exclude` would be gone after the second deployment. Add what the
  server must keep (e.g. `wp-content/uploads/`) to `exclude`, or set `adopt: true` once: the directory is first
  copied to `<target>.pre-mydevil-deploy`, which the tool never deletes. An empty or missing directory needs
  nothing.
- **Only one deployment at a time.** `preflight` creates `<target>.lock` (next to the target, never inside it). A
  second deployment stops with the owner and the time of the first. The lock is removed at the end, after a failure
  and when the job is cancelled. If a deployment was killed and left it behind, remove it with
  `mydevil-deploy unlock --force` (see [CLI](cli.md)).
