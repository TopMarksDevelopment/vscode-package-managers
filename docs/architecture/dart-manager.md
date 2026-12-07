# Dart manager design

The Dart manager (`extensions/dart-package-manager`) manages the direct dependencies that
`pubspec.yaml` files declare, for Dart and Flutter packages, and makes every change with pub. How to
use it is in [its README](../../extensions/dart-package-manager/README.md). What every manager
shares (the view, the HTTP client, the rule before trust, how a program is found) is in
[the family design](package-manager-family.md).

## What it does

- **Installed** lists `dependencies` and `dev_dependencies`, grouped by package, with the version
  `pubspec.lock` records and the source: the default repository, a `hosted:` address, git, a path or
  an SDK.
- **Vulnerable** lists advisories for locked versions: from [OSV](https://osv.dev) for packages
  hosted on pub.dev, and from a third-party repository's own advisories endpoint for its packages.
- **Updates** offers an update within the constraint (only the lock moves) or past it (the
  constraint becomes `^x.y.z`). **Update all** moves only within each constraint.
- **Consolidate** brings packages locked at different versions in different lone packages, or
  different workspaces, to the highest locked version, raising only.
- **Sources** is read-only: the default repository, each `hosted:` address the projects name, and
  whether a token of the user's goes to it.
- **Browse** searches pub.dev's list of package names on this machine and looks up an exact name in
  the default repository.

Reading needs neither Dart nor a network. The extension reads `pubspec.yaml`,
`pubspec_overrides.yaml` and `pubspec.lock` itself. It does not use `dart pub deps`, which runs
`pub get` when the lock is out of date, or `dart pub outdated`, which asks every repository the
project names.

## Finding projects

A project is a `pubspec.yaml` with a `name`, outside `.dart_tool`, `build`, `.pub-cache`, `.pub`,
`node_modules`, `.git`, `.symlinks`, `.plugin_symlinks` and any `ephemeral` folder. Those hold
copies of other packages' pubspecs that pub and Flutter's tooling write. Only files on this disk
(`file:` URIs) are found or read.

- **Sources.** A plain constraint, or one with a `version` key, is hosted at the default repository.
  A `hosted:` key, as a string or as `{name, url}`, is hosted at that address. `git:`, `path:` and
  `sdk:` are their own sources. A `path:` dependency is shown by its kind, never by its path, and is
  never followed.
- **Overrides.** `dependency_overrides`, from the pubspec or from `pubspec_overrides.yaml` beside
  it, is a note on the row it overrides. An overridden package is not looked up or changed.
- **Flutter.** A project is a Flutter project when it, or any member of its workspace, depends on
  `sdk: flutter`. Its SDK packages (`flutter`, `flutter_test` and the rest) move with Flutter and
  are never offered an update.
- **Workspaces** (Dart 3.6 and later). A `workspace:` list makes a pubspec a workspace root. Each
  entry is a folder, or a glob with `*` within a folder name; other glob syntax (`**`, `?`, `[…]`,
  `{…}`) is named and not followed. Nested workspaces are read. A workspace has one `pubspec.lock`,
  at its root. A root that declares no dependencies is shown as the workspace, not as a project. A
  member that the root lists without `resolution: workspace`, or the reverse, is named; pub refuses
  either. An entry that leaves the root's folder is named and not followed.

The bounds, all in `projects.ts`, `pubspec.ts`, `lock.ts` and `yaml.ts`:

| What                               | Bound                  | Past it                                                 |
| ---------------------------------- | ---------------------- | ------------------------------------------------------- |
| `pubspec.yaml` files               | 1,000 (`MAX_PROJECTS`) | The first 1,000 by path are read, and a warning says so |
| Entries in one `workspace:` list   | 1,000                  | The first 1,000 are read, and a note says so            |
| Matching entries against packages  | 100 million characters | **No project is listed**, and a warning says why        |
| Dependencies in one section        | 5,000                  | The first 5,000 are read, and a note says so            |
| Packages in one lock               | 10,000                 | The first 10,000 are read, and a note says so           |
| A pubspec or overrides file / lock | 1 MB / 16 MB           | The file is not read; the project says why              |
| YAML aliases / nesting             | 50 / 100 levels        | The file is not read; the project says why              |

The matching budget is charged an entry's length times each package folder's length, for every root
and entry. When it runs out, no project is listed at all, because a membership only half worked out
could decide which lock a change writes.

The YAML reader is [eemeli/yaml](https://eemeli.org/yaml/), wrapped so that every alias counts
towards the cap, keys must be unique, YAML 1.1 tags and merge keys are not resolved, a control
character in a scalar is refused, and an error never quotes the file. Every mapping is read into
null-prototype objects, so `__proto__` is a plain name. A package name must match pub's rule
(`[a-zA-Z_][a-zA-Z0-9_]*`, at most 64 characters) before it becomes a row, a lookup or an argument.

## Versions and updates

Versions follow `pub_semver`, not npm's `semver`: build metadata takes part in ordering (a version
without a build sorts first), `^1.2.3` is `>=1.2.3 <2.0.0-0`, `^0.2.3` is `>=0.2.3 <0.3.0-0`, and an
exclusive maximum that is a release excludes its own pre-releases unless the minimum is one.
`versions.ts` is tested against answers that `pub_semver` 2.2.1 gave for 55 versions and 44
constraints (`src/test/fixtures/dart/versions.json`).

The baseline is the locked version; a project with no lock has none, and its rows say so. An update
is never a retracted version, never a pre-release unless **Include prerelease** is on or the lock
holds one, and never a version whose own `environment.sdk` or `environment.flutter` excludes the
Dart or Flutter that would run the change. That Dart is known once `dart --version` has run in a
trusted workspace; until then the project's own declared lower bound stands for it. A discontinued
package is marked, with its `replacedBy`; a retracted locked version is marked.

## Before the workspace is trusted

Dart is **stricter** than
[the family rule](package-manager-family.md#before-the-workspace-is-trusted). It asks only the
**default repository**, without a token:

- The default repository is `PUB_HOSTED_URL` from the environment VS Code runs in, normalised as pub
  normalises it, else `https://pub.dev` (`routes.ts`: `defaultRepositoryOf`). A value pub would
  refuse means nothing of the default repository is looked up, and pub.dev is not asked instead. A
  value with a user name or password is refused and never shown.
- A `hosted:` address, and a lock's `url` that is not the default, come from workspace files, so a
  package that resolves to one is not looked up until the workspace is trusted (`routeOf`). Its name
  is never sent to the default repository instead: a dependency with no `hosted:` whose lock names
  another repository, or an address that cannot be checked, is shown as not looked up, saying so. A
  lock that names the default repository, or pub.dev while `PUB_HOSTED_URL` is set, is asked of the
  default repository, as it would be once trusted. The user has no pub configuration that names
  other repositories, so the family rule's "the user's own sources" adds nothing here.
- `pub-tokens.json` is not opened (`readPubCredentials`), no variable it names is read, and no token
  is sent.
- A repository other than pub.dev that answers anything but 200 is never read as "not found", since
  it may need a token that was not sent (`PubRepositories.withheld`).
- OSV is not asked, and no repository's advisories are asked (`planAudits`,
  `planRepositoryAdvisories`).
- Nothing runs: not pub, and not `dart --version`.

Answers are kept by whether a token went with them and by trust, and are dropped when either
changes, so an answer from before trust is not kept after it.

## Once trusted

### Requests the extension makes

- **Listings.** `GET <repository>/api/packages/<name>`, at the address pub would use: the lock's
  `url` when there is one, else the declaration's. While `PUB_HOSTED_URL` is set, a package whose
  declaration names no repository is never sent to pub.dev on the lock's word. At most 1,000
  packages are looked up in the background, ten at a time. Each answer's pubspec is read for
  `environment` and `description` only, and `archive_url` is never fetched. At most 100,000 versions
  are kept across every listing.
- **pub.dev's extras**, for pub.dev only: a package's score for the details panel, and the
  package-name completion data for Browse. Browse searches those names on this machine, so nothing
  typed is sent; with `PUB_HOSTED_URL` set, pub.dev is not asked for them at all.
- **Advisories.** OSV (`api.osv.dev`, ecosystem `Pub`) is asked only about packages that resolve to
  pub.dev itself, by name and locked version. A package of any other repository never goes to OSV:
  its name may be private, and a mirror's version need not be pub.dev's. A third-party repository's
  own `/api/packages/<name>/advisories` is asked only when its listing says `advisoriesUpdated`.
- Requests identify themselves with the User-Agent
  `top-marks-dart-package-manager/<version> (+mailto:community+dartpm@topmarksdevelopment.com)`.

### Tokens

pub stores tokens with `dart pub token add` in `pub-tokens.json`, in the user's Dart configuration
folder: `%APPDATA%\dart` on Windows, `~/Library/Application Support/dart` on macOS, and
`$XDG_CONFIG_HOME/dart` or `~/.config/dart` elsewhere. An entry holds a token, or names an
environment variable that holds it (`--env-var`). The extension reads the file as pub does
(`pubTokens.ts`: `parsePubTokens`, `RepositoryToken`, `PubCredentials`):

1. **Only the user's own file**, at pub's place, and only in a trusted workspace. A relative or
   empty `XDG_CONFIG_HOME`, `HOME` or `APPDATA` means no file, since pub would read it from the
   project's folder. Version 1 only; an entry must have exactly one of `token` and `env`; at most 1
   MB and 1,000 entries.
2. **Chosen as pub chooses.** A token is picked only when the address the package is looked up at
   **equals** the entry's (the first such entry wins). Once trusted, that address is the lock's
   `url` when there is one, else the `hosted:` address or the default (`routeOf`), so a lock's
   address chooses a token as a `hosted:` address does. The token is then sent only when the
   request's URL, exactly as sent, starts with the entry's, compared ASCII lower-cased with a `/`
   added to each. So a repository can choose an entry only by naming its exact address, in its
   pubspec or its lock.
3. **Only with a listing or advisories request** to that repository: never with pub.dev's score or
   names, never to OSV, and never with an `archive_url`.
4. **Only over https, or http to this machine** (the family's `isSecureOrLocal`). An entry for plain
   http elsewhere is shown as unusable. A `hosted:` address, a lock's `url` or `PUB_HOSTED_URL` may
   itself be plain http to another machine: pub accepts it, so the view asks it too, with package
   names and no token.
5. **No redirect is followed with a token.** The request asks for redirects as they are, and a 3xx
   is a failure that says the token was not sent on (`PubRepositories.get`). A request without a
   token follows the family client's redirect rule.
6. **A value pub would not send is not sent**: one that fails pub's token pattern
   (`^[a-zA-Z0-9._~+/=-]+$`) or is over 4,096 characters.
7. **Held in a private field.** A token is in no state, row, message, log or printed object. The
   Sources tab says "a token from your pub-tokens.json" or names the variable, never the value. A
   401 or 403 says the token was not accepted. The extension never adds, deletes or rewrites an
   entry.

### Programs it runs

Changes run `dart pub`. The Dart is chosen in `dartExecutable.ts` (`DartLocator`):

- **A Dart project:** `topMarksDartPackageManager.dartPath`, else `dart` on the `PATH`, found by the
  family's `locateExecutable`. Both settings are machine-scoped, so a workspace cannot set them. A
  `PATH` entry that is relative, empty or inside any workspace folder is passed over. On Windows
  only `dart.exe` is looked for, and a batch file is refused: it could only start through `cmd.exe`.
- **A Flutter SDK's launcher is never started.** When the `dart` found sits beside a `flutter`
  launcher (after links are resolved), it is that SDK's `bin/dart`, a script that can download the
  Dart SDK and run `pub` and `git fetch` before it runs Dart. The SDK's cached Dart,
  `<sdk>/bin/cache/dart-sdk/bin/dart`, is used instead, or nothing while the cache holds none.
- **A Flutter project** runs Flutter's own cached Dart, from
  `topMarksDartPackageManager.flutterSdkPath`, else from the SDK that `flutter` on the `PATH`
  belongs to, with `FLUTTER_ROOT` set to that SDK. The `flutter` launcher is never started. A
  Flutter whose cache holds no Dart is refused with "run `flutter` once in a terminal, then
  Refresh".
- `dart --version` runs once per executable, in a trusted workspace only, from the extension's own
  storage folder, under the same `PATH` rule as pub (`dartVersionProbe`). Dart older than 3.6 is
  refused for changes.

pub is started with `execFile`, never through a shell, from the project's folder (`pubRunner.ts`:
`createPubRunner`, `pubEnvironment`). Its environment is the user's own (`PUB_CACHE`,
`PUB_HOSTED_URL`, proxies), with three changes: the family's rule against looking in the current
directory on Windows (`NoDefaultCurrentDirectoryInExePath`); a `PATH` cut to absolute entries
outside the project and every workspace folder, compared by name and by real path, with nothing
started when none is left; and `FLUTTER_ROOT` for a Flutter project. Nothing runs while
`PUB_HOSTED_URL` is a value pub would refuse, because pub's error repeats it whole, password
included.

pub's output goes to the output channel with the user's token values removed (raw, URI-encoded and
base64; `PubCredentials.redact`), `PUB_HOSTED_URL`'s value removed, and then the family's filter
(`filterToolOutput`), which reduces addresses to hosts and hides token-shaped text. The token file
is read again just before each change, so a token added since the last refresh is removed too. When
the file is too large to read in full, pub's output is not shown at all, and the view says why.

### What pub does during a change

Running pub is what a change is, so pub's own behaviour is inside it:

- **It resolves the whole graph** and asks every repository the project names (in a workspace, every
  member's), with the token the user stored for each. Its redirect handling is pub's own. It also
  fetches each hosted package's advisories.
- **A 401 makes pub delete the stored token** for that repository, even when the 401 came from an
  `archive_url` on another host. Only a repository the user holds a token for chooses its
  `archive_url`, so this cannot be aimed at another entry.
- **It runs `git` for a git dependency** (see [Design decisions](#design-decisions)).
- **It runs no package's code.** `--precompile` no longer does anything, and build and link hooks
  run on `dart run`, `dart build` and `dart test`, not on `pub get`, `add` or `upgrade`. A test with
  a package whose `hook/build.dart` writes a marker holds this against a real Dart.

The confirmation before every change says all three: that pub asks the repositories with the user's
tokens, that it runs `git` for a git dependency with the user's Git configuration, credentials and
SSH keys, and, for a Flutter project, that it is Flutter's own Dart (`viewProvider.ts`:
`PUB_EFFECTS`).

## Changes

Every change is one pub command for one package, in a trusted workspace, after a confirmation:

| Change                   | Command, run in the project's folder                   | Checked afterwards                                 |
| ------------------------ | ------------------------------------------------------ | -------------------------------------------------- |
| Install                  | `dart pub add --no-example -- name:'{descriptor}'`     | Declared in the section asked, with the constraint |
| Install as dev           | `dart pub add --no-example -- dev:name:'{descriptor}'` | Declared in `dev_dependencies`                     |
| Uninstall                | `dart pub remove --no-example -- name`                 | Declared nowhere                                   |
| Update within            | `dart pub upgrade --no-example -- name`                | Locked version moved; pubspec unchanged            |
| Update past, Consolidate | `pub add` as Install, keeping the section and source   | Constraint as asked; locked version allowed by it  |

- **The section is kept.** `pub add name:c` moves a dev dependency into `dependencies`, and
  `add dev:name:c` fails on one in `dependencies`, so the prefix always matches the declared
  section. A package declared in both sections is not changed.
- **The source is kept.** Without a descriptor, `pub add` takes the source from the lock, else the
  default repository, so a `hosted:` dependency with no lock would move. Every `add` passes the full
  descriptor, `{hosted: <url>, version: '^x.y.z'}`, built in the host from a normalised address and
  a checked version (`pubCommands.ts`: `buildInvocation`). An address that holds YAML flow syntax is
  refused before anything runs.
- **Not changed:** git, path, SDK and overridden dependencies, and a declaration pub would refuse
  (`changeGuards.ts`).
- **A stale lock** (one that lacks a declaration, resolved it from another source, or records a
  version its constraint does not allow) refuses an update within the constraint, because
  `pub upgrade name` would also apply every other pending edit.
- **A change in a project with no lock creates one**, and the confirmation says so. pub checks each
  archive against the repository's `archive_sha256`, so a first lock is no less checked than a later
  one.
- **In a workspace,** `add` and `remove` change one member's pubspec and the root's lock;
  `upgrade name` moves the shared lock, and the confirmation names the other members.
- **Consolidate** moves a project only where pub would land on the target version exactly: through
  `pub upgrade name` where the constraint allows it, else `pub add` with `^target`. Others are held
  with the reason.
- **Before and after.** The project is read again before each step and the guards applied again;
  after it, the pubspec and lock are read back and every difference is reported, including other
  packages' locked versions. pub writes the pubspec only after resolution succeeds, so a refused
  change leaves both files as they were. Cancelling finishes the step under way and runs no more
  ([the family design](package-manager-family.md#cancelling-a-change)).

The manager never edits a pubspec, lock, overrides file or `pub-tokens.json` itself, and never runs
`dart pub token`, `publish`, `global` or `cache`, `dart run`, `build` or `test`, `pub upgrade`
without a name, `--major-versions` or `--tighten`. Every change has a pub command, so the manager
has no file writer of its own.

## Design decisions

- **pub runs `git` for a git dependency, and a change is not refused for it.** If the project, or
  any member of its workspace, declares or locks a `git:` dependency, every change makes pub run
  `git` from the project's folder, with the user's Git configuration, credential helpers and SSH
  keys, to fetch from an address the repository chose. Running the project's own tool is what a
  change is, and the same `git` would run on the user's own `dart pub get`, so refusing would only
  push the user to the terminal. Instead, the confirmation says so before every change. What keeps
  the `git` the user's own: pub puts `--` before the address and refuses one that is not a Git
  address (so `ext::` is refused); the `PATH` pub is given holds only absolute entries outside the
  project and every workspace folder, so a `git` committed anywhere in the workspace is not found;
  and on Windows `NoDefaultCurrentDirectoryInExePath` keeps a committed `git.exe` or `cmd.exe` from
  being found in the current folder.
- **A Flutter project changes through Flutter's cached Dart, never the `flutter` launcher.**
  `flutter pub get` also runs `git` in the Flutter SDK, can download its engine, and regenerates the
  project's platform files and localizations. pub resolves `sdk: flutter` from `FLUTTER_ROOT`
  itself, so a change writes only the pubspec, the lock and `.dart_tool`, and the next `flutter`
  command the user runs brings the platform files up to date, as after any edit by hand.
- **`--no-example` on every command**, so a change does not also resolve (and with Flutter,
  regenerate) `example/`. **`--offline` is never used:** it would lock whatever the cache holds.
- **A new constraint is `^x.y.z`**, the form `pub add` writes, and **Update all moves only within
  each constraint**, as the other managers' bulk updates do: a bulk action does not take breaking
  major versions.
- **OSV is asked only about pub.dev's own packages.** A mirror's packages, and every package while
  `PUB_HOSTED_URL` names another default, stay out, since a private name must not go to a third
  party.
- **A `PUB_HOSTED_URL` that pub would refuse stops lookups and changes** rather than falling back to
  pub.dev: the user said "not pub.dev", and pub's own error would print the value whole.
- **`ignored_advisories` silences nothing in the view.** An ignored advisory is still listed, with a
  note that the project ignores it.
- **A discontinued package is marked, not replaced.** Its `replacedBy` is shown, not offered as a
  change: that would be an uninstall and an install the user did not ask for.

## Limits

User-facing limits, with what to do about them, are also in [Known limits](../known-limits.md).

- **Very large workspaces.** Past the matching budget above, no project is listed and a warning says
  why. Past 1,000 `pubspec.yaml` files, the first 1,000 by path of those VS Code's file search
  returns are read; the search picks those in no set order. A workspace member whose root is not
  among them shows as a lone project; changes are still offered, and pub finds the real root on disk
  itself. Open a smaller folder.
- **Only Flutter installed.** A Flutter SDK's `bin/dart` and `flutter` launchers are never started,
  so its Dart cache must exist: run `flutter` once in a terminal. On Windows, a Dart (not Flutter)
  project finds no Dart when only Flutter is installed, because only `dart.exe` is looked for and
  Flutter's `bin` holds `dart.bat`; set `topMarksDartPackageManager.dartPath` to
  `<flutter>\bin\cache\dart-sdk\bin\dart.exe`.
- **A version manager's shim folder** that holds both `dart` and `flutter` is taken for a Flutter
  SDK's `bin` and refused with the cache message. Point `dartPath` or `flutterSdkPath` at the real
  SDK.
- **A removed token is still sent until Refresh**, to the address its entry named. The file is read
  at each refresh and before each change, not before each lookup.
- **Links are followed.** A `pubspec.yaml`, overrides file or lock that is a symbolic link is read
  wherever it leads, and pub writes through it. A token still goes only to the address the user's
  entry names.
- **`PUB_HOSTED_URL` set only in a shell profile** may be missing from VS Code's environment (macOS
  starts VS Code without the login shell). The view then asks pub.dev where the terminal asks the
  mirror. The Sources tab shows which default is in force.
- **pub's own requests** during a change carry the user's tokens and follow pub's own redirect
  rules, and a 401 deletes a stored token (above). The extension's stricter rules apply only to its
  own requests.
- **Not supported:** changing `dependency_overrides`, `ignored_advisories` or the `workspace:` list,
  which pub has no command for; updates of git and path dependencies, which are listed only; search
  of a repository other than pub.dev, which the hosted repository specification does not have;
  `resolution: external` and `local`; and the Dart and Flutter SDKs' own advisories.

## Fixtures

The tests read real output where it matters and synthetic input everywhere else:

- **From Dart, offline:** `fixtures/dart/versions.json` (versions and constraints put to
  `pub_semver`), and the locks Dart wrote for a kitchen-sink pubspec, a workspace with a nested
  member and a glob, and a Flutter project.
- **From pub.dev and OSV**, captured once and saved unedited with a README of each URL, time and
  status: the listings of `http`, `pedantic` (discontinued) and `dio` (retracted versions), `http`'s
  score and advisories, a 404, the start of the completion data, and an OSV `querybatch` and record.
- **Synthetic:** every hostile input, every planted token, `pub-tokens.json` in every form, and
  every answer the family's local test server gives, including 401, 403 and a redirect.

`src/test/changesReal.unit.test.ts` runs a real Dart against a repository served from a folder, and
is skipped when no `dart` is on the `PATH`.
