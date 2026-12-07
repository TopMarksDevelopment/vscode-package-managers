# Top Marks JavaScript Package Manager

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-javascript-package-manager?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-javascript-package-manager)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-javascript-package-manager?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-javascript-package-manager)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-javascript-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-javascript-package-manager)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-javascript-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-javascript-package-manager&ssr=false#review-details)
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

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks JavaScript Package Manager">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-javascript-package-manager&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

Browse, install, update and remove JavaScript dependencies across every `package.json` in your
workspace, for npm, pnpm, Yarn and Bun projects side by side.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [What it looks like](#what-it-looks-like)
- [Requirements](#requirements)
- [Settings](#settings)
- [Private registries](#private-registries)
- [User guide](../../docs/guides/javascript.md)
- [Known limits](../../docs/known-limits.md#javascript)
- [Security](../../SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> This extension is in preview. Review package changes in source control before committing them, and
> report problems through GitHub Issues.

## Features

- **Installed** lists direct dependencies grouped by package across projects.
- **Updates**, **Vulnerable** and **Consolidate** show newer versions, known advisories and packages
  declared at different versions.
- **Browse** searches the npm registry and installs into the projects you choose, as a dependency,
  dev dependency or optional dependency.
- **Changes through the project's own package manager** (npm, pnpm, Yarn or Bun), only in a
  workspace you trust.
- **Sources** lists the registries your `.npmrc` configures, and adds or removes them.
- **Readable in every built-in theme**, with the layout and controls the other managers share.

The [user guide](../../docs/guides/javascript.md) describes each tab and every rule in full.

## What it looks like

<p>
<img src="images/updates.png" width="49%" alt="The JavaScript Package Manager's Updates tab: outdated npm packages from two demo projects, such as axios 0.21.1 and express 4.17.1, each with its newer version, a vulnerability mark where one applies and an Update button">
<img src="images/details.png" width="49%" alt="The details of lodash, opened from the Vulnerable tab: its known advisories listed by severity, the version each demo project declares (4.17.15 and 4.17.21), and Update and Uninstall buttons">
</p>

_Left: the Updates tab, with every outdated package across the workspace. Right: a package's
details, with the advisories that affect each project._

## Getting started

1. Install this extension. The **Top Marks Package Managers** container in the Activity Bar comes
   with it.
2. Open a folder that holds a `package.json`, and open **JavaScript Package Manager** in that
   container.
3. Browse your packages and their updates straight away. Changes, a workspace `.npmrc` and your
   registry credentials wait until you trust the workspace.
4. Install, update or remove a package: the view runs the project's own package manager for you.

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.
- **Changes** need the project's package manager (npm, pnpm, Yarn or Bun) on your `PATH` outside the
  workspace, or set in the settings below.

## Settings

| Setting                                                  | Default | What it does                                                                                              |
| -------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------- |
| `topMarksJavaScriptPackageManager.defaultPackageManager` | `"npm"` | The package manager (npm, pnpm, yarn or bun) for a project with no `packageManager` field and no lockfile |
| `topMarksJavaScriptPackageManager.npmPath`               | `""`    | The npm program: an absolute path, or a command name on the `PATH`. Empty uses `npm`                      |
| `topMarksJavaScriptPackageManager.pnpmPath`              | `""`    | The pnpm program: an absolute path, or a command name on the `PATH`. Empty uses `pnpm`                    |
| `topMarksJavaScriptPackageManager.yarnPath`              | `""`    | The Yarn program: an absolute path, or a command name on the `PATH`. Empty uses `yarn`                    |
| `topMarksJavaScriptPackageManager.bunPath`               | `""`    | The Bun program: an absolute path, or a command name on the `PATH`. Empty uses `bun`                      |

The four program paths are machine settings, read from your own settings only. A workspace cannot
say where a manager's program is, but it does choose which manager runs, so set the path for every
manager you have installed. `yarnPath` names the Yarn program, not the `yarnPath` of a project's
`.yarnrc.yml`. If a program on your `PATH` is a Corepack or version-manager shim, set its path
setting to the real program.

## Private registries

Registries and credentials come from your `.npmrc` files, as npm reads them. A credential is sent
only to the host and path it names, and none is sent until you trust the workspace: a package a
private registry hides from strangers says to trust the folder to look it up. A workspace `.npmrc`
is read only once you trust the workspace.

[Private registries and credentials](../../docs/guides/javascript.md#private-registries-and-credentials)
in the user guide has the details, including adding and removing a registry.

## Part of Top Marks Package Managers

This extension is one of a family of package managers for VS Code that share a layout and a home in
the **Top Marks Package Managers** Activity Bar container. See the [suite overview](../../README.md)
for the rest of the family:

- [NuGet Package Manager](../nuget-package-manager/README.md)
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
