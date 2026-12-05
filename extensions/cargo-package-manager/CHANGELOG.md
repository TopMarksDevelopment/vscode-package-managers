# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release. Every tab and rule is described in the [user guide](../../docs/guides/cargo.md).

### Added

#### See what you use

- Every `Cargo.toml` in your workspace folders, outside build and vendor folders and what your
  `files.exclude` and `search.exclude` hide, with workspaces read as Cargo reads them.
- **Installed**, with the version `Cargo.lock` records, or the requirement when there is no lock.
- **Sources**: crates.io and every registry your Cargo configuration declares. **Add registry** and
  **Remove** edit a sparse registry in a workspace's `.cargo/config.toml`.
- **Browse** searches crates.io, with details for each crate and where you already declare it.

#### Find updates and vulnerabilities

- **Updates**, saying whether the lock can move or the requirement must change. A crate that could
  not be checked is named, never shown as up to date.
- **Vulnerable**, from OSV (which includes RustSec), in a trusted workspace. Advisories that
  `cargo audit` is set to ignore are not counted.

#### Change your dependencies

- **Install, Uninstall, Update and Update all**, through `cargo add`, `cargo remove` and
  `cargo update`, one project at a time, with the result read back.
- Renamed, target-specific, optional and workspace-inherited dependencies.
- **Consolidate**, to give every project the same requirement for a crate, and **Create Cargo.lock**
  for a project that has none.
- `topMarksCargoPackageManager.cargoPath` chooses the Cargo to run.

### Security

- Nothing of yours is sent until you trust the workspace, and the workspace's own Cargo
  configuration is ignored until then.
- Registry tokens go only to the registry they belong to.
- Cargo is not started when a project's own files would make it run their program or send your token
  elsewhere. The message names the file.
- Answers from crates.io and OSV are treated as untrusted and shown as text.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
