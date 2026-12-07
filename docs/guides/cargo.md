# Cargo Package Manager guide

How the Top Marks Cargo Package Manager works for you: what each tab shows, how a change is made,
how your Cargo configuration and registries are used, and what is sent where. Start with the
[README](../../extensions/cargo-package-manager/README.md) for installation and settings; the
[Cargo design](../architecture/cargo-manager.md) explains why the manager works this way.

- [What the view shows](#what-the-view-shows)
- [How crates are read and looked up](#how-crates-are-read-and-looked-up)
- [Your Cargo configuration](#your-cargo-configuration)
- [Making changes](#making-changes)
- [Known limits](#known-limits)

Reading and checking run nothing. Installing, uninstalling and updating crates run **Cargo, in your
project, with that project's own configuration**, so they need a trusted workspace and a Cargo of
version 1.66 or newer (set `topMarksCargoPackageManager.cargoPath` if it is not on your `PATH`).

## What the view shows

- **Installed** lists the direct dependencies of every project (`[dependencies]`,
  `[dev-dependencies]`, `[build-dependencies]` and the same under `[target.…]`), grouped by crate
  across projects, showing the version `Cargo.lock` records, or the requirement when a project has
  no lockfile. A row says what else is true of a declaration: a dev or build dependency, inherited
  from the workspace, optional, a `path` or `git` dependency, or the target condition it is under. A
  renamed dependency (`logger = { package = "log" }`) is listed under the crate's own name.
- **Workspaces** are read as Cargo reads them: `members` and `exclude`, the root's own package, and
  the path dependencies inside the root's folder. Every member reads the one `Cargo.lock` at the
  root, and its details say which workspace it belongs to. A virtual root (one with no `[package]`)
  is listed as `<folder> (workspace)`, with its `[workspace.dependencies]` and the members that
  inherit each.
- **Updates** lists the crates with a newer release than the one `Cargo.lock` locks, the newest
  version beside what is locked. A row says whether the lock alone could move there or the
  requirement in `Cargo.toml` would need to change (and, when it would, where the lock can still
  move within it), and when a newer release was left out because it needs a newer Rust than the
  project's `rust-version`. A yanked release is never offered; **Include prerelease** offers
  pre-releases, which Cargo locks only when the requirement names one. A crate that could not be
  checked is named in a notice with the reason (no `Cargo.lock`, another registry, crates.io did not
  answer), never counted as up to date.
- **Vulnerable** lists the crates whose locked version has a known vulnerability, from
  [OSV](https://osv.dev) (which includes the RustSec advisory database and GitHub's). Each advisory
  is checked against the locked version here, not only taken from OSV's answer; the advisories of
  one vulnerability are shown once, with the worst severity, scored from the record's CVSS vector. A
  banner on Installed and Updates points to the tab. RustSec's _unmaintained_ and _unsound_ notices
  are shown on the crate in words and are not counted as vulnerabilities. A crate that could not be
  checked (no `Cargo.lock`, a path or git crate, another registry, or an answer OSV could not give
  in full) is named with the reason, never counted as clear.
- **Choose updates, or hold a package.** Tick rows on **Updates** and use **Update selected**, or
  **Hold** a package in its details to keep it out of every bulk update and its own **Update**; see
  [Choosing updates and holding packages](../architecture/package-manager-family.md#choosing-updates-and-holding-packages).

- **Sources** lists crates.io and each registry and source your Cargo configuration declares
  (`[registries.…]` and `[source.…]`, in the workspace and in your own configuration), by name, kind
  and host. It never shows an address, a token or a path outside the workspace. **Open** shows the
  file that declares a row; opening a configuration file can show credentials in it, which a note
  beside the list says. A registry whose lookups are not made yet says so, and a credential provider
  that is named is never run to look something up. **Add registry** writes a sparse registry
  (`[registries.name] index = "sparse+https://…/"`) to `.cargo/config.toml` in a workspace's folder,
  and **Remove** takes a registry out of the workspace file that declares it, once no project's
  dependencies name it. Your own Cargo configuration is never written: it decides where your tokens
  go. A name that anything already declares, or that the environment gives a token, is refused. The
  view's own editor does not write a `.cargo/config.toml` or `Cargo.toml` that is a symbolic link,
  or a `.cargo` folder linked outside the workspace, since the write would land outside it; edit the
  target yourself. What Cargo itself writes during a change is not checked for links.
- **Browse** searches crates.io and shows where you already declare each crate.
- **Details** show a crate's versions, with the yanked ones marked, its description, licence,
  `rust-version`, repository, documentation and homepage links, features and dependencies, and which
  of your projects declare it, with `1 → 1.0.229` for a requirement and its locked version. A crate
  is asked about when you open it; then its description appears on Installed, and a locked version
  that crates.io has **yanked** is marked there with the deprecated mark and the word "yanked".
- **Readable in every built-in theme**, with the layout, colours and controls the other managers
  share.

The filter button in the view's title bar, beside Refresh, hides the search box, the project picker
and **Include prerelease**, or shows them again. The project picker appears when the workspace has
more than one project.

## How crates are read and looked up

Projects are every `Cargo.toml` with a `[package]` or a `[workspace]`, outside `target/`, `vendor/`,
[the folders every manager skips](../known-limits.md#projects-in-skipped-or-excluded-folders-are-not-listed)
and what your excludes hide. Reading needs neither Rust nor Cargo: manifests, lockfiles and Cargo's
configuration are read by the extension, and lookups are requests it makes to crates.io's sparse
index and API, which identify this extension and how to reach its maintainers, as crates.io asks.
Every crate with a locked version is looked up in the background, at most ten at a time and at most
1,000 crates (the rest are named as not looked up). Nothing but a crate's name or your search text
is sent to crates.io, and no credential. In a trusted workspace, the crates that come from crates.io
are also asked of [OSV](https://osv.dev) (`api.osv.dev`), by name and locked version, in batches of
100; a crate from another registry is not. Until the workspace is trusted, OSV is not asked, and
each crate says so. A crate's index file is kept for the ten minutes crates.io allows, then asked
again; **Refresh** asks again at once.

Version requirements are read as Cargo reads them (`^`, `~`, `=`, comparisons, wildcards, several
comparators, pre-releases), and the reader is tested against Cargo itself.

`Cargo.lock` versions 3 and 4 are read. A lockfile in an older format, or a newer one, is not read,
and the project says so rather than guessing its versions. When a project locks a crate twice (a
dependency at 0.3 and a dev-dependency at 0.4), each declaration takes the version its requirement
allows; one that cannot be told apart says so.

## Your Cargo configuration

The view reads `.cargo/config.toml` (or the older `.cargo/config`) as Cargo does: in the project's
folder and each folder above it, then in `$CARGO_HOME`. It uses registries, whether crates.io is
replaced (`[source.crates-io] replace-with`) and the tokens described below. If crates.io is
replaced by a sparse index (or a registry of that kind), crates are looked up in that index, never
in crates.io, and without a token unless the replacement is a registry your own configuration
declares, which is then treated as that registry is below. If it is replaced by anything else (a
vendored folder, a Git index, a chain this view cannot follow), crates in that project are not
looked up, and each row says why, rather than asking crates.io when your configuration says not to.

- **In a workspace you have not trusted**, the `.cargo/config.toml` files inside it (and above it)
  are ignored, with a warning; your own configuration still applies, but no token is sent. A
  registry that would have been sent one is asked as a stranger would be: if it says it needs a
  token, or answers 401, 403 or "not found", its crates say **Trust this folder to look it up**,
  never that they are missing, since a private registry may hide what it holds from a stranger.
- A crate from another registry (`registry = "name"`) is looked up in that registry's sparse index,
  at the address your configuration gives: it sends the crate's name and nothing else, and never to
  OSV. A registry that needs a token fails saying so, never as a missing crate; give it one with
  `CARGO_REGISTRIES_<NAME>_TOKEN` in your environment (or a `token` for it in your own Cargo
  configuration), and it is sent only to that registry's index files, only in a trusted workspace,
  never to an address the project chose, and not at all to a registry the workspace declares. A Git
  index, an address with a user name, password, query or fragment, an address that is not https (or
  http to this machine), a registry your configuration does not declare and a `registry-index`
  written in a manifest are not asked, with the reason.
- Only names are taken from the configuration. A registry's address, a token and `credentials.toml`
  are never read into anything the view shows or logs, and no credential provider is run.
- **Cargo is not started** when the nearest `rust-toolchain` or `rust-toolchain.toml` names a
  toolchain by path, or when a project's own `.cargo/config` or `.cargo/config.toml` names `rustc`,
  a rustc wrapper or a credential provider by path, has an `include`, or cannot be read or
  understood: Cargo would start that program. Nor is it started when such a file defines
  `[registries.<name>]` for a registry your own Cargo configuration names, or sets `http.proxy`,
  `http.cainfo` or `http.proxy-cainfo`: Cargo keys your token by the registry's name, so it would go
  to the project's address or through its proxy. crates.io's own token cannot be redirected: a
  replaced or re-pointed crates.io is asked with no token. The project's other `[http]`, `[net]` and
  `[source]` settings still apply to Cargo's requests. A program named by a bare name is still
  started, from your `PATH` outside the workspace. Your own configuration (`$CARGO_HOME` when it is
  an absolute path outside every workspace folder, and `~/.cargo`) is never judged.
  [Known limits](../known-limits.md#cargo) says what to do.

## Making changes

- **Install, Uninstall, Update and Update all** run `cargo add`, `cargo remove` and
  `cargo update --package … --precise …` for you, one project at a time, and read `Cargo.toml` and
  `Cargo.lock` back afterwards to say anything that is not what you chose (Cargo locks the highest
  version a new requirement allows, so `cargo add serde@1.0.200` can lock a newer one). **Update**
  writes a new requirement when the update needs one; **Update all** moves only the lock, once for a
  lock that several members share, and says how many updates it leaves. Install can add a crate as a
  dev or build dependency. Uninstall asks first. You can cancel between projects.
- **Consolidate** lists crates that are declared with different requirements in different projects,
  with the requirements beside the one they would all take: the highest floor, so `0.8` and `0.9`
  become `0.9`. Two spellings of one meaning (`1.2`, `^1.2`) are not different. **Consolidate** and
  **Consolidate all** run `cargo add name@requirement` in each project that differs, in the section
  the dependency is in. A project whose lock is already above the target is held, not downgraded,
  one that inherits from `[workspace.dependencies]` moves with that entry, and one from another
  registry, or optional with no feature naming it as `dep:`, is named and left alone. A crate with a
  comparison operator, a comma, a wildcard or a path or git declaration is left out, with the
  reason.

- **A project needs a `Cargo.lock`.** Every Cargo command creates one when there is none, which a
  library often does not want, so changes are refused there, with the reason shown. A new project
  has none until its first build: **Create Cargo.lock** on the Installed tab runs
  `cargo generate-lockfile` for it (once for a whole workspace). It is never offered over a lock
  that exists, since that would move every locked version.
- **A dependency inherited from `[workspace.dependencies]`** is changed in that table, for every
  member that inherits it: Install, Update past the requirement and Consolidate ask first, naming
  those members, then the extension changes that one `version` in the workspace's `Cargo.toml`
  itself (no Cargo command does; comments and layout are kept) and runs `cargo update --workspace`.
  If Cargo refuses, both files are put back.
- **What is refused, with the reason on the row:** a requirement change for a dependency from
  another registry, or optional with no `[features]` entry naming it as `"dep:key"` (Cargo would add
  one); a target table or a renamed key that is not plain enough to pass to Cargo; and a workspace
  entry from a path or git source or written in a form the editor does not change. A renamed
  dependency and one under a `[target.…]` table are changed with `--rename` and `--target`. A
  virtual workspace root has no package to change, only its `[workspace.dependencies]`.
- **Cargo runs with your project's configuration.** A `.cargo/config.toml` or a
  `rust-toolchain.toml` in the workspace applies to a change (the extension stops `rustup` from
  downloading a toolchain a project pins), as it would if you ran Cargo there yourself.

## Known limits

The [design](../architecture/cargo-manager.md#limits) gives the reason for each limit, and
[Known limits](../known-limits.md#cargo) says what you can do about the ones you are most likely to
meet.

- **Very large workspaces list no project.** Past 1,000 `Cargo.toml` files, 200 `members` or
  `exclude` entries in one workspace, or patterns too costly to match, the view cannot tell which
  workspace each package belongs to, so it lists none and says why. Open a smaller folder.

- **Advisories are OSV's.** A vulnerability OSV does not know is not reported. An advisory that
  `cargo audit`'s `audit.toml` ignores (the workspace's `.cargo/audit.toml`, once the workspace is
  trusted, or, when the workspace has none, your own `~/.cargo/audit.toml`; never both) is not
  counted, and the crate's details say which file ignores it.
- **`rust-version`.** A project that declares none is not assumed to have one: the installed Rust is
  not asked, so an update is offered whatever Rust it needs. With resolver 2 (the default of edition
  2021), Cargo itself locks the newest version whatever it needs, so an update can end higher than
  the one a row offers.
- **Tokens** come from the environment or your own configuration, never `credentials.toml`, and a
  credential provider is not run to get one. A crates.io replaced by a folder or a Git index, and
  vendored sources, are not asked.
- **A crate's description** comes from crates.io's API, which is not asked for every crate, so
  Installed shows it only after you have opened the crate. A yanked locked version is marked as soon
  as the crate has been looked up.
- **`?` and `[…]` in `members`** are read as themselves, not as patterns; `*` and `**` are read.
