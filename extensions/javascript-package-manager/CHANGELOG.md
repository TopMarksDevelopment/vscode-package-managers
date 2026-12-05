# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release. Every tab and rule is described in the
[user guide](../../docs/guides/javascript.md).

### Added

#### See what you use

- Every `package.json` in your workspace folders, outside build and vendor folders and what your
  `files.exclude` and `search.exclude` hide, up to 1,000, for npm, pnpm, Yarn and Bun. Each
  project's manager comes from its `packageManager` field, an unambiguous lockfile or the
  `topMarksJavaScriptPackageManager.defaultPackageManager` setting.
- **Installed**, with the version the lockfile (or the installed copy) records. A package whose
  version nothing says is marked, never assumed.
- **Sources**: the registries your `.npmrc` configures. **Add registry** and **Remove** edit the
  workspace folder's `.npmrc`.
- **Browse** searches the npm registry, with details for each package and where you already use it.
  Credentials are read from `.npmrc` as npm reads them.

#### Find updates and vulnerabilities

- **Updates** and **Vulnerable**, using the installed version of every project. A package that could
  not be checked is named, never shown as safe or up to date.

#### Change your dependencies

- **Install** (as a dependency, dev dependency or optional dependency), **Uninstall**, **Update**
  and **Update all**, through the project's own package manager in a trusted workspace. Nothing
  edits a manifest or lockfile itself, and a change across several projects can be cancelled between
  projects.
- **Consolidate**, to give every project the same version of a package.
- `npmPath`, `pnpmPath`, `yarnPath` and `bunPath` (all under `topMarksJavaScriptPackageManager.`)
  choose the program to run.

### Security

- Nothing of yours is sent until you trust the workspace: no credential, not even one from your own
  `~/.npmrc`. A package a registry refuses or does not show without one says to trust the folder,
  rather than that it was not found.
- A credential goes only to the host it belongs to, and is chosen again for every redirect.
- Package managers run only in a folder on this machine's disk, by a program found outside the
  workspace.
- Answers and files are bounded, and what a registry sends is shown as text. Tokens never appear in
  a log or an error.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
