# Error codes

Every error the action and the CLI report starts with a code, e.g. `MDD-103: Invalid host: …`. Look the code up
below: each entry says what went wrong and how to fix it. A code never changes its meaning; a later release may
add new ones.

## Settings and validation (1xx)

### MDD-101

**A required setting is missing.** Set the input or option named in the message.

### MDD-102

**A true/false setting has another value.** Use true or false.

### MDD-103

**Invalid host.** Use the SSH server name, e.g. s1.mydevil.net (the CLI also accepts a Host alias from ~/.ssh/config).

### MDD-104

**Invalid port.** Use a number from 1 to 65535, usually 22.

### MDD-105

**Invalid username.** Use the login of the hosting account, as in the DevilWEB panel.

### MDD-106

**Invalid target directory.** Use a path such as domains/example.com/public_html: letters, digits and . _ @ + -, no "..", not the home directory itself.

### MDD-107

**Invalid source directory.** Point source at an existing directory inside the workspace (the action) or the current directory (the CLI).

### MDD-108

**Invalid exclude pattern.** Do not start patterns with !, + or -; in atomic mode use only letters, digits and . _ @ + - * ? / [ ].

### MDD-109

**Invalid domain.** Use a domain name such as example.com.

### MDD-110

**Invalid health check settings.** health_url: an http(s) URL without a user name or password; health_expect: a status code or range, or one line of text.

### MDD-111

**Invalid preserve path.** Use paths relative to the target, and only together with atomic: true.

### MDD-112

**Atomic mode inside a web root.** Use the web root itself as the target, e.g. domains/example.com/public_html.

### MDD-113

**A command changes the live directory in atomic mode.** In atomic mode commands already run inside the new release; remove the cd into the live directory.

### MDD-114

**Invalid database backup settings.** Check db_backup, db_host, db_name, db_user, db_backup_dir and db_backup_keep; a backup also needs migrate_command.

### MDD-115

**Invalid config file.** The --config file must be a JSON object with the setting names as keys (snake_case).

### MDD-116

**A secret in the config file.** Remove the key from the file; use ssh-agent, --identity or MYDEVIL_SSH_KEY instead.

### MDD-117

**A setting has the wrong type.** Use a string, true/false or a list of strings, as the message says.

### MDD-118

**Invalid command line.** Run mydevil-deploy --help to see the options.

### MDD-119

**Conflicting key options.** Use MYDEVIL_SSH_KEY together with MYDEVIL_KNOWN_HOSTS (or --known-hosts), and not with --identity.

### MDD-120

**Local file not usable.** Give an existing file whose path has no spaces.

### MDD-121

**Unsupported operating system.** Run on Linux or macOS (a Linux runner such as ubuntu-latest, or WSL on Windows).

### MDD-122

**A setting was renamed.** Use the new name given in the message; mydevil-deploy config upgrade renames it in the config file and the CI files for you (see the docs of the CLI).

### MDD-123

**Invalid strategy.** Use strategy atomic or sync; delete works only with sync.

### MDD-124

**Restart not possible.** restart is auto, true or false; true needs domain, and devil restarts only Node.js, Python and Ruby websites.

### MDD-125

**Invalid allow_files pattern.** Use paths relative to the source, one per line: * within a name, ** across directories, no "..".

### MDD-126

**Invalid keep_releases.** Use a whole number from 1 to 20, and only with strategy: atomic.

### MDD-127

**Invalid shared path.** Use paths relative to the target, only with strategy: atomic, none inside another and none also in preserve.

### MDD-128

**Invalid rollback settings.** command is deploy or rollback; a rollback needs strategy: atomic, and rollback_to (--to) is a release id such as 20261201-101500-ab12.

### MDD-129

**Invalid environment.** Choose an environment of the config file with --env (env in the action); names use lowercase letters, digits, - and _.

### MDD-130

**Invalid runtime.** Set runtime at the top level of the config file as an object of quoted versions available on DevilWEB servers, e.g. { "php": "8.4", "node": "24" }.

### MDD-131

**Invalid placeholder.** Use {node}, {npm}, {npx}, {php}, {composer}, {python} or {pip}, with the matching runtime in the config file; write other braces with a space inside, e.g. { print }.

### MDD-132

**Invalid preset.** Name a preset with its version, e.g. "node@1"; the presets are listed in the documentation (Presets).

### MDD-133

**The upgrade of the config file was not confirmed.** Answer y at the prompt, or pass --yes when no terminal is attached (scripts, CI); --dry-run only shows the changes, and --check only tells whether there are any.

## Keys, SSH and local programs (2xx)

### MDD-201

**Not a private key.** Pass the whole private key, including the BEGIN and END lines.

### MDD-202

**The private key has a passphrase.** Use a dedicated deploy key without a passphrase (ssh-keygen -t ed25519 -N "").

### MDD-203

**Invalid known_hosts.** Pass the server's known_hosts lines, e.g. the output of ssh-keyscan s1.mydevil.net checked against the fingerprint your hosting publishes on its Fingerprint help page.

### MDD-204

**A local program cannot be started.** Install ssh and rsync and make sure they are on PATH.

### MDD-205

**A program printed more than this tool reads.** For the upload guard's file list: exclude large generated directories (e.g. node_modules) the server does not need.

### MDD-206

**Cannot upload the committed state (source_git).** Make sure source is inside a git repository with at least one commit, and commit or stash changes to tracked files (the CLI's --allow-dirty uploads the last commit anyway).

## Upload (3xx)

### MDD-301

**The upload failed.** Read the rsync and ssh messages above: a rejected key, a host key mismatch or a missing directory are the usual causes.

### MDD-302

**Files that look like secrets would be made public.** Remove them from the source or add them to exclude; if they are meant to be public, list them in allow_files.

## Steps on the server (4xx)

### MDD-401

**A command on the server failed.** Read the command's output above; run it by hand over SSH to see the full error.

### MDD-402

**The migration failed.** Fix the migration; the message says whether the new release went live and how to restore the backup.

### MDD-403

**The health check failed.** Make health_url point at a page that answers as health_expect says, and check the app's logs on the server.

### MDD-404

**Unexpected output of devil.** The hosting may have changed the devil tool. Set target and restart explicitly, and report it with the output (without your login or domains).

### MDD-405

**The website does not fit the settings.** Check domain against the DevilWEB panel (devil www list): it must exist, and a site without a public directory (e.g. proxy) needs target.

### MDD-406

**Another deployment is running.** Wait for it to finish. If it was killed and left its lock, remove the lock with mydevil-deploy unlock --force.

### MDD-407

**The target has files this tool did not deploy.** List what the server must keep in exclude, or set adopt: true once: a copy is kept in <target>.pre-mydevil-deploy.

### MDD-408

**No release to roll back to.** Run mydevil-deploy releases to see the kept releases and pick one with --to (rollback_to in the action), or deploy an older version again.

### MDD-409

**The rollback was not confirmed.** Answer y at the prompt, or pass --yes when no terminal is attached (scripts, CI).

### MDD-410

**The website type does not match the preset.** Choose the preset made for this website type, or change the type in the DevilWEB panel (e.g. a Node.js website for node@1).

### MDD-411

**The lock cannot be created next to the target.** The directory that holds target (e.g. domains/example.com) must exist on the server and take new files: check target for a typo, add the website in the DevilWEB panel first, or free some space if the account is over its quota.

### MDD-412

**A runtime binary is missing on the server.** Choose a runtime version the server has (mydevil-deploy check lists the known ones), or ask the support of your hosting.

## Databases (5xx)

### MDD-501

**The database backup failed.** Check ~/.my.cnf or ~/.pgpass on the server (mode 600) and the db_* settings; migrate_command was not run.

## The init wizard (6xx)

### MDD-601

**The wizard stopped.** Nothing was written. Run mydevil-deploy init again (with --force to overwrite an existing file).

### MDD-602

**Invalid answer in the wizard.** Answer as the question says; the wizard asks again.


### MDD-603

**init needs more answers.** Pass the flags the message names (e.g. --preset node --host s1.mydevil.net --username login --domain example.com), or run init in a terminal.

### MDD-604

**The host key of the server is not known.** Connect once with ssh login@server and compare the fingerprint with the one your hosting publishes on its Fingerprint help page; init copies the key you trust from known_hosts. Or run init with --no-server.

### MDD-605

**The deploy key could not be handed over.** Check that gh or glab is logged in to the repository (gh auth status, glab auth status), or pass --key-file; the key was not added to the server.

### MDD-606

**init: an account for an environment it does not set up.** Give --account <env>=login@server only for the environments in --env (or in the existing config file), e.g. --env production,staging --account staging=login@s1.mydevil.net.

## Environment and internal safety checks (9xx)

### MDD-901

**Not running on a GitHub Actions runner.** Use the action in a GitHub Actions workflow; locally, use the CLI.

### MDD-902

**Internal safety check.** A value reached a place it should not. Please report it (SECURITY.md), with the message but without secrets.
