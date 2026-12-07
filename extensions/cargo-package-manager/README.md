# Top Marks Cargo Package Manager

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-cargo-package-manager?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-cargo-package-manager)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-cargo-package-manager?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-cargo-package-manager)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-cargo-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-cargo-package-manager)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-cargo-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-cargo-package-manager&ssr=false#review-details)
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

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks Cargo Package Manager">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-cargo-package-manager&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

Browse, install, update and remove the Rust crates of every `Cargo.toml` in your workspace, through
Cargo itself.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [What it looks like](#what-it-looks-like)
- [Requirements](#requirements)
- [Settings](#settings)
- [Private registries](#private-registries)
- [User guide](../../docs/guides/cargo.md)
- [Known limits](../../docs/known-limits.md#cargo)
- [Security](../../SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> This extension is in preview. Reading and checking run nothing. Installing, uninstalling and
> updating crates run **Cargo, in your project, with that project's own configuration**, so they
> need a trusted workspace. Report problems through GitHub Issues.

## Features

- **Installed, Updates, Vulnerable and Consolidate** for every `Cargo.toml`, with the versions
  `Cargo.lock` records.
- **Workspaces** read as Cargo reads them: `members` and `exclude`, one `Cargo.lock` at the root,
  and `[workspace.dependencies]` with the members that inherit each.
- **Changes through Cargo**: `cargo add`, `cargo remove` and `cargo update`, one project at a time,
  with the result read back and anything unexpected reported.
- **Vulnerabilities from [OSV](https://osv.dev)**, which includes RustSec, only in a workspace you
  trust. A crate that could not be checked is named, never shown as clear.
- **Sources** lists crates.io and every registry and source your Cargo configuration declares, and
  adds or removes a sparse registry in a workspace's `.cargo/config.toml`.
- **Browse** searches crates.io and shows where you already declare each crate.
- **Readable in every built-in theme**, with the layout and controls the other managers share.

The [user guide](../../docs/guides/cargo.md) describes each tab and every rule in full.

## What it looks like

<p>
<img src="images/updates.png" width="49%" alt="The Cargo Package Manager's Updates tab: outdated crates from a demo Cargo.toml, such as tokio 1.20.0 and regex 1.5.4, each with its newer version and the new requirement an update needs">
<img src="images/details.png" width="49%" alt="The details of tokio, opened from the Vulnerable tab: the advisories that affect the locked 1.20.0, the project that declares it, and the crate's version, licence and features">
</p>

_Left: the Updates tab, with every outdated crate and the requirement each needs. Right: a crate's
details, with the advisories that affect the locked version._

## Getting started

1. Install this extension. The **Top Marks Package Managers** container in the Activity Bar comes
   with it.
2. Open a folder that holds a `Cargo.toml`, and open **Cargo Package Manager** in that container.
3. Browse your crates and their updates straight away. Vulnerability checks, tokens and changes wait
   until you trust the workspace: until then nothing is run or changed, and no token is sent.
4. A project with no `Cargo.lock` is read-only until you select **Create Cargo.lock**.

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.
- **Reading** needs neither Rust nor Cargo: manifests, lockfiles and Cargo's configuration are read
  by the extension.
- **Changes** need **Cargo 1.66 or later**, on your `PATH` outside the workspace or set in the
  setting below.

## Settings

| Setting                                 | Default | What it does                                                                             |
| --------------------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `topMarksCargoPackageManager.cargoPath` | `""`    | The Cargo program: an absolute path, or a command name on the `PATH`. Empty uses `cargo` |

It is a machine setting, read from your own settings only; a workspace cannot set it. An absolute
path is used as written. If `cargo` on your `PATH` is a version manager's shim, such as rustup's,
set it to a toolchain's own `cargo`. It does not get past a project toolchain file that names a
path: remove the path from that file, or make the change in a terminal.

## Private registries

A crate from another registry is looked up in that registry's sparse index, sending its name and
nothing else, and never to OSV. A token is sent only in a trusted workspace, only to the index files
of a registry your own Cargo configuration declares, and only from `CARGO_REGISTRIES_<NAME>_TOKEN`
or a `token` in your own configuration; `credentials.toml` is never read and no credential provider
is run for a lookup. Before you trust the workspace, a registry that needs a token says **Trust this
folder to look it up**.

[Your Cargo configuration](../../docs/guides/cargo.md#your-cargo-configuration) in the user guide
has the details.

## Part of Top Marks Package Managers

This extension is one of a family of package managers for VS Code that share a layout and a home in
the **Top Marks Package Managers** Activity Bar container. See the [suite overview](../../README.md)
for the rest of the family:

- [NuGet Package Manager](../nuget-package-manager/README.md)
- [JavaScript Package Manager](../javascript-package-manager/README.md)
- [Composer Package Manager](../composer-package-manager/README.md)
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
