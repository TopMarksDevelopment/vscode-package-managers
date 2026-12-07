# Top Marks Maven Package Manager

[![Marketplace version](https://img.shields.io/visual-studio-marketplace/v/TopMarksDevelopment.top-marks-maven-package-manager?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-maven-package-manager)
[![Open VSX version](https://img.shields.io/open-vsx/v/TopMarksDevelopment/top-marks-maven-package-manager?label=Open%20VSX)](https://open-vsx.org/extension/TopMarksDevelopment/top-marks-maven-package-manager)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/TopMarksDevelopment.top-marks-maven-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-maven-package-manager)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/TopMarksDevelopment.top-marks-maven-package-manager)](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-maven-package-manager&ssr=false#review-details)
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

[<img align="right" style="width:50%" src="./images/thumbnail.png" title="Watch the YouTube video" alt="A quick guide to the Top Marks Maven Package Manager">](https://youtu.be/VIDEO_ID)
-->

_**Like it?**
[Leave a review](https://marketplace.visualstudio.com/items?itemName=TopMarksDevelopment.top-marks-maven-package-manager&ssr=false#review-details)
(please)_\
_**Something wrong?**
[Report an issue](https://github.com/TopMarksDevelopment/vscode-package-managers/issues/new/choose)_

See the Maven dependencies of every `pom.xml` in your workspace, where each version was set, and
update them where they are set.

## Project links

- [Getting started](#getting-started)
- [Features](#features)
- [What it looks like](#what-it-looks-like)
- [Requirements](#requirements)
- [Settings](#settings)
- [Private registries](#private-registries)
- [User guide](../../docs/guides/maven.md)
- [Known limits](../../docs/known-limits.md#maven)
- [Security](../../SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Licence](#licence)

> [!IMPORTANT]
>
> This extension is in preview. It runs nothing: not Maven, not `mvnw`, not Java, and nothing under
> `.mvn/`. The only files it changes are `pom.xml` files in your workspace, with its own editor,
> when you ask it to. Report problems through GitHub Issues.

## Features

- **Installed, Vulnerable, Updates and Consolidate** for every `pom.xml`, with the version Maven
  would use as far as the POMs say it.
- **Where each version was set**: in the dependency, a property, a parent POM's
  `dependencyManagement` or an imported bill of materials (BOM), with **Open** to go to that line.
- **Parents and BOMs** outside your workspace are fetched from Maven Central or your own
  repositories as data, so their managed versions are applied.
- **Changes edit the `pom.xml` where the version is set**, with its own editor: Install, Update,
  Consolidate and Remove. A shared place, such as a property several modules use, is confirmed
  first.
- **Vulnerabilities from [OSV](https://osv.dev)** for direct and managed dependencies, only in a
  workspace you trust. Transitive dependencies are not checked, and every list says so.
- **Browse** searches Maven Central by name, or looks up a whole `groupId:artifactId`.
- **Sources** lists, read-only, the repositories asked, in the order Maven asks them.
- **Readable in every built-in theme**, with the layout and controls the other managers share.

The [user guide](../../docs/guides/maven.md) describes each tab and every rule in full.

## What it looks like

<p>
<img src="images/updates.png" width="49%" alt="The Maven Package Manager's Updates tab: outdated artifacts from a demo pom.xml, such as log4j-core 2.14.1 and jackson-databind 2.9.10, each with its newer version and an Update button">
<img src="images/details.png" width="49%" alt="The details of log4j-core, opened from the Vulnerable tab: the advisories that affect 2.14.1, Log4Shell among them, listed by severity, and the versions on Maven Central">
</p>

_Left: the Updates tab, with every outdated artifact. Right: an artifact's details, with the
advisories that affect the declared version._

## Getting started

1. Install this extension. The **Top Marks Package Managers** container in the Activity Bar comes
   with it.
2. Open a folder that holds a `pom.xml`, and open **Maven Package Manager** in that container.
3. See your dependencies, where each version was set, and their updates straight away. Vulnerability
   checks, credentials and changes wait until you trust the workspace.
4. Select **Update**, **Install**, **Consolidate** or **Remove** on a row to edit the `pom.xml`
   where the version is set.

## Requirements

- **VS Code 1.116 or later.** An older VS Code does not load the extension: it says the extension is
  not compatible and names the version it requires.
- **Neither Maven nor Java** is needed: POMs are read and edited by the extension.

## Settings

This extension has no settings of its own. It reads your own Maven settings (`~/.m2/settings.xml`,
or `conf/settings.xml` under `MAVEN_HOME` or `M2_HOME` when that is an absolute path) for your
mirror, the repositories of your active settings profiles, and their credentials. A settings file
that `.mvn/maven.config` names is never read.

## Private registries

Credentials come only from your own settings and environment, and go only to the address they are
declared for, in a trusted workspace. A password written as it is, or as `${env.NAME}`, is used; an
encrypted one is never decrypted. A repository a POM declares is never asked, and no credential is
ever sent to Maven Central itself. Before you trust the workspace, your repositories are asked with
no credential, and one your settings give a credential to that answers "not found" is not believed.

[Private registries and credentials](../../docs/guides/maven.md#private-registries-and-credentials)
in the user guide has the details.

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
- [Dart Package Manager](../dart-package-manager/README.md)

## Licence

Copyright (c) 2026 Top Marks Development Limited. Licensed under
[GNU Affero General Public License v3.0 only](../../LICENSE).

The view's icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, licensed
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the licence ships with the font in
`media/codicons/`.
