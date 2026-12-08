# Szybki start

Potrzebujesz konta na MyDevil.net, SMALL.PL albo hostUNO z dostępem SSH ([czym się różnią](hosting.md)). Nie masz jeszcze konta? [Załóż je na MyDevil.net z 20% zniżką](https://www.mydevil.net/pp/50Z9OOPPVA)
albo uruchom `init` i przy pytaniu o konto wpisz `nowe`: pokaże, gdzie założyć konto na MyDevil, SMALL.PL albo
hostUNO, z kodem polecającym i bez niego ([szczegóły](cli.md#nie-masz-konta)).

## Szybko: `init`

1. **Zaufaj serwerowi raz.** Połącz się przez `ssh login@s1.mydevil.net` z zaufanej sieci i porównaj odcisk
   klucza hosta z tym, który publikuje twój hosting ([strony Fingerprint](hosting.md)). `init` kopiuje zaufany
   klucz do pliku konfiguracyjnego; sam nigdy go nie pobiera.
2. **Uruchom `init` w projekcie** (z zalogowanym [`gh`](https://cli.github.com/) albo
   [`glab`](https://gitlab.com/gitlab-org/cli) może sam zapisać klucz wdrożeniowy jako sekret CI):

   ```bash
   npx --yes mydevil-deploy@0.1.2 init
   ```

   Wykrywa projekt, pyta o konto, środowiska i strony, odczytuje serwer (tylko odczytuje) i pokazuje, co zrobi.
   Po twoim „tak” zapisuje `mydevil-deploy.json` i workflow CI, tworzy klucz wdrożeniowy, który ma tylko CI tego
   projektu (`restrict`, ważny 90 dni), dodaje go do `~/.ssh/authorized_keys`, przygotowuje ścieżki wspólne
   (prywatny `.env`, `php_openbasedir` dla PHP) i kończy wynikiem [`doctor`](doctor.md).
3. **Zatwierdź i wypchnij** pliki, które wymienia. Push wdraża.

Szczegóły są w [Konfiguracji projektu przez `init`](cli.md#konfiguracja-projektu-przez-init) i
[Platformach CI](ci.md). Reszta tej strony robi to samo ręcznie: przydaje się, żeby zrozumieć, co robi `init`,
albo żeby skonfigurować CI, którego `init` nie zna.

## Ręcznie

## 1. Klucz SSH tylko do deployu

```bash
ssh-keygen -t ed25519 -N "" -C "github-deploy" -f mydevil_deploy
```

Zawartość `mydevil_deploy.pub` dodaj na serwerze do `~/.ssh/authorized_keys`
(lub w panelu DevilWEB). Zalecane ograniczenie klucza w `authorized_keys`:

```
restrict,expiry-time="20270301" ssh-ed25519 AAAA... github-deploy
```

`restrict` wyłącza przekierowania portów, agenta, X11 i PTY — rsync i komendy działają dalej.
`expiry-time` sprawia, że od tej daty klucz przestaje działać, więc zapomniany lub wykradziony klucz nie jest
ważny w nieskończoność (zobacz [Utwardzanie klucza do deployu](security.md#utwardzanie-klucza-do-deployu)).

## 2. Klucz hosta (known_hosts)

```bash
ssh-keyscan -t ed25519 s1.mydevil.net
```

**Porównaj odcisk** (`ssh-keygen -lf <(ssh-keyscan -t ed25519 s1.mydevil.net)`) z tym, który
widzisz przy pierwszym ręcznym logowaniu z zaufanej sieci albo na stronie Fingerprint twojego hostingu
([linki](hosting.md)).
Akcja **nigdy** nie robi `ssh-keyscan` sama i zawsze wymusza `StrictHostKeyChecking=yes` —
to chroni przed atakiem MITM.

## 3. Sekrety środowiska

Settings → Environments → `production` → dodaj je jako **sekrety środowiska** (nie repozytorium),
z regułami ochrony z sekcji [Utwardzanie klucza do deployu](security.md#utwardzanie-klucza-do-deployu):

| Sekret                  | Wartość                               |
|-------------------------|---------------------------------------|
| `MYDEVIL_SSH_KEY`       | zawartość pliku `mydevil_deploy`      |
| `MYDEVIL_KNOWN_HOSTS`   | linia z `ssh-keyscan`                 |
| `MYDEVIL_USER`          | login twojego konta hostingu          |

Na SMALL.PL i hostUNO nazwy są takie same ([nazwy z MyDevil](hosting.md#nazwy-z-mydevil)).

## 4. Workflow

```yaml
# .github/workflows/deploy.yml
name: deploy

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: production
      url: ${{ steps.deploy.outputs.url }}
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      # Bez buildu tutaj: kod z pakietów npm nigdy nie może działać w jobie, który ma klucz do deployu.
      # Jeśli potrzebujesz buildu, zrób go w osobnym jobie, jak w „Przykład: deploy przy GitHub Release” niżej.

      - id: deploy
        uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          source: .
          target: domains/example.com/public_nodejs
          exclude: |
            .github/
            node_modules/
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev
          domain: example.com
```

Deploy jest domyślnie [atomowy](atomic.md). Pierwszy deploy na stronę, która ma już pliki, zatrzymuje się i je
wymienia: dopisz do `exclude` to, co serwer ma zachować, albo raz ustaw `adopt: true` (kopia zostaje).
Z `domain` narzędzie przed wysłaniem sprawdza stronę przez `devil www list`, restartuje aplikacje Node.js, Python i
Ruby, a na koniec odpytuje `https://example.com/`. Dla strony statycznej/PHP: `target: domains/example.com/public_html`
(albo bez `target`: `domain` sam go ustali); strony PHP nie są restartowane.

### Używaj npm z wersji Node.js Twojej strony

Zwykłe `npm` albo `npx` w komendzie uruchamianej przez SSH należy do domyślnego Node.js serwera
(na MyDevil 22), niezależnie od wersji wybranej dla strony w panelu. Zamiast tego wywołuj `/usr/local/bin/npmNN`
albo `/usr/local/bin/npxNN` z wersją strony, np. `npm24` dla Node.js 24. Taki npm stawia tę wersję Node.js
na początku `PATH`, więc skrypty instalacyjne i moduły natywne (`bcrypt`, `sharp`, `better-sqlite3`, …)
budują się dla wersji, na której działa aplikacja. Ze zwykłym `npm` zbudowałyby się dla Node.js 22 i mogłyby
wywrócić aplikację przy starcie.
