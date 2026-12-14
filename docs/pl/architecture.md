# Architektura

Jak podzielony jest kod i gdzie przebiegają granice zaufania. Przeczytaj to przed zmianą czegokolwiek, co
dotyka danych od użytkownika, kluczy, procesów potomnych albo skryptów uruchamianych na serwerze.

## Punkty wejścia

| Plik | Uruchamiany jako | Co robi |
|---|---|---|
| `src/main.js` | akcja GitHuba (`action.yml`, `node24`) | czyta parametry, zapisuje klucz w prywatnym katalogu tymczasowym, wdraża |
| `src/post.js` | krok `post` akcji | usuwa katalog z kluczem, także po błędzie i po anulowaniu |
| `bin/mydevil-deploy.js` | CLI (`npx mydevil-deploy`) | sygnały, `init`, obsługa klucza (ssh-agent albo `MYDEVIL_SSH_KEY`), wdrożenie |
| `src/cli.js` | używany przez CLI | opcje wiersza poleceń, `--help`, plik `--config`, odczyt połączonych ustawień |
| `src/init.js`, `src/init/` | `mydevil-deploy init` | wykrywa projekt, pyta (tylko w terminalu), odczytuje serwer przez ssh użytkownika; zmiany na serwerze tylko po „tak”, każda powtarzalna (`src/remote/init.js`); klucz hosta tylko z known_hosts użytkownika, nigdy z ssh-keyscan; klucz wdrożeniowy powstaje w katalogu 0700 zawsze usuwanym, trafia do gh/glab tylko przez stdin i jest dodawany na serwerze (`restrict`, termin) dopiero, gdy ma go CI; wygenerowane pliki przypinają każdą akcję i obraz (`src/init/pins.js`); konta do wyboru (`src/init/accounts.js`) są tylko czytane z `~/.ssh/config`, `known_hosts` i pliku konfiguracyjnego, nic nie wychodzi poza komputer, a pokazywane są tylko odpowiedzi, które init by przyjął; klucz konta (`src/init/keys.js`) trafia do `~/.ssh` dopiero po „tak” i razem z innymi plikami: własny `~/.ssh/mydevil-deploy.conf` (0600) i jedna linia `Include` na początku `~/.ssh/config` (zostaje kopia, link zostaje bez zmian); `ssh -G` i `ssh-add -L` tylko czytają; propozycja nowego konta (`src/init/signup.js`) tylko pokazuje linki z rejestru marek, nie łączy się z siecią i otwiera przeglądarkę dopiero po numerze linku, bez powłoki i bez zmiennych, które mogą trzymać sekrety |

Akcja i CLI wywołują te same funkcje `readConfig` i `deploy` z `src/deploy.js`, więc walidacja i kroki
wdrożenia są wszędzie takie same.

## Moduły i granice zaufania

| Moduł | Granica | Zasada |
|---|---|---|
| `src/validate.js` | dane od użytkownika (parametry akcji, opcje CLI, plik konfiguracyjny) | ścisłe listy dozwolonych wartości; wartość, która nie pasuje, jest odrzucana, nigdy „czyszczona” |
| `src/workflow.js` | wyjście do runnera GitHuba | wszystko, co mogłoby zostać odczytane jako polecenie workflow, jest escapowane; sekrety są maskowane linia po linii |
| `src/ssh.js` | klucze prywatne i procesy potomne | klucze tylko w plikach `0600` w katalogu `0700`; programy uruchamiane bez powłoki, z minimalnym środowiskiem |
| `src/rsync.js` | argumenty uploadu | wyłącznie tablice argumentów; `.git` jest zawsze wykluczony, a plik konfiguracyjny zawsze ukryty (`configHidePatterns`) |
| `src/remote/sh.js` | skrypty uruchamiane na serwerze i tekst, który z niego wraca | każda ścieżka jest ponownie sprawdzana ścisłym wzorcem; skrypty są opakowane w `sh -c '…'` i odrzucają apostrofy; tekst odczytany z serwera trafia do komunikatów tylko przez `printable` (znaki sterujące zastąpione), bo może go zapisać wszystko, co działa na koncie |
| `src/remote/atomic.js` | tryb atomowy na serwerze | `<target>.releases/<id>` obok katalogu docelowego, nigdy w web roocie; zamiana przez dwie zmiany nazwy; najwyżej `keep_releases + 1` kopii; ścieżki `shared` to bezwzględne symlinki do `<target>.shared`, zasiewane tylko z prawdziwych kopii (nigdy przez symlink) |
| `src/remote/guard.js` | blokada, znacznik wydania, adopcja na serwerze | blokada przez `mkdir` (atomowe), zwalniana tylko tokenem właściciela; nowe wydanie atomowe jest oczekujące, dopóki podmiana nie zrobi go działającym; wartości w skryptach ze ścisłego alfabetu |
| `src/remote/devil.js` | wyjście `devil` na serwerze | czytane po kolumnach; nieznany układ to błąd, nigdy zgadywanie |
| `src/remote/db.js` | kopia bazy na serwerze | dane logowania tylko z `~/.my.cnf` / `~/.pgpass`, nigdy w wierszu poleceń |
| `src/errors.js` | błędy pokazywane użytkownikowi | każdy błąd to `MddError` z kodem z katalogu, opisanym w [Kodach błędów](errors.md) |
| `src/config.js` | plik konfiguracyjny i jego środowiska | tylko klucze z rejestru oraz `$schema`, `preset`, `runtime` i `environments`; klucz prywatny i parametry tylko dla akcji są odrzucane; przy kilku środowiskach trzeba wybrać jedno |
| `src/presets/` | presety (`static@1`, `php@1`, `node@1`, `laravel@1`, `wordpress@1`, `wordpress-theme@1`, `wordpress-plugin@1`, `django@1`) | zamrożone dane, jeden plik na wersję; `test/fixtures/presets.lock` przypina hash każdej, więc opublikowana wersja nie może się zmienić; typ strony jest sprawdzany w preflight |
| `src/doctor.js` | `check` i `doctor` | niczego nie zmienia: sprawdzenia ustawień bez sieci, potem tylko polecenia czytające na serwerze (skrypty z `src/remote/doctor.js` i strażnika); każdy wynik ma status, opcjonalny kod błędu i wskazówkę |
| `src/messages.js` | teksty `check` i `doctor` po angielsku i po polsku | te same `{nazwy}` w obu językach (sprawdzane testem); kody błędów zostają po angielsku |
| `src/runtime.js` | `runtime` i placeholdery w poleceniach | wersje sprawdzane z `data/mydevil-facts.json` (publiczne fakty w paczce) przed połączeniem; placeholdery to stałe ścieżki bezwzględne, nieznany placeholder to błąd |
| `src/brand.js` | marka serwera (MyDevil, SMALL.PL, hostUNO) | rozpoznawana tylko z domeny `host` (bez osobnego ustawienia), według rejestru w `data/mydevil-facts.json`; nieznany host zostaje bez marki i działa jak dotąd, bez zgadywania. Komunikaty podają nazwę marki albo DevilWEB, gdy marka jest nieznana; `doctor` przed sprawdzeniem `hosting` rozwija alias z `~/.ssh/config` przez `ssh -G` (bez połączenia) |
| `src/schema.js` | JSON Schema pliku konfiguracyjnego | generowany z rejestru; `schema/v1.json` jest z nim porównywany |
| `src/upgrade.js` | `config upgrade`: plik konfiguracyjny i pliki CI po zmianie kontraktu | tylko na żądanie, nigdy w czasie deployu; zmiany, które zmieniłyby deploy, są pytaniami, a domyślna odpowiedź zostawia dotychczasowe zachowanie; pliki CI zmieniane linia po linii (parametry tej akcji, opcje polecenia `mydevil-deploy`), wszystko niejasne zostaje dla użytkownika; zapis po „tak”, przez plik tymczasowy i `rename` |
| `src/version.js` | wersja paczki | czytana z `package.json`; podpowiedzi podają `npx --yes mydevil-deploy@<ta wersja>`, nigdy inną |
| `src/settings.js` | lista ustawień | każde ustawienie raz: parametr akcji, opcja CLI, krótkie opisy; `action.yml`, `--help` i dokumentacja są z nim porównywane |
| `src/git.js` | `source_git`: zatwierdzony stan źródła | `git archive` do nowego katalogu tymczasowego `0700`, usuwanego na końcu i po anulowaniu; `git` i `tar` bez powłoki; niezatwierdzone zmiany w śledzonych plikach zatrzymują deploy |
| `src/upload-guard.js` | strażnik uploadu | lista plików pochodzi od samego rsync (te same wykluczenia), nie z własnej implementacji jego wzorców; lista dłuższa niż limit odczytu to błąd, a nie skrócone sprawdzenie |
| `src/report.js` | podsumowanie joba i linie JSON | każda wartość w podsumowaniu Markdown jest zamieniana na encje, więc nazwa pliku w błędzie nie zmieni strony; linie JSON idą na stdout, wszystko inne na stderr |
| `src/steps.js` | kolejność kroków | stała lista [kroków](steps.md); krok się wykonuje albo jest pomijany z powodem, nieudany krok zatrzymuje resztę |
| `src/deploy.js` | co robi każdy krok | czyta ustawienia przez walidatory i wykonuje kroki |

## Zasady przy zmianach

- Kod uruchamiany przez użytkowników korzysta wyłącznie z wbudowanych modułów Node.js (zob.
  [Rozwój](development.md)).
- Nowe i zmieniane moduły zaczynają się od `// @ts-check`; typy są zapisane w JSDoc, nie ma kroku builda.
- Wartość od użytkownika trafia do powłoki tylko w skrypcie zdalnym i tylko wtedy, gdy przyjął ją walidator z
  `src/validate.js` oraz sprawdzenie ścieżki w `src/remote/sh.js`.
- Nowe zachowanie wymaga testu, najlepiej w lokalnym harnessie end-to-end (`test/e2e.test.js`,
  `test/cli.test.js`), który używa prawdziwego `rsync` z podstawionym `ssh`.
