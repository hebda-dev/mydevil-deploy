# Parametry

| Parametr              | Wymagany | Domyślnie            | Opis |
|-----------------------|----------|----------------------|------|
| `host`                | tak¹     |                      | np. `s1.mydevil.net`, `s1.small.pl` albo `s1.hostuno.com` ([Hosting](hosting.md)) |
| `port`                | nie      | `22`                 | port SSH |
| `username`            | tak¹     |                      | login konta hostingu |
| `ssh_private_key`     | tak      |                      | klucz prywatny (bez hasła), z `secrets` |
| `known_hosts`         | tak¹     |                      | wpis(y) known_hosts serwera; publiczne, więc mogą być w pliku konfiguracyjnym |
| `source`              | nie      | `.`                  | katalog w workspace; wysyłana jest jego **zawartość** |
| `source_git`          | nie      | `false`              | wyślij ostatni commit katalogu `source` (`git archive HEAD`) zamiast plików z dysku — zob. [Wysyłka ostatniego commita](cli.md#wysyłka-ostatniego-commita) |
| `domain`              | nie      |                      | strona tak jak w panelu DevilWEB, np. `example.com`; ustala domyślne `target`, `restart` i `health_url` |
| `target`              | tak albo `domain` |                      | katalog na serwerze, względny do `$HOME` lub absolutny; z `domain` domyślnie katalog publiczny strony |
| `strategy`            | nie      | `atomic`             | `atomic`: wysyłka nowego wydania do `<target>.releases/<id>`, potem podmiana katalogów — patrz [Deploy atomowy](atomic.md); `sync`: wysyłka prosto do katalogu docelowego |
| `keep_releases`       | nie      | `2`                  | tylko `strategy: atomic`: liczba poprzednich wydań w `<target>.releases` (1–20); każde to pełna kopia strony |
| `rollback_on_failure` | nie      | `true`               | tylko `strategy: atomic`: `true` (domyślnie) albo `false` — rollback, gdy krok po podmianie się nie uda; zob. [Automatyczny rollback](rollback.md#automatyczny-rollback) |
| `adopt`               | nie      | `false`              | zgoda na pierwszy atomowy deploy do katalogu, którego nie utworzyło narzędzie; kopia zostaje w `<target>.pre-mydevil-deploy` |
| `delete`              | nie      | `false`              | tylko `strategy: sync`: usuń pliki nieobecne w źródle (`--delete-after`) |
| `exclude`             | nie      | `.github/`           | wzorce rsync, po jednym w linii; zastępują domyślne (albo listę presetu), chyba że jedna linia to `...`, która ją zachowuje. `.git` jest wykluczany **zawsze**; wzorce zaczynające się od `!`, `+` lub `-` (składnia reguł rsync) są odrzucane |
| `allow_files`         | nie      |                      | pliki, które [strażnik uploadu](security.md#strażnik-uploadu) przepuszcza, po jednym wzorcu w linii (`*`, `**`), względem `source` |
| `shared`              | nie      |                      | tylko `strategy: atomic`: ścieżki, do których każde wydanie ma symlink w `<target>.shared` (np. `storage/`, `.env`), po jednej w linii — patrz [Ścieżki wspólne](atomic.md#ścieżki-wspólne) |
| `preserve`            | nie      |                      | tryb atomowy: ścieżki, których wersja z serwera zastępuje wersję z uploadu (np. `.env`), po jednej w linii; wykluczone ścieżki są przenoszone automatycznie |
| `dry_run`             | nie      | `false`              | tylko podgląd zmian |
| `prepare_command`     | nie      |                      | komenda wykonywana na serwerze po synchronizacji (tryb atomowy: w nowym wydaniu w `<target>.releases`, przed podmianą); może zawierać [placeholdery](config.md#wersje-runtimeów-i-placeholdery), np. `{npm}` |
| `migrate_command`     | nie      |                      | komenda migracji uruchamiana na serwerze — patrz [Migracje bazy danych](migrations.md); może zawierać [placeholdery](config.md#wersje-runtimeów-i-placeholdery), np. `{npm}` |
| `db_backup`           | nie      | `none`               | `mysql` lub `postgresql`: zrzut bazy tuż przed `migrate_command` |
| `db_host`             | przy kopii |                      | np. `mysql1.mydevil.net`, `pgsql1.mydevil.net` |
| `db_name`             | przy kopii |                      | nazwa bazy |
| `db_user`             | nie      | `db_name`            | użytkownik bazy |
| `db_backup_dir`       | nie      | `mydevil-deploy-backups` | względem katalogu domowego, nigdy w `public_*` |
| `db_backup_keep`      | nie      | `10`                 | liczba najnowszych kopii każdej bazy do zachowania |
| `after_activate_command` | nie      |                      | komenda wykonywana na serwerze, gdy nowe pliki już działają (tryb atomowy: w działającym katalogu, po podmianie); może zawierać [placeholdery](config.md#wersje-runtimeów-i-placeholdery), np. `{npm}` |
| `restart`             | nie      | `auto`               | `auto`: `devil www restart <domena>` dla stron Node.js, Python i Ruby, dla innych pominięty; `true` albo `false` |
| `health_url`          | nie      |                      | URL odpytywany po deployu jako health check (wywołuje też zimny start); odpowiedź musi pasować do `health_expect` (5xx ponawiane, inne niezgodności od razu błąd); z `domain` domyślnie `https://<domain>/`, `off` wyłącza |
| `health_expect`       | nie      | `200-399`            | kod lub zakres kodów (np. `200`, `200-399`) albo tekst, który strona musi zawierać |
| `config`              | nie      | `mydevil-deploy.json` | plik konfiguracyjny w workspace, czytany, jeśli istnieje — zob. [Plik konfiguracyjny](config.md); parametry ustawione w workflow mają pierwszeństwo |
| `env`                 | nie      |                      | środowisko z pliku konfiguracyjnego; wymagane, gdy jest ich kilka |
| `command`             | nie      | `deploy`             | `deploy` (domyślnie) albo `rollback`: przywrócenie wcześniejszego wydania — patrz [Rollback](rollback.md) |
| `rollback_to`         | nie      |                      | przy `command: rollback`: id wydania; puste oznacza najnowsze starsze od działającego |

¹ W workflow albo w [pliku konfiguracyjnym](config.md). Wartość ustawiona w workflow wygrywa z plikiem; pominięty
(albo pusty) parametr nigdy nie przykrywa wartości z pliku.

Kroki, którymi sterują te parametry, i ich kolejność opisuje strona [Kroki wdrożenia](steps.md). Błąd w dowolnym
kroku przerywa deploy.

## Wyjścia

| Wyjście | Wartość |
|---|---|
| `release_id` | id wydania utworzonego przez ten deploy, np. `20261201-101500-ab12` (także w `.mydevil-deploy/release.json` na serwerze) |
| `url` | adres strony: `https://<domain>/` przy `domain`, w przeciwnym razie początek adresu `health_url` (schemat, host, port); puste bez obu |
| `changed_files` | liczba plików wysłanych albo usuniętych przez upload (w dry-runie: które zostałyby wysłane lub usunięte); nie liczą się pliki o niezmienionej treści ani, w trybie atomowym, pliki, które miało tylko poprzednie wydanie |
| `db_backup_file` | ścieżka kopii bazy wykonanej przed migracjami (względem katalogu domowego); ustawiana zaraz po zrobieniu kopii, więc także wtedy, gdy migracja się nie uda |

`url` nadaje się na adres środowiska, do którego idzie deploy:

```yaml
    environment:
      name: production
      url: ${{ steps.deploy.outputs.url }}
```

(z `id: deploy` przy kroku, który używa akcji). Akcja pisze też **podsumowanie joba**: strategia, katalog
docelowy, adres, liczba zmienionych plików, health check, kopia bazy oraz każdy krok z wynikiem i czasem.
Podsumowanie powstaje także po nieudanym kroku i pokazuje, gdzie deploy się zatrzymał.

## Anulowanie

Anulowanie workflow zatrzymuje lokalny proces `rsync`/`ssh` i zamyka połączenie: zdalna część rsync kończy się
razem z nim, ale długo działająca komenda zdalna (np. `npm ci`) może trwać, dopóki nie spróbuje czegoś wypisać;
komenda, która nic nie wypisuje, działa do końca. Tymczasowy klucz i tak zostaje usunięty, a w trybie atomowym
nowa wersja nie zostaje aktywowana.

## Ograniczenia

- **`strategy: sync` nie jest atomowe.** Pliki są podmieniane po kolei, więc w trakcie działania rsync strona może
  przez chwilę serwować mieszankę starych i nowych plików. Usuwanie (`delete: true`) następuje dopiero po przesłaniu
  wszystkich plików. Domyślne [`strategy: atomic`](atomic.md) podmienia za to kompletne wydanie.
- **Pliki są porównywane po zawartości** (`rsync --checksum`), więc przy każdym deployu obie strony czytają
  wszystkie pliki. Dla typowych stron to szybkie, a przesyłane i logowane są tylko pliki, których treść się zmieniła.
- **Katalog docelowy musi istnieć.** rsync nie tworzy brakujących katalogów nadrzędnych —
  MyDevil tworzy `domains/<domena>/public_*` przy dodaniu domeny w panelu.
- **Tylko runnery Linux/macOS** (zalecany `ubuntu-latest`). Na Windowsie akcja od razu kończy się błędem.
