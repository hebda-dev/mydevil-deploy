# Platformy CI

[`init`](cli.md#konfiguracja-projektu-przez-init) zapisuje plik CI dla platformy twojego repozytorium. Każdy plik
czyta ustawienia z `mydevil-deploy.json`, więc jedynym sekretem jest prywatny klucz wdrożeniowy, a każda akcja i
obraz są w nim przypięte do commita albo skrótu (digest).

| Platforma | Plik | Klucz wdrożeniowy | Stan |
|---|---|---|---|
| GitHub Actions | `.github/workflows/deploy-<env>.yml` | sekret środowiska `MYDEVIL_SSH_KEY` | przetestowane |
| GitLab CI | `.gitlab-ci.yml` | chroniona zmienna typu File `MYDEVIL_SSH_KEY_FILE` | przetestowane |
| Forgejo / Gitea Actions (Codeberg) | `.forgejo/workflows/deploy-<env>.yml` | sekret `MYDEVIL_SSH_KEY` | jeszcze niesprawdzone w CI |
| Bitbucket Pipelines | `bitbucket-pipelines.yml` | zabezpieczona zmienna wdrożenia `MYDEVIL_SSH_KEY_B64` | jeszcze niesprawdzone w CI |

Z zalogowanym `gh` albo `glab` `init` sam tworzy klucz wdrożeniowy i zapisuje go jako sekret. Pierwsze
środowisko wdraża się przy każdym pushu do domyślnej gałęzi, pozostałe ręcznie. Przypnij klucz hosta
serwera w pliku konfiguracyjnym (`known_hosts`, zob. [Pierwsze kroki](getting-started.md)), żeby CI łączyło się
tylko z twoim serwerem, i przed pierwszym deployem uruchom raz [`doctor`](doctor.md).

## GitHub Actions

Jeden workflow na środowisko. Gdy projekt ma skrypt budowania (np. Vite), job `build` instaluje i buduje bez
żadnego sekretu i przekazuje wynik jobowi `deploy` jako artefakt; job `deploy` uruchamia tylko tę akcję, z kluczem
jako sekretem środowiska GitHub. Akcja jest przypięta do commita wydania, z którego pochodzi `init`:
`hebda-dev/mydevil-deploy@<sha> # v0.1.1`.

Dodaj klucz do środowiska, a nie do repozytorium (Settings → Environments → `production` → Add secret), i ogranicz
środowisko do domyślnej gałęzi, żeby pull request nigdy nie mógł wdrożyć.

## GitLab CI

`.gitlab-ci.yml` dołącza [`ci/gitlab.yml`](https://github.com/hebda-dev/mydevil-deploy/blob/main/ci/gitlab.yml) z
tego repozytorium w commicie wydania i rozszerza jego job `.mydevil-deploy` raz na środowisko:

```yaml
include:
  - remote: https://raw.githubusercontent.com/hebda-dev/mydevil-deploy/<full-commit-sha>/ci/gitlab.yml

deploy-production:
  extends: .mydevil-deploy
  variables:
    MYDEVIL_DEPLOY_VERSION: "0.1.1"
    MYDEVIL_ENV: production
  environment:
    name: production
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
```

Job uruchamia CLI z npm (dokładną wersję) w obrazie `node:24-alpine` przypiętym skrótem, jeden deploy na
środowisko naraz (`resource_group`). GitLab nie potrafi maskować wartości wielowierszowych, więc klucz jest
zmienną typu **File**: Settings → CI/CD → Variables → Add variable, typ *File*, klucz `MYDEVIL_SSH_KEY_FILE`,
*Protect variable* włączone, *Expand variable reference* wyłączone, zakres środowiska `production` (`init` ustawia
ją tak samo przez `glab`). Job przekazuje go do CLI jako `MYDEVIL_SSH_KEY` tylko
dla tego jednego polecenia; CLI zapisuje go do prywatnego pliku tymczasowego i ignoruje `~/.ssh/config`, tak jak
akcja. Chroń domyślną gałąź (GitLab robi to w nowym projekcie), żeby klucz widziały tylko chronione pipeline'y. `doctor`
ostrzega, gdy `include` wskazuje tag albo gałąź zamiast commita.

## Forgejo i Gitea Actions

Ten sam workflow co na GitHubie, z akcjami wskazanymi pełnym adresem (`https://github.com/...@<sha>`) i jobami w
przypiętym kontenerze `node:24-alpine`. Wymaga Forgejo runnera 9.1 lub nowszego (dla `node24`); w `runs-on` ustaw
etykietę swojego runnera. Ten plik nie jest jeszcze sprawdzony w CI: obejrzyj jego pierwsze uruchomienie.

## Bitbucket Pipelines

Krok budowania (jeśli jest skrypt budowania), a potem krok wdrożenia na każde środowisko, który uruchamia CLI z
npm w przypiętym obrazie `node:24-alpine`. Bitbucket maskuje tylko wartości jednowierszowe, więc zapisz klucz
zakodowany base64 jako zabezpieczoną zmienną wdrożenia `MYDEVIL_SSH_KEY_B64`:

```bash
base64 -w0 < deploy_key
```

(`base64 < deploy_key | tr -d '\n'` na macOS). Krok dekoduje go tylko dla jednego polecenia. Ten plik nie jest
jeszcze sprawdzony w CI: obejrzyj jego pierwsze uruchomienie.
