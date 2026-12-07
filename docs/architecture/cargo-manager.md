# Cargo manager design

The Cargo manager (`extensions/cargo-package-manager`) manages the direct dependencies in
`Cargo.toml` files. It reads manifests, `Cargo.lock` and Cargo's configuration itself, asks
crates.io (or the registry a dependency names) and OSV over HTTP, and uses Cargo for every change it
can. How to use it is in [its README](../../extensions/cargo-package-manager/README.md); what every
manager shares is in [the family design](package-manager-family.md).

## What it does

| Tab         | Cargo                                                                                 |
| ----------- | ------------------------------------------------------------------------------------- |
| Browse      | crates.io search                                                                      |
| Installed   | Dependencies of the three kinds, grouped by crate, showing the locked version         |
| Vulnerable  | OSV advisories for the locked versions; crates that could not be checked are named    |
| Updates     | Newer versions, within the requirement or past it; **Update all** moves only the lock |
| Consolidate | Crates whose requirements differ in meaning across the projects of a workspace        |
| Sources     | crates.io and the declared registries and sources; add and remove a sparse registry   |

A row shows the locked version, or the requirement when there is no lock. A crate's details show its
versions (yanked ones marked), licence, `rust-version`, links, features (read-only) and the projects
that declare it.

## Finding projects

A project is a `Cargo.toml` with a `[package]` or a `[workspace]` table, outside `target/`,
`vendor/`, `node_modules/` and `.git/` (`workspaceFiles.ts`).

- **Workspaces** are read as Cargo reads them. A package belongs to the nearest `[workspace]` root
  above it when the root's `members` (minus `exclude`) name it, when it is the root's own package,
  or when a member depends on it by a path inside the root's folder. A package under a root that
  does not include it is listed on its own, with a note that Cargo refuses it. In a pattern, `*`
  matches within one path segment and `**` across segments; `?` and `[…]` are read as themselves.
- **A virtual root** (a `[workspace]` with no `[package]`) is listed as `<folder> (workspace)`. Its
  rows are its `[workspace.dependencies]`, each saying which members inherit it.
- **One lockfile.** A workspace shares one `Cargo.lock` at its root; a lone package has its own.
- **Direct dependencies** are `[dependencies]`, `[dev-dependencies]` and `[build-dependencies]`, and
  the same under `[target.<triple or cfg>]` (shown with the condition). `[patch]`, `[replace]` and
  `[features]` are not dependencies and are not listed. A `path` or `git` dependency is listed but
  never looked up, updated or checked for vulnerabilities.
- **A manifest of the wrong shape is not read**, as Cargo would not read it: a table that is not a
  table (`workspace = 1`, a `[[package]]` copied from a lockfile) names the file in a warning, and
  it lists no project.
- **The work is bounded**, because the repository is untrusted and discovery runs before trust
  (`projects.ts`). At most 1,000 `Cargo.toml` files (the family's `MAX_PROJECTS`, `projectCap.ts`),
  200 `members` and 200 `exclude` entries per root (`MAX_WORKSPACE_PATTERNS`, `manifest.ts`), and a
  matching budget of 100 million characters, a pattern's length times a folder's
  (`MAX_MEMBERSHIP_WORK`). Past any of them no project is listed and a warning says why: membership
  decides which `Cargo.lock` a change writes, so a guess is worse than nothing.
- **Reading needs neither Rust nor Cargo.** TOML is read by `smol-toml` (`toml.ts`), bounded in
  size: a manifest or configuration file to 2 MB, a lockfile to 16 MB. Every table has a null
  prototype and is read only through its own keys. A parse error keeps the line, column and reason,
  never the text the library quotes, which could hold an address with a password.
- **`Cargo.lock` versions 3 and 4** are read. An older or newer format is not, and the project says
  so rather than guessing versions.

## Versions

Cargo's versions are semver 2.0. The manager has its own version and requirement reader
(`versions.ts`, `requirements.ts`), tested against Cargo itself: a fixture records which of 25
versions Cargo matches for each of 161 requirements.

- **Baseline** is the version `Cargo.lock` records for the dependency, found through the member's
  own `[[package]]` entry, never by name alone, because one crate can be locked at several versions.
  A project without a lock has no baseline: it lists its requirements and is not offered updates or
  checked.
- **Updates** are _within the requirement_ (`cargo update --precise` moves the lock) or _past it_
  (`cargo add` writes a new requirement). **Update all** does only the first, so a bulk action never
  rewrites a requirement. A yanked version is never offered; a yanked baseline is marked.
- **Rust version.** The Updates tab offers the highest version the project's `rust-version` allows
  and says when a newer one needs a newer Rust. A project that declares none is not given one.

## Before the workspace is trusted

The manager meets [the family rule](package-manager-family.md#before-the-workspace-is-trusted):

- **It runs nothing and writes nothing**, not even `cargo --version` (`viewProvider.ts`,
  `findCargo`).
- **It reads only the user's own Cargo configuration** (`$CARGO_HOME/config.toml`). Every
  `.cargo/config.toml` in or above the opened folder is the repository's and is ignored, with a
  warning (`config.ts`, `CargoConfiguration.load`). The same holds for a workspace's
  `.cargo/audit.toml`.
- **It asks crates.io and the sparse registries the user's own configuration declares**, including a
  sparse source that replaces crates.io there, with no token. The token check is where the token is
  chosen (`CargoConfiguration.tokenForId`), so no caller can send one early.
- **A registry that would have had a token is not believed** when it says a crate is missing. If its
  `config.json` says `auth-required`, no crate is asked of it. If it answers 401, 403, 404, 410 or
  451 and did not say it needs no token, the crate says "Trust this folder to look it up", and the
  name goes to no other source (`cratesIo.ts`, `TrustRequiredError`).
- **OSV is not asked** (`packageChecks.ts`, `planAudits`), and each crate says why. Granting trust
  refreshes the view.

## Once trusted

### Running Cargo

Changes run `cargo`, found in this order by the family's `locateExecutable`:

1. `topMarksCargoPackageManager.cargoPath`, a machine-scoped setting, so a workspace cannot choose
   the program. An absolute path there is used as written: it is not checked to exist, to be outside
   the workspace, or to be an `.exe`;
2. `cargo` on the `PATH`, by full path, skipping relative entries and entries inside a workspace
   folder.

`cargo --version` runs once per executable, from the extension's global storage folder, never from a
project. Cargo 1.66 or newer is required (`cargo remove`). On Windows Cargo is `cargo.exe`, so no
command line goes through `cmd.exe`.

Each command runs in the project's folder, because Cargo reads `.cargo/config.toml` from the folder
it runs in. So a change runs with the project's own configuration, as running Cargo there yourself
would. What the manager does about that (`cargoRunner.ts`, `cargoEnvironment`):

- **The environment** is the user's, with `RUSTUP_AUTO_INSTALL=0` (so `rustup`'s shim refuses a
  toolchain a `rust-toolchain.toml` pins and that is not installed, instead of downloading it) and
  `CARGO_TERM_COLOR=never`. Its `PATH` keeps only absolute entries outside the project folder and
  every workspace folder (the family's `withPathOutside`), because Cargo starts `rustc`, `git` and
  credential providers by name. With no entry left, nothing runs. `CARGO_HOME` is passed to Cargo as
  it is, even when it is relative or inside the workspace; only the extension's own reading of "your
  configuration" refuses such a value (below).

- **A project's configuration may not name a program by path** (`configPrograms.ts`). Before Cargo
  starts, the runner reads every `.cargo/config` and `.cargo/config.toml` from the folder Cargo runs
  in up to the root, both as named and by real path, except the user's own (`$CARGO_HOME`'s and
  `~/.cargo`'s), which are never judged. `$CARGO_HOME` counts as the user's only when it is an
  absolute path outside every workspace folder, links resolved (`cargoHome.ts`); otherwise only
  `~/.cargo` is. It starts nothing when one names a program by path: `build.rustc`,
  `build.rustc-wrapper` or `build.rustc-workspace-wrapper`, or a credential provider in
  `registry.credential-provider`, a registry's `credential-provider`,
  `registry.global-credential-providers` or `[credential-alias]`. That covers the program after
  `cargo:token-from-stdout`, and a `cargo:`-looking name that holds a separator. A file with any
  `include` key is refused too, since Cargo merges the files it names, and so is one that cannot be
  read or understood (not TOML, or over 1,000,000 characters). The files are read first and Cargo is
  started after, so a file changed in between is not seen. A bare name is let through: Cargo looks
  it up on the filtered `PATH`, outside the workspace, so a version manager's shim there is still
  the limit. The keys were listed against Cargo 1.97.0; a later Cargo may add another key that names
  a program. A repository that commits a wrapper by path gets no change through the view; it can
  name a wrapper on the `PATH`, or be changed in a terminal.
- **A project's configuration may not redirect the user's registries or Cargo's traffic** (the same
  check, the same files). Cargo keys a token by the registry's name, so a project file that gives a
  registry the user names another `index` has Cargo send the user's token there (seen with Cargo
  1.97.0: `cargo generate-lockfile` sent the token in `$CARGO_HOME/credentials.toml` to the
  project's address). Nothing starts when a project file defines `[registries.<name>]`, with any
  key, for a name the user's own configuration names: a `[registries.<name>]` in `$CARGO_HOME`'s or
  `~/.cargo`'s `config`, `config.toml` (and the files their `include` names), `credentials` or
  `credentials.toml`, or a `CARGO_REGISTRIES_<NAME>_*` variable. Names are compared as Cargo spells
  them in a variable, so `my-corp` and `my_corp` count as one. Nothing starts either when a project
  file sets `http.proxy`, `http.cainfo` or `http.proxy-cainfo`: a proxy saw a plain-HTTP registry's
  token (seen), and with a certificate the project chose it could read HTTPS too. A project that
  needs either moves it into the user's own configuration, or is changed in a terminal. crates.io's
  own token is not reachable this way (checked with Cargo 1.97.0): `registry.index` is an error,
  `[registries.crates-io]` is ignored, and a `[source.crates-io]` given another `registry`, or
  replaced (`replace-with`) by a source or a registry of the project's, is asked under that name or
  with no token, never with crates.io's (`[registry] token` or `CARGO_REGISTRY_TOKEN`). A source
  named like one of the user's registries gets no token either, as Cargo matches a source to a
  registry by address. So `crates-io` is never counted as one of the user's names: a
  `[registries.crates-io] protocol = "sparse"` that the user and a project both set is let through.
  What this does not cover:
  - a registry the user defines, with its token, in a `.cargo/config.toml` of their own that is
    above the workspace but in neither home is read as a project file, so its names are not the
    user's and a project below could redefine it. Keep such a registry in `$CARGO_HOME`;
  - a global `cargo:token-from-stdout` provider of the user's own is asked for every registry, a
    project's new one included, and a script that ignores the index address it is told hands its
    token to any of them. That is the user's provider's doing, not something a project file says;
  - `http.check-revoke` and `http.ssl-version` are not refused. They weaken TLS only for someone
    already in the path, which `proxy` and `cainfo` are what put them there.
- **`net.git-fetch-with-cli`** makes Cargo start the user's own `git` by bare name, from the
  filtered `PATH`, with an address the project chose: the same trust as a git dependency, not a
  program the project chose.
- **A credential provider named by a bare name, or one of Cargo's built-in `cargo:` providers,
  runs** when a command reaches a registry that needs one, and Cargo sends its token to the registry
  the configuration names. For a registry of the project's own, this is the same trust as the rest
  of the project's configuration, and the reason nothing runs before trust; a registry the user
  names cannot be given another address by the project (above).
- **`[alias]` cannot replace what the manager runs**: Cargo ignores an alias that shadows a built-in
  command, and `add`, `remove` and `update` are built in.
- **Arguments** are checked before they are built: a crate name against Cargo's rule, a version
  against the requirement reader, and neither can start with `-`; `--` ends the options. A target
  table and a renamed key are text the repository chose, so they pass only as `--target=<table>` and
  `--rename=<key>`, and only when the table is a target triple or a plain `cfg(…)` (`isValidTarget`)
  and the key a crate name.
- **The project is chosen by the host**: a message names a project location that is looked up among
  the discovered ones, never used as given.
- **Output** goes through the family's `filterToolOutput` before the log, a notification or the
  view.

### Commands

| Change                      | Command                                                 | Read back                   |
| --------------------------- | ------------------------------------------------------- | --------------------------- |
| Install                     | `cargo add name@version [--dev \| --build]`             | Requirement in the manifest |
| Uninstall (confirmed)       | `cargo remove name [--dev \| --build]`                  | Dependency gone             |
| Update within requirement   | `cargo update --package name@locked --precise version`  | Version in `Cargo.lock`     |
| Update past the requirement | `cargo add name@version` in the section it is declared  | Requirement and lock        |
| Change a workspace entry    | the editor, then `cargo update --workspace` in the root | Entry, members and lock     |
| Create `Cargo.lock`         | `cargo generate-lockfile`                               | Lock exists                 |

Steps run one at a time through the family's `runSteps`, so a change of several projects can be
[cancelled](package-manager-family.md#cancelling-a-change) between them. After each, the manifests
and lock are read back and every difference from what was chosen is reported. `cargo add` writes a
caret requirement and locks the highest version it allows, so `serde@1.0.200` can lock a newer one;
that is reported rather than chased with a second command.

### Sources

Lookups are per package: a dependency names exactly one registry (`registry = "name"`), else
crates.io. The configuration is read as Cargo reads it: `.cargo/config` (which wins) or
`.cargo/config.toml` in the project's folder and each parent, then `$CARGO_HOME`.

- **crates.io** is read through its sparse index (`https://index.crates.io`) and its API
  (`https://crates.io`) for details and search; both hosts are fixed in `cratesIo.ts`. Requests
  carry a `User-Agent` naming the extension and a contact address, as crates.io requires. An index
  file is kept for the `max-age` it was served with, then revalidated with its `ETag`; Refresh
  revalidates at once. At most ten requests run at a time.
- **Another registry** is asked at its sparse index only, for its `config.json` and each crate's
  file. Its address stays in the host behind an id and reaches only the client that asks it. A
  registry is not asked, with the reason on each dependency, when its index is a Git repository,
  when its address holds a user name, password, query or fragment, when it is not https (or http to
  this machine), when no configuration this view reads declares it, or for a `registry-index`
  written in a manifest.
- **Source replacement** (`[source.crates-io] replace-with`) is followed through at most 8 hops. A
  chain that ends at a sparse index is a mirror: crates.io's crates are asked of it, and still of
  OSV. A `directory`, `local-registry` or Git replacement, a cycle or a chain too long stops that
  project's lookups, with the reason, rather than asking crates.io against the configuration.
- **A configuration file that applies and cannot be read** (over 2 MB, not TOML, not readable) stops
  that project's lookups too, since it may name a replacement.
- **`CARGO_HOME`** counts only when it is an absolute path outside every workspace folder, by name
  and with links resolved; otherwise `~/.cargo` is the user's (`cargoHome.ts`, `userCargoHome`). A
  relative or in-repository `CARGO_HOME` would make a repository's file the user's own. This rule
  decides only what the extension reads as yours; Cargo itself is still given `CARGO_HOME` as it is
  set. The check of programs named by path (above) also never judges `~/.cargo`.
- **The Sources tab** lists crates.io, then each `[registries.name]` and `[source.name]` declared,
  by name, kind and host; never an address, user name or path. A row says where it is declared
  ("your own Cargo configuration" for `$CARGO_HOME`), which projects use it, and whether lookups ask
  it. A row carries only a name, kind, host and whether a token or credential provider is set; an
  address and a `token` stay inside the configuration object, and reach only the client that asks.
  At most 200 registries and 200 sources are read from a file, and a name over 64 characters is not
  listed.

### Credentials

A token is sent only when all of these hold (`config.ts`, `CargoConfiguration.chosenToken` and
`tokenForId`; `cratesIo.ts`):

- **The workspace is trusted.**
- **The registry is declared by the user's own configuration** (`$CARGO_HOME`). Cargo keys tokens by
  registry name, so a workspace that declared the same name at its own address would otherwise be
  sent the user's token. A registry a workspace declares is asked without one.
- **Its `config.json` says `auth-required`.** It is asked first, without a token.
- **The token comes from `CARGO_REGISTRIES_<NAME>_TOKEN`**, or else a `token` in the user's own
  configuration, as Cargo chooses. `credentials.toml` is not read for a token (the change check
  reads it for registry names only, above). A value that cannot be one header value (a line break, a
  control character, over 4,096 characters) is not used.
- **The request goes to that registry's index files**, with redirects not followed. A redirect is a
  failure that says the token was not sent on.

A token is held in a private field and handed to the client when it asks, so it is in no state, row,
message or log. A `credential-provider` or `credential-process` is never run for a lookup: reading
must stay inert. A registry whose token comes only from a provider fails, saying a token is needed.

### Advisories

Vulnerabilities come from [OSV](https://osv.dev) (`https://api.osv.dev`, fixed in the family's
`osvClient.ts`), ecosystem `crates.io`, only once trusted.

- Only crates that resolve to crates.io (directly or through a mirror) and have a locked version are
  sent, by name and version, in batches of 100, for at most 1,000 crates (`packageChecks.ts`,
  `planAudits`). A private registry's crate names are never sent.
- Each record is checked against the locked version locally, from its ranges and listed versions
  (the family's `osvRecords.ts`). A record that cannot be read, or an incomplete answer, leaves the
  crate named as not checked, never as clear.
- Records of one vulnerability are merged by alias. Severity is scored locally from a CVSS v3 vector
  (`cvss.ts`), else GitHub's severity word, else `unknown`.
- RustSec informational advisories (`unmaintained`, `unsound`) are shown in words on the crate and
  are not counted as vulnerabilities.
- **`cargo audit`'s ignore list is honoured** (`auditIgnore.ts`): `[advisories] ignore` in the
  workspace root's `.cargo/audit.toml` (only once trusted), or, when there is none, in
  `$CARGO_HOME/audit.toml`. Only the first file found is used, never both, so this can count an
  advisory `cargo audit` would have ignored but never hide one it would report. An ignored advisory
  is moved out of the count and shown in the crate's details with the file that ignores it.
- Advisory text is shown as text, a link is drawn only if it is `http` or `https`, and an id must
  look like an advisory id before it is put in an address.

## Changes

Install is one click; Uninstall and any change to a shared workspace entry ask first.

- **A project needs a `Cargo.lock`.** Every Cargo command writes one when there is none, and a
  library often keeps none, so changes are refused there. **Create Cargo.lock** runs
  `cargo generate-lockfile` on the user's click, once per workspace, and is never run over a lock
  that exists or cannot be read, since that would move every locked version.
- **Consolidate** brings each member's own requirement to one target with `cargo add`, and an
  inherited one through the workspace entry. Requirements are compared by meaning (`1.2` and `^1.2`
  are one). A crate with a comparison operator, a comma, a wildcard or a path or git declaration is
  left out, with the reason; a lock already above the target is held, not downgraded.
- **One command per crate and project.** `cargo add` can fail after writing the manifest (when
  locking fails), so a batch could leave several crates half applied without saying which.

### Editing what Cargo has no command for

Stable Cargo has no command that edits `[workspace.dependencies]` (`cargo add` at a root refuses
without `-p`, and with it replaces the member's inheritance with its own requirement) or adds a
registry to `.cargo/config.toml` (`cargo config` is nightly only). The manager has its own small
TOML editor (`tomlEdit.ts`) for these two jobs.

- **Its safety is in the check, not the editor.** Every edit is one of three operations: replace one
  string on one line, append a table, or delete one table's lines. The result is parsed and compared
  as a whole with the document the edit means. Any difference, a parse error or more than one place
  the edit could go, and nothing is written.
- **It writes only a workspace file the host chose**: a discovered root `Cargo.toml`, or
  `.cargo/config.toml` in the folder of a listed workspace root or lone package. Through the
  family's `fileWrites.ts`, never a symbolic link, never a folder that leads outside every workspace
  folder once links are resolved, never over unsaved editor changes, and always through a temporary
  file and a rename.
- **A failed change puts every file back**: when Cargo refuses after the edit, the manifest and
  `Cargo.lock` are restored byte for byte (`changeRun.ts`, `runWorkspaceStep`).
- **A workspace entry change** edits one `version` in the root and runs `cargo update --workspace`.
  It is confirmed first in a dialog that names every member that inherits the entry.
- **Adding a registry** writes `[registries.name] index = "sparse+…/"`, confirmed by the host. The
  name must be one Cargo accepts, not `crates-io`, not one any file reaching the projects declares,
  and not one the environment gives a `CARGO_REGISTRIES_<NAME>_TOKEN`, `_INDEX` or
  `_CREDENTIAL_PROVIDER` (Cargo would use it for the new name). The address must be one the lookups
  would ask. The typed address is written to the file only; the row shows its host. **Remove** is
  disabled while a project's dependencies name the registry or it replaces crates.io.

**The user's own `$CARGO_HOME/config.toml` is never written.** It is what decides where the user's
tokens go, and the webview, which renders registry text, is treated as compromised: a view that
wrote that file on its message could add a name the user has a token for at an address of its
choosing, for every project on the machine.

## Design decisions

- **`cargo metadata` is not used to read**, because it runs Cargo with the project's own
  configuration. The manager reads the TOML files itself, so reading runs nothing.
- **OSV is used for advisories rather than the RustSec database**, because that database is a Git
  repository, and the extension does not clone.
- **A credential provider is never run for a lookup.** It is a program the configuration names, and
  reading must stay inert. Cargo runs it during a change.
- **`credentials.toml` is not read for a token.** Tokens come from the environment or the user's own
  configuration; before a change, the file is read only for the names of its registries (above).
  Cargo would still send a `credentials.toml` token for a name nothing declares to a registry later
  added under that name; adding refuses names the environment gives a token, but it cannot see that
  file.

## Limits

User-facing limits are also in [Known limits](../known-limits.md).

- **rustup's shim.** The `cargo` found on the `PATH` is normally rustup's proxy, which reads the
  project's `rust-toolchain.toml` to choose the toolchain it starts. Changes run with
  `RUSTUP_AUTO_INSTALL=0`, so it cannot download one, but which installed toolchain runs is the
  project's choice. Cargo is not started at all when the nearest `rust-toolchain` or
  `rust-toolchain.toml`, in the project's folder or the first folder above it that holds one, names
  a path (a `path` key, or a path separator or drive letter in a legacy file or a channel), or
  cannot be read (`rustToolchain.ts`). The walk is made both from the folder as named and from its
  real path, so a link cannot hide one.
- **A project `.cargo` configuration that names a program by path, has an `include`, redefines a
  registry the user names, or sets `http.proxy`, `http.cainfo` or `http.proxy-cainfo`**, stops Cargo
  in this view (above), whichever `cargo` is set. The keys were listed against Cargo 1.97.0. Name
  the program by a bare name found on your `PATH`, or put the setting in your own Cargo
  configuration, or make the change in a terminal.
- **Very large workspaces list no project**: more than 1,000 `Cargo.toml` files, more than 200
  `members` or `exclude` entries in one root, or patterns too costly to match (the 100-million
  budget). A warning says which. Open a smaller folder, or change those projects in a terminal.
- **At most 1,000 crates are looked up** in the background, and asked of OSV; the rest are named as
  not looked up. A repository chooses its dependencies, and each is a request.
- **Git-index registries are not asked**: looking a crate up there means cloning or fetching a Git
  repository, which needs a Git library or running `git` against an address the repository chose.
  **Add registry** refuses one for the same reason.
- **Vendored sources** (`directory`, `local-registry`) are not read: the folder is named by a
  configuration file, which may be the repository's, and could lead outside the workspace.
- **Requirement changes refused**, with the reason: a dependency from another registry (`cargo add`
  would resolve it from the default registry), an optional dependency no `[features]` entry names as
  `"dep:key"` (Cargo would add one), and a target table or renamed key that is not plain enough to
  pass to Cargo.
- **Features are not managed**: choosing a dependency's features, or adding one as optional, is a
  view of its own and is not built.
- **A linked configuration is not written by the view's own editor**: a `Cargo.toml` or
  `config.toml` that is a symbolic link, or a `.cargo` folder linked outside the workspace, since
  the write would land outside it. Edit the target file yourself. This covers only the view's own
  edits: what Cargo itself writes during `cargo add`, `remove` or `update` is not checked for links.
- **`rust-version`**: with resolver 2 (the default before edition 2024), Cargo locks the highest
  version whatever Rust it needs, so an update can end higher than the row offered; the read-back
  says so. A project that declares no `rust-version` is not checked against the installed Rust.
- **A crate's description** comes from crates.io's API, asked only when the crate is opened.
- **Toolchain overrides** (`cargo +nightly`) and Cargo in a container are not supported.

## Fixtures

Test data is either **real**, captured from crates.io, OSV or Cargo, or **synthetic**, written by
hand for a case no real answer shows.

- **Real, from crates.io** (`src/test/fixtures/crates-io/`) and **from OSV**
  (`src/test/fixtures/osv/`): answers saved unedited, each folder's README giving the URL and time.
  They are not fetched again without the maintainer's approval.
- **Real, from Cargo**: `src/test/fixtures/cargo/requirements.json`, Cargo's answer to each
  requirement case, written by `support/captureRequirements.ts` (run it when Cargo changes); and
  `src/test/fixtures/workspace/`, hand-written manifests with a `Cargo.lock` written by Cargo.
- **Synthetic**: every hostile input, planted secret and local-server answer, including failures a
  capture cannot show on demand.
- Tests that run the Cargo on the machine (`*Real.unit.test.ts`) work offline against a scratch
  `local-registry` source, and skip when there is no Cargo.
