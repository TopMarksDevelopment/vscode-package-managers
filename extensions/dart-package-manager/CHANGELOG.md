# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release. Every tab and rule is described in the [user guide](../../docs/guides/dart.md).

### Added

#### See what you use

- Every `pubspec.yaml` in your workspace folders, outside build and vendor folders and what your
  `files.exclude` and `search.exclude` hide, with pub workspaces and `pubspec_overrides.yaml` read
  as pub reads them, and Flutter projects marked.
- **Installed**, with each dependency's version from `pubspec.lock`, its section and its source.
- **Sources**: the default repository and each `hosted:` address, with whether a token goes to it.
- **Browse** searches the names of pub.dev's most used packages on your machine, so nothing you type
  is sent. Details show versions (retracted ones marked), discontinued packages and pub.dev's
  points, likes and downloads.
- Tokens for your own repositories, read from the `pub-tokens.json` that `dart pub token add`
  writes.

#### Find updates and vulnerabilities

- **Updates**, inside the constraint (only the lock moves) and past it, never a retracted version.
- **Vulnerable**, from OSV and from a repository's own advisories when it serves them. A package
  that could not be checked is named, never shown as clear.

#### Change your dependencies

- **Install, Uninstall, Update, Update all** and **Consolidate**, through `dart pub add`, `remove`
  and `upgrade`, one package at a time. Flutter projects use their Flutter SDK's own Dart. The files
  are read back afterwards and every difference is said.
- `topMarksDartPackageManager.dartPath` and `topMarksDartPackageManager.flutterSdkPath` choose the
  Dart and Flutter SDK to use.

### Security

- Nothing of yours is sent until you trust the workspace: no token, and no package name to OSV or to
  a repository other than the default.
- A token goes only where pub would send it, and a redirect never takes one along.
- Dart is found only through your own settings or `PATH`, never inside the workspace, and the
  `flutter` launcher is never run.
- Files and answers are bounded, and what a repository sends is read as data.
- Tokens, addresses and passwords never reach the view, a log or an error.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
