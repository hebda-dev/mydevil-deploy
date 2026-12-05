# Strona dokumentacji

Ta dokumentacja jest opublikowana pod adresem **<https://mydevil-deploy.hebda.dev>**. Powstaje z plików
Markdown w [`docs/`](https://github.com/hebda-dev/mydevil-deploy/tree/main/docs) i jest wdrażana na MyDevil.net
przez samą akcję. Dzięki temu każde wydanie jest testowane tak, jak używasz go Ty: workflow w innym
repozytorium, akcja przypięta do SHA commita i prawdziwe konto MyDevil.

## Jak to działa

```
hebda-dev/mydevil-deploy (to repozytorium)        hebda-dev/mydevil-deploy-docs (wdraża stronę)
──────────────────────────────────────────        ─────────────────────────────────────────────
docs/*.md, docs/site.json                          .github/workflows/docs.yml
scripts/build-docs.js  ◄── checkout tego samego ── uses: hebda-dev/mydevil-deploy@<full-commit-sha>
                           commita, do którego       │
                           przypięta jest akcja      ├─ build:  docs → HTML (bez sekretów)
                                                     └─ deploy: HTML → MyDevil (strategy: atomic)
```

- **Jedna wersja.** Job budujący odczytuje SHA, do którego przypięty jest krok z deployem, i pobiera to
  repozytorium dokładnie z tego commita. Strona zawsze opisuje wersję akcji, która ją wdrożyła. Gdy
  Dependabot podbije przypięcie, dokumentacja zmieni się razem z nim, więc nie ma drugiej referencji do
  pilnowania.
- **Dokumentacja z `main` na żądanie.** Żeby opublikować dokumentację przed kolejnym wydaniem, uruchom workflow
  ręcznie (*Actions → docs → Run workflow*) z `source: main`. Z `main` korzysta tylko job budujący. Nie ma on
  żadnych sekretów, a job z deployem nadal uruchamia przypiętą akcję, więc klucz nigdy nie trafia do
  nieprzejrzanego kodu. Stopka i `version.txt` pokazują dokładny commit. Najbliższa zmiana workflow, na
  przykład nowe przypięcie od Dependabota, przywraca stronę do przypiętej wersji. Inne commity w tamtym
  repozytorium nie przebudowują strony.
- **Bez zależności.** `scripts/build-docs.js` używa tylko wbudowanych modułów Node.js. Markdown renderuje
  [Markdown API](https://docs.github.com/en/rest/markdown/markdown) GitHuba tak, jak github.com renderuje
  pliki README, i przy okazji oczyszcza HTML. Alerty GitHuba (`> [!NOTE]`) wyglądałyby tam jak zwykły
  cytat, a linki przypisów by nie działały, więc dokumentacja z nich nie korzysta. Skrypt dodaje kotwice
  nagłówków, zamienia linki między stronami na `.html`, a linki do innych plików repozytorium kieruje na
  GitHub. Link do strony, której nie ma
  w [`docs/site.json`](https://github.com/hebda-dev/mydevil-deploy/blob/main/docs/site.json), przerywa build.
  `site.json` dzieli też strony na sekcje menu (Pierwsze kroki, Funkcje, Dokumentacja techniczna, Projekt),
  takie same w obu językach, a każda strona ma link do repozytorium na GitHubie.
- **Bez sekretów w buildzie.** Job budujący nie ma środowiska i ma tylko `contents: read`. Job z deployem
  dostaje klucz, pobiera zbudowaną stronę i nie uruchamia nic poza tą akcją
  (zobacz [Utwardzanie klucza do deployu](security.md#utwardzanie-klucza-do-deployu)).
- **Statyczne strony ze ścisłym CSP.** Bez zewnętrznych fontów, trackerów i cudzego kodu. Jedyny skrypt to
  własny `theme.js` strony, obsługujący przełącznik trybu jasnego i ciemnego (`script-src 'self'`, nic
  inline). Wybór zapamiętuje w `localStorage` przeglądarki. Strony działają bez JavaScriptu: przełącznik jest
  wtedy ukryty, a strona trzyma się ustawienia systemu.

## Dlaczego osobne repozytorium

Stronę dałoby się wdrażać prosto z tego repozytorium, ale klucz trafiłby wtedy w najbardziej narażone
miejsce projektu:

| | Z tego repozytorium | Z `mydevil-deploy-docs` |
|---|---|---|
| Jaki kod akcji dostaje klucz | to, co właśnie trafiło do `main` (`uses: ./`) | tylko commit, który świadomie przypiąłeś (`uses: …@<sha>`) |
| Pull requesty z forków | uruchamiają CI w tym repozytorium | repozytorium nie ma zewnętrznych kontrybutorów |
| Przejęty token opiekuna albo scalony złośliwy PR | sięga klucza przy następnym pushu | potrzebuje drugiego kroku: zrecenzowanego podbicia SHA |
| Testuje akcję tak jak użytkownik | nie | tak: zewnętrzne `uses:`, jak w [przykładach](getting-started.md#4-workflow) |

## Konfiguracja serwera (raz)

Na koncie MyDevil (podmień `sX`, `login` i adres IP na swoje):

1. **Dodaj domenę.**
   ```bash
   devil www add mydevil-deploy.hebda.dev php
   ```
   Typ `php` serwuje też zwykłe pliki statyczne. Jeśli DNS dla `hebda.dev` nie jest zarządzany przez
   MyDevil, dodaj rekord `A` wskazujący adres IP konta (pokazuje go `devil vhost list public`).
2. **Włącz HTTPS.** Domeny `.dev` są na liście HSTS preload, więc przeglądarki odrzucają zwykłe HTTP: bez
   certyfikatu strona jest nieosiągalna.
   ```bash
   devil ssl www add <IP> le le mydevil-deploy.hebda.dev
   ```
3. **Dodaj osobny klucz do deployu** (tylko dla tej strony, z datą wygaśnięcia):
   ```
   restrict,expiry-time="20270301" ssh-ed25519 AAAA... deploy-mydevil-deploy.hebda.dev
   ```

Strona jest serwowana z `~/domains/mydevil-deploy.hebda.dev/public_html`. Deploy atomowy zostawia
poprzednie wersje w `public_html.releases`.

## Konfiguracja repozytorium (raz)

1. Utwórz repozytorium **`hebda-dev/mydevil-deploy-docs`** (może być prywatne). Repozytorium akcji musi być
   **publiczne**: `GITHUB_TOKEN` jednego repozytorium nie pobierze innego prywatnego repozytorium.
2. *Settings → Environments → New environment* **`docs`**:
   - *Deployment branches and tags*: tylko `main`;
   - sekrety środowiska `MYDEVIL_SSH_KEY`, `MYDEVIL_KNOWN_HOSTS` i `MYDEVIL_USER`
     (zobacz [Szybki start](getting-started.md));
   - zmienna środowiska `MYDEVIL_HOST` = `sX.mydevil.net`.
3. Dodaj `.github/workflows/docs.yml` (niżej) oraz `.github/dependabot.yml` z ekosystemem `github-actions`.
   Pull request Dependabota z nowym SHA tej akcji to wtedy Twój przycisk „opublikuj nową dokumentację”,
   a ręczne uruchomienie z `source: main` publikuje w międzyczasie dokumentację z `main`.

## Workflow

```yaml
# .github/workflows/docs.yml w hebda-dev/mydevil-deploy-docs
name: docs

on:
  # Stronę przebudowuje tylko zmiana tego workflow (np. nowe SHA akcji od Dependabota), żeby inne commity
  # tutaj nie zastąpiły strony zbudowanej z main wersją przypiętą.
  push:
    branches: [main]
    paths: [.github/workflows/docs.yml]
  workflow_dispatch:
    inputs:
      source:
        description: Build the docs from the commit of the pinned action, or from the current main
        type: choice
        options: [pinned, main]
        default: pinned

permissions:
  contents: read

concurrency:
  group: docs-production
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      # Domyślnie dokumentacja powstaje z tego samego commita co akcja, która ją wdraża.
      - name: Find the pinned action version
        id: pin
        run: |
          set -euo pipefail
          shas=$(grep -oE 'hebda-dev/mydevil-deploy@[0-9a-f]{40}' .github/workflows/docs.yml | sort -u)
          if [ "$(printf '%s\n' "$shas" | grep -c .)" -ne 1 ]; then
            echo "::error::Pin hebda-dev/mydevil-deploy to exactly one commit SHA in this workflow"
            exit 1
          fi
          echo "sha=${shas#*@}" >> "$GITHUB_OUTPUT"

      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          repository: hebda-dev/mydevil-deploy
          ref: ${{ inputs.source == 'main' && 'main' || steps.pin.outputs.sha }}
          path: action-src
          persist-credentials: false

      # Dokładny commit, z którego powstaje strona: widać go w stopce i w version.txt.
      - name: Source commit
        id: source
        run: |
          set -euo pipefail
          sha=$(git -C action-src rev-parse HEAD)
          echo "sha=$sha" >> "$GITHUB_OUTPUT"
          echo "Docs built from hebda-dev/mydevil-deploy@$sha (${INPUT_SOURCE:-pinned}); deployed with the pinned action ${PINNED}" >> "$GITHUB_STEP_SUMMARY"
        env:
          INPUT_SOURCE: ${{ inputs.source }}
          PINNED: ${{ steps.pin.outputs.sha }}

      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 26

      - name: Build
        env:
          GITHUB_TOKEN: ${{ github.token }}
          SOURCE_SHA: ${{ steps.source.outputs.sha }}
        run: |
          node action-src/scripts/build-docs.js --docs action-src/docs --out "$RUNNER_TEMP/site"
          tar -cf "$RUNNER_TEMP/site.tar" -C "$RUNNER_TEMP/site" .

      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: site
          path: ${{ runner.temp }}/site.tar
          retention-days: 1
          if-no-files-found: error

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment: docs
    timeout-minutes: 10
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: site
          path: ${{ runner.temp }}

      - name: Unpack
        run: mkdir site && tar -xf "$RUNNER_TEMP/site.tar" -C site --no-same-owner

      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: ${{ vars.MYDEVIL_HOST }}
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          source: site
          target: domains/mydevil-deploy.hebda.dev/public_html
          strategy: atomic
          health_url: https://mydevil-deploy.hebda.dev/
```

Po deployu `https://mydevil-deploy.hebda.dev/version.txt` pokazuje commit, z którego zbudowano stronę.

## Budowanie lokalnie

```bash
GITHUB_TOKEN=$(gh auth token) node scripts/build-docs.js --out /tmp/mydevil-deploy-site
```

Potem otwórz `/tmp/mydevil-deploy-site/index.html` w przeglądarce. Bez tokenu build też działa, w ramach
limitu GitHuba 60 anonimowych zapytań do API na godzinę.
