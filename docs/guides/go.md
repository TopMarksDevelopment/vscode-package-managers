# Go Package Manager guide

How the Top Marks Go Package Manager works for you: what each tab shows, how a change is made, where
a module is looked up, and what is sent where. Start with the
[README](../../extensions/go-package-manager/README.md) for installation and settings; the
[Go design](../architecture/go-manager.md) explains why the manager works this way.

- [What the view shows](#what-the-view-shows)
- [Your Go configuration](#your-go-configuration)
- [Running Go](#running-go)
- [Known limits](#known-limits)

In a workspace you trust this extension runs `go` to change your `go.mod` (and `go.sum`) when you
click Install, Update, Uninstall, Create go.sum or Consolidate; it never runs Go to read, and runs
nothing in a workspace you have not trusted.

## What the view shows

- **Installed** lists the direct requirements of every module (a `require` without `// indirect`),
  grouped by module path across projects, showing the version `go.mod` records. A row says what else
  is true of a requirement: a pseudo-version (a commit, not a release), a module that `replace`
  points elsewhere, so that what is built is not that version, or a version whose hash `go.sum` does
  not hold. Indirect requirements are counted on each project and not listed.
- **Workspaces** are read as Go reads them: a `go.work` makes the modules it `use`s its members, and
  a member's hashes come from its own `go.sum` or the workspace's `go.work.sum`. A module that two
  members require at different versions says which version the workspace builds. A `use` of a folder
  outside the workspace is named and never read.
- **Vulnerable** lists the modules whose recorded version has a known vulnerability, from
  [OSV](https://osv.dev) (its Go ecosystem), with the worst severity; a banner on the other tabs
  says how many. A module that could not be checked is **named, never read as clean**: a
  pseudo-version (a commit), a replaced module (what is built is not that version), a
  `+incompatible` version, a private module (see below) and a request that failed each say why. In a
  workspace you have not trusted nothing is sent to OSV.
- **Updates** lists the modules with a newer version that may be offered: the highest release, not a
  pre-release unless **Include prerelease** is on or the module is on one, never a version its
  author retracted or your `go.mod` excludes. It says when an update raises your `go` line (Go moves
  it, and adds a `toolchain` line). A module whose newest release could not be compared is named. A
  requirement pinned to a commit (a pseudo-version) is offered the highest release only when that
  release was made at or after the commit, as Go itself does; the proxy cannot say whether the
  release contains the commit, and the row says so. **Update all** leaves such a pin alone, because
  a pin is a choice: its own Update moves it.
- **Install, Uninstall, Update and Update all** run Go for you, one command per module per project:
  `go get -- module@version` and `go mod edit -droprequire=module`. Go resolves a version, so it can
  also move other requirements and the `go` and `toolchain` lines; **every change is read back and
  listed**, and a result that is not what you chose is a warning. A module nothing imports is
  recorded by Go as `// indirect`, which Installed (direct requirements) does not list until code
  imports it and `go mod tidy` has run; the message says so.
- **Create go.sum** appears for a project that has requirements and no `go.sum` (or, in a workspace,
  `go.work.sum`). Without hashes to check against, Install and Update are refused there. It runs
  `go mod download all`, which downloads every module in the build graph into your module cache from
  the proxies your Go configuration names, and records their hashes; it never replaces a `go.sum`
  that exists and never changes `go.mod`.
- **Consolidate** lists a module that your projects require at different versions and brings the
  lower ones up to the highest recorded version, never down. A project that replaces the module,
  excludes the target or is vendored is left alone and named, and a pseudo-version leaves the module
  out with the reason.
- **Browse** looks one module path up in the proxy, such as `github.com/spf13/cobra`. The module
  proxy protocol has no search, so Browse asks for a whole path.
- **Details** show a module's versions (newest first, a pre-release only when you ask for it or one
  of your projects uses it, a retracted version marked), whether its author has **deprecated** it,
  when the chosen version was published and the Go version it needs, and which of your projects
  require it. A module is asked about when you open it; then a deprecation appears on Installed.
- **Readable in every built-in theme**, with the layout, colours and controls the other managers
  share.
- **Choose updates, or hold a package.** Tick rows on **Updates** and use **Update selected**, or
  **Hold** a package in its details to keep it out of every bulk update and its own **Update**; see
  [Choosing updates and holding packages](../architecture/package-manager-family.md#choosing-updates-and-holding-packages).

The filter button in the view's title bar, beside Refresh, hides the search box, the project picker
and **Include prerelease**, or shows them again. The project picker appears when the workspace has
more than one project.

Projects are every `go.mod` outside `vendor/`, `testdata`,
[the folders every manager skips](../known-limits.md#projects-in-skipped-or-excluded-folders-are-not-listed)
and what your excludes hide, up to 1,000. Reading needs neither Go nor a network: `go.mod`, `go.sum`
and `go.work` are read by the extension.

## Your Go configuration

Go's configuration belongs to you, not to a repository: a `go.mod` cannot name a proxy or a private
pattern. The view reads `GOPROXY`, `GOPRIVATE` and `GONOPROXY` as Go does, from the environment and
then your own `go env` file, and Go's own defaults after that, so a workspace you have not trusted
changes nothing about where a module is looked up.

- A module that `GOPRIVATE` or `GONOPROXY` covers is **never sent to a proxy**; the details say so.
- A proxy is asked only if it is `https` (or `http` on this machine) with no query or fragment. A
  proxy that needs a credential gets yours, **in a workspace you trust**: the entry for its host and
  port in your own `.netrc` (the file `NETRC` names, else `~/.netrc`; `_netrc` on Windows), or the
  user name and password written in its `GOPROXY` entry, sent as Basic authentication to that proxy
  only and never after a redirect. In a workspace you have not trusted every proxy is asked as the
  public: your `.netrc` is read then only to know which proxies have an entry, and nothing of it is
  sent. A proxy Go would send a credential to and the view does not (before trust, or when `GOAUTH`
  is not `netrc`) is never believed: any answer from it but a success ends the lookup, a "not there"
  included, and the module shows that it was asked without its credential ("trust this workspace" to
  look it up, where that is the reason), and no later proxy, `proxy.golang.org` least of all, is
  asked about it. A proxy that refuses answers 401 or 403, which the view reports as a refusal ("did
  not accept the credential from your .netrc", or what to add) and not as a missing module.
- `direct` (the version control host a module path names) is never asked, and `off` stops a lookup;
  a module that only `direct` could serve is reported as not asked, not as missing.
- Go is not run to read any of this. `GOAUTH` other than `netrc` (a program, Git, or `off`) means no
  credential is used, and `GOAUTH` commands and Git's credential helpers are never run. The `.netrc`
  read is only the file `NETRC` names, or the one in your home folder, and only by an absolute path.
  Whether that file lies inside the workspace is not checked, so with your home folder open as the
  workspace, your own `.netrc` is still read. A `default` entry in it is not used.
- **Sources** lists your proxies in order (a host, never an address or a user name), `direct` and
  `off`, the patterns of `GOPRIVATE`, `GONOPROXY` and `GONOSUMDB` with how many of this workspace's
  modules each covers, and where credentials come from. **Open** shows your own `go env` file, which
  can hold credentials; the view never edits it or any Go setting.

Lookups are requests to your proxy for a module's `@v/list`, `@latest`, and a version's `.info` and
`.mod`, which identify this extension and how to reach its maintainers. Nothing but a module path or
a version is sent. **Refresh** asks again.

## Running Go

Changes need Go 1.21 or newer, found through the machine-scoped
**`topMarksGoPackageManager.goPath`** (an absolute path or a command name; empty means `go` on the
`PATH`), so a workspace cannot choose which program runs. Every run has `GOTOOLCHAIN=local`: a `go`
line in a project that asks for a newer Go makes Go refuse (its message is shown) instead of
downloading and switching to another Go. A project that has a `vendor/modules.txt`, a module that a
`replace` redirects, and a version a project `exclude`s are not changed, and say why. Your
`GOPROXY`, `GOFLAGS` and the rest of your Go environment apply to the command as you set them; the
extension never edits `go.work`, `go.mod` other than through Go, or your Go configuration.

## Known limits

The [design](../architecture/go-manager.md#limits) explains each limit, and
[Known limits](../known-limits.md#go) covers those shared by the family and what you can do about
them.

- **Adding or removing a source** is `go env -w`, which writes your configuration, and is not
  offered; edit your `go env` file or environment, then **Refresh**.
- **`GOAUTH` commands, `GOAUTH=git` and a `.netrc` `default` entry** are not used: they would run a
  program or send a credential to a host nobody named.
- **The checks ask in the background**, up to 1,000 modules, ten requests at a time, and name the
  rest as not looked up. OSV is asked for at most 1,000 modules, a hundred at a time, by module path
  and version and nothing else, at `api.osv.dev`, an address no setting or repository can change.
- **An advisory is about a module version, not about the code you call.** The view does not know
  whether a vulnerable function is reachable from your code (that is what `govulncheck` does).
- **The standard library and toolchain** advisories, which depend on your `go` line, are not asked.
- **Indirect requirements, `tool`, `godebug` and `ignore`** are read past, not shown.
- **A `go.work` above the workspace folder** is Go's to find, and the view does not read it.
