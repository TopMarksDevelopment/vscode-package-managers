# Composer manager design

The Composer manager (`extensions/composer-package-manager`) manages the direct dependencies in
`composer.json` files. It reads projects, lockfiles and repositories itself, and runs Composer for
every change. How to use it is in [its README](../../extensions/composer-package-manager/README.md);
what every manager shares (the view, the before-trust rule, the HTTP client and how a program is
chosen) is in [the family design](package-manager-family.md).

## What it does

All six of the family's tabs apply, because Composer has a counterpart for each:

| Tab         | Composer                                                                    |
| ----------- | --------------------------------------------------------------------------- |
| Browse      | Packagist search                                                            |
| Installed   | `require` and `require-dev`, grouped by package, showing the locked version |
| Vulnerable  | Packagist advisories for the locked versions; unchecked packages are named  |
| Updates     | Newer stable releases, with **Update all** limited to lock-only changes     |
| Consolidate | Packages whose constraints differ in meaning across projects                |
| Sources     | Repositories from `composer.json` and Packagist's status, with Add, Remove  |

A row shows the locked version, or the constraint when there is no lock. The details panel shows
`^1.2 → v1.4.0` for a declared constraint and its locked version, the licence, abandonment and
requirements from the package metadata, and the projects with Install and Uninstall.

Reading needs neither PHP nor Composer: lookups are HTTP requests the extension makes itself.

## Finding projects

Every `composer.json` outside `node_modules`, `vendor`, `.git`, `out`, `dist`, `build` and
`coverage` folders is a project. Only a file on this machine's disk (`file:`) is a project: a
committed `.code-workspace` can list a folder of another scheme, whose path would name a folder of
this disk that the repository chose, and a change runs Composer there. A project's name is its
`name` field, which Composer makes optional, else its folder's name.

- **Vendor directory.** A dependency's own `composer.json` sits under the vendor directory, so it is
  never a project. Folders called `vendor` are skipped before the search, because walking an
  installed tree is slow, and then whatever lies inside an enclosing project's `config.vendor-dir`.
  A real project inside a folder that is merely called `vendor` is therefore not found.
- **Lockfile.** `composer.lock` beside the manifest says which version is installed. It is optional:
  libraries usually do not commit one. The vendor directory is never read, since
  `vendor/composer/installed.json` can disagree with the lock when an install has not run.
- **Direct dependencies** are `require` and `require-dev`. `suggest`, `conflict`, `replace` and
  `provide` are not dependencies.
- **Platform requirements** (`php`, `hhvm`, `ext-*`, `lib-*`, `composer-*-api`) are not packages.
  They are shown as a note on the project, never as rows, and never looked up.
- **Path repositories.** Composer has no workspaces. A monorepo root that declares `path`
  repositories (`"url": "packages/*"`) has ordinary projects as members, and each member is noted as
  "used by the root project as a path repository". A package whose lock entry has `dist.type` of
  `path` is local: listed, but never offered an update or checked for vulnerabilities.
- **`extra.merge-plugin`** pulls requirements from manifests this manager does not read, so such a
  project gets a warning that its list is incomplete.

## Before the workspace is trusted

The manager follows [the family rule](package-manager-family.md#before-the-workspace-is-trusted): it
asks only as a stranger would.

- **It runs nothing**, not even `composer --version`, because Composer reads the project it starts
  in. It writes nothing.
- **It asks** Packagist (`repo.packagist.org` for metadata, `packagist.org` for search and
  advisories) and the `composer` repositories of the user's global `config.json`. The repositories a
  project declares, and a project's own `auth.json`, are ignored, with a warning that says so. A
  project that switches Packagist off is still honoured, since that can only mean fewer requests. So
  a package that only a project's own repository serves is asked of Packagist by name before trust,
  unless the project switches Packagist off: the rule allows the public registry to be asked for the
  names the project declares.
- **It sends no credential.** The global `auth.json` and `COMPOSER_AUTH` are read, so the view knows
  which hosts have one, but each is withheld. The Sources row says a credential is set and waits for
  trust.
- **A withheld repository is believed only when it lists a release.** A repository asked without the
  credential it would have had (on any hop, for its root or for the package) can show a stranger a
  401, 403, 404, an empty list or another root altogether. None of those is taken for "not found":
  the lookup stops there, says to trust the folder, and no later repository or Packagist is asked
  for the name. A name passed on to Packagist could be registered there by anyone.
- **Advisories** come from Packagist, the registry itself, for packages Packagist supplied.

## Once trusted

### Which Composer runs

Changes run Composer, chosen in this order:

1. `topMarksComposerPackageManager.composerPath`, a machine-scoped setting, so a workspace cannot
   point it at its own program. It is an absolute path or a command name; a relative path is
   refused.
2. `composer` on the `PATH`.

A name is looked up by [the family's rule](package-manager-family.md#choosing-a-program): only
absolute `PATH` entries outside every workspace folder count. A project's own `composer.phar` or
`vendor/bin/composer` is never used, because that would run a program from the repository.

`composer --version` runs once per program, from the extension's own storage folder, never from a
project. Composer 1 is refused: it is unsupported, and Packagist no longer serves its metadata. A
Composer 2 older than 2.7.8 still runs changes, but the view warns: before 2.7.8 a project's
`auth.json` beats `COMPOSER_AUTH` for the same host, where this manager puts them the other way
round, so the view can report a 401 that Composer itself would not meet. A missing Composer disables
changes with the reason and leaves everything else working.

### How it is started

Composer is started by its full path, with `execFile` and no shell, in the project's folder. Its
`PATH` holds only the absolute entries outside that folder and every workspace folder
(`withPathOutside`), on every platform, because the `php` its launcher starts, and the `git`,
`unzip` and script tools Composer starts, are looked up by name from the project's folder. With no
entry left, nothing is started and the change fails with that reason.

On Windows Composer is a `.bat` launcher, so it goes through `cmd.exe`:

- the `cmd.exe` is `%SystemRoot%\System32\cmd.exe` by full path (`cmdExecutable`), never a bare
  name, which Node.js would look for in the project's folder first, and never `ComSpec`. `ComSpec`
  is set to that same file for the launcher. With no absolute `SystemRoot`, nothing is started;
- `NoDefaultCurrentDirectoryInExePath` is set, so the `php` the launcher runs is not found in the
  project;
- the program and its arguments are one quoted line (`cmdCommandLine`), so `^`, Composer's caret, is
  literal. A part holding `"`, `%`, `!`, `&`, `|`, `<`, `>` or a line break, or ending in a
  backslash (PHP would read `\"` as a quote), is refused.

Composer then runs what the project configures: its scripts and its plugins. That is why a change
needs trust, and why `--no-scripts` and `--no-plugins` are not added: a project whose
`post-update-cmd` installs its assets would be left half done.

## Changes

Every change is a Composer command in the project's folder. The manager never edits `composer.json`,
`composer.lock` or the vendor directory itself.

| Intent                              | Command                                              |
| ----------------------------------- | ---------------------------------------------------- |
| Add or move a constraint            | `composer require [--dev] <name>:^<version>`         |
| Align a constraint across projects  | `composer require [--dev] <name>:<constraint>...`    |
| Move the lock within the constraint | `composer update <name> [<name>...]`                 |
| Remove                              | `composer remove [--dev] <name>`                     |
| Add a repository                    | `composer config repositories.<id> <type> <address>` |
| Remove a repository                 | `composer config --unset repositories.<id>`          |

Every command adds `--no-interaction --no-ansi --no-progress` (`composer config` refuses
`--no-progress`, so it gets the first two). None adds `--ignore-platform-reqs`,
`--with-all-dependencies`, `--no-plugins` or `--no-scripts`: a platform mismatch or a dependency
that cannot move is Composer's answer, and is shown as Composer said it.

- The section is always passed (`--dev` or nothing), because without it `composer require` moves a
  development dependency into `require`.
- A package declared in both sections of one project blocks changes to it there, with the reason.
- A new package goes to `require`, or to `require-dev` when the user chooses **as a dev
  dependency**. That choice applies only to projects that do not declare the package yet, since
  `composer require --dev` would move it between sections.
- Commands run one at a time, because two would rewrite the same lock. A plan of several steps is
  cancelled between steps; a step under way is never stopped
  ([Cancelling a change](package-manager-family.md#cancelling-a-change)).
- A project with no `composer.lock` gets `--no-update` on `require` and `remove`, so only the
  manifest changes and no lock or vendor tree is created as a side effect.
- When the `COMPOSER` environment variable names a manifest other than `composer.json`, changes are
  blocked, because the command would not touch the file the view read.
- Uninstall and removing a repository are confirmed in a dialog. Install and Update are one click.
- After every change the lock is read again, and the result says when it differs from the choice
  ("Composer locked acme/one 1.1.0, the highest ^1.0.0 allows, not 1.0.0").
- Composer's refusals are shown as it said them, shortened but not reworded, with a **Show Output**
  button. What Composer prints is shown and logged with addresses reduced to their host and
  token-shaped values hidden (`filterToolOutput`, `summarizeFailure`).

**Argument safety.** Names follow Composer's own rule (`vendor/name`, lowercase), and versions are
concrete versions only (`1.2.3`, `v1.2.3`, `1.2.3.4`, `1.0.0-RC1`), never constraints. The host, not
the webview, adds the `^`, and checks names and versions again where the command is built.

**The one constraint that is passed.** Consolidate writes a constraint, not a version. Only an exact
release, a caret or tilde on one, or a wildcard is accepted (`1.2.3`, `^1.2`, `~1.2`, `1.2.*`, `*`),
checked in the message, the plan and where the command is built. A package declared anywhere with
anything else is left out and named.

### Update

Composer keeps the constraint in `composer.json` apart from the locked version in `composer.lock`.
An update moves a package to the highest newer stable release, by the narrowest command that does
it:

- target inside the declared constraint: `composer update <name>`, which changes the lock only;
- target outside it (a new major): `composer require <name>:^<target>`, which also rewrites the
  constraint. The row says "needs a new constraint" before anything runs;
- target is a pre-release: `composer require` too, because Composer's default minimum stability
  keeps `composer update` on the stable release unless the constraint names the pre-release.

**Update all** runs one `composer update` per project, for every row there that needs only a lock
change, and never changes a constraint in bulk. Rows that need a new constraint stay listed and are
named when the run ends. Choosing any version in the picker writes `^<version>`.

**A package held back by a partial update.** When Composer refuses because a package is "fixed ...
by a partial update", the view offers the same step again with `--update-with-dependencies`, which
lets Composer move the dependencies of the packages named, but not a package the project requires
itself. The offer is never automatic: a confirmation shows the exact command. Composer's own hint
names `--with-all-dependencies`, which is not used, since that also moves what the project requires.

### Consolidate

Projects have separate manifests, so consolidating aligns the declared constraint, not the locked
version. The target is the constraint with the highest lower bound among every project that declares
the package, and, where floors tie, the widest upper bound. Each project that differs gets
`composer require` in the section it declares the package in. Constraints are compared as version
intervals, so `^1.6` and `~1.6` (both `>=1.6 <2.0`) are one, while `~1.6.0` is another. A project
whose lock is already above what the target allows is left alone and named, because consolidating
must not downgrade.

By default each package and project is its own command. With
`topMarksComposerPackageManager.consolidateInOneCommand` on, a project's packages of one section
share one `composer require`, which Composer accepts or refuses whole.

## Versions

Composer versions are not semver: they have four parts, `v` prefixes are common and stability ranks
`dev < alpha < beta < RC < stable < patch`. The manager has its own parser, ordering and constraint
reader (caret, tilde, wildcard, hyphen, `,` and space as AND, `||` and `|` as OR, `!=`), tested
against what Composer's own parser says of the same constraints.

- **Baseline** is the version `composer.lock` records, and only that. Without a lockfile Composer
  installs the highest permitted version, so the constraint's floor would misreport both updates and
  vulnerabilities; such a project lists its constraints and has no baseline.
- **Stale lock.** A locked version that no longer satisfies its constraint is still the baseline,
  and the row says to run `composer update`.
- **No baseline** also applies to dev versions (`dev-main`, `1.x-dev`), inline aliases, stability
  flags that cannot be ordered, and `path` packages. They are listed and never offered an update.
- **Updates** offers the highest newer stable release. Pre-releases appear when **Include
  prerelease** is on or the baseline is already one. Dev branches are never offered. Abandoned
  packages show the family's deprecated mark with their replacement.

## Sources

Composer's repositories are those **each project** declares, plus the global `config.json` in
`COMPOSER_HOME`, plus Packagist unless a project sets `"packagist.org": false`. A monorepo's
projects normally declare different repositories, so each package is looked up through one project's
set.

`COMPOSER_HOME` is found as Composer finds it: `COMPOSER_HOME`, else `%APPDATA%\Composer` on
Windows, else the XDG config folder or `~/.composer`. Each of `COMPOSER_HOME`, `APPDATA`, `HOME` and
`XDG_CONFIG_HOME` counts only when it is an absolute path: a relative one would be read in whichever
folder the extension host runs in, which can be the workspace, and make its files the user's own.

- **The Sources tab** lists each repository with the project that declares it, the global ones, and
  Packagist with a dot for whether it is on. A row shows an id, a type and where the repository is
  (the host of its address, or the folder of a `path` or `artifact` one), never an address, a user
  name or a credential ([Source rows](package-manager-family.md#source-rows)).
- **Lookups are per package**, routed through the first project that declares it as a package a
  registry knows, in the order Composer searches: the project's own repositories in declared order,
  then the global ones, then Packagist. `only` and `exclude` are honoured (matched as globs, not
  regular expressions, so a pattern in `composer.json` cannot make matching run for minutes), and
  `canonical` (the default) stops at the first repository that has the package. A same-named entry
  replaces the one it names, `{"name": false}` switches one off, and a `composer` repository on
  packagist.org is Packagist, still asked at Packagist's own address. Other projects that declare
  the package against a different set are named in a warning.
- **What can be asked.** Packagist, and `composer` repositories that serve the v2 protocol
  (`metadata-url` in `packages.json`), at an HTTPS address or HTTP to this machine, with no user
  name or password in it. `vcs`, `git`, `github`, `path`, `artifact`, `package`, `pear` and v1-only
  repositories cannot be asked without Composer, so a package only they could offer is listed with
  its lookup skipped and the reason, never reported as missing. A request that fails is a failure
  that names the repository, never a missing package. Addresses stay in the extension host.
- **Search** uses Packagist only (`search.json`).
- **Answers** are kept until **Refresh**, or until a package's route changes. A change to any
  `auth.json`, the global `config.json` or workspace trust forgets them all. A failed, missing or
  skipped answer is always asked again.

### Adding and removing a repository

**Add** takes a type, an id, an address and one project, and runs `composer config`. The types are
`composer`, `vcs` (a git address) and `path` (a folder), the three whose address Composer takes
without reading it; other types are edited in `composer.json`. **Remove** is offered only for a
project's own repository of those types that has an id, after a confirmation. Every other row says
why it has no Remove, and keeps **Open**. Each change needs trust, runs alone and is judged by what
`composer.json` declares afterwards.

- **Refused:** an id the project or the global `config.json` already declares (Composer would
  replace the entry), `packagist` and `packagist.org`, and an address that breaks the rules below.
- **Ids** are letters, digits, dots, hyphens and underscores, start with a letter or digit, run to
  at most 64 characters and are not only digits, which Composer reads as a position in a list.
- **Addresses.** A `composer` address is `https`, or `http` to this machine. A `vcs` address is
  `https`, `ssh` or the scp-like `git@host:owner/repo.git`; `http`, `git`, `file` and `ext::` are
  refused. A `path` folder is relative or absolute, may hold `*`, and is refused if it is a URL or
  ends in a backslash. None may start with a hyphen, hold a user name or password (those belong in
  `auth.json`), or hold `"`, `%`, `!`, `&`, `|`, `<`, `>` or a line break, which `cmd.exe` quoting
  cannot carry. Addresses run to at most 2,048 characters, folders 512. They are checked in the
  message, the plan and where the command is built. No reason, log line or message repeats an
  address, and what is typed never enters the saved view state.
- **Packagist** has **Choose projects…** on its row. Switching it off in a project runs
  `composer config repositories.packagist.org false`; switching it on runs
  `composer config --unset repositories.packagist.org`.
- **The user's own files.** **Open global config.json** and **Open global auth.json** open those
  files in the editor. The view never edits either file and never writes a credential.
- **The lock.** `repositories` is part of `composer.lock`'s content hash, so after Add or Remove a
  project's lock is out of date until `composer update --lock` runs. The view does not run it, since
  it loads every repository and fails while one is unreachable; the result of the change says so.
- **`http` to this machine** can be added and asked by the view, but Composer refuses it in the
  project's later commands unless the project sets `config.secure-http` to `false`. The view does
  not set it, since that setting covers every repository and is committed with the project. The row
  says so.

### Composer versions

Composer puts a repository it adds first, ahead of the project's others and Packagist. What it
writes depends on its version, which is why Remove is built as it is:

- **Up to 2.8** a repository added to a list turns the list into a map keyed `"0"`, `"1"` and so on,
  keeping each entry's `name`, and `--unset repositories.<name>` on a named list entry does nothing.
- **From 2.9** the list stays a list, a map is written as a list, and `--unset repositories.<name>`
  removes the entry.
- **Remove** therefore runs `--unset repositories.<id>`, reads the manifest again, and when the
  entry is still there and the first command changed nothing, asks once more by its place in the
  list. It never looks at Composer's version, only at what is left, and never runs a second command
  after a first that changed anything.
- **Composer 2.8 and earlier** cannot edit a list that also switches Packagist off with an entry: it
  rejects its own output and puts the file back. The view reports that refusal in Composer's words.
  A removal by place on 2.8 leaves a map whose named entries Composer 2.9 rejects; the result of the
  removal says so.

`scripts/composer-versions.json` lists the Composer releases the real-Composer tests run against
(`npm run test:composer`): 2.7.8, the oldest on which every assertion holds; 2.8.12, the last to
write a map; 2.9.8, the first to keep a list; and the newest releases. Each `composer.phar` is
checked against the SHA-256 in that file before it runs.

### Credentials

Credentials are read by the extension host only, from Composer's three places: the global
`auth.json`, the project's `auth.json` and `COMPOSER_AUTH`, later winning for a host, and a `bearer`
token beating `http-basic` for the same host. The manager never asks for, stores or writes a
credential.

- Only `http-basic` and `bearer` entries are used. `github-oauth`, `gitlab-*` and similar tokens
  belong to VCS access and are ignored.
- Each is sent only to the exact host, and port, it names, on any path of that host, over HTTPS or
  HTTP to this machine. No credential is sent to Packagist.
- Credentials are per project, so each lookup carries those of the project it is routed through.
- A redirect is followed by hand, at most five hops, each with its own 30-second limit, deciding the
  credential again for each address, so a credential never reaches a host it does not name. A chain
  never leads nearer than any address before it (to this machine, or a private network, only from
  one), and the `metadata-url` a repository names is held to where its chain reached.
- Credentials are never sent to the webview, logged, persisted or put in a command line. The Sources
  row says only whether one exists for a host.

## Advisories

Vulnerabilities come from Packagist's security advisories API, in batches of 50 names per request,
after the package lookups. Only packages that Packagist supplied, that a lockfile pins, in a project
that uses Packagist, are sent, so private names stay out of that request. Each advisory's
`affectedVersions` is checked again against the locked version.

A package is **unchecked**, never "no vulnerabilities", and is named in the Vulnerable tab's notice
with the reason on its row, when it has no baseline, comes from a repository other than Packagist,
Packagist is off for its project, the request failed, or an advisory's `affectedVersions` cannot be
read. The Updates tab names its unchecked packages the same way.

Requests send a `User-Agent` naming the extension, its version and a contact address, as Packagist
asks, and run at most 10 at a time to each repository.

## Design decisions

- **The manager never edits Composer's files itself.** Every change, repositories included, is a
  Composer command, because Composer's merge, lock hash and plugins are its own and a hand edit
  would leave the lock out of date.
- **Scripts and plugins run.** Symfony Flex and installer plugins are needed to install correctly,
  so `--no-scripts` and `--no-plugins` are never added. Trust is the gate.
- **The baseline is the lock, never the constraint's floor.** Composer installs the highest version
  a constraint allows, so a floor would misreport updates and vulnerabilities. This differs from the
  JavaScript manager on purpose.
- **A public package can wait for trust.** When the user's global `config.json` names a repository
  that has a global credential, that repository comes before Packagist. Before trust it is asked
  without the credential, and its 404 cannot tell "a public package I do not hold" from "a private
  package I hide", so every package routed through it waits for trust. Handing the name on is what
  would put private names on Packagist. An `only` or `exclude` on that repository, in the user's
  global configuration, keeps other packages off its route; the message says so.
- **Composer before 2.7.8 is warned about, not refused.** Many Linux distributions package 2.2, and
  it mostly works. The older credential order is not followed.
- **`composer update --lock` is not run after a repository change**, because it needs every
  repository reachable and the user may not want the lock rewritten.

## Limits

User-facing limits, with what to do about them, are also in [Known limits](../known-limits.md).

- **No updates without `composer.lock`.** A project with no lock has no baseline, so it gets no
  updates, not even a new major its constraint excludes.
- **Raising a constraint to its locked version** is not offered: a project declaring `^3.0`, locked
  at 3.12.1, cannot be given `^3.12.1` from the details panel, because only the lock counts as "on"
  a version.
- **Advisories come from Packagist only.** A private repository's own advisories are not read, and
  `config.audit.ignore` is not honoured, so an ignored advisory is still shown.
- **Only Packagist and v2 `composer` repositories are asked.** A `vcs`, `path`, `artifact` or v1
  repository with no `only` can still hold a package an asked repository also has, and Composer may
  take it from there while the view shows the other's releases. `available-packages` and
  `available-package-patterns` are not read, so a repository that leaves a package out is asked for
  it and answers that it is not there.
- **Search** covers Packagist only.
- **Composer itself**: a project's own `composer.phar` and containerised Composer (Docker, Sail) are
  not used.
- **`extra.merge-plugin`** requirements are not listed.
- **A step under way cannot be stopped**; cancelling works between steps.
- **Consolidate all** runs one command per package and project by default, so in a large workspace
  it takes as long as the runs add up to.
