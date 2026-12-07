# Known limits

What the package managers cannot do, or refuse to do, that you might run into. Each limit says what
you see, why it is there, and what you can do about it.

Most of these limits exist because the managers assume the repository you open may be hostile.
[SECURITY.md](../SECURITY.md) describes that model, and each manager's design lists every gap,
including the ones that are only features not built yet:
[NuGet](architecture/nuget-manager.md#limits),
[JavaScript](architecture/javascript-manager.md#limits),
[Composer](architecture/composer-manager.md#limits), [Cargo](architecture/cargo-manager.md#limits),
[Go](architecture/go-manager.md#limits), [Python](architecture/python-manager.md#limits),
[Maven](architecture/maven-manager.md#limits) and [Dart](architecture/dart-manager.md#limits).

## Every manager

### VS Code 1.116 or later is required

- **What you see:** an older VS Code says the extensions are not compatible and does not load them.
- **Why:** every extension's manifest requires VS Code `^1.116.0`.
- **What you can do:** update VS Code.

### Little happens until you trust the folder

- **What you see:** before you trust the workspace, nothing runs and nothing changes. NuGet shows no
  versions at all. The others show what the public registry and your own configured sources tell a
  stranger, so a package from one of your private sources says to trust the folder to look it up.
  Only Composer and JavaScript check advisories before trust, through the registry's own advisory
  service; the others wait for trust.
- **Why:** until you trust the folder, nothing of yours is sent: no credential, and no package name
  to a source that would need one. An advisory database that is not the registry (OSV) is a third
  party, so it is asked only once you trust the folder.
  [Before the workspace is trusted](architecture/package-manager-family.md#before-the-workspace-is-trusted)
  gives the rule and the reason for each part.
- **What you can do:** trust the folder if you would run its code.

### Virtual workspaces are not supported

- **What you see:** the managers do nothing in a virtual workspace, such as a repository opened from
  GitHub without a clone.
- **Why:** they read, write and run programs only on this machine's disk.
- **What you can do:** clone the repository and open it locally, in a container or over SSH.

### Version-manager shims that read the project's files

- **What you see:** the tool that runs is not the version you expected, because a file in the
  project (such as `.tool-versions`, `.python-version` or `rust-toolchain.toml`) chose it.
- **Why:** a program found by name on your `PATH` can be a version manager's shim (`asdf`, `pyenv`,
  rustup's `cargo` and the like). The shim is outside the workspace, so the managers allow it, but
  it reads the project's own files to decide what to start, and could start a program inside the
  repository.
- **What you can do:** point the tool's path setting at the real program, not the shim:
  `dotnetPath`, `composerPath`, `cargoPath`, `goPath`, `uvPath`, `poetryPath`, `dartPath`, or the
  JavaScript manager's `npmPath`, `pnpmPath`, `yarnPath` or `bunPath`. No setting names the Python
  that uv is given: it is always the `python3` or `python` found on your `PATH`, so if that is a
  shim, put the real Python first on your `PATH`.

### Shares and mapped drives on your `PATH` (Windows)

- **What you see:** nothing. But if your own `PATH` names a workspace folder through a network share
  (`\\localhost\C$\…`, `\\127.0.0.1\C$\…`) or a drive mapped to one, the managers treat that entry
  as outside the workspace, so a program the repository puts there could be started when you click a
  change in a trusted workspace.
- **Why:** the managers never start a program from a folder inside the workspace. Windows reports
  the real path of a share, and of a drive mapped to one, as the share's, never as `C:\…`, so the
  check sees two different folders. A `subst` drive is reported as `C:\…` and is caught.
- **What you can do:** name such folders on your `PATH` by their drive letter, or set the tool's
  path setting to the program's absolute path.
- **Also:** a share on your `PATH` that cannot be reached (a VPN that is off, a server that is down)
  makes each tool start wait for Windows' network timeout, because the managers ask where each
  `PATH` folder really is, as finding a program on the `PATH` already does. Take such a share off
  your `PATH`, or set the tool's path setting, while it cannot be reached.

### Opening your home folder hides your tools

- **What you see:** "… was not found on the PATH outside the workspace", saying how many `PATH`
  folders were passed over.
- **Why:** folders inside the workspace are never used to find a program, and your home folder holds
  `~/.cargo/bin`, `~/.local/bin`, `~/go/bin` and the like.
- **What you can do:** open the project's own folder, or set the tool's path setting to the
  program's absolute path.

### Behind a proxy, only written addresses are checked

- **What you see:** nothing.
- **Why:** the managers refuse a redirect that leads from the internet to your machine or your
  private network, judging every address a host name resolves to. When VS Code sends a request
  through a proxy (`http.proxySupport` `on`, `fallback` or `override` with a proxy set), the proxy
  resolves names, so only an address written as an IP or `localhost` can be judged. Under `on` and
  `override`, VS Code's connection pool is shared with other extensions, so a connection another
  extension left open may be reused without the check.
- **What you can do:** if this matters to you, set `http.proxySupport` to `off`, or rely on the
  proxy's own rules for internal addresses.

### VS Code's own Git and AI features

- **What you see:** when you trust a folder, a `git` program the repository commits may start,
  before any package manager does anything.
- **Why:** this is VS Code itself, not these extensions. VS Code's Git and AI features run `git` in
  the project's folder once it is trusted, and on Windows that can find a committed `git.exe`. The
  managers never start a program from the workspace, but cannot stop VS Code doing so.
- **What you can do:** trust only folders you would run code from. Before you trust an unfamiliar
  repository, set `"git.enabled": false` and `"chat.disableAIFeatures": true`.

### The output channel hides common secret shapes only

- **What you see:** a secret a tool prints in an unusual form may appear in the output channel.
- **Why:** the filter reduces every address to its host and hides values written as a token, a
  password, an `Authorization` header or a `Bearer` value. It cannot recognise every secret.
- **What you can do:** check a log before you share it.

### Projects in skipped or excluded folders are not listed

- **What you see:** no project is listed from a `.git`, `node_modules` or `.vscode-test` folder (the
  last holds the copy of VS Code an extension's tests download), from the build and vendor folders
  each manager's guide names, or from a path that your `files.exclude` or `search.exclude` setting
  sets to `true` for that workspace folder.
- **Why:** those folders hold other packages' manifests, which are not your projects, and your
  excludes say what you do not want searched. A pattern that applies only `when` a file beside it
  exists, and a pattern with a comma outside `{…}` or a brace without its pair, is not applied: the
  search takes one pattern, which cannot hold them.
- **Before trust:** the workspace's own `.vscode/settings.json` can set these excludes, so a
  repository can hide its own projects from the view. That only ever lists fewer; it never changes
  what is sent or run for the projects that are listed. The files that make a manager more careful
  are found whatever the excludes say: Python's `uv.toml` (which can name an index that keeps a
  project's names off PyPI) and environments (`pyvenv.cfg`), and Go's `go.work`. A workspace root
  that is hidden while its members are not (a Cargo `[workspace]`, a Maven aggregator) leaves each
  member listed as a project of its own.
- **What you can do:** to list a hidden project, set its pattern to `false` in the workspace's
  settings, or remove it, and Refresh.

### Very large repositories

- **What you see:** past 1,000 project files of one kind, only the first 1,000 by path are read,
  with a warning (NuGet, JavaScript, Composer, Go, Python, Maven and Dart; Cargo lists none, as
  [below](#very-large-cargo-workspaces-list-no-projects)). NuGet's project files and Python's
  `pyproject.toml` and requirements files count together towards one 1,000. Packages past the first
  1,000 are marked as not looked up (Cargo, Go, Python, Maven and Dart), and a very large repository
  is slow to list.
- **Why:** the repository chooses how many dependencies it declares, and each is a request. The cap
  stops a manifest making the extension send tens of thousands of them.
- **What you can do:** open a smaller folder.

### A step under way is not cancelled

- **What you see:** Cancel stops a change of several steps after the current step, not during it.
- **Why:** stopping a package manager part way through can leave a manifest half changed.
- **What you can do:** wait for the step to finish; the message says how many steps were not run.

## NuGet

### A central `Directory.Packages.props` above the opened folder is not changed

- **What you see:** the versions it sets are shown, but a change that would edit it is refused,
  saying the file is not inside a workspace folder.
- **Why:** trust covers only the folder you opened, and that file sets versions for every project
  below it, including ones outside the folder.
- **What you can do:** open the folder that holds the file.

### Feeds that need a sign-in are not browsed or checked

- **What you see:** "… requires authentication, which the package manager does not support yet."
- **Why:** the NuGet manager sends no credential and never runs a credential provider.
- **What you can do:** restore and build still authenticate through NuGet as usual. Check those
  packages with your usual tooling.

## JavaScript

### Install scripts run

- **What you see:** a change runs the project's package manager, which runs what the project
  configures: lifecycle scripts, a Corepack download, a `yarnPath`, a `.pnpmfile.cjs`.
- **Why:** that is how the package manager installs. The view runs nothing without a click in a
  trusted workspace.
- **What you can do:** trust a workspace only if you would run its scripts.

### `${NPM_TOKEN}` in a workspace `.npmrc` is skipped

- **What you see:** a warning naming the entry, and the registry asked without that token.
- **Why:** a repository could otherwise choose which of your environment variables goes to which
  host.
- **What you can do:** put the same line in your own `~/.npmrc`.

## Composer

### Packages behind your own credentialed repository wait for trust

- **What you see:** before trust, a package that would be looked up through a repository in your
  global configuration that has a credential says to trust the workspace to look it up, even a
  public one.
- **Why:** asked without the credential, that repository's "not found" cannot be told from a private
  package it hides from strangers, and passing the name on to Packagist could leak a private name.
- **What you can do:** trust the folder, or give that repository `only` or `exclude` in your global
  configuration so public packages go straight to Packagist.

### Before trust, a project's own repositories are not asked

- **What you see:** before trust, a package that only a repository the project declares serves is
  looked up on Packagist, and not found there.
- **Why:** before trust a project's repositories are ignored, as for every manager. Its package
  names still go to Packagist, the public registry, unless the project switches Packagist off.
- **What you can do:** trust the folder. A project whose private names must not reach Packagist can
  set `"packagist.org": false` in its `repositories`.

## Cargo

### A toolchain file that names a path stops Cargo

- **What you see:** Cargo is not started, and the view says a `rust-toolchain` or
  `rust-toolchain.toml` names a path or cannot be read or understood.
- **When:** the nearest such file, in the project's folder or the first folder above it that holds
  one, names a path: a `path` key, or a path separator or drive letter in a legacy file or a
  channel. The folders are walked up both as named and from their real path, so a link cannot hide
  one. A file of your own above the extension's storage folder that names a path stops the version
  check too. The refusal applies even where your own `RUSTUP_TOOLCHAIN` or a rustup override would
  have won over the file.
- **Why:** the `cargo` on your `PATH` is normally rustup's shim, and a toolchain file that names a
  path would have it start a program from there, which could be one the repository commits.
- **What you can do:** remove the path from the toolchain file, or make the change in a terminal.
  Setting `topMarksCargoPackageManager.cargoPath` does not help: the check runs before every start,
  whichever `cargo` is set.

### A project configuration that names a program by path stops Cargo

- **What you see:** Cargo is not started, and the view names the project's `.cargo/config.toml`.
- **When:** a project's own `.cargo/config` or `.cargo/config.toml`, in the project or a folder
  above it, names `rustc`, a rustc wrapper or a credential provider by path, has an `include`, or
  cannot be read or understood (not TOML, or over 1,000,000 characters). Your own files are never
  judged: `$CARGO_HOME`'s when it is an absolute path outside every workspace folder, and
  `~/.cargo`'s. A program named by a bare name is still started, from your `PATH` outside the
  workspace.
- **Why:** Cargo would start that program, which could be one the repository commits.
- **What you can do:** run Cargo in a terminal instead, name the wrapper or provider in your own
  Cargo configuration, or name it by a bare name found on your `PATH`. Move what an `include` names
  into the file itself.

### A project configuration that redefines your registry or sets a proxy stops Cargo

- **What you see:** Cargo is not started, and the view names the file and the key.
- **When:** a project's own `.cargo/config` or `.cargo/config.toml`, in the project or a folder
  above it, defines `[registries.<name>]` for a registry your own Cargo configuration names (your
  `config.toml` and what it includes, `credentials.toml`, or a `CARGO_REGISTRIES_<NAME>_*` variable;
  `crates-io` excepted), or sets `http.proxy`, `http.cainfo` or `http.proxy-cainfo`.
- **Why:** Cargo keys your token by the registry's name, so it would send the token to the project's
  address, or through its proxy.
- **What you can do:** keep that setting in your own Cargo configuration only, or make the change in
  a terminal.

### Very large Cargo workspaces list no projects

- **What you see:** the Cargo view lists no projects and shows a warning.
- **When:** the folder holds more than 1,000 `Cargo.toml` files, a `[workspace]` has more than 200
  `members` or 200 `exclude` entries, or matching those patterns against the folders would cost more
  than the view's budget.
- **Why:** which workspace a package belongs to decides which `Cargo.lock` a change writes. This
  work runs on the repository's files before trust, so it is bounded, and a partial answer would be
  a guess.
- **What you can do:** open a smaller folder (the workspace you work on), or make the change with
  Cargo in a terminal.

### Tokens only from the environment or your own configuration

- **What you see:** a registry whose token comes only from `credentials.toml` or a credential
  provider says a token is needed.
- **Why:** looking packages up must run nothing, and `credentials.toml` is not read.
- **What you can do:** set `CARGO_REGISTRIES_<NAME>_TOKEN`, or a `token` in your `$CARGO_HOME`
  configuration.

## Go

### Private modules and the advisory database

- **What you see:** once you trust the folder, a module that only your company's proxy serves is
  sent, by path and version, to the advisory database at `api.osv.dev`.
- **Why:** the view follows Go's own rule: a module path is private only when `GOPRIVATE` or
  `GONOPROXY` covers it.
- **What you can do:** set `GOPRIVATE` for your private module paths.

### `GOAUTH` programs and Git credentials are not used

- **What you see:** a proxy that needs a credential from a `GOAUTH` command or from Git fails its
  lookups, where Go itself would succeed.
- **Why:** the extension never runs a credential helper.
- **What you can do:** put a `machine` line for the proxy in your `.netrc`, keep `GOAUTH=netrc`, and
  trust the workspace.

## Python

### Some Poetry projects are not changed

- **What you see:** a Poetry project's details say its `poetry.toml` sets `[virtualenvs.options]`,
  or that its name is not a plain package name, and nothing is changed.
- **Why:** a change lets Poetry make a throwaway environment in the extension's own storage. Poetry
  passes every `virtualenvs.options` key to virtualenv, which could start or load something the
  repository holds, and names the environment after the project.
- **What you can do:** move the options to your own Poetry configuration, rename the project to a
  plain package name, or run Poetry yourself in a terminal if you trust the project.

### uv workspaces the view cannot fully read are not changed

- **What you see:** the project's details say uv may read a file the view did not count, or that its
  workspace lists its members in a way the view cannot follow. Install, Update, Uninstall and Create
  uv.lock are refused, trusted or not, and a uv project's or a tool-less `pyproject.toml` project's
  packages are not looked up.
- **When:** uv could read a file the view did not: a `uv.toml`, or a `pyproject.toml` with
  `[tool.uv]`, in a folder above the project, up to the root of the disk; a member in a skipped or
  hidden folder, unreadable, or with no `[project]` table; a `members` list with `?`, `[…]`, an
  absolute path or more than 200 entries.
- **Why:** before each change the view decides which of your credentials to hold back from uv, by
  reading the files uv reads. If it cannot read them all, it cannot know what uv will send where.
  The check is deliberately wider than uv's own discovery, so it sometimes refuses a workspace uv
  itself would accept.
- **What you can do:** follow the advice in the reason (open the folder that holds the file, move a
  stray `uv.toml`, give the member a `[project]` table), or make the change with uv in a terminal.

### Very large uv workspaces are refused

- **What you see:** the same refusal, saying the workspace holds more than 1,000 `pyproject.toml` or
  `uv.toml` files, or would cost more to match than the view allows.
- **Why:** this reading runs on the repository's files before trust, so it is bounded: at most 1,000
  files, 100,000 folder entries and 100 million characters of matching each refresh. Past those, the
  view cannot tell which files uv reads, so it changes nothing.
- **What you can do:** open the project's own folder, or a smaller part of the repository, or make
  the change in a terminal.

### uv uses the Python on your `PATH`

- **What you see:** uv refuses a change because the Python does not meet the project's
  `requires-python`, or the view says no `python3` or `python` was found on the `PATH` outside the
  workspace.
- **Why:** uv is given the first `python3` or `python` on your `PATH` outside the workspace (on
  Windows, `python.exe`), and Python downloads are off. That way uv never starts an interpreter the
  project keeps in `.venv` or names in `.python-version`.
- **What you can do:** put a Python that meets `requires-python` first on your `PATH`, outside the
  workspace, or make the change in a terminal. A Python that only uv installed is not used unless it
  is on your `PATH`.

### Poetry uses its own Python

- **What you see:** usually nothing. If the Python Poetry runs on does not fit the project's
  `requires-python`, Poetry looks for another installed Python (on your `PATH` outside the
  workspace, and your own installs, never the project's folder) and locks with it, or says none
  fits.
- **Why:** Poetry is told to use its own interpreter rather than look `python` up by name, which on
  Windows could search the project's folder first.
- **What you can do:** install a Python that fits, outside the project, or make the change in a
  terminal.

### Poetry builds packages that have no wheel

- **What you see:** the dialog before every Poetry change says so.
- **Why:** to read the metadata of a package that has only a source distribution, Poetry runs that
  package's build code, and has no switch to stop it. uv is run with `--no-build`, so it refuses
  such a package instead.
- **What you can do:** change a Poetry project from the view only in a workspace where you would run
  `poetry lock`. For uv, pick a version that has a wheel, or make the change in a terminal.

### A uv project with `${…}` or a requirement by address is not changed

- **What you see:** the project says why nothing is changed.
- **Why:** uv fills `${NAME}` from your environment (any variable, tokens included) into a
  requirement's address, including in the metadata of a package it fetches by address, which the
  view cannot read first.
- **What you can do:** lock the project in a terminal if you trust every address it reaches.

### A private index on a host you have not listed fails from the view

- **What you see:** the project, the dialog and the output say a credential was withheld and name
  `trustedIndexHosts`.
- **Why:** uv and Poetry look a credential up by an index's name and send it to whatever address the
  project gives that name. So for an index a project declares, the view holds that credential back
  unless you have listed its host.
- **What you can do:** add the host to `topMarksPythonPackageManager.trustedIndexHosts` in your user
  settings. For a credential kept only in a keyring, also turn on `useKeyring`.

### A requirements file that uses `-r` or `-c` is not looked up

- **What you see:** the file's packages are listed but marked as not looked up.
- **Why:** the view does not follow `-r` or `-c` into another file, so it cannot know whether that
  file sets a private index. Asking PyPI instead could send private package names to the public.
- **What you can do:** nothing is needed; the file is still listed. To have it looked up, put the
  packages and any `--index-url` in the file itself.

### A Python project whose uv configuration this view cannot see is not looked up

- **What you see:** the project is listed, but its packages are marked as not looked up, trusted or
  not.
- **When:** uv reads a `uv.toml` for the project (beside it, at its workspace root or in a folder
  above), or, for a `pyproject.toml` project that is not Poetry's, may read a file the view did not
  count: a `uv.toml` or a `pyproject.toml` with `[tool.uv]` above the folder you opened, in a folder
  the view skips, or one it could not read.
- **Why:** such a file can name an index of its own. The view does not read it, and asking PyPI
  instead could send private package names there.
- **What you can do:** put the indexes in the project's `[tool.uv]` and remove the stray file, or
  put them in your own `uv.toml`. If the file is above the folder you opened, open the folder that
  holds it.

### A plain project under a uv project's `pyproject.toml` is not looked up

- **What you see:** a `pyproject.toml` project with no tool is listed, but its packages are marked
  as not looked up, trusted or not.
- **When:** a folder above it holds a `pyproject.toml` with `[tool.uv]` that does not take it as a
  member.
- **Why:** uv would read that file for it, and the file can name an index of its own.
- **What you can do:** make it a member of that workspace, or move it out from under that folder.

### A requirements file is looked up as pip would look it up

- **What you see:** a requirements file's packages are asked of PyPI or your pip indexes.
- **When:** you install it with `uv pip install -r` and keep the index only in a `uv.toml`.
- **Why:** uv reads that `uv.toml`, but the view does not use it for a requirements file, so the
  names are asked of PyPI or your pip indexes.
- **What you can do:** put `--index-url` in the requirements file instead.

### A uv member named with a space or a non-ASCII letter is refused

- **What you see:** a uv workspace whose `members` names a member's folder outright, and that
  folder's name holds a space or a letter outside ASCII (`packages/my pkg`), is refused as one the
  view cannot follow.
- **Why:** the view compares the name as written with the folder's encoded location, so the two do
  not match, and it refuses rather than guess.
- **What you can do:** name the members with a glob (`packages/*`), or make the change in a
  terminal.

### A Poetry git dependency over SSH that needs your agent fails

- **What you see:** a Poetry change fails for a git dependency fetched over SSH with a key in your
  SSH agent.
- **Why:** Poetry is run without `SSH_AUTH_SOCK` and the `GIT_*` variables, which are not on its
  environment allow-list.
- **What you can do:** make the change in a terminal.

### On Windows, a uv or Poetry that is a `.cmd` or `.bat` file is refused

- **What you see:** the view says the tool it found cannot be started.
- **Why:** a batch file can only be started through `cmd.exe`, so the view starts only a `.exe`.
- **What you can do:** install the tool as a `.exe` (the standalone installers and `pipx` do), or
  set `uvPath` or `poetryPath` to one.

### Your own Poetry plugins are not loaded for a change

- **Why:** Poetry is run with `--no-plugins`, the only way to keep out a plugin a repository
  commits.
- **What you can do:** make a change that needs one of your plugins in a terminal.

### Settings kept only in environment variables may not apply

- **What you see:** a uv or Poetry setting you keep only in an environment variable (such as
  `UV_EXCLUDE_NEWER` or `SSL_CLIENT_CERT`) has no effect on a change made from the view.
- **Why:** uv and Poetry get only the environment variables they need (the `PATH`, your folders, the
  locale, proxies, certificate settings, the keyring's connection and the settings that change how
  they reach the network), so an unrelated secret in your environment is out of their reach.
- **What you can do:** put the setting in your own `uv.toml` or Poetry configuration.

### uv may send an index's credential to another index on the same host

- **What you see:** nothing.
- **Why:** this is uv's own behaviour: an index on the same host and port that answers 401 may be
  sent another index's credential.
- **What you can do:** keep indexes that need different credentials on different hosts.

## Maven

### Transitive dependencies are not listed or checked

- **What you see:** only direct and managed dependencies, and a note that transitive ones are not
  checked.
- **Why:** only Maven's resolver knows them, and running Maven runs the project's build extensions
  and plugins.
- **What you can do:** run `mvn dependency:tree` or a dedicated scanner in a workspace you trust.

### No credential is sent to Maven Central

- **What you see:** where your settings give a credential to `repo.maven.apache.org` or
  `repo1.maven.org` (or to a `<server>` with the id `central`), the Sources tab says it is never
  sent to Maven Central.
- **Why:** Central never asks for a credential, so Maven itself never sends one there, and one sent
  could only leak. Central's hosts are a fixed list that no setting or POM can change. See the
  [Maven design](architecture/maven-manager.md).
- **What you can do:** nothing is needed: Central's artifacts need no credential.

### No advisories for artifacts found through your own mirror

- **What you see:** "not sent to the advisory database" on those rows.
- **Why:** a mirror also serves internal artifacts, so a name found there is not known to be public.
  Only names Central itself lists are sent.
- **What you can do:** check those artifacts with your repository manager's own scanner.

### Encrypted passwords are not used

- **What you see:** the Sources row says the password cannot be used here.
- **Why:** the view never decrypts a password.
- **What you can do:** keep the password in an environment variable and write
  `<password>${env.NAME}</password>`, which Maven reads too.

## Dart

### Dart with only Flutter installed needs Flutter's cache

- **What you see:** "The Flutter SDK at … has no Dart in its cache yet: run `flutter` once in a
  terminal, then Refresh." On Windows, a Dart project (not a Flutter one) may say Dart was not
  found.
- **Why:** Flutter's `bin/dart` and `flutter` are launchers that can download an SDK and run pub and
  `git` before Dart starts, so the view never runs them. It runs the Dart in Flutter's cache
  instead. On Windows only `dart.exe` is looked for, and Flutter's `bin` holds `dart.bat`.
- **What you can do:** run `flutter` once in a terminal, then Refresh. For a Dart project on
  Windows, install the Dart SDK or set `topMarksDartPackageManager.dartPath` to the `dart.exe` in
  Flutter's cache (`bin\cache\dart-sdk\bin\dart.exe`).

### pub runs `git` for a git dependency

- **What you see:** the dialog before a change says pub will run `git` with your Git configuration,
  credentials and SSH keys. The change is not refused.
- **Why:** pub needs `git` to resolve a git dependency, exactly as `dart pub get` would. The `git`
  it runs is found only on your `PATH` outside the workspace.
- **What you can do:** if you do not trust a git dependency's address, do not run the change.

### A package its lock resolved from another repository is not looked up before trust

- **What you see:** in a workspace you have not trusted, the package is marked as not looked up
  until you trust the workspace.
- **When:** `pubspec.lock` says the package came from a repository that is neither pub.dev nor your
  `PUB_HOSTED_URL`.
- **Why:** the repository is the project's choice, and the package's name may be private, so it is
  not sent there, nor to the default repository instead.
- **What you can do:** trust the workspace.

### Very large Dart workspaces

- **What you see:** past 1,000 `pubspec.yaml` files, or 1,000 entries in a workspace list, 1,000 are
  read, with a warning; which 1,000 files is whatever VS Code's file search returns, in no set
  order. A workspace member whose root was not read shows as a lone project: changes are still
  offered, and pub finds the real root on disk itself. If matching workspaces to packages would cost
  more than the view's budget, the view lists no projects and shows a warning.
- **Why:** the work runs on the repository's files before trust, so it is bounded. Past the matching
  budget the view cannot tell which workspace a package belongs to, so it lists none rather than
  guess.
- **What you can do:** open a smaller folder, or change packages in a terminal.

### A removed token is still sent until Refresh

- **What you see:** after `dart pub token remove`, the view still sends the old token, only to the
  address it was stored for, until you refresh.
- **Why:** the token file is read at each refresh and before each change.
- **What you can do:** select Refresh after you change your tokens.
