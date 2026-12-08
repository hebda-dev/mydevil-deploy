# Narzędzie wiersza poleceń

Ten sam deployment jest dostępny także jako narzędzie wiersza poleceń, `mydevil-deploy`. Możesz go używać do
deployu z własnego komputera albo z innego systemu CI niż GitHub Actions (GitLab CI, Bitbucket Pipelines,
zadanie cron, …). CLI i akcja korzystają z tego samego kodu (`src/deploy.js`). Każde ustawienie jest sprawdzane
według tych samych zasad, a kroki wykonują się w tej samej kolejności, opisanej w [Parametrach](inputs.md).

Uruchamiaj je przez `npx`, z przypiętą dokładną wersją:

```bash
npx --yes mydevil-deploy@0.1.2 --help
```

Pakiet nie ma zależności, więc `npx` pobiera wyłącznie kod tego projektu. Publikuje go w npm workflow
`publish` z tego repozytorium, gdy na GitHubie zostanie opublikowane wydanie, przez
[trusted publishing](https://docs.npmjs.com/trusted-publishers): nie istnieje żaden zapisany token npm, który
dałoby się ukraść (tylko pierwsza wersja w npm, `0.1.1`, użyła tokenu ważnego jeden dzień, bo npm nie pozwala wskazać
zaufanego wydawcy dla pakietu, który jeszcze nie istnieje), a strona pakietu na npmjs.com pokazuje dla każdej wersji poświadczenie pochodzenia (provenance)
z commitem i uruchomieniem workflow, które ją zbudowały. Opublikowanej wersji nie da się zmienić, więc
przypięta wersja zawsze uruchamia ten sam kod. Jeśli wolisz przypiąć konkretny commit, uruchom CLI prosto z GitHuba:
`npx --yes github:hebda-dev/mydevil-deploy#<full-commit-sha>`.

## Wymagania

- Node.js 22.12 lub nowszy oraz `ssh` i `rsync` w `PATH`. Każdą linię Node.js wspieramy do końca jej
  wsparcia; pierwsze wydanie minor po tej dacie podnosi minimum (Node.js 22: 30 kwietnia 2027), z zapowiedzią
  w opisie wydania.
- Linux albo macOS. Na Windowsie użyj WSL. macOS ma stary albo zastępczy `rsync`; jeśli odrzuci jakąś
  opcję, zainstaluj aktualny (np. `brew install rsync`).
- Klucz hosta serwera w `~/.ssh/known_hosts` (albo w pliku podanym przez `--known-hosts`). Weryfikacja klucza
  hosta jest zawsze ścisła, więc CLI nigdy nie zaakceptuje nieznanego klucza przy pierwszym połączeniu. Jak
  dodać klucz, opisuje [Szybki start](getting-started.md).

## Użycie

Najszybciej zacząć od [`init`](#konfiguracja-projektu-przez-init): wykrywa projekt, pyta o resztę i zapisuje
plik konfiguracyjny oraz workflow CI. Wszystko można też podać jako opcje. Najpierw podgląd, potem deploy:

```bash
npx --yes mydevil-deploy@0.1.2 \
  --host s1.mydevil.net --username login \
  --source dist --target domains/example.com/public_html --delete --dry-run
```

Bez `--dry-run` deploy wykona się naprawdę. Opcje mają nazwy [parametrów](inputs.md) w formie `--kebab-case`,
np. `prepare_command` → `--prepare-command`:

| Opcja | Parametr / znaczenie |
|---|---|
| `--host`, `--port`, `--username` (`-u`) | `host`, `port`, `username`. W trybie lokalnym `--host` może być też aliasem `Host` z `~/.ssh/config` |
| `--source` | `source`, względem bieżącego katalogu. Musi leżeć wewnątrz niego, więc `..` jest odrzucane |
| `--source-git`, `--allow-dirty` | `source_git`; `--allow-dirty` wysyła ostatni commit mimo niezatwierdzonych zmian (zob. [Wysyłka ostatniego commita](#wysyłka-ostatniego-commita)) |
| `--domain`, `--target` | `domain`, `target` |
| `--exclude <wzorzec>` | `exclude`. Powtórz opcję dla kilku wzorców. Podanie jej zastępuje domyślną listę (`.github/`) albo listę z pliku i presetu; `--exclude ...` ją zachowuje ([Listy](config.md#listy-zastąpić-czy-rozszerzyć)) |
| `--strategy`, `--adopt`, `--delete`, `--dry-run` (`-n`) | `strategy` (`atomic`, domyślnie, albo `sync`), `adopt`, `delete`, `dry_run` |
| `--keep-releases <n>` | `keep_releases` |
| `--rollback-on-failure <true\|false>` | `rollback_on_failure` |
| `--allow-files <wzorzec>` | `allow_files`, można powtarzać |
| `--shared <ścieżka>` | `shared`, można powtarzać |
| `--preserve <ścieżka>` | `preserve`, można powtarzać |
| `--prepare-command`, `--migrate-command` | `prepare_command`, `migrate_command` |
| `--db-backup`, `--db-host`, `--db-name`, `--db-user`, `--db-backup-dir`, `--db-backup-keep` | parametry [kopii bazy](migrations.md) |
| `--after-activate-command`, `--restart` | `after_activate_command`, `restart` |
| `--health-url`, `--health-expect` | `health_url`, `health_expect` |
| `--identity <plik>` (`-i`) | klucz prywatny do użycia (zob. [Uwierzytelnianie](#uwierzytelnianie)) |
| `--known-hosts <plik>` | plik known_hosts do weryfikacji serwera |
| `--config <plik>` (`-c`) | plik z ustawieniami (zob. [Plik konfiguracyjny](#plik-konfiguracyjny)) |
| `--json` | zdarzenia jako linie JSON na stdout (patrz [Wyjście JSON](#wyjście-json---json)) |
| `--help` (`-h`), `--version` (`-v`) | |

Polecenie kończy się kodem 0 po sukcesie i 1 przy każdym błędzie. Komunikaty błędów trafiają na stderr. Jeśli
powstała kopia bazy, na końcu wypisywana jest jej ścieżka (`Database backup file: ~/…`).

## Wyjście JSON (`--json`)

Dla skryptów i agentów `--json` wypisuje na **stdout** jeden obiekt JSON w każdej linii. Linie logu oraz
wyjście `ssh` i `rsync` trafiają na **stderr**, podobnie jak komendy workflow w GitHub Actions (`::add-mask::`,
`::error::`). Workflow może więc zapisać stdout do pliku i klucz nigdy do niego nie trafi.

Od 1.0 typy i pola z tabeli zachowują nazwy i znaczenie. Kolejne wydanie 1.x może dodać typy zdarzeń i pola, więc
pomijaj to, czego nie znasz, a krok rozpoznawaj po `step`, nie po `index`: późniejsze wydanie może dodać
[kroki](steps.md).

| `type` | Pola |
|---|---|
| `step_start` | `step`, `index`, `total` |
| `step_end` | `step`, `ms`, `ok` oraz `code`, gdy krok się nie udał |
| `step_skip` | `step`, `reason`; w dry-runie krok, który by się wykonał, ma `reason: "dry run"` i `plan` |
| `warning` | `message` oraz `code`, gdy dry-run zgłasza sprawdzenie, które zatrzymałoby deploy |
| `rollback` | `from`, `to`, `ok`: [automatyczny rollback](rollback.md#automatyczny-rollback) po nieudanym kroku |
| `summary` | `ok`, `dry_run`, `strategy`, `target`, `release_id`, `previous_release_id`, `rolled_back_to`, `url`, `changed_files`, `db_backup_file`, `health` (`url`, `status`), `steps` (każdy z `step`, `status`: `done`, `failed`, `skipped`, `planned` albo `not_run`, oraz `ms`, `reason` lub `plan`) i `error` po błędzie |
| `error` | `code`, `message`; ostatnia linia, gdy polecenie kończy się błędem, także przy złej opcji |
| `config` | `config print`: `env`, `preset`, `runtime`, `settings` (z `--show-origin` każde jako `value` i `origin`) |
| `config_valid` | `config validate`: `file`, `env` |
| `releases` | `releases`: `releases`, każde z `id`, `time`, `commit`, `strategy`, `tool` (wersja, która je zrobiła), `live`, `failed` |
| `check`, `doctor` | po jednym na środowisko: `env` (pomijane bez środowisk), `lang`, `findings` (każdy z `status`, `check`, `message` oraz `code` i `fix`, jeśli są), `summary` (`ok`, `warning`, `error`); zob. [Sprawdzanie](doctor.md#język-i-json) |

```text
{"type":"step_start","step":"preflight","index":1,"total":10}
{"type":"step_end","step":"preflight","ms":312,"ok":true}
…
{"type":"summary","ok":true,"dry_run":false,"strategy":"atomic","target":"domains/example.com/public_html",…}
```

### Kody wyjścia

`0`, gdy polecenie zrobiło to, o co je poproszono, `1` przy każdym błędzie: złej opcji, nieudanym kroku,
przerwaniu. Rodzaj błędu mówi jego kod (`MDD-…`), nie kod wyjścia. `check` i `doctor` kończą się kodem `1`, gdy
któryś wynik jest błędem (ostrzeżenia zostawiają `0`). `config upgrade` kończy się kodem `1`, dopóki coś zostaje
do zmiany ręcznej, a z `--check` także wtedy, gdy jest coś do zmiany. Od 1.0 to się nie zmienia.

## Konfiguracja projektu przez `init`

```bash
npx --yes mydevil-deploy@0.1.2 init
```

`init` najpierw przygląda się projektowi i pyta tylko o to, czego nie da się ustalić:

- **Wykrywa:** platformę git (z remote `origin`), [preset](presets.md) (z plików projektu), menedżer pakietów,
  skrypt budowania i katalog, do którego pisze, oraz istniejący `mydevil-deploy.json`.
- **Pyta o:** preset (domyślnie wykryty), środowiska (domyślnie `production`), konto w postaci `login@serwer` i
  stronę każdego środowiska oraz platformę CI.

**Każde środowisko może mieć własne konto**, na przykład staging na koncie testowym, a produkcja na koncie
klienta. Domyślną odpowiedzią jest konto poprzedniego środowiska. `init` proponuje konta, które znajdzie na tym
komputerze, do wyboru numerem: te z istniejącego `mydevil-deploy.json` i wpisy `Host` z `~/.ssh/config` (także z
`Include`), których serwer należy do MyDevil, SMALL.PL albo hostUNO ([Hosting](hosting.md)); serwery tych marek z
twojego `known_hosts`, także zahaszowane, pokazuje bez loginu. Te pliki tylko czyta i nic nie wychodzi poza twój komputer. Konto wspólne dla wszystkich
środowisk trafia na poziom główny pliku. Gdy konta się różnią, każde środowisko dostaje własne `host`, `username`
i klucz hosta, a jego klucz wdrożeniowy trafia do `authorized_keys` jego konta. Plik zawsze zapisuje sam serwer, a
nie alias z `~/.ssh/config`, więc CI nie potrzebuje `~/.ssh/config`.

**Klucz dla każdego konta.** Przy kilku kontach hostingu na jednym serwerze albo kilku kluczach w ssh-agent ssh
podaje klucze po kolei, a serwer może przerwać logowanie, zanim dojdzie do właściwego. Wtedy w terminalu `init`
pyta, którego klucza z `~/.ssh` używa konto (numer albo ścieżka; puste zostawia ssh bez zmian). Nie pyta, gdy twoja
konfiguracja ssh już przypisuje kontu klucz (`IdentitiesOnly yes`). Odczytuje serwer tym kluczem, a po „tak”
przypisuje go do konta w `~/.ssh/mydevil-deploy.conf` (0600):

```
Match host s1.mydevil.net user login
  IdentityFile ~/.ssh/id_login
  IdentitiesOnly yes
```

Dodaje też jedną linię na początku `~/.ssh/config`, `Include ~/.ssh/mydevil-deploy.conf`, i zostawia kopię tego
pliku jako `~/.ssh/config.before-mydevil-deploy`. Twoje wpisy zostają bez zmian; żeby to cofnąć, usuń plik i tę
linię. Blok działa, gdy ssh dostaje nazwę serwera, tak jak podaje ją `mydevil-deploy.json`; alias `Host` z
`~/.ssh/config` zachowuje własne ustawienia. `~/.ssh/config` będący linkiem (dotfiles) zostaje bez zmian: linię
podają następne kroki. Bez terminala `init` niczego w `~/.ssh` nie zmienia; gdy dwa konta środowisk są na jednym
serwerze, następne kroki podają bloki do dopisania.

Między pytaniami **odczytuje serwer** przez twoją konfigurację ssh (agent, `~/.ssh/config`), niczego nie
zmieniając: klucz hosta bierze z twojego `known_hosts` (najpierw połącz się raz przez `ssh`; `init` nigdy nie
uruchamia `ssh-keyscan`, [MDD-604](errors.md#mdd-604)), a każda strona musi istnieć na koncie i mieć typ
presetu.

Potem pokazuje pliki, które zapisze, i **zmiany na serwerze**, i pyta jeszcze raz:

- `mydevil-deploy.json` z kluczem hosta (istniejący plik jest aktualizowany: odpowiedzi zastępują tylko to, co
  ustawiają), plik CI dla platformy (zob. [Platformy CI](ci.md)) i linie w istniejącym pliku `CODEOWNERS`.
  Istniejący plik CI zostaje, chyba że podasz `--force`.
- **Klucz wdrożeniowy na każde środowisko**: nowy klucz ed25519 tworzony w prywatnym katalogu tymczasowym,
  przekazywany do `gh` albo `glab` przez stdin (nigdy jako argument, nigdy nie jest wypisywany) jako sekret CI, a
  dopiero potem dodawany do `~/.ssh/authorized_keys` jako `restrict,expiry-time="<za 90 dni>" … mydevil-deploy
  <projekt> <data>`. Katalog jest zawsze usuwany. Bez `gh`/`glab` klucz nie powstaje, chyba że `--key-file
  <plik>` poprosi o niego jako nowy plik 0600. [`doctor`](doctor.md) ostrzega dwa tygodnie przed wygaśnięciem.
  Komentarz klucza i blok `Match` w `~/.ssh/mydevil-deploy.conf` zachowują swoją postać od 1.0: późniejsze wersje
  rozpoznają po nich swoje klucze.
- Dla presetów, które współdzielą `.env` (Laravel, Django): `<target>.shared/.env` (0600), tylko gdy jeszcze go
  nie ma (istniejącego nie ma na liście i zostaje bez zmian).
- Dla stron PHP ze ścieżkami wspólnymi: `php_openbasedir` strony ustawione na katalog docelowy i jego katalog
  wspólny, żeby PHP czytało pliki wspólne (PHP widzi zmianę w ciągu około 5 minut). To **zastępuje** obecną
  wartość, a `devil` nie potrafi jej wcześniej pokazać, więc katalogi dodane przez ciebie by zniknęły. W terminalu
  `init` pyta o tę zmianę osobno; po odpowiedzi „nie” albo z `--no-openbasedir` niczego nie zmienia, a następne
  kroki podają komendę do uruchomienia samodzielnie, w której po dwukropku dopiszesz własne katalogi:
  `devil www options example.com php_openbasedir <cel>:<cel>.shared:<twoje katalogi>`.

Każdą zmianę można bezpiecznie powtórzyć. Na koniec `init` uruchamia `doctor`. Gdy w katalogu docelowym są już
pliki, których nie wdrożyło to narzędzie (nowa strona ma domyślny `index.html` z panelu), kolejne kroki
każą dopisać `"adopt": true` do środowiska na pierwszy deploy i potem je usunąć ([MDD-407](errors.md#mdd-407)).

Bez terminala (skrypty, agenci AI, CI) albo z `--yes` `init` o nic nie pyta i bierze odpowiedzi z flag. Brak
którejś to błąd z listą potrzebnych flag ([MDD-603](errors.md#mdd-603)), nigdy pytanie, które czeka:

```bash
npx --yes mydevil-deploy@0.1.2 init --yes --preset laravel --host s1.mydevil.net --username login \
  --env production,staging --domain example.com,staging.example.com --ci github
```

Z osobnym kontem dla każdego środowiska:

```bash
npx --yes mydevil-deploy@0.1.2 init --yes --preset laravel --env production,staging \
  --domain example.com,staging.example.com --ci github \
  --account production=client@s1.mydevil.net --account staging=login@s1.mydevil.net
```

| Flaga | |
|---|---|
| `--preset <nazwa>` | `laravel` (najnowsza wersja) albo `laravel@1` |
| `--host`, `--username` | konto każdego środowiska, które nie ma `--account` |
| `--account <środowisko>=<login@serwer>` | konto jednego środowiska (powtórz dla każdego); tylko dla środowisk z `--env` ([MDD-606](errors.md#mdd-606)) |
| `--env <nazwy>` | środowiska po przecinku; pierwsze wdraża się przy każdym pushu, pozostałe ręcznie |
| `--domain <domeny>` | strona każdego środowiska, w tej samej kolejności |
| `--ci <platforma>` | `github`, `gitlab`, `forgejo`, `bitbucket` albo `none` (domyślnie wykryta) |
| `--dry-run` | pokaż pliki, ich zawartość i zmiany na serwerze; niczego nie zmieniaj |
| `--no-server` | nie łącz się: bez klucza hosta, sprawdzenia strony, klucza wdrożeniowego i zmian na serwerze |
| `--no-deploy-key` | przygotuj serwer, ale nie twórz klucza wdrożeniowego |
| `--no-openbasedir` | nie ustawiaj `php_openbasedir`; następne kroki podadzą komendę do uruchomienia samodzielnie |
| `--key-file <plik>` | zapisz nowy klucz wdrożeniowy do tego pliku 0600 zamiast do `gh`/`glab` (jedno środowisko) |
| `--output`, `-o <plik>` | plik konfiguracyjny (domyślnie `mydevil-deploy.json`) |
| `--force` | zacznij konfigurację od nowa i zastąp istniejące pliki CI |
| `--lang <en\|pl>` | język pytań (domyślnie z `LANG`) |

Na koniec `init` wypisuje, co zostało do zrobienia, np. zapisanie pliku klucza jako sekretu CI, i polecenie `git`
dla nowych plików.

### Nie masz konta

Gdy `init` nie znajdzie na tym komputerze żadnego konta ani serwera znanej marki, a konta nie podasz (flagi,
`mydevil-deploy.json`), pytanie o konto ma jedną linię więcej: wpisz `nowe` (działa też `new`). Wtedy `init`
pokazuje, gdzie zakłada się konto: w przeglądarce, na stronie marki (konto w systemie płatności, pakiet i płatność).
Niczego tam nie wypełnia ani nie wysyła i nie łączy się z siecią. Wymienia MyDevil, SMALL.PL i hostUNO, marki jednego
operatora, które działają z mydevil-deploy tak samo. Przy MyDevil link polecający stoi obok tej samej strony bez
kodu, z informacją, kto co dostaje: ty 20% zniżki na pierwszą płatność, a autor mydevil-deploy punkty na usługi
MyDevil. `MYDEVIL_DEPLOY_NO_REFERRAL=1` ukrywa link polecający. Przeglądarka otwiera się tylko wtedy, gdy wpiszesz
numer linku. Potem `init` mówi, co zrobić, gdy konto będzie gotowe (login i serwer od marki, twój klucz SSH w
panelu DevilWEB albo przez `ssh-copy-id`, klucz serwera porównany ze stroną Fingerprint marki), i znów pyta o konto;
możesz też przerwać i uruchomić `init` później. Z `--yes`, bez terminala albo w CI (ustawione `CI`) tej linii nie
ma.

## Usuwanie pozostawionej blokady przez `unlock`

Deploy zakłada blokadę na serwerze (`<target>.lock`, zob. [Deploy atomowy](atomic.md#pierwszy-deploy-blokada-i-znacznik-wydania))
i usuwa ją na końcu, po błędzie i po anulowaniu. Jeśli deploy został twardo przerwany i zostawił blokadę, następny
zatrzyma się z `MDD-406`. Usuń blokadę z tymi samymi ustawieniami połączenia i katalogiem docelowym:

```bash
npx --yes mydevil-deploy@0.1.2 unlock --force
```

Polecenie pokazuje, kto i od kiedy trzymał blokadę. `--force` jest wymagane, bo usuwa też blokadę deployu, który
wciąż trwa.

## Wysyłka ostatniego commita

Z własnego komputera łatwo wdrożyć pliki, które nigdy nie trafiły do commita: zmianę do debugowania, lokalny
`.env`, build z innej gałęzi. `--source-git` (`source_git: true` w akcji albo w pliku konfiguracyjnym) wysyła
zamiast tego dokładnie ostatni commit:

```bash
npx --yes mydevil-deploy@0.1.2 --source-git
```

- `git archive HEAD` zapisuje pliki commita w prywatnym katalogu tymczasowym, który jest wysyłany, a potem usuwany
  (także po Ctrl+C). Przy `source: dist` wysyłany jest tylko `dist/` z commita.
- Ścieżki oznaczone `export-ignore` w `.gitattributes` są pomijane, tak samo jak pliki nieśledzone i ignorowane.
- Śledzone pliki z niezatwierdzonymi zmianami zatrzymują deploy, bo te zmiany nie zostałyby wysłane. `--allow-dirty`
  i tak wysyła ostatni commit i wypisuje, co pominął.
- Commit trafia do znacznika wydania, więc `releases` pokazuje, z którego commita pochodzi każde wydanie.
- Wynik builda, który nie jest w commicie (np. `dist/` z `npm run build`), nie jest częścią commita: `source_git`
  jest dla stron wdrażanych prosto z repozytorium.

## Wydania i rollback

Przy `strategy: atomic` polecenie `releases` wypisuje działające wydanie i wcześniejsze, zachowane na serwerze,
a `rollback` przywraca jedno z nich (domyślnie najnowsze starsze od działającego; `--to <id>` wskazuje inne).
`rollback` pyta, zanim cokolwiek zmieni; tam, gdzie nie ma terminala, dodaj `--yes`. Oba przyjmują te same
ustawienia co deploy:

```bash
npx --yes mydevil-deploy@0.1.2 releases
npx --yes mydevil-deploy@0.1.2 rollback
```

Co dzieje się po podmianie i jak wygląda workflow dla GitHub Actions, opisuje strona [Rollback](rollback.md).

## Sprawdzanie

`check` (bez połączenia) i `doctor` (na serwerze, tylko do odczytu) zgłaszają problemy, zanim trafi na nie
deploy, po angielsku albo po polsku (`--lang`): zob. [Sprawdzanie](doctor.md).

## Plik konfiguracyjny

Ustawienia powtarzane przy każdym deployu można trzymać w pliku JSON, utworzonym przez `init` albo ręcznie. Kluczami są nazwy parametrów w formie
`snake_case`, a listy mogą być tablicami. Opcje z wiersza poleceń nadpisują plik:

```json
{
  "host": "s1.mydevil.net",
  "username": "login",
  "source": ".",
  "target": "domains/example.com/public_nodejs",
  "strategy": "atomic",
  "exclude": [".github/", "node_modules/", ".env"],
  "prepare_command": "/usr/local/bin/npm24 ci --omit=dev",
  "domain": "example.com",
  "health_url": "https://example.com/"
}
```

```bash
npx --yes mydevil-deploy@0.1.2 --dry-run
```

`mydevil-deploy.json` z bieżącego katalogu jest czytany bez `--config` (log o tym mówi); `--config <plik>`
(`-c`) wskazuje inny plik.

Nieznany klucz to błąd, więc literówka nie wyłączy po cichu żadnego ustawienia. `ssh_private_key` jest w pliku
odrzucany, bo pliki konfiguracyjne zwykle trafiają do repozytorium; klucz przekaż w jeden ze sposobów opisanych
niżej. Plik może też przypiąć klucz hosta (`known_hosts`) i mieć kilka środowisk (`--env`): zob.
[Plik konfiguracyjny](config.md).

## Aktualizacja pliku konfiguracyjnego

Gdy wydanie zmienia nazwę ustawienia albo budowę pliku, `config upgrade` wprowadza zmianę za ciebie: w
`mydevil-deploy.json` i w plikach CI projektu (`.github/workflows/*.yml`, `.forgejo/workflows/*.yml`,
`.gitlab-ci.yml`, `bitbucket-pipelines.yml`). Deploy nigdy nie przepisuje pliku: zatrzymuje się z
[MDD-122](errors.md#mdd-122) i podaje polecenie w swojej wersji. Dziś polecenie zmienia nazwy ustawień sprzed
0.1.0: `post_deploy_command`, `warmup_url`, `atomic` i `restart_domain`.

```bash
npx --yes mydevil-deploy@0.1.2 config upgrade --dry-run   # tylko pokaż diff
npx --yes mydevil-deploy@0.1.2 config upgrade             # pokaż, zapytaj, zapisz
```

- **Deploy działa tak samo.** Gdy zmiana zmieniłaby to, co robi deploy, polecenie pyta, a domyślna odpowiedź
  zostawia dotychczasowe zachowanie. Na przykład `restart_domain` staje się `domain`, które włącza też health check
  `https://<domain>/`; jeśli nie odpowiesz „nie”, `"health_url": "off"` zostawi go wyłączonego, jak dotąd.
- **Czego nie da się zmienić na pewno, zostaje dla ciebie**: stara i nowa nazwa ustawione naraz albo wartość bez
  odpowiednika (np. `atomic: ${{ inputs.atomic }}`). Polecenie wypisuje je pod „To change by hand”.
- **W plikach CI** zmienia tylko parametry kroku, który używa `hebda-dev/mydevil-deploy`, i opcje polecenia, które
  uruchamia `mydevil-deploy`; reszta pliku zostaje bez zmian, razem z komentarzami.
- **Zapis.** Diff trafia na stdout, cała reszta na stderr. W terminalu polecenie pyta przed zapisem; bez terminala
  zapisuje tylko z `--yes` ([MDD-133](errors.md#mdd-133)), a pytania dostają domyślne odpowiedzi. Kolejność kluczy,
  wcięcia i końce linii zostają takie jak były.
- **Kod wyjścia.** `--check` niczego nie zmienia i kończy się kodem 1, gdy jest coś do zmiany. Każde uruchomienie
  kończy się kodem 1, dopóki coś zostaje do zmiany ręcznej.
- **Nowsza wersja presetu.** `--preset laravel@2` przestawia `"preset"` na tę wersję (w terminalu polecenie samo
  proponuje najnowszą, domyślnie „nie”) i przy każdej różniącej się wartości pyta, czy wziąć nową. Domyślna odpowiedź wpisuje do pliku wartość starej wersji, więc nowa wersja nie
  zmienia niczego, czego nie wybierzesz. Inny typ strony albo nowe wymagane ustawienie zostają dla ciebie.

`-c <plik>` aktualizuje inny plik konfiguracyjny; pliki CI są szukane w bieżącym katalogu.

## Uwierzytelnianie

**Na własnym komputerze (domyślnie)** CLI wywołuje `ssh` z Twoją zwykłą konfiguracją: ssh-agentem,
`~/.ssh/config` i `~/.ssh/known_hosts`. Klucz z hasłem działa. ssh zapyta o hasło, gdy uruchomisz CLI
w terminalu, ale agent oszczędzi Ci wpisywania go przy każdym połączeniu, bo deploy otwiera ich kilka.
Kilka ustawień jest zawsze wymuszanych, niezależnie od `~/.ssh/config`:

- weryfikacja klucza hosta jest ścisła,
- logowanie hasłem i keyboard-interactive jest wyłączone,
- przekazywanie agenta, X11 i portów jest wyłączone.

`--identity <plik>` używa wyłącznie tego klucza (`IdentitiesOnly=yes`). `--known-hosts <plik>` weryfikuje
serwer wyłącznie według tego pliku.

**W CI (bez agenta)** ustaw dwie zmienne środowiskowe z magazynu sekretów systemu CI:

| Zmienna | Zawartość |
|---|---|
| `MYDEVIL_SSH_KEY` | klucz prywatny, jak dla parametru akcji `ssh_private_key` (bez hasła) |
| `MYDEVIL_KNOWN_HOSTS` | wpisy known_hosts serwera (albo podaj `--known-hosts <plik>`) |

W tym trybie CLI izoluje SSH tak samo jak akcja:

- klucz trafia do pliku `0600` w nowym katalogu `0700` w systemowym katalogu tymczasowym, a katalog jest
  usuwany przy wyjściu z CLI (po sukcesie, po błędzie i po przerwaniu przez Ctrl+C albo SIGTERM),
- `~/.ssh/config`, agent i systemowe pliki known_hosts są ignorowane.

Przykład dla GitLab CI:

```yaml
deploy:
  image: node:24
  script:
    - apt-get update && apt-get install -y --no-install-recommends rsync openssh-client
    - npx --yes mydevil-deploy@0.1.2 -c mydevil-deploy.json
  # MYDEVIL_SSH_KEY i MYDEVIL_KNOWN_HOSTS: Settings → CI/CD → Variables (protected, masked)
```

## Zmienne środowiskowe

| Zmienna | Co robi |
|---|---|
| `MYDEVIL_SSH_KEY` | klucz prywatny dla CI bez ssh-agenta; trafia do tymczasowego pliku 0600, a `~/.ssh/config` jest wtedy pomijany (zob. [Uwierzytelnianie](#uwierzytelnianie)) |
| `MYDEVIL_KNOWN_HOSTS` | wpisy `known_hosts` do `MYDEVIL_SSH_KEY`, chyba że podaje je plik konfiguracyjny albo `--known-hosts` |
| `MYDEVIL_DEPLOY_NO_REFERRAL` | `init`: bez linku polecającego w [propozycji nowego konta](#nie-masz-konta) |
| `LANG`, `LC_ALL`, `LC_MESSAGES` | język `check`, `doctor` i `init` bez `--lang` |
| `CI` | gdy jest ustawiona, `init` nie proponuje nowego konta |
| `MYDEVIL_DEPLOY_VERSION`, `MYDEVIL_ENV`, `MYDEVIL_CONFIG`, `MYDEVIL_SSH_KEY_FILE` | zmienne [szablonu GitLaba](ci.md#gitlab-ci), czytane przez jego job, nie przez CLI |

Nazwy zaczynające się od `MYDEVIL_DEPLOY_` przełączają coś w narzędziu; pozostałe nazwy `MYDEVIL_` niosą
połączenie albo ustawienia joba. Nazwy takie jak `MYDEVIL_USER` w przykładach to twoje własne sekrety CI, których
narzędzie nie czyta. Od 1.0 te nazwy się nie zmieniają.

## Różnice względem akcji

- **Procesy potomne dostają minimalne środowisko.** `ssh` i `rsync` otrzymują tylko `PATH`, `HOME`, zmienne
  locale, a w trybie lokalnym także `SSH_AUTH_SOCK`. `MYDEVIL_SSH_KEY` i inne zmienne nie są przekazywane.
- **Wewnątrz GitHub Actions** (`GITHUB_ACTIONS=true`) CLI zachowuje się jak akcja:
  - `MYDEVIL_SSH_KEY` jest maskowany w logu,
  - wyjście rsync i ssh jest objęte `::stop-commands::`, więc nazwa pliku nie uruchomi komendy workflow,
  - błędy stają się adnotacjami `::error::`,
  - [wyjścia](inputs.md#wyjścia) `url`, `changed_files` i `db_backup_file` trafiają do `GITHUB_OUTPUT`
    (podsumowanie joba pisze tylko akcja).

  W workflow lepiej jednak użyć samej [akcji](getting-started.md). Nie wymaga ona pobierania przez `npx`
  w jobie, który ma dostęp do klucza.
- **W trybie lokalnym obowiązuje Twój `~/.ssh/config`.** Działają w nim opcje takie jak `ProxyJump` czy
  `HostName` dla nazwy serwera, więc `--host` może być aliasem `Host` (np. `--host mydevil` dla
  `Host mydevil`). `--username` podaj i tak: ma pierwszeństwo przed `User` z konfiguracji. Opcji
  wymuszonych, wymienionych w [Uwierzytelnianiu](#uwierzytelnianie), nie da się nadpisać. Z `MYDEVIL_SSH_KEY`
  konfiguracja jest pomijana, więc alias zostanie wtedy odrzucony.
- **Ustawienia podane jako opcje są widoczne na liście procesów** Twojego komputera (`ps`). Nie ma w nich
  sekretów: klucz idzie przez agenta, plik albo zmienną środowiskową. Hasła do baz zostają na serwerze, jak
  opisują [Migracje bazy danych](migrations.md).
