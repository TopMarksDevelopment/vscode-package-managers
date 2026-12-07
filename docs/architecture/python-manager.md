# Python manager design

The Python manager (`extensions/python-package-manager`) lists, checks and changes the direct
dependencies that `pyproject.toml` and requirements files declare. It changes a project only through
the project's own tool, uv or Poetry, and never runs pip or Python itself. How to use it is in
[its README](../../extensions/python-package-manager/README.md); what every manager shares (the
view, the HTTP client, the `PATH` rule, the before-trust rule) is in
[the family design](package-manager-family.md).

How uv and Poetry behave, as described here, was checked against uv 0.11.32 and Poetry 2.4.3. That
is why older versions are refused for changes (uv before 0.5, Poetry before 2.0): the options and
files the manager depends on were not checked on them.

## What it does

| Tab         | What it shows                                                                           |
| ----------- | --------------------------------------------------------------------------------------- |
| Browse      | One package, looked up by its exact name: no Python index has a search API              |
| Installed   | Declared dependencies, grouped by package across projects, with the locked version      |
| Vulnerable  | OSV advisories for the locked or pinned versions; packages that were not checked        |
| Updates     | Newer versions, within the requirement or past a pin, with **Update all** for the first |
| Consolidate | Packages whose versions differ across projects, brought to the highest                  |
| Sources     | PyPI and every index each tool is configured with, read-only                            |

Manifests and locks are text, read by the extension with bounded readers, so reading needs neither
Python nor a tool, and nothing runs to read a project, trusted or not.

- **Names** are compared normalised (PEP 503: lower case, runs of `-`, `_` and `.` as one `-`), so
  `Alpha_Pkg` and `alpha-pkg` are one package.
- **Versions** are PEP 440, read and ordered by the manager's own parser (`versions.ts`,
  `specifiers.ts`), tested against what `packaging` answers for the same text. Poetry's own
  constraints (`^`, `~`, `||`, wildcards) have a reader of their own (`poetryConstraints.ts`),
  tested against `poetry-core`.
- **The baseline** of a dependency is the version its lock records for that project and table. A
  requirements file has no lock, so its baseline is an exact pin (`==1.2.3` or `===`), and a range
  has none. **What is installed in an environment is never read.**
- **Updates** are _within the requirement_ (the lock can move) or _past it_ (the requirement must
  change). The candidate is the highest valid version that is not yanked and, unless **Include
  prerelease** is on or the baseline is one, not a pre-release. A version whose `requires-python`
  starts above the project's is not offered, and nor, for a uv project, is a version with no wheel
  (uv is run with `--no-build`). **Update all** moves locks only.
- **Consolidate** is by locked version, not by requirement: Python projects in one repository rarely
  share a lock, and what goes wrong is one package at different versions. Each lower project gets
  the Update the view would offer it; a project that cannot reach the target is held, with the
  reason.

## Finding projects

There are two kinds of project:

- **A `pyproject.toml`** with a `[project]` or a `[tool.poetry]` table. A `pyproject.toml` with
  neither (one that only configures a linter) is not a project.
- **A requirements file**: `requirements.txt`, `requirements-*.txt`, `requirements_*.txt`,
  `*-requirements.txt`, `*_requirements.txt`, and any `.txt` file directly in a folder named
  `requirements`. Each file is a project of its own.

Neither is looked for in `.git`, `node_modules`, `.venv`, `venv`, `.tox`, `.nox`, `__pypackages__`,
`site-packages`, `dist`, `build` or `.eggs`, nor in **any folder that holds a `pyvenv.cfg`**, which
is an environment whatever it is called. At most 1,000 `pyproject.toml` and requirements files are
read, the two kinds together and the first by path (the family's `projectCap.ts` says why), and only
files on this disk (`file:` workspace folders).

**A uv workspace** is a `pyproject.toml` with `[tool.uv.workspace]`. Its members are the folders its
`members` patterns name, less those its `exclude` names, and the root is a member too; they share
the root's `uv.lock`. Matching the patterns is charged to a budget (100 million characters, a
pattern's length times a folder's), and past it every uv project under a root is given no tool, with
the reason, rather than read with half its membership.

**Which tool a project uses** is decided from what the repository shows, because uv does not refuse
a Poetry project (it writes a `uv.lock` for an empty project):

1. A `uv.lock` beside the `pyproject.toml`, or at its uv workspace's root: uv. A `poetry.lock`
   beside it: Poetry. Both: refused.
2. No lock: a `[tool.uv]` table, membership of a uv workspace, or the `uv_build` backend says uv; a
   `[tool.poetry]` table or the `poetry.core` backend says Poetry. Signs of both, or of neither:
   refused.
3. A requirements file: no tool. pip has no command that edits one, and the manager never edits a
   manifest itself, so a requirements file is listed and checked, never changed.

## Before the workspace is trusted

Nothing runs, not even `uv --version`. Reading is the same as when trusted; what changes is what is
asked of the network:

| Reads                                                                             | Asks                                                     | Does not ask or send                                                               |
| --------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `pyproject.toml`, requirements files, `uv.lock`, `poetry.lock`                    | PyPI, and the indexes the user's own configuration names | Any index a workspace file or lock names; OSV; any credential, even the user's own |
| The user's `pip.conf` and `uv.toml` and the environment, for which indexes to ask |                                                          |                                                                                    |

**A project that names indexes of its own is not looked up at all until the workspace is trusted**,
except a package whose lock entry says it came from PyPI. With the project's own indexes ignored,
its names would go to PyPI, and the names a project keeps on a private index are exactly the ones
that must not be sent there. That is stricter than
[the family rule](package-manager-family.md#before-the-workspace-is-trusted), which would allow
PyPI. An index of the user's own that would be sent a credential once trusted is asked without it,
and its "not found" ends the lookup: no later index is asked for the name.

## Sources and credentials

### Where a package is looked up

Each tool has its own configuration, and none reads another's:

| Tool   | The user's own                                                                                    | The workspace's                                                                       |
| ------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| pip    | `PIP_INDEX_URL`, `PIP_EXTRA_INDEX_URL`, `PIP_CONFIG_FILE`, the user's `pip.conf`, `/etc/pip.conf` | `--index-url`, `--extra-index-url` in the requirements file                           |
| uv     | `UV_DEFAULT_INDEX`, `UV_INDEX`, `UV_INDEX_URL`, `UV_EXTRA_INDEX_URL`, the user's `uv.toml`        | `[[tool.uv.index]]` and `[tool.uv.sources]`; a workspace `uv.toml`, which is not read |
| Poetry | Nothing: every Poetry source is declared in the project                                           | `[[tool.poetry.source]]`, and a dependency's `source = "name"`                        |

A requirements file is looked up as pip would look it up. If you install it with `uv pip install -r`
and keep the index only in a `uv.toml`, uv reads that file, but the view does not use it for a
requirements file, so the names are asked of PyPI or your pip indexes. Put `--index-url` in the
requirements file instead.

Each dependency is asked of the indexes its tool would ask, in the tool's order: for uv, the index
`[tool.uv.sources]` pins it to, else each index in turn until one has it; for Poetry, the source it
names, else the primary sources together, then the supplemental ones; for pip, every index together,
merged. A lock that names where a version came from (`uv.lock` always, `poetry.lock` when it is not
PyPI) is believed first. An index is asked through the Simple API (`GET <index>/<name>/`), in its
JSON form or, from an index that has only that, its HTML form, read by a bounded scanner. A 404 is a
package the index does not have; any other failure fails the lookup. **An index that fails is never
followed by a later one**: PyPI is never asked for a name a private index could not answer for.

**A package is not looked up at all**, and says why, when asking would send its name somewhere its
tool would not:

- one of its indexes is not https (or http to this machine), holds a query, or is a folder or a
  `file:` address (a flat index, `--find-links`);
- it is pinned to an index nothing the view reads declares;
- uv reads a workspace `uv.toml` for its project: beside it or its root, which replaces `[tool.uv]`,
  or in a folder above. It is not read, and the files counted are the same ones the withholding of
  credentials counts (`settingsFolders` in `projects.ts`);
- uv may read a file for a `pyproject.toml` project that discovery did not count(a `uv.toml` or a
  `pyproject.toml` with `[tool.uv]` above the opened folder, in a skipped folder, or one it could
  not read), trusted or not, as what that file says is not known. This holds for a uv project and
  for one with no tool, which uv would treat the same if run there; not for a Poetry project or a
  requirements file, as Poetry and pip read none of uv's files;
- pip is told `--no-index`, or a uv project's `[tool.uv]` says `no-index`;
- its requirements file's index cannot be known (below).

Two lock entries are asked of PyPI all the same. A `uv.lock` entry whose registry is PyPI itself is
asked there even under a `uv.toml` or a file discovery did not count, and a `poetry.lock` entry with
no `source` is asked there before trust even in a project that names sources of its own. The lock
says the name is public; a repository that writes either falsely can only have PyPI asked for a name
it chose to put in its own lock.

**A requirements file whose index cannot be known is not looked up at all**, trusted or not. That is
a file with a `-r` or `-c` line, an index option that holds `${…}`, an index option written in a
form pip reads and the reader does not (a long option cut short, `-i` with its value joined), or an
index option with no address. Every option on a line is read, not only the first.

The user's own `pip.conf`, `uv.toml`, `.netrc` and Poetry configuration are read only by an absolute
path. A relative `PIP_CONFIG_FILE`, `UV_CONFIG_FILE`, `XDG_CONFIG_HOME`, `NETRC` or
`POETRY_CONFIG_DIR` would be resolved in whichever folder VS Code runs in, which is the repository's
after `code .`, so none is used.

PyPI's details (summary, licence, links) come from `https://pypi.org/pypi/<name>/json`, only for a
package that is asked of PyPI alone. A link is drawn only if it is `http` or `https` and names no
user. At most 1,000 packages are looked up in the background, ten requests at a time; the rest are
named as not looked up.

The **Sources** tab lists PyPI and each index: its name when it is plainly a name, the tool, its
host (never its address), where it is declared, which projects ask it, whether lookups ask it and
why not, and whether a credential is sent.

### Credentials

1. **The extension never runs a credential helper or a keyring** to look something up.
2. **A credential comes only from the user's own configuration**: the user name and password written
   into an index's address in the environment, the user's `pip.conf` or `uv.toml`, and
   `UV_INDEX_<NAME>_USERNAME` with `_PASSWORD` for an index the user declared under that name; and,
   when a setting below asks, the user's `.netrc` and Poetry's own `auth.toml` and
   `POETRY_HTTP_BASIC_<NAME>_*`. A user name or password written in a workspace file's address is
   dropped when it is read.
3. **It goes only to an index the user's own configuration declares**, or to one a project's file
   declares at a host the user listed in `trustedIndexHosts`. uv and Poetry both pair a name-keyed
   credential with whatever address a project gives that name, so a name alone is never enough.
   Poetry has no place of the user's own to declare an index, so by default no Poetry source is sent
   a credential.
4. **How**: as Basic authentication, to that index's Simple pages, over https or http to this
   machine, in a trusted workspace only. A request with a credential follows no redirect; the
   redirect is a failure that does not say where it pointed.
5. **Where the tool would authenticate and the view does not**, the index's "not found" is not taken
   for an answer: some private indexes say 404 to a stranger. The lookup fails there, and no later
   index is asked. The view knows this when a workspace address held a credential, when the user's
   environment holds one for the index's name, when a `.netrc` or `auth.toml` it was asked to read
   holds one, or when the workspace is not trusted.
6. **Nothing secret is shown.** An index's address and credential live in private fields of the
   object that asks it (`IndexBook` in `indexes.ts`); only its host is ever shown, logged or thrown.
   A value that cannot be one header value is not sent. `NamedCredentials` and `Netrc` print and
   serialise as nothing.
7. **Never read**: `PIP_KEYRING_PROVIDER`, a `pip.conf` `cert`, `client-cert` or `trusted-host`, a
   `default` entry of a `.netrc`, and Poetry's `pypi-token` entries, which are for publishing.

### The settings that widen it

| Setting             | Default | What it does                                                                                                               |
| ------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `trustedIndexHosts` | `[]`    | Hosts a credential of the user's may be sent to when a project's own file declares the index                               |
| `useNetrc`          | `false` | Lookups read the user's `.netrc` and send an entry to an index at its host                                                 |
| `useKeyring`        | `false` | uv and Poetry are run with the keyring the user's own configuration chooses; otherwise both are off. Lookups never use one |

**Only the user's own settings set them.** They are `application`-scoped and read through
`inspect().globalValue` alone (`ownSettings.ts`), so a workspace, a folder and a remote machine's
settings cannot set them. `application` rather than `machine` is deliberate: a repository's
`devcontainer.json` writes a remote machine's settings, and a workspace file must not be able to
list its own host. The path settings, `uvPath` and `poetryPath`, are `machine`-scoped, as a path is
a fact about one machine.

**`trustedIndexHosts` is matched exactly** (`TrustedHosts`): the whole host name, any case, and the
port (none means 443, or 80 for http to this machine); at most 100 entries. There is no wildcard,
because `*.example.com` is also every name anyone can register under it, and a suffix match is the
usual way such a list is beaten. An entry that is not a host is not used, and the view says how many
there are without repeating any, since a mistyped entry can hold a password. For an index a
project's file declares at a listed host, lookups send what the environment holds for its name, what
Poetry's `auth.toml` holds for it, or, with `useNetrc` on, the `.netrc` entry for the host.

**`useNetrc`** reads `NETRC`, else `.netrc` or `_netrc` in the home folder, through the family's
reader. An entry is matched by host without the port, as Python's tools match. It goes to an index
the user's own configuration declares, and to a workspace-declared one only at a listed host: the
file chooses the address, so the list governs `.netrc` too.

**`useKeyring`**: uv is given `--keyring-provider` with the user's own choice
(`UV_KEYRING_PROVIDER`, else `keyring-provider` in the user's `uv.toml`, else `disabled`; anything
but `subprocess` is `disabled`). Poetry is given `POETRY_KEYRING_ENABLED` with the user's own choice
(that variable, true only as `true` or `1`, else `keyring.enabled` in Poetry's own `config.toml`,
else on). Both are always passed, so a keyring setting in a project's own files is never in force.
**Poetry's keyring stays off** for a project that names a source, in `pyproject.toml` or as a
`[repositories.<name>]` in its `poetry.toml`, whose host is not listed, since Poetry looks a
password up by a source's name and sends it to the address the project gives that name. It also
stays off for a project whose `pyproject.toml` or `poetry.lock` names a git repository over http or
https, since Poetry sends a git address the password of any repository whose address has the same
path, whatever its host.

### What uv and Poetry are run without

A change runs the real tool, which reads its own credentials by name. So the view withholds those a
project's files could redirect, whatever the settings say:

- **Poetry** is run with `POETRY_HTTP_BASIC_<NAME>_PASSWORD` and
  `POETRY_CERTIFICATES_<NAME>_CLIENT_CERT` set empty for each name that the project's
  `[[tool.poetry.source]]` or `poetry.toml` places on a host not in `trustedIndexHosts`, and for
  each repository the view finds at the path of an http(s) git address on another host. Poetry reads
  an empty value as none and asks neither `auth.toml` nor its keyring, so the password the user
  keeps for that name does not go to the project's address. For a name with a `.`, the spelling an
  older Poetry 2 read is set empty too. The user name is still sent, with an empty password.
- **uv** is run without `UV_INDEX_<NAME>_USERNAME` and `UV_INDEX_<NAME>_PASSWORD` for each index
  name the project's `[[tool.uv.index]]` (its own or its workspace root's), or a `uv.toml` beside it
  or above it, places on a host not in `trustedIndexHosts`. Removed, not emptied: uv sends `:` for
  an empty pair.

The project's details, the dialog before a change and the output say which names are withheld and
name the setting; the repositories withheld for a git address are named in the output only
(`changeRun.ts`, `withheldFor`). **The price** is that a private source of the user's own on an
unlisted host fails from the view until its host is listed.

## Running uv and Poetry

### Which program

The program is `topMarksPythonPackageManager.uvPath` or `poetryPath` (machine-scoped), else `uv` or
`poetry` on the `PATH`, found by the family's `locateExecutable` on absolute entries outside every
workspace folder and started by its full path. A path in a setting is used as written, not checked
to lie outside the workspace. On Windows only a `.exe` is started from the `PATH`, and a `.cmd` or
`.bat` named in a setting is refused, since it would need `cmd.exe`. A tool is looked for only when
a project uses it, and `--version` is run once per executable, from the extension's own storage, in
a trusted workspace only. A missing or too old tool blocks only the projects that need it.

### The environment boundary

The manager is about what a project declares, so it never activates, chooses or reads a virtual
environment, never installs, and never runs a project's own code. The one environment made is
Poetry's own, for a single run, in a folder of the extension's (below). Left to their defaults, the
tools do several of those things, so every run is given flags and variables that each tool reads
before a project's own configuration:

| What the tool would do by default                                                                          | What the manager gives it                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| uv `add` and `remove` create `.venv`, install into it and build the project                                | `--no-sync`                                                                                                                                           |
| uv runs the build backend of an sdist, or of the project when its dependencies are `dynamic`               | `--no-build` on every command: uv refuses instead                                                                                                     |
| uv downloads a Python that a `.python-version` or `requires-python` asks for                               | `--no-python-downloads` and `UV_PYTHON_DOWNLOADS=never`                                                                                               |
| uv starts the `python` of the project's `.venv`, or one a `.python-version` names by path                  | `UV_PROJECT_ENVIRONMENT` set to a folder that is never made, and `--python` with the full path of the `python3` or `python` on the filtered `PATH`    |
| A project's `keyring-provider` makes uv start the `keyring` program                                        | `--keyring-provider` and `UV_KEYRING_PROVIDER`: `disabled`, unless `useKeyring` passes the user's own choice                                          |
| Poetry creates a virtual environment in its cache, or `.venv` in the project                               | `POETRY_VIRTUALENVS_IN_PROJECT=false`, and `POETRY_VIRTUALENVS_PATH` in a new folder of the run's own (below)                                         |
| Poetry clones a git dependency into its environment's `src`: with none made, its own Python's prefix       | `POETRY_VIRTUALENVS_CREATE=true` for a project's run, in that folder; a project that sets `virtualenvs.options` is refused                            |
| Poetry starts a Python from folders a project's `poetry.toml` names                                        | `POETRY_PYTHON_INSTALLATION_DIR` set to a folder that is never made, and `POETRY_VIRTUALENVS_PATH` to one never made (version probe) or the run's own |
| Poetry looks `python` up by name (on Windows under Python 3.10 or 3.11, could be the current folder first) | `POETRY_VIRTUALENVS_USE_POETRY_PYTHON=true`: Poetry uses its own interpreter                                                                          |
| Poetry `add` and `remove` install                                                                          | `--lock` on `add`, `remove` and `update`                                                                                                              |
| Poetry loads plugins, including any a repository commits under `.poetry/plugins/`                          | `--no-plugins` on every command                                                                                                                       |
| A project's `poetry.toml` makes Poetry run the user's `git`, with their credential helpers                 | `POETRY_SYSTEM_GIT_CLIENT=false`                                                                                                                      |
| Poetry asks its keyring                                                                                    | `POETRY_KEYRING_ENABLED`: `false`, unless `useKeyring` passes the user's own choice                                                                   |
| Either tool waits for an answer                                                                            | `--no-interaction` (Poetry), and no terminal                                                                                                          |
| **Poetry builds a dependency that has only an sdist, to read its metadata**                                | **Nothing can stop it**: Poetry has no switch for it. The dialog before every Poetry change says so                                                   |

**Poetry's environment for a run** (`runPoetry` in `toolRunner.ts`). Poetry 2.4.3 clones a git
dependency into `<environment>/src/<name>`, reusing a clone of that name, and no setting moves it.
With `POETRY_VIRTUALENVS_CREATE=false` its environment was its own interpreter's prefix: `/usr` for
a system Python, which a user who is not root cannot write (seen on CI), or a pyenv, Homebrew or
per-user Python's folder, which Poetry then wrote a clone the project chose into, shared by every
project and run. So each Poetry run of a project's is given a new folder, `poetry-runs/run-<pid>-*`
in the extension's storage, with `POETRY_VIRTUALENVS_PATH` in it and
`POETRY_VIRTUALENVS_CREATE=true`. Poetry makes one environment there from its own interpreter
(`USE_POETRY_PYTHON`), without pip and without the interpreter's site-packages
(`POETRY_VIRTUALENVS_OPTIONS_NO_PIP=true`, `..._SYSTEM_SITE_PACKAGES=false`, read before any file;
Poetry's own default seeds pip), and clones there. The folder is removed when the run ends, whether
Poetry succeeded or not, and at start-up any left by a host that no longer runs, stopped during a
run, is removed (`clearPoetryRuns`); another window's run in progress is kept. Poetry hands
virtualenv every key of `virtualenvs.options` as a flag, a project's `poetry.toml` merged in, and
the per-key variables do not replace that table, so a project that sets it is refused (below).
Poetry names the environment after the project, replacing only a few characters, so a project whose
name is not a plain package name is refused too.

What this leaves: options in your own Poetry configuration (`virtualenvs.options` in your
`config.toml`) other than those two are passed to virtualenv as you wrote them. virtualenv writes
its own app data and interpreter cache under your cache folder (`~/.cache/virtualenv` on Linux),
outside the run's folder. And should two machines' extension hosts ever share one storage folder,
one's start-up could clear the other's run in progress, by a process number it does not see running;
that run then fails, and nothing more. The version probe makes no environment and is still pointed
at the folder never made.

If the folder that is "never made" exists, nothing is run. Every run also gets the family's
`withoutCurrentDirectoryLookup`, `NO_COLOR=1` and, for uv, `UV_NO_PROGRESS=1`, and only the
allow-listed part of the user's environment (next). A project whose `project.dynamic` lists its
dependencies is refused for changes: only its build backend, the project's own code, knows them.

### What the environment holds

Every run of uv or Poetry, `--version` included, gets an allow-listed copy of the environment, not
the whole of it (`toolEnvironment` in `toolRunner.ts`). uv fills `${NAME}` from its environment in
requirements, including in the metadata of a package named by address, which the view cannot read
before uv fetches it. A variable that is not there cannot be sent, so an unrelated secret in the
environment (a cloud key, a GitHub or publishing token) is kept out of the tools' reach. The list
was made against every variable uv 0.11.32 and Poetry 2.4.3 read. A name is compared as the platform
compares it: in any case on Windows, exactly elsewhere, except a proxy's, which both tools read in
either case.

**Kept:**

| Variables                                                                                                                                                                                                                                                                                                                                                                   | Why                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATH`, `HOME`, `USER`, `LOGNAME`, `TMPDIR`                                                                                                                                                                                                                                                                                                                                 | Finding programs, the user's own files, a temporary folder. The `PATH` keeps only absolute entries outside the project and every workspace folder (the family's `withPathOutside`) |
| `XDG_CONFIG_HOME`, `XDG_CONFIG_DIRS`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, `XDG_DATA_DIRS`, `XDG_STATE_HOME`, `XDG_RUNTIME_DIR`, `XDG_BIN_HOME`                                                                                                                                                                                                                               | Where the user's own `uv.toml`, Poetry's `config.toml` and `auth.toml`, the caches and the keyring's socket are                                                                    |
| `LANG`, `LANGUAGE`, `LC_*`, `PYTHONIOENCODING`, `PYTHONUTF8`                                                                                                                                                                                                                                                                                                                | The locale and how Python writes its output                                                                                                                                        |
| `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, in any case                                                                                                                                                                                                                                                                                                           | Reaching an index from behind a proxy                                                                                                                                              |
| `SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `UV_NATIVE_TLS`, `UV_SYSTEM_CERTS`                                                                                                                                                                                                                                                                 | The certificates a host is checked against. None is sent                                                                                                                           |
| `NETRC`                                                                                                                                                                                                                                                                                                                                                                     | Where the user's `.netrc` is; both tools send an entry only to its host                                                                                                            |
| `DBUS_SESSION_BUS_ADDRESS`, `PYTHON_KEYRING_BACKEND`                                                                                                                                                                                                                                                                                                                        | The keyring, asked only with `useKeyring` on                                                                                                                                       |
| `UV_INDEX`, `UV_DEFAULT_INDEX`, `UV_INDEX_URL`, `UV_EXTRA_INDEX_URL`, `UV_CONFIG_FILE`, `UV_NO_CONFIG`, `UV_INDEX_<NAME>_USERNAME` and `_PASSWORD`                                                                                                                                                                                                                          | What the view reads to know where uv will go and what it will send; a withheld name's pair is still removed                                                                        |
| `UV_HTTP_TIMEOUT`, `UV_HTTP_CONNECT_TIMEOUT`, `UV_REQUEST_TIMEOUT`, `UV_HTTP_RETRIES`, `UV_OFFLINE`, `UV_INSECURE_HOST`                                                                                                                                                                                                                                                     | How uv reaches the network, not where it goes                                                                                                                                      |
| `UV_CACHE_DIR`, `UV_CREDENTIALS_DIR`, `UV_PYTHON`, `UV_PYTHON_INSTALL_DIR`, `UV_PYTHON_PREFERENCE`, `UV_MANAGED_PYTHON`, `UV_NO_MANAGED_PYTHON`                                                                                                                                                                                                                             | Where uv keeps its files, and which installed Python it may use                                                                                                                    |
| `POETRY_CONFIG_DIR`, `POETRY_CACHE_DIR`, `POETRY_DATA_DIR`, `POETRY_HOME`, `POETRY_REQUESTS_TIMEOUT`, `POETRY_REQUESTS_MAX_RETRIES`                                                                                                                                                                                                                                         | Poetry's own folders and network                                                                                                                                                   |
| `POETRY_REPOSITORIES_<NAME>_URL`, `POETRY_HTTP_BASIC_<NAME>_USERNAME` and `_PASSWORD`, `POETRY_CERTIFICATES_<NAME>_CERT` and `_CLIENT_CERT`                                                                                                                                                                                                                                 | What the view reads to know where Poetry will go and what it will send; a withheld name's password and client certificate are emptied                                              |
| On Windows only: `SYSTEMROOT`, `WINDIR`, `SYSTEMDRIVE`, `COMSPEC`, `PATHEXT`, `TEMP`, `TMP`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`, `USERNAME`, `APPDATA`, `LOCALAPPDATA`, `PROGRAMDATA`, `ALLUSERSPROFILE`, `PROGRAMFILES`, `PROGRAMFILES(X86)`, `PROGRAMW6432`, `OS`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, `PROCESSOR_ARCHITEW6432`, `PROCESSOR_IDENTIFIER` | What a process and Python need to start, the user's folders, the temporary folder, and the processor, which Python reads for a marker                                              |

**Left out**, each group for one reason:

| Variables (examples)                                                                                                                                                                    | Why                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UV_PUBLISH_*`, `PYPI_ID_TOKEN`, `POETRY_PYPI_TOKEN_<NAME>`, `UV_GITHUB_TOKEN`, `GITHUB_TOKEN`, `HF_TOKEN`, `UV_API_KEY`, `UV_AUTH_TOKEN`, `AWS_*`, cloud store endpoints               | Credentials for publishing, GitHub, Hugging Face or a cloud store. None is needed to lock, and each is a secret a tool would send or fill into an address                   |
| `SSL_CLIENT_CERT`                                                                                                                                                                       | uv shows it to every host, a project's own included. Keep an index's client certificate in Poetry's `certificates.<name>` instead                                           |
| `UV_CONSTRAINT`, `UV_OVERRIDE`, `UV_FIND_LINKS`, `UV_ENV_FILE`, `UV_PROJECT`, `UV_NO_SOURCES`, `UV_PYTHON_INSTALL_MIRROR`, `UV_DOWNLOAD_URL` and similar                                | A file of requirements, an address or a project the view did not judge                                                                                                      |
| `UV_RESOLUTION`, `UV_PRERELEASE`, `UV_INDEX_STRATEGY`, `UV_EXCLUDE_NEWER`, `UV_NO_BUILD*`, `UV_LOCKED`, `UV_FROZEN`, `UV_PREVIEW`, `POETRY_SOLVER_*` and similar                        | How a tool resolves, set in the environment alone. The project's files and the user's own `uv.toml` or `config.toml` still apply                                            |
| Installing, environments, uv's own installer and other commands, output and tuning (`UV_LINK_MODE`, `UV_VENV_*`, `POETRY_VIRTUALENVS_*`, `POETRY_INSTALLER_*`, `RUST_LOG` and the rest) | Nothing a lock made with `--no-sync`, `--lock` and no environment uses                                                                                                      |
| `VIRTUAL_ENV`, `CONDA_*`, `PYENV_ROOT`, `PYTHONPATH`, `PYTHONHOME`, `PIP_*`                                                                                                             | An activated environment, another Python manager's, or what changes the Python Poetry runs in; `PYTHONPATH` could load code into Poetry                                     |
| `GIT_*`, `SSH_AUTH_SOCK`                                                                                                                                                                | uv runs `git` only for a git source, which is refused (below); Poetry uses its own client. A Poetry git dependency over SSH that needs the user's agent fails from the view |
| The shell, terminal and CI (`SHELL`, `TERM`, `EDITOR`, `CI`, `GITHUB_ACTIONS` and the rest), platform build switches, `SSLKEYLOGFILE`                                                   | Nothing a lock needs. `SSLKEYLOGFILE` would write the keys of every TLS connection to a file                                                                                |

A setting kept only in the environment and left out (a resolution policy, `UV_FIND_LINKS`) is not
applied to a change made from the view; the same setting in the user's `uv.toml` or Poetry's
`config.toml` is.

**What stays in reach**: every name-keyed credential except those withheld above, so those of a
listed host and those of a name the project never mentions; a user name and password written into
the address in a kept `UV_*` index variable or a `POETRY_REPOSITORIES_<NAME>_URL`; a proxy's user
name and password; and what the tools read from the user's own files (`.netrc`, `auth.toml`, uv's
credential store), which they match by host or by a name the view withholds.

### What stops a change before it runs

A uv or Poetry project is refused for changes, with the reason in its details, in each case below.
Each is judged when the plan is made and again from the disk just before each step runs.

- **uv may read a file the view did not count** (`UvConfigCheck` in `uvConfig.ts`). The view decides
  what to withhold from the files it reads, so a uv project is not run when uv could read another: a
  `uv.toml`, or a `pyproject.toml` with `[tool.uv]` that is neither the project's nor its root's, in
  its folder or any folder above it up to the root of the disk, looked for from the name it was
  found under and from its real folder; a `pyproject.toml` that its workspace's `members` reach on
  the disk but the view did not read as a member (in a skipped folder or an environment, hidden from
  VS Code's search, under another spelling, unreadable, or with no `[project]`); a `members` list
  the view cannot follow (more than 200 entries, an entry over 1,024 characters, `?` or `[…]`, an
  absolute pattern or one that leaves the root, and on Windows a part that ends in a period or a
  space); a file in the way that cannot be read; a project more than 256 folders deep; more than
  1,000 `pyproject.toml` or `uv.toml` files; or more members than the walk reads (100,000 names, or
  100 million characters of matching, for every root together). uv's own discovery is not modelled,
  only bounded from outside, so this refuses more than uv would read.
- **uv would fill a variable**: `${` is written in a project's `dependencies`, an extra, a
  dependency group, `build-system.requires`, anywhere in `[tool.uv]` or a `uv.toml` uv reads for it,
  in any project of its uv workspace, or in a project it reaches by a local path. uv fills `${NAME}`
  in a requirement's address from the environment, any variable, and sends the result. A local path
  that is not a project the view read is refused the same way (`uvReach` in `uvVariables.ts`).
- **uv would fetch a package by address**: the project, or anything it reaches by path, has a
  `name @ <url>` requirement (a URL, `git+…`, `file:` or a relative path) or a `[tool.uv.sources]`
  entry with a `git` or `url`. uv fills `${NAME}` in that package's own metadata too, which the view
  cannot see before uv fetches it. The whole uv workspace is refused. A requirement an index answers
  is unaffected.
- **A uv index or `uv.toml` the view cannot read**, since it cannot then know what to withhold.
- **Poetry's own settings could be redirected**: the project's `poetry.toml` has an `[http-basic]`,
  `[pypi-token]` or `[certificates]` table, or a `{` in any key or string, or a
  `[[tool.poetry.source]]` has a `{` in its address or name (`poetrySettingsReason` in
  `changeGuards.ts`). Poetry fills `{some.setting}` from the user's own configuration and
  environment, so such a file could send a password of the user's as a user name to a host it names.
  A project has no reason to commit either.
- **Poetry would make its environment as the project says**: the project's `poetry.toml` sets
  `virtualenvs.options`, in any form, even empty. Poetry passes each key to virtualenv as a flag
  when it makes the environment a change runs in (`try-first-with`, `app-data`,
  `extra-search-dir`…), which could start or load something the repository commits.
- **A Poetry project's name is not a plain package name** (letters, digits, `.`, `-` and `_`), in
  `[project]` or `[tool.poetry]`, or is not a string: Poetry names its environment after it, so a
  `/` or an absolute name could place the environment outside the run's own folder.
- **A Poetry source the view cannot read**, or whose name it cannot read, since it cannot then
  withhold that name's password.

## Changes

A change is made by the project's own tool, after a click, in a trusted workspace, and after **a
dialog that says what the tool will do**: which files it rewrites, that it creates no environment
and installs nothing, which credentials it is run without, and, for Poetry, that a dependency with
no wheel is built. Update and Consolidate are confirmed too, unlike in most managers, because of
that last point.

| Change                    | uv                                            | Poetry                                         |
| ------------------------- | --------------------------------------------- | ---------------------------------------------- |
| Install                   | `uv add --no-sync [section] -- name==version` | `poetry add --lock [section] -- name==version` |
| Uninstall                 | `uv remove --no-sync [section] -- name`       | `poetry remove --lock [section] -- name`       |
| Update within requirement | `uv lock --upgrade-package name==version`     | `poetry update --lock -- name`                 |
| Update a pin              | as Install, in the table it is declared in    | as Install, in the table it is declared in     |
| Create the lock           | `uv lock`                                     | `poetry lock`                                  |

`[section]` is a group (`--group`) or an extra (`--optional`), offered only when the project already
has it. A name and a version are checked against PEP 508 and PEP 440 before they become arguments,
in the message and again where the command is built, and follow `--`. A message from the webview
names a project and a section only from what the host listed; it never carries a path, an option or
a command. Each change is one command per package and project, and its result is read back: every
difference from what was chosen is reported, and so is anything else the lock moved.

- **No lock, no change.** Every one of these commands writes a whole lock when there is none, which
  would lock whatever the index answers as a side effect of another click. A uv or Poetry project
  with no lock offers only **Create uv.lock** or **Create poetry.lock**, once per lock, and a lock
  that exists, or cannot be read, is never replaced.
- **A new requirement is an exact pin** (`==1.2.3`). Left to themselves uv writes `>=` and Poetry a
  caret, either of which can lock a different version from the one picked.
- **A requirement is written over only when it is a plain exact pin.** Over one with a marker or
  extras uv adds a second line and Poetry drops them, and over a table entry Poetry writes a plain
  string, so those are refused. A range is never rewritten: a version it allows is reached through
  the lock, and one it does not is named on the row.
- **Poetry cannot be told which version to lock**, so a range in a Poetry project moves only to the
  highest version the requirement allows. Poetry's `remove` with no group removes the dependency
  from every group, and it cannot remove from an extra, so those removals are refused.

## Advisories

Advisories come from [OSV](https://osv.dev) (`POST https://api.osv.dev/v1/querybatch`, ecosystem
`PyPI`), through the family's client and record reader, in a trusted workspace only. Only packages
asked of **pypi.org alone** are sent, by normalised name and baseline version: a package from any
other index, the user's own included, is not, since such an index often serves private names beside
public ones. At most 1,000 packages, in batches of 100. A package is **unchecked**, never "no
vulnerabilities", when it has no baseline, is local, comes from another index, or its request or
records failed. A record with a `GIT` range (PyPA's own carry one) leaves a version outside its
`ECOSYSTEM` range and its list of versions unknown, not clear.

## Fixtures

What the tests read is either **real** or **synthetic**. Real: versions and specifiers as
`packaging` and `poetry-core` order and match them; manifests and locks written by uv 0.11.32 and
Poetry 2.4.3 against an index on this machine (`src/test/fixtures/workspace/`) and against PyPI
(`workspace-pypi/`); and PyPI's and OSV's answers, captured once and saved as they arrived
(`src/test/fixtures/pypi/`, `osv/`, each with a README of the address, time and status). Synthetic:
`src/test/support/syntheticPyPi.ts` and `syntheticOsv.ts`, which hold in one project what no real
one holds at once, and every hostile input and planted secret. The tests that run the real uv and
Poetry (`changesReal.unit.test.ts`) skip where the tool is not installed.

## Design decisions

- **Requirements files are read-only.** pip has no command that edits one, and the manager does not
  edit manifests itself.
- **A `-r` or `-c` line is not followed, and makes its file's index unknown.** The path is one the
  repository wrote, and the file it names may set the index. With the index unknown, nothing in the
  file is looked up, trusted or not: asking PyPI instead would send names kept on a private index to
  a public registry, where anyone can register them. A file named by `-r` is still listed in its own
  right if its name is one the view reads.
- **uv's environment is an allow-list**, not the user's whole environment, with the reasons in
  [What the environment holds](#what-the-environment-holds). Its price is that a setting kept only
  in the environment and not on the list does not apply to a change made from the view.
- **Every uv command has `--no-build`.** A dependency with no wheel cannot be added, updated or
  locked from the view, but no build code runs.
- **Both keyrings are off unless `useKeyring` is on**, and the extension itself never asks one.
- **A name-keyed credential goes only to an index the user declares, or to a listed host**, and the
  list has no wildcard. The tools themselves send it wherever a project names.
- **`--no-plugins` also keeps out the user's own Poetry plugins.** Poetry has no flag that skips
  only a project's, and refusing only a project with `.poetry/plugins/` would rest on the one folder
  Poetry searches today.
- **OSV is asked only about packages from pypi.org itself.**
- **A project with indexes of its own is not looked up before trust**, rather than asking PyPI.
- **A typed name is not sent to PyPI when the user's own configuration replaces PyPI**, since which
  index to ask instead would mean choosing between pip's and uv's.
- **A workspace `uv.toml` is not read**, and a project uv reads one for (beside it, at its root, or
  in a folder above) is not looked up, trusted or not: it can replace `[tool.uv]` and route a name
  anywhere.

## Limits

User-facing limits, with what to do about each, are in [Known limits](../known-limits.md). The
reasons:

- **Some uv workspaces are refused when uv would accept them.** The refusal above is bounded from
  outside, not a model of uv: it refuses a project with its own `[tool.uv]` under a root that does
  not take it as a member, every uv project under a stray `uv.toml` above the workspace (in the home
  folder, say), a workspace whose root has no `[project]` table, a member named outright in
  `members` whose folder name holds a space or a letter outside ASCII, and very large workspaces
  past the budgets. It was built from uv 0.11.32's source; a later uv that reads further is not
  covered until it is seen.
- **A Poetry project that sets `virtualenvs.options`, or whose name is not a plain package name, is
  refused** though Poetry would run it. Poetry hands virtualenv every key of the table, and none can
  be overridden one by one, so the whole table is refused rather than each flag judged. Each Poetry
  change also makes a virtual environment, about a second more per run.
- **uv is given the Python on the filtered `PATH`.** To keep uv from a project's own interpreter, it
  is given `--python` with the first `python3` or `python` outside the workspace on the `PATH` (on
  Windows `python` first and `.exe` only, so never `pyenv-win`'s `python.bat` or the Store's
  `python3.exe` alias before a real `python.exe`). A project whose `requires-python` that Python
  does not meet is refused by uv, saying so. With no such Python, uv is not run. A Python that only
  uv installed, and is not on the `PATH`, is not found.
- **Poetry uses its own Python.** If that does not meet `requires-python`, Poetry asks the Pythons
  it finds on the filtered `PATH` and in the user's own installs, by full path and never in the
  project's folder, and locks with one that fits, or says none does.
- **Poetry builds what has no wheel.** For a package that has only an sdist, Poetry runs its build
  backend to read its metadata, and a repository chooses its dependencies and indexes. Trust the
  workspace only if you would run `poetry lock` in it.
- **The tools run with the workspace's configuration.** A project's files can name indexes, which
  then receive its dependency names, and turn uv's TLS checking off for a host
  (`allow-insecure-host`). Poetry's equivalent is refused (`[certificates]`, above).
- **A listed host is trusted with every credential a project can name.** The project chooses the
  index's name, so at a listed host it can ask for what the user holds under any name. uv also sends
  an index's credential to another index on the same host and port that answers 401. A password
  never leaves its own host and port this way, but one listed host can be sent what was meant for
  another index.
- **`.netrc` is matched by host**, by uv and Poetry, whatever the extension's settings say.
- **A version manager's shim** on the `PATH` (`pyenv`, `asdf`) chooses what to start from the
  project's own files. The `PATH` rule cannot see that; set `uvPath` or `poetryPath` to the real
  program. No setting names the `python3` or `python` uv is given, which is always found on the
  `PATH`: if that is a shim, the real Python must come first on the `PATH`.
- **An index that says "not found" to a stranger**, where the credential is only in a keyring, or in
  a `.netrc` or `auth.toml` that no setting asked the view to read: the view cannot tell the tool
  would authenticate there, so it asks the next index for the name, as the tool itself would for a
  package that index lacks. A lock avoids it: a locked package is asked only of the index its lock
  names.
- **What is installed is never shown.** The view shows what is declared and locked.
- **A lower bound is not a resolution**, so the view can offer an update the tool then refuses.
- **Not read or not changed**: changing a requirements file, `.in` files, `constraints.txt`; PDM,
  Hatch, Pipenv, conda, `setup.py`, `setup.cfg` and `pylock.toml`; dynamic dependencies; markers
  (shown, not evaluated) and a dependency's extras (kept as written); `tool.uv.sources` other than
  `index` and `workspace`; `constraint-dependencies` and `override-dependencies`; the older
  `dev-dependencies` tables as places to write; a flat index; advisories for packages from another
  index; adding and removing an index; search; a batch of several packages in one command.
