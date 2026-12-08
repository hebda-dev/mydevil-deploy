# MyDevil Deploy

[English](../index.md) | **Polski**

> **Projekt nieoficjalny.** Nie jest tworzony, rekomendowany ani wspierany przez MyDevil.net, SMALL.PL ani hostUNO.
>
> **Linki partnerskie:** linki do MyDevil.net w tej dokumentacji są linkami partnerskimi — jeśli zarejestrujesz się
> przez nie, autor projektu otrzyma prowizję, a Ty otrzymasz 20% zniżki na swoje nowe konto. `init` pokazuje taki
> link tylko wtedy, gdy nie znajdzie konta na twoim komputerze i wpiszesz `nowe`, zawsze obok tej samej strony bez
> kodu; `MYDEVIL_DEPLOY_NO_REFERRAL=1` go ukrywa.
>
> **Wersja 0.x.** Do wersji 1.0 nazwy ustawień i wartości domyślne mogą się jeszcze zmienić, ale nigdy po cichu:
> każda taka zmiana jest w [changelogu](../../CHANGELOG.md) (po angielsku) w sekcji **Breaking**, a ustawienie o zmienionej
> nazwie kończy się błędem z podpowiedzią nowej nazwy.

Bezpieczny deploy na hosting [MyDevil.net](https://www.mydevil.net/pp/50Z9OOPPVA), a także na SMALL.PL i hostUNO na tej samej
platformie DevilWEB ([szczegóły](hosting.md)), przez **rsync + SSH**, z
atomowymi wydaniami, komendami przed i po włączeniu nowych plików oraz restartem aplikacji (`devil www restart`).
Jedno narzędzie, gdziekolwiek budujesz kod:

- **GitHub Actions:** akcja `hebda-dev/mydevil-deploy` przypięta do commita.
- **GitLab CI, Forgejo/Gitea Actions i Bitbucket Pipelines:** gotowy plik CI, który uruchamia narzędzie wiersza
  poleceń ([Platformy CI](ci.md)).
- **Własny komputer albo dowolne inne CI:** narzędzie wiersza poleceń, `npx mydevil-deploy`
  ([Narzędzie wiersza poleceń](cli.md)).

Wszystkie przyjmują te same ustawienia, także z jednego pliku `mydevil-deploy.json`, a `mydevil-deploy init`
przygotowuje projekt dla każdego z nich.

**Zero zależności npm.** Kod używa wyłącznie wbudowanych modułów Node.js oraz systemowych `ssh` i `rsync`. Nie ma
kroku budowania ani zbundlowanego `dist/`: kod, który audytujesz w `src/`, to dokładnie kod, który się wykonuje,
zarówno w akcji, jak i w paczce npm.

## Funkcje

- **Szybka, precyzyjna synchronizacja:** rsync przez SSH przesyła tylko pliki, których treść się zmieniła.
  Obsługiwane są `delete`, `exclude` i `dry_run` (pokazuje cały plan), `.git` nigdy nie trafia na serwer, a
  [strażnik uploadu](security.md#strażnik-uploadu) nie wpuści do katalogu publicznego plików takich jak
  `.env`, `*.pem` czy `*.sql`.
- **[Deploy atomowy](atomic.md):** każdy deploy to nowe wydanie, przygotowywane w
  `<target>.releases/<id>` i podmieniane dwiema operacjami `mv`. Poprzednie zostają tam (`keep_releases`) do
  natychmiastowego rollbacku, a wykluczone ścieżki, np. `uploads/`, zostają na serwerze tak jak w trybie domyślnym.
- **[Migracje bazy z automatyczną kopią](migrations.md):** działa z każdym narzędziem do migracji
  (Prisma, Knex, Laravel, Django, Alembic, …). MySQL i PostgreSQL są zrzucane tuż przed migracjami,
  a hasła do baz nigdy nie opuszczają serwera.
- **Stworzona dla hostingu na DevilWEB:** `devil www restart` dla aplikacji Node.js, Python i Ruby oraz health check, który
  przy okazji oszczędza pierwszemu odwiedzającemu zimny start.
- **[Deploy z release'ów](releases.md):** przykładowy workflow wdraża po
  opublikowaniu release'u na GitHubie; ponowny deploy starszego tagu to Twój rollback.
- **[Konfiguracja jedną komendą](cli.md#konfiguracja-projektu-przez-init):** `init` rozpoznaje projekt, dobiera
  [preset](presets.md) (Laravel, WordPress, Django, Node.js, PHP, strony statyczne), zapisuje plik konfiguracyjny
  i plik CI dla twojej platformy, a do tego może utworzyć ograniczony klucz do deployu i zapisać go jako sekret CI.
- **[Sprawdzenie przed deployem](doctor.md):** `check` i `doctor` sprawdzają ustawienia, wersje runtime'ów,
  przypięcia i, tylko do odczytu, serwer.
- **[Bezpieczeństwo przede wszystkim](security.md):**
  - zero zależności npm,
  - ścisła weryfikacja klucza hosta,
  - brak powłoki na runnerze,
  - klucz jest maskowany w logach i usuwany po deployu,
  - wstrzyknięcie komend workflow przez logi jest zablokowane,
  - każdy parametr jest sprawdzany według listy dozwolonych wartości.
- **[Testy end-to-end](development.md):** testy jednostkowe, lokalne testy end-to-end z prawdziwym rsync oraz testy
  integracyjne na prawdziwym runnerze GitHuba, które automatycznie sprawdzają logi pod kątem wycieków, w tym
  uruchomienie szablonu GitLab CI w jego własnym obrazie.

## Dokumentacja

Strony są pogrupowane tak samo jak menu [strony z dokumentacją](https://mydevil-deploy.hebda.dev/pl/index.html).

### Pierwsze kroki

| Strona | Co zawiera |
|---|---|
| [Szybki start](getting-started.md) | klucz do deployu, klucz hosta, sekrety i pierwszy workflow |
| [MyDevil, SMALL.PL i hostUNO](hosting.md) | trzy marki na DevilWEB: serwery, odciski kluczy, różnice |
| [Presety](presets.md) | gotowe ustawienia dla Laravela, WordPressa, Django, Node.js, PHP i stron statycznych |
| [Platformy CI](ci.md) | GitHub Actions, GitLab CI, Forgejo/Gitea Actions i Bitbucket Pipelines |
| [Deploy przy GitHub Release](releases.md) | build i deploy w osobnych jobach, tagi wydań, rollback |

### Funkcje

| Strona | Co zawiera |
|---|---|
| [Deploy atomowy](atomic.md) | wydania prawie bez przestoju w `<target>.releases` |
| [Rollback](rollback.md) | przywrócenie wcześniejszego wydania z CLI albo z workflow |
| [Migracje bazy danych](migrations.md) | migracje z automatyczną kopią MySQL/PostgreSQL |
| [Sprawdzanie](doctor.md) | `check` i `doctor`: ustawienia, wersje i serwer przed deployem |
| [Model bezpieczeństwa](security.md) | co gwarantuje narzędzie i jak utwardzić klucz do deployu |

### Dokumentacja techniczna

| Strona | Co zawiera |
|---|---|
| [Parametry](inputs.md) | wszystkie inputy i outputy, kolejność kroków, ograniczenia |
| [Plik konfiguracyjny](config.md) | jeden plik JSON ze środowiskami, schematem dla edytorów i źródłem każdej wartości |
| [Narzędzie wiersza poleceń](cli.md) | deploy przez `npx` z własnego komputera albo innego CI, z tą samą walidacją |
| [Kroki wdrożenia](steps.md) | kroki każdego wdrożenia po kolei i kiedy który jest pomijany |
| [Kody błędów](errors.md) | każdy kod `MDD-xxx`: co poszło nie tak i jak to naprawić |

### Projekt

| Strona | Co zawiera |
|---|---|
| [Architektura](architecture.md) | jak podzielony jest kod i gdzie przebiegają granice zaufania |
| [Rozwój](development.md) | testy, testy integracyjne i sprawdzanie wycieków w logach |
| [Strona dokumentacji](docs-site.md) | jak ta strona jest budowana i wdrażana samą akcją |

## Wsparcie projektu

Ten projekt jest darmowy i rozwijany w wolnym czasie. Jeśli oszczędza Ci czas, możesz pomóc w jego rozwoju:

- **Daj gwiazdkę repozytorium** — dzięki temu inni użytkownicy MyDevil, SMALL.PL i hostUNO łatwiej go znajdą.
- **Załóż konto na MyDevil.net przez [ten link partnerski](https://www.mydevil.net/pp/50Z9OOPPVA).** Dostajesz 20% zniżki na nowe konto,
  a projekt otrzymuje prowizję, bez dodatkowych kosztów dla Ciebie.
- **Zgłaszaj błędy i pomysły** w [Issues](https://github.com/hebda-dev/mydevil-deploy/issues). Problemy z bezpieczeństwem zgłaszaj
  [prywatnie](../../SECURITY.md).
- **Współtwórz projekt:** pull requesty są mile widziane. Przed ich otwarciem uruchom `npm test` i nie dodawaj
  zależności npm.
- **Poleć projekt** innym, którzy wdrażają na MyDevil.net, SMALL.PL albo hostUNO.

## Licencja

MIT
