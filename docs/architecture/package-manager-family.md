# Package manager family

Top Marks Package Managers is a family of focused VS Code extensions, one per ecosystem, rather than
one extension that handles every ecosystem. This page describes what the managers share: the product
boundary, the repository layout, the shared container, the code in `src/family/`, the rule every
manager keeps before the workspace is trusted, how a program is chosen and run, how a file is
written, and the conventions of the views. Each manager's own design is linked from
[Tabs by ecosystem](#tabs-by-ecosystem). The trust boundaries themselves (what a repository
controls, what the user controls) are owned by [SECURITY.md](../../SECURITY.md).

## Design

Each manager owns its domain model, message protocol, project discovery, version rules, source
configuration and write operations. Shared code is limited to presentation and VS Code
infrastructure that has the same meaning in at least two managers. The NuGet extension was the first
and is the reference implementation, not a generic superclass.

Ecosystems differ in ways a common interface would hide: how a version is ordered, where a
credential comes from, which tool may change a manifest. One extension per ecosystem also lets a
user install only what they use, and lets each be released on its own.

## Product boundary

Every manager provides the parts its ecosystem can support honestly:

- discover all relevant projects or workspace members;
- list direct dependencies and their declared and resolved versions;
- identify compatible updates and known vulnerabilities;
- search configured registries and show package details;
- install, update and remove dependencies through ecosystem-correct operations;
- keep workspace trust, secret handling and stale-write protections; and
- explain an unsupported or ambiguous operation instead of guessing.

Capabilities are compositional: a tab is offered only where the ecosystem has the concept.

## Tabs by ecosystem

Every view uses the same chrome and row layout, and every manager has the same six tabs: Browse,
Installed, Vulnerable, Updates (with **Update all**), Consolidate (packages declared at different
versions across projects) and Sources. What each tab can do follows the ecosystem:

| Manager                             | Browse                                                                         | Sources                         |
| ----------------------------------- | ------------------------------------------------------------------------------ | ------------------------------- |
| [NuGet](nuget-manager.md)           | Searches the configured sources                                                | Add, enable, disable and remove |
| [JavaScript](javascript-manager.md) | Searches the npm registry                                                      | Registries in `.npmrc`          |
| [Composer](composer-manager.md)     | Searches Packagist                                                             | Composer repositories           |
| [Cargo](cargo-manager.md)           | Searches crates.io                                                             | Registries in Cargo's config    |
| [Go](go-manager.md)                 | Looks up one module path, because the module proxy protocol has no search      | Read-only                       |
| [Python](python-manager.md)         | Looks up one name, because no index has a search an extension can use          | Read-only                       |
| [Maven](maven-manager.md)           | Searches Maven Central by name                                                 | Read-only                       |
| [Dart](dart-manager.md)             | Searches pub.dev's most used names on this machine, and looks up an exact name | Read-only                       |

Each manager's design says what its tabs do and why.

**Text behind a button, not a hover.** A tooltip cannot be reached from the keyboard or by touch, so
anything the user has to be told goes behind a shared disclosure (`webview/disclosure.ts`): a real
button with `aria-expanded` and `aria-controls`, whose panel opens in place, stays open until closed
and closes with Escape, which returns the focus to the button. The advisories in a package's details
are an accordion built on it: the header says the worst severity in words, and a badge and an edge
carry it in colour, so the warning is complete while closed. Every manager warns about the
advisories of the installed versions (`webview/advisories.ts`), whatever version is chosen in the
picker. What a `title` may be is in [Tooltips](#tooltips).

**Long lists behind Show all.** A sentence or row that names packages, projects or modules names the
first five and how many more, and keeps the whole list behind a **Show all N** control under it
(`webview/nameList.ts`). A workspace can name hundreds, and one sentence holding them all pushed the
rest of the view out of sight. The control is a native `<details>`, not the shared disclosure: it
sits inside rows, source lines and advisory entries that hold no app state, and the browser already
gives it a keyboard control that a screen reader calls a button, expanded or collapsed. Which lists
are open is kept by key across redraws, and the focus comes back to the summary. A place that holds
only text (a row's `aria-label`) gives the first five and the count, and the details list the rest.

The chrome above the list gives space back where it has nothing to do, by rules in
`src/family/webview/shell.ts` and `chrome.ts`:

- On **Sources**, and while a package's details are open, the toolbar and the vulnerability banner
  are hidden: neither is about what is shown.
- **Browse** leaves the banner out, as it lists what can be installed, not what is.
- The project picker is not drawn for a workspace with one project.
- The way back from a package's details is an icon in the title row (`webview/detailsHeader.ts`).
- A **filter** button in the view's title bar hides the search box, the project picker and **Include
  prerelease**, or shows them again. Hiding forgets the search text and nothing else: the project
  and the pre-release choice stay as the user set them, because clearing pre-release would change
  what Updates offers. Browse always has its toolbar, so the button is not offered there.

## Repository layout

The repository root is a private workspace, not an extension. It owns the tooling that builds, tests
and packages the suite, and each extension is a self-contained folder under `extensions/`:

| Folder                                   | Extension                                                 |
| ---------------------------------------- | --------------------------------------------------------- |
| `extensions/nuget-package-manager/`      | Top Marks NuGet Package Manager                           |
| `extensions/javascript-package-manager/` | Top Marks JavaScript Package Manager                      |
| `extensions/composer-package-manager/`   | Top Marks Composer Package Manager                        |
| `extensions/cargo-package-manager/`      | Top Marks Cargo Package Manager                           |
| `extensions/go-package-manager/`         | Top Marks Go Package Manager                              |
| `extensions/python-package-manager/`     | Top Marks Python Package Manager                          |
| `extensions/maven-package-manager/`      | Top Marks Maven Package Manager                           |
| `extensions/dart-package-manager/`       | Top Marks Dart Package Manager                            |
| `extensions/package-manager-container/`  | Top Marks Package Managers (the suite's shared container) |

Each extension is packaged and versioned alone, with its own manifest, README, icons and build
output. Shared source lives in `src/family/`, the one folder that is not an extension, and each
extension's bundle imports it directly.

Names follow one form so the suite reads as a set: **Top Marks _Ecosystem_ Package Manager**, folder
`<ecosystem>-package-manager`, extension ID `top-marks-<ecosystem>-package-manager`, and settings
and commands under `topMarks<Ecosystem>PackageManager`. All icons come from one generator
(`scripts/generate-icons.mjs`) that varies only the mark on the package's left face. A manager's
mark is a letter, not the ecosystem's logo, because those logos are trademarks.

## Shared container

A small container extension owns one **Top Marks Package Managers** Activity Bar container. Each
manager contributes its own movable view to it and lists the container as an extension dependency,
so installing any manager installs the container.

### Collapsed to begin with

Each manager's view sets `"visibility": "collapsed"`, because every view spends about 140px before
its first row (see [Vertical space](#vertical-space)), and three open views leave almost no room for
packages. VS Code shows the only view of a container expanded and without a header whatever its
`visibility`, so one manager is open and two or more start collapsed.

- It is the **initial** state only. Once the user collapses, moves or hides a view, VS Code keeps
  their layout. **Reset View Locations** shows the initial one again.
- A collapsed webview view is not resolved until it is opened, so a manager's first lookup may wait
  until its view is first opened.

`src/family/test/manifests.unit.test.ts` pins the container's title and each view's visibility.

### Running from source

The launch profiles use VS Code's own `extensionHost` debugger, with one
`--extensionDevelopmentPath` per extension: the container, then the managers to run. The container
must be among them because every manager depends on it.
[CONTRIBUTING.md](../../CONTRIBUTING.md#set-up) lists the profiles.

## Extraction rule

There is no universal package-manager interface. Code moves into `src/family/` only when at least
two managers have the same responsibility with the same meaning, and usually when a third would
otherwise copy it. Manager state, messages, version comparison, manifests, registries and changes
stay with each manager unless a narrow, stable contract is proven.

Some code has the same shape in several managers but not the same meaning, and stays where it is:

- **The registry lookup key.** Cargo and Composer key a lookup by package and registry, because a
  project names which registry a package comes from; Go asks one chain of proxies for every module.
- **The TOML reader and the workspace member pattern.** The Python manager uses copies of Cargo's.
  They will move when a third manager needs them.
- **Each manager's repositories and indexes.** Go's module proxy, Python's index client and Maven's
  repositories all attach a credential only to an address below their own, but what a source is and
  where its credential comes from differ.
- **Command lines and orchestration.** The verbs, flags and name rules are each ecosystem's own.
- **The apps.** Several webview app methods are the same text in two managers, but each reads its
  own state, so sharing them would need a base class, which this rule rules out.

### Extracted so far

The extension host side, in `src/family/extension/`:

- `webviewHtml.ts`: the webview document and its content security policy (see SECURITY.md);
  `webviewView.ts` and `webviewMessage.ts`: hosting a view, and validating each message with the
  manager's own validator before it is handled.
- `http.ts` and `transport.ts`: the HTTP client and the one way onto the network, over Node's `http`
  and `https`. Every manager's requests go through them, NuGet's feed client included.
  [Before the workspace is trusted](#before-the-workspace-is-trusted) says what they enforce.
- `localHosts.ts`: the hosts that mean "this machine", `isSecureOrLocal`, and where an address is
  (this machine, a private network or elsewhere) for the redirect rule.
- `executable.ts`, `pathEntries.ts`, `commandRunner.ts` and `arguments.ts`: choosing, finding and
  starting a program ([Choosing a program](#choosing-a-program)).
- `discoveryExcludes.ts` and `workspaceSearch.ts`: how every manager finds its project files
  ([Workspace folders](#workspace-folders)).
- `projectCap.ts`: `MAX_PROJECTS`, the 1,000 project files a manager reads, the search limit one
  past it (so a repository past the cap is noticed, never cut silently), and `capProjects`, which
  keeps the first 1,000 by path and words the warning. Every manager uses it. Two choices are the
  managers' own:
  - **Cargo reads none past the cap** (`noneWhenOver`). A manifest left out could be the workspace
    root of one that was read, and the root decides which `Cargo.lock` a change writes and restores
    on failure, so a partial list would be a guess
    ([Cargo: finding projects](cargo-manager.md#finding-projects)).
  - **Python counts its two kinds together**, as NuGet counts `.csproj`, `.fsproj` and `.vbproj`
    together: each `pyproject.toml` and each requirements file is a project of its own, and a view's
    messages name at most 1,000 projects, so a change across every listed project still fits.
- `fileWrites.ts`, `symbolicLink.ts` and `workspaceFolder.ts`: the one writer for a file a manager
  edits itself ([Editing a file no tool edits](#editing-a-file-no-tool-edits)), and the rule that
  only `file:` workspace folders count.
- `fileText.ts`: `readTextUpTo`, which reads a file to at most one byte past a reader's bound, so a
  file that is too large is never read whole. The bound is held by the bytes read, not the size the
  file reports, and a file is opened without waiting, so a named pipe at its name is refused.
- `xmlScan.ts`: the position-aware XML scanner that NuGet's and Maven's editors splice their edits
  with, so every byte outside an edit is the file's own.
- `sourcePlace.ts` and `toolOutput.ts`: what a source row says about where a source is, the masking
  of addresses in messages, and the filter for what a tool prints ([Source rows](#source-rows)).
- `osvClient.ts`, `osvRecords.ts`, `auditRun.ts`, `auditResults.ts` and `cvss.ts`: the client for
  the OSV advisory database, which is the only place that names `api.osv.dev`, a record reader that
  each manager gives its own name and version rules, the batched round of checks, and CVSS v3
  scoring. Which packages may be sent to OSV stays each manager's rule. NuGet, JavaScript and
  Composer use their registries' own advisories instead.
- `netrc.ts`: the one reader of the user's `.netrc`, used by Go and Python. Where the file is and
  how an entry is matched stay each manager's.
- `glob.ts`: pattern matching in time bounded by the product of the two lengths, since a repository
  chooses its patterns.
- `links.ts`: a link is kept only if it is `http:` or `https:`.
- `holds.ts`: the hold store over the workspace's storage, and the rule that a hold covers its share
  group ([Choosing updates and holding packages](#choosing-updates-and-holding-packages)), and
  `hostHolds.ts`, each host's one way to use them.
- `knownProjects.ts`: a change from the webview names projects by URI, and runs only if every one is
  a project the host's latest discovery found; one it does not know refuses the whole change.
- `concurrency.ts`, `coalescedPoster.ts`, `steppedRun.ts`, `userInteraction.ts` and
  `filtersButton.ts`: queues and limits, one state post per pause, the step loop of a change
  ([Cancelling a change](#cancelling-a-change)), prompts and notifications, and the filter button's
  context keys.

The webview side, in `src/family/webview/`: the bootstrap and message loop, safe element creation,
the shell, the tab strip, the package row and list, the source row, the details' project list, the
disclosure and advisories, the notice of unchecked packages, the Show all list of names, the rule
for answering a search or details request, `changeState.ts`, `selection.ts` (the tick boxes, Select
all, Update selected and Hold), and `scopeUris` in `shell.ts`: a bulk change is sent for the picked
project or every project, never more than `MAX_SCOPED_PROJECTS` (`src/family/projectScope.ts`), past
which the view says to pick a project instead. `src/family/severity.ts` holds the severity order for
both sides, and `media/main.css` is the one stylesheet, which each extension's build copies so the
views cannot drift apart.

## Before the workspace is trusted

Every manager keeps one rule until the workspace is trusted:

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

What a user can rely on: until you trust the folder, nothing of yours is sent.

Why each point:

- **Points 1 and 2.** Opening a folder is not consent to run it. A repository can name any address,
  so a source it names could learn who opened it and what they asked for.
- **Point 3.** A credential is the user's, and before trust the user has not said the repository may
  cause it to be used.
- **Point 4.** The names a project declares are what a stranger browsing the registry would ask
  about; nothing else of the user's leaves the machine.
- **Point 5.** A private source asked without its credential may say "not found" for a package it
  has. Passing the name on to the public registry would then send a private name to the public, and
  could install a public package of the same name in its place.
- **Point 6.** An advisory database is a third party that is not where packages come from. Asking it
  before trust would be useful, but would tell one more service what the project uses.

How each manager meets it:

| Manager    | How it meets the rule                                                                                                                                                                                                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NuGet      | **Stricter:** it asks nothing before trust. It learns its sources only by running `dotnet`, which reads the workspace's `NuGet.Config`, and asking nuget.org alone would send a private feed's package names there                                                                                   |
| JavaScript | The public registry and the registries of the user's `~/.npmrc`, with every credential withheld; a registry asked without its credential that answers 401, 403 or 404 says to trust the folder to look the package up                                                                                |
| Composer   | Packagist and the repositories of the user's global configuration, with `auth.json` and `COMPOSER_AUTH` withheld; such a repository's answer short of a release (any status, an empty list, an unreadable root) hands the name on to nothing                                                         |
| Cargo      | crates.io and the registries of `$CARGO_HOME`'s configuration, with no token (checked where the token is chosen); a registry that needs one says to trust the folder; OSV only once trusted                                                                                                          |
| Go         | The proxies of the user's own Go configuration, with no credential; a proxy Go would have sent one that answers anything but a success ends the lookup there; OSV only once trusted                                                                                                                  |
| Python     | PyPI and the user's own indexes, with no credential; a withheld credential's 404 ends the lookup; **stricter:** a project that names an index of its own is not looked up at all (except a package its lock says came from PyPI), since its names must not go to PyPI instead; OSV only once trusted |
| Maven      | Central or the user's own mirror and settings repositories, with every credential withheld; a withheld credential's 404 ends the lookup; typed text to `search.maven.org` only; OSV only once trusted                                                                                                |
| Dart       | **Stricter:** the default repository only (pub.dev or the user's `PUB_HOSTED_URL`), with no token, because every other address comes from a workspace file and the user has no configuration that names more; OSV only once trusted                                                                  |

When trust is granted, each manager reads again, with the workspace's configuration in force.

### Redirects and addresses

The last sentence of the rule is kept by the shared client for every request without a credential:
`src/family/extension/http.ts` follows a GET by hand, at most five hops, only to https or to this
machine (`localhost`, `127.0.0.1` or `[::1]`), with no `authorization` header after the first hop,
and never follows any other method. A request that carries a credential asks for the redirect as it
is (`redirect: 'manual'`) and either refuses it (Cargo, Go, Python, Maven, Dart) or decides the
credential again for the next address by host and path (JavaScript, Composer).

A redirect never leads nearer than any address before it in the chain (`mayLeadTo` and `farther` in
`localHosts.ts`): to this machine only from this machine, to a private network only from one or from
this machine, and never back once the chain has left for elsewhere. So a registry elsewhere cannot
have the extension send a request to a port of the user's machine, dev container, router, VPN peer
or cloud metadata service.

- **This machine** is all of `127.0.0.0/8`, `::1`, `0.0.0.0`, `::`, and `localhost` with the names
  under it.
- **A private network** is 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, 198.18/15, fc00::/7,
  fe80::/10, fec0::/10 and 64:ff9b:1::/48.
- An IPv4 address carried in an IPv4-mapped, NAT64 (`64:ff9b::/96`) or 6to4 (`2002::/16`) address
  counts where it ends up.
- An address a registry names in a body (Composer's `metadata-url`, a NuGet service index's
  resources) is held to the place its answer's chain reached (`firstPlace`).
- A name counts as this machine only when it is written as one. A name that connected here may have
  gone through a proxy on this machine, so it counts as a private network at most.

The transport (`transport.ts`) also refuses an address that holds a user name or password, a
protocol other than `http:` and `https:`, and the ports the Fetch standard calls bad. A request ends
after 30 seconds, body and redirects included, and a body over 32 MB is refused (NuGet's feed
client: 20 seconds and 32 MB).

### Proxies

An address written as an IP, or as `localhost`, is judged before anything is sent. A name is judged
on every address it resolves to, in the connection's own `lookup`, so it cannot answer one address
to a check and another to the connection. Whether that lookup is used depends on VS Code's
`http.proxySupport`, which patches every request of the extension host:

| `http.proxySupport`  | No proxy set                                                                                                 | A proxy set                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `off`                | The transport's own agents: names judged, pools kept apart by place                                          | The same: VS Code does not touch the request                |
| `on`                 | The transport brings no agent, so VS Code's direct agent is used: names judged by the request's own `lookup` | The proxy resolves names; only written addresses are judged |
| `fallback`           | The same as `on`                                                                                             | The proxy resolves names; only written addresses are judged |
| `override` (default) | VS Code's direct agent, whose pool every extension shares: names judged by the request's own `lookup`        | The proxy resolves names; only written addresses are judged |

Under `on`, `fallback` and `override` with no proxy, a connection this transport made that reached
this machine or a private network by name is closed after its answer, not kept in VS Code's shared
pool. What cannot be kept under `on` and `override`: a connection another extension left open in
that pool may be reused without a lookup. The transport's tests run it under the real
`@vscode/proxy-agent`, applied as VS Code applies it, in all four modes.

## Running programs

Nothing runs before the workspace is trusted. After trust a manager runs the ecosystem's own tool
for a change, and sometimes `--version` once per program from the extension's own storage folder,
never from a project. The Maven manager runs nothing at all. Each manager's design says which
commands it runs and when.

- A program is started with `execFile` and its arguments, never through a shell (`runProcess` in
  `commandRunner.ts`).
- On Windows, a `.cmd` or `.bat` tool (JavaScript's and Composer's) can only be started through
  `cmd.exe`. `cmdCommandLine` quotes every part and refuses a part that holds a character quoting
  cannot cover (`"`, `%`, `!`, `&`, `|`, `<`, `>`, a line break) or that ends in a backslash. The
  `cmd.exe` is `%SystemRoot%\System32\cmd.exe` by its full path, with `ComSpec` set to that same
  path for the child (`cmdExecutable`), never a bare name.
- Every program is run with `NoDefaultCurrentDirectoryInExePath` set on Windows
  (`withoutCurrentDirectoryLookup`). It keeps `cmd.exe`, and any program that asks Windows whether
  to look in the current folder, from finding a program the project commits. It does not stop a
  tool's own lookup of a bare name, which is why every program here is started by full path.
- A value that is data never starts like an option (`readsAsOption` in `arguments.ts`, and each
  manager's own name and version patterns): `execFile` passes it as one argument, but the program's
  own parser still reads a leading hyphen, and on Windows a slash, as an option.

### Choosing a program

A setting that names the program a manager runs (`dotnetPath`, `composerPath`, `cargoPath`,
`goPath`, `uvPath`, `poetryPath`, `dartPath`, and Dart's `flutterSdkPath`, which names a folder) is
held to one rule, in `executable.ts`, because a program is started in the user's name from a folder
the repository fills:

- **The setting is `machine` scoped**, so a workspace cannot choose it.
  `src/family/test/manifests.unit.test.ts` checks every setting whose name ends in `Path`.
- **A relative path is refused**, with a reason that names the setting: it would be resolved against
  the workspace. `~` and `${workspaceFolder}` are not expanded by VS Code, so they are relative too.
- **Quotes, tabs, line breaks and NUL are refused, and on Windows so is what `cmd.exe` acts on**
  (`%`, `!`, `&`, `|`, `<`, `>`).
- **A path you set is used as written.** It is not checked to exist or to be outside the workspace:
  the setting is your own. On Windows only the Python manager refuses a `.cmd` or `.bat` given as a
  path.
- **A bare name is looked up here, by the PATH rule below, and started by the full path found.** It
  is never left to the launcher: Windows starts a bare name from the working directory before the
  `PATH`, and every one of these programs runs in a project's folder.

JavaScript has one setting per manager (`npmPath`, `pnpmPath`, `yarnPath`, `bunPath`), read for the
manager the project's `packageManager` field or lockfile names; an empty one looks that manager up
by name, by the same rule.

### The PATH rule

`pathEntries.ts` decides which `PATH` entries count. Only an absolute entry outside the project and
every workspace folder counts, judged by name and again once links are resolved. A relative or empty
entry is the project's own folder, and an entry inside a workspace folder is the repository's to
fill. Every manager's runner gives the program it starts a `PATH` of only those entries
(`withPathOutside`), and `findOnPath` looks every program up by them, so what the tool itself then
starts by name (Cargo's `rustc`, pub's `git`) is not the repository's either.

- An entry is judged in the form it is passed on, normalised, so the two cannot differ.
- On Linux and macOS an entry is taken as written: one with a space or a quote before it is
  relative, and dropped.
- On Windows one wrapping pair of quotes is taken off. An entry that still holds a quote, whose root
  is not a drive or a network share, or with a part that ends in a period or a space (which Windows
  opens without it), is dropped.
- On Windows every spelling of `PATH` is filtered, since Windows reads it in any case; elsewhere
  only `PATH`.
- When no entry is left, or there is no `PATH`, the program is not started, and the reason says so:
  an empty `PATH` is read as the current directory, which is the project.

If a tool is not found and folders on the `PATH` were passed over as the workspace's, the message
says so. It usually means the home folder, which holds `~/.cargo/bin` or `~/.local/bin`, was opened
as the workspace.

This rule has two limits, both in [Known limits](../known-limits.md):

- **Shares and mapped drives on Windows.** A share's real path comes back as the share's, and a
  mapped drive's as its share's, never as `C:\…`. So a `PATH` entry of the user's that names a
  workspace folder through `\\localhost\C$\…`, `\\127.0.0.1\C$\…` or a drive mapped to one is judged
  to be outside it, and is kept. A `subst` drive resolves to `C:\…` and is caught.
- **Version-manager shims.** A program found by name can be a shim (`asdf`, `pyenv`) outside the
  workspace that reads the project's own files to choose what to start. The rule cannot see that.
  Setting the tool's path setting to the real program avoids it.

## Workspace folders

A manager reads, writes and runs only in folders on this machine's disk: it takes only `file:`
workspace folders and found files (`localFolderPaths`, `localFolders` and `filesOnDisk` in
`workspaceFolder.ts`). A folder of another scheme, which a committed `.code-workspace` can list,
still has an `fsPath`, which would name a folder of this disk the repository chose. No manager
supports virtual workspaces.

Every manager finds its project files through `findWorkspaceFiles` (`workspaceSearch.ts`), one
search per workspace folder. Passing `workspace.findFiles` an exclude replaces VS Code's own, so the
search builds one exclude glob (`discoveryExcludes.ts`) from three parts: the folders no manager
reads a project from (`.git`, `node_modules`, `.vscode-test`), the manager's own build and vendor
folders, and the patterns that folder's `files.exclude` and `search.exclude` set to `true`. The glob
is one `{…,…}` group, which holds no group of its own, so a user's group is opened into its choices,
and a pattern that cannot be (a comma outside a group, a brace without its pair, more than 64
choices) is left out. A pattern with a `when` clause is left out too, since it depends on a sibling
file.

Workspace settings apply before trust, so a repository can hide its own projects. That only lists
fewer. A file whose presence makes a manager more careful is searched without the user's patterns:
Python's `uv.toml` and `pyvenv.cfg` and Go's `go.work`. A manager that adds such a file passes
`userExcludes: false`.

## Writing files

A manager changes a manifest or configuration file through the ecosystem's own tool where one
exists, and never edits a lockfile itself.

### Editing a file no tool edits

Where no tool edits a file, a manager may edit it itself only with an editor that cannot write
anything but the change asked for: a few line operations (replace one value, add one entry, remove
one). Each result is read back by the reader the manager already trusts and compared with the
document the edit means; a difference, a parse error, or more than one place the change could go
refuses the change. The editors are JavaScript's `.npmrc` editor (`npmrcEdit.ts`), Cargo's
`tomlEdit.ts`, Maven's `pomEdit.ts` and NuGet's project editor (`projectEditor.ts`).

Each writes through the one family writer, `fileWrites.ts`, which:

- writes only a `file:` location inside a workspace folder once every link on the way is resolved,
  so a folder the repository committed as a link (a `.cargo` pointing at `~/.cargo`) cannot carry a
  write outside it;
- never writes through a symbolic link at the file's own name (`isSymbolicLink`);
- never writes over unsaved editor changes;
- reads a file to be edited (`readEditableText`) only if it is UTF-8 that writes back as the same
  bytes; NuGet reads its own files and passes their bytes, in each file's own encoding;
- writes each file through a temporary file beside it and a rename, so a crash leaves the old file
  and a link swapped in after the checks is replaced, not followed; and
- keeps a copy of every file before it is written, read only from a regular file and never through a
  link, and puts every file back, the last first, when a change fails.

Such an editor writes only in a trusted workspace, in a file the host chose, and never the user's
own configuration, which is what a manager trusts to say where a credential goes. Between the checks
and the rename, a process already running as the user could still swap a file for a link. It could
equally write the file itself, so that window is accepted.

### Cancelling a change

A change of several steps can be cancelled between steps, the same way in every manager
(`steppedRun.ts`). A step is one command in one project, or the files that must be written together
(NuGet: a project and the central file its reference takes its version from). The progress
notification offers Cancel only when there is more than one step.

**A step under way is never stopped.** Cancel is checked before each step: the step under way
finishes, the rest are not run, and the result is a warning that says how many were left. A running
step is not stopped because `execFile` is given no signal, `cmd.exe` on Windows is killed without
its child, and Composer can roll back only on SIGINT, which Windows lacks.

A write that fails still restores every file already written by the change. So cancelling is the
only way to end with some steps done and others not, and the warning says so.

## Choosing updates and holding packages

Every manager's **Updates** tab has a tick box on each row, **Select all** and **Update selected
(N)** beside **Update all**, and every package's details can **Hold** it (every manager's but
Maven's, whose holds come in a follow-up). The shared parts are `src/family/webview/selection.ts`
and `src/family/extension/holds.ts`; each manager decides which rows can be chosen (those its own
Update all would move) and what an update sends.

- **Update selected is Update all for the chosen rows.** It sends the same message, with the same
  rules (only the lock, only within a constraint, not a pin), for fewer packages. Which rows are
  chosen is the view's own state. A tick on a row a filter hides is kept, but only rows shown are
  sent or counted, so "Update selected (N)" is always what a click sends; a held row is never sent.
- **A hold is per project and package**, as the owner chose, and lives in the workspace's own
  storage (VS Code's `workspaceState`), one list per manager. It lasts across reloads, writes no
  file in the repository and is not shared with a team. A package is matched by the manager's own
  canonical name (NuGet and Composer lower-case, Python normalises, crates.io treats `-` and `_` as
  one), so writing it differently does not slip a hold.
- **The host owns holds** (`ManagerHolds` in `hostHolds.ts`, over `holds.ts`): each holding
  manager's `setHold`, the marks the view shows, the packages a bulk change plans from, and the
  check after a run go through it. A new hold is accepted only for a project of the latest discovery
  and a package the host lists there; a release always is. The stored list is read as untrusted:
  each entry is checked, its name put in canonical form again, and one the manager's rule refuses is
  dropped; every comparison goes through that one guarded step, so a name the rule refuses is never
  held and never throws. At most 1,000 holds are kept; when that is full, holds on a project or
  package no longer listed make room before a new hold is refused. Until then a hold outlives its
  package, so a package removed and added again later is held again.
- **A held package is left out of Update all, Update selected, its row's Update and Consolidate.**
  Installing a version chosen in its details still works: that is an explicit choice. The host
  leaves held installs out of every such plan itself; the view's marks are only presentation.
  NuGet's Consolidate and Updates rows install through the details, so that install says which tab
  it came from and the host leaves held projects out of it, naming each one it leaves. Holding needs
  no trust, since it only narrows what a change may touch.
- **A hold covers what shares a write with the held project.** Members of a Cargo, uv, pub or
  go.work workspace share one lock or build list, JavaScript workspace members share the lockfile
  above them (a member with a stray lockfile of its own is a group of its own, and projects with no
  lockfile above them share nothing), and projects that take versions from one NuGet
  `Directory.Packages.props` change together, so changing one would move the held one too. Each
  manager names the group (`workspaceShareGroup`, `projectShareGroup`); an install in a group that
  holds the package is marked held through it, and Release is offered only where the hold is the
  project's own. Maven has no holds yet: an edit there can reach a held declaration in more ways
  than a share group can name (a property, a parent's management, a BOM imported at a property), so
  its holds come in a follow-up, with a check that asks the resolver. Until then the Maven view has
  tick boxes and Update selected but no Hold, and Update all and Consolidate behave as before.
- **A tool can still move a held package.** Holding keeps a package out of the changes chosen here,
  not out of what a tool resolves while it makes another: Go's minimal version selection can raise a
  held module that another requirement needs, and `cargo`, `npm`, `uv`, `pub` and `composer` can
  move a held package in the lock as they resolve. After each run the host compares, for each held
  package and project, the versions it reads back with those before (a set, since a project can
  declare a package twice) and, if they changed, says which, from and to; it undoes nothing. The
  package and projects an explicit install chose are not compared: moving them was the point. Maven
  and NuGet edit only the files they are asked to, so they run no such check.
- **What it looks like.** A held row says **Held** in a badge, as text, has no tick box, and its
  Update is disabled with the hold as the row's note. The tick boxes are native checkboxes, each its
  own Tab stop and named "Select _package_" (Maven by `group:artifact`); Select all is mixed while
  some are chosen; "Update selected (N)" carries its count as visible text, so disabled at none it
  needs no tooltip. The details say whether the package is held here, partly or through a shared
  lock, as a live status, with one button that holds it (the rest, when partly held) or releases it.
  It keeps one key whatever it says, so focus stays on it when the view is drawn again.

## The views

### Source rows

One rule for every manager's Sources tab, because a source's address and the files that declare it
are where credentials live:

- **Where a source is, the host decides; the webview is told only the result.** An address is shown
  as its host (with its port), and a local source as its folder (`placeOfSource` in
  `sourcePlace.ts`). User info, path, query and fragment are never shown and never sent to the
  webview, because any of them can hold a credential. An address that does not parse is shown as
  **Address not shown**.
- **Messages carry no address either.** Text from a tool or a library passes through
  `maskAddresses`, which reduces each address in it to its host, and every error reaches a
  notification, the webview or a log through `toErrorMessage`. What a tool prints into the output
  channel passes through `filterToolOutput` (`toolOutput.ts`): each address reduced to its host, and
  the value of a `token=`, `password:`, `_authToken`, `Authorization:` or `Bearer` form hidden. The
  rest is left as the tool wrote it, since the channel is the only record of what a command did.
- **Two sources on one host are told apart by their name, not their address.** A row is named for
  what the file calls it, and shows the file that declares it. **Open** shows the rest.
- **The webview never sends a path.** A message names a row or a file the host listed, and the host
  works out which file that is.
- **A button that opens a file that can hold a credential is described by one note.** Every **Open**
  button points `aria-describedby` at one disclosure beside the Sources heading, which says that the
  file can hold credentials and opening it shows them. The view cannot stop the file being shown, so
  the warning is all it can do.

### Tooltips

A `title` is a hover. The keyboard cannot reach it, touch does not show it, and a disabled button
cannot take the focus at all. So **a `title` may stay only if it repeats visible text, or is the
accessible name of an icon-only control.** Anything else the user needs (why a button is disabled,
what a bulk action leaves out, why a version is unknown) is visible text, or is behind the shared
disclosure.

- **A disabled button's tooltip is only a reason the view also says as text** (`titleReason` in
  `webview/changeState.ts`). A manager with no such reason gives the button no tooltip.
- **A path is not a hover.** `projectLabel` puts a project's path in the text, only where two
  projects have the same name.
- A row's marks (deprecated, vulnerable, not checked), the project count, the installed versions and
  the publisher keep a tooltip as a gloss: each has an accessible name, and the package's details
  say the same in text.

`assertDisabledTitlesShown` (`src/family/test/support/disabledTitles.ts`) holds the first rule in
every manager's webview test. It draws the view untrusted, busy and blocked, on every tab and with a
package open, and fails, naming the button, when a disabled button has a title that is not visible
text.

### Vertical space

A sidebar is short, and every view spends part of it before the first row. Measured with
`npm run audit:contrast` ([how](../standards/testing.md#contrast-and-layout-audit)) at 300px wide:

| Region                                              | Height | Where it shows                                                                  |
| --------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| Toolbar: search, then project picker and prerelease | 74     | The list tabs; 63 on Browse; none on Sources, in details or with filters hidden |
| Project picker within it                            | 32     | Only with more than one project                                                 |
| Tab strip                                           | 26-27  | Every tab, details included                                                     |
| Vulnerability banner                                | 24     | Installed, Updates and Consolidate only                                         |
| Status or progress notice                           | 19-24  | Each one that applies, stacked                                                  |
| List heading with Update all                        | 24     | Updates and Consolidate                                                         |
| Package row                                         | 66     | Each row (67 in Browse)                                                         |

The advisories in a package's details are one line, an accordion header, until opened. Progress
notices stay rather than becoming a thin bar, because they say what is running and disappear on
their own.

### Contrast

The views take every colour from the active theme, and are checked against WCAG 2.2 level AA in all
eight built-in themes by an audit that renders the real views
([how](../standards/testing.md#contrast-and-layout-audit)). Several of VS Code's own colours are too
faint for what the views use them for, so the rules, at the top of `media/main.css`, are:

- **Secondary text is the page's text colour.** `--vscode-descriptionForeground` is under 4.5:1 in
  some themes. Hierarchy comes from size and weight, and nothing that carries meaning uses
  `opacity`.
- **The edge of a field is drawn from the text colour,** since the theme's input borders are under
  3:1 against the sidebar in most themes. A high-contrast theme keeps its own `contrastBorder`.
- **Warnings and errors use the list's warning and error colours,** which are made for text, rather
  than the editor's, which are too faint on light themes.
- **A state is said in words.** A source is **Enabled** or **Disabled**; the dot beside it is hidden
  from assistive technology.
- **A hovered control keeps a readable pair.** The audit measures every control and row under the
  pointer as well.
- **A spinning icon stops when the user asks for less motion** (`workbench.reduceMotion`), and stays
  as a still arc.

Add a scenario to the audit's fixture when a view gains a state, so the audit sees it.

### Keyboard focus

- **One focus ring, drawn from `--vscode-focusBorder`.** A filled button's ring stands 2px off it;
  controls that sit flush in a row or strip keep the ring inside, where it cannot be clipped.
- **Opening a package moves focus to the details' way back, and closing returns it to the row that
  opened them** (`DetailsFocus` in `webview/chrome.ts`).

### The tab strip

The six tabs need about 590px, more than a side panel gives. `renderTabStrip`
(`src/family/webview/chrome.ts`) draws them for every manager with overflow, VS Code's own pattern
for panel titles:

- **Nothing scrolls.** The tabs that fit stay as tabs, and the rest go, in order, into a menu behind
  **⋯** at the end of the row. A pure `fitTabs` decides.
- **The selected tab is always in the row,** so the panel is always named by a tab on screen.
- **A count that asks for action is never out of sight.** While Vulnerable or Updates is behind ⋯,
  the button carries its count, and its name says them in words ("More package views, 2 vulnerable,
  3 updates"). Vulnerable's count is in the error colour.
- **It is the WAI-ARIA tabs pattern.** The tablist is one Tab stop; ←/→, Home and End move between
  the tabs in the row. ⋯ is a menu button beside the tablist, with `menuitemradio` items.
- **The ⋯ menu is the one thing that floats over the rows.** It is a chooser, not information, and
  closes when a view is chosen, on Escape and on a click away. Anything that holds information opens
  in place.

## Limits

What the managers share cannot do the following. Each user-facing limit is also in
[Known limits](../known-limits.md), with what to do about it.

- **The PATH rule's two limits:** shares and mapped drives on Windows, and version-manager shims
  ([The PATH rule](#the-path-rule)).
- **Proxies.** Behind a proxy that VS Code uses, the proxy resolves names, so only an address
  written as an IP or `localhost` is judged before the request is sent ([Proxies](#proxies)).
- **The output filter knows common shapes.** A secret a tool prints in another shape is not hidden.
- **Only `authorization` is dropped after the first redirect hop.** No manager sends another header
  that carries a credential on a request that follows redirects.
- **VS Code 1.116 or later is required** by every extension (`engines.vscode` is `^1.116.0` in each
  manifest). An older VS Code does not load them.

## Releases

`publish.yml` makes a release to the Marketplace and Open VSX with each registry's trusted
publishing, so no publishing token is stored; how, and the policy each needs, is in
[Releases](../../CONTRIBUTING.md#releases),
[Trusted Publishing](../../CONTRIBUTING.md#trusted-publishing) and
[Open VSX](../../CONTRIBUTING.md#open-vsx).
