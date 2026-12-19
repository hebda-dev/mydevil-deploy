# Kody błędów

Każdy błąd zgłaszany przez akcję i CLI zaczyna się od kodu, np. `MDD-103: Invalid host: …`. Znajdź kod poniżej:
każdy wpis mówi, co poszło nie tak i jak to naprawić. Znaczenie kodu nigdy się nie zmienia; późniejsze wydanie
może dodać nowe kody.

## Ustawienia i walidacja (1xx)

### MDD-101

**Brak wymaganego ustawienia.** Ustaw parametr albo opcję podaną w komunikacie.

### MDD-102

**Ustawienie typu tak/nie ma inną wartość.** Użyj true albo false.

### MDD-103

**Nieprawidłowy host.** Podaj nazwę serwera SSH, np. s1.mydevil.net (CLI przyjmuje też alias Host z ~/.ssh/config).

### MDD-104

**Nieprawidłowy port.** Podaj liczbę od 1 do 65535, zwykle 22.

### MDD-105

**Nieprawidłowa nazwa użytkownika.** Podaj login konta hostingu, taki jak w panelu DevilWEB.

### MDD-106

**Nieprawidłowy katalog docelowy.** Podaj ścieżkę w rodzaju domains/example.com/public_html: litery, cyfry i . _ @ + -, bez „..”, nie sam katalog domowy.

### MDD-107

**Nieprawidłowy katalog źródłowy.** Wskaż w source istniejący katalog wewnątrz workspace (akcja) albo bieżącego katalogu (CLI).

### MDD-108

**Nieprawidłowy wzorzec exclude.** Wzorce nie mogą zaczynać się od !, + ani -; w trybie atomowym używaj tylko liter, cyfr i . _ @ + - * ? / [ ].

### MDD-109

**Nieprawidłowa domena.** Podaj nazwę domeny, np. example.com.

### MDD-110

**Nieprawidłowe ustawienia health checku.** health_url: adres http(s) bez loginu i hasła; health_expect: kod lub zakres kodów albo jedna linia tekstu.

### MDD-111

**Nieprawidłowa ścieżka preserve.** Podaj ścieżki względne wobec katalogu docelowego i tylko razem z atomic: true.

### MDD-112

**Tryb atomowy wewnątrz web rootu.** Ustaw sam web root jako katalog docelowy, np. domains/example.com/public_html.

### MDD-113

**Polecenie zmienia działający katalog w trybie atomowym.** W trybie atomowym polecenia działają już w nowym wydaniu; usuń cd do działającego katalogu.

### MDD-114

**Nieprawidłowe ustawienia kopii bazy.** Sprawdź db_backup, db_host, db_name, db_user, db_backup_dir i db_backup_keep; kopia wymaga też migrate_command.

### MDD-115

**Nieprawidłowy plik konfiguracyjny.** Plik --config musi być obiektem JSON z nazwami ustawień jako kluczami (snake_case).

### MDD-116

**Sekret w pliku konfiguracyjnym.** Usuń klucz z pliku; użyj ssh-agenta, --identity albo MYDEVIL_SSH_KEY.

### MDD-117

**Ustawienie ma zły typ.** Użyj tekstu, true/false albo listy tekstów, jak mówi komunikat.

### MDD-118

**Nieprawidłowy wiersz poleceń.** Uruchom mydevil-deploy --help, żeby zobaczyć opcje.

### MDD-119

**Sprzeczne opcje klucza.** Używaj MYDEVIL_SSH_KEY razem z MYDEVIL_KNOWN_HOSTS (albo --known-hosts) i nie razem z --identity.

### MDD-120

**Nie można użyć pliku lokalnego.** Podaj istniejący plik, którego ścieżka nie zawiera spacji.

### MDD-121

**Nieobsługiwany system operacyjny.** Uruchom na Linuksie albo macOS (runner linuksowy, np. ubuntu-latest, albo WSL na Windowsie).

### MDD-122

**Ustawienie ma nową nazwę.** Użyj nowej nazwy podanej w komunikacie; mydevil-deploy config upgrade zmieni ją za ciebie w pliku konfiguracyjnym i w plikach CI (zob. dokumentację CLI).

### MDD-123

**Nieprawidłowa strategia.** Użyj strategy atomic albo sync; delete działa tylko z sync.

### MDD-124

**Restart niemożliwy.** restart to auto, true albo false; true wymaga domain, a devil restartuje tylko strony Node.js, Python i Ruby.

### MDD-125

**Nieprawidłowy wzorzec allow_files.** Podaj ścieżki względne wobec źródła, po jednej w linii: * w obrębie nazwy, ** przez katalogi, bez „..”.

### MDD-126

**Nieprawidłowe keep_releases.** Podaj liczbę całkowitą od 1 do 20, i tylko przy strategy: atomic.

### MDD-127

**Nieprawidłowa ścieżka shared.** Podaj ścieżki względne wobec katalogu docelowego, tylko przy strategy: atomic, bez zagnieżdżeń i bez powtórzeń w preserve.

### MDD-128

**Nieprawidłowe ustawienia rollbacku.** command to deploy albo rollback; rollback wymaga strategy: atomic, a rollback_to (--to) to id wydania, np. 20261201-101500-ab12.

### MDD-129

**Nieprawidłowe środowisko.** Wybierz środowisko z pliku konfiguracyjnego przez --env (env w akcji); nazwy z małych liter, cyfr, - i _.

### MDD-130

**Nieprawidłowy runtime.** Ustaw runtime na najwyższym poziomie pliku konfiguracyjnego jako obiekt wersji dostępnych na serwerach DevilWEB, w cudzysłowach, np. { "php": "8.4", "node": "24" }.

### MDD-131

**Nieprawidłowy placeholder.** Użyj {node}, {npm}, {npx}, {php}, {composer}, {python} albo {pip}, z odpowiednim runtime w pliku konfiguracyjnym; inne nawiasy klamrowe zapisz ze spacją w środku, np. { print }.

### MDD-132

**Nieprawidłowy preset.** Podaj preset razem z wersją, np. "node@1"; listę presetów zawiera dokumentacja (Presety).

### MDD-133

**Aktualizacja pliku konfiguracyjnego nie została potwierdzona.** Odpowiedz y na pytanie albo dodaj --yes, gdy nie ma terminala (skrypty, CI); --dry-run tylko pokazuje zmiany, a --check tylko mówi, czy jakieś są.

## Klucze, SSH i programy lokalne (2xx)

### MDD-201

**To nie jest klucz prywatny.** Przekaż cały klucz prywatny, razem z liniami BEGIN i END.

### MDD-202

**Klucz prywatny ma hasło.** Użyj osobnego klucza wdrożeniowego bez hasła (ssh-keygen -t ed25519 -N "").

### MDD-203

**Nieprawidłowe known_hosts.** Przekaż linie known_hosts serwera, np. wynik ssh-keyscan s1.mydevil.net sprawdzony z odciskiem, który hosting publikuje na stronie pomocy Fingerprint.

### MDD-204

**Nie można uruchomić lokalnego programu.** Zainstaluj ssh i rsync i upewnij się, że są w PATH.

### MDD-205

**Program wypisał więcej, niż narzędzie czyta.** Dotyczy listy plików strażnika uploadu: wyklucz duże katalogi generowane (np. node_modules), których serwer nie potrzebuje.

### MDD-206

**Nie można wysłać zatwierdzonego stanu (source_git).** Upewnij się, że source jest w repozytorium git z co najmniej jednym commitem, i zatwierdź albo odłóż zmiany w śledzonych plikach (--allow-dirty w CLI i tak wysyła ostatni commit).

## Wysyłka (3xx)

### MDD-301

**Wysyłka się nie udała.** Przeczytaj komunikaty rsync i ssh powyżej: najczęstsze przyczyny to odrzucony klucz, niezgodny klucz hosta albo brak katalogu.

### MDD-302

**Pliki wyglądające na sekrety trafiłyby do katalogu publicznego.** Usuń je ze źródła albo dodaj do exclude; jeśli mają być publiczne, wpisz je do allow_files.

## Kroki na serwerze (4xx)

### MDD-401

**Polecenie na serwerze się nie powiodło.** Przeczytaj wyjście polecenia powyżej; uruchom je ręcznie przez SSH, żeby zobaczyć pełny błąd.

### MDD-402

**Migracja się nie udała.** Popraw migrację; komunikat mówi, czy nowe wydanie zostało włączone i jak przywrócić kopię.

### MDD-403

**Health check się nie powiódł.** Ustaw health_url na stronę, która odpowiada tak, jak mówi health_expect, i sprawdź logi aplikacji na serwerze.

### MDD-404

**Nieoczekiwane wyjście devil.** Hosting mógł zmienić narzędzie devil. Ustaw target i restart jawnie i zgłoś to razem z wyjściem (bez loginu i domen).

### MDD-405

**Strona nie pasuje do ustawień.** Sprawdź domain w panelu DevilWEB (devil www list): domena musi istnieć, a strona bez katalogu publicznego (np. proxy) wymaga target.

### MDD-406

**Trwa inny deploy.** Poczekaj, aż się skończy. Jeśli został przerwany i zostawił blokadę, usuń ją przez mydevil-deploy unlock --force.

### MDD-407

**Katalog docelowy ma pliki spoza tego narzędzia.** Wpisz do exclude to, co serwer ma zachować, albo raz ustaw adopt: true: kopia zostanie w <target>.pre-mydevil-deploy.

### MDD-408

**Brak wydania, do którego można wrócić.** Uruchom mydevil-deploy releases, żeby zobaczyć zachowane wydania, i wskaż jedno przez --to (rollback_to w akcji), albo wdroż ponownie starszą wersję.

### MDD-409

**Rollback nie został potwierdzony.** Odpowiedz y na pytanie albo dodaj --yes, gdy nie ma terminala (skrypty, CI).

### MDD-410

**Typ strony nie pasuje do presetu.** Wybierz preset dla tego typu strony albo zmień typ w panelu DevilWEB (np. strona Node.js dla node@1).

### MDD-411

**Nie da się założyć blokady obok targetu.** Katalog, w którym leży target (np. domains/example.com), musi istnieć na serwerze i przyjmować nowe pliki: sprawdź, czy w target nie ma literówki, najpierw dodaj stronę w panelu DevilWEB albo zwolnij miejsce, jeśli konto przekroczyło limit.

### MDD-412

**Na serwerze brakuje binarki runtime’u.** Wybierz wersję runtime’u, którą serwer ma (znane wersje pokazuje mydevil-deploy check), albo zapytaj wsparcie swojego hostingu.

## Bazy danych (5xx)

### MDD-501

**Kopia bazy się nie udała.** Sprawdź ~/.my.cnf albo ~/.pgpass na serwerze (prawa 600) i ustawienia db_*; migrate_command nie zostało uruchomione.

## Kreator init (6xx)

### MDD-601

**Kreator przerwał pracę.** Nic nie zostało zapisane. Uruchom mydevil-deploy init jeszcze raz (z --force, żeby nadpisać istniejący plik).

### MDD-602

**Nieprawidłowa odpowiedź w kreatorze.** Odpowiedz tak, jak mówi pytanie; kreator zapyta ponownie.


### MDD-603

**init potrzebuje więcej odpowiedzi.** Podaj flagi wymienione w komunikacie (np. --preset node --host s1.mydevil.net --username login --domain example.com) albo uruchom init w terminalu.

### MDD-604

**Klucz hosta serwera jest nieznany.** Połącz się raz przez ssh login@serwer i porównaj odcisk z tym, który hosting publikuje na stronie pomocy Fingerprint; init kopiuje zaufany klucz z known_hosts. Albo uruchom init z --no-server.

### MDD-605

**Nie udało się przekazać klucza wdrożeniowego.** Sprawdź, czy gh albo glab jest zalogowany do repozytorium (gh auth status, glab auth status), albo podaj --key-file; klucz nie został dodany na serwerze.

### MDD-606

**init: konto środowiska, którego nie konfiguruje.** Podawaj --account <środowisko>=login@serwer tylko dla środowisk z --env (albo z istniejącego pliku konfiguracyjnego), np. --env production,staging --account staging=login@s1.mydevil.net.

## Środowisko i wewnętrzne zabezpieczenia (9xx)

### MDD-901

**Akcja nie działa na runnerze GitHub Actions.** Używaj akcji w workflow GitHub Actions; lokalnie używaj CLI.

### MDD-902

**Wewnętrzne sprawdzenie bezpieczeństwa.** Wartość trafiła tam, gdzie nie powinna. Zgłoś to (SECURITY.md), z komunikatem, ale bez sekretów.
