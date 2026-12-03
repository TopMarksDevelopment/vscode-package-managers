# NuGet manager design

The NuGet manager (`extensions/nuget-package-manager`) manages `PackageReference` items in .NET
projects. It reads and edits the MSBuild files itself, asks NuGet V3 feeds and local package folders
about packages, and runs the .NET CLI (`dotnet`) only to learn and change package sources. It is the
reference implementation of [the package manager family](package-manager-family.md), which describes
what every manager shares. How to use it is in
[its README](../../extensions/nuget-package-manager/README.md); how sources work is in
[NuGet sources](../nuget-sources.md). Paths below are relative to the extension's `src/` folder.

```mermaid
flowchart LR
  View[WebviewView] <-->|Validated messages| Host[Extension host]
  Host --> Discovery[Project discovery]
  Discovery --> Parser[MSBuild read model]
  Discovery --> Resolution[Central package resolution]
  Host --> Operations[Package operations]
  Operations --> Editor[Position-aware MSBuild editor]
  Editor -->|Re-parsed and verified| Parser
  Host --> Feeds[Feed service]
  Feeds --> V3[NuGet V3 over HTTPS]
  Feeds --> Local[Local folder feeds]
  Host --> Dotnet[dotnet nuget CLI]
  Dotnet -->|Read| Config[Effective NuGet.Config hierarchy]
  Dotnet -->|Write| WorkspaceConfig[Workspace-root NuGet.Config]
  Host -->|Serializable state| View
```

## What it does

The view has the family's tabs: Browse, Installed, Vulnerable, Updates, Consolidate and Sources. It
lists every package reference in the workspace's `.csproj`, `.fsproj` and `.vbproj` files, checks
them against the enabled feeds for updates, deprecation and vulnerabilities, and installs, updates,
consolidates and removes packages. On a trusted workspace's startup it can raise one notice for new
vulnerabilities, then one for new updates, and, if the user asks for it, a periodic reminder about
packages from local folders, which carry no vulnerability data.

The code is split by reason to change:

- `extension.ts` owns activation, commands and file watchers. The extension activates when the
  workspace holds a project file, but loads nothing until the view opens or the startup checks run.
- `extension/projects/` finds project files, reads MSBuild XML, resolves central package management
  and edits package items. File access goes through the `ProjectFileSystem` port, so the logic runs
  in unit tests without VS Code.
- `extension/packages/` owns NuGet version rules, update, consolidation and advisory state, licence
  acceptance, startup notices, and the planning and applying of package changes.
- `extension/feeds/` asks package sources. Each feed declares what it can report: a V3 feed reports
  deprecation and vulnerabilities, a local folder does not, and neither pretends otherwise.
- `extension/sources/` runs `dotnet` and parses its English output.
- `extension/view/` connects these services to the webview and owns prompts through the
  `UserInteraction` port.
- `shared/` holds the serializable view model and the message protocol, with a runtime check of
  every message the webview sends. `webview/` renders that state and sends intent messages; it
  cannot read the workspace, start programs, contact feeds or reach secrets.

The extension host treats webview messages as untrusted. A package ID must match NuGet's ID rules
(`shared/packageId.ts`), a version must parse as a NuGet version, and a project or file must be one
the latest discovery reported; anything else is refused. Package icons are fetched by the host,
checked by their first bytes to be PNG, JPEG, GIF, WebP or ICO, and sent as `data:` URIs, so the
webview never contacts a feed or an icon host. SVG is refused because it can carry script.

## Finding projects

Projects are found with `**/*.{csproj,fsproj,vbproj}`, skipping `.git`, `node_modules`, `bin` and
`obj`. Only a workspace on a file system is supported; virtual workspaces are not. Discovery and
reading take every project file VS Code's search returns, whatever its scheme, through VS Code's
file system; only a `file:` location is written, and `dotnet` runs only in a folder on this disk.

MSBuild imports `Directory.Build.props`, then `Directory.Packages.props`, then evaluates the project
body, so a later unconditional `ManagePackageVersionsCentrally` wins. The resolver follows that
order and ignores conditional property definitions, which cannot be evaluated without MSBuild.

For each project, discovery walks up to the root of the file system for the nearest
`Directory.Build.props` and `Directory.Packages.props`, as MSBuild does, so a file above the opened
folder is found. When a `Directory.Packages.props` imports the next one above it, both are read (at
most eight deep) and the nearer definition of a package wins. `VersionOverride`,
`GlobalPackageReference` and `$(Property)` versions are resolved for display, and the restore errors
NuGet would raise (NU1008, NU1010) are shown on the reference. A file above the workspace that
cannot be read is treated as absent, as MSBuild's search does.

`PackageReference Include` items in the nearest `Directory.Build.props` are listed for every project
below it, unless the project references the package itself. `Update` items there are ignored, since
MSBuild evaluates them before any project item exists.

A property is filled into a version for display only: at most eight levels deep, and while the
result stays under 1,000 characters. Properties that name each other many times over would otherwise
grow a version exponentially; one that would is left as written and treated like any other property
version.

## Before the workspace is trusted

NuGet is stricter than [the family rule](package-manager-family.md#before-the-workspace-is-trusted):
it asks nothing and runs nothing. The rule would let it ask nuget.org and the user's own sources,
but NuGet learns its sources only by running `dotnet`, which reads the workspace's `NuGet.Config`
and `global.json`. It has no way to learn the user's sources without running a program in the
repository, and asking nuget.org alone would send a private feed's package names there.

Before trust the view lists projects and their references, read from the project files and the
`Directory.*.props` above them. Source discovery returns no sources (`discoverNugetSources`), and
lookups, search, details, source changes and package changes each say that the workspace must be
trusted first (`PackageManagerViewProvider`).

## Once trusted

### Running dotnet

`dotnet` runs for source discovery (`nuget list source --format Detailed` and `nuget config paths`)
and for the source actions (`nuget add`, `enable`, `disable` and `remove source`). A package change
never runs it. Discovery runs when the view loads, when the startup checks run and when a
`NuGet.Config` changes, not only on a click.

The program is chosen by the family's rules
([Choosing a program](package-manager-family.md#choosing-a-program)):

- `topMarksNuGetPackageManager.dotnetPath` is a `machine` setting, so a workspace's
  `.vscode/settings.json` cannot choose the program. Its value is an absolute path or a command
  name. A relative path is refused, because it would be resolved inside the workspace.
- A name is looked up on the absolute entries of the `PATH` outside every workspace folder, and only
  a `.com` or `.exe` counts on Windows (`resolveDotnet`). `dotnet` is started by that full path,
  with `execFile` and no shell.
- `dotnet` is given a `PATH` of only the absolute entries outside the folder it runs in and every
  workspace folder, so nothing it starts by name is found in the workspace. When no entry is left,
  nothing is started and the reason is shown (`dotnetEnvironment`, `runDotnet`).
- It runs in the workspace folder, so it reads that folder's `NuGet.Config` and `global.json`, which
  can choose the SDK. Only a folder on this disk is used (`localFolders`): a folder of another
  scheme that a committed `.code-workspace` lists never has `dotnet` run there.
- A source name comes from a repository's `NuGet.Config` and an address is typed by the user, and
  `dotnet` has no `--` to end its options, so a value that is empty, holds a line break or starts
  like an option is refused where it becomes an argument (`dotnetArguments.ts`).
- When `dotnet` fails, the message leaves out its command line, which can hold a source's address,
  and reduces any address it printed to its host (`dotnetFailure`).

### Asking feeds

Every enabled source that `dotnet` reports is asked, merged in source order. A NuGet V3 feed over
HTTPS is asked for its service index, search and registration resources; a local folder is read in
both the flat and the hierarchical layout. Plain HTTP and NuGet V2 sources are listed but not asked
(`packageFeedService.ts`).

The feed client (`feeds/httpClient.ts`) sends no credential: each request carries only an `accept`
and a `user-agent` header. A `ClearTextPassword` in a `NuGet.Config` is never read, and an address
that holds a user name or password is never asked. A feed that answers 401 or 403 is shown as
needing authentication. The client follows a redirect by hand, at most five hops, only to HTTPS, to
this machine, or within the origin it asked (which, for an address a service index names, can be a
plain-HTTP origin), and never nearer than the feed's own address, judged on what a name resolves to,
as the family's client does
([Before the workspace is trusted](package-manager-family.md#before-the-workspace-is-trusted)). An
address a service index names (search, registrations, their pages, icons) is held to where the index
came from. An answer is read for at most 20 seconds, across every hop, and 32 MB; an icon for at
most 512 KB.

A local-folder source is read where the `NuGet.Config` says, so a repository can point the view at a
folder on a network share, which on Windows is contacted as `dotnet restore` would contact it. At
most 5,000 entries of its root are read, and a package's manifest and icon are read from the
`.nupkg` up to 1 MB and 512 KB.

Feed requests share a cache that merges identical requests in flight, runs at most eight at once,
keeps successful answers for ten minutes and never keeps a failure, so a retry reaches the feed.
**Refresh** clears it. Search and details requests carry request IDs, so a newer one supersedes an
older one, and file-watcher refreshes are debounced.

## Sources

The Sources tab shows each source with the configuration file that declares it, from
`dotnet nuget config paths` and the `packageSources` and `disabledPackageSources` sections of each
file; [NuGet sources](../nuget-sources.md) has the detail. A row shows the host of a feed or the
folder of a local source, never the address, which can hold a credential.

Every source action that changes a file passes the workspace-root `NuGet.Config` to `dotnet` with
`--configfile`, so enable, disable and remove are offered only for sources that file declares. That
file is refused if it is a symbolic link, checked when the command runs, after any confirmation
(`changeWorkspaceConfig`): a repository can commit it as a link to the user's own `NuGet.Config`,
and `dotnet` would rewrite whatever it points at. **Add source** creates a minimal `NuGet.Config`
when the folder has none, and refuses a link under that name (`createWorkspaceConfig`).

## Changes

Install, update and uninstall edit the MSBuild files in place:

1. The operation re-reads every affected file inside a queue that runs one operation at a time, so
   two changes cannot overwrite each other.
2. A pure planner decides which items change. In a centrally managed project it edits the file that
   defines the version, or adds a `PackageVersion` to the nearest `Directory.Packages.props`.
3. The family's position-aware scanner (`src/family/extension/xmlScan.ts`) finds the items, and
   `projectEditor.ts` splices minimal text edits into the original text. Indentation, line endings
   and sort order follow the file, and an `ItemGroup` left empty is removed.
4. Every edited file is re-parsed with `fast-xml-parser`. It must be well-formed, and its package
   model must differ from the original by exactly the intended change, or nothing is written.
5. The user confirms uninstalls, licence acceptance, and edits to shared files that change projects
   outside the selection. An accepted licence is remembered per package by its expression or URL; an
   embedded licence file is accepted for that version only. A licence that cannot be checked is
   named in the prompt, never treated as needing no acceptance.
6. Before confirmation and again after it, every file is checked before any is written. A file is
   refused when it has unsaved editor changes, is a symbolic link, is not on disk (`file:`), or sits
   in a folder outside every workspace folder once links are followed. A file that changed on disk
   while the prompt was open stops the change.
7. The files are written a step at a time, a step being the files that must change together (a
   project and the central file its version comes from). The family writer
   (`src/family/extension/fileWrites.ts`, see
   [Editing a file no tool edits](package-manager-family.md#editing-a-file-no-tool-edits)) writes
   each to a temporary file beside it and renames it into place, and if a write fails it puts back
   every file the change wrote. A change of several steps can be cancelled between steps
   ([Cancelling a change](package-manager-family.md#cancelling-a-change)).

The reader takes UTF-8, with or without a byte-order mark, and UTF-16 little-endian, and the writer
keeps the file's encoding and mark (`textEncoding.ts`, `projectWrites.ts`).

A change is refused, with the reason beside the project, when a version comes from an MSBuild
property, a central file defines several conditional versions of the package, a reference only
`Update`s an item included elsewhere, or a reference uses MSBuild item syntax rather than a package
ID. The extension does not run `dotnet restore` after a change.

## Design decisions

- **Package changes edit the files, not `dotnet add package`.** That command reformats files, adds
  byte-order marks, cannot target a conditional or `VersionOverride` reference, and needs a restore
  to check its work. The maintained XML parser decides what a file means; the scanner only finds
  positions.
- **A `Directory.Packages.props` above the opened folder is read and shown, never written.** MSBuild
  uses it, so the view must read it to show the right versions. But the family writer writes only
  inside a workspace folder: a file above it is one the user did not open, workspace trust covers
  only the opened folder, and the edit would change every project below that file, including ones
  outside the workspace. To change it, open the folder that holds it. The same is true of an
  inherited reference in `Directory.Build.props`: it is never removed or edited through the shared
  file, because that changes every project below it.
- **No credentials, and no credential provider.** The extension never runs a credential provider,
  `--interactive` or a sign-in command, never passes a password and never reads one from
  `NuGet.Config`. Authenticated feeds are the credential provider's business, and restore and build
  still authenticate through NuGet as usual.
- **Nothing before trust.** See [Before the workspace is trusted](#before-the-workspace-is-trusted).

## View placement

The view lives in the shared **Top Marks Package Managers** Activity Bar container
([Shared container](package-manager-family.md#shared-container)), and VS Code lets the user move it
anywhere. Its `name` and `contextualTitle` are the same, so its header reads **NuGet Package
Manager** wherever it is placed.

## Limits

User-facing limits, with what to do about each, are also in [Known limits](../known-limits.md).

- **Authenticated feeds are not browsed or checked.** The extension's requests carry no credential,
  so such a feed reports that it needs authentication. Its packages can still be uninstalled.
- **Plain HTTP and NuGet V2 feeds are not asked.** Only V3 over HTTPS and local folders are.
- **Local folders carry no vulnerability or deprecation data.** Packages from one are marked as not
  checked rather than safe.
- **Only direct references are checked.** Transitive dependencies are not, and a vulnerability is
  reported only when the feed that supplies the package reports it.
- **Floating (`1.*`) and exclusive-range versions are not checked for updates.** The version in use
  is known only after a restore.
- **References in `Directory.Build.targets` are not listed.** Inherited references in
  `Directory.Build.props` are listed, but change only when `Directory.Packages.props` defines their
  version.
- **Property versions are not changed.** A version that comes from an MSBuild property is resolved
  for display, but editing it would change every reference that uses the property.
- **Big-endian UTF-16 project files are refused.**
- **`dotnet` reads the workspace folder.** Once trusted, `dotnet` reads the folder's `NuGet.Config`
  and `global.json`, and the sources they name are asked when the view loads, a network share
  included.
- **Creating `NuGet.Config` is not exclusive.** **Add source** checks that no link stands at that
  name and then writes the file through VS Code's file system, outside the family writer. A second
  process on the machine that plants a link between the check and the write could redirect it.
- **Virtual workspaces are not supported**, because discovery and source changes need a file system
  and `dotnet`.
