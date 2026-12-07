# Top Marks Go Package Manager

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-go-package-manager?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-go-package-manager)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-go-package-manager?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-go-package-manager)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-go-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-go-package-manager)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-go-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-go-package-manager&ssr=false#review-details)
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

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks Go Package Manager">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-go-package-manager&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

Browse, update and change the module requirements of every `go.mod` in your workspace, through your
own Go and your own module proxy.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [What it looks like](#what-it-looks-like)
- [Requirements](#requirements)
- [Settings](#settings)
- [Private registries](#private-registries)
- [User guide](../../docs/guides/go.md)
- [Known limits](../../docs/known-limits.md#go)
- [Security](../../SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> This extension is in preview. In a workspace you trust it runs `go` to change your `go.mod` (and
> `go.sum`) when you click Install, Update, Uninstall, Create go.sum or Consolidate; it never runs
> Go to read, and runs nothing in a workspace you have not trusted. Report problems through GitHub
> Issues.

## Features

- **Installed, Vulnerable, Updates and Consolidate** for every `go.mod`, with the versions `go.mod`
  records and whether `go.sum` holds their hashes.
- **`go.work` workspaces** read as Go reads them, with each member's hashes from its own `go.sum` or
  the workspace's `go.work.sum`.
- **Changes through your own Go**: `go get` and `go mod edit -droprequire`, one module per project,
  every result read back and listed. **Create go.sum** records hashes for a project that has none.
- **Vulnerabilities from [OSV](https://osv.dev)**, only in a workspace you trust. A module that
  could not be checked is named, never shown as safe.
- **Sources** lists your proxies, `GOPRIVATE`, `GONOPROXY` and `GONOSUMDB`, and where credentials
  come from.
- **Browse** looks a module up by its whole path in your proxy.
- **Readable in every built-in theme**, with the layout and controls the other managers share.

The [user guide](../../docs/guides/go.md) describes each tab and every rule in full.

## What it looks like

<p>
<img src="images/updates.png" width="49%" alt="The Go Package Manager's Updates tab: outdated modules from a demo go.mod, such as github.com/gin-gonic/gin v1.7.0 and golang.org/x/text v0.3.7, each with its newer version">
<img src="images/details.png" width="49%" alt="The details of github.com/gin-gonic/gin, opened from the Vulnerable tab: the advisories that affect v1.7.0, listed by severity, and the module that requires it">
</p>

_Left: the Updates tab, with every outdated module. Right: a module's details, with the advisories
that affect the required version._

## Getting started

1. Install this extension. The **Top Marks Package Managers** container in the Activity Bar comes
   with it.
2. Open a folder that holds a `go.mod`, and open **Go Package Manager** in that container.
3. Browse your modules and their updates straight away, through your own proxies with no credential.
   Vulnerability checks, private proxies' credentials and changes wait until you trust the
   workspace: until then nothing is run or changed.
4. A project with requirements and no `go.sum` needs **Create go.sum** before Install and Update.

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.
- **Listing projects** needs neither Go nor a network: `go.mod`, `go.sum` and `go.work` are read by
  the extension.
- **Changes** need **Go 1.21 or later**, on your `PATH` outside the workspace or set in the setting
  below.

## Settings

| Setting                           | Default | What it does                                                                       |
| --------------------------------- | ------- | ---------------------------------------------------------------------------------- |
| `topMarksGoPackageManager.goPath` | `""`    | The Go program: an absolute path, or a command name on the `PATH`. Empty uses `go` |

It is a machine setting, read from your own settings only, so a workspace cannot choose which
program runs. Every run sets `GOTOOLCHAIN=local`. If `go` on your `PATH` is a version manager's
shim, set `goPath` to the real program.

## Private registries

Your proxies and private patterns come from your own Go configuration (`GOPROXY`, `GOPRIVATE`,
`GONOPROXY`, from the environment and your `go env` file); a `go.mod` cannot name one. A module that
`GOPRIVATE` or `GONOPROXY` covers is never sent to a proxy, nor to OSV. In a trusted workspace a
proxy gets your credential from your own `.netrc`, or from its `GOPROXY` entry, only when `GOAUTH`
is `netrc`. Before trust every proxy is asked as the public, and a proxy Go would have sent a
credential to ends the lookup on any answer but a success, so its modules wait for trust.

[Your Go configuration](../../docs/guides/go.md#your-go-configuration) in the user guide has the
details.

## Part of Top Marks Package Managers

This extension is one of a family of package managers for VS Code that share a layout and a home in
the **Top Marks Package Managers** Activity Bar container. See the [suite overview](../../README.md)
for the rest of the family:

- [NuGet Package Manager](../nuget-package-manager/README.md)
- [JavaScript Package Manager](../javascript-package-manager/README.md)
- [Composer Package Manager](../composer-package-manager/README.md)
- [Cargo Package Manager](../cargo-package-manager/README.md)
- [Python Package Manager](../python-package-manager/README.md)
- [Maven Package Manager](../maven-package-manager/README.md)
- [Dart Package Manager](../dart-package-manager/README.md)

## Licence

Copyright (c) 2026 Top Marks Development Limited. Licensed under
[GNU Affero General Public License v3.0 only](../../LICENSE).

The view's icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, licensed
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the licence ships with the font in
`media/codicons/`.
