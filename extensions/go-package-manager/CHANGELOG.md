# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release. Every tab and rule is described in the [user guide](../../docs/guides/go.md).

### Added

#### See what you use

- Every `go.mod` in your workspace folders, outside build and vendor folders and what your
  `files.exclude` and `search.exclude` hide, with `go.work` workspaces read as Go reads them.
- **Installed**, with each requirement's version from `go.mod`, marked when it is a pseudo-version,
  is replaced, or has no hash in `go.sum`.
- **Sources**: your `GOPROXY` entries, `GOPRIVATE`, `GONOPROXY` and `GONOSUMDB`, and where
  credentials come from.
- **Browse** looks a module up by its whole path in your own proxy, with details for each module:
  versions (retracted ones marked), deprecation and the Go version it needs. A private module is
  never sent to a proxy.

#### Find updates and vulnerabilities

- **Updates**, with a requirement pinned to a commit offered a release only when it is newer by
  version and by date.
- **Vulnerable**, from OSV. A module that could not be checked is named, never shown as clear.

#### Change your dependencies

- **Install, Uninstall, Update and Update all**, through `go get` and `go mod edit -droprequire`,
  with every other change Go made read back and listed. Needs a trusted workspace.
- **Create go.sum** for a project that has requirements and no `go.sum`.
- **Consolidate**, to raise a module to the highest version any project records.
- `topMarksGoPackageManager.goPath` chooses the Go to run. Every run has `GOTOOLCHAIN=local`.

### Security

- Nothing of yours is sent until you trust the workspace: no credential, and no module path to OSV.
- A credential from your `.netrc` or a `GOPROXY` entry goes only to the proxy it belongs to, and is
  never sent when `GOAUTH` names a program.
- A proxy that Go would send a credential to, and this view does not, is never believed when it
  answers "not found", so a private module path does not leak on to `proxy.golang.org`.
- Go is found by full path and never inside the workspace, and every module path and version is
  checked again where it becomes an argument.
- Answers from proxies and OSV are treated as untrusted and shown as text.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
