# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release.

### Added

#### Open the managers from one place

- The **Top Marks Package Managers** container in the Activity Bar. Each Top Marks package manager
  you install (NuGet, JavaScript, Composer, Cargo, Go, Python, Maven and Dart) adds its own view to
  it.
- With more than one manager installed, the views start collapsed, so you open the one you want.
- Every manager lists this extension as a dependency, so it is installed with the first one. You can
  also install it on its own to reserve the container.

### Security

- The extension has no runtime code and no settings. It reads no files, starts no programs and makes
  no network requests.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
