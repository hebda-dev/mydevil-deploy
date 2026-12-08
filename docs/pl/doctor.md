# Sprawdzanie: `check` i `doctor`

Dwa polecenia szukają problemów, zanim trafi na nie deploy. Żadne niczego nie zmienia, ani lokalnie, ani na
serwerze.

```bash
npx --yes mydevil-deploy@0.1.2 check
npx --yes mydevil-deploy@0.1.2 doctor --env production
```

```text
[ OK ] config   Ustawienia z mydevil-deploy.json są poprawne
[ OK ] preset   Preset laravel@1 to najnowsza wersja
[WARN] runtime  php 8.2 kończy wsparcie 2026-12-31 (za 29 dni)
                → Ustaw runtime.php na 8.5 i tę samą wersję dla strony w panelu DevilWEB.
[ OK ] hosting  s1.mydevil.net to serwer MyDevil
[ OK ] ssh      Połączenie z s1.mydevil.net jako login; klucz hosta się zgadza
[FAIL] site     MDD-410: example.com is a "php" website, but preset node@1 is made for "nodejs" websites
                → Wybierz preset dla tego typu strony albo zmień typ w panelu DevilWEB …

4 ok, ostrzeżenia: 1, błędy: 1
```

Każdy wynik to `OK`, ostrzeżenie albo błąd, z [kodem błędu](errors.md) tam, gdzie pasuje, i jednym zdaniem o
tym, jak to naprawić. Kod wyjścia to 1, gdy jest błąd, a w przeciwnym razie 0, więc ostrzeżenia nigdy nie
przerywają joba. Opisy błędów z kodem są po angielsku, wskazówki po polsku.

**Kilka środowisk.** Bez `--env`, gdy plik konfiguracyjny ma kilka środowisk, oba polecenia sprawdzają je po
kolei, każde z jego ustawieniami, a `doctor` przez połączenie z jego kontem. Pliki CI projektu są sprawdzane raz.
Każde środowisko dostaje swoje wyniki i podsumowanie pod `Środowisko <nazwa>:`, a ostatnia linia je sumuje; kod
wyjścia to 1, gdy błąd jest w którymkolwiek środowisku. `--env` sprawdza jedno środowisko, jak dotąd. Deploy,
`releases`, `rollback` i `unlock` nadal wymagają `--env`.

## `check`: bez łączenia

`check` nie potrzebuje klucza ani sieci, więc może działać wszędzie, np. w pull requeście:

| Sprawdzenie | Co sprawdza |
|---|---|
| `config` | plik konfiguracyjny, jego środowisko i wszystkie ustawienia, jak `config validate` |
| `preset` | czy jest nowsza wersja [presetu](presets.md); czy twoja lista (`exclude`, `shared`…) zastępuje listę presetu i pomija jego wpisy (zachowasz je przez [`"..."`](config.md#listy-zastąpić-czy-rozszerzyć)) |
| `runtime` | każdą wersję z [runtime](config.md#wersje-runtimeów-i-placeholdery): ostrzeżenie od 90 dni przed końcem wsparcia (daty z endoflife.date, dołączone do paczki) i dostępną wersję wspieraną najdłużej |
| `workflow` | każdy krok w `.github/workflows/`, który używa tej akcji, i dołączenie `ci/gitlab.yml` w `.gitlab-ci.yml` muszą wskazywać pełne SHA commita, a nie tag ani gałąź |
| `composer` | komenda z `composer install`, gdy źródło ma `composer.json`, a nie ma `composer.lock`: ostrzeżenie, bo każde wdrożenie instaluje wtedy najnowsze dozwolone wersje zamiast sprawdzonych |

## `doctor`: sprawdzenia na serwerze, tylko do odczytu

`doctor` wykonuje całe `check`, a potem łączy się z tymi samymi ustawieniami co deploy (twoja konfiguracja ssh
albo `MYDEVIL_SSH_KEY` w CI) i tylko czyta:

| Sprawdzenie | Co sprawdza |
|---|---|
| `hosting` | markę serwera po jego nazwie: MyDevil, SMALL.PL albo hostUNO ([Hosting](hosting.md)); alias z `~/.ssh/config` rozwija przez `ssh -G`. Marka jeszcze niesprawdzona na prawdziwym koncie mówi o tym, a serwer żadnej znanej marki to ostrzeżenie: deploy działa tam jak dotąd |
| `ssh` | połączenie i klucz hosta |
| `site` | stronę z `domain` w `devil www list` i jej typ względem presetu ([MDD-410](errors.md#mdd-410)) |
| `runtime` | czy istnieją binarki wersji z runtime, np. `/usr/local/bin/npm24` ([MDD-412](errors.md#mdd-412)) |
| `target` | czy mydevil-deploy już wdrożył katalog docelowy, czy pierwszy deploy potrzebuje `adopt` ([MDD-407](errors.md#mdd-407)) |
| `lock` | czy jakiś deploy trzyma blokadę ([MDD-406](errors.md#mdd-406)) i czy katalog, w którym leży target, istnieje i można w nim zapisywać, żeby deploy mógł ją założyć ([MDD-411](errors.md#mdd-411)) |
| `releases` | zachowane wydania, ich rozmiar i nieudane |
| `disk` | wolne miejsce względem rozmiaru wydania |
| `key` | klucze wdrożeniowe dodane przez `init`: ostrzeżenie od 14 dni przed wygaśnięciem i po nim |
| `shared` | na stronie PHP z `shared`: przypomnienie o `php_openbasedir`, którego nie da się odczytać przez SSH |

## Język i JSON

Wyniki są po angielsku albo po polsku, gdy locale jest polskie (`LANG=pl_PL.UTF-8`); `--lang en` albo
`--lang pl` wybiera język. Kody błędów są w obu takie same. Z `--json` polecenie wypisuje zamiast tego jeden
obiekt JSON na każde środowisko, po jednym w linii: `{ "type": "doctor", "env": "production", "findings": [{
"status", "check", "code", "message", "fix" }], "summary": { … } }`. Pola `env` nie ma, gdy plik nie ma środowisk.

Późniejsze wydanie może dodać sprawdzenia i wyniki, także nowe ostrzeżenia; nazwy istniejących sprawdzeń od 1.0 się
nie zmieniają.
