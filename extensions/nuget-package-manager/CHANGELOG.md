# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release. Every tab and rule is described in the [user guide](../../docs/guides/nuget.md).

### Added

#### See what you use

- Every `.csproj`, `.fsproj` and `.vbproj` in your workspace folders, outside build and vendor
  folders and what your `files.exclude` and `search.exclude` hide, with `PackageReference` entries
  from every `ItemGroup`, and central package management through `Directory.Packages.props`,
  `VersionOverride` and `GlobalPackageReference`.
- **Installed**, with each package's version, and **Sources**: every enabled and disabled NuGet
  source, with the file that declares it.
- **Browse** searches NuGet V3 feeds and local package folders, with details for each package:
  description, licence, dependencies by target framework and its icon.

#### Find updates and vulnerabilities

- **Updates**, using NuGet's own version ordering, and **Vulnerable**, with deprecated and
  vulnerable versions marked. Packages from a local folder are named as not checked.
- A startup check for updates and for known vulnerabilities, both on by default
  (`checkForUpdatesOnStartup` and `checkForVulnerabilitiesOnStartup`), and an optional reminder
  about packages from a local folder (`localFeedReminderDays`).

#### Change your dependencies

- **Install, Update, Update all** and **Uninstall** in the projects you choose, editing the MSBuild
  files directly and leaving every unrelated line alone. A change of several steps can be cancelled
  between steps.
- **Consolidate**, for packages referenced at several versions.
- **Add source**, enable, disable and remove, in the file that declares each source.
- Accepted licences are remembered per package, and a later version asks again only when its licence
  changes.
- `topMarksNuGetPackageManager.dotnetPath` chooses the `dotnet` to run.

### Security

- Nothing is asked before you trust the workspace, because NuGet learns its sources only by running
  `dotnet`.
- A feed on the internet cannot send the view to your private network or this machine, by a redirect
  or by the addresses it names.
- Files are never written through a link or outside the workspace folders, and a failed change puts
  every file back.
- Feed addresses are shown by host only, and what a feed sends is shown as text.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
