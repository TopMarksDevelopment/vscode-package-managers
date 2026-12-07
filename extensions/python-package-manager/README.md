# Top Marks Python Package Manager

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-python-package-manager?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-python-package-manager)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-python-package-manager?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-python-package-manager)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-python-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-python-package-manager)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-python-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-python-package-manager&ssr=false#review-details)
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

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks Python Package Manager">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-python-package-manager&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

Browse, install, update and remove the Python dependencies of every `pyproject.toml` in your
workspace, through the project's own uv or Poetry.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [What it looks like](#what-it-looks-like)
- [Requirements](#requirements)
- [Settings](#settings)
- [Private registries](#private-registries)
- [User guide](../../docs/guides/python.md)
- [Known limits](../../docs/known-limits.md#python)
- [Security](../../SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> This extension is in preview. It never runs Python or pip, never looks inside a virtual
> environment and never creates one or installs into one: a change rewrites `pyproject.toml` and the
> lock, and nothing else. Report problems through GitHub Issues.

## Features

- **Installed, Vulnerable, Updates and Consolidate** for every `pyproject.toml` (uv or Poetry) and
  every requirements file, with the versions `uv.lock` and `poetry.lock` record.
- **uv workspaces** read as uv reads them: the root's `members` minus its `exclude`, one lock at the
  root.
- **Changes through the project's own tool**, uv or Poetry, never both, after a dialog that says
  what the tool will do. Requirements files are listed and checked, never changed.
- **Vulnerabilities from [OSV](https://osv.dev)**, only in a workspace you trust. A package that
  could not be checked is named, never shown as safe.
- **Sources** lists PyPI and every index your projects and your own configuration name, and whether
  a credential is sent to it.
- **Browse** looks a package up by its exact name.
- **Readable in every built-in theme**, with the layout and controls the other managers share.

The [user guide](../../docs/guides/python.md) describes each tab and every rule in full.

## What it looks like

<p>
<img src="images/updates.png" width="49%" alt="The Python Package Manager's Updates tab: outdated packages from a demo pyproject.toml and requirements.txt, such as Django 3.2.0 and requests 2.25.1, each with its newer version">
<img src="images/details.png" width="49%" alt="The details of Django, opened from the Vulnerable tab: the many advisories that affect the pinned 3.2.0, listed by severity with their CVE numbers">
</p>

_Left: the Updates tab, with every outdated package across pyproject.toml and requirements files.
Right: a package's details, with the advisories that affect the pinned version._

## Getting started

1. Install this extension. The **Top Marks Package Managers** container in the Activity Bar comes
   with it.
2. Open a folder that holds a `pyproject.toml` or a requirements file, and open **Python Package
   Manager** in that container.
3. Browse your packages and their updates straight away. Vulnerability checks and changes wait until
   you trust the workspace: until then nothing is run or changed, and no credential is sent.
4. A project with no lock is read-only until you select **Create uv.lock** or **Create
   poetry.lock**.

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.
- **Listing projects** needs neither Python nor a network: manifests and locks are read by the
  extension.
- **Changes** need **uv 0.5 or later** or **Poetry 2.0 or later**, on your `PATH` outside the
  workspace or set in the settings below. uv also needs a `python3` or `python` on your `PATH`,
  outside the workspace, that meets the project's `requires-python`.

## Settings

All five are read from your own user settings only; a workspace cannot set them.

| Setting                                          | Default | What it does                                                                                  |
| ------------------------------------------------ | ------- | --------------------------------------------------------------------------------------------- |
| `topMarksPythonPackageManager.uvPath`            | `""`    | The uv program: an absolute path, or a command name on the `PATH`. Empty uses `uv`            |
| `topMarksPythonPackageManager.poetryPath`        | `""`    | The Poetry program: an absolute path, or a command name on the `PATH`. Empty uses `poetry`    |
| `topMarksPythonPackageManager.trustedIndexHosts` | `[]`    | Hosts a credential of yours may be sent to when a project's own file declares the index       |
| `topMarksPythonPackageManager.useNetrc`          | `false` | Lookups read your `.netrc` and send an entry to the index at its host                         |
| `topMarksPythonPackageManager.useKeyring`        | `false` | uv and Poetry are run with the keyring your own configuration chooses, instead of with it off |

If `uv` or `poetry` on your `PATH` is a version manager's shim, set the path setting to the real
program. That does not cover the `python3` or `python` uv is given, which is always found on your
`PATH`: if that is a shim, put the real Python first on your `PATH`. A path in either setting is
used as written: it is not checked to lie outside the workspace.

## Private registries

A credential is sent only to an index your own configuration declares (your environment, `pip.conf`
or `uv.toml`), only in a trusted workspace, and never with a redirect. An index that only a project
declares, which includes every Poetry source, gets no credential of yours unless you list its host
in `trustedIndexHosts`. Until then, a private index named by a project fails from the view, and the
view names the setting. uv and Poetry are run without the password variables kept under such an
index's name; they still read your `.netrc` and uv's credential store by host, and follow redirects
by their own rules.

[Private indexes and credentials](../../docs/guides/python.md#private-indexes-and-credentials) in
the user guide has the details, including `useNetrc`, `useKeyring` and what stops a change.

## Part of Top Marks Package Managers

This extension is one of a family of package managers for VS Code that share a layout and a home in
the **Top Marks Package Managers** Activity Bar container. See the [suite overview](../../README.md)
for the rest of the family:

- [NuGet Package Manager](../nuget-package-manager/README.md)
- [JavaScript Package Manager](../javascript-package-manager/README.md)
- [Composer Package Manager](../composer-package-manager/README.md)
- [Cargo Package Manager](../cargo-package-manager/README.md)
- [Go Package Manager](../go-package-manager/README.md)
- [Maven Package Manager](../maven-package-manager/README.md)
- [Dart Package Manager](../dart-package-manager/README.md)

## Licence

Copyright (c) 2026 Top Marks Development Limited. Licensed under
[GNU Affero General Public License v3.0 only](../../LICENSE).

The view's icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, licensed
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the licence ships with the font in
`media/codicons/`.
