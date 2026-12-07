# Go manager design

The Go manager (`extensions/go-package-manager`) manages the direct requirements in `go.mod` files.
It reads `go.mod`, `go.sum` and `go.work` itself, looks modules up in the module proxies of the
user's own Go configuration, and runs the `go` command for every change. How to use it is in
[its README](../../extensions/go-package-manager/README.md); what every manager shares (the view,
the HTTP client, the rule before trust, how a program is found) is in
[the family design](package-manager-family.md).

The behaviour of `go` described here was checked against Go 1.24. Go 1.21 is the oldest Go the
manager runs.

## What it does

| Tab         | What it shows                                                                         |
| ----------- | ------------------------------------------------------------------------------------- |
| Browse      | One module path looked up in the proxy; the module proxy protocol has no search       |
| Installed   | Direct requirements, grouped by module across projects, with the version `go.mod` has |
| Vulnerable  | OSV advisories for the recorded versions; modules that could not be checked are named |
| Updates     | The highest version that may be offered, and what else taking it changes; Update all  |
| Consolidate | Modules required at different versions by different projects, raised to the highest   |
| Sources     | The proxy chain, `direct` and `off`, and the private patterns; read-only              |

The details panel shows a module's versions (a retracted one marked), whether it is deprecated, the
date of the chosen version, the `go` line it needs, whether `go.sum` holds its hashes, and the
projects that require it. It has no licence, description or links, because the proxy protocol
carries none.

## Finding projects

A project is a `go.mod` with a `module` directive, outside `vendor/`, `testdata/`, the folders every
manager skips and what the user's `files.exclude` and `search.exclude` hide (the family's
`findWorkspaceFiles`); a `go.work` is found whatever those settings say. At most 1,000 are read, the
first by path; past that the view says so. Only workspace folders and files on this machine's disk
(`file:` locations) are read, through the family's `localFolders` and `localFolderPaths`.

- **Workspaces.** A `go.work` inside the workspace folder makes the modules it `use`s its members. A
  `use` that is absolute, leaves the workspace folder or names a folder with no `go.mod` is named
  and not followed. A `go.work` is not a project.
- **Direct requirements only.** A `require` without `// indirect` is a row. An indirect one is
  counted on the project and not listed. The comment is the repository's word, so a wrong one only
  changes what is shown.
- **The recorded version is exact.** Go's minimal version selection builds the highest version any
  module of the graph asks for. The view shows what `go.mod` says, and says when another member of
  the same `go.work` asks for a higher one.
- **`replace` and `exclude`.** A replaced module is listed with the kind of replacement (a folder or
  another module), never its path. It is not offered changes and is not checked for advisories,
  because the version in `go.mod` is not what is built. An excluded version is never offered.

### Reading the files

`go.mod`, `go.sum` and `go.work` are text, read by the extension's own scanner (`goSyntax.ts`,
`goMod.ts`, `goWork.ts`, `goSum.ts`), whose time is linear in the file. Go is never run to read:
`go list`, `go mod graph` and `go env` run Go in the project, where a `go` line can make it switch
toolchain ([Which Go runs](#which-go-runs)).

- The scanner follows Go's lexer: one directive per line or a parenthesised block, `//` comments,
  bare, double-quoted and back-quoted strings. It reads `module` (with a `Deprecated:` comment above
  it), `go`, `toolchain`, `require`, `replace`, `exclude`, `retract` and, in `go.work`, `use`.
  `godebug`, `tool` and `ignore` are skipped. Its fixture is Go's own reading of a file with every
  form (`go mod edit -json`).
- A file Go refuses is a project with a reason and no rows, never a guess.
- Bounds: a `go.mod` or `go.work` up to 2 MB and 20,000 directives, a `go.sum` up to 16 MB and
  400,000 lines; at most 5,000 requirements and 1,000 replacements, exclusions or `use` directives
  in one file. A file over a bound is a project with a reason.
- `go.sum` is read only for whether a module version has both of its hashes; the hash itself is
  never used.
- Maps are `Map`s or null-prototype objects, so a module called `__proto__` is an ordinary name.

## Versions and updates

Versions are Go's: `v` and three numbers without leading zeros, an optional pre-release and build
metadata. Ordering is semantic versioning's; `+incompatible` takes no part in it. `v1` and `v1.2`
are dropped, as they are not valid module versions. A path ending `/vN` (N ≥ 2) is a different
module, and the view never offers a version of another major path. The `go` line is compared as Go
compares it (`internal/gover`), tested with Go's own vectors.

The update candidate is the highest version in the proxy's list that is valid and not a
pseudo-version, not a pre-release unless **Include prerelease** is on or the baseline is one, not
retracted by the module's latest `go.mod`, and not excluded by the project. The candidate's own
`go.mod` is read for its `go` line: if it is higher than the project's, the row says the update
raises it (Go also adds a `toolchain` line); if it is higher than the installed Go, the update is
refused, because every run sets `GOTOOLCHAIN=local` and Go would refuse it.

A requirement pinned to a commit (a pseudo-version) is compared as `go list -m -u` compares it: the
highest release is offered only if it is higher by version and was made at or after the commit's
time, to the second (`findPinnedUpdate`). Go does not fall back to a lower release, and neither does
the view. The proxy cannot say whether the release contains the commit, and the row says so.
**Update all leaves a pin alone**, because a pin is a choice; the row's own Update moves it.

## Before the workspace is trusted

The manager meets [the family rule](package-manager-family.md#before-the-workspace-is-trusted). It
runs nothing, not even `go version`, and writes nothing. It reads the project files and the user's
own Go configuration, and asks the proxies of that configuration, as the public:

- No credential is sent. The user's `.netrc` is read only to learn which proxies have an entry, so
  that their answers short of a success are not believed (below); nothing of it is sent or kept.
- OSV is not asked: a third party is asked only once the workspace is trusted.
- Only module paths and versions the project's files declare, and a path the user types in Browse,
  are sent.

A repository cannot name a proxy, a private pattern or a credential: Go has no such directive. That
is why the proxies can be asked before trust.

## Sources and credentials

### Where the configuration comes from

Go's source settings are the user's: the environment (when not empty), then the user's `go env` file
(`GOENV`, else `go/env` in the user-config folder; `GOENV=off` turns it off), then Go's defaults
(`GOPROXY=https://proxy.golang.org,direct`, `GOAUTH=netrc`). `GOENV`, `XDG_CONFIG_HOME` and the
file's path must be absolute. `go env` is not run to read them (`goEnvironment.ts`).

### The proxy chain

`GOPROXY` is read as Go reads it (`parseProxyChain`): `,` goes on to the next entry after a 404 or
410, `|` after any failure, and `direct` and `off` end the chain.

- An entry is asked only if it is https, or http to this machine, with no query or fragment. Any
  other entry is skipped with the reason.
- **`direct` is never asked.** It means the version control host a module path names. A module only
  `direct` could serve is a skipped lookup with that reason, not a missing module.
- **Private modules are not sent anywhere.** A path that matches `GOPRIVATE` or `GONOPROXY`, by Go's
  matcher (`privatePaths.ts`), is asked of no proxy and not of OSV. Only those two variables make a
  module private.
- Lookups ask for `@v/list`, `@latest`, a version's `.info` and `.mod`, with the path escaped as the
  protocol says. At most 1,000 modules are looked up in the background, ten requests at a time, and
  the rest are named as not looked up. A request ends after 30 seconds and refuses a body over 32
  MB.
- A `list` and an `.info` are kept until Refresh; a `.mod` never changes and is kept for the
  session.

### Credentials

A credential comes only from the user's own configuration (`openProxyAccess`, `moduleProxy.ts`):

- the user's `.netrc` (the file `NETRC` names, else `~/.netrc`; `_netrc` on Windows), matched by
  host and port as written in the address, as Go matches it; or
- a user name and password written in the proxy's `GOPROXY` entry.

It is sent only in a trusted workspace, and only when `GOAUTH` is `netrc` (its default; spaces
around it are ignored). It goes as Basic authentication to that proxy alone, over https or to this
machine. A request that carries one follows no redirect: a redirect ends the lookup, and the path is
not asked of the next proxy, even after `|`.

- `GOAUTH` with any other value (`off`, a program, `git`, or `netrc` followed by anything) means no
  credential at all, and the `.netrc` is not read. The extension never runs a `GOAUTH` command,
  `git credential`, a credential helper or `go env -w`.
- The `.netrc` read is the file `NETRC` names, else the one in the user's home folder, and only by
  an absolute path (`netrcFile`). Whether it lies inside a workspace folder is not checked, so with
  the home folder open as the workspace, the user's own `.netrc` is still read. A `default` entry
  ends the reading of the user's file, and a line whose first word starts with `#` is a comment.
  Where Go might read either differently, the view sends less.
- A user name or password that cannot be one header value is not sent.
- The address and credential are held in private fields of an object (`ProxyAddress`). Only the
  proxy's host is ever shown, logged or put in an error. A refused credential is reported as not
  accepted and never repeated.

**A proxy asked without the credential Go would send is never believed when it says "not found".**
That is a proxy whose `GOPROXY` entry has a user name and password the view does not send, one the
user's `.netrc` has an entry for while the workspace is untrusted, and every proxy when `GOAUTH`
names a program or Git (Go would run it and ask again after any 4xx). Any answer from such a proxy
other than 200 ends the lookup, whatever the separator, with a message that says how it was asked.
No later proxy, `proxy.golang.org` least of all, is asked: a company proxy that hides its modules
from a stranger would otherwise send their paths to a public one that Go itself would never ask.

### The Sources tab

Sources lists each `GOPROXY` entry, `direct` and `off`, and the patterns of `GOPRIVATE`, `GONOPROXY`
and `GONOSUMDB` with how many of the workspace's modules each covers, and where each setting came
from. A row shows a host, never an address or a user name
([source rows](package-manager-family.md#source-rows)). **Open** shows the user's own `go env` file.
Adding or removing a source is not offered: that is `go env -w`, which writes the user's
configuration.

## Advisories

Vulnerabilities come from OSV (`POST https://api.osv.dev/v1/querybatch`, ecosystem `Go`), a host
fixed in the code, through the family's OSV client. OSV is asked only in a trusted workspace, by
module path and version and nothing else, for at most 1,000 modules in batches of 100.

- A module is **unchecked**, never "no vulnerabilities", and is named, when its version is a
  pseudo-version or `+incompatible`, when it is replaced or private, when the request failed or a
  record could not be read.
- The version is sent without its `v` (`osvVersion`), as OSV's Go records write it; OSV answers the
  same either way. Each record is checked again locally against the recorded version, and one whose
  range cannot be read is named.
- Records of one vulnerability are merged by alias and shown under the GitHub id when there is one.
  Severity is the record's own, else `unknown`: Go's own database often gives none, and the view
  does not invent one.
- The standard library and toolchain are not asked about.

## Which Go runs

With the default `GOTOOLCHAIN=auto`, a `go 1.99` line in a project's `go.mod` makes every `go`
command run in that folder, `go env` included, try to download Go 1.99 and switch to it. A
repository could so choose a program that runs in the user's name. So:

- every run sets `GOTOOLCHAIN=local`, and a project that wants a newer Go gets Go's refusal;
- `go version` runs once per program, only in a trusted workspace, from the extension's own storage
  folder, never from a project;
- the `go` and `toolchain` lines are only shown and compared.

`go` is found by the family's `locateExecutable` (`GoLocator`): the machine-scoped
`topMarksGoPackageManager.goPath`, else `go` on the `PATH`, by full path, never from a relative
`PATH` entry or one inside a workspace folder. On Windows only `go.exe` is accepted, so nothing goes
through `cmd.exe`. The program is started with `execFile` (`createGoRunner`) and an environment of
the user's own, the family's rule against a lookup in the current directory, `GOTOOLCHAIN=local`,
and a `PATH` with no entry inside the project or any workspace folder (`goChildEnvironment`): Go
starts `git` and other version control tools by name for a direct fetch. If no entry is left,
nothing is started. A Go older than 1.21, which has no `GOTOOLCHAIN`, is refused.

`GOFLAGS`, `GOWORK`, `GOPROXY` and the rest of the user's Go environment are passed on unchanged: a
Go the user installed and configured is their choice.

## Changes

Changes run only for a click in a trusted workspace, one command per module per project, in the
project's folder. Each step reads the project again and applies the guards just before it runs.

| Change        | Command                           | Checked afterwards                               |
| ------------- | --------------------------------- | ------------------------------------------------ |
| Install       | `go get -- module@version`        | Requirement in `go.mod`, direct or `// indirect` |
| Update        | `go get -- module@version`        | Requirement in `go.mod`                          |
| Uninstall     | `go mod edit -droprequire=module` | Requirement gone                                 |
| Create go.sum | `go mod download all`             | `go.sum` exists, `go.mod` unchanged              |

- A module path and a version are checked against Go's rules (`isValidModulePath`, `isValidVersion`)
  in the message and again where the command is built (`buildInvocation`). Neither can start with
  `-`, and `--` ends `go get`'s options. The webview sends a project location and a module the host
  listed, never a path, an option or a command.
- `go get` resolves, so it can move other requirements, the `go` line and the `toolchain` line. The
  read-back compares the whole set before and after and reports every difference. The confirmation
  for Install and Update says other requirements can move.
- A module nothing imports is recorded by Go as `// indirect`. The view says so and does not rewrite
  the line.
- Go's output goes to the output channel through the family's output filter, and every failure is
  reduced to a host before it is shown.
- **Consolidate** raises the lower projects to the highest recorded version, one `go get` each, and
  never lowers one: a step is skipped once the requirement has reached the target. A project that
  replaces the module, excludes the target, vendors or has no `go.sum` is left alone and named, and
  so is every project when the target is a retracted version. A pseudo-version leaves the module
  out, because a commit is not ranked against releases.

### `go.sum` is the lock

Go builds nothing without a module's hashes.

- **Install and Update are refused** in a project that has requirements and no `go.sum` (in a
  workspace, no `go.sum` or `go.work.sum`): the first `go get` would record the hashes of whatever
  the proxy answers at that moment, as the user's click. Uninstall is allowed: it edits `go.mod`
  only and downloads nothing.
- **Create go.sum** is the way out. It runs `go mod download all`, which records the hashes of every
  module in the graph (in a workspace, in `go.work.sum`) and leaves `go.mod` as it was. It downloads
  every module into the user's module cache from the user's proxies, and from version control where
  `direct` allows; the notice says so first. It never replaces or adds to a `go.sum` that exists.
- **A project with `vendor/modules.txt` is not changed**: after `go get` the vendor folder would no
  longer match and Go would refuse to build.

## Design decisions

- **Uninstall is `go mod edit -droprequire`, not `go get module@none`.** `@none` also removes the
  direct requirements that need the module, which the user never named.
- **Create go.sum does not run `go mod tidy`.** `tidy` also rewrites `go.mod`, for example by
  dropping requirements nothing imports, and a button that creates the lock must not edit the
  manifest.
- **One command per module, never a batch.** A batch fails as a whole, but cancelling between steps,
  the per-step read-back and an update that needs a newer Go failing alone all need one command
  each.
- **The extension never edits a Go file itself**: not `go.mod`, `go.sum`, `go.work`, `go.work.sum`
  nor a `go env` file. Every change is Go's.
- **Browse needs a whole module path.** The module proxy protocol has no search, `index.golang.org`
  is a feed of new versions, and pkg.go.dev has no stable public search API.
- **A credential may go to a proxy over http on this machine,** where Go sends one over https only.
  A registry on this machine is the only one a test can stand up, and the other managers allow the
  same. So once trusted, a `.netrc` entry for `http://127.0.0.1` is sent, where Go would send none.
- **A module served only by a company proxy is asked of OSV** (once trusted) unless `GOPRIVATE` or
  `GONOPROXY` covers it. Those are the variables Go itself uses to keep a path private; set one to
  keep the path from OSV.

## Limits

User-facing limits, and what to do about each, are also in [Known limits](../known-limits.md).

- **No search.** Browse looks up an exact module path.
- **Indirect requirements, `tool`, `godebug` and `ignore`** are read past, not shown, and the
  module's own `retract`s are not rows.
- **Moving to another major version** (`/v2`) is moving to a different module, and is not offered.
- **`go.work` and `replace` are not edited.** That would be the extension editing a manifest.
- **Vendoring, `GOFLAGS=-mod=` and `-modfile=`** are not supported. A `go.work` above the workspace
  folder is not read by the view, though Go finds it when it runs.
- **Direct (version control) lookups, `GOAUTH` commands, `GOAUTH=git` and a `.netrc` `default`
  entry** are not used: they would run programs or send a credential to a host nobody named.
- **A distribution that changes `GOROOT/go.env`** is not seen: the view uses Go's own defaults.
- **Standard library and toolchain advisories** depend on the `go` and `toolchain` lines, not on a
  requirement, and are not asked.
- **An advisory is about a module version, not the code you call.** Whether a vulnerable function is
  reachable is what `govulncheck` answers.
- **Update all and Consolidate skip pins.** A requirement pinned to a commit is moved only by its
  own Update.

## Fixtures

The tests read real output of Go, captured offline in scratch folders (`src/test/fixtures/go/`: a
`go.mod` with every form and Go's reading of it, version ordering, a workspace with `go.sum` files),
real answers from `proxy.golang.org` and OSV, each saved unedited with a README of its address, time
and status, and synthetic answers for every hostile input, planted secret and failure. Tests that
run the real Go build a `file://` proxy of generated modules and skip when Go is not installed. A
leak test plants a distinct fake secret in each place a credential can come from (the environment's
`GOPROXY`, the user's `go env` file, a `.netrc`), trusted and not, and searches every output for it.
