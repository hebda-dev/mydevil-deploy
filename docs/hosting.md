# MyDevil, SMALL.PL and hostUNO

mydevil-deploy works with three hosting brands of one operator: MyDevil.net, SMALL.PL and hostUNO. They share the
DevilWEB panel, the `devil` command, FreeBSD and the same directories on the server (`~/domains/<domain>`), so the
tool does the same thing on each of them. It is unofficial and not affiliated with MyDevil.net, SMALL.PL or hostUNO.

|                         | MyDevil.net                                                   | SMALL.PL                                                    | hostUNO                                                          |
|-------------------------|---------------------------------------------------------------|-------------------------------------------------------------|------------------------------------------------------------------|
| For                     | Poland, in Polish, prices in PLN                              | Poland, in Polish, prices in PLN                            | worldwide, in English, prices in EUR, USD or PLN                 |
| SSH servers             | `sN.mydevil.net`                                              | `sN.small.pl`                                               | `sN.hostuno.com`                                                 |
| Host key fingerprints   | [pomoc.mydevil.net/Fingerprint](https://pomoc.mydevil.net/Fingerprint/) | [pomoc.small.pl/Fingerprint](https://pomoc.small.pl/Fingerprint/) | [docs.hostuno.com/Fingerprint](https://docs.hostuno.com/Fingerprint/) |
| Help                    | [pomoc.mydevil.net](https://pomoc.mydevil.net/)               | [pomoc.small.pl](https://pomoc.small.pl/)                   | [docs.hostuno.com](https://docs.hostuno.com/)                    |
| Tested on a real account | yes                                                          | not yet                                                     | not yet                                                          |

SMALL.PL and hostUNO have not been tried on a real account yet. What this page says about them comes from their
public help pages. If something works differently there, please
[report it](https://github.com/hebda-dev/mydevil-deploy/issues) without your login, server number or domains.

## How the tool knows the brand

From the domain of the `host` setting: `s1.small.pl` is SMALL.PL, `s1.hostuno.com` is hostUNO. There is no setting
for it. For a `Host` alias from `~/.ssh/config`, [`doctor`](doctor.md) asks ssh which server the alias stands for
(`ssh -G`, which only prints the configuration and connects nowhere).

You see the brand in a few places:

- the `hosting` check of `doctor`;
- `init` when it reads the server ("Reading s1.small.pl, a SMALL.PL server");
- the runtime checks ("node 24 is on SMALL.PL").

Other messages name the DevilWEB panel, which all three brands share.

A server of no known brand, such as an IP address or another domain, works as before, and `doctor` warns that it
does not recognise the hosting. If the server runs DevilWEB, report its domain so the tool can recognise it.

## Names that say MyDevil

Every name in settings and secrets stays the same for all brands:

- the secrets `MYDEVIL_SSH_KEY`, `MYDEVIL_KNOWN_HOSTS` and `MYDEVIL_USER`;
- the `MYDEVIL_DEPLOY_*` variables;
- the config file `mydevil-deploy.json`;
- the npm package and the action `hebda-dev/mydevil-deploy`.

On SMALL.PL or hostUNO you use them as they are. For example, `MYDEVIL_USER` holds your SMALL.PL login.

## Differences

- **Separate servers.** Each brand has its own servers and host keys. Compare the fingerprint with the help page of
  your brand (the table above).
- **Language versions.** The tool keeps one list of Node.js, PHP and Python versions for all brands. The help
  pages of SMALL.PL and hostUNO list Node.js 16 to 26 under the same names (`node24`, `npm24`), as on MyDevil. If
  `doctor` finds a binary missing on the server, choose a version the server has.
- **Small packages.** The smallest packages of SMALL.PL and hostUNO have 512 MB of memory and 20 processes. Commands
  that install dependencies on the server, such as `npm ci` or `composer install` in `prepare_command`, may run out
  of memory there.

## No account yet

Run `init` and type `new` at the account question. It shows where to create an account on each brand
([details](cli.md#no-account-yet)).
