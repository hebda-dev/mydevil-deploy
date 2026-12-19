// @ts-check
// Error codes. Every error shown to the user carries a code "MDD-xxx", documented in docs/errors.md
// (English and Polish). A code never changes its meaning once published; new codes are added at the end
// of their range.
//
//   1xx settings and validation   2xx keys, SSH, local programs   3xx upload (rsync)
//   4xx steps on the server       5xx databases                   6xx the init wizard
//   9xx environment and internal safety checks

/** @typedef {{ en: string, pl: string }} Text */

/** @type {Readonly<Record<string, { title: Text, fix: Text }>>} */
const CODES = Object.freeze({
  'MDD-101': {
    title: { en: 'A required setting is missing', pl: 'Brak wymaganego ustawienia' },
    fix: { en: 'Set the input or option named in the message.', pl: 'Ustaw parametr albo opcję podaną w komunikacie.' },
  },
  'MDD-102': {
    title: { en: 'A true/false setting has another value', pl: 'Ustawienie typu tak/nie ma inną wartość' },
    fix: { en: 'Use true or false.', pl: 'Użyj true albo false.' },
  },
  'MDD-103': {
    title: { en: 'Invalid host', pl: 'Nieprawidłowy host' },
    fix: {
      en: 'Use the SSH server name, e.g. s1.mydevil.net (the CLI also accepts a Host alias from ~/.ssh/config).',
      pl: 'Podaj nazwę serwera SSH, np. s1.mydevil.net (CLI przyjmuje też alias Host z ~/.ssh/config).',
    },
  },
  'MDD-104': {
    title: { en: 'Invalid port', pl: 'Nieprawidłowy port' },
    fix: { en: 'Use a number from 1 to 65535, usually 22.', pl: 'Podaj liczbę od 1 do 65535, zwykle 22.' },
  },
  'MDD-105': {
    title: { en: 'Invalid username', pl: 'Nieprawidłowa nazwa użytkownika' },
    fix: { en: 'Use the login of the hosting account, as in the DevilWEB panel.', pl: 'Podaj login konta hostingu, taki jak w panelu DevilWEB.' },
  },
  'MDD-106': {
    title: { en: 'Invalid target directory', pl: 'Nieprawidłowy katalog docelowy' },
    fix: {
      en: 'Use a path such as domains/example.com/public_html: letters, digits and . _ @ + -, no "..", not the home directory itself.',
      pl: 'Podaj ścieżkę w rodzaju domains/example.com/public_html: litery, cyfry i . _ @ + -, bez „..”, nie sam katalog domowy.',
    },
  },
  'MDD-107': {
    title: { en: 'Invalid source directory', pl: 'Nieprawidłowy katalog źródłowy' },
    fix: {
      en: 'Point source at an existing directory inside the workspace (the action) or the current directory (the CLI).',
      pl: 'Wskaż w source istniejący katalog wewnątrz workspace (akcja) albo bieżącego katalogu (CLI).',
    },
  },
  'MDD-108': {
    title: { en: 'Invalid exclude pattern', pl: 'Nieprawidłowy wzorzec exclude' },
    fix: {
      en: 'Do not start patterns with !, + or -; in atomic mode use only letters, digits and . _ @ + - * ? / [ ].',
      pl: 'Wzorce nie mogą zaczynać się od !, + ani -; w trybie atomowym używaj tylko liter, cyfr i . _ @ + - * ? / [ ].',
    },
  },
  'MDD-109': {
    title: { en: 'Invalid domain', pl: 'Nieprawidłowa domena' },
    fix: { en: 'Use a domain name such as example.com.', pl: 'Podaj nazwę domeny, np. example.com.' },
  },
  'MDD-110': {
    title: { en: 'Invalid health check settings', pl: 'Nieprawidłowe ustawienia health checku' },
    fix: {
      en: 'health_url: an http(s) URL without a user name or password; health_expect: a status code or range, or one line of text.',
      pl: 'health_url: adres http(s) bez loginu i hasła; health_expect: kod lub zakres kodów albo jedna linia tekstu.',
    },
  },
  'MDD-111': {
    title: { en: 'Invalid preserve path', pl: 'Nieprawidłowa ścieżka preserve' },
    fix: {
      en: 'Use paths relative to the target, and only together with atomic: true.',
      pl: 'Podaj ścieżki względne wobec katalogu docelowego i tylko razem z atomic: true.',
    },
  },
  'MDD-112': {
    title: { en: 'Atomic mode inside a web root', pl: 'Tryb atomowy wewnątrz web rootu' },
    fix: {
      en: 'Use the web root itself as the target, e.g. domains/example.com/public_html.',
      pl: 'Ustaw sam web root jako katalog docelowy, np. domains/example.com/public_html.',
    },
  },
  'MDD-113': {
    title: { en: 'A command changes the live directory in atomic mode', pl: 'Polecenie zmienia działający katalog w trybie atomowym' },
    fix: {
      en: 'In atomic mode commands already run inside the new release; remove the cd into the live directory.',
      pl: 'W trybie atomowym polecenia działają już w nowym wydaniu; usuń cd do działającego katalogu.',
    },
  },
  'MDD-114': {
    title: { en: 'Invalid database backup settings', pl: 'Nieprawidłowe ustawienia kopii bazy' },
    fix: {
      en: 'Check db_backup, db_host, db_name, db_user, db_backup_dir and db_backup_keep; a backup also needs migrate_command.',
      pl: 'Sprawdź db_backup, db_host, db_name, db_user, db_backup_dir i db_backup_keep; kopia wymaga też migrate_command.',
    },
  },
  'MDD-115': {
    title: { en: 'Invalid config file', pl: 'Nieprawidłowy plik konfiguracyjny' },
    fix: {
      en: 'The --config file must be a JSON object with the setting names as keys (snake_case).',
      pl: 'Plik --config musi być obiektem JSON z nazwami ustawień jako kluczami (snake_case).',
    },
  },
  'MDD-116': {
    title: { en: 'A secret in the config file', pl: 'Sekret w pliku konfiguracyjnym' },
    fix: {
      en: 'Remove the key from the file; use ssh-agent, --identity or MYDEVIL_SSH_KEY instead.',
      pl: 'Usuń klucz z pliku; użyj ssh-agenta, --identity albo MYDEVIL_SSH_KEY.',
    },
  },
  'MDD-117': {
    title: { en: 'A setting has the wrong type', pl: 'Ustawienie ma zły typ' },
    fix: {
      en: 'Use a string, true/false or a list of strings, as the message says.',
      pl: 'Użyj tekstu, true/false albo listy tekstów, jak mówi komunikat.',
    },
  },
  'MDD-118': {
    title: { en: 'Invalid command line', pl: 'Nieprawidłowy wiersz poleceń' },
    fix: { en: 'Run mydevil-deploy --help to see the options.', pl: 'Uruchom mydevil-deploy --help, żeby zobaczyć opcje.' },
  },
  'MDD-119': {
    title: { en: 'Conflicting key options', pl: 'Sprzeczne opcje klucza' },
    fix: {
      en: 'Use MYDEVIL_SSH_KEY together with MYDEVIL_KNOWN_HOSTS (or --known-hosts), and not with --identity.',
      pl: 'Używaj MYDEVIL_SSH_KEY razem z MYDEVIL_KNOWN_HOSTS (albo --known-hosts) i nie razem z --identity.',
    },
  },
  'MDD-120': {
    title: { en: 'Local file not usable', pl: 'Nie można użyć pliku lokalnego' },
    fix: {
      en: 'Give an existing file whose path has no spaces.',
      pl: 'Podaj istniejący plik, którego ścieżka nie zawiera spacji.',
    },
  },
  'MDD-121': {
    title: { en: 'Unsupported operating system', pl: 'Nieobsługiwany system operacyjny' },
    fix: {
      en: 'Run on Linux or macOS (a Linux runner such as ubuntu-latest, or WSL on Windows).',
      pl: 'Uruchom na Linuksie albo macOS (runner linuksowy, np. ubuntu-latest, albo WSL na Windowsie).',
    },
  },
  'MDD-122': {
    title: { en: 'A setting was renamed', pl: 'Ustawienie ma nową nazwę' },
    fix: {
      en: 'Use the new name given in the message; mydevil-deploy config upgrade renames it in the config file and the CI files for you (see the docs of the CLI).',
      pl: 'Użyj nowej nazwy podanej w komunikacie; mydevil-deploy config upgrade zmieni ją za ciebie w pliku konfiguracyjnym i w plikach CI (zob. dokumentację CLI).',
    },
  },
  'MDD-123': {
    title: { en: 'Invalid strategy', pl: 'Nieprawidłowa strategia' },
    fix: { en: 'Use strategy atomic or sync; delete works only with sync.', pl: 'Użyj strategy atomic albo sync; delete działa tylko z sync.' },
  },
  'MDD-124': {
    title: { en: 'Restart not possible', pl: 'Restart niemożliwy' },
    fix: {
      en: 'restart is auto, true or false; true needs domain, and devil restarts only Node.js, Python and Ruby websites.',
      pl: 'restart to auto, true albo false; true wymaga domain, a devil restartuje tylko strony Node.js, Python i Ruby.',
    },
  },
  'MDD-125': {
    title: { en: 'Invalid allow_files pattern', pl: 'Nieprawidłowy wzorzec allow_files' },
    fix: {
      en: 'Use paths relative to the source, one per line: * within a name, ** across directories, no "..".',
      pl: 'Podaj ścieżki względne wobec źródła, po jednej w linii: * w obrębie nazwy, ** przez katalogi, bez „..”.',
    },
  },
  'MDD-126': {
    title: { en: 'Invalid keep_releases', pl: 'Nieprawidłowe keep_releases' },
    fix: {
      en: 'Use a whole number from 1 to 20, and only with strategy: atomic.',
      pl: 'Podaj liczbę całkowitą od 1 do 20, i tylko przy strategy: atomic.',
    },
  },
  'MDD-127': {
    title: { en: 'Invalid shared path', pl: 'Nieprawidłowa ścieżka shared' },
    fix: {
      en: 'Use paths relative to the target, only with strategy: atomic, none inside another and none also in preserve.',
      pl: 'Podaj ścieżki względne wobec katalogu docelowego, tylko przy strategy: atomic, bez zagnieżdżeń i bez powtórzeń w preserve.',
    },
  },
  'MDD-128': {
    title: { en: 'Invalid rollback settings', pl: 'Nieprawidłowe ustawienia rollbacku' },
    fix: {
      en: 'command is deploy or rollback; a rollback needs strategy: atomic, and rollback_to (--to) is a release id such as 20261201-101500-ab12.',
      pl: 'command to deploy albo rollback; rollback wymaga strategy: atomic, a rollback_to (--to) to id wydania, np. 20261201-101500-ab12.',
    },
  },
  'MDD-129': {
    title: { en: 'Invalid environment', pl: 'Nieprawidłowe środowisko' },
    fix: {
      en: 'Choose an environment of the config file with --env (env in the action); names use lowercase letters, digits, - and _.',
      pl: 'Wybierz środowisko z pliku konfiguracyjnego przez --env (env w akcji); nazwy z małych liter, cyfr, - i _.',
    },
  },
  'MDD-130': {
    title: { en: 'Invalid runtime', pl: 'Nieprawidłowy runtime' },
    fix: {
      en: 'Set runtime at the top level of the config file as an object of quoted versions available on DevilWEB servers, e.g. { "php": "8.4", "node": "24" }.',
      pl: 'Ustaw runtime na najwyższym poziomie pliku konfiguracyjnego jako obiekt wersji dostępnych na serwerach DevilWEB, w cudzysłowach, np. { "php": "8.4", "node": "24" }.',
    },
  },
  'MDD-131': {
    title: { en: 'Invalid placeholder', pl: 'Nieprawidłowy placeholder' },
    fix: {
      en: 'Use {node}, {npm}, {npx}, {php}, {composer}, {python} or {pip}, with the matching runtime in the config file; write other braces with a space inside, e.g. { print }.',
      pl: 'Użyj {node}, {npm}, {npx}, {php}, {composer}, {python} albo {pip}, z odpowiednim runtime w pliku konfiguracyjnym; inne nawiasy klamrowe zapisz ze spacją w środku, np. { print }.',
    },
  },
  'MDD-132': {
    title: { en: 'Invalid preset', pl: 'Nieprawidłowy preset' },
    fix: {
      en: 'Name a preset with its version, e.g. "node@1"; the presets are listed in the documentation (Presets).',
      pl: 'Podaj preset razem z wersją, np. "node@1"; listę presetów zawiera dokumentacja (Presety).',
    },
  },
  'MDD-133': {
    title: { en: 'The upgrade of the config file was not confirmed', pl: 'Aktualizacja pliku konfiguracyjnego nie została potwierdzona' },
    fix: {
      en: 'Answer y at the prompt, or pass --yes when no terminal is attached (scripts, CI); --dry-run only shows the changes, and --check only tells whether there are any.',
      pl: 'Odpowiedz y na pytanie albo dodaj --yes, gdy nie ma terminala (skrypty, CI); --dry-run tylko pokazuje zmiany, a --check tylko mówi, czy jakieś są.',
    },
  },
  'MDD-201': {
    title: { en: 'Not a private key', pl: 'To nie jest klucz prywatny' },
    fix: {
      en: 'Pass the whole private key, including the BEGIN and END lines.',
      pl: 'Przekaż cały klucz prywatny, razem z liniami BEGIN i END.',
    },
  },
  'MDD-202': {
    title: { en: 'The private key has a passphrase', pl: 'Klucz prywatny ma hasło' },
    fix: {
      en: 'Use a dedicated deploy key without a passphrase (ssh-keygen -t ed25519 -N "").',
      pl: 'Użyj osobnego klucza wdrożeniowego bez hasła (ssh-keygen -t ed25519 -N "").',
    },
  },
  'MDD-203': {
    title: { en: 'Invalid known_hosts', pl: 'Nieprawidłowe known_hosts' },
    fix: {
      en: 'Pass the server\'s known_hosts lines, e.g. the output of ssh-keyscan s1.mydevil.net checked against the fingerprint your hosting publishes on its Fingerprint help page.',
      pl: 'Przekaż linie known_hosts serwera, np. wynik ssh-keyscan s1.mydevil.net sprawdzony z odciskiem, który hosting publikuje na stronie pomocy Fingerprint.',
    },
  },
  'MDD-204': {
    title: { en: 'A local program cannot be started', pl: 'Nie można uruchomić lokalnego programu' },
    fix: { en: 'Install ssh and rsync and make sure they are on PATH.', pl: 'Zainstaluj ssh i rsync i upewnij się, że są w PATH.' },
  },
  'MDD-205': {
    title: { en: 'A program printed more than this tool reads', pl: 'Program wypisał więcej, niż narzędzie czyta' },
    fix: {
      en: 'For the upload guard\'s file list: exclude large generated directories (e.g. node_modules) the server does not need.',
      pl: 'Dotyczy listy plików strażnika uploadu: wyklucz duże katalogi generowane (np. node_modules), których serwer nie potrzebuje.',
    },
  },
  'MDD-206': {
    title: { en: 'Cannot upload the committed state (source_git)', pl: 'Nie można wysłać zatwierdzonego stanu (source_git)' },
    fix: {
      en: 'Make sure source is inside a git repository with at least one commit, and commit or stash changes to tracked files (the CLI\'s --allow-dirty uploads the last commit anyway).',
      pl: 'Upewnij się, że source jest w repozytorium git z co najmniej jednym commitem, i zatwierdź albo odłóż zmiany w śledzonych plikach (--allow-dirty w CLI i tak wysyła ostatni commit).',
    },
  },
  'MDD-301': {
    title: { en: 'The upload failed', pl: 'Wysyłka się nie udała' },
    fix: {
      en: 'Read the rsync and ssh messages above: a rejected key, a host key mismatch or a missing directory are the usual causes.',
      pl: 'Przeczytaj komunikaty rsync i ssh powyżej: najczęstsze przyczyny to odrzucony klucz, niezgodny klucz hosta albo brak katalogu.',
    },
  },
  'MDD-302': {
    title: { en: 'Files that look like secrets would be made public', pl: 'Pliki wyglądające na sekrety trafiłyby do katalogu publicznego' },
    fix: {
      en: 'Remove them from the source or add them to exclude; if they are meant to be public, list them in allow_files.',
      pl: 'Usuń je ze źródła albo dodaj do exclude; jeśli mają być publiczne, wpisz je do allow_files.',
    },
  },
  'MDD-401': {
    title: { en: 'A command on the server failed', pl: 'Polecenie na serwerze się nie powiodło' },
    fix: {
      en: 'Read the command\'s output above; run it by hand over SSH to see the full error.',
      pl: 'Przeczytaj wyjście polecenia powyżej; uruchom je ręcznie przez SSH, żeby zobaczyć pełny błąd.',
    },
  },
  'MDD-402': {
    title: { en: 'The migration failed', pl: 'Migracja się nie udała' },
    fix: {
      en: 'Fix the migration; the message says whether the new release went live and how to restore the backup.',
      pl: 'Popraw migrację; komunikat mówi, czy nowe wydanie zostało włączone i jak przywrócić kopię.',
    },
  },
  'MDD-403': {
    title: { en: 'The health check failed', pl: 'Health check się nie powiódł' },
    fix: {
      en: 'Make health_url point at a page that answers as health_expect says, and check the app\'s logs on the server.',
      pl: 'Ustaw health_url na stronę, która odpowiada tak, jak mówi health_expect, i sprawdź logi aplikacji na serwerze.',
    },
  },
  'MDD-404': {
    title: { en: 'Unexpected output of devil', pl: 'Nieoczekiwane wyjście devil' },
    fix: {
      en: 'The hosting may have changed the devil tool. Set target and restart explicitly, and report it with the output (without your login or domains).',
      pl: 'Hosting mógł zmienić narzędzie devil. Ustaw target i restart jawnie i zgłoś to razem z wyjściem (bez loginu i domen).',
    },
  },
  'MDD-405': {
    title: { en: 'The website does not fit the settings', pl: 'Strona nie pasuje do ustawień' },
    fix: {
      en: 'Check domain against the DevilWEB panel (devil www list): it must exist, and a site without a public directory (e.g. proxy) needs target.',
      pl: 'Sprawdź domain w panelu DevilWEB (devil www list): domena musi istnieć, a strona bez katalogu publicznego (np. proxy) wymaga target.',
    },
  },
  'MDD-406': {
    title: { en: 'Another deployment is running', pl: 'Trwa inny deploy' },
    fix: {
      en: 'Wait for it to finish. If it was killed and left its lock, remove the lock with mydevil-deploy unlock --force.',
      pl: 'Poczekaj, aż się skończy. Jeśli został przerwany i zostawił blokadę, usuń ją przez mydevil-deploy unlock --force.',
    },
  },
  'MDD-407': {
    title: { en: 'The target has files this tool did not deploy', pl: 'Katalog docelowy ma pliki spoza tego narzędzia' },
    fix: {
      en: 'List what the server must keep in exclude, or set adopt: true once: a copy is kept in <target>.pre-mydevil-deploy.',
      pl: 'Wpisz do exclude to, co serwer ma zachować, albo raz ustaw adopt: true: kopia zostanie w <target>.pre-mydevil-deploy.',
    },
  },
  'MDD-408': {
    title: { en: 'No release to roll back to', pl: 'Brak wydania, do którego można wrócić' },
    fix: {
      en: 'Run mydevil-deploy releases to see the kept releases and pick one with --to (rollback_to in the action), or deploy an older version again.',
      pl: 'Uruchom mydevil-deploy releases, żeby zobaczyć zachowane wydania, i wskaż jedno przez --to (rollback_to w akcji), albo wdroż ponownie starszą wersję.',
    },
  },
  'MDD-409': {
    title: { en: 'The rollback was not confirmed', pl: 'Rollback nie został potwierdzony' },
    fix: {
      en: 'Answer y at the prompt, or pass --yes when no terminal is attached (scripts, CI).',
      pl: 'Odpowiedz y na pytanie albo dodaj --yes, gdy nie ma terminala (skrypty, CI).',
    },
  },
  'MDD-410': {
    title: { en: 'The website type does not match the preset', pl: 'Typ strony nie pasuje do presetu' },
    fix: {
      en: 'Choose the preset made for this website type, or change the type in the DevilWEB panel (e.g. a Node.js website for node@1).',
      pl: 'Wybierz preset dla tego typu strony albo zmień typ w panelu DevilWEB (np. strona Node.js dla node@1).',
    },
  },
  'MDD-411': {
    title: { en: 'The lock cannot be created next to the target', pl: 'Nie da się założyć blokady obok targetu' },
    fix: {
      en: 'The directory that holds target (e.g. domains/example.com) must exist on the server and take new files: check target for a typo, add the website in the DevilWEB panel first, or free some space if the account is over its quota.',
      pl: 'Katalog, w którym leży target (np. domains/example.com), musi istnieć na serwerze i przyjmować nowe pliki: sprawdź, czy w target nie ma literówki, najpierw dodaj stronę w panelu DevilWEB albo zwolnij miejsce, jeśli konto przekroczyło limit.',
    },
  },
  'MDD-412': {
    title: { en: 'A runtime binary is missing on the server', pl: 'Na serwerze brakuje binarki runtime’u' },
    fix: {
      en: 'Choose a runtime version the server has (mydevil-deploy check lists the known ones), or ask the support of your hosting.',
      pl: 'Wybierz wersję runtime’u, którą serwer ma (znane wersje pokazuje mydevil-deploy check), albo zapytaj wsparcie swojego hostingu.',
    },
  },
  'MDD-501': {
    title: { en: 'The database backup failed', pl: 'Kopia bazy się nie udała' },
    fix: {
      en: 'Check ~/.my.cnf or ~/.pgpass on the server (mode 600) and the db_* settings; migrate_command was not run.',
      pl: 'Sprawdź ~/.my.cnf albo ~/.pgpass na serwerze (prawa 600) i ustawienia db_*; migrate_command nie zostało uruchomione.',
    },
  },
  'MDD-601': {
    title: { en: 'The wizard stopped', pl: 'Kreator przerwał pracę' },
    fix: {
      en: 'Nothing was written. Run mydevil-deploy init again (with --force to overwrite an existing file).',
      pl: 'Nic nie zostało zapisane. Uruchom mydevil-deploy init jeszcze raz (z --force, żeby nadpisać istniejący plik).',
    },
  },
  'MDD-602': {
    title: { en: 'Invalid answer in the wizard', pl: 'Nieprawidłowa odpowiedź w kreatorze' },
    fix: { en: 'Answer as the question says; the wizard asks again.', pl: 'Odpowiedz tak, jak mówi pytanie; kreator zapyta ponownie.' },
  },
  'MDD-603': {
    title: { en: 'init needs more answers', pl: 'init potrzebuje więcej odpowiedzi' },
    fix: {
      en: 'Pass the flags the message names (e.g. --preset node --host s1.mydevil.net --username login --domain example.com), or run init in a terminal.',
      pl: 'Podaj flagi wymienione w komunikacie (np. --preset node --host s1.mydevil.net --username login --domain example.com) albo uruchom init w terminalu.',
    },
  },
  'MDD-604': {
    title: { en: 'The host key of the server is not known', pl: 'Klucz hosta serwera jest nieznany' },
    fix: {
      en: 'Connect once with ssh login@server and compare the fingerprint with the one your hosting publishes on its Fingerprint help page; init copies the key you trust from known_hosts. Or run init with --no-server.',
      pl: 'Połącz się raz przez ssh login@serwer i porównaj odcisk z tym, który hosting publikuje na stronie pomocy Fingerprint; init kopiuje zaufany klucz z known_hosts. Albo uruchom init z --no-server.',
    },
  },
  'MDD-605': {
    title: { en: 'The deploy key could not be handed over', pl: 'Nie udało się przekazać klucza wdrożeniowego' },
    fix: {
      en: 'Check that gh or glab is logged in to the repository (gh auth status, glab auth status), or pass --key-file; the key was not added to the server.',
      pl: 'Sprawdź, czy gh albo glab jest zalogowany do repozytorium (gh auth status, glab auth status), albo podaj --key-file; klucz nie został dodany na serwerze.',
    },
  },
  'MDD-606': {
    title: { en: 'init: an account for an environment it does not set up', pl: 'init: konto środowiska, którego nie konfiguruje' },
    fix: {
      en: 'Give --account <env>=login@server only for the environments in --env (or in the existing config file), e.g. --env production,staging --account staging=login@s1.mydevil.net.',
      pl: 'Podawaj --account <środowisko>=login@serwer tylko dla środowisk z --env (albo z istniejącego pliku konfiguracyjnego), np. --env production,staging --account staging=login@s1.mydevil.net.',
    },
  },
  'MDD-901': {
    title: { en: 'Not running on a GitHub Actions runner', pl: 'Akcja nie działa na runnerze GitHub Actions' },
    fix: { en: 'Use the action in a GitHub Actions workflow; locally, use the CLI.', pl: 'Używaj akcji w workflow GitHub Actions; lokalnie używaj CLI.' },
  },
  'MDD-902': {
    title: { en: 'Internal safety check', pl: 'Wewnętrzne sprawdzenie bezpieczeństwa' },
    fix: {
      en: 'A value reached a place it should not. Please report it (SECURITY.md), with the message but without secrets.',
      pl: 'Wartość trafiła tam, gdzie nie powinna. Zgłoś to (SECURITY.md), z komunikatem, ale bez sekretów.',
    },
  },
});

/** An error for the user: the message starts with its code, e.g. "MDD-103: Invalid host: x". */
class MddError extends Error {
  /**
   * @param {string} code a key of CODES
   * @param {string} detail what went wrong, without the code
   */
  constructor(code, detail) {
    if (!(code in CODES)) throw new Error(`Unknown error code: ${code}`);
    super(`${code}: ${detail}`);
    this.name = 'MddError';
    this.code = code;
    this.detail = detail;
  }
}

/**
 * The message of any error without an MDD code prefix, for wrapping it into another message.
 *
 * @param {unknown} err
 * @returns {string}
 */
function detailOf(err) {
  if (err instanceof MddError) return err.detail;
  return err instanceof Error ? err.message : String(err);
}

export { CODES, MddError, detailOf };
