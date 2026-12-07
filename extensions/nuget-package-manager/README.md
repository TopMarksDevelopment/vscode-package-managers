# Top Marks NuGet Package Manager

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-nuget-package-manager?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-nuget-package-manager)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-nuget-package-manager?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-nuget-package-manager)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-nuget-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-nuget-package-manager)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-nuget-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-nuget-package-manager&ssr=false#review-details)
[![Licence: AGPL-3.0-only](https://img.shields.io/badge/licence-AGPL--3.0--only-0d6258)](https://github.com/TopMarksDevelopment/vscode-package-managers/blob/main/LICENSE)

If you like what we do, then a sponsorship, or one time donation would mean the world!

[![Support us on ko-fi](https://img.shields.io/badge/support_me-ko--fi-yellow.svg?style=flat-square&logo=kofi)](https://ko-fi.com/N4N01TXZCB?utm_source=GitHub&utm_medium=Repo%20Shield)
[![Buy me a coffee](https://img.shields.io/badge/buy_me-a_coffee-yellow.svg?style=flat-square&logo=buy-me-a-coffee)](https://buymeacoffee.com/topmarksdevelopment?utm_source=GitHub&utm_medium=Repo%20Shield)
[![PayPal donate button](https://img.shields.io/badge/support_me-paypal-yellow.svg?style=flat-square&logo=paypal)](https://www.paypal.com/donate?hosted_button_id=5UFB62RB4AWNL&utm_source=GitHub&utm_medium=Repo%20Shield)
[![Sponsor through GitHub](https://img.shields.io/badge/sponsor_me-github-yellow.svg?style=flat-square&logo=github)](https://github.com/sponsors/TopMarksDevelopment?utm_source=GitHub&utm_medium=Repo%20Shield)

Why not join the discord community for devs everywhere:
[![Discord](https://img.shields.io/badge/Discord-Top_Marks_Community-yellow?logo=discord&style=flat-small)](https://discord.com/invite/dPG4utpAV6?utm_source=GitHub%20Shield&utm_medium=Connect)

---

<!--
Video thumbnail, for when a quick-guide video exists. The image goes in this extension's folder at
images/thumbnail.png (or one shared image for the suite); replace VIDEO_ID with the video's id,
then add the "New here?" line below.

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks NuGet Package Manager">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-nuget-package-manager&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

Browse, install, update, consolidate and remove the NuGet packages of every .NET project in your
workspace, including projects that use central package management.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [What it looks like](#what-it-looks-like)
- [Requirements](#requirements)
- [Settings](#settings)
- [Private registries](#private-registries)
- [User guide](../../docs/guides/nuget.md)
- [Known limits](../../docs/known-limits.md#nuget)
- [Security](../../SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> This extension is in preview. Review package changes in source control before committing them, and
> report problems through GitHub Issues.

## Features

- **Every .NET project**: `.csproj`, `.fsproj` and `.vbproj` files in single-root and multi-root
  workspaces, with `PackageReference` entries from every `ItemGroup`.
- **Central package management**: `Directory.Packages.props`, `VersionOverride` and
  `GlobalPackageReference` items.
- **Browse, Installed, Vulnerable, Updates, Consolidate and Sources** tabs, using NuGet's own
  version ordering, with deprecated and vulnerable versions marked.
- **Install, update, uninstall and consolidate** in the projects you choose. A change edits the
  MSBuild files directly and leaves every unrelated line untouched.
- **Package details**: description, licence, authors, links, dependencies by target framework and
  the package's own icon.
- **Startup checks** that warn about a vulnerable installed version and tell you about updates.
- **Sources** lists every enabled and disabled source with the file that declares it.
- **Readable in every built-in theme**, with the layout and controls the other managers share.

The [user guide](../../docs/guides/nuget.md) describes each tab and every rule in full.

## What it looks like

<p>
<img src="images/updates.png" width="49%" alt="The NuGet Package Manager's Updates tab: outdated packages from two demo .NET projects, such as Newtonsoft.Json 12.0.1 and Serilog at two versions, each with its newer version and an Update button">
<img src="images/details.png" width="49%" alt="The details of Newtonsoft.Json, opened from the Vulnerable tab: its high-severity advisory, the projects that reference it at 12.0.1, the version picker, and Update and Uninstall buttons">
</p>

_Left: the Updates tab, with every outdated package across the .NET projects. Right: a package's
details, with its advisory and the projects that reference it._

## Getting started

1. Install this extension. The **Top Marks Package Managers** container in the Activity Bar comes
   with it.
2. Open a folder that holds a .NET project, and open **NuGet Package Manager** in that container, or
   run **Top Marks NuGet Package Manager: Focus Package Manager**.
3. Until you trust the workspace, the view lists your projects and their package references and does
   nothing else: it runs no program and asks no source.
4. Trust the workspace to search, see details, check for updates and vulnerabilities, and change
   packages.

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.
- **A supported .NET SDK.** Showing which file declares each source needs the 8.0.200 SDK or later;
  see [NuGet sources](../../docs/nuget-sources.md).
- **A local or remote workspace backed by a filesystem.** Virtual workspaces are not supported.

## Settings

| Setting                                                        | Default  | What it does                                                                                    |
| -------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `topMarksNuGetPackageManager.checkForUpdatesOnStartup`         | `true`   | Check for package updates when a trusted workspace opens                                        |
| `topMarksNuGetPackageManager.checkForVulnerabilitiesOnStartup` | `true`   | Warn about known vulnerabilities when a trusted workspace opens                                 |
| `topMarksNuGetPackageManager.localFeedReminderDays`            | `0`      | Days between reminders to check packages from local folders (`0` is off; `30` is recommended)   |
| `topMarksNuGetPackageManager.dotnetPath`                       | `dotnet` | The `dotnet` program: an absolute path, or a command name on the `PATH`. Your own settings only |

`dotnetPath` is a machine setting, so a workspace cannot set it, and a relative path is refused. If
`dotnet` on your `PATH` is a version manager's shim, set it to the real program.
[Startup checks](../../docs/guides/nuget.md#startup-checks) in the user guide explains the other
three.

## Private registries

The extension sends no credential to any source: it does not request or store feed passwords, never
reads a `ClearTextPassword`, and never runs a credential provider. A feed that requires
authentication is listed, and says so, but cannot be browsed or checked for updates; restore and
build still authenticate through NuGet as usual. Before you trust the workspace, no source is asked
at all.

[Managing sources](../../docs/guides/nuget.md#managing-sources) in the user guide and
[NuGet sources](../../docs/nuget-sources.md) have the details.

## Part of Top Marks Package Managers

This extension is one of a family of package managers for VS Code that share a layout and a home in
the **Top Marks Package Managers** Activity Bar container. See the [suite overview](../../README.md)
for the rest of the family:

- [JavaScript Package Manager](../javascript-package-manager/README.md)
- [Composer Package Manager](../composer-package-manager/README.md)
- [Cargo Package Manager](../cargo-package-manager/README.md)
- [Go Package Manager](../go-package-manager/README.md)
- [Python Package Manager](../python-package-manager/README.md)
- [Maven Package Manager](../maven-package-manager/README.md)
- [Dart Package Manager](../dart-package-manager/README.md)

## Licence

Copyright (c) 2026 Top Marks Development Limited. Licensed under
[GNU Affero General Public License v3.0 only](../../LICENSE).

The view's icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, licensed
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the licence ships with the font in
`media/codicons/`.
