# NuGet Package Manager guide

How the Top Marks NuGet Package Manager works for you: what the view shows, how a package change is
made, how sources are managed, and what the startup checks do. Start with the
[README](../../extensions/nuget-package-manager/README.md) for installation and settings; the
[NuGet design](../architecture/nuget-manager.md) explains why the manager works this way, and
[NuGet sources](../nuget-sources.md) covers the source hierarchy and authentication.

- [What the view shows](#what-the-view-shows)
- [Untrusted workspaces](#untrusted-workspaces)
- [Using the view](#using-the-view)
- [Managing packages](#managing-packages)
- [Managing sources](#managing-sources)
- [Commands](#commands)
- [Startup checks](#startup-checks)
- [Known limits](#known-limits)

## What the view shows

- Discovers `.csproj`, `.fsproj` and `.vbproj` files in single-root and multi-root workspaces,
  outside `bin/`, `obj/`,
  [the folders every manager skips](../known-limits.md#projects-in-skipped-or-excluded-folders-are-not-listed)
  and what your excludes hide.
- Reads package references from every `ItemGroup`, including conditional groups, nested `Version`
  elements, `VersionOverride`, MSBuild property versions and `GlobalPackageReference` items, and
  lists references inherited from the nearest `Directory.Build.props`.
- Supports central package management: finds the nearest `Directory.Packages.props` (including one
  above the workspace folder), follows explicit imports of a parent file, and honours
  `ManagePackageVersionsCentrally` in `Directory.Build.props`, `Directory.Packages.props` or the
  project itself.
- Browses and searches NuGet V3 feeds and local package folders, with an **Include prerelease**
  toggle that applies to search, versions and update checks.
- Installs, updates and uninstalls packages in the projects you choose, and consolidates packages
  that use different versions across projects.
- Shows package descriptions, licences, authors, project links, dependencies by target framework,
  and real package icons.
- Reports available updates using NuGet's own version ordering, plus deprecated and vulnerable
  installed versions.
- Warns when a workspace opens if an installed package version has a known vulnerability, and says
  which packages could not be checked because they come from a local folder.
- Lists enabled and disabled sources with the configuration file that declares each one, and only
  offers changes the workspace `NuGet.Config` can make.
- Readable in every built-in VS Code theme: text, icons and the edges of fields and checkboxes are
  checked against WCAG 2.2 level AA contrast in all eight of them, including both high-contrast
  themes, by [an audit](../standards/testing.md#contrast-and-layout-audit) that renders the real
  views in the real themes. The views have no colours of their own, so they follow any theme you
  install, Marketplace themes included. Reduced motion is honoured too.
- **Choose updates, or hold a package.** Tick rows on **Updates** and use **Update selected**, or
  **Hold** a package in its details to keep it out of every bulk update and its own **Update**; see
  [Choosing updates and holding packages](../architecture/package-manager-family.md#choosing-updates-and-holding-packages).

## Untrusted workspaces

Until you trust the workspace, the view lists projects and their package references and does nothing
else: it runs no program and asks no package source, because it learns your sources only by running
`dotnet`, which reads the workspace's own `NuGet.Config`. Search, package details, update and
vulnerability checks, the Sources tab and every change need a trusted workspace.

## Using the view

Open a folder or workspace containing a .NET project. **NuGet Package Manager** appears in the **Top
Marks Package Managers** Activity Bar container, which is installed with it. It can also be opened
from **Top Marks NuGet Package Manager: Focus Package Manager** in the Command Palette.

Use the view header's **Move View** action or drag the view to your preferred sidebar, panel or
secondary-sidebar location. VS Code remembers that placement, and the supplied view icon is used
when the view stands alone.

The view has six tabs:

| Tab         | Shows                                                                   |
| ----------- | ----------------------------------------------------------------------- |
| Browse      | Search results from every enabled source, or from one chosen source     |
| Installed   | Every referenced package, with update, deprecation and advisory markers |
| Vulnerable  | Packages with a known vulnerability, and any that could not be checked  |
| Updates     | Packages with a newer version, with **Update** and **Update all**       |
| Consolidate | Packages referenced at different versions in different projects         |
| Sources     | Effective NuGet sources, where each is declared and the allowed changes |

Use the project picker (shown when the workspace has more than one project) to scope the Installed,
Vulnerable, Updates and Consolidate tabs to one project, and the filter button in the view's title
bar (beside Refresh) to hide the search box, the project picker and **Include prerelease**, or show
them again. Hiding forgets the text in the search box and keeps the project and pre-release choices
you made. Browse always has its search box, source picker and **Include prerelease**. With a project
picked, **Update** and **Update all** change only that project; a shared version file can still
change others, and the confirmation names them first. Select a package to see its details, pick a
version, choose the projects to change, and select **Install**, **Update** or **Uninstall**.
**Update** is disabled, and reads **Already on 1.2.3**, when every selected project has that
version.

## Managing packages

Package changes edit the MSBuild files directly and leave every unrelated line, comment and
formatting choice untouched. Each edit is re-read with an XML parser before it is saved; if the
result is not exactly the intended change, nothing is written.

- In a project without central package management, the extension sets `Version` on the
  `PackageReference`, or adds a new reference to the first unconditional `ItemGroup` that holds
  package references.
- In a centrally managed project, a new package gets a versionless `PackageReference` and a
  `PackageVersion` in the nearest `Directory.Packages.props`. Updating a centrally managed package
  changes the `Directory.Packages.props` that defines it, and a `VersionOverride` is changed where
  it is declared. Uninstalling removes the `PackageReference` and leaves the shared `PackageVersion`
  in place.
- When a shared file also changes the version used by projects you did not select, the extension
  lists them and asks you to confirm. It also asks before a change that reaches more than one
  project, directly or through a shared `Directory.Packages.props`, and always before uninstalling.
- A package that requires licence acceptance asks once. The extension remembers the licence you
  accepted and asks again only when a later version's licence expression or URL differs, showing the
  one you accepted. A licence file embedded in the package cannot be compared without downloading
  it, so each new version of such a package asks again. If a package's licence cannot be checked,
  the prompt says so rather than installing silently.
- References that cannot be changed safely are skipped with a reason: versions set through MSBuild
  properties, packages with more than one conditional central version, global package references
  (for uninstall), references that only `Update` an item included elsewhere, and `Version`
  attributes that NuGet rejects under central package management (NU1008). Use the **Open** link
  beside the reason to edit the file yourself.
- Package changes never run while a file has unsaved editor changes, is a symbolic link (a write
  would go to the file it points at) or is in a folder that, once links are followed, is outside
  every workspace folder; a central `Directory.Packages.props` above the folder you opened is only
  changed once you open the folder that holds it. A change is abandoned if a file changes on disk
  while the extension is waiting for your confirmation. If a write fails part way through, every
  file is put back as it was. A change of several steps can be cancelled between steps, not during
  one; see [Cancelling a change](../architecture/package-manager-family.md#cancelling-a-change).

The extension does not run `dotnet restore`. Your usual build, C# Dev Kit or a manual restore picks
up the change.

## Managing sources

The source list comes from `dotnet nuget list source` in each workspace folder, so normal NuGet
configuration precedence remains authoritative. Each source shows the configuration file that
declares it. Use **Add source** to write a named source to the workspace-root `NuGet.Config`.
Enable, disable and remove are available only for sources that file declares, because the .NET CLI
changes that file alone. A source disabled by a parent or user configuration can only be enabled in
that file. A `NuGet.Config` that is a symbolic link is not changed; edit the file it points at. Use
**Open** to edit the declaring file directly.

Only add feeds you trust. Multiple feeds can introduce dependency-confusion risk. The extension does
not request or store feed passwords; configure authenticated feeds with a NuGet credential provider
or your organisation's approved NuGet tooling. See [NuGet sources](../nuget-sources.md).

## Commands

| Command                                                  | Purpose                                              |
| -------------------------------------------------------- | ---------------------------------------------------- |
| `Top Marks NuGet Package Manager: Focus Package Manager` | Reveal the package view                              |
| `Top Marks NuGet Package Manager: Refresh Packages`      | Rediscover projects and sources and re-query sources |
| `Top Marks NuGet Package Manager: Add NuGet Source`      | Add a source to a workspace `NuGet.Config`           |
| `Top Marks NuGet Package Manager: Open Settings`         | Open extension settings                              |

## Startup checks

When VS Code opens a trusted workspace containing .NET projects, the extension checks your package
sources for updates in the background. A notification appears only when an update is available that
it has not told you about before; **Show Updates** opens the Updates tab. Choose **Don't Check on
Startup**, or turn the setting off, to stop the check.

Vulnerabilities are treated as more urgent than updates. The same startup check raises a warning (an
error for high and critical severity) when an installed version has a vulnerability that your
sources report and that it has not told you about before, and it appears before any update notice.
**Show Vulnerable Packages** opens the Vulnerable tab. A banner stays at the top of the other tabs
for as long as a vulnerable version is installed. Choose **Stop Vulnerability Checks**, or turn
`checkForVulnerabilitiesOnStartup` off, to stop the alert.

Local folder sources report no vulnerability data, so a package installed from one cannot be
checked. Those packages are marked in the lists, named on the Vulnerable tab, and mentioned in the
alert. Set `localFeedReminderDays` (for example to `30`) to also be reminded every so often while
such packages are installed. The count starts the first time the reminder sees one, and the reminder
stays off until you set a number of days.

## Known limits

The [design](../architecture/nuget-manager.md#limits) gives the reason for each limit, and
[Known limits](../known-limits.md#nuget) says what you can do about the ones you are most likely to
meet.

- Feeds that require authentication cannot be browsed or checked for updates yet; they report that
  authentication is required. Packages from those feeds can still be uninstalled.
- Only NuGet V3 feeds over HTTPS and local folders are queried. Plain HTTP and NuGet V2 feeds are
  listed but skipped.
- Package references declared in `Directory.Build.targets` are not listed. References inherited from
  `Directory.Build.props` are listed, but they can only be updated when `Directory.Packages.props`
  defines their version; otherwise edit `Directory.Build.props` directly, because it applies to
  every project below it.
- Floating (`1.*`) and exclusive-range versions are shown as written and are not checked for
  updates, because the resolved version is only known after restore.
- Local folder sources carry no deprecation or vulnerability data, so packages installed from them
  are shown as not checked rather than as safe. Check their dependencies yourself.
- Only the `PackageReference` entries in your project files are checked. Transitive dependencies are
  not, and a vulnerability is reported only when the feed that supplies the package reports it.
- Virtual workspaces are unsupported because project discovery and NuGet operations require a
  filesystem and the `dotnet` CLI.
- Remote Development is supported when the remote extension host can access the workspace files and
  run the configured `dotnet` executable.
