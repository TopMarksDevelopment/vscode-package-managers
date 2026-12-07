# Top Marks Dart Package Manager

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-dart-package-manager?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-dart-package-manager)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-dart-package-manager?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-dart-package-manager)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-dart-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-dart-package-manager)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-dart-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-dart-package-manager&ssr=false#review-details)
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

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks Dart Package Manager">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-dart-package-manager&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

Browse, install, update and remove the Dart and Flutter dependencies of every `pubspec.yaml` in your
workspace, through pub.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [What it looks like](#what-it-looks-like)
- [Requirements](#requirements)
- [Settings](#settings)
- [Private registries](#private-registries)
- [User guide](../../docs/guides/dart.md)
- [Known limits](../../docs/known-limits.md#dart)
- [Security](../../SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> This extension is in preview. Reading runs nothing. Changes run pub, through your own Dart (or,
> for a Flutter project, your Flutter SDK's own Dart), in a trusted workspace only. Report problems
> through GitHub Issues.

## Features

- **Installed, Vulnerable, Updates and Consolidate** for every `pubspec.yaml`, with the versions
  `pubspec.lock` records.
- **Pub workspaces** read as pub reads them, including nested workspaces and
  `pubspec_overrides.yaml`; **Flutter projects** run their Flutter SDK's own Dart.
- **Changes through pub**: one `dart pub add`, `upgrade` or `remove` for one package, read back
  afterwards so every difference is said.
- **Advisories** from [OSV](https://osv.dev) for pub.dev's packages, and from a repository that
  serves its own, only in a workspace you trust. A package that could not be checked is named, never
  shown as safe.
- **Sources** shows the default repository, each `hosted:` address your projects name, and whether a
  token goes to it.
- **Browse** searches the names of pub.dev's most used packages on your machine, so nothing you type
  is sent.
- **Readable in every built-in theme**, with the layout and controls the other managers share.

The [user guide](../../docs/guides/dart.md) describes each tab and every rule in full.

## What it looks like

<p>
<img src="images/updates.png" width="49%" alt="The Dart Package Manager's Updates tab: outdated packages from a demo pubspec.yaml, such as http 0.13 and intl 0.17, each with its newer version and the constraint an update changes">
<img src="images/details.png" width="49%" alt="The details of the http package, opened from the Updates tab: its locked and newest versions, the project that depends on it, and an Update button">
</p>

_Left: the Updates tab, with every outdated package and the constraint each changes. Right: a
package's details, with its versions and the project that depends on it._

## Getting started

1. Install this extension. The **Top Marks Package Managers** container in the Activity Bar comes
   with it.
2. Open a folder that holds a `pubspec.yaml`, and open **Dart Package Manager** in that container.
3. Browse your packages and their updates from pub.dev (or your `PUB_HOSTED_URL`) straight away.
   Other repositories, advisories and changes wait until you trust the workspace: until then nothing
   is run or changed, and no token is sent.
4. With only Flutter installed, run `flutter` once in a terminal so its Dart is in the SDK's cache.

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.
- **Listing projects** needs neither Dart nor a network: pubspecs and locks are read by the
  extension.
- **Changes** need **Dart 3.6 or later**, on your `PATH` outside the workspace or set below. A
  Flutter project needs a Flutter SDK whose Dart is in its cache; the `flutter` launcher is never
  run.

## Settings

Both are `machine` settings, read from your own settings only; a workspace cannot set them.

| Setting                                     | Default | What it does                                                                                                                        |
| ------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `topMarksDartPackageManager.dartPath`       | `""`    | The Dart program for a Dart project: an absolute path, or a command name on the `PATH`. Empty uses `dart`                           |
| `topMarksDartPackageManager.flutterSdkPath` | `""`    | The Flutter SDK folder whose own Dart changes a Flutter project, as an absolute path. Empty uses the SDK of `flutter` on the `PATH` |

If `dart` or `flutter` on your `PATH` is a version manager's shim, set these to the real program and
SDK.

## Private registries

In a trusted workspace the view reads the tokens you stored with `dart pub token add`
(`pub-tokens.json`, or the variable an entry names) and sends one only for a dependency looked up at
exactly the address you stored it for (its `hosted:` address, or the address its lock records), only
over https (or to this machine), and never on a redirect. Before you trust the workspace, the file
is not read, no token is sent, and only the default repository is asked. The view never adds,
removes or changes a token. A change runs pub, which uses your tokens itself; the dialog before
every change says so.

[Tokens for your own repositories](../../docs/guides/dart.md#tokens-for-your-own-repositories) in
the user guide has the details.

## Part of Top Marks Package Managers

This extension is one of a family of package managers for VS Code that share a layout and a home in
the **Top Marks Package Managers** Activity Bar container. See the [suite overview](../../README.md)
for the rest of the family:

- [NuGet Package Manager](../nuget-package-manager/README.md)
- [JavaScript Package Manager](../javascript-package-manager/README.md)
- [Composer Package Manager](../composer-package-manager/README.md)
- [Cargo Package Manager](../cargo-package-manager/README.md)
- [Go Package Manager](../go-package-manager/README.md)
- [Python Package Manager](../python-package-manager/README.md)
- [Maven Package Manager](../maven-package-manager/README.md)

## Licence

Copyright (c) 2026 Top Marks Development Limited. Licensed under
[GNU Affero General Public License v3.0 only](../../LICENSE).

The view's icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, licensed
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the licence ships with the font in
`media/codicons/`.
