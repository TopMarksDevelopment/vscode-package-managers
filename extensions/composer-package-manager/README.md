# Top Marks Composer Package Manager

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-composer-package-manager?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-composer-package-manager)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-composer-package-manager?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-composer-package-manager)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-composer-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-composer-package-manager)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-composer-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-composer-package-manager&ssr=false#review-details)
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

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks Composer Package Manager">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-composer-package-manager&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

Browse, install, update and remove the Composer dependencies of every `composer.json` in your
workspace, through Composer itself.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [What it looks like](#what-it-looks-like)
- [Requirements](#requirements)
- [Settings](#settings)
- [Private registries](#private-registries)
- [User guide](../../docs/guides/composer.md)
- [Known limits](../../docs/known-limits.md#composer)
- [Security](../../SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> This extension is in preview. It changes your projects by running Composer, so commit or back up
> your work first, and report problems through GitHub Issues.

## Features

- **Installed, Vulnerable, Updates and Consolidate** for every `composer.json` in the workspace,
  with the versions `composer.lock` records.
- **Changes through Composer itself**: Install, Uninstall, Update, Update all and Consolidate run
  Composer in the project's folder, one command at a time, and never edit `composer.json` or
  `composer.lock` themselves.
- **Vulnerabilities from Packagist's security advisories.** A package that could not be checked is
  named, never reported as clear.
- **Sources** lists each project's repositories, your global ones and Packagist, and adds or removes
  a project's own Composer, git or local-folder repository.
- **Browse** searches Packagist and shows what you already use.
- **Readable in every built-in theme**, with the layout and controls the other managers share.

The [user guide](../../docs/guides/composer.md) describes each tab and every rule in full.

## What it looks like

<p>
<img src="images/updates.png" width="49%" alt="The Composer Package Manager's Updates tab: outdated packages from a demo composer.json, such as guzzlehttp/guzzle 7.4.0 and twig/twig 3.3.0, each with its newer version and the new constraint an update needs">
<img src="images/details.png" width="49%" alt="The details of guzzlehttp/guzzle, opened from the Vulnerable tab: the advisories that affect the locked 7.4.0, listed by severity with their CVE numbers">
</p>

_Left: the Updates tab, with every outdated package and the constraint each needs. Right: a
package's details, with the advisories that affect the locked version._

## Getting started

1. Install this extension. The **Top Marks Package Managers** container in the Activity Bar comes
   with it.
2. Open a folder that holds a `composer.json`, and open **Composer Package Manager** in that
   container.
3. Browse your packages and their updates straight away, from Packagist and your own global
   repositories. Changes wait until you trust the workspace: until then nothing is run or changed,
   and no credential is sent.
4. Commit a `composer.lock`: a project without one is listed but gets no updates or vulnerability
   checks.

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.
- **Listing and lookups** need neither PHP nor Composer: the extension reads the manifests and locks
  and asks the repositories itself.
- **Changes** need **Composer 2.7.8 or later**, on your `PATH` outside the workspace or set in
  `composerPath`. Composer 1 is refused; an older Composer 2 still runs changes, with a warning.

## Settings

| Setting                                                  | Default | What it does                                                                                   |
| -------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `topMarksComposerPackageManager.composerPath`            | `""`    | The Composer program: an absolute path, or a command name on the `PATH`. Empty uses `composer` |
| `topMarksComposerPackageManager.consolidateInOneCommand` | `false` | Consolidate runs one `composer require` per project and section instead of one per package     |

`composerPath` is a machine setting, read from your own settings only, so a workspace cannot choose
which program runs. If `composer` on your `PATH` is a version manager's shim, set `composerPath` to
the real program.

## Private registries

Private repositories are read with the credentials Composer itself would use: your global
`auth.json`, the project's `auth.json` and `COMPOSER_AUTH`, a later one winning for the same host.
Only `http-basic` and `bearer` are used, each only for the exact host and port it names, and never
shown, logged or put in a command. Until you trust the workspace, the project's repositories and
`auth.json` are ignored and your own credentials are not sent, so a package one of your repositories
hides from a stranger waits for trust.

[Private repositories and credentials](../../docs/guides/composer.md#private-repositories-and-credentials)
in the user guide has the details.

## Part of Top Marks Package Managers

This extension is one of a family of package managers for VS Code that share a layout and a home in
the **Top Marks Package Managers** Activity Bar container. See the [suite overview](../../README.md)
for the rest of the family:

- [NuGet Package Manager](../nuget-package-manager/README.md)
- [JavaScript Package Manager](../javascript-package-manager/README.md)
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
