# Rollback

Przy `strategy: atomic` (domyślnej) serwer zachowuje wcześniejsze wydania w `<target>.releases`
(`keep_releases`, zob. [Deploy atomowy](atomic.md#wydania-i-miejsce-na-dysku)). Rollback przywraca jedno z nich tymi
samymi dwiema zmianami nazwy co deploy: nic nie jest wysyłane ani budowane, więc trwa to kilka sekund.

Po podmianie rollback wykonuje te same kroki co deploy: `after_activate_command` (np.
`php artisan queue:restart`), restart aplikacji Node.js, Python albo Ruby oraz health check.

**Migracje nie są cofane.** Wcześniejszy kod działa na bieżącym schemacie bazy, dlatego
[migracje](migrations.md) powinny być zgodne wstecz (expand → deploy → contract). Jeśli migrację trzeba odwrócić,
odtwórz kopię bazy zrobioną przez nieudany deploy (zob. wyjście `db_backup_file`).

## Automatyczny rollback

Przy `strategy: atomic`, gdy krok po podmianie się nie uda (`after_activate_command`, restart albo
[health check](inputs.md)), deploy sam robi rollback:

1. Nowe wydanie zostaje oznaczone jako nieudane i przeniesione do `<target>.releases`; poprzednie wraca na miejsce.
2. Dla poprzedniego wydania wykonują się `after_activate_command`, restart i health check. Jeśli któryś z nich też
   się nie uda, job to zgłosi, ale drugiego rollbacku nie będzie.
3. Job kończy się błędem z kodem kroku, który zawiódł, a komunikat mówi, które wydanie działa.

Nieudane wydanie zostaje w `<target>.releases` do sprawdzenia (`releases` oznacza je jako `failed`). Zwykły
`rollback` nigdy do niego nie wraca, a następny deploy usuwa nieudane wydania przed starszymi. Pierwszy deploy nie
ma dokąd wrócić: nowe wydanie zostaje na produkcji, a job kończy się błędem.

`rollback_on_failure: false` to wyłącza: po nieudanym sprawdzeniu nowe wydanie zostaje na produkcji. Migracje i tu
nie są cofane.

## Z własnego komputera (CLI)

Polecenia przyjmują te same ustawienia co deploy, np. z pliku konfiguracyjnego:

```bash
npx --yes mydevil-deploy@0.1.2 releases
```

```text
  ID                    TIME                      COMMIT
* 20261201-130000-ef56  2026-12-01T13:00:00.000Z  4b5c6d7e8f90  live
  20261201-101500-ab12  2026-12-01T10:15:00.000Z  1a2b3c4d5e6f
  20261201-120000-cd34  2026-12-01T12:00:00.000Z  2b3c4d5e6f70
```

```bash
npx --yes mydevil-deploy@0.1.2 rollback
```

Bez `--to` celem jest najnowsze zachowane wydanie starsze od działającego i nieoznaczone jako nieudane (wydanie, które nigdy nie trafiło na produkcję, nie jest zachowywane). Polecenie pokazuje, co zrobi, i pyta,
zanim cokolwiek zmieni. `--to <id>` wskazuje konkretne wydanie (także nowsze, żeby wrócić „do przodu” po
rollbacku), `--yes` pomija pytanie (potrzebne w skryptach, gdzie nie ma terminala), a `--dry-run` pokazuje tylko
plan. `releases --json` i `rollback --json` wypisują linie JSON (zob. [Wyjście JSON](cli.md#wyjście-json---json)).

## Z GitHub Actions

`command: rollback` robi to samo w workflow. Ręcznie uruchamiany workflow to przycisk rollbacku:

```yaml
# .github/workflows/rollback.yml
name: rollback

on:
  workflow_dispatch:
    inputs:
      release:
        description: 'Release id (empty: the one before the live release)'
        required: false
        type: string

permissions:
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  rollback:
    runs-on: ubuntu-latest
    environment: production
    timeout-minutes: 10
    steps:
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          domain: example.com
          command: rollback
          rollback_to: ${{ inputs.release }}
```

- Nie potrzebuje checkoutu: wydanie już jest na serwerze. Użyj tych samych ustawień co workflow deployu
  (`domain` albo `target`, `after_activate_command`, `health_url`) i tej samej grupy `concurrency`, żeby rollback
  nigdy nie szedł równocześnie z deployem.
- Wyjście `release_id` akcji to wydanie, które teraz działa.
- Rollback zakłada [blokadę](atomic.md#pierwszy-deploy-blokada-i-znacznik-wydania) tak jak deploy.

## Co dzieje się z wydaniami

Wydanie, które działało, trafia do `<target>.releases/<swoje id>`, więc rollback da się cofnąć przez `--to`.
Następny deploy liczy je jak każde zachowane wydanie i usuwa najstarsze ponad `keep_releases`.
