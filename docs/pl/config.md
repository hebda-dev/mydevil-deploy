# Plik konfiguracyjny

Jeden plik, `mydevil-deploy.json`, trzyma ustawienia projektu. CLI czyta go z bieżącego katalogu (inny plik przez `--config`, `-c`), a `init` go
tworzy; czyta go też [akcja](#w-github-actions). Kluczami są [nazwy parametrów](inputs.md) w `snake_case`, a listy mogą być tablicami.

```json
{
  "$schema": "https://mydevil-deploy.hebda.dev/schema/v1.json",
  "host": "s1.mydevil.net",
  "username": "login",
  "known_hosts": "s1.mydevil.net ssh-ed25519 AAAA…",
  "source": "dist",
  "exclude": [".github/", "node_modules/"],
  "runtime": { "node": "24" },
  "prepare_command": "{npm} ci && {npm} run build",
  "environments": {
    "production": { "domain": "example.com" },
    "staging": { "domain": "staging.example.com", "keep_releases": 1 }
  }
}
```

```bash
npx --yes mydevil-deploy@0.1.2 --env staging --dry-run
```

## Co może się w nim znaleźć

- **Każdy parametr oprócz klucza prywatnego.** `ssh_private_key` jest odrzucany, bo plik ma trafić do
  repozytorium. Odrzucane są też parametry tylko dla akcji (`command`, `rollback_to`): CLI ma na nie polecenia.
- **`known_hosts` może w nim być.** Klucz hosta jest publiczny, a trzymany w repozytorium przypina serwer dla
  każdego deployu. `--known-hosts` i `MYDEVIL_KNOWN_HOSTS` mają pierwszeństwo.
- **Nigdy nie jest wysyłany**, także przy `"source": "."`: zawiera login i domeny, więc nie trafia do katalogu
  strony (zob. [Bezpieczeństwo](security.md)).
- **`preset`** wnosi ustawienia popularnego rodzaju strony, np. `"preset": "node@1"` — zob. [Presety](presets.md).
- **`runtime`** przypina wersje Node.js, PHP i Pythona używane przez [placeholdery](#wersje-runtimeów-i-placeholdery).
- **`$schema`** wskazuje edytorom [JSON Schema](https://mydevil-deploy.hebda.dev/schema/v1.json): edytor podpowiada
  wtedy klucze i opisuje każdy z nich. Schemat jest też w paczce npm (`schema/v1.json`).
- **Liczby i `true`/`false` mogą być wartościami JSON.** `port`, `keep_releases` i `db_backup_keep` przyjmują
  liczbę (`"keep_releases": 3`) albo tekst; `restart` i `rollback_on_failure` przyjmują `true` i `false` jako
  wartości logiczne albo tekst. Schemat wymienia wartości `strategy`, `restart`, `db_backup` i
  `rollback_on_failure`, więc edytor je podpowiada.
- **Nieznany klucz to błąd**, z najbliższą nazwą jako podpowiedzią (`helth_url` → czy chodziło o `health_url`?),
  więc literówka nie wyłączy po cichu żadnego ustawienia.
- **Stara nazwa ustawienia też jest błędem** ([MDD-122](errors.md#mdd-122)), nigdy cichym aliasem.
  [`config upgrade`](cli.md#aktualizacja-pliku-konfiguracyjnego) zmieni ją za ciebie, tutaj i w plikach CI.

## Wersje runtime'ów i placeholdery

Zwykłe `node`, `npm`, `php` i `python` na serwerze MyDevil to stałe wersje domyślne (np. Node.js 22 i PHP 8.3),
a nie te, których potrzebuje projekt. `runtime` wybiera wersje, a placeholdery w `prepare_command`,
`migrate_command` i `after_activate_command` zamieniają się w ich ścieżki bezwzględne:

| Placeholder | Wymaga | Zamienia się w (przy `"node": "24"`, `"php": "8.4"`, `"python": "3.13"`) |
|---|---|---|
| `{node}`, `{npm}`, `{npx}` | `runtime.node` | `/usr/local/bin/node24`, `/usr/local/bin/npm24`, `/usr/local/bin/npx24` |
| `{php}` | `runtime.php` | `/usr/local/bin/php84` |
| `{composer}` | `runtime.php` | `/usr/local/bin/php84 /usr/local/bin/composer` (Composer uruchamiany wybranym PHP) |
| `{python}` | `runtime.python` | `/usr/local/bin/python3.13` |
| `{pip}` | `runtime.python` | `/usr/local/bin/pip --python /usr/local/bin/python3.13` (pip serwera instalujący dla wybranego Pythona: numerowane Pythony nie mają własnego pip) |

- Wersje to napisy w cudzysłowach (`"8.4"`, nie `8.4`). Dostępne: Node.js 16–26, PHP 5.6, 7.0–7.4 i 8.0–8.5,
  Python 2.7 i 3.8–3.15. Lista jest w paczce (`data/mydevil-facts.json`), więc wersja, której MyDevil nie ma, to
  błąd jeszcze przed połączeniem.
- `runtime` stoi na najwyższym poziomie pliku i obowiązuje we wszystkich środowiskach. Zmienia wersję wybraną przez [preset](presets.md).
- Placeholdery działają w poleceniach z każdej warstwy: z pliku, ze środowiska, z opcji CLI i z parametru w
  workflow. Placeholder bez ustawionego runtime'u albo nieznany, np. `{nmp}`, to [błąd](errors.md#mdd-131).
- Składnia powłoki zostaje bez zmian: `${HOME}`, `{}` i `a.{js,css}` nie są placeholderami. Słowo z małych liter w
  nawiasach klamrowych już tak, więc program awk zapisz jako `'{ print $1 }'`, ze spacjami.
- `config print` pokazuje polecenia z już wstawionymi ścieżkami.

## Środowiska

`environments` to nazwane zestawy ustawień, które nadpisują poziom główny: strona testowa na subdomenie, drugi
serwer, konto testowe. Wybierasz je przez `--env <nazwa>`. Plik z jednym środowiskiem używa go bez `--env`. Przy
kilku `--env` jest wymagane: domyślne środowisko mogłoby wdrożyć na niewłaściwą stronę. Nazwy składają się z
małych liter, cyfr, `-` i `_`.

## Która wartość wygrywa

Od najsilniejszej do najsłabszej:

1. opcja w wierszu poleceń albo parametr ustawiony w workflow;
2. wybrane środowisko;
3. poziom główny pliku;
4. [preset](presets.md);
5. wartość wbudowana.

`config print --show-origin` pokazuje wynik i źródło każdej wartości:

```bash
npx --yes mydevil-deploy@0.1.2 config print --env staging --show-origin
```

```text
# environment: staging
host          s1.mydevil.net                  file
domain        staging.example.com             env:staging
keep_releases 1                               env:staging
port          22                              default
…
```

### Listy: zastąpić czy rozszerzyć

Lista (`exclude`, `shared`, `preserve`, `allow_files`) ustawiona w silniejszej warstwie **zastępuje** w całości
listę z warstwy niżej, tak jak każde inne ustawienie. Żeby zachować listę z niższej warstwy i coś do niej
dopisać, wstaw do swojej listy `"..."`: w tym miejscu pojawi się lista słabszych warstw (albo wartość domyślna).
Z presetem `laravel@1`:

```json
{
  "preset": "laravel@1",
  "exclude": ["...", ".npmrc"]
}
```

daje `.github/`, `vendor/`, `node_modules/`, `.env`, `.npmrc`. Bez `"..."` wykluczony byłby tylko `.npmrc`,
a `vendor/` trafiłby na serwer. `"..."` działa w każdej warstwie: w środowisku oznacza listę z poziomu głównego,
w parametrze workflow to osobna linia, w wierszu poleceń `--exclude ...`. `--show-origin` wymienia wszystkie
warstwy, z których pochodzi lista (`file + preset laravel@1`), a [`check`](doctor.md) ostrzega, gdy lista
pomija wpisy presetu.

Bez `--show-origin` wypisuje połączone ustawienia jako JSON. `config validate` sprawdza wszystko, co da się
sprawdzić bez połączenia (przy problemie kończy się kodem 1 i [kodem błędu](errors.md)). Oba przyjmują `--json`.

## W GitHub Actions

Akcja czyta `mydevil-deploy.json` z workspace, jeśli istnieje (parametr `config` wskazuje inny plik, który wtedy
musi istnieć), a `env` wybiera środowisko. W workflow musi zostać tylko klucz:

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          env: production
```

Parametr ustawiony w workflow wygrywa z plikiem. Parametr pominięty albo ustawiony na pusty tekst nigdy nie
przykrywa wartości z pliku. Log podaje plik, pierwsze 12 znaków jego SHA-256, preset, środowisko i runtime, więc da się potem
sprawdzić, z której wersji ustawień korzystał deploy.

## Traktuj go jak kod

Plik decyduje o tym, jakie polecenia wykonają się na serwerze, tak samo jak workflow. Przeglądaj jego zmiany
w ten sam sposób: chroń go przez `CODEOWNERS` i ochronę gałęzi, tak jak `.github/workflows/`.
