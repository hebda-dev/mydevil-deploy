# Kroki wdrożenia

Każde wdrożenie wykonuje te same kroki w tej samej kolejności. Krok albo się wykonuje, albo jest pomijany z
podanym powodem, a log pokazuje jedno i drugie: na GitHubie każdy wykonany krok to zwijana grupa, CLI wypisuje
linię nagłówka.

| # | Krok | Co dziś robi | Pomijany, gdy |
|---|---|---|---|
| 1 | `preflight` | z `domain`: czyta `devil www list`, sprawdza, czy strona istnieje, bierze z niej `target`, jeśli nie jest ustawiony, i decyduje o restarcie; uruchamia [strażnika uploadu](security.md#strażnik-uploadu); zakłada [blokadę](atomic.md#pierwszy-deploy-blokada-i-znacznik-wydania); w trybie atomowym sprawdza pierwszy deploy (`adopt`) | nigdy |
| 2 | `upload` | rsync do katalogu docelowego; w [trybie atomowym](atomic.md) najpierw usuwa najstarsze wydania ponad `keep_releases`, potem wysyła nowe wydanie do `<target>.releases/<id>` | nigdy |
| 3 | `shared` | tryb atomowy: kopiuje wykluczone ścieżki i ścieżki `preserve` z działającego wydania do nowego oraz tworzy symlinki ścieżek [`shared`](atomic.md#ścieżki-wspólne) do `<target>.shared` | `strategy: sync` |
| 4 | `prepare` | uruchamia `prepare_command` (tryb atomowy: w nowym wydaniu, zanim zostanie włączone) | `prepare_command` nie jest ustawione |
| 5 | `migrate` | [kopia bazy](migrations.md), jeśli ustawiono `db_backup`, potem `migrate_command` | `migrate_command` nie jest ustawione |
| 6 | `activate` | tryb atomowy: włącza nowe wydanie dwiema zmianami nazwy | `strategy: sync` (pliki działają od razu po wysłaniu) |
| 7 | `after_activate` | uruchamia `after_activate_command` (tryb atomowy: w działającym katalogu, po podmianie) | `after_activate_command` nie jest ustawione |
| 8 | `restart` | `devil www restart <domain>` dla stron Node.js, Python i Ruby (`restart: auto`) | brak `domain`, `restart: false` albo strona, której devil nie restartuje (PHP, statyczna, proxy) |
| 9 | `health` | odpytuje `health_url` i sprawdza odpowiedź według `health_expect` (5xx i błędy sieci są ponawiane, każda inna niezgodność od razu kończy się błędem; na stronie PHP najpierw czeka 3 s i ponawia każdą niezgodność, bo PHP przez chwilę po zmianie plików odpowiada jeszcze z poprzednich) | brak `health_url` i `domain` (z `domain` domyślnie `https://<domain>/`) albo `health_url: off` |
| 10 | `cleanup` | zwalnia blokadę i podaje wynik | nigdy |

[Rollback](rollback.md) wykonuje te same kroki: `upload`, `shared`, `prepare` i `migrate` są pomijane (wydanie
już jest na serwerze), a `activate` przywraca wcześniejsze wydanie.

Od 1.0 nazwy i kolejność tych kroków się nie zmieniają. Późniejsze wydanie może dodać krok (zmienią się wtedy
`index` i `total` w `step_start` w [`--json`](cli.md#wyjście-json---json)), ale nigdy nie usunie ani nie przestawi
istniejącego, więc skrypty powinny rozpoznawać krok po nazwie.

`prepare_command`, `migrate_command` i `after_activate_command` działają przez SSH bez terminala i z ustawionym
`NO_COLOR=1`, więc narzędzia zgodne z [no-color.org](https://no-color.org/) (artisan, Composer i inne) nie
wstawiają kodów kolorów do logu CI.

[Podsumowanie joba](inputs.md#wyjścia) w akcji wymienia każdy krok z wynikiem i czasem, a
[`--json`](cli.md#wyjście-json---json) w CLI wypisuje te same zdarzenia jako linie JSON.

Nieudany krok kończy wdrożenie: jego grupa zamyka się z [kodem błędu](errors.md), a kolejne kroki się nie
wykonują. W trybie atomowym błąd przed `activate` nie dotyka działającej strony, a błąd po nim (`after_activate`,
`restart`, `health`) przywraca poprzednie wydanie: zob. [Automatyczny rollback](rollback.md#automatyczny-rollback).

Przy `dry_run` nic się na serwerze nie zmienia. `preflight` tylko czyta: stronę, wynik strażnika uploadu, to,
czy blokada jest zajęta, i czy katalog docelowy wymaga `adopt`; sprawdzenie, które zatrzymałoby deploy, staje
się ostrzeżeniem, które to mówi. `upload` pokazuje zmiany plików (`rsync --dry-run`). Każdy pozostały krok
mówi, co by zrobił, albo dlaczego zostałby pominięty:

```text
    prepare: dry run, would run prepare_command in domains/example.com/public_html.releases/20261201-101500-ab12/
    migrate: skipped (migrate_command not set)
    activate: dry run, would swap domains/example.com/public_html.releases/20261201-101500-ab12/ in as domains/example.com/public_html/, …
```

Przykład wyjścia CLI (`--strategy sync`):

```text
==> preflight (1/10)
Lock taken: domains/example.com/public_html.lock
    preflight: done in 0.3 s
==> upload (2/10)
Deploy: dist/ -> s1.mydevil.net:domains/example.com/public_html/
…
    upload: done in 2.4 s
    shared: skipped (only with strategy: atomic)
```
