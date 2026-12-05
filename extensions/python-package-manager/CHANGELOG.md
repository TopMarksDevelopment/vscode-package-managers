# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release. Every tab and rule is described in the [user guide](../../docs/guides/python.md).

### Added

#### See what you use

- Every `pyproject.toml` (uv or Poetry) and every requirements file in your workspace folders,
  outside build and vendor folders and what your `files.exclude` and `search.exclude` hide, with uv
  workspaces read as uv reads them.
- **Installed**, with each dependency's version from `uv.lock` or `poetry.lock`, or from an exact
  pin in a requirements file.
- **Sources**: PyPI and every index your projects and your own configuration name, and whether a
  credential is sent to each.
- **Browse** looks a package up on PyPI by its exact name, with details for each package, asking the
  indexes a project's own tool would ask.

#### Find updates and vulnerabilities

- **Updates**, saying whether the lock can move, a pin would be replaced, or the update is outside a
  range. A version that needs a newer Python is named and left out.
- **Vulnerable**, from OSV. A package that could not be checked is named, never shown as clear.

#### Change your dependencies

- **Install, Uninstall, Update, Update all** and **Consolidate** for `pyproject.toml` projects,
  through the project's own tool, uv (0.5 or newer) or Poetry (2.0 or newer), after a dialog that
  says what the tool will do. A range is never rewritten, and what differs from what you chose is
  said afterwards. Requirements files are listed and checked, never changed.
- **Create uv.lock** and **Create poetry.lock** for a project that has no lock.
- `topMarksPythonPackageManager.uvPath` and `poetryPath` choose the tool to run, and
  `trustedIndexHosts`, `useNetrc` and `useKeyring` decide which of your credentials may be sent
  (none by default).

### Security

- Nothing of yours is sent until you trust the workspace: no credential, and no package name to an
  index or to OSV.
- A credential goes only to a host your own configuration declares or you list in
  `trustedIndexHosts`, and these settings are taken from your user settings only.
- uv and Poetry run only after a click in a trusted workspace, by a program found outside the
  workspace, and a project whose files could make them send a password elsewhere is not changed.
- Answers from indexes and OSV are treated as untrusted and shown as text, and addresses and
  passwords never reach the view, a log or an error.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
