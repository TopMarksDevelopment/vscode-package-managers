# Top Marks Package Managers

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-package-managers?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-package-managers)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-package-managers?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-package-managers)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-package-managers)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-package-managers)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-package-managers)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-package-managers&ssr=false#review-details)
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

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks Package Managers">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-package-managers&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

The shared Activity Bar home for the Top Marks package manager extensions.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [Requirements](#requirements)
- [Settings](#settings)
- [The managers](#the-managers)
- [Known limits](../../docs/known-limits.md)
- [Security](../../SECURITY.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> These extensions are in preview. Report problems through GitHub Issues.

## Features

- Adds the **Top Marks Package Managers** container to the Activity Bar. Each manager you install
  contributes its own view to it.
- With more than one manager installed, the views start collapsed, so open the one you want.
- Has no runtime code and performs no package or workspace operations itself.

## Getting started

<img align="right" width="40%" src="images/where-to-click.png" alt="The Activity Bar with the Top Marks Package Managers icon outlined, and its side bar listing the eight managers, Cargo to Python, each a collapsed view to open">

1. Install any Top Marks package manager below. Each lists this extension as a dependency, so it is
   installed with it. You can also install it on its own to reserve the container.
2. Select **Top Marks Package Managers** in the Activity Bar and open a manager's view.

The whole suite is described in the [repository README](../../README.md).

<br clear="right">

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.

## Settings

This extension has no settings. Each manager's own settings are in its README.

## The managers

- [Top Marks NuGet Package Manager](../nuget-package-manager/README.md) for .NET projects.
- [Top Marks JavaScript Package Manager](../javascript-package-manager/README.md) for npm, pnpm,
  Yarn and Bun.
- [Top Marks Composer Package Manager](../composer-package-manager/README.md) for PHP projects.
- [Top Marks Cargo Package Manager](../cargo-package-manager/README.md) for Rust projects and
  workspaces.
- [Top Marks Go Package Manager](../go-package-manager/README.md) for Go modules and workspaces.
- [Top Marks Python Package Manager](../python-package-manager/README.md) for Python projects
  managed with uv or Poetry, and requirements files.
- [Top Marks Maven Package Manager](../maven-package-manager/README.md) for Maven projects and
  reactors.
- [Top Marks Dart Package Manager](../dart-package-manager/README.md) for Dart and Flutter packages
  and pub workspaces.

## Licence

Copyright (c) 2026 Top Marks Development Limited. Licensed under
[GNU Affero General Public License v3.0 only](../../LICENSE).
