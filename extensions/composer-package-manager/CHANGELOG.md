# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release. Every tab and rule is described in the
[user guide](../../docs/guides/composer.md).

### Added

#### See what you use

- Every `composer.json` in your workspace folders, outside build and vendor folders and what your
  `files.exclude` and `search.exclude` hide.
- **Installed**, with the version `composer.lock` records, or the constraint when there is no lock.
- **Sources**: each project's repositories, your global ones and Packagist, which **Choose
  projects…** switches off or on per project.
- **Browse** searches Packagist, with details for each package and where you already use it.

#### Find updates and vulnerabilities

- **Updates**, saying when a newer release needs a new constraint.
- **Vulnerable**, from Packagist's security advisories. A package that could not be checked is
  named, never reported as clear.

#### Change your dependencies

- **Install** (including as a dev dependency), **Uninstall**, **Update** and **Update all**, through
  Composer 2.7.8 or later, one command at a time in a trusted workspace. Nothing edits
  `composer.json` or `composer.lock` itself, and a change of several steps can be cancelled.
- **Consolidate**, to give every project the same constraint for a package.
- **Add repository** and **Remove** for Composer, git and local-folder repositories.
- `topMarksComposerPackageManager.composerPath` chooses the Composer to run, and
  `topMarksComposerPackageManager.consolidateInOneCommand` makes Consolidate faster.

### Security

- Nothing of yours is sent until you trust the workspace: your credentials are held back, and a
  package a repository cannot answer for is not passed on to Packagist.
- Credentials go only to the host they belong to, and a redirect to another host never takes one
  along.
- A redirect never leads to this machine or a private network unless the lookup started there.
- Answers are bounded in size and time, and shown as text.
- Addresses in messages are reduced to their host, and tokens and passwords are hidden.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
