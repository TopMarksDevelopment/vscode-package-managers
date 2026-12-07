# Security policy

## Supported versions

Until the first stable release, security fixes are provided only for the latest Marketplace preview.

| Version        | Supported |
| -------------- | --------- |
| Latest preview | Yes       |
| Older previews | No        |

## Report a vulnerability

Do not open a public issue for a suspected vulnerability. Use
[GitHub private vulnerability reporting](https://github.com/TopMarksDevelopment/vscode-package-managers/security/advisories/new)
and include:

- the affected extension version and VS Code version;
- reproduction steps and expected impact;
- whether project files, package sources or credentials are involved; and
- any mitigation already tested.

Do not include real feed credentials, access tokens or private package URLs. Use redacted examples.
Maintainers will acknowledge a report as soon as practical, coordinate a fix and disclosure with the
reporter, and publish a security advisory when users need to act.

## How the extensions are meant to be safe

The NuGet, JavaScript, Composer, Cargo, Go, Python, Maven and Dart managers read a repository, ask
registries and feeds about its packages, run the package manager the project uses (Maven runs none:
it reads and edits `pom.xml` itself), and show the result in a webview. They are written for the
case where the repository you open or clone is hostile, and so is every registry, feed and package
it names.

This page says what the extensions do to keep that safe, and what they do not defend against.
[Known limits](docs/known-limits.md) lists what those rules cost you in practice and what you can do
about each. Each manager's design gives the detail and names the code that keeps each rule:
[the family design](docs/architecture/package-manager-family.md),
[NuGet](docs/architecture/nuget-manager.md), [JavaScript](docs/architecture/javascript-manager.md),
[Composer](docs/architecture/composer-manager.md), [Cargo](docs/architecture/cargo-manager.md),
[Go](docs/architecture/go-manager.md), [Python](docs/architecture/python-manager.md),
[Maven](docs/architecture/maven-manager.md) and [Dart](docs/architecture/dart-manager.md).

## Trust boundaries

| What                                                                                                                                                                                                                                   | Who controls it                         | How it is treated                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| The repository: project files, manifests, lockfiles, `node_modules`, `.npmrc`, `NuGet.Config`, `auth.json`, `.cargo/config.toml`, `go.work`, `pyproject.toml`, `uv.toml`, `poetry.toml`, `pubspec.yaml`, `.mvn/`, file names, symlinks | The repository's author                 | Hostile. Read by bounded parsers; nothing in it is run, sent as a credential or used as a path, address or option without a check. |
| What registries, feeds and repositories answer: metadata, redirects, headers, sizes, timing, and the text of packages, advisories and links                                                                                            | Whoever runs them; the repository picks | Hostile. Limited in time and size, parsed as data, and shown as text.                                                              |
| What the tools print: `dotnet`, `npm`, `pnpm`, `yarn`, `bun`, `composer`, `cargo`, `go`, `uv`, `poetry` and `dart pub`                                                                                                                 | The tool, echoing the two rows above    | Untrusted text. Addresses reduced to hosts and token-shaped values hidden before it reaches a notification, the view or the log.   |
| Messages from the webview, which renders package metadata                                                                                                                                                                              | The webview, which may be compromised   | Untrusted. Validated, then resolved against what the host listed; a path, address or command from it is never used as given.       |
| Your machine- and application-scoped settings, your own package-manager configuration and credential files (at their usual place, by an absolute path), the environment, the `PATH` and the tools you installed                        | You                                     | Trusted.                                                                                                                           |
| Workspace trust, and a click on a change                                                                                                                                                                                               | You                                     | The gate for everything that runs a program, writes a file or sends a credential.                                                  |

A workspace can write five settings, and none names a program or an address: JavaScript's
`defaultPackageManager` (npm, pnpm, yarn or bun, for a project that names none and has no lockfile;
any other value is ignored), Composer's `consolidateInOneCommand`, and NuGet's
`checkForUpdatesOnStartup`, `checkForVulnerabilitiesOnStartup` and `localFeedReminderDays`.

## Before the workspace is trusted

Every manager keeps one rule until you trust the workspace. The reason for each point is in
[the family design](docs/architecture/package-manager-family.md#before-the-workspace-is-trusted).

> **Before the workspace is trusted, a manager asks only as a stranger would.**
>
> 1. It runs nothing and writes nothing.
> 2. It asks only the ecosystem's public registry and the sources the user's own configuration names
>    (a file at the user's own place, by an absolute path; never a file inside, or above, the opened
>    folder), and never a source a workspace file names.
> 3. It sends no credential, wherever the credential comes from.
> 4. It sends only the names and versions the project's files declare, and text the user types, the
>    latter only to the public registry's search or the user's own source.
> 5. A source that was asked without a credential the tool would have sent is never believed when it
>    says "not found", and the name is not passed on to a later or public source.
> 6. A third party that is not the registry (OSV) is asked only once trusted.
>
> **Trusted or not:** a request that carries a credential follows no redirect, or decides again for
> each hop by the exact host; a request without one follows a redirect only to https or to this
> machine.

In short: until you trust the folder, nothing of yours is sent. A package that a source of yours
will not show a stranger says to trust the folder to look it up.

| Manager    | Reads before trust                                                                            | Asks before trust                                                                                                                                                                   | Ignores until trusted                                                                                                           |
| ---------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| NuGet      | Project files and the `Directory.*.props` above them                                          | Nothing                                                                                                                                                                             | `NuGet.Config` and every source, search, changes                                                                                |
| JavaScript | `package.json`, lockfiles, `node_modules`, your `~/.npmrc`                                    | The public registry and the registries of your `~/.npmrc`, with no credential; a 401, 403 or 404 from one that would have had a credential says to trust                            | The workspace's `.npmrc`; every credential; changes                                                                             |
| Composer   | `composer.json`, `composer.lock`, your global Composer configuration                          | Packagist and the repositories of your global configuration, with no credential; such a repository's answer short of a release hands the name on to nothing                         | The project's repositories and `auth.json`; your `auth.json` and `COMPOSER_AUTH`; changes                                       |
| Cargo      | `Cargo.toml`, `Cargo.lock`, your `$CARGO_HOME` configuration                                  | crates.io and the sparse registries of your `$CARGO_HOME` configuration, with no token; a registry that needs one says to trust                                                     | Every `.cargo/config.toml` in or above the workspace, and the workspace's `.cargo/audit.toml`; OSV; `cargo --version`; changes  |
| Go         | `go.mod`, `go.sum`, `go.work`, your Go environment                                            | The proxies of your own Go configuration, with no credential; any answer but a success from one Go would have sent a credential ends the lookup                                     | Credentials; OSV; `go version`; changes                                                                                         |
| Python     | `pyproject.toml`, requirements files, `uv.lock`, `poetry.lock`, your pip and uv configuration | PyPI and the indexes of your own configuration, with no credential; a project that names an index of its own is not looked up at all, except a package its lock says came from PyPI | Every index a workspace file names; credentials; OSV; `--version` of either tool; changes                                       |
| Maven      | Every `pom.xml`, the `-D` lines of `.mvn/maven.config`, your `settings.xml`                   | Maven Central, or the mirror and settings repositories of your own `settings.xml`, with no credential; typed text to `search.maven.org` only                                        | Repositories a POM declares (never asked, trusted or not); credentials; OSV; changes                                            |
| Dart       | `pubspec.yaml`, `pubspec_overrides.yaml`, `pubspec.lock`, `PUB_HOSTED_URL`                    | The default repository only (pub.dev or your `PUB_HOSTED_URL`), with no token; a package whose lock names another repository is not looked up                                       | `pub-tokens.json`; every `hosted:` address that is not the default; repositories' advisories and OSV; `dart --version`; changes |

NuGet is stricter than the rule because it learns its sources only by running `dotnet`, which reads
the workspace's `NuGet.Config`; asking nuget.org alone would send a private feed's package names
there. Dart is stricter because every address other than the default comes from a workspace file.
Python does not look up a project that names its own index (except a package its lock says came from
PyPI), because its names must not go to PyPI instead. When you grant trust, each manager reads again
with the workspace's configuration in force.

## Running programs

- **Only on this disk.** A manager takes only `file:` workspace folders and found files, so it
  reads, writes and runs programs only in folders on this machine's disk. A folder of another
  scheme, which a committed `.code-workspace` can list, is ignored. Virtual workspaces are not
  supported.
- **Nothing before trust, and changes only on a click.** In a trusted workspace:
  - NuGet runs `dotnet` to discover sources when the view loads, when its start-up checks run and
    when a `NuGet.Config` changes, and to add, enable, disable or remove a source. A package change
    edits project files itself and does not run `dotnet`.
  - Composer, Cargo, Go, Python and Dart run their tool's version check once per program, from the
    extension's own storage folder, never a project.
  - Every other run is for a change you clicked: `npm`, `pnpm`, `yarn` or `bun`; `composer`;
    `cargo add`, `remove`, `update` or `generate-lockfile`; `go get`, `go mod edit -droprequire` or
    `go mod download all`; `uv` or `poetry`; `dart pub add`, `remove` or `upgrade` for one package.
  - Maven runs nothing, trusted or not: never `mvn`, `mvnw`, Java or anything under `.mvn/`, because
    a committed `.mvn/jvm.config` runs code before any POM is read.
- **Reading runs no tool.** Cargo, Go, Python, Maven and Dart read their manifests and locks
  themselves, and never run a command that would resolve the project to read it (`cargo metadata`,
  `go list` or `go env`, pip or Python, `mvn`, `dart pub deps` or `outdated`). Go never runs
  `go mod tidy` or `go get -u`. Python never activates or reads a virtual environment.
- **No shell.** A program is started with `execFile` and its arguments. On Windows, the JavaScript
  package managers and Composer are `.cmd` or `.bat` files, so they are started through
  `%SystemRoot%\System32\cmd.exe` by its full path (never a bare name, never your `ComSpec`), as one
  line with every part quoted; a part holding `"`, `%`, `!`, `&`, `|`, `<`, `>`, a line break or
  NUL, or ending in a backslash, is refused. The child's `ComSpec` is set to the same `cmd.exe`.
  Every other tool is started directly. On Windows, a program found by name on the `PATH` must be a
  `.com` or `.exe` for `dotnet`, and an `.exe` for Cargo, Go, uv, Poetry and Dart; a path you set is
  used as written, except that the Python manager refuses a `.cmd` or `.bat` given as `uvPath` or
  `poetryPath`.
- **No current-folder lookup on Windows.** Every program runs with
  `NoDefaultCurrentDirectoryInExePath` set, so `cmd.exe` and a tool that asks Windows to find a
  program do not look in the project's folder first.
- **Data never reads as an option.** Package names, versions and the other values a command is built
  from are checked by pattern in the message and again where the command is built, and none can
  start like an option. Where the tool accepts it, `--` ends the options. Composer's commands pass
  no `--`, so there the patterns alone keep a name from reading as an option. NuGet's `dotnet` has
  no `--`, so a source name or address that starts with a hyphen or holds a line break is refused.
- **The tool's own guards.** Go, Python and Dart read the project again and apply their guards just
  before each step runs; Cargo reads again only before a step that makes a lockfile, and the other
  managers, Composer included, plan from what they last read (Composer reads a repository section
  again only to check a removal). Every manager reads back what a change did, and reports what the
  tool changed beyond what was asked. Specific to each:
  - Cargo runs with `RUSTUP_AUTO_INSTALL=0`, so a workspace's `rust-toolchain.toml` cannot make
    `rustup` download a toolchain. Cargo is not started at all when the nearest `rust-toolchain` or
    `rust-toolchain.toml`, at or above the project's folder (found both as named and from the real
    path), names a path or cannot be read or understood, since rustup's shim would start a program
    from that path. Nor is it started when a project's own `.cargo/config` or `.cargo/config.toml`,
    in the project or any folder above it, names a program by path (`build.rustc`,
    `build.rustc-wrapper`, `build.rustc-workspace-wrapper`, or a credential provider, including the
    program after `cargo:token-from-stdout`), has an `include`, or cannot be read or understood. Nor
    when such a file defines `[registries.<name>]` for a registry your own Cargo configuration names
    (your `config.toml` and what it includes, `credentials.toml`, or a `CARGO_REGISTRIES_<NAME>_*`
    variable; `crates-io` excepted), or sets `http.proxy`, `http.cainfo` or `http.proxy-cainfo`:
    Cargo keys a token by the registry's name, so either would send your token to an address the
    project chose (seen with Cargo 1.97.0). crates.io's own token cannot be redirected this way: a
    replaced or re-pointed crates.io is asked with no token. A project's other `[http]`, `[net]` and
    `[source]` settings still apply to Cargo's requests. Your own `$CARGO_HOME` and `~/.cargo` files
    are never judged; Cargo itself is given `CARGO_HOME` as it is set. A bare name is let through,
    since Cargo looks it up on the filtered `PATH`.
  - Go runs with `GOTOOLCHAIN=local`, so a `go` line cannot make it download another toolchain.
    `go.sum` is created only where none exists.
  - uv is always given `--no-build` and `--no-python-downloads`, `--no-sync` on `add` and `remove`,
    the full path of a Python found on the `PATH` outside the workspace, and an environment folder
    in the extension's storage that is never made. Poetry is always given `--lock` (or is
    `poetry lock`), `--no-interaction` and `--no-plugins`, and told to make its environment, from
    its own Python, only in a new folder of the extension's storage that is removed when the run
    ends, where it clones a git dependency (with none of its own it used its Python's prefix, such
    as `/usr`), to keep none in the project, and to use its own git client
    (`POETRY_SYSTEM_GIT_CLIENT=false`, so a project's `poetry.toml` cannot make it run your `git`).
    The keyring is off for both unless you turn on `useKeyring`. Neither tool is given a `.venv` in
    the project or an interpreter the repository commits. A version-manager shim, or a share or
    mapped drive on your `PATH`, can still reach one: see [Known limits](docs/known-limits.md).
  - pub is passed a hosted dependency back with its own address, so `pub add` cannot move it to the
    default repository, and nothing runs while `PUB_HOSTED_URL` is one pub refuses. A Flutter
    project runs its SDK's cached Dart with `FLUTTER_ROOT` set, never the `flutter` launcher, and a
    Flutter SDK's `bin/dart` launcher is never started.
- **The environment.** Programs get the extension host's environment, except that the `PATH` keeps
  only the entries the [PATH rule](#which-program) allows, and uv and Poetry get only an allow-list
  of variables: the `PATH`, your folders, the locale, proxies, certificate settings, the keyring's
  connection, and the `UV_*` and `POETRY_*` settings the view reads or that set how the tool reaches
  the network. An unrelated secret in your environment (a cloud key, a GitHub or publishing token,
  `SSL_CLIENT_CERT`) is out of their reach. The list and the reason for each entry are in
  [the Python design](docs/architecture/python-manager.md#what-the-environment-holds).
- **The output channel.** What a program prints passes through one filter before it reaches the
  output channel, a notification or the view: each address is reduced to its host, and the value of
  anything written as a token, a password, an `Authorization` header or a `Bearer` value is hidden.
  The rest is as the tool wrote it, since the channel is the only record of what a command did.
  NuGet logs only `dotnet`'s error text, with each address reduced to its host; it does not pass
  through the token filter.

## Which program

- **Settings a workspace cannot set.** `dotnetPath`, `composerPath`, `cargoPath`, `goPath`,
  `uvPath`, `poetryPath`, `dartPath`, the folder `flutterSdkPath`, and JavaScript's `npmPath`,
  `pnpmPath`, `yarnPath` and `bunPath` are `machine` settings. A value is an absolute path or the
  name of a command. A relative path, a quote, a tab, a line break or NUL is refused, and on Windows
  so is a character `cmd.exe` acts on. A path you set is used as written: it is not checked to exist
  or to be outside the workspace, and on Windows only the Python manager refuses a `.cmd` or `.bat`
  given as a path. Which JavaScript package manager runs is still named by the project's
  `packageManager` field, then its lockfile, then `defaultPackageManager`; its setting says only
  where that manager's program is, and when it is empty the manager is looked up by name on the
  `PATH`.
- **The PATH rule.** A command name is looked up only on the absolute entries of the `PATH` outside
  every workspace folder, judged by name and again once links are resolved, and the program is
  started by the full path found. Every manager also gives the program it starts a `PATH` of only
  those entries, and starts nothing when none is left, since an empty `PATH` is read as the
  project's folder. On Windows, an entry with a part ending in a period or a space is dropped,
  because Windows opens it without them.
- **Two limits of the PATH rule.** On Windows, an entry of your own `PATH` that names a workspace
  folder through a network share or a drive mapped to one is judged outside it, because Windows
  reports its real path as the share's. And a program found by name may be a version manager's shim,
  outside the workspace, that reads the project's files to choose what to start. Both are in
  [Known limits](docs/known-limits.md), with what to do.
- A `machine` setting can still be written by a repository's `devcontainer.json`, for the container
  it defines. That container is already the repository's, so nothing is gained by it.

## Credentials

- **What no manager does.** No manager writes, stores or logs a credential, shows an address's user
  name, password, path or query, or puts a credential on a command line it chose. No manager starts
  a credential provider, a credential helper, a keyring or a sign-in itself. A tool it runs for a
  change may: Cargo runs a credential provider the configuration names by a bare name, and sends its
  token only to a registry whose address the project cannot change, and with `useKeyring` on, uv and
  Poetry use the keyring you chose. Every error reaches a notification, the view or the log with
  each address reduced to its host. An address and its credential are kept in private fields of the
  object that uses them, and print as a host or a name. A test for each manager plants a secret in
  every place one can come from and searches every output for it.
- **Every credential the extensions send** is sent only in a trusted workspace, only over https or
  to this machine (`localhost`, `127.0.0.1` or `[::1]` over http), and only to the address it is
  configured for. It comes from your own configuration, with two exceptions once you trust the
  workspace: JavaScript also uses the credentials a workspace `.npmrc` writes, and Composer those of
  the project's `auth.json`. A repository can so give its own credential for a host, but cannot send
  yours anywhere else.

**NuGet** sends none. Its requests carry no credential; a `ClearTextPassword` is never read; an
address with a user name or password in it is never asked; and a feed that answers 401 or 403 is
shown as needing authentication.

**JavaScript** reads `.npmrc` as npm does. A credential goes only to the host and path its entry is
written for, most specific path first. A request that carries one follows a redirect by hand, at
most five times, deciding the credential again for each address; the advisory request follows none.
Unscoped `_authToken` and `_auth` are ignored. `${NAME}` is filled from the environment only in your
own `~/.npmrc`; an entry of a workspace `.npmrc` that has one is skipped and reported.

**Composer** reads your global `auth.json`, the project's `auth.json` (once trusted) and
`COMPOSER_AUTH`, and sends only `http-basic` and `bearer` credentials, each only to the exact host
and port it names, deciding again for every redirect. No credential goes to Packagist. Composer's
home counts only from an absolute `COMPOSER_HOME`, `HOME`, `XDG_CONFIG_HOME` or `APPDATA`. An
address a repository names in its answer (`metadata-url`) is held to where that answer came from.

**Cargo** never takes a token from `credentials.toml`; it reads that file only for registry names
(see the refusal above). It sends a token only for a registry your own configuration declares
(`$CARGO_HOME`, which counts only as an absolute path outside every workspace folder, else
`~/.cargo`), only to that registry's index files, only when its `config.json` says it needs one,
from `CARGO_REGISTRIES_<NAME>_TOKEN` or a `token` in that configuration. A sparse source that
replaces crates.io gets a token only when the replacement is a registry your own configuration
declares. A request with a token follows no redirect. The trust check is where the token is chosen,
so no caller can send one early. A registry is asked only if its index is https (or http to this
machine) with no user name, password, query or fragment; a Git index is not asked.

**Go** reads only your own source configuration: `GOPROXY`, `GOPRIVATE`, `GONOPROXY` and `GOAUTH`
from the environment and your own `go env` file, since a `go.mod` has no directive that sets one. It
sends a credential only when `GOAUTH` is `netrc` (the default; spaces around it are ignored): the
`.netrc` entry for a proxy's host and port, or the user name and password in its `GOPROXY` entry, as
Basic authentication, to that proxy alone, with no redirect followed. Any other `GOAUTH` means no
credential and the `.netrc` is not read. The `.netrc` is the file `NETRC` names, else the one in
your home folder, by an absolute path only; it is not checked to be outside the workspace, so with
your home folder open as the workspace it is still read. Before trust it is read only to know which
proxies have an entry, and nothing of it is sent. A `default` entry is never used, and `GOAUTH`
commands and Git's credential helpers are never run. A module that `GOPRIVATE` or `GONOPROXY` covers
is asked of no proxy.

**Python** asks, for each package, the indexes its project's own tool would ask, by the package's
normalised name only, and never PyPI in place of an index that cannot be asked. It sends a
credential only to an index your own configuration declares: the user name and password in that
index's address in the environment, your `pip.conf` or `uv.toml` (each read only by an absolute
path), or `UV_INDEX_<NAME>_USERNAME` and `_PASSWORD` for an index you declared under that name; as
Basic authentication, with no redirect followed. A user name and password in a workspace file's
address are dropped when it is read. Three settings widen this, each off or empty by default,
`application`-scoped and read only from your user settings:

- `trustedIndexHosts` lists hosts (whole name and port, no wildcard) at which an index a project
  declares is sent what your environment or Poetry's `auth.toml` holds for its name;
- `useNetrc` has lookups use your `.netrc` for an index your own configuration declares, or one a
  project declares at a listed host (a `default` entry is never used);
- `useKeyring` lets uv and Poetry use the keyring your own configuration chooses during a change.
  The extension itself never asks a keyring.

uv and Poetry send a credential stored under an index's name to whatever address the project gives
that name, so for each name a project places on a host you have not listed, the view runs them
without it: Poetry with `POETRY_HTTP_BASIC_<NAME>_PASSWORD` and
`POETRY_CERTIFICATES_<NAME>_CLIENT_CERT` empty, and with its keyring off; uv without
`UV_INDEX_<NAME>_USERNAME` and `_PASSWORD`. The same is done for a repository Poetry would match by
path to an http or https git dependency on another host. Only those name-keyed variables and
passwords are withheld: uv and Poetry still read your `.netrc` and uv's credential store by host,
and follow redirects by their own rules. The project, the dialog and the output say what was
withheld and name `trustedIndexHosts` (the repositories withheld for a git address are named in the
output only). A project is not changed at all when the view cannot know what the tool will send:

- a Poetry project whose `poetry.toml` has `[http-basic]`, `[pypi-token]` or `[certificates]`, or a
  `{` in any key or string, or whose source has a `{` in its address or name (Poetry fills
  `{some.setting}` from your own configuration);
- a Poetry or uv project with a source or index the view cannot read;
- a uv project where `${` is written where uv reads a requirement for it, or that names a
  requirement or source by address, or reaches one by path (uv fills `${NAME}` from your
  environment, also in metadata it fetches by address);
- a uv project for which uv may read a file the view did not count: a `uv.toml`, or another
  `pyproject.toml` with `[tool.uv]`, in its folder or any folder above it, a workspace member the
  view did not read, a file it cannot read, or more files than it reads. This is checked whether or
  not the workspace is trusted, and refuses more than uv itself would read. A `uv.toml` inside the
  workspace that the view found is read for its indexes, and does not stop a change. Such a project,
  and a `pyproject.toml` project that names no tool, is also not looked up, trusted or not; a
  requirements file and a Poetry project are, as pip and Poetry read none of uv's files.

**Maven** asks only Maven Central (`repo.maven.apache.org`, fixed in the code), or the mirror Maven
would choose and the repositories of your active settings profiles, from your own `settings.xml`
files (`~/.m2/`, and `conf/` under `MAVEN_HOME`, or `M2_HOME` when that is not set, only if it is an
absolute path; a settings file `.mvn/maven.config` names is never read). A repository a POM declares
is never asked. A credential goes only to an address your settings declare: the user name and
password in that address, or the `<server>` of the same id. It is sent with the first request, where
Maven sends it only after a 401. **A credential never goes to Maven Central's own hosts**:
`repo.maven.apache.org` and `repo1.maven.org`, in any case, on any port, with or without a final
dot, whatever id or kind your settings give the address. Central never asks for one, so one sent
there could only leak. A password written as it is or as `${env.NAME}` is used; an encrypted one is
never decrypted, and any other `${…}` is not used, since Maven fills it from properties
`.mvn/maven.config` can set. No request follows a redirect.

**Dart** sends a token only from your own `pub-tokens.json` (at pub's place for your platform; a
relative `XDG_CONFIG_HOME` means no file), or the environment variable an entry of that file names;
untrusted, the file is not opened. The file is read by pub's rules, and a token is chosen as pub
chooses it: the address the package is looked up at (its `hosted:` address or, once trusted, the
address its lock records) must equal the entry's, and the request as sent must then pass pub's
prefix test, so a repository cannot reach another entry by naming an address under it in its pubspec
or its lock, in another case or on another port. A `hosted:` address, a lock's address or
`PUB_HOSTED_URL` may be plain http to another machine, as pub allows; it is asked with package names
and no token. The token goes as `Authorization: Bearer` only with a package's listing and its
advisories (never pub.dev's score or name lists, never an `archive_url`), with no redirect followed.
A 401 or 403 is shown as the token not accepted, never as "not found". Token values are removed from
the output channel and from what pub prints. The extension never adds, deletes or rewrites a token
entry.

**Failures before and after trust.** A 401 or 403 is shown as a refusal, never as "not found". A
source asked without the credential its tool would have sent (before trust, or one the view could
not use) is never believed when it says "not found": the lookup fails there, and no later source,
the public registry least of all, is asked for the name.

## Advisories

- **From the registry.** NuGet reads advisories from its feeds, once trusted, as it asks everything.
  JavaScript asks each registry's own advisory service and Composer asks Packagist. Those are the
  registry itself, so they are asked before trust too, under the same rule as any other lookup. Dart
  also asks a repository's own advisories, once trusted.
- **From OSV, once trusted.** Cargo, Go, Python, Maven and Dart ask OSV at `api.osv.dev`, an address
  no setting, workspace or registry can change, by name and version only, in batches of 100, about
  at most 1,000 packages.
- **Only what is known to be public goes to OSV:** Cargo's crates that resolve to crates.io; Go's
  modules that are not private (by `GOPRIVATE` or `GONOPROXY`), replaced or pseudo-versions;
  Python's packages asked of PyPI alone; Maven's artifacts that Central itself lists; and Dart's
  packages that resolve to pub.dev.

## What the extensions write

- **Only these files:** project files and manifests you chose to change; a `.npmrc` at the root of a
  workspace folder; a workspace-root `NuGet.Config` that NuGet creates or has `dotnet` change; a
  Cargo workspace's root `Cargo.toml` (for `[workspace.dependencies]`) and `.cargo/config.toml`
  (when a registry is added or removed); and a `pom.xml`. Everything else a change writes, the tool
  writes: locks and manifests through `npm`, `composer`, `cargo`, `go`, `uv`, `poetry` or `pub`.
- **One writer.** Project files, the `.npmrc`, Cargo's two files and POMs are written by
  `src/family/extension/fileWrites.ts`: only a `file:` location whose folder, with links resolved,
  is inside a workspace folder; never through a symbolic link at the file's name; never over unsaved
  editor changes; through a temporary file beside the file and a rename. A copy of each file is kept
  first, never read through a link, and a failed change puts back every file it wrote, byte for
  byte. A file is read to its bound by the bytes read, not the size it reported. So your own
  `~/.cargo/config.toml`, `~/.npmrc` or a project file outside the workspace is never written
  through a linked folder.
- **Above the opened folder.** A file above the opened folder, such as NuGet's central
  `Directory.Packages.props`, is read and shown but never written: trust covers only the folder you
  opened.
- **Checked results.** NuGet's, Cargo's and Maven's own editors parse each result again and write
  nothing unless it is exactly the change asked for.
- NuGet's `NuGet.Config` is created after a check that no link is at its name, but not by the one
  writer and not exclusively, so a second process on the machine could race it.

## Network requests

- **One transport.** Every request goes through the family's transport over Node's `http` and
  `https` (`src/family/extension/transport.ts`). It refuses an address with a user name or password,
  a protocol other than `http:` and `https:`, and the ports the Fetch standard calls bad. A request
  ends after 30 seconds, redirects and body included, and a body over 32 MB is refused (NuGet's feed
  client: 20 seconds and 32 MB).
- **Redirects.** A request without a credential follows a GET redirect by hand, at most five hops,
  only to https or to this machine (`localhost`, `127.0.0.1` or `[::1]` over http), never to an
  address with a user name or password, with no `authorization` header after the first hop; any
  other method follows none (`src/family/extension/http.ts`). A request with a credential asks for
  the redirect as it is and refuses it (Cargo, Go, Python, Maven, Dart) or decides the credential
  again for the next address (JavaScript, Composer). NuGet's feed client, which sends no credential,
  also follows a redirect that stays on the origin it asked, under the same never-nearer rule.
- **Never nearer.** A redirect never leads nearer than any address before it in the chain: to this
  machine (`127.0.0.0/8`, `::1`, `0.0.0.0`, `::` and `localhost` with the names under it) only from
  this machine, to a private network (10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, 198.18/15,
  fc00::/7, fe80::/10, fec0::/10, 64:ff9b:1::/48) only from one or from this machine, and never back
  once the chain has gone elsewhere. An IPv4 address inside an IPv4-mapped, NAT64 or 6to4 address
  counts where it ends up. An address a registry names in its answer (Composer's `metadata-url`, a
  NuGet service index's resources) is held the same way to where that answer came from.
- **Names.** An address written as an IP or `localhost` is judged before anything is sent. A name is
  judged on every address it resolves to, in the connection's own lookup, so it cannot answer one
  address to a check and another to the connection. A name that connected to this machine counts as
  a private network at most.
- **Proxies.** Behind a proxy that VS Code uses (`http.proxySupport` `on`, `fallback` or `override`
  with a proxy set), the proxy resolves names and only a written address is judged. Under `on` and
  `override`, VS Code's connection pool is shared with other extensions, so a connection another
  extension left open to a name may be reused without a lookup. The family design has
  [each mode](docs/architecture/package-manager-family.md#proxies).

## The webview

- It loads nothing but the extension's own script, style and font files, and a script runs only with
  the render's nonce. `default-src`, `base-uri` and `form-action` are `'none'`; there is no inline
  script and no remote host. NuGet's package icons are fetched by the host and arrive as `data:`
  images the host has checked are PNG, JPEG, GIF, WebP or ICO.
- It builds elements with `createElement`, text nodes and `setAttribute`; there is no `innerHTML`. A
  link is drawn only for an `http:` or `https:` address, and the host opens no address on a
  message's say-so.
- The host validates every message by type and size, then looks up what it names in what it listed:
  a project, a file or a source row, never a path. Package names, versions and sections are checked
  again where a command is built.

## Reading untrusted input

- **Parsers.** XML is read by `fast-xml-parser`, which refuses external entities, limits entity
  expansion and nesting, and rejects an element named `__proto__`. TOML is read by `smol-toml`,
  which gives every table a null prototype and refuses deep nesting. YAML (Dart) is read with at
  most 50 aliases and 100 levels, unique keys, and no merge keys or YAML 1.1 tags. JSON and YAML
  keys become names in maps, never merged into an object.
- **Sizes.** Cargo, Go, Python, Maven and Dart read each manifest and lock only up to a bound,
  counted by the bytes read: a manifest up to 1 or 2 MB and a lock up to 16 MB. Go, Python and Maven
  read at most 1,000 project files and Dart reads 1,000 of them; past 1,000 `Cargo.toml` files,
  Cargo lists no projects. JavaScript does not parse a lockfile over 50 million characters. NuGet,
  Composer and JavaScript read project files, manifests and their configuration files whole, so a
  very large one is slow to read.
- **Time.** Everything the extension parses is read in time that grows with its length: `.npmrc`,
  lockfiles, `dotnet`'s source list, version constraints and glob patterns are scans, not
  backtracking patterns, and pattern matching from a repository is bounded by the product of the
  lengths. An MSBuild property is expanded to at most 1,000 characters and 8 levels; a Maven `${…}`
  to at most 1,000 characters and 32 levels.
- **Maven.** A `pom.xml` or `settings.xml` with a document type declaration is refused before it is
  parsed, and only XML's own references are decoded. A `relativePath`, module or POM that leads out
  of the workspace, through a link or otherwise, is never read.
- **Go.** `go.mod` and `go.work` are read by a scanner that cuts them as Go's own lexer does. A
  `use` that is absolute or leaves the workspace folder is named and never read.
- **Python.** Versions, specifiers, Poetry constraints, requirements and requirements files are read
  by scanners that look at each character once. A `-r`, `-c`, `--find-links` or `file:` path that a
  requirements file names is never opened, and `${VARIABLE}` in a line is never expanded. A file
  with any `-r` or `-c` line, or whose index cannot be read, is not looked up at all, since its
  names must not go to PyPI in place of an index the view does not know.
- **Bounded discovery.** Where a repository's workspace lists could make membership matching run
  without end, the work is charged to a budget. Past it (or, for Cargo, past 1,000 `Cargo.toml`
  files or 200 `members` or `exclude` entries), Cargo and Dart list no projects and Python changes
  no uv project under that root, each with a warning, rather than guess which lock a change writes.

## The extensions themselves

- The shipped dependencies are `fast-xml-parser` (with what it depends on), `semver`, `smol-toml`,
  `yaml` and the codicon font, bundled by Rollup. CI audits them with `npm audit --omit=dev`, and a
  test fails if a bundled package is listed as a development dependency. A VSIX holds the bundle,
  the stylesheet, the font, the icon, the licence, the README and the changelog: no source map,
  test, sandbox project or credential.
- Workflows install with `npm ci --ignore-scripts`, use each action by its commit and have read-only
  tokens by default. No publishing credential is stored, in the repository or in GitHub:
  `publish.yml` publishes by Marketplace Trusted Publishing, trading a GitHub OIDC token for a
  Marketplace credential that lasts 15 minutes, and by Open VSX trusted publishing, trading one for
  an Open VSX token that can publish one extension for minutes. Each registry accepts tokens only
  from this workflow in the `marketplace` environment
  ([Trusted Publishing](CONTRIBUTING.md#trusted-publishing), [Open VSX](CONTRIBUTING.md#open-vsx)).
  No `OVSX_PAT` is set, as ovsx would use it in place of trusted publishing.
- One job may ask for such a token, behind that environment's approval. It builds, tests and decides
  nothing: it publishes what an earlier job built and chose. No job of `publish.yml` restores a
  cache. Every step of that job can ask GitHub for a token, so its steps run only pinned actions, an
  install with no scripts and `scripts/check-vsix.mjs`, which checks before anything is published
  that the publisher, name, version and channel inside every VSIX are what the commit's own
  manifests say. The job that writes the GitHub release has no secret, can ask for no token and runs
  no code from the repository. It runs only after both registries have everything, checks that the
  run is on a tag of the release shape that still names the commit that was built, refuses a draft
  holding any file the run does not publish, attaches the files to the draft and publishes it last,
  so a published release's files are never changed and release immutability can be on. No workflow
  starts from a release event. `src/family/test/workflows.unit.test.ts` checks these rules.
- Secrets are scanned with gitleaks on every push to `main`, on every pull request and before
  publishing.

## What they do not defend against

These are inherent in what the extensions are for. [Known limits](docs/known-limits.md) has the
rest, with what you can do about each.

- **The project's own package manager runs the project's code.** A change in a trusted workspace
  runs `npm`, `pnpm`, `yarn`, `bun` or `composer`, and so whatever the project configures: lifecycle
  scripts, a `packageManager` that Corepack fetches, a `yarnPath`, a `.pnpmfile.cjs`, an `.npmrc`
  `script-shell`, Composer's scripts and plugins. A Cargo change runs with the project's
  configuration, so a credential provider it names by a bare name runs if a command reaches that
  registry, and `net.git-fetch-with-cli` makes Cargo run your `git` with an address it chose. The
  view never runs a change without a click, but does not ask again. Trust the workspace only if you
  would run its scripts.
- **Poetry builds what has no wheel.** To read the metadata of a package that has only a source
  distribution, Poetry runs that package's build backend. A repository chooses its dependencies and
  indexes, so it can make that code its own. The dialog before every Poetry change says so. uv is
  run with `--no-build` and refuses instead.
- **uv and Poetry run with the workspace's configuration.** A project's files can name indexes,
  which then receive the names of its dependencies, and can turn uv's TLS checking off for a host. A
  user name kept for a withheld name is still sent, with an empty password. uv itself may send one
  index's credential to another index on the same host and port that answers 401. uv and Poetry read
  your `.netrc` themselves, whatever the view's settings. With `useKeyring` on, uv starts the
  `keyring` program found on the filtered `PATH`. The view withholds a password Poetry would send to
  a git dependency it can see, but not to one that arrives through another package's metadata.
- **pub's own requests carry your tokens.** A Dart change runs pub, which asks every repository the
  project names with the token you stored for it, follows redirects by its own rules, and deletes a
  stored token on a 401. The dialog before every change says so.
- **pub runs `git` for a git dependency.** If a project declares or locks a `git:` dependency, a
  Dart change makes pub run `git` from the project's folder with your Git configuration, credential
  helpers and SSH keys, to fetch from an address the repository chose. The `git` is found only on
  the `PATH` outside the workspace. The dialog says so, and the change is not refused, since that is
  what `dart pub get` would do.
- **Most tools get your whole environment.** Only uv and Poetry get an allow-list. `dotnet`,
  Composer, npm, pnpm, Yarn, Bun, Cargo, Go and pub get the extension host's environment (with the
  `PATH` filtered), so `COMPOSER_AUTH`, or any other secret in it such as a cloud key, reaches a
  project's scripts and plugins during a change.
- **`dotnet` reads the workspace folder.** NuGet's source discovery runs `dotnet` there, so it reads
  that folder's `global.json` and `NuGet.Config`, and the sources they name are asked when the view
  loads. A source can be a folder or, on Windows, a network share.
- **A repository decides what the view reports.** A lockfile, `node_modules` or a registry says
  which version is installed and what is vulnerable, so either can hide an advisory or invent one. A
  trusted Cargo workspace's `.cargo/audit.toml` can move an advisory out of the count, though the
  crate's details still show it.
- **A repository chooses where lookups go once trusted.** A registry or index address in a trusted
  workspace gets requests for the package names the project uses, with no credential unless your own
  configuration holds one for it. Go's repositories cannot: they choose only which module paths are
  asked of your own proxies. A Maven POM chooses which parent and BOM coordinates are asked, but not
  where.
- **A compromised webview could install.** Install is one click with no second prompt. Script in the
  webview is the only way to drive it, and the content policy, the way elements are built and the
  link rule keep package metadata from running as script. Python and Dart are the exception: every
  change they make is confirmed in a dialog of the host's, because Poetry can build a dependency and
  pub uses your tokens and `git`.
- **The output filter knows common shapes.** A secret that a tool prints as something other than an
  address, a token or password assignment, an `Authorization` header or a `Bearer` value is not
  hidden.
- **The work grows with the repository.** A very large repository is slow to list, and NuGet,
  Composer and JavaScript read a project file whole however large it is. Cargo, Go, Python, Maven
  and Dart look up at most 1,000 packages in the background and name the rest as not looked up, so a
  manifest cannot make the extension send tens of thousands of requests.
- **VS Code itself.** Once you trust a folder, VS Code's own Git and AI features run `git` there,
  outside these extensions.

The Windows-only rules (`cmd.exe`, the current-folder lookup) have unit tests that run on every
platform with the platform passed in, and CI runs the unit suite on Windows as well as on Linux.
