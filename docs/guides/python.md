# Python Package Manager guide

How the Top Marks Python Package Manager works for you: what each tab shows, how a change is made,
where each package is looked up, and what is sent where. Start with the
[README](../../extensions/python-package-manager/README.md) for installation and settings; the
[Python design](../architecture/python-manager.md) explains why the manager works this way.

- [What the view shows](#what-the-view-shows)
- [Making changes](#making-changes)
- [Where a package is looked up](#where-a-package-is-looked-up)
- [Private indexes and credentials](#private-indexes-and-credentials)
- [What stops a change](#what-stops-a-change)
- [The environment uv and Poetry get](#the-environment-uv-and-poetry-get)
- [PyPI and OSV](#pypi-and-osv)
- [Known limits](#known-limits)

This extension never runs Python or pip, never looks inside a virtual environment and never installs
into one: a change rewrites `pyproject.toml` and the lock, and nothing else. A Poetry change lets
Poetry make one throwaway environment, in the extension's own storage, which is removed when the
change ends; it is where Poetry clones a git dependency to read it.

## What the view shows

- **Installed** lists the dependencies every project declares, grouped by package across projects
  (`Alpha_Pkg` and `alpha-pkg` are one package), showing the version the project's lock records. A
  row says what else is true of a dependency: the group or extra it belongs to, a marker
  (`python_version < "3.11"`), a dependency that comes from a folder, a repository or an address
  rather than an index, or one a lock holds at more than one version.
- **Projects** are every `pyproject.toml` that has a `[project]` or a `[tool.poetry]` table, and
  every requirements file (`requirements.txt`, `requirements-dev.txt`, `dev-requirements.txt`, and
  the `.txt` files of a `requirements` folder), each as a project of its own. A uv workspace is read
  as uv reads it: the root's `members` minus its `exclude`, with the one `uv.lock` at the root.
- **The version shown is what a lock says**, for the project and the table the dependency is
  declared in. A requirements file has no lock, so a line that pins one version (`==1.2.3`) shows
  that version and any other shows its requirement. **What is installed in an environment is never
  read**: a folder that holds a `pyvenv.cfg` is skipped whatever it is called, as are build output,
  [the folders every manager skips](../known-limits.md#projects-in-skipped-or-excluded-folders-are-not-listed)
  and what your excludes hide.
- **Vulnerable** lists the packages whose version in use has a known vulnerability, from
  [OSV](https://osv.dev) (its PyPI ecosystem), with the worst severity; a banner on the other tabs
  says how many. A package that could not be checked is **named, never read as clean**: one with no
  version (no lock, or a requirement that is not a pin), one that is local, one that comes from
  another index than PyPI, and a request that failed each say why. In a workspace you have not
  trusted nothing is sent to OSV.
- **Updates** lists the packages with a newer version that may be offered: the highest release, not
  a pre-release unless **Include prerelease** is on or the package is on one, never a yanked
  version. It says whether the lock alone can move to it, whether it would replace an exact pin, or
  whether it is **outside the requirement** (and then where the lock can still go): a range is never
  rewritten for you. A version that needs a newer Python than the project's `requires-python` starts
  at is left out and named, and so is one with no wheel in a uv project. **Update** on a row moves
  the lock, or replaces a pin with a pin of the new version; **Update all** moves locks only.
- **Consolidate** lists the packages your projects have at different versions and brings each
  project to the highest version any of them has: a pin becomes a pin of it, a range is kept while
  its lock moves, and a project whose range does not allow it is held and says why.
- **Each project says which tool it is managed with** (uv or Poetry), decided from its lock, else
  from its own tables or build backend, and says so when that is not one tool. Changes are made
  through that tool and no other.
- **Browse** looks one package up by its exact name, such as `requests`. No index has a search this
  extension can use, so part of a name finds nothing.
- **Details** show a package's versions (newest first, a pre-release only when you ask for it or one
  of your projects uses it, a yanked version marked with the index's reason), the Python a version
  needs, when it was published, whether it has a wheel, and, from PyPI, its summary, licence and
  links, and which of your projects declare it.
- **Readable in every built-in theme**, with the layout, colours and controls the other managers
  share.
- **Choose updates, or hold a package.** Tick rows on **Updates** and use **Update selected**, or
  **Hold** a package in its details to keep it out of every bulk update and its own **Update**; see
  [Choosing updates and holding packages](../architecture/package-manager-family.md#choosing-updates-and-holding-packages).

The filter button in the view's title bar, beside Refresh, hides the search box, the project picker
and **Include prerelease**, or shows them again. The project picker appears when the workspace has
more than one project.

Reading needs neither Python nor a network: manifests and locks are read by the extension, up to
1,000 projects. A `-r` or `-c` line in a requirements file is named and not followed, and a line
that uses `${VARIABLE}` is not read, because the extension does not put your environment into a
repository's line.

## Making changes

A change needs a trusted workspace, a project that shows one tool, that tool on your machine (uv 0.5
or newer, Poetry 2.0 or newer), and a lock. Every change asks first, in a dialog that says what the
tool will do.

- **Install** adds a package to the projects you tick as an **exact pin** (`==1.2.3`): a version
  picked in the view is one version, and you can widen it in the file. The disclosure beside it adds
  to a group or an extra a project already has. Where a project already declares the package, a pin
  is replaced by the pin you chose, and a **range is kept**: the lock moves to your version when the
  range allows it, and the project is left alone, with the reason, when it does not. Poetry cannot
  be told which version to lock, so in a Poetry project a range moves only to the highest version it
  allows.
- **Uninstall** removes the declaration and locks again without it.
- **No lock, no change.** Either tool writes a whole lock the first time it runs, so a project
  without one is read-only until you click **Create uv.lock** or **Create poetry.lock**. A lock that
  exists is never replaced.
- **A requirements file is never changed**: pip has no command that edits one.
- **What the view will not write over**, each with its reason on the row: a requirement that has a
  marker or extras (uv would add a second line, Poetry would drop them), a table entry in
  `[tool.poetry.dependencies]`, an older `dev-dependencies` table, a dependency that is local, and a
  project whose dependencies are `dynamic`. With Poetry, a dependency is not removed from an extra,
  nor from the project's own dependencies while a group declares it too, because Poetry has no
  command that does only that.
- **After every change the files are read again**, and anything that is not what you chose is said:
  a version the tool locked instead, another package the lock moved, a declaration that is still
  there.

### What uv and Poetry are kept from doing

| Tool   | Always run with                                                                                                                                                                                                                                                                                           | So it never                                                                                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| uv     | `--no-sync` (on `add` and `remove`), `--no-build`, `--no-python-downloads`, `--keyring-provider disabled`, `--python` with the Python found on your `PATH`, `UV_PYTHON_DOWNLOADS=never`                                                                                                                   | creates `.venv`, installs, builds a package (yours or a dependency's), downloads a Python, starts a keyring program, starts a Python the project keeps or names                        |
| Poetry | `--lock` (or `poetry lock`), `--no-interaction`, `--no-plugins`, an environment only in a new folder of the extension's storage, removed afterwards, `POETRY_VIRTUALENVS_IN_PROJECT=false`, `POETRY_VIRTUALENVS_USE_POETRY_PYTHON=true`, `POETRY_KEYRING_ENABLED=false`, `POETRY_SYSTEM_GIT_CLIENT=false` | keeps a virtual environment, installs, asks a keyring, waits for an answer, loads a plugin, runs your own `git` and its credential helpers, starts a Python the project keeps or names |

These hold whatever the project's own `[tool.uv]`, `uv.toml` or `poetry.toml` says (the keyring part
changes only with `topMarksPythonPackageManager.useKeyring`, below). Some things follow that you may
notice: with uv, a package that has **no wheel** cannot be added or updated from the view; and an
index whose credential is **only in a keyring** fails from the view and works from your terminal,
unless you turn `topMarksPythonPackageManager.useKeyring` on
([Settings that widen where a credential goes](#settings-that-widen-where-a-credential-goes)). And
because `--no-plugins` keeps out a plugin a repository commits under `.poetry/plugins/`, it keeps
out the plugins you installed into Poetry too: a change that needs one works from your terminal and
not from the view.

**Which Python each tool uses.** uv is given the first `python3` or `python` on your `PATH` that is
outside the workspace (on Windows, `python.exe` first), so a project whose `requires-python` that
Python does not meet is refused by uv, and with none found uv is not run: put a suitable Python
first on your `PATH`. Poetry uses the Python it runs in; if that does not meet `requires-python`, it
looks for another installed Python, outside the project, that does.

**One thing nothing stops:** to read the metadata of a dependency that has no wheel, Poetry builds
it, which runs that package's own build code. The dialog before a Poetry change says so. Trust a
workspace, and change a Poetry project from this view, only if you would run `poetry lock` in it.

`topMarksPythonPackageManager.uvPath` and `topMarksPythonPackageManager.poetryPath` name the
programs, if they are not on your `PATH`. They are read from your own settings only, never a
workspace's. A path in the setting is used as written: it is not checked to lie outside the
workspace, and on Windows only a `.cmd` or `.bat` is refused. A program found on the `PATH` is used
only from a folder outside the workspace, and on Windows only a `.exe` is run, never a `.cmd` or
`.bat`. If `uv` or `poetry` on your `PATH` is a version manager's shim, which chooses what to run
from the project's own files, set the path setting to the real program. That does not cover the
`python3` or `python` uv is given, which is always found on the `PATH`: if that is a shim, put the
real Python first on your `PATH`.

## Where a package is looked up

Each package is asked of **the indexes its project's own tool would ask**, in that tool's order, in
the background (up to 1,000 lookups, ten requests at a time, the rest named as not looked up) and
when you open a package. Without any configuration that is PyPI.

| Project             | Asked, in order                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| uv                  | The index a dependency is pinned to (`[tool.uv.sources]`); else the project's `[[tool.uv.index]]`, then your own uv indexes, then the default index, **stopping at the first that has the package** |
| Poetry              | The source a dependency names; else the primary `[[tool.poetry.source]]` entries together (PyPI when there are none), and a supplemental source only for what they do not have                      |
| A requirements file | Its `--index-url` (else yours, else PyPI) and every `--extra-index-url`, the file's and yours, **together**, as pip merges them                                                                     |

A lock that says where a version came from (`uv.lock` always, `poetry.lock` for anything not from
PyPI) is believed first. Your own configuration is the environment (`UV_DEFAULT_INDEX`, `UV_INDEX`,
`PIP_INDEX_URL`, `PIP_EXTRA_INDEX_URL` and the older `UV_INDEX_URL`, `UV_EXTRA_INDEX_URL`), your
`pip.conf` and your `uv.toml`; Poetry has none. An index is asked through the Simple API, in its
JSON form or, for an index that has only that, its HTML form.

A package is **not asked about at all**, and says why, when asking would send its name somewhere its
project would not: one of its indexes is not `https` (or `http` to this machine), is a folder, or
has a query in its address; it is pinned to an index nothing declares; uv reads a `uv.toml` for its
project, beside it, at its workspace root or in a folder above, or (for a `pyproject.toml` project
that is not Poetry's) may read a file this view did not count, such as one above the folder you
opened (neither is read by this view); pip is told `--no-index`; or the workspace is not trusted and
its files name the indexes, except a package whose lock entry says it came from PyPI. It is never
asked of PyPI instead.

**The Sources tab** lists PyPI and every index found: its name, the tool it belongs to, its host
(never its address), where it is declared, which projects ask it, why it is not asked when it is
not, and whether a credential is sent to it. **Open** shows the workspace file that declares one, or
your own `pip.conf` or `uv.toml`. Indexes are added and removed in those files, not here.

## Private indexes and credentials

### Credentials

- A credential is sent **only to an index your own configuration declares**, only in a trusted
  workspace, as Basic authentication over `https` (or `http` to this machine): the user name and
  password written in its address in your environment, `pip.conf` or `uv.toml`, or
  `UV_INDEX_<NAME>_USERNAME` and `UV_INDEX_<NAME>_PASSWORD` for an index you declared under that
  name.
- **Nothing a workspace file writes is a credential.** A user name and password in an address in a
  `pyproject.toml`, a requirements file or a lock are dropped, and an index only a workspace
  declares is asked without one, even where a variable of yours matches its name, unless you have
  listed its host (below). That covers every Poetry source, since Poetry's are always the project's:
  a private one says it needs a credential this view does not send.
- **The extension never runs a keyring or a helper**, and `.netrc`, Poetry's `auth.toml` and
  `POETRY_HTTP_BASIC_*` are not read unless one of the settings below asks.
- A request that carries a credential **follows no redirect**.
- Where uv or Poetry would send an index a credential that this view does not, that index's "no such
  package" is **not taken for an answer**: some private indexes say that to anyone they do not
  recognise. The lookup stops there and says why, and no other index is asked for the name.
- No address, user name or password is shown, logged or put in an error: only an index's host.

### Settings that widen where a credential goes

Three settings, each off or empty until you change it. **Only your own user settings are read for
them**: a workspace, a folder and a remote machine's settings (which a repository's
`devcontainer.json` can write) cannot set, extend or switch any of them, and VS Code will not let
one be written there.

| Setting                                          | Default | What it does                                                                                                        |
| ------------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------- |
| `topMarksPythonPackageManager.trustedIndexHosts` | `[]`    | The hosts a credential of yours may be sent to when a project's own file declares the index                         |
| `topMarksPythonPackageManager.useNetrc`          | `false` | Lookups read your `.netrc` and send an entry to the index at its host                                               |
| `topMarksPythonPackageManager.useKeyring`        | `false` | uv and Poetry are run with the keyring your own configuration chooses, where otherwise both are run with theirs off |

- **`trustedIndexHosts`** is for a private index that only the project declares, which is every
  private Poetry source. For a host on the list, lookups send what your environment holds for the
  index's name (`UV_INDEX_<NAME>_USERNAME` and `_PASSWORD`, `POETRY_HTTP_BASIC_<NAME>_USERNAME` and
  `_PASSWORD`), what Poetry's own `auth.toml` holds for it, or, with `useNetrc` on, your `.netrc`
  entry for the host. An entry is a host name, or a host name and a port: `"packages.example.com"`,
  `"packages.example.com:8443"`. **It is matched exactly**: the whole name, and the port (none means
  443, or 80 for `http` to this machine). There is no wildcard, and an address or a path is not an
  entry; the view says when the list holds something it does not use. List only hosts you would give
  every such password to: a project's file chooses the name it asks under, so a listed host can be
  sent what you hold for another name.
- **`useNetrc`** reads `NETRC`, else `.netrc` or `_netrc` in your home folder. An entry goes to an
  index your own pip or uv configuration declares at that host, and to one a project's file declares
  only if the host is also in `trustedIndexHosts`. A `default` entry is never used.
- **`useKeyring`** changes only how uv and Poetry are run for a change; the extension itself still
  asks no keyring, so lookups are as before. uv is given the provider your own configuration names
  (`UV_KEYRING_PROVIDER`, else `keyring-provider` in your own `uv.toml`, else none) and Poetry your
  own choice (`POETRY_KEYRING_ENABLED`, else `keyring.enabled` in Poetry's own `config.toml`, else
  on). A keyring setting in the project's own files is still not used, and **Poetry's keyring stays
  off for a project that names a source whose host is not in `trustedIndexHosts`** (a
  `[[tool.poetry.source]]` in its `pyproject.toml`, or a `[repositories.<name>]` in its
  `poetry.toml`), because Poetry looks a password up by a source's name and would send it to
  whatever address the project gives that name. The dialog before a change says which way the tool
  is run.

**The list also decides what Poetry is sent during a change, with no setting on.** Poetry keeps
passwords by name, in its `auth.toml`, its keyring or `POETRY_HTTP_BASIC_<NAME>_PASSWORD`, and sends
one to whatever address the project's files give that name. So for each name a project's
`[[tool.poetry.source]]` or `poetry.toml` places on a host not in `trustedIndexHosts`, Poetry is run
without your password for it, even where your own Poetry configuration gives the name another
address. A private Poetry source of yours therefore fails from this view until you add its host; the
project's details, the dialog before a change and the output say which passwords are withheld and
name the setting. For a project whose `pyproject.toml` or `poetry.lock` names a git repository over
`http` or `https`, Poetry is also run without the password of each repository it knows at the same
path on another host, since Poetry would send it there; those are named in the output only, not in
the dialog. A client certificate you keep for such a name (`[certificates.<name>]` in your Poetry
`config.toml`) is withheld the same way. A Poetry project with a source this view cannot read is not
changed at all, since it cannot tell which password that source would be sent.

**uv is held to the same list.** uv sends `UV_INDEX_<NAME>_USERNAME` and `UV_INDEX_<NAME>_PASSWORD`
to whatever address a project's files give the index of that name, so for each name a project's
`[[tool.uv.index]]` (its own or its workspace root's) or a `uv.toml` beside it or in a folder above
places on a host not in `trustedIndexHosts`, uv is run without both variables. A private uv index of
yours named in a project therefore fails from this view until you add its host; the project's
details, the dialog before a change and the output say so and name the setting. A uv project with an
index or `uv.toml` this view cannot read is not changed at all.

For lookups, the rest holds whatever these say: a trusted workspace, `https` or this machine, no
redirect, and nothing a workspace file wrote into an address. A change is different: uv and Poetry
are run without only the variables and passwords kept under a withheld name, and still read your
`.netrc` and uv's credential store by host and follow redirects by their own rules.

## What stops a change

**A Poetry project whose own files could choose what Poetry sends is not changed at all.** That is
one whose `poetry.toml` holds `[http-basic]`, `[pypi-token]` or `[certificates]`, which belong in
your own Poetry configuration, or a `{` anywhere, or whose `[[tool.poetry.source]]` has a `{` in its
address or name. Poetry fills a `{some.setting}` placeholder from your own configuration and
environment, so such a file could have a password or token of yours sent as a user name to a host it
names. The project's details say which it is; remove it from the project's files to change the
project here.

**Nor is a Poetry project whose `poetry.toml` sets `virtualenvs.options`, or whose name is not a
plain package name.** A change lets Poetry make a throwaway environment in the extension's storage,
and Poetry passes every `virtualenvs.options` key to virtualenv, which could then start or load
something the repository holds, and names the environment after the project, so a name with a `/`
could put it elsewhere. Set such options in your own Poetry configuration instead.

**A uv project whose requirements uv would fill from your environment is not changed at all.** uv
replaces `${NAME}` in a requirement's address with the value of that environment variable, any
variable, so `alpha @ https://${SOME_TOKEN}@host/…` would send that token to the host. A uv project
is therefore not changed, and gets no Create uv.lock, when `${` is written in its `dependencies`,
extras, dependency groups, `build-system.requires`, `[tool.uv]` or a `uv.toml` uv reads for it, in
any project of its uv workspace, or in a project it depends on by a local path; nor when such a path
is a wheel, an sdist or a folder this view has not read as a project. The project's details say
which file.

**Nor is a uv project for which uv may read a file this view did not read.** That is a `uv.toml`, or
a `pyproject.toml` with a `[tool.uv]` table that is not the project's or its workspace root's, in
its folder or any folder above it up to the root of the disk; a workspace member this view did not
read as one (in a skipped folder, hidden from VS Code's search, unreadable, or with no `[project]`
table); a `members` list it cannot follow; or a workspace larger than it reads. The view decides
which of your credentials to hold back from the files it reads, so it changes nothing when uv could
read another. A `uv.toml` inside the workspace that the view found is read for its indexes, and does
not stop a change. This can refuse a workspace that uv itself would accept; the project's details
say which file and what to do.

**Nor is a uv project that names a package by address.** A wheel, an sdist or a git repository named
by address can do the same in its own metadata, which this view cannot see before uv fetches it. So
a uv project, and its whole uv workspace, is not changed, and gets no Create uv.lock, when it or a
project it depends on by path has a requirement like `beta @ https://…`, `gamma @ git+https://…` or
`lib @ file:///…`, or a `[tool.uv.sources]` entry with a `git` or `url`. Packages from an index are
unaffected. The project's details say which file; lock such a project in a terminal if you trust
every address it reaches.

## The environment uv and Poetry get

**uv and Poetry get only the environment variables they need.** A change runs them with your `PATH`,
your home and configuration folders, the locale, your proxy and certificate settings, and the `UV_*`
and `POETRY_*` settings this view reads, not your whole environment, so an unrelated secret such as
a cloud key or a GitHub or publishing token never reaches them. A setting you keep only in the
environment and that is not on the list (a resolution policy such as `UV_EXCLUDE_NEWER`, extra
`UV_FIND_LINKS`, `SSL_CLIENT_CERT`) is not applied to a change made here; the same setting in your
`uv.toml` or Poetry's `config.toml` is. A Poetry git dependency over SSH that needs your SSH agent
fails from the view. The full list is in the
[Python design](../architecture/python-manager.md#what-the-environment-holds).

## PyPI and OSV

PyPI's summary, licence and links are asked of `pypi.org` only for a package that is asked of PyPI
alone. Every request identifies this extension and how to reach its maintainers. **Refresh** asks
again.

OSV is asked at `api.osv.dev`, an address no setting or repository can change, about the packages
that are asked of PyPI alone and each version of them in use (a name any other index is asked for is
never sent, and says so), by name and version and nothing else, a hundred at a time, and only in a
workspace you trust. Each record is read and checked against your version here rather than taken on
trust; one that records only commits cannot be compared with a version, and says so.

## Known limits

The [design](../architecture/python-manager.md#limits) gives the reason for each limit, and
[Known limits](../known-limits.md#python) says what you can do about the ones you are most likely to
meet.

- **Some uv workspaces are not changed** that uv itself would accept, and neither is a very large
  one: see [What stops a change](#what-stops-a-change).
- **uv's Python is the one on your `PATH`**, and Poetry's is its own
  ([Which Python each tool uses](#making-changes)).
- **A Poetry project whose `poetry.toml` sets `virtualenvs.options`, or whose name is not a plain
  package name, is not changed**: see [What stops a change](#what-stops-a-change).

- **A package from another index than PyPI** has no summary, licence or links and no vulnerability
  check: PyPI and OSV are not told its name.
- **A workspace `uv.toml`** and a flat index (`--find-links`) are not read, so what depends on one
  is named and not looked up. A keyring is never asked for a lookup, and `.netrc` and Poetry's
  `auth.toml` only when [a setting of your own](#settings-that-widen-where-a-credential-goes) says
  so.
- **A requirements file whose index cannot be known** is listed and not looked up: one whose index
  line uses `${…}` or a short form of an option, or that has a `-r` or `-c` line, since the file it
  names may set the index and is not followed.
- **A requirements file is looked up as pip would look it up.** If you install it with
  `uv pip install -r` and keep the index only in a `uv.toml`, uv reads that file, but the view does
  not use it for a requirements file, so the names are asked of PyPI or your pip indexes. Put
  `--index-url` in the requirements file instead.
- **Adding and removing an index** is done in the file that declares it.
- **An update is a comparison, not a resolution.** The view compares versions and the floor of
  `requires-python`; your tool resolves the whole graph, and can refuse what the view offers.
- **An advisory is about a version, not about the code you call.**
- **Search**: Browse is an exact name.
- **PDM, Hatch, Pipenv, conda, `setup.py`, `setup.cfg`, `.in` files, `constraints.txt` and
  `pylock.toml`** are not read.
- **Dynamic dependencies** (`dynamic = ["dependencies"]`) are known only to the project's build
  backend, which the extension never runs, so such a project lists none.
- **A marker is shown, not evaluated**, and the extras of a dependency are shown, not chosen.
