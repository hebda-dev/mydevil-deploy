# Deploy atomowy (prawie zero-downtime)

MyDevil nie ma wbudowanego trybu konserwacji, a zwykły rsync podmienia pliki po kolei. Z `strategy: atomic`
każdy deploy to nowe wydanie, przygotowywane obok działającego i podmieniane dopiero, gdy jest kompletne:

1. rsync wysyła pliki do `<target>.releases/<id>/`, gdzie `<id>` to czas i cztery losowe znaki, np.
   `20261201-101500-ab12`. Niezmienione pliki są kopiowane na serwerze z działającego katalogu (`--copy-dest`),
   więc przez sieć idą tylko zmiany.
2. Wszystko, co pasuje do `exclude` (np. `uploads/`, `node_modules/`, `.env`), jest kopiowane z działającego wydania
   do nowego, więc wykluczone ścieżki należą do serwera dokładnie jak w trybie domyślnym. Ścieżki z `preserve` też są
   kopiowane, a ich wersja z serwera zastępuje wersję z uploadu. Znacznik wydania (`.mydevil-deploy/`) nigdy nie jest
   kopiowany: opisuje tylko działające wydanie.
3. `prepare_command` uruchamia się **wewnątrz nowego wydania**, zanim cokolwiek trafi na produkcję —
   np. `npm ci` nie zmienia już `node_modules` pod działającą aplikacją. Jeśli komenda się nie powiedzie,
   działająca strona pozostaje nietknięta.
4. Dwie operacje `mv` podmieniają katalogi: działający `<target>` trafia do `<target>.releases/<swoje id>`,
   a nowe wydanie zajmuje jego miejsce. Strona jest niedostępna tylko pomiędzy nimi (milisekundy). Jeśli druga
   operacja się nie powiedzie, poprzednie wydanie wraca na miejsce.
5. `after_activate_command` uruchamia się w działającym katalogu (np. `php artisan queue:restart`).
   Przy ustawionym `domain` aplikacje Node.js, Python i Ruby są restartowane, a `health_url` odpytuje stronę z runnera, żeby zimnego startu nie
   odczuł pierwszy odwiedzający. Działa to też jak test dymny: odpowiedź musi pasować do `health_expect`
   (domyślnie 2xx/3xx); 5xx jest ponawiane, dopóki aplikacja startuje, a każda inna niezgodność (np. 404 po
   zepsutym deployu) od razu kończy się błędem.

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
          prepare_command: /usr/local/bin/npm24 ci --omit=dev   # uruchamiane w nowym wydaniu; npm z wersji Node.js strony
          domain: example.com
          health_url: https://example.com/
```

**Zanim to włączysz:**

- **Pliki istniejące tylko na serwerze, które nie są wykluczone, znikają.** Wszystko, co pasuje do `exclude`, jest
  przenoszone; każdy inny plik spoza uploadu znika przy podmianie (zostaje w poprzednim wydaniu w `<target>.releases`).
  Najpierw zrób `dry_run`: pokazuje dokładnie, które pliki zostałyby usunięte.
- **Przenoszone dane są kopiowane, nie linkowane**, więc kroki budowania w nowym wydaniu nigdy nie zmienią działającego. Duże lub często zapisywane katalogi (uploady użytkowników, bazy SQLite) lepiej więc trzymać poza katalogiem
  wydania, np. w `domains/example.com/storage`: są kopiowane przy każdym deployu, a pliki zapisane w nich w trakcie
  deployu trafiają do poprzedniego wydania zamiast do nowego.
- **Wzorce `exclude` są ograniczone** w trybie atomowym do liter, cyfr i `. _ @ + - * ? / [ ]`, bo są używane
  w komendzie na serwerze.
- **Żadnych ścieżek bezwzględnych do nowego wydania.** `prepare_command` działa w `<target>.releases/<id>`;
  wszystko, co zapisuje bieżącą ścieżkę bezwzględną w generowanych plikach (np. cache konfiguracji frameworków,
  virtualenv Pythona), po podmianie wskazywałoby na nieistniejący katalog. Generuj takie pliki w
  `after_activate_command`, w trakcie działania aplikacji albo ze ścieżkami względnymi.
- **Rollback:** poprzednie wydanie czeka w `<target>.releases`, więc powrót do niego jest natychmiastowy i nie
  wymaga uploadu — zob. [Rollback](rollback.md). Gdy krok po podmianie się nie uda (np. health check), deploy
  robi to sam ([Automatyczny rollback](rollback.md#automatyczny-rollback)). Albo ponowny deploy starszego tagu
  (patrz przykład z release'ami powyżej).
- **Dla aplikacji Node.js, Python i Ruby ustaw `domain`.** Na serwerze MyDevil (sprawdzone w grudniu 2026) strony PHP
  i statyczne serwują nowe wydanie od razu po podmianie, ale aplikacja działa na starym kodzie, dopóki nie zostanie
  zrestartowana; z `domain` restart dzieje się automatycznie.
- **Target musi być samym katalogiem WWW** (np. `domains/example.com/public_html`) albo leżeć poza katalogami WWW.
  Target zagnieżdżony w `public_*` jest odrzucany, bo `<target>.releases` byłby dostępny publicznie.
- **Komendy już działają w nowym wydaniu.** Jeśli przełączasz istniejący workflow na `strategy: atomic`, usuń z
  `prepare_command` i `migrate_command` każde `cd` do działającego katalogu. Inaczej zmieniałyby działającą
  stronę zamiast nowego wydania; akcja odrzuca komendy, które wskazują działający katalog.
- `atomic` oznacza dokładną kopię (jak `delete: true`) i ma to samo zabezpieczenie przed zbyt płytkimi ścieżkami.

## Wydania i miejsce na dysku

```text
domains/example.com/
  public_html/                    działające wydanie (prawdziwy katalog)
  public_html.releases/
    20261201-101500-ab12/         poprzednie wydania, od najstarszego
    20261201-120000-cd34/
```

- **`keep_releases`** (domyślnie 2) mówi, ile poprzednich wydań zostaje. Przed każdą wysyłką najstarsze są
  usuwane, więc na serwerze nigdy nie ma więcej niż `keep_releases + 1` kopii strony: w trakcie deployu to
  działające wydanie, zachowane i nowe. System plików MyDevil nie współdzieli bloków między kopiami, więc każde
  wydanie kosztuje pełny rozmiar; duże dane trzymaj poza wydaniem (`exclude`).
- **Wydanie, którego wysyłka albo komendy się nie udały,** zostaje w `<target>.releases` do następnego deployu,
  który je usuwa; nigdy nie trafiło na produkcję.
- **Każde wydanie ma swoje id w znaczniku** (`.mydevil-deploy/release.json`), a akcja zwraca je jako
  [wyjście](inputs.md#wyjścia) `release_id`.
- **Katalogi z wcześniejszych wersji narzędzia** (`<target>.next`, `<target>.prev`) nie są już używane. Deploy je
  zgłasza razem z poleceniem, które je usuwa, ale sam nigdy ich nie usuwa.
- **Ten układ jest stały od 1.0**: `<target>.releases/<id>` (id `RRRRMMDD-GGMMSS-xxxx`), `<target>.shared`,
  `<target>.lock`, `<target>.pre-mydevil-deploy` i znacznik `.mydevil-deploy/release.json` zachowują nazwy i
  znaczenie, więc twoje skrypty mogą na nich polegać (np. na plikach w `<target>.shared`).

## Ścieżki wspólne

Dane, które muszą przetrwać każdy deploy i nie powinny być za każdym razem kopiowane (pliki od użytkowników,
`storage/` Laravela, bazy SQLite, `.env` istniejący tylko na serwerze), wpisz do `shared`:

```yaml
          shared: |
            storage/
            public/uploads/
            .env
```

- Dane leżą w `<target>.shared/` (obok katalogu WWW, nigdy w nim). Każde wydanie ma w ich miejscu symlink, więc
  deploy niczego nie kopiuje ani nie gubi, a każde wydanie (także poprzednie po rollbacku) widzi te same dane.
- **Pierwszy deploy** wypełnia `<target>.shared/<ścieżka>` z działającego wydania, a jeśli go tam nie ma, z uploadu
  (np. szkielet `storage/` z repozytorium). Działające wydanie pracuje na własnej kopii aż do podmiany. Gdy
  `<target>.shared/<ścieżka>` już istnieje, zawsze wygrywa z uploadem.
- `/` na końcu oznacza katalog, który powstaje pusty, jeśli nigdzie go jeszcze nie ma. Plik, którego nigdzie nie ma
  (np. log), i tak dostaje symlink, a aplikacja tworzy go przez niego.
- Symlinki są bezwzględne i wskazują fizyczną ścieżkę katalogu domowego (`/usr/home/<login>/…`), bo wydanie jest
  przenoszone między `<target>.releases/<id>` a katalogiem docelowym i symlink względny by się zepsuł.
- Ścieżki wspólne nie są przenoszone jak ścieżki wykluczone, a ta sama ścieżka nie może być w `shared` i w `preserve`.
  Żadne z nich nie może obejmować znacznika wydania `.mydevil-deploy/`, który należy tylko do jednego wydania.
- **Strony PHP** czytają pliki tylko z katalogów, które wymienia opcja `php_openbasedir`; domyślnie to sam katalog
  WWW. Deploy, który zakłada `<target>.shared`, wypisuje polecenie dodające go do listy, na przykład:

  ```bash
  devil www options example.com php_openbasedir /usr/home/<login>/domains/example.com/public_html:/usr/home/<login>/domains/example.com/public_html.shared
  ```

  Uruchom je raz na serwerze. PHP widzi zmianę po około 5 minutach; do tego czasu strona nie przeczyta wspólnych
  plików, więc ten pierwszy deploy zrób wtedy, gdy krótka przerwa jest do przyjęcia, albo uruchom polecenie przed
  nim. Aplikacje Node.js, Python i Ruby oraz pliki statyczne niczego nie potrzebują: serwer WWW i aplikacje
  podążają za symlinkami.

## Pierwszy deploy, blokada i znacznik wydania

`strategy: atomic` jest domyślne. Każde wydanie dostaje znacznik `.mydevil-deploy/release.json` (id, czas, wersja
narzędzia, strategia, commit). Katalogu, którego nazwa zaczyna się od kropki, serwer WWW MyDevil nie udostępnia.

- **Pierwszy deploy do katalogu bez znacznika** zatrzymuje się, jeśli katalog ma pliki, i je wymienia: pliki, których
  nie ma w źródle ani w `exclude`, zniknęłyby po drugim deployu. Dopisz do `exclude` to, co serwer ma zachować (np.
  `wp-content/uploads/`), albo raz ustaw `adopt: true`: katalog zostanie najpierw skopiowany do
  `<target>.pre-mydevil-deploy`, którego narzędzie nigdy nie usuwa. Pusty albo nieistniejący katalog niczego nie wymaga.
- **Tylko jeden deploy naraz.** `preflight` tworzy `<target>.lock` (obok katalogu docelowego, nigdy w nim). Drugi deploy
  zatrzymuje się z informacją, kto i od kiedy trzyma blokadę. Blokada znika na końcu, po błędzie i po anulowaniu
  joba. Jeśli przerwany deploy ją zostawił, usuń ją przez `mydevil-deploy unlock --force` (zob. [CLI](cli.md)).
