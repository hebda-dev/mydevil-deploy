# Rozwój

```bash
npm test     # = node --test 'test/*.test.js'
```

`npm test` nie wymaga `npm install`. Sprawdzanie typów potrzebuje dwóch devDependencies (`typescript` i
`@types/node`; nic więcej nie jest dozwolone):

```bash
npm ci && npm run typecheck
```

Sprawdzany jest każdy plik zaczynający się od `// @ts-check`. Typy są zapisane w JSDoc, więc nie ma kroku
builda, a uruchamiany kod to dokładnie kod z `src/`. `.npmrc` wyłącza skrypty instalacyjne, lockfile przypina
każdą paczkę hashem, a `test/deps.test.js` nie przepuści niczego więcej.

Mapa modułów i granice zaufania są opisane w [Architekturze](architecture.md).

Testy mają trzy warstwy:

| Warstwa | Gdzie | Co sprawdza |
|---------|-------|-------------|
| **Jednostkowe** | `test/lib.test.js`, `test/log-scan.test.js`, `test/readme-pins.test.js`, `test/docs.test.js`, `test/action-yml.test.js`, `test/package.test.js`, `test/deps.test.js`, `test/settings.test.js`, `test/errors.test.js`, `test/remote-scripts.test.js`, `test/steps.test.js`, `test/devil.test.js`, `test/config.test.js` | walidacja, budowanie argumentów i skryptów zdalnych, parsowanie kluczy, skaner logów, przypięte SHA w przykładach z README i dokumentacji, linki i kotwice między stronami dokumentacji, generator strony dokumentacji, składnia `action.yml`, metadane i lista plików pakietu npm, dozwolone devDependencies, zgodność `action.yml`, `--help` i dokumentacji z rejestrem ustawień, kody błędów i ich opis, `dash -n` i `shellcheck` na każdym skrypcie wysyłanym na serwer, silnik kroków, parsowanie `devil www list`, wartości domyślne zależne od `domain`; end-to-end także blokada, `unlock --force`, strażnik adopcji i znacznik wydania |
| **Lokalne end-to-end** | `test/e2e.test.js`, `test/cli.test.js`, `test/init.test.js` (`npm test`) | prawdziwy `rsync` z podstawionym lokalnym „ssh” (bez sieci): synchronizacja, `exclude`, `delete`, `dry_run`, kroki i ich kolejność, komendy przed i po włączeniu, restart, anulowanie, sprzątanie klucza, złośliwe parametry, tryb atomowy, health check, zmienione nazwy ustawień, kopie baz i migracje, strażnik uploadu, dry-run, wyjścia i podsumowanie joba; dla [CLI](cli.md): opcje i plik konfiguracyjny, lokalny i CI-owy tryb SSH, sprzątanie tymczasowego klucza, kreator `init`, `--json`, `releases` i `rollback` |
| **Integracyjne** | `.github/workflows/integration.yml` (tylko CI) | sama akcja (`uses: ./`) na prawdziwym runnerze GitHuba z tymczasowym serwerem OpenSSH na `127.0.0.1` i jednorazowym kluczem, a potem kontrola bezpieczeństwa logów; oraz job szablonu GitLaba (`ci/gitlab.yml`) w jego przypiętym obrazie, z kluczem jako plikiem i CLI z `npm pack` |

Workflow integracyjny nie używa żadnych sekretów, więc działa też dla pull requestów z forków. Pierwszy job
robi deploy w trybie domyślnym i atomowym (z kopią bazy i migracjami, z fałszywymi `devil` i `mysqldump`
na „serwerze”) i sprawdza, że zły klucz hosta jest odrzucany. Celowo podsuwa też runnerowi komendy workflow:
przez nazwę pliku i przez wyjście zdalnej komendy.
Drugi job, `verify-logs`, pobiera **log i adnotacje tego joba przez API GitHuba** i kończy się błędem, jeśli:

- w logu pojawi się którakolwiek linia klucza prywatnego — porównywane są skróty SHA-256, więc sam klucz
  nigdy nie opuszcza joba, który go utworzył,
- nagłówek klucza (`-----BEGIN … PRIVATE KEY-----`) pojawi się niezamaskowany,
- wstrzyknięta komenda workflow została wykonana (stała się adnotacją), zamiast zostać wypisana jako tekst,
- brakuje wstrzykniętego tekstu albo kanarka — co znaczyłoby, że sprawdzono zły log i test niczego nie dowiódł.

`verify-logs` wypisuje tylko PASS/FAIL i liczby, nigdy treści logu. Token API wysyła wyłącznie do API GitHuba;
przekierowanie do pobrania logu jest wykonywane bez niego.

> **Lekcja dla Twoich workflow:** runner wypisuje parametry `with:` każdego kroku. Sekrety (`${{ secrets.* }}`)
> są maskowane automatycznie, ale wartości z outputów kroków czy zmiennych już nie. Jeśli kiedyś generujesz
> klucz w trakcie joba, zarejestruj go przez `::add-mask::` (linia po linii) *zanim* przekażesz go dalej —
> tak jak robi to `test/integration/start-sshd.sh`.

Wymagania runnera: Linux/macOS z `ssh` i `rsync` (są na `ubuntu-latest`). Windows nie jest wspierany.

CI uruchamia testy na Node.js 22, 24 i 26 oraz na FreeBSD 14 w maszynie wirtualnej (`.github/workflows/freebsd.yml`),
czyli na systemie serwerów MyDevil; sama akcja działa na runtime Node.js 24 runnera. Job z Node.js 26 mierzy też
pokrycie `src/` i `bin/` i kończy się błędem poniżej 95% linii, 85% gałęzi lub 95% funkcji. Dependabot aktualizuje przypięte do SHA akcje
w workflow; pakietów npm do aktualizowania nie ma. Dependabot nie edytuje plików Markdown, więc
`test/readme-pins.test.js` blokuje pull request Dependabota, dopóki przykłady w README i w `docs/` nie dostaną nowego SHA —
zaktualizuj je w tym samym pull requeście.

## Wydawanie

Przed wydaniem sprawdź zmiany od poprzedniego według tej listy (pierwszy raz użyto jej w przeglądzie M4):

- Żaden tekst od użytkownika, z pliku ani z serwera nie trafia do skryptu zdalnego bez walidatora i
  `assertSafeRemotePath` / `remoteSh`; `npm test` sprawdza je testami właściwości (`test/property.test.js`).
- Każdy program działa przez `spawn` bez powłoki. `ssh` i `rsync` dostają `childEnv` (bez `INPUT_*` i `MYDEVIL_*`),
  także przy zwalnianiu blokady po anulowaniu; lokalne narzędzia `init` (`git`, `gh`) nie dostają `MYDEVIL_*`.
- Klucze istnieją tylko w plikach `0600` w katalogu `0700`, usuwane także przy anulowaniu; nigdy w argumentach
  ani w logu.
- W akcji wyjście programów (stdout i stderr) jest wewnątrz `::stop-commands::`, a nic innego, co wypisujemy, nie
  może zacząć linii od `::`: tekst odczytany z serwera (znaczniki, właściciel blokady, nazwy plików) trafia do
  komunikatów tylko przez `printable`. Podsumowanie joba escapuje każdą wartość. Komendy workflow idą tylko do
  strumienia, który czyta runner (`::add-mask::` niesie sam sekret): stdout w akcji, stderr w CLI z `--json`.
- Nowe workflow przypinają akcje do pełnego SHA, mają minimalne `permissions`, nigdy nie używają
  `pull_request_target` i dają sekrety tylko jobom, które nie uruchamiają obcego kodu.

1. Ustaw `version` w `package.json` oraz przykłady `npx --yes mydevil-deploy@…` w dokumentacji na nową wersję
   (`test/package.test.js` sprawdza, czy się zgadzają), w `CHANGELOG.md` wpisz w jej sekcji datę wydania zamiast
   `Unreleased` i poczekaj na zielone CI na `main`.
2. Opublikuj wydanie na GitHubie z tagiem `v<wersja>` na tym commicie. Żeby trafiło do
   [GitHub Marketplace](https://github.com/marketplace?type=actions), zaznacz w formularzu wydania
   „Publish this Action to the GitHub Marketplace”. Notatki wydania to sekcja tej wersji z `CHANGELOG.md`.
3. Wydanie uruchamia `.github/workflows/publish.yml`. W środowisku `npm` sprawdza, czy tag zgadza się
   z `package.json`, uruchamia testy i publikuje CLI w npm przez
   [trusted publishing](https://docs.npmjs.com/trusted-publishers): token OIDC zamiast zapisanego tokenu npm
   i automatyczne poświadczenie pochodzenia (provenance). W ustawieniach pakietu na npmjs.com jedynym zaufanym
   wydawcą jest to repozytorium, `publish.yml` i środowisko `npm`, a tokeny są zablokowane.
   Jedynym wyjątkiem jest pierwsza wersja w npm (`0.1.1`): npm nie pozwala wskazać zaufanego wydawcy dla pakietu, który
   jeszcze nie istnieje, więc opublikował ją ten sam workflow z tokenem granularnym npm ważnym jeden dzień (sekret
   `NPM_TOKEN` środowiska `npm`) i z `--provenance`. Sekret i token zostały zaraz potem usunięte, a zaufany wydawca
   skonfigurowany.

Do wersji 1.0 wydanie, które zmienia nazwę ustawienia, wartość domyślną, kolejność kroków, kod błędu, schemat
pliku konfiguracyjnego albo wynik `--json`, podbija wersję minor (`0.1.x` → `0.2.0`) i wymienia każdą taką zmianę
w sekcji **Breaking** w `CHANGELOG.md`; ustawienie o zmienionej nazwie trafia do `RENAMED` (`src/settings.js`), więc
stara nazwa kończy się błędem MDD-122. Wydania patch nie zmieniają kontraktu. Opublikowana wersja presetu nie
zmienia się nigdy.

Użytkownicy przypinają akcję do pełnego SHA commita wydania z komentarzem `# v<wersja>`, dzięki czemu
Dependabot może proponować aktualizacje. Raz wydany tag nigdy nie jest przesuwany.
