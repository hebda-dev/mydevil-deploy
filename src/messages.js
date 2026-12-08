// @ts-check
// Texts of check and doctor in English and Polish (decisions D9 and M3-D13). Error codes and the rest of the CLI
// stay in English. {name} in a text is replaced by the value of that name; test/doctor.test.js checks that both
// languages have every text with the same names.

/** @typedef {'en' | 'pl'} Lang */

const MESSAGES = Object.freeze({
  'summary': {
    en: '{ok} ok, {warning} warning(s), {error} error(s)',
    pl: '{ok} ok, ostrzeżenia: {warning}, błędy: {error}',
  },
  'summary.all': {
    en: 'All environments ({envs}): {ok} ok, {warning} warning(s), {error} error(s)',
    pl: 'Wszystkie środowiska ({envs}): {ok} ok, ostrzeżenia: {warning}, błędy: {error}',
  },
  'checks.env': { en: 'Environment {env}:', pl: 'Środowisko {env}:' },
  'config.ok': { en: 'Settings from {where} are valid', pl: 'Ustawienia z {where} są poprawne' },
  'preset.ok': { en: 'Preset {id} is the newest version', pl: 'Preset {id} to najnowsza wersja' },
  'preset.newer': { en: 'Preset {id}: a newer version, {newest}, is available', pl: 'Preset {id}: jest nowsza wersja, {newest}' },
  'preset.newer.fix': {
    en: 'Read what changed on the Presets page; npx --yes mydevil-deploy@{version} config upgrade --preset {newest} shows the differences and keeps the values of {id} unless you take the new ones. {id} keeps working.',
    pl: 'Przeczytaj, co się zmieniło, na stronie Presety; npx --yes mydevil-deploy@{version} config upgrade --preset {newest} pokaże różnice i zostawi wartości {id}, chyba że wybierzesz nowe. {id} dalej działa.',
  },
  'composer.nolock': {
    en: '{command} runs composer install without {lock} (composer.json is there): every deployment installs the newest versions allowed',
    pl: '{command} uruchamia composer install bez {lock} (composer.json jest): każde wdrożenie instaluje najnowsze dozwolone wersje',
  },
  'composer.nolock.fix': {
    en: 'Run composer install (or composer update) locally and commit composer.lock, so every deployment installs the same, tested versions.',
    pl: 'Uruchom lokalnie composer install (albo composer update) i zacommituj composer.lock, żeby każde wdrożenie instalowało te same, sprawdzone wersje.',
  },
  'preset.list.dropped': {
    en: '{setting} ({origin}) replaces the list of preset {id} and leaves out: {missing}',
    pl: '{setting} ({origin}) zastępuje listę presetu {id} i pomija: {missing}',
  },
  'preset.list.dropped.fix': {
    en: 'To keep the preset\'s list and add your own entries, put "{inherit}" in {setting}, e.g. ["{inherit}", ".npmrc"]. If leaving them out is intended, ignore this warning.',
    pl: 'Żeby zachować listę presetu i dopisać własne wpisy, dodaj "{inherit}" do {setting}, np. ["{inherit}", ".npmrc"]. Jeśli pominięcie jest celowe, zignoruj to ostrzeżenie.',
  },
  'runtime.ok': { en: '{name} {version} is on {hosting}, supported until {eol}', pl: '{name} {version} jest na {hosting}, wspierany do {eol}' },
  'runtime.newer': { en: '{name} {version} is on {hosting}, supported until {eol}; {newest} is supported longer', pl: '{name} {version} jest na {hosting}, wspierany do {eol}; {newest} jest wspierany dłużej' },
  'runtime.soon': { en: '{name} {version} reaches its end of life on {eol} (in {days} days)', pl: '{name} {version} kończy wsparcie {eol} (za {days} dni)' },
  'runtime.past': { en: '{name} {version} reached its end of life on {eol}', pl: '{name} {version} nie jest wspierany od {eol}' },
  'runtime.fix': {
    en: 'Set runtime.{name} to {newest} and the same version for the website in the DevilWEB panel.',
    pl: 'Ustaw runtime.{name} na {newest} i tę samą wersję dla strony w panelu DevilWEB.',
  },
  'workflow.ok': { en: '{count} workflow step(s) pin mydevil-deploy to a commit SHA', pl: 'Kroki workflow z mydevil-deploy przypięte do SHA commita: {count}' },
  'workflow.tag': { en: '{file} uses mydevil-deploy@{ref}, not a commit SHA', pl: '{file} używa mydevil-deploy@{ref}, a nie SHA commita' },
  'workflow.tag.fix': {
    en: 'Pin the action to a full commit SHA with a "# vX.Y.Z" comment: a tag can be moved to other code.',
    pl: 'Przypnij akcję do pełnego SHA commita z komentarzem „# vX.Y.Z”: tag można przesunąć na inny kod.',
  },
  'workflow.gitlab.fix': {
    en: 'Include ci/gitlab.yml at a full commit SHA (the commit of the release you trust): a tag or a branch can be moved to other code.',
    pl: 'Dołącz ci/gitlab.yml z pełnym SHA commita (commita wydania, któremu ufasz): tag albo gałąź można przesunąć na inny kod.',
  },
  'hosting.ok': { en: '{host} is a {brand} server', pl: '{host} to serwer {brand}' },
  'hosting.untested': {
    en: '{host} is a {brand} server; mydevil-deploy has not been tested on a {brand} account yet, so report anything that works differently',
    pl: '{host} to serwer {brand}; mydevil-deploy nie był jeszcze sprawdzony na koncie {brand}, więc zgłoś, jeśli coś działa inaczej',
  },
  'hosting.unknown': { en: '{host} is not a server of {brands}', pl: '{host} nie jest serwerem {brands}' },
  'hosting.unknown.fix': {
    en: 'mydevil-deploy is made for hosting on DevilWEB (the devil tool, FreeBSD). If this server runs it, deploy as usual and report its domain so it is recognized; use the server name (e.g. s1.mydevil.net), not an IP address.',
    pl: 'mydevil-deploy jest zrobiony dla hostingu na DevilWEB (narzędzie devil, FreeBSD). Jeśli ten serwer na nim działa, wdrażaj jak zwykle i zgłoś jego domenę, żeby była rozpoznawana; podaj nazwę serwera (np. s1.mydevil.net), nie adres IP.',
  },
  'ssh.ok': { en: 'Connected to {host} as {user}; the host key matches', pl: 'Połączenie z {host} jako {user}; klucz hosta się zgadza' },
  'site.ok': { en: 'Website {domain}: type {type}, directory {target}', pl: 'Strona {domain}: typ {type}, katalog {target}' },
  'bin.ok': { en: 'Runtime binaries on the server: {list}', pl: 'Binarki runtime’ów na serwerze: {list}' },
  'bin.missing': { en: 'Missing on the server: {list}', pl: 'Brak na serwerze: {list}' },
  'bin.missing.fix': {
    en: 'Choose a runtime version the server has (mydevil-deploy check lists the known ones), or ask the support of your hosting.',
    pl: 'Wybierz wersję runtime’u, którą serwer ma (znane wersje pokazuje mydevil-deploy check), albo zapytaj wsparcie swojego hostingu.',
  },
  'target.managed': { en: '{target}: deployed by mydevil-deploy', pl: '{target}: wdrożony przez mydevil-deploy' },
  'target.exists': { en: '{target} exists; with strategy sync or adopt its files may stay', pl: '{target} istnieje; przy strategy sync albo adopt jego pliki mogą zostać' },
  'target.new': { en: '{target} does not exist yet or is empty; the first deployment fills it', pl: '{target} jeszcze nie istnieje albo jest pusty; pierwszy deploy go wypełni' },
  'target.unmanaged': { en: '{target} holds files that mydevil-deploy did not deploy ({entries})', pl: '{target} zawiera pliki, których nie wdrożył mydevil-deploy ({entries})' },
  'lock.free': { en: 'No deployment holds the lock', pl: 'Żaden deploy nie trzyma blokady' },
  'lock.nodir': {
    en: '{dir} does not exist on the server: a deployment could not take the lock {lock}',
    pl: '{dir} nie istnieje na serwerze: deploy nie mógłby założyć blokady {lock}',
  },
  'lock.nowrite': {
    en: '{dir} is not writable: a deployment could not take the lock {lock}',
    pl: 'W {dir} nie można zapisywać: deploy nie mógłby założyć blokady {lock}',
  },
  'lock.held': { en: '{lock} is held ({owner})', pl: 'Blokada {lock} jest zajęta ({owner})' },
  'lock.held.fix': {
    en: 'Wait for that deployment to end; if it was killed, run mydevil-deploy unlock --force.',
    pl: 'Poczekaj na koniec tamtego deployu; jeśli został przerwany, uruchom mydevil-deploy unlock --force.',
  },
  'releases.ok': { en: '{count} kept release(s), {size} MB in {dir}', pl: 'Zachowane wydania: {count}, {size} MB w {dir}' },
  'releases.failed': { en: 'Failed release(s) kept: {ids}', pl: 'Zachowane nieudane wydania: {ids}' },
  'releases.failed.fix': {
    en: 'The next deployment removes failed releases first; look into them before that if you need to.',
    pl: 'Następny deploy usuwa nieudane wydania w pierwszej kolejności; jeśli trzeba, obejrzyj je wcześniej.',
  },
  'disk.ok': { en: '{free} MB free on the account’s disk', pl: 'Wolne miejsce na dysku konta: {free} MB' },
  'disk.low': { en: 'Only {free} MB free on the account’s disk; a deployment needs about {need} MB', pl: 'Tylko {free} MB wolnego miejsca na dysku konta; deploy potrzebuje około {need} MB' },
  'disk.low.fix': {
    en: 'Lower keep_releases, move large data to shared paths, or free some space on the account.',
    pl: 'Zmniejsz keep_releases, przenieś duże dane do ścieżek wspólnych albo zwolnij miejsce na koncie.',
  },
  'shared.php': {
    en: 'PHP reads {dir} only when php_openbasedir lists it; that cannot be read over SSH (see Shared paths)',
    pl: 'PHP czyta {dir} tylko wtedy, gdy obejmuje go php_openbasedir; tego nie da się odczytać przez SSH (zob. Ścieżki wspólne)',
  },
  'key.ok': { en: 'Deploy key "{name}" is valid until {date}', pl: 'Klucz wdrożeniowy „{name}” jest ważny do {date}' },
  'key.soon': { en: 'Deploy key "{name}" expires on {date} (in {days} days)', pl: 'Klucz wdrożeniowy „{name}” wygasa {date} (za {days} dni)' },
  'key.expired': { en: 'Deploy key "{name}" expired on {date}', pl: 'Klucz wdrożeniowy „{name}” wygasł {date}' },
  'key.fix': {
    en: 'Run mydevil-deploy init again for a new key, then remove the old line from ~/.ssh/authorized_keys.',
    pl: 'Uruchom ponownie mydevil-deploy init po nowy klucz, a potem usuń starą linię z ~/.ssh/authorized_keys.',
  },
  'init.intro': {
    en: 'Sets up mydevil-deploy for this project: a config file, a CI workflow and, after you agree, the server.',
    pl: 'Konfiguruje mydevil-deploy dla tego projektu: plik konfiguracyjny, workflow CI i, po twojej zgodzie, serwer.',
  },
  'init.enter': { en: 'Press Enter to accept the value in [brackets].', pl: 'Enter przyjmuje wartość w [nawiasach].' },
  'init.detected': { en: 'Detected: {what}', pl: 'Wykryto: {what}' },
  'init.detected.none': { en: 'nothing yet', pl: 'na razie nic' },
  'init.q.preset': { en: 'Kind of site (preset)', pl: 'Rodzaj strony (preset)' },
  'init.q.preset.help': { en: 'One of: {list}.', pl: 'Jeden z: {list}.' },
  'init.q.account': { en: 'Account of {env} (login@server)', pl: 'Konto środowiska {env} (login@serwer)' },
  'init.q.server.help': {
    en: 'Your login and server, e.g. login@s1.mydevil.net, login@s1.small.pl or login@s1.hostuno.com, or login@alias for a Host in ~/.ssh/config.',
    pl: 'Twój login i serwer, np. login@s1.mydevil.net, login@s1.small.pl albo login@s1.hostuno.com, albo login@alias dla Host z ~/.ssh/config.',
  },
  'init.q.account.found': {
    en: 'Found on this computer (type the number): {list}',
    pl: 'Znalezione na tym komputerze (wpisz numer): {list}',
  },
  'init.q.account.servers': {
    en: 'Servers in your known_hosts or ~/.ssh/config, without a login: {list}',
    pl: 'Serwery z twojego known_hosts albo ~/.ssh/config, bez loginu: {list}',
  },
  'init.q.account.new': {
    en: 'Creating a new account ({brands})? Type new.',
    pl: 'Zakładasz nowe konto ({brands})? Wpisz nowe.',
  },
  'init.signup.intro': {
    en: 'An account is created in your browser, on the brand\'s website: an account in the payment system, a package and the payment. mydevil-deploy fills in and sends nothing there. These brands belong to one operator and work the same with mydevil-deploy:',
    pl: 'Konto zakładasz w przeglądarce, na stronie marki: konto w systemie płatności, pakiet i płatność. mydevil-deploy niczego tam nie wypełnia ani nie wysyła. Te marki należą do jednego operatora i działają z mydevil-deploy tak samo:',
  },
  'init.signup.with_code': { en: 'with a referral code:', pl: 'z kodem polecającym:' },
  'init.signup.without_code': { en: 'without a code:', pl: 'bez kodu:' },
  'init.signup.referral': {
    en: 'With the code you get 20% off the first payment, and the author of mydevil-deploy gets points for {brand} services. If the order\'s referral code field is empty, type {code}.',
    pl: 'Z kodem dostajesz 20% zniżki na pierwszą płatność, a autor mydevil-deploy dostaje punkty na usługi {brand}. Jeśli pole „Kod polecającego” w zamówieniu jest puste, wpisz {code}.',
  },
  'init.q.open': { en: 'Open a link in your browser?', pl: 'Otworzyć link w przeglądarce?' },
  'init.q.open.help': {
    en: 'Type its number, or press Enter to open nothing.',
    pl: 'Wpisz jego numer albo naciśnij Enter, żeby niczego nie otwierać.',
  },
  'init.signup.open_failed': {
    en: 'No browser could be opened from here; copy the link.',
    pl: 'Nie udało się stąd otworzyć przeglądarki; skopiuj link.',
  },
  'init.signup.next': { en: 'When the account is ready:', pl: 'Gdy konto będzie gotowe:' },
  'init.signup.next.login': {
    en: 'the brand gives you the login and the SSH server (such as s1.mydevil.net) after sign-up;',
    pl: 'login i serwer SSH (np. s1.mydevil.net) podaje marka po założeniu konta;',
  },
  'init.signup.next.key': {
    en: 'add your public SSH key in the DevilWEB panel, or with ssh-copy-id login@server (no key yet: ssh-keygen -t ed25519); a password goes only into ssh or the panel, never into mydevil-deploy;',
    pl: 'dodaj swój publiczny klucz SSH w panelu DevilWEB albo poleceniem ssh-copy-id login@serwer (bez klucza: ssh-keygen -t ed25519); hasło wpisujesz tylko w ssh albo w panelu, nigdy w mydevil-deploy;',
  },
  'init.signup.next.fingerprint': {
    en: 'before the first connection, compare the server\'s key with the brand\'s list: {list};',
    pl: 'przed pierwszym połączeniem porównaj klucz serwera z listą marki: {list};',
  },
  'init.signup.next.then': {
    en: 'then type the account here, or run mydevil-deploy init again later.',
    pl: 'potem wpisz konto tutaj albo uruchom później ponownie mydevil-deploy init.',
  },
  'init.q.key': { en: 'Key for {account}', pl: 'Klucz dla {account}' },
  'init.q.key.server': {
    en: 'There is another account on {server} ({accounts}): ssh offers your keys one by one, and the server may end the login before it reaches the right one.',
    pl: 'Na {server} jest też inne konto ({accounts}): ssh podaje klucze po kolei, a serwer może przerwać logowanie, zanim dojdzie do właściwego.',
  },
  'init.q.key.agent': {
    en: 'Keys in your ssh-agent: {count}. ssh offers them one by one, and the server may end the login before it reaches the right one.',
    pl: 'Kluczy w ssh-agent: {count}. ssh podaje je po kolei, a serwer może przerwać logowanie, zanim dojdzie do właściwego.',
  },
  'init.q.key.list': {
    en: 'Keys in ~/.ssh (type the number, or a path to a private key): {list}',
    pl: 'Klucze w ~/.ssh (wpisz numer albo ścieżkę klucza prywatnego): {list}',
  },
  'init.q.key.in_agent': { en: ', in the agent', pl: ', w agencie' },
  'init.q.key.help': {
    en: 'Only this key is used for the account (IdentitiesOnly). Empty: ssh chooses as it does now.',
    pl: 'Dla tego konta będzie używany tylko ten klucz (IdentitiesOnly). Puste: ssh wybiera tak jak dotąd.',
  },
  'init.q.key.write': { en: 'Pin this key to the account in ~/.ssh?', pl: 'Przypisać ten klucz do konta w ~/.ssh?' },
  'init.q.key.write.help': {
    en: 'Adds this block to {conf} and the line "{include}" at the top of ~/.ssh/config (a copy of it is kept), with the other files; your own entries stay as they are. Then deployments from this computer use the key. No: init reads the server with the key anyway, and the next steps give the block.',
    pl: 'Dopisuje ten blok do {conf} i linię „{include}” na początku ~/.ssh/config (zostaje jego kopia), razem z innymi plikami; twoje wpisy zostają bez zmian. Wtedy deploye z tego komputera używają tego klucza. Nie: init i tak odczyta serwer tym kluczem, a następne kroki podadzą blok.',
  },
  'init.key.placeholder': { en: '<key>', pl: '<klucz>' },
  'init.q.envs': { en: 'Environments', pl: 'Środowiska' },
  'init.q.envs.help': {
    en: 'Comma-separated, e.g. production, staging. The first deploys on every push to {branch}, the others by hand.',
    pl: 'Po przecinku, np. production, staging. Pierwsze wdraża się przy każdym pushu do {branch}, pozostałe ręcznie.',
  },
  'init.q.domain': { en: 'Website of {env} (domain)', pl: 'Strona środowiska {env} (domain)' },
  'init.q.domain.help': { en: 'As in the DevilWEB panel, e.g. example.com.', pl: 'Tak jak w panelu DevilWEB, np. example.com.' },
  'init.q.ci': { en: 'CI platform', pl: 'Platforma CI' },
  'init.q.ci.help': { en: 'github, gitlab, forgejo, bitbucket or none.', pl: 'github, gitlab, forgejo, bitbucket albo none.' },
  'init.q.write': { en: 'Write these files?', pl: 'Zapisać te pliki?' },
  'init.files': { en: 'Files:', pl: 'Pliki:' },
  'init.file.new': { en: '  create  {file}', pl: '  utwórz      {file}' },
  'init.file.update': { en: '  update  {file} (other settings are kept)', pl: '  zaktualizuj {file} (pozostałe ustawienia zostają)' },
  'init.file.keep': { en: '  keep    {file} (exists; --force replaces it)', pl: '  zostaw      {file} (istnieje; --force go zastąpi)' },
  'init.file.append': { en: '  append  {file}', pl: '  dopisz      {file}' },
  'init.file.include': {
    en: '  update  ~/.ssh/config (one line at the top: {line}; a copy goes to {backup})',
    pl: '  zaktualizuj ~/.ssh/config (jedna linia na początku: {line}; kopia trafia do {backup})',
  },
  'init.file.include.new': { en: '  create  ~/.ssh/config ({line})', pl: '  utwórz      ~/.ssh/config ({line})' },
  'init.dry_run.include': { en: 'a line at the top', pl: 'linia na początku' },
  'init.ssh.failed': {
    en: '~/.ssh was not changed fully ({error}): the next steps give what to add.',
    pl: '~/.ssh nie zostało w pełni zmienione ({error}): następne kroki podają, co dopisać.',
  },
  'init.unverified': {
    en: '{file} is not yet verified in CI on this platform: check its first run.',
    pl: '{file} nie jest jeszcze sprawdzony w CI tej platformy: obejrzyj jego pierwsze uruchomienie.',
  },
  'init.no_commit': {
    en: 'This copy of mydevil-deploy was not installed from npm, so it does not know its release commit: replace {placeholder} in the CI file with the commit of the release you trust.',
    pl: 'Ta kopia mydevil-deploy nie pochodzi z npm, więc nie zna commita swojego wydania: zastąp {placeholder} w pliku CI commitem wydania, któremu ufasz.',
  },
  'init.dry_run': { en: 'Dry run: nothing was written.', pl: 'Próba: nic nie zostało zapisane.' },
  'init.next': { en: 'Next:', pl: 'Dalej:' },
  'init.next.known_hosts': {
    en: 'Pin the server\'s host key: add known_hosts to {file} (see Getting started), so CI connects only to {host}.',
    pl: 'Przypnij klucz hosta serwera: dodaj known_hosts do {file} (zob. Pierwsze kroki), żeby CI łączyło się tylko z {host}.',
  },
  'init.next.secret.github': {
    en: 'Add a deploy key as the secret MYDEVIL_SSH_KEY of the GitHub environment {env} (Settings → Environments).',
    pl: 'Dodaj klucz wdrożeniowy jako sekret MYDEVIL_SSH_KEY środowiska GitHub {env} (Settings → Environments).',
  },
  'init.next.secret.forgejo': {
    en: 'Add a deploy key as the secret MYDEVIL_SSH_KEY of the repository (Settings → Actions → Secrets).',
    pl: 'Dodaj klucz wdrożeniowy jako sekret MYDEVIL_SSH_KEY repozytorium (Settings → Actions → Secrets).',
  },
  'init.next.secret.gitlab': {
    en: 'Add a deploy key as the CI/CD variable MYDEVIL_SSH_KEY_FILE, type File, protected, for the environment {env}.',
    pl: 'Dodaj klucz wdrożeniowy jako zmienną CI/CD MYDEVIL_SSH_KEY_FILE typu File, chronioną, dla środowiska {env}.',
  },
  'init.next.secret.bitbucket': {
    en: 'Add a deploy key, base64-encoded on one line, as the secured deployment variable MYDEVIL_SSH_KEY_B64 of {env}.',
    pl: 'Dodaj klucz wdrożeniowy zakodowany base64 w jednej linii jako zabezpieczoną zmienną wdrożenia MYDEVIL_SSH_KEY_B64 dla {env}.',
  },
  'init.next.secret.none': {
    en: 'Deploy from this computer: mydevil-deploy -c {file} --env {env} (your ssh-agent key is used).',
    pl: 'Wdrażaj z tego komputera: mydevil-deploy -c {file} --env {env} (używany jest klucz z ssh-agent).',
  },
  'init.next.doctor': {
    en: 'Check everything before the first deployment: mydevil-deploy doctor -c {file} --env {env}',
    pl: 'Sprawdź wszystko przed pierwszym deployem: mydevil-deploy doctor -c {file} --env {env}',
  },
  'init.q.openbasedir': {
    en: 'Set php_openbasedir of {domain} to {value}?',
    pl: 'Ustawić php_openbasedir dla {domain} na {value}?',
  },
  'init.q.openbasedir.help': {
    en: 'PHP can then read the shared directory. This replaces the current value, which devil cannot show: directories you added yourself must be added again (devil www options {domain} php_openbasedir <value>:<your directories>). No: the next steps give the command to run yourself.',
    pl: 'Dzięki temu PHP przeczyta katalog współdzielony. To zastępuje obecną wartość, której devil nie pokazuje: katalogi dodane przez ciebie trzeba dopisać ponownie (devil www options {domain} php_openbasedir <wartość>:<twoje katalogi>). Nie: następne kroki podadzą komendę do uruchomienia samodzielnie.',
  },
  'init.next.openbasedir': {
    en: 'PHP of {domain} can read the shared directory only after php_openbasedir lists it. On the server, add any directories of your own after a colon and run: {command} (PHP sees it within about 5 minutes).',
    pl: 'PHP strony {domain} przeczyta katalog współdzielony dopiero, gdy wymieni go php_openbasedir. Na serwerze dopisz po dwukropku ewentualne własne katalogi i uruchom: {command} (PHP widzi zmianę w ciągu około 5 minut).',
  },
  'init.next.adopt': {
    en: 'The first deployment of {env} needs adopt once: {target} has files this tool did not deploy ({entries}; a new website holds the panel\'s default page). Add "adopt": true to environments.{env} in {file} (a copy stays in {target}.pre-mydevil-deploy) and remove it after that deployment.',
    pl: 'Pierwszy deploy {env} wymaga jednorazowo adopt: {target} zawiera pliki, których nie wdrożył mydevil-deploy ({entries}; nowa strona ma domyślną stronę panelu). Dopisz "adopt": true do environments.{env} w {file} (kopia zostanie w {target}.pre-mydevil-deploy) i usuń je po tym deployu.',
  },
  'init.next.pin': {
    en: 'So that ssh uses the right key for each account, add to {conf}:{blocks}',
    pl: 'Żeby ssh używał właściwego klucza dla każdego konta, dopisz do {conf}:{blocks}',
  },
  'init.next.include': {
    en: 'Add this line at the top of ~/.ssh/config, so ssh reads those blocks: {line}',
    pl: 'Dopisz tę linię na początku ~/.ssh/config, żeby ssh czytał te bloki: {line}',
  },
  'init.next.commit': { en: 'Commit and push: git add {files} && git commit -m "Deploy with mydevil-deploy" && git push', pl: 'Zatwierdź i wypchnij: git add {files} && git commit -m "Deploy with mydevil-deploy" && git push' },
  'init.server.reading': { en: 'Reading {host} (read only)…', pl: 'Odczyt {host} (tylko do odczytu)…' },
  'init.server.reading.brand': { en: 'Reading {host}, a {brand} server (read only)…', pl: 'Odczyt {host}, serwera {brand} (tylko do odczytu)…' },
  'init.server.sites': { en: 'Websites on the server: {list}', pl: 'Strony na serwerze: {list}' },
  'init.server.known': { en: 'Host key of {host} from your known_hosts: {type}', pl: 'Klucz hosta {host} z twojego known_hosts: {type}' },
  'init.changes': { en: 'Changes on the server:', pl: 'Zmiany na serwerze:' },
  'init.change.key': {
    en: '  deploy key for {env}: a line in ~/.ssh/authorized_keys of {account} (restrict, expires {date}); the private key goes to {where}',
    pl: '  klucz wdrożeniowy dla {env}: linia w ~/.ssh/authorized_keys konta {account} (restrict, wygasa {date}); klucz prywatny trafia do {where}',
  },
  'init.change.env': { en: '  create {file} (0600) for the production settings of {env}', pl: '  utwórz {file} (0600) na produkcyjne ustawienia {env}' },
  'init.change.openbasedir': {
    en: '  php_openbasedir of {domain}: {value} (replaces the current value; PHP sees it within about 5 minutes)',
    pl: '  php_openbasedir dla {domain}: {value} (zastępuje obecną wartość; PHP widzi ją w ciągu około 5 minut)',
  },
  'init.q.apply': { en: 'Write the files and make these changes?', pl: 'Zapisać pliki i wprowadzić te zmiany?' },
  'init.done': { en: '  done    {what}', pl: '  gotowe  {what}' },
  'init.failed': { en: '  failed  {what}: {error}', pl: '  błąd    {what}: {error}' },
  'init.key.none': {
    en: 'No deploy key is made: {reason}. Pass --key-file <file> to get it as a file, or add one by hand (see Getting started).',
    pl: 'Klucz wdrożeniowy nie powstaje: {reason}. Podaj --key-file <plik>, żeby dostać go jako plik, albo dodaj go ręcznie (zob. Pierwsze kroki).',
  },
  'init.key.no_tool': { en: '{tool} is not installed', pl: 'brak narzędzia {tool}' },
  'init.key.no_cli': { en: '{platform} has no command-line tool for secrets', pl: '{platform} nie ma narzędzia wiersza poleceń do sekretów' },
  'init.where.file': { en: 'the file {file} (0600)', pl: 'plik {file} (0600)' },
  'init.next.secret.done': { en: 'The deploy key of {env} is stored: {where}.', pl: 'Klucz wdrożeniowy {env} jest zapisany: {where}.' },
  'init.next.keyfile': {
    en: 'Store the key from {file} as the CI secret (see CI platforms), then delete the file.',
    pl: 'Zapisz klucz z {file} jako sekret CI (zob. Platformy CI), a potem usuń plik.',
  },
  'init.doctor': { en: 'Checks (doctor):', pl: 'Sprawdzenia (doctor):' },
});

/**
 * The language: --lang when given, otherwise Polish when the locale (LC_ALL, LC_MESSAGES, LANG) is Polish.
 *
 * @param {string | undefined} flag
 * @param {NodeJS.ProcessEnv} env
 * @returns {Lang}
 */
function chooseLang(flag, env) {
  if (flag === 'en' || flag === 'pl') return flag;
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || '';
  return /^pl\b|^pl_/i.test(locale) ? 'pl' : 'en';
}

/**
 * @param {Lang} lang
 * @param {keyof typeof MESSAGES} key
 * @param {Record<string, string | number>} [vars]
 * @returns {string}
 */
function t(lang, key, vars = {}) {
  return MESSAGES[key][lang].replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

export { MESSAGES, chooseLang, t };
