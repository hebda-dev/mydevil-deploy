# MyDevil, SMALL.PL i hostUNO

mydevil-deploy działa z trzema markami hostingu jednego operatora: MyDevil.net, SMALL.PL i hostUNO. Mają wspólny
panel DevilWEB, polecenie `devil`, FreeBSD i te same katalogi na serwerze (`~/domains/<domena>`), więc narzędzie robi
na każdej z nich to samo. Jest nieoficjalne i niezwiązane z MyDevil.net, SMALL.PL ani hostUNO.

|                            | MyDevil.net                                                   | SMALL.PL                                                    | hostUNO                                                          |
|----------------------------|---------------------------------------------------------------|-------------------------------------------------------------|------------------------------------------------------------------|
| Dla kogo                   | Polska, po polsku, ceny w PLN                                 | Polska, po polsku, ceny w PLN                               | cały świat, po angielsku, ceny w EUR, USD albo PLN               |
| Serwery SSH                | `sN.mydevil.net`                                              | `sN.small.pl`                                               | `sN.hostuno.com`                                                 |
| Odciski kluczy hosta       | [pomoc.mydevil.net/Fingerprint](https://pomoc.mydevil.net/Fingerprint/) | [pomoc.small.pl/Fingerprint](https://pomoc.small.pl/Fingerprint/) | [docs.hostuno.com/Fingerprint](https://docs.hostuno.com/Fingerprint/) |
| Pomoc                      | [pomoc.mydevil.net](https://pomoc.mydevil.net/)               | [pomoc.small.pl](https://pomoc.small.pl/)                   | [docs.hostuno.com](https://docs.hostuno.com/)                    |
| Sprawdzone na koncie       | tak                                                           | jeszcze nie                                                 | jeszcze nie                                                      |

SMALL.PL i hostUNO nie były jeszcze sprawdzone na prawdziwym koncie. To, co ta strona o nich mówi, pochodzi z ich
publicznych stron pomocy. Jeśli coś działa tam inaczej, [zgłoś to](https://github.com/hebda-dev/mydevil-deploy/issues)
bez loginu, numeru serwera i domen.

## Skąd narzędzie zna markę

Z domeny ustawienia `host`: `s1.small.pl` to SMALL.PL, `s1.hostuno.com` to hostUNO. Nie ma do tego osobnego
ustawienia. Dla aliasu `Host` z `~/.ssh/config` [`doctor`](doctor.md) pyta ssh, jaki serwer kryje się pod aliasem
(`ssh -G`, które tylko wypisuje konfigurację i z niczym się nie łączy).

Markę widać w kilku miejscach:

- w sprawdzeniu `hosting` w `doctor`;
- w `init`, gdy czyta serwer („Odczyt s1.small.pl, serwera SMALL.PL”);
- w sprawdzeniu wersji środowisk („node 24 jest na SMALL.PL”).

Pozostałe komunikaty mówią o panelu DevilWEB, wspólnym dla wszystkich trzech marek.

Serwer żadnej znanej marki, np. adres IP albo inna domena, działa jak dotąd, a `doctor` ostrzega, że nie rozpoznaje
hostingu. Jeśli ten serwer działa na DevilWEB, zgłoś jego domenę, żeby narzędzie mogło go rozpoznawać.

## Nazwy z MyDevil

Każda nazwa w ustawieniach i sekretach zostaje taka sama dla wszystkich marek:

- sekrety `MYDEVIL_SSH_KEY`, `MYDEVIL_KNOWN_HOSTS` i `MYDEVIL_USER`;
- zmienne `MYDEVIL_DEPLOY_*`;
- plik konfiguracyjny `mydevil-deploy.json`;
- paczka npm i akcja `hebda-dev/mydevil-deploy`.

Na SMALL.PL i hostUNO używasz ich bez zmian. Na przykład `MYDEVIL_USER` zawiera twój login SMALL.PL.

## Różnice

- **Osobne serwery.** Każda marka ma własne serwery i klucze hosta. Odcisk porównuj ze stroną pomocy swojej marki
  (tabela wyżej).
- **Wersje języków.** Narzędzie ma jedną listę wersji Node.js, PHP i Pythona dla wszystkich marek. Strony
  pomocy SMALL.PL i hostUNO wymieniają Node.js od 16 do 26 pod tymi samymi nazwami (`node24`, `npm24`), jak na
  MyDevil. Jeśli `doctor` nie znajdzie binarki na serwerze, wybierz wersję, którą serwer ma.
- **Małe pakiety.** Najmniejsze pakiety SMALL.PL i hostUNO mają 512 MB pamięci i 20 procesów. Komendom, które
  instalują zależności na serwerze (np. `npm ci` albo `composer install` w `prepare_command`), może tam zabraknąć
  pamięci.

## Nie masz konta

Uruchom `init` i przy pytaniu o konto wpisz `nowe`. Pokaże, gdzie założyć konto w każdej z marek
([szczegóły](cli.md#nie-masz-konta)).
