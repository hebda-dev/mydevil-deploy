// @ts-check
// The settings registry: every deployment setting once, with its action input, CLI option and short
// descriptions. The CLI's options, --help and config file keys come from here; tests check that action.yml
// and the docs agree with it. Names are the action input names (snake_case; --kebab-case on the CLI).
import { MddError } from './errors.js';

/**
 * @typedef {object} Setting
 * @property {string} name the action input and config file key
 * @property {'string' | 'boolean' | 'list'} type list: one item per line in the action, a repeatable CLI option,
 *   a JSON array in the config file
 * @property {readonly string[]} [values] the only values of a string setting (the enum of the JSON Schema); when
 *   they include "true" and "false", the config file may also give those as JSON booleans
 * @property {{ minimum: number, maximum: number }} [integer] a whole number in this range: the config file may give
 *   it as a JSON number or as a string
 * @property {string} [default] the value used when no layer sets it (decision M3-D3: never in action.yml, whose
 *   defaults are all empty, because the runner passes them as if the user had set them)
 * @property {boolean} [secret] never accepted from a config file or the command line
 * @property {boolean} [actionOnly] an action input only: the CLI has a command or an option of its own instead
 *   (rollback, --config, --env), so it is not accepted from a config file either
 * @property {boolean} [cliCustom] the CLI takes it through an option of its own (known_hosts: --known-hosts <file>),
 *   not --<name>; a config file may still contain it
 * @property {{ required: boolean, default: string, description: string }} action the input in action.yml
 * @property {{ short?: string, arg?: string, help: string[] | null } | null} cli the option --<kebab-name>;
 *   help: lines for --help ({defaultExcludes} is filled in), null when listed in a combined line; null when
 *   the setting is not a CLI option
 * @property {{ en: string, pl: string }} summary one line for the docs tables and the init wizard (Markdown)
 */

/** @type {readonly Setting[]} */
const SETTINGS = Object.freeze([
  {
    name: 'host',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'SSH server of MyDevil, SMALL.PL or hostUNO, e.g. s1.mydevil.net, s1.small.pl or s1.hostuno.com',
    },
    cli: { arg: '<host>', help: ['SSH server, e.g. s1.mydevil.net, s1.small.pl, s1.hostuno.com,', 'or a Host alias from ~/.ssh/config (not with MYDEVIL_SSH_KEY)'] },
    summary: {
      en: 'e.g. `s1.mydevil.net`, `s1.small.pl` or `s1.hostuno.com`',
      pl: 'np. `s1.mydevil.net`, `s1.small.pl` albo `s1.hostuno.com`',
    },
  },
  {
    name: 'port',
    type: 'string',
    integer: { minimum: 1, maximum: 65535 },
    default: '22',
    action: {
      required: false,
      default: '',
      description:
        'SSH port. Default: 22.',
    },
    cli: { arg: '<port>', help: ['SSH port (default 22)'] },
    summary: {
      en: 'SSH port',
      pl: 'port SSH',
    },
  },
  {
    name: 'username',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Login of the hosting account, as in the DevilWEB panel',
    },
    cli: { short: 'u', arg: '<login>', help: ['Login of the hosting account'] },
    summary: {
      en: 'login of the hosting account',
      pl: 'login konta hostingu',
    },
  },
  {
    name: 'ssh_private_key',
    type: 'string',
    secret: true,
    action: {
      required: true,
      default: '',
      description:
        'SSH private key (pass it via secrets!). Preferably a dedicated, passphrase-less ed25519 key used only for deployment.',
    },
    cli: null,
    summary: {
      en: 'private key (no passphrase), from `secrets`',
      pl: 'klucz prywatny (bez hasła), z `secrets`',
    },
  },
  {
    // Public data (decision M3-D2): it may be in a config file, which then pins the host key in the repository.
    name: 'known_hosts',
    type: 'string',
    cliCustom: true,
    action: {
      required: false,
      default: '',
      description:
        'known_hosts entry/entries for the server (pass via vars or secrets, or put it in the config file: it is public). Host key verification is always strict.',
    },
    cli: null,
    summary: {
      en: 'server known_hosts entry/entries',
      pl: 'wpis(y) known_hosts serwera',
    },
  },
  {
    name: 'source',
    type: 'string',
    default: '.',
    action: {
      required: false,
      default: '',
      description:
        'Local directory (relative to GITHUB_WORKSPACE) to upload. Its contents are uploaded. Default: . (the whole workspace).',
    },
    cli: { arg: '<dir>', help: ['Local directory to upload, inside the current directory (default .)'] },
    summary: {
      en: 'directory in the workspace; its **contents** are uploaded',
      pl: 'katalog w workspace; wysyłana jest jego **zawartość**',
    },
  },
  {
    name: 'source_git',
    type: 'boolean',
    default: 'false',
    action: {
      required: false,
      default: '',
      description:
        'Upload the last commit of source (git archive HEAD; export-ignore in .gitattributes applies) instead of the files on disk. Untracked files are never uploaded; tracked files with uncommitted changes stop the deployment. The commit goes into the release marker. Default: false.',
    },
    cli: { help: ['Upload the last commit of the source (git archive HEAD), not the files on', 'disk; uncommitted changes stop it unless --allow-dirty'] },
    summary: {
      en: 'upload the last commit of `source` (`git archive HEAD`) instead of the files on disk',
      pl: 'wyślij ostatni commit katalogu `source` (`git archive HEAD`) zamiast plików z dysku',
    },
  },
  {
    name: 'domain',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'The website as in the DevilWEB panel, e.g. example.com. It is looked up with "devil www list" before anything changes on the server, and sets the defaults of target (the site\'s public directory), restart and health_url (https://<domain>/).',
    },
    cli: { arg: '<domain>', help: ['Website as in the DevilWEB panel; sets the defaults of', 'target, restart and health_url'] },
    summary: {
      en: 'website as in the DevilWEB panel, e.g. `example.com`; sets the defaults of `target`, `restart` and `health_url`',
      pl: 'strona tak jak w panelu DevilWEB, np. `example.com`; ustala domyślne `target`, `restart` i `health_url`',
    },
  },
  {
    name: 'target',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Target directory on the server, relative to $HOME (e.g. domains/example.com/public_nodejs) or absolute. Optional with domain: it then defaults to the site\'s public directory.',
    },
    cli: { arg: '<dir>', help: ['Target directory on the server, relative to $HOME or absolute'] },
    summary: {
      en: 'server directory, relative to `$HOME` or absolute; with `domain` defaults to the site\'s public directory',
      pl: 'katalog na serwerze, względny do `$HOME` lub absolutny; z `domain` domyślnie katalog publiczny strony',
    },
  },
  {
    name: 'strategy',
    type: 'string',
    values: ['atomic', 'sync'],
    default: 'atomic',
    action: {
      required: false,
      default: '',
      description:
        'How files go live: "atomic" uploads a new release to "<target>.releases/<id>" (unchanged files are copied on the server), runs prepare_command and migrate_command there, then swaps it with the live directory, which moves into "<target>.releases" (keep_releases of them are kept); paths matching exclude are copied over from the live release, other files that exist only on the server are dropped, exclude patterns may then only contain letters, digits and . _ @ + - * ? / [ ], and the target must not be nested inside a web root (public_*). "sync" uploads straight into the target. The first atomic deployment into a directory that this tool did not create stops, unless adopt is set. Default: atomic.',
    },
    cli: { arg: '<atomic|sync>', help: ['atomic: upload a release to <target>.releases/<id> and swap it in (earlier', 'ones kept there); sync: upload into the target (default atomic)'] },
    summary: {
      en: '`atomic`: upload a new release to `<target>.releases/<id>`, then swap directories — see [Atomic deployments](atomic.md); `sync`: upload straight into the target',
      pl: '`atomic`: wysyłka nowego wydania do `<target>.releases/<id>`, potem podmiana katalogów — patrz [Deploy atomowy](atomic.md); `sync`: wysyłka prosto do katalogu docelowego',
    },
  },
  {
    name: 'keep_releases',
    type: 'string',
    integer: { minimum: 1, maximum: 20 },
    action: {
      required: false,
      // Empty, not '2': the runner passes a default even when the input is not set, and keep_releases with
      // strategy sync is an error. The deployment uses 2 when it is empty.
      default: '',
      description:
        'strategy atomic only: how many earlier releases stay in "<target>.releases" for a rollback (1-20, default 2). Each one is a full copy of the site; the oldest are removed before the upload.',
    },
    cli: { arg: '<n>', help: ['strategy atomic: earlier releases kept for a rollback (default 2)'] },
    summary: {
      en: '`strategy: atomic` only: earlier releases kept in `<target>.releases` (1–20); each is a full copy of the site',
      pl: 'tylko `strategy: atomic`: liczba poprzednich wydań w `<target>.releases` (1–20); każde to pełna kopia strony',
    },
  },
  {
    name: 'rollback_on_failure',
    type: 'string',
    values: ['true', 'false'],
    action: {
      required: false,
      // Empty, not 'true': the deployment reads empty as true, and the CLI then needs no negated flag.
      default: '',
      description:
        'strategy atomic only: when after_activate_command, the restart or the health check fails after the swap, make the previous release live again (then run those steps for it, without another rollback). "true" (the default) or "false". The job fails either way.',
    },
    cli: { arg: '<true|false>', help: ['strategy atomic: roll back when a step after the swap fails', '(default true)'] },
    summary: {
      en: '`strategy: atomic` only: `true` (default) or `false` — roll back when a step after the swap fails; see [Automatic rollback](rollback.md#automatic-rollback)',
      pl: 'tylko `strategy: atomic`: `true` (domyślnie) albo `false` — rollback, gdy krok po podmianie się nie uda; zob. [Automatyczny rollback](rollback.md#automatyczny-rollback)',
    },
  },
  {
    name: 'adopt',
    type: 'boolean',
    default: 'false',
    action: {
      required: false,
      default: '',
      description:
        'Allow the first atomic deployment into a directory that this tool did not create (it has no .mydevil-deploy marker). Its current content is first copied to "<target>.pre-mydevil-deploy", which the tool never deletes. Needed only once. Default: false.',
    },
    cli: { help: ['Allow the first atomic deployment into an existing directory', '(a copy is kept in <target>.pre-mydevil-deploy)'] },
    summary: {
      en: 'allow the first atomic deployment into a directory not created by this tool; a copy is kept in `<target>.pre-mydevil-deploy`',
      pl: 'zgoda na pierwszy atomowy deploy do katalogu, którego nie utworzyło narzędzie; kopia zostaje w `<target>.pre-mydevil-deploy`',
    },
  },
  {
    name: 'delete',
    type: 'boolean',
    default: 'false',
    action: {
      required: false,
      default: '',
      description:
        'strategy sync only: delete files on the server that do not exist in the source (rsync --delete). Default: false.',
    },
    cli: { help: ['Sync only: delete files on the server that do not exist in the source'] },
    summary: {
      en: '`strategy: sync` only: delete files missing from the source (`--delete-after`)',
      pl: 'tylko `strategy: sync`: usuń pliki nieobecne w źródle (`--delete-after`)',
    },
  },
  {
    name: 'exclude',
    type: 'list',
    default: '.github/\n',
    action: {
      required: false,
      default: '',
      description:
        'rsync --exclude patterns, one per line. Setting this replaces the default list (or the preset\'s); a line "..." keeps that list in its place. .git is always excluded; patterns starting with !, + or - (rsync rule syntax) are rejected. Default: .github/.',
    },
    cli: { arg: '<pattern>', help: ['rsync --exclude pattern; repeatable. Replaces the default ({defaultExcludes})', 'or the preset\'s list; "..." keeps that list. .git is always excluded'] },
    summary: {
      en: 'rsync patterns, one per line; replaces the default (or the preset\'s list), unless one line is `...`, which keeps it. `.git` is **always** excluded; patterns starting with `!`, `+` or `-` (rsync rule syntax) are rejected',
      pl: 'wzorce rsync, po jednym w linii; zastępują domyślne (albo listę presetu), chyba że jedna linia to `...`, która ją zachowuje. `.git` jest wykluczany **zawsze**; wzorce zaczynające się od `!`, `+` lub `-` (składnia reguł rsync) są odrzucane',
    },
  },
  {
    name: 'allow_files',
    type: 'list',
    action: {
      required: false,
      default: '',
      description:
        'Files the upload guard lets through, one pattern per line, relative to source (* within a name, ** across directories; a pattern without / matches the name anywhere). The guard stops a deployment that would upload files looking like secrets (.env, *.pem, *.key, id_rsa, *.sql, *.sqlite, *.bak, ...) to a public directory.',
    },
    cli: { arg: '<pattern>', help: ['Let this file through the upload guard (e.g. public/key.pem); repeatable'] },
    summary: {
      en: 'files the [upload guard](security.md#upload-guard) lets through, one pattern per line (`*`, `**`), relative to `source`',
      pl: 'pliki, które [strażnik uploadu](security.md#strażnik-uploadu) przepuszcza, po jednym wzorcu w linii (`*`, `**`), względem `source`',
    },
  },
  {
    name: 'shared',
    type: 'list',
    action: {
      required: false,
      default: '',
      description:
        'strategy atomic only: paths relative to target that every release shares, one per line (e.g. storage/, public/uploads/, .env; a trailing / marks a directory). They live in "<target>.shared" and each release links to them, so they are never copied or lost on a deployment; the first deployment seeds them from the live release, else from the upload. A PHP website needs php_openbasedir to list "<target>.shared" (see the docs).',
    },
    cli: { arg: '<path>', help: ['strategy atomic: path every release links to in <target>.shared', '(e.g. storage/ or .env); repeatable'] },
    summary: {
      en: '`strategy: atomic` only: paths every release links to in `<target>.shared` (e.g. `storage/`, `.env`), one per line — see [Shared paths](atomic.md#shared-paths)',
      pl: 'tylko `strategy: atomic`: ścieżki, do których każde wydanie ma symlink w `<target>.shared` (np. `storage/`, `.env`), po jednej w linii — patrz [Ścieżki wspólne](atomic.md#ścieżki-wspólne)',
    },
  },
  {
    name: 'preserve',
    type: 'list',
    action: {
      required: false,
      default: '',
      description:
        'Atomic mode only: paths relative to target whose server copy replaces the uploaded one (e.g. .env), one per line. Excluded paths are carried over automatically.',
    },
    cli: { arg: '<path>', help: ['strategy atomic: server copy of this path wins (e.g. .env); repeatable'] },
    summary: {
      en: 'atomic mode: paths whose server copy replaces the uploaded one (e.g. `.env`), one per line; excluded paths are carried over automatically',
      pl: 'tryb atomowy: ścieżki, których wersja z serwera zastępuje wersję z uploadu (np. `.env`), po jednej w linii; wykluczone ścieżki są przenoszone automatycznie',
    },
  },
  {
    name: 'dry_run',
    type: 'boolean',
    default: 'false',
    action: {
      required: false,
      default: '',
      description:
        'Only show the plan: which steps would run or be skipped and why, what the guards found and which files would change (rsync --dry-run). The server is only read. Default: false.',
    },
    cli: { short: 'n', help: ['Only show what would change'] },
    summary: {
      en: 'preview changes only',
      pl: 'tylko podgląd zmian',
    },
  },
  {
    name: 'prepare_command',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Optional command run on the server after syncing (e.g. "cd domains/example.com/public_nodejs && /usr/local/bin/npm24 ci --omit=dev"; use the npm of the Node.js version the site runs). With strategy atomic it runs inside the new release directory before the swap, so it must not cd into the live directory. Never interpolate untrusted GitHub context data or secrets here — keep secrets in a .env file on the server!',
    },
    cli: { arg: '<cmd>', help: ['e.g. "/usr/local/bin/npm24 ci --omit=dev"'] },
    summary: {
      en: 'command run on the server after syncing (atomic mode: inside the new release in `<target>.releases`, before the swap)',
      pl: 'komenda wykonywana na serwerze po synchronizacji (tryb atomowy: w nowym wydaniu w `<target>.releases`, przed podmianą)',
    },
  },
  {
    name: 'migrate_command',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Optional command that applies database migrations on the server (e.g. "/usr/local/bin/npx24 prisma migrate deploy", "php artisan migrate --force"). Runs after prepare_command; with strategy atomic inside the new release, before the swap. Never interpolate untrusted GitHub context data or secrets here — keep secrets in a .env file on the server!',
    },
    cli: { arg: '<cmd>', help: ['e.g. "/usr/local/bin/npx24 prisma migrate deploy"'] },
    summary: {
      en: 'migration command run on the server — see [Database migrations](migrations.md)',
      pl: 'komenda migracji uruchamiana na serwerze — patrz [Migracje bazy danych](migrations.md)',
    },
  },
  {
    name: 'db_backup',
    type: 'string',
    values: ['none', 'mysql', 'postgresql'],
    default: 'none',
    action: {
      required: false,
      default: '',
      description:
        'Back up the database right before migrate_command: none, mysql or postgresql. Credentials are read on the server from ~/.my.cnf or ~/.pgpass, never passed through GitHub. Default: none.',
    },
    cli: { arg: '<engine>', help: ['none | mysql | postgresql — backup right before migrations'] },
    summary: {
      en: '`mysql` or `postgresql`: dump the database right before `migrate_command`',
      pl: '`mysql` lub `postgresql`: zrzut bazy tuż przed `migrate_command`',
    },
  },
  {
    name: 'db_host',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Database host for the backup, e.g. mysql1.mydevil.net or pgsql1.mydevil.net.',
    },
    cli: { help: null },
    summary: {
      en: 'e.g. `mysql1.mydevil.net`, `pgsql1.mydevil.net`',
      pl: 'np. `mysql1.mydevil.net`, `pgsql1.mydevil.net`',
    },
  },
  {
    name: 'db_name',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Database name for the backup.',
    },
    cli: { help: null },
    summary: {
      en: 'database name',
      pl: 'nazwa bazy',
    },
  },
  {
    name: 'db_user',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Database user for the backup (defaults to db_name).',
    },
    cli: { help: null },
    summary: {
      en: 'database user',
      pl: 'użytkownik bazy',
    },
  },
  {
    name: 'db_backup_dir',
    type: 'string',
    default: 'mydevil-deploy-backups',
    action: {
      required: false,
      default: '',
      description:
        'Backup directory relative to the home directory; must not be inside a web root (public_*). Default: mydevil-deploy-backups.',
    },
    cli: { help: null },
    summary: {
      en: 'relative to the home directory, never inside `public_*`',
      pl: 'względem katalogu domowego, nigdy w `public_*`',
    },
  },
  {
    name: 'db_backup_keep',
    type: 'string',
    integer: { minimum: 1, maximum: 1000 },
    default: '10',
    action: {
      required: false,
      default: '',
      description:
        'Number of newest backups of this database to keep. Default: 10.',
    },
    cli: { help: null },
    summary: {
      en: 'newest backups to keep per database',
      pl: 'liczba najnowszych kopii każdej bazy do zachowania',
    },
  },
  {
    name: 'after_activate_command',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Optional command run on the server after the new files are live (e.g. "php artisan queue:restart"). With strategy atomic it runs inside the live directory, after the swap. Never interpolate untrusted GitHub context data or secrets here — keep secrets in a .env file on the server!',
    },
    cli: { arg: '<cmd>', help: ['e.g. "php artisan queue:restart" (after the files are live)'] },
    summary: {
      en: 'command run on the server after the new files are live (atomic: in the live directory, after the swap)',
      pl: 'komenda wykonywana na serwerze, gdy nowe pliki już działają (tryb atomowy: w działającym katalogu, po podmianie)',
    },
  },
  {
    name: 'restart',
    type: 'string',
    values: ['auto', 'true', 'false'],
    default: 'auto',
    action: {
      required: false,
      default: '',
      description:
        'Restart the app with "devil www restart <domain>": "auto" does it for Node.js, Python and Ruby websites and skips it for others (devil cannot restart them); "true" requires such a website; "false" never restarts. Needs domain. Default: auto.',
    },
    cli: { arg: '<auto|true|false>', help: ['devil www restart <domain>: auto (Node.js, Python, Ruby sites),', 'true or false (default auto)'] },
    summary: {
      en: '`auto`: `devil www restart <domain>` for Node.js, Python and Ruby websites, skipped for others; `true` or `false`',
      pl: '`auto`: `devil www restart <domena>` dla stron Node.js, Python i Ruby, dla innych pominięty; `true` albo `false`',
    },
  },
  {
    name: 'health_url',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Optional URL requested from the runner after deployment (and restart): a health check that also triggers the cold start. Redirects are followed and the response must match health_expect. 5xx and network errors are retried (the app may still be starting); any other mismatch fails at once. With domain it defaults to https://<domain>/; "off" disables it.',
    },
    cli: { arg: '<url>', help: ['Request this URL afterwards (cold start + health check)'] },
    summary: {
      en: 'URL requested after deployment as a health check (also triggers the cold start); must match `health_expect` (5xx retried, other mismatches fail at once); with `domain` defaults to `https://<domain>/`, `off` disables it',
      pl: 'URL odpytywany po deployu jako health check (wywołuje też zimny start); odpowiedź musi pasować do `health_expect` (5xx ponawiane, inne niezgodności od razu błąd); z `domain` domyślnie `https://<domain>/`, `off` wyłącza',
    },
  },
  {
    name: 'health_expect',
    type: 'string',
    default: '200-399',
    action: {
      required: false,
      default: '',
      description:
        'What health_url must answer: a status code or range (e.g. 200 or 200-399), or a text that the response body must contain (with a 2xx/3xx status). Default: 200-399.',
    },
    cli: { arg: '<code|text>', help: ['Status code or range (default 200-399), or text the page must contain'] },
    summary: {
      en: 'status code or range (e.g. `200`, `200-399`), or a text the page must contain',
      pl: 'kod lub zakres kodów (np. `200`, `200-399`) albo tekst, który strona musi zawierać',
    },
  },
  {
    name: 'config',
    type: 'string',
    actionOnly: true,
    action: {
      required: false,
      default: '',
      description:
        'Config file, relative to GITHUB_WORKSPACE (see https://mydevil-deploy.hebda.dev/config.html). Inputs set in the workflow override it. Default: mydevil-deploy.json, read when it exists.',
    },
    cli: null,
    summary: {
      en: 'config file in the workspace — see [Config file](config.md); default `mydevil-deploy.json`, read when it exists',
      pl: 'plik konfiguracyjny w workspace — zob. [Plik konfiguracyjny](config.md); domyślnie `mydevil-deploy.json`, czytany, jeśli istnieje',
    },
  },
  {
    name: 'env',
    type: 'string',
    actionOnly: true,
    action: {
      required: false,
      default: '',
      description:
        'Environment of the config file to use; needed when it has several.',
    },
    cli: null,
    summary: {
      en: 'environment of the config file; needed when it has several',
      pl: 'środowisko z pliku konfiguracyjnego; wymagane, gdy jest ich kilka',
    },
  },
  {
    name: 'command',
    type: 'string',
    actionOnly: true,
    action: {
      required: false,
      default: '',
      description:
        'What the action does: "deploy" (the default) or "rollback", which makes an earlier release live again (strategy atomic; see rollback_to), then runs after_activate_command, the restart and the health check. Migrations are not reverted. The CLI has the commands mydevil-deploy rollback and mydevil-deploy releases instead.',
    },
    cli: null,
    summary: {
      en: '`deploy` (default) or `rollback`: make an earlier release live again — see [Rollback](rollback.md)',
      pl: '`deploy` (domyślnie) albo `rollback`: przywrócenie wcześniejszego wydania — patrz [Rollback](rollback.md)',
    },
  },
  {
    name: 'rollback_to',
    type: 'string',
    actionOnly: true,
    action: {
      required: false,
      default: '',
      description:
        'With command: rollback, the id of the release to make live (e.g. 20261201-101500-ab12). Empty: the newest kept release older than the live one.',
    },
    cli: null,
    summary: {
      en: 'with `command: rollback`: the release id; empty means the newest one older than the live release',
      pl: 'przy `command: rollback`: id wydania; puste oznacza najnowsze starsze od działającego',
    },
  },
]);

/** @param {string} name */
const flag = (name) => name.replace(/_/g, '-');

/**
 * @param {string} name
 * @returns {Setting}
 */
function setting(name) {
  const s = SETTINGS.find((x) => x.name === name);
  if (!s) throw new MddError('MDD-902', `Unknown setting: ${name}`);
  return s;
}

/**
 * Settings renamed before 1.0 (milestone M1): the old name is rejected with a hint to the new one, in the action,
 * on the command line and in a --config file. There are no aliases.
 *
 * @type {Readonly<Record<string, string>>}
 */
const RENAMED = Object.freeze({
  post_deploy_command: 'prepare_command',
  atomic: 'strategy: atomic',
  warmup_url: 'health_url',
  restart_domain: 'domain',
});

/**
 * The closest setting name to a mistyped one (edit distance at most 2, or a prefix), for "did you mean".
 *
 * @param {string} name
 * @param {Iterable<string>} names
 * @returns {string}
 */
function suggest(name, names) {
  /** @param {string} a @param {string} b */
  const distance = (a, b) => {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row;
    }
    return prev[b.length];
  };
  let best = '';
  let bestScore = Infinity;
  for (const n of names) {
    const score = n.startsWith(name) || name.startsWith(n) ? 1 : distance(name, n);
    if (score < bestScore) [best, bestScore] = [n, score];
  }
  return bestScore <= 2 ? best : '';
}

/** Settings a --config file may contain. */
const CONFIG_KEYS = new Set(SETTINGS.filter((s) => !s.secret && !s.actionOnly).map((s) => s.name));
/** Settings that must never come from a config file (it tends to end up in the repository). */
const SECRET_KEYS = new Set(SETTINGS.filter((s) => s.secret).map((s) => s.name));

export { SETTINGS, setting, flag, CONFIG_KEYS, SECRET_KEYS, RENAMED, suggest };
