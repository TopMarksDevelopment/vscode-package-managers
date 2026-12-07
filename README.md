# Top Marks Package Managers

[![CI](https://github.com/TopMarksDevelopment/vscode-package-managers/actions/workflows/ci.yml/badge.svg)](https://github.com/TopMarksDevelopment/vscode-package-managers/actions/workflows/ci.yml)
[![Licence: AGPL-3.0-only](https://img.shields.io/badge/licence-AGPL--3.0--only-0d6258)](LICENSE)

If you like what we do, then a sponsorship, or one time donation would mean the world!

[![Support us on ko-fi](https://img.shields.io/badge/support_me-ko--fi-yellow.svg?style=flat-square&logo=kofi)](https://ko-fi.com/N4N01TXZCB?utm_source=GitHub&utm_medium=Repo%20Shield)
[![Buy me a coffee](https://img.shields.io/badge/buy_me-a_coffee-yellow.svg?style=flat-square&logo=buy-me-a-coffee)](https://buymeacoffee.com/topmarksdevelopment?utm_source=GitHub&utm_medium=Repo%20Shield)
[![PayPal donate button](https://img.shields.io/badge/support_me-paypal-yellow.svg?style=flat-square&logo=paypal)](https://www.paypal.com/donate?hosted_button_id=5UFB62RB4AWNL&utm_source=GitHub&utm_medium=Repo%20Shield)
[![Sponsor through GitHub](https://img.shields.io/badge/sponsor_me-github-yellow.svg?style=flat-square&logo=github)](https://github.com/sponsors/TopMarksDevelopment?utm_source=GitHub&utm_medium=Repo%20Shield)

Why not join the discord community for devs everywhere:
[![Discord](https://img.shields.io/badge/Discord-Top_Marks_Community-yellow?logo=discord&style=flat-small)](https://discord.com/invite/dPG4utpAV6?utm_source=GitHub%20Shield&utm_medium=Connect)

---

A suite of VS Code extensions that give every ecosystem in your workspace the same package manager:
list the dependencies of every project, see which are outdated or vulnerable, search the registry,
and install, update, consolidate and remove packages, all from one sidebar view with one layout.

Each ecosystem is its own extension, built around that ecosystem's real tooling and rules, so you
install only what you use. They share a look, a layout and a home in the **Top Marks Package
Managers** Activity Bar container.

![VS Code with the Top Marks Package Managers side bar open: the JavaScript manager's Updates tab lists outdated and vulnerable npm packages from two demo projects, the other managers sit collapsed above and below it, and one project's package.json is open in the editor](docs/images/suite-overview.png)

> [!IMPORTANT]
>
> These extensions are in preview. Review package changes in source control before committing them,
> and report problems through GitHub Issues.

## Contents

- [The extensions](#the-extensions)
- [How they fit together](#how-they-fit-together)
- [Install](#install)
- [Security and limits](#security-and-limits)
- [Contributing](#contributing)
- [Licence](#licence)

## The extensions

| Extension                                                                                                                                                      | Manages                                                                                         | Status  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------- |
| <img src="extensions/nuget-package-manager/icon.png" width="32" alt=""> [**NuGet Package Manager**](extensions/nuget-package-manager/README.md)                | .NET projects (`PackageReference`)                                                              | Preview |
| <img src="extensions/javascript-package-manager/icon.png" width="32" alt=""> [**JavaScript Package Manager**](extensions/javascript-package-manager/README.md) | `package.json` through npm, pnpm, Yarn and Bun                                                  | Preview |
| <img src="extensions/composer-package-manager/icon.png" width="32" alt=""> [**Composer Package Manager**](extensions/composer-package-manager/README.md)       | `composer.json` projects through Composer                                                       | Preview |
| <img src="extensions/cargo-package-manager/icon.png" width="32" alt=""> [**Cargo Package Manager**](extensions/cargo-package-manager/README.md)                | `Cargo.toml` projects and workspaces: updates, vulnerabilities, changes and sources             | Preview |
| <img src="extensions/go-package-manager/icon.png" width="32" alt=""> [**Go Package Manager**](extensions/go-package-manager/README.md)                         | `go.mod` and `go.work` projects: updates, vulnerabilities, changes and sources                  | Preview |
| <img src="extensions/python-package-manager/icon.png" width="32" alt=""> [**Python Package Manager**](extensions/python-package-manager/README.md)             | `pyproject.toml` (uv, Poetry) and requirements files: updates, vulnerabilities, changes         | Preview |
| <img src="extensions/maven-package-manager/icon.png" width="32" alt=""> [**Maven Package Manager**](extensions/maven-package-manager/README.md)                | `pom.xml` projects and reactors: where each version was set, updates, vulnerabilities, changes  | Preview |
| <img src="extensions/dart-package-manager/icon.png" width="32" alt=""> [**Dart Package Manager**](extensions/dart-package-manager/README.md)                   | `pubspec.yaml` packages, pub workspaces and Flutter projects: updates, vulnerabilities, changes | Preview |
| <img src="extensions/package-manager-container/icon.png" width="32" alt=""> [**Package Managers**](extensions/package-manager-container/README.md)             | The shared Activity Bar container the others live in                                            | Preview |

Cargo, Go Modules, Python, Maven and Dart read, check, change and show their sources. The reasoning
and the order are in
[the package manager family design](docs/architecture/package-manager-family.md).

## How they fit together

- **Independent.** Each manager owns its project discovery, version rules, registries and write
  operations. To change packages it runs the ecosystem's own tool (`npm`, `pnpm`, `yarn` or `bun`,
  `composer`, `cargo`, `go`, `uv` or `poetry`, and `dart pub`) rather than editing lockfiles itself.
  NuGet and Maven edit the project files themselves (NuGet runs `dotnet` only for its sources).
  Install one, several or all of them.
- **Consistent.** The same tabs (Browse, Installed, Vulnerable, Updates and, where the ecosystem has
  the concept, Consolidate and Sources), the same package row and the same details panel.
- **Readable.** The views have no colours of their own: every one comes from your VS Code theme, so
  they follow it, Marketplace themes included. They are checked against WCAG 2.2 level AA contrast
  in all eight built-in themes, high-contrast ones included, by an
  [audit that renders the real views in the real themes](docs/standards/testing.md#contrast-and-layout-audit).
- **A user guide each.** Every manager's README covers installation and settings, and its guide in
  [docs/guides](docs/guides/) covers each tab, every rule and what is sent where.
- **Together by default.** Every manager lists the container as an extension dependency, so
  installing a manager installs **Top Marks Package Managers** with it.

## Install

Search the Extensions view for **Top Marks Package Managers**, or for a single manager by name: each
extension is on the Visual Studio Marketplace and on
[Open VSX](https://open-vsx.org/namespace/TopMarksDevelopment), for VSCodium, Cursor and other
editors that install from it. To try an unreleased build, run `npm run package` and install the VSIX
files from `dist/`; the container goes first. Every extension needs VS Code 1.116 or later; an older
one does not load them. See [Getting started](docs/getting-started.md).

## Security and limits

The managers are written for the case where the repository you open is hostile: until you trust the
folder, they run nothing and send nothing of yours. [SECURITY.md](SECURITY.md) says what they do to
keep that, and [Known limits](docs/known-limits.md) what it costs you and what you can do about it.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, validation and pull-request guidance, and
[AGENTS.md](AGENTS.md) for the repository layout and conventions. Security issues follow
[SECURITY.md](SECURITY.md), not the public issue tracker.

## Licence

Copyright (c) 2026 Top Marks Development Limited. Licensed under
[GNU Affero General Public License v3.0 only](LICENSE).

The extensions' icons use [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft,
licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
