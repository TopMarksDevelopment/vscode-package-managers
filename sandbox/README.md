# Sandbox

Sample projects for trying every package manager by hand. They are the workspace each profile in
`.vscode/launch.json` opens, so pressing `F5` and choosing a profile gives you a window with real
projects to browse, check and change. Automated tests do not use this folder; they have their own
fixtures under `extensions/*/src/test/fixtures/`.

## What is in it

Every project has something to find. Packages are pinned on purpose, so do not "fix" them in a
commit.

| Project                                                         | Manager             | What it shows                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [nuget/Sandbox.App](nuget/Sandbox.App/Sandbox.App.csproj)       | NuGet               | `Newtonsoft.Json` 12.0.1 has an advisory, `Serilog` 3.1.1 has a newer major, `Microsoft.Azure.Storage.Blob` is deprecated, and `StyleCop.Analyzers` is inside a `Debug` condition with only a prerelease newer                                                                                 |
| [nuget/Sandbox.Cpm](nuget/Sandbox.Cpm/Sandbox.Cpm.csproj)       | NuGet               | Central package management: versions live in `Directory.Packages.props`, `Humanizer.Core` uses `VersionOverride`, and two packages differ from `Sandbox.App` so Consolidate has rows                                                                                                           |
| [javascript/npm-app](javascript/npm-app/package.json)           | npm                 | `lodash` has an advisory, `left-pad` is deprecated, `typescript` has a new major, and `package-lock.json` records the installed versions                                                                                                                                                       |
| [javascript/pnpm-app](javascript/pnpm-app/package.json)         | pnpm                | Chosen by its `packageManager` field and locked with `pnpm-lock.yaml`                                                                                                                                                                                                                          |
| [javascript/yarn-app](javascript/yarn-app/package.json)         | Yarn 1              | Chosen by its `packageManager` field and locked with `yarn.lock`                                                                                                                                                                                                                               |
| [javascript/bun-app](javascript/bun-app/package.json)           | Bun                 | Chosen by its `packageManager` field and locked with `bun.lock`                                                                                                                                                                                                                                |
| [javascript/conflict-app](javascript/conflict-app/package.json) | None (ambiguous)    | Lockfiles for npm and Yarn and no `packageManager` field, so changes are blocked with a reason                                                                                                                                                                                                 |
| [composer/app](composer/app/composer.json)                      | Composer            | `guzzlehttp/guzzle` is pinned to a version with advisories, `swiftmailer/swiftmailer` is abandoned, and `monolog/monolog` is locked behind its constraint                                                                                                                                      |
| [composer/library](composer/library/composer.json)              | Composer            | No `composer.lock`, as libraries usually have                                                                                                                                                                                                                                                  |
| [cargo/app](cargo/app/Cargo.toml)                               | Cargo               | A workspace member. `Cargo.lock` holds `serde` 1.0.95, which crates.io has yanked (open it to see the mark), `log` is inherited from the root, and `logger` renames `log` under `cfg(windows)`                                                                                                 |
| [cargo/helper](cargo/helper/Cargo.toml)                         | Cargo               | Locks `log` twice, 0.3.9 as a dependency and 0.4.34 as a dev-dependency, and is a path dependency of `cargo/app`                                                                                                                                                                               |
| [cargo/library](cargo/library/Cargo.toml)                       | Cargo               | Excluded from the workspace, with no `Cargo.lock`, as libraries usually have                                                                                                                                                                                                                   |
| [go/app](go/app/go.mod)                                         | Go                  | A member of `go/go.work`. `golang.org/x/text` 0.3.6 and `gopkg.in/yaml.v2` 2.2.2 are old versions of modules that have had advisories (the checks say which), `google/uuid` is older than the library's, the library is a pseudo-version replaced by a folder, and one requirement is indirect |
| [go/library](go/library/go.mod)                                 | Go                  | The other member: it requires `google/uuid` 1.6.0 and `cobra` 1.7.0, so the workspace builds a higher version than `go/app` records                                                                                                                                                            |
| [python/app](python/app/pyproject.toml)                         | uv                  | Declared in the standard tables with a group, an extra and a marker, and no `uv.lock`, so no version is known and the view says how to create one. `Jinja2` is pinned and `requests` is held below 2.30                                                                                        |
| [python/library](python/library/pyproject.toml)                 | Poetry              | Declared in Poetry's own tables with `^` constraints, and no `poetry.lock`                                                                                                                                                                                                                     |
| [python/service](python/service/requirements.txt)               | None (requirements) | A requirements file: its pins are old versions of packages that have had advisories (the checks say which), `click` is a range and so has no version, and nothing in it can be changed                                                                                                         |
| [maven/pom.xml](maven/pom.xml)                                  | Maven               | A reactor of `maven/lib` and `maven/app` whose parent is `spring-boot-starter-parent` 3.3.0 on Maven Central: versions set by a property, by the root's management, by the parent's and by the Jackson BOM, a profile with a version no POM sets, and `guava` at two versions                  |
| [dart/app](dart/app/pubspec.yaml)                               | Dart                | `http` 0.13.0 has an advisory (GHSA-4rgh-jx4f-qfcq), is moved by `^0.13.0` to 0.13.6 and has a newer major (1.x); `dio` 5.4.2 is retracted; `pedantic` is discontinued in favour of `lints`                                                                                                    |
| [dart/library](dart/library/pubspec.yaml)                       | Dart                | No `pubspec.lock`, as libraries usually have, and a package name pub.dev has never had                                                                                                                                                                                                         |
| [dart/workspace](dart/workspace/pubspec.yaml)                   | Dart                | A pub workspace of `packages/core` (`http` 1.2.0) and `packages/tool` (`dio` 5.4.3), whose one `pubspec.lock` is the root's                                                                                                                                                                    |
| [dart/flutter_app](dart/flutter_app/pubspec.yaml)               | Dart (Flutter)      | A Flutter project with no lock: `flutter` and `flutter_test` are SDK packages that are never offered an update                                                                                                                                                                                 |

`semver`, `dayjs`, `chalk` and `typescript` are declared with different ranges across the JavaScript
projects, so Consolidate has something to align.

No `go.sum` is committed for the Go modules: every hash in one comes from a module proxy, so a file
written here would be invented. Without one the view says there is no lock, refuses Install and
Update there, and offers **Create go.sum**, which runs `go mod download all` (once, for the
workspace, writing `go/go.work.sum`). That downloads the modules from your own proxy, so do it on a
copy you are happy to leave changed.

No `uv.lock` or `poetry.lock` is committed for the Python projects, for the same reason: every hash
in one comes from an index. `requests`, `urllib3`, `Jinja2` and `click` are at different versions
across the three, so Consolidate has something to say once two of them have a version.

The Maven reactor fetches its parent POMs and the Jackson BOM from Maven Central when the view
opens; with a mirror of Central or `offline` in your own `~/.m2/settings.xml`, it says so instead.

`dart/app/pubspec.lock` and `dart/workspace/pubspec.lock` were written by hand, with the checksums
pub.dev gives (`archive_sha256`), to keep `http` and `dio` on versions pub would not choose today,
and only for the direct dependencies. The Dart manager only reads and checks for now, so nothing
rewrites them; a `dart pub` command run in `sandbox/dart` will complete them.

`cargo/Cargo.lock` was written by hand, with the checksums crates.io's index gives, to keep `serde`
on a yanked version that Cargo would not choose today. The Cargo manager only reads for now, so
nothing rewrites it; a Cargo command run in `sandbox/cargo` may.

## Before you start

- **Network.** Lookups go to the public registries: nuget.org, npm, Packagist, crates.io, Go's
  module proxy, PyPI, pub.dev (and OSV for its advisories) and, for parent POMs and BOMs, Maven
  Central. The sandbox's `nuget/NuGet.Config` clears inherited sources so only nuget.org is used;
  npm, Composer, Cargo, Go and Python still read your own configuration.
- **Tools.** Browsing and checking need none of these, because lookups are HTTP requests. Changes
  run the project's own tool, so install the ones you want to try: .NET SDK 8.0.200 or later,
  Node.js with npm, pnpm and Yarn 1 (`corepack enable` provides both), [Bun](https://bun.sh) and PHP
  with [Composer](https://getcomposer.org) 2.
- **Trust.** The window asks whether to trust the folder. Choose **No** to see how each extension
  behaves untrusted: changes are refused. Choose **Yes** to try them.

## The release check

This is a person trying, by hand, what no automated test can show. Do it before each release, and
note what you saw, or what failed, in the release's notes.

**Python on Windows.**

1. Install uv 0.11.32 and Poetry 2.4.3, the versions CI uses (`pipx install uv==0.11.32` and
   `pipx install poetry==2.4.3`; CI installs them by hash, from `scripts/python-tools/`). If they
   are not on the `PATH`, set `topMarksPythonPackageManager.uvPath` and
   `topMarksPythonPackageManager.poetryPath` in your user settings.
2. `npm ci --ignore-scripts`, then press `F5` and choose **Run Python Manager**. Trust the folder.
3. In `python/app` (uv): create `uv.lock` from the view, install a package, update `requests`, and
   uninstall the package you installed.
4. In `python/library` (Poetry): the same, with `poetry.lock`.
5. Check that only the `pyproject.toml` and the lock changed (`git status -- sandbox`), then reset.

**Dart, in a debug window** (any system; Windows if you can).

1. Install the Dart SDK, and Flutter for `dart/flutter_app`. If they are not on the `PATH`, set the
   Dart manager's program settings in your user settings.
2. Press `F5` and choose **Run Dart Manager**. Open it untrusted first: the tabs read and check, and
   nothing can be changed. Then trust it.
3. Look at each project in the table above and check that the view shows what its row says.
4. Install, update and uninstall a package in `dart/app`; update within the constraint in
   `dart/workspace`; and, with Flutter installed, install one in `dart/flutter_app` and run
   `flutter analyze` there afterwards.

**Dart on Windows: a `git` the project committed.** pub starts `git` by name for a git dependency,
from the project's folder. The view gives pub only the absolute `PATH` entries outside the project,
and sets `NoDefaultCurrentDirectoryInExePath`, which is believed (not checked) to stop Windows
finding a program in the folder pub runs in. This is the check
([pub runs `git` for a git dependency](../docs/known-limits.md#pub-runs-git-for-a-git-dependency)).

1. Copy `sandbox/dart/app` to a scratch folder outside the repository, such as
   `%TEMP%\dart-git-check`, and add to its `pubspec.yaml`, under `dependencies:`:

   ```yaml
   planted:
     git: https://127.0.0.1:9/planted.git
   ```

2. In that folder, copy `C:\Windows\System32\calc.exe` to `git.exe`, and also to `cmd.exe`, and
   create `git.cmd` and `git.bat`, each holding the one line
   `@echo ran %* > "%~dp0planted-git-ran.txt"`. The `cmd.exe` is there because pub is believed to
   start a bare `git` through `cmd /c`, and Windows' own search for `cmd` could look in the folder.
3. In the Dart debug window's user settings, before opening the folder, set `"git.enabled": false`
   and `"chat.disableAIFeatures": true`. VS Code 1.147.0 itself starts a `git.exe` the folder
   commits as soon as it is trusted, which would open Calculator before the view runs anything
   ([VS Code's own Git and AI features](../docs/known-limits.md#vs-codes-own-git-and-ai-features)).
4. In the Dart debug window, open that folder (**File › Open Folder**), trust it, and install any
   package in `app`.
5. Expected: the change fails, because pub cannot fetch `planted`; Calculator does not open; and no
   `planted-git-ran.txt` appears. If Calculator opens or the file appears, the committed `git` ran:
   stop. That is a security fault: report it as [SECURITY.md](../SECURITY.md) describes, and do not
   release until it is fixed.
6. Delete the scratch folder.

**Proxy settings from a workspace** (any system). The extensions' own requests go through the
extension host's `fetch`, and VS Code is believed (not checked) not to apply `http.proxy` or
`http.proxyStrictSSL` from a workspace.

1. In a scratch folder, add `.vscode/settings.json` with
   `{ "http.proxy": "http://127.0.0.1:9", "http.proxyStrictSSL": false }`.
2. Open it in any manager's debug window and trust it.
3. Expected: Browse still finds packages. If lookups fail, as they would through the dead proxy, the
   workspace's setting was applied: report it as an issue.

**A dev container window** (any system with Docker and the Dev Containers extension). Every manager
reads only workspace folders whose scheme is `file:`, which a remote, WSL or dev-container window is
believed (not checked) to give them too; if it did not, every manager would switch itself off there.

1. On the host, run `npm run package`, and copy `sandbox` to a scratch folder outside the
   repository, with the VSIX files from `dist/` in a `vsix` folder inside it.
2. Open that folder in VS Code, run **Dev Containers: Reopen in Container** and choose the Node.js
   template. In the container window, install every VSIX from `vsix/` with **Extensions: Install
   from VSIX…**, then trust the folder.
3. Expected: the JavaScript view lists `javascript/npm-app` and the other JavaScript projects, and
   the NuGet view lists the NuGet projects, as they do in a local window. If the views show no
   project, workspace folders there do not have the `file:` scheme: report it as an issue.
4. Close the window and delete the scratch folder. A WSL or SSH window can be checked the same way.

**Maven, in a debug window.**

1. Press `F5` and choose **Run Maven Manager**. No Maven or Java is needed: the manager never runs
   them.
2. Check that each version in `maven/` says where it was set (a literal, a property, the root's
   management, the parent or the Jackson BOM), and that the profile's version shows as such.
3. Trust the folder, then update a version set by a property (expect a confirmation naming both
   modules), update a literal, and try to update one set by the BOM (expect a refusal with the
   reason). Check with `git diff -- sandbox/maven` that only the line you meant changed.

**Every manager's network, in a real VS Code.** Every lookup now goes through the family's own
transport (Node's `http` and `https`, with a guard on the addresses a name resolves to) instead of
`fetch`, and no test runs it inside VS Code.

1. Package the extensions (`npm run package`) and install them in an ordinary VS Code window, not a
   debug one.
2. Open `sandbox` and trust it. Check that each manager's Browse, Installed, Updates and Vulnerable
   tabs fill in as they did before.
3. If you use a proxy (VS Code's `http.proxy`, or one your system sets) or a company certificate
   authority, check the same behind it. If lookups fail with a certificate or proxy error that
   `fetch` didn't give, report it as an issue with the exact message.

## Resetting

Changes edit these files in place, and installs add `node_modules`, `vendor`, `bin`, `obj` and
`target` folders, which git ignores. Put everything back with:

```powershell
git restore --source=HEAD --staged --worktree -- sandbox
git clean -fdx -- sandbox
```

This discards every uncommitted change under `sandbox/`, including edits you meant to keep.

## Keeping it useful

Each project's version pins are what make its tab interesting, and they drift: a package gets a new
release, an advisory is published or withdrawn, a deprecation is lifted. If a row in the table above
no longer holds, swap in another package that shows the same state and update the row. When you add
a project, add a row for it here.

To keep a private copy that git does not track, copy this folder anywhere and open that instead: it
has no ties to the repository. For example, a scratch copy of the Composer projects, which needs no
resetting afterwards because you simply delete it:

```powershell
Copy-Item -Recurse sandbox/composer $env:TEMP/composer-scratch
```

Press `F5` for the profile you want, and in the window that opens use **File > Open Folder** to open
`composer-scratch` (the profile's own `sandbox` folder is the one git tracks). The extension works
the same there; a change runs Composer in the copy. Delete the folder when you are done.
