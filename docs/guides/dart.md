# Dart Package Manager guide

How the Top Marks Dart Package Manager works for you: what each tab shows, how a change is made,
where each package is looked up, and what is sent where. Start with the
[README](../../extensions/dart-package-manager/README.md) for installation and settings; the
[Dart design](../architecture/dart-manager.md) explains why the manager works this way.

- [What the view shows](#what-the-view-shows)
- [Making changes](#making-changes)
- [Where a package is looked up](#where-a-package-is-looked-up)
- [Tokens for your own repositories](#tokens-for-your-own-repositories)
- [Where advisories come from](#where-advisories-come-from)
- [Known limits](#known-limits)

Reading runs nothing. Changes run pub, through your own Dart (or, for a Flutter project, your
Flutter SDK's own Dart), in a trusted workspace only.

## What the view shows

- **Installed** lists the `dependencies` and `dev_dependencies` every project declares, grouped by
  package across projects, showing the version the lock records. A row says what else is true of a
  dependency: that it is a dev dependency, that it comes from git, a path or the Flutter SDK, that
  `dependency_overrides` overrides it, or the repository it comes from when that is not pub.dev.
- **Projects** are every `pubspec.yaml` that has a `name`, outside the folders that hold copies of
  other packages (`.dart_tool`, `build`, `.pub-cache`, Flutter's `.symlinks` and `ephemeral`
  folders),
  [the folders every manager skips](../known-limits.md#projects-in-skipped-or-excluded-folders-are-not-listed)
  and what your excludes hide. A **pub workspace** is read as pub reads it: the root's `workspace`
  entries (folders, or globs with `*`), nested workspaces, members that say `resolution: workspace`,
  and the one `pubspec.lock` at the root. A `pubspec_overrides.yaml` beside a pubspec is applied as
  pub applies it. A **Flutter project** is one that, or a member of whose workspace, depends on the
  Flutter SDK.
- **The version shown is what the lock says.** A library often has no `pubspec.lock`, and then its
  rows show their constraints.
- **Vulnerable** lists the packages whose locked version an advisory covers, with its severity and
  page, and says which packages could not be checked and why: a git, path or SDK dependency, an
  overridden package, one with no lock entry, a repository that does not serve advisories, an answer
  that was cut off. A package is never shown as free of advisories because a request went wrong.
  `ignored_advisories` in a pubspec adds a note to the advisory it names and does not hide it.
- **Updates** lists each package with a newer version than the one locked, and how it would be made:
  inside the constraint, where only the lock moves, or past it, where the constraint would become
  `^` the new version. A retracted version is never offered, a pre-release only with **Include
  prerelease** (or when the lock holds one), and a version whose Dart or Flutter is newer than the
  Dart (or Flutter) that runs the project's changes is held back, with the reason; until that Dart
  has been asked, the project's own `environment` stands for it. A discontinued package is marked,
  with what its publisher suggests instead. The packages of an SDK move with the SDK and have no
  update. A row's **Update** makes its update either way; **Update all** moves only within each
  constraint, and says which updates it leaves.
- **Consolidate** lists the packages locked at different versions in different projects (lone
  packages, or several workspaces) and brings each to the highest: through the lock where the
  constraint allows it, else by raising the constraint to `^` that version. It moves a project only
  where pub would land on that version exactly, and says why any other is held.
- **Install** and **Uninstall** are in a package's details: Install writes `^` the chosen version in
  each project you pick (as a dev dependency behind the disclosure), and Uninstall removes it.
- **Browse** searches the names of pub.dev's most used packages on your machine, so nothing you type
  is sent anywhere, and looks a name typed exactly up as well. When `PUB_HOSTED_URL` names another
  repository, Browse looks up only an exact name, there.
- **Details** show a package's versions (newest first, a pre-release only when you ask for it or one
  of your projects locks it, a retracted version marked), the Dart and Flutter a version needs, when
  it was published, a discontinued mark with what its publisher suggests instead, and for a package
  of pub.dev its points, likes, downloads and tags, and which of your projects declare it.
- **Readable in every built-in theme**, with the layout, colours and controls the other managers
  share.
- **Choose updates, or hold a package.** Tick rows on **Updates** and use **Update selected**, or
  **Hold** a package in its details to keep it out of every bulk update and its own **Update**; see
  [Choosing updates and holding packages](../architecture/package-manager-family.md#choosing-updates-and-holding-packages).

The filter button in the view's title bar, beside Refresh, hides the search box, the project picker
and **Include prerelease**, or shows them again. The project picker appears when the workspace has
more than one project.

Reading needs neither Dart nor a network: pubspecs and locks are read by the extension, up to 1,000
projects. A `path:` dependency is shown with its kind and never followed, and a workspace entry that
leaves its root's folder is named and not followed.

## Making changes

Every change is one pub command for one package, run in the project's folder, in a trusted workspace
only:

| Change                              | Command                                                      |
| ----------------------------------- | ------------------------------------------------------------ |
| Install, Update past the constraint | `dart pub add --no-example -- name:^version`                 |
| Update within the constraint        | `dart pub upgrade --no-example -- name` (only the lock)      |
| Uninstall                           | `dart pub remove --no-example -- name`                       |
| Consolidate                         | `pub upgrade` where the constraint allows it, else `pub add` |

- **Which Dart.** `topMarksDartPackageManager.dartPath`, else `dart` on the `PATH`. A Flutter
  project runs its Flutter SDK's own Dart (`bin/cache/dart-sdk/bin/dart`), from
  `topMarksDartPackageManager.flutterSdkPath`, else the SDK that `flutter` on the `PATH` belongs to,
  with `FLUTTER_ROOT` set to it. The `flutter` launcher is never run: it would run `git` and
  download into the SDK. Nor is a Flutter SDK's `bin/dart` launcher: when the `dart` found is one,
  that SDK's cached Dart runs instead. Both settings are your own (machine-scoped), so a workspace
  cannot choose the program. Dart 3.6 or newer is needed.
- **What pub does.** It resolves the project again against every repository it names (with your
  tokens for those you stored one for), and writes `pubspec.yaml`, `pubspec.lock` and `.dart_tool`.
  It runs no package's code, but for any git dependency it runs `git`, with your Git configuration,
  credentials and SSH keys, to fetch from the address the project names; `git` is found only in the
  absolute folders of your `PATH` outside the project and every workspace folder. A change is not
  refused for a git dependency: the same `git` would run on your own `dart pub get`. For a Flutter
  project, the platform files are brought up to date by your next `flutter` command.
- **What is kept.** A package keeps its section (a dev dependency stays one) and the repository it
  names (`hosted:` is passed back to pub). A git, path, SDK or overridden dependency, or one in both
  sections, is not changed. A move within the constraint is refused while `pubspec.lock` does not
  match the pubspec, because `pub upgrade` would also apply the pending edits.
- **Checked before and after.** Each step reads the files again before it runs, and stops if what
  you chose changed since it was shown (a declaration swapped, an override planted). After it, the
  pubspec and lock are read back and every difference is said, including other locked versions that
  moved. A cancelled change finishes the step under way and runs no more.
- **Nothing is run while `PUB_HOSTED_URL` is an address pub refuses**, since pub would repeat it,
  password included. Pub's output goes to the output channel with each address reduced to its host.

## Where a package is looked up

Every package a project declares is looked up in the background (at most 1,000, ten at a time), and
one more when you open it or look it up by name, in the repository pub would ask:

- a dependency that names no repository is looked up in the **default repository**: pub.dev, or the
  repository `PUB_HOSTED_URL` names in the environment VS Code runs in. If `PUB_HOSTED_URL` is set
  to an address pub would refuse, nothing is looked up there, and pub.dev is not asked instead;
- a dependency with a `hosted:` address is looked up at that address, and in a trusted workspace at
  the address `pubspec.lock` resolved it from;
- in a workspace that is not trusted, **only the default repository is asked**: a package whose lock
  or `hosted:` names another repository is not looked up until you trust the workspace, and its name
  is never sent to pub.dev or your `PUB_HOSTED_URL` instead;
- git, path and SDK dependencies, and overridden ones, are not looked up.

A lookup is a request for the package's listing (the hosted repository specification), and for a
package of pub.dev its score, which identify this extension and how to reach its maintainers.
**Refresh** asks again.

## Tokens for your own repositories

In a trusted workspace the view reads the tokens you stored with `dart pub token add`, from
`pub-tokens.json` in your Dart configuration folder (`%APPDATA%\dart`,
`~/Library/Application Support/dart`, or `$XDG_CONFIG_HOME/dart`, else `~/.config/dart`), and the
environment variable an entry names when it was added with `--env-var`. It sends one as pub does:
only for a dependency looked up at exactly the address you stored it for (its `hosted:` address, or,
once you trust the workspace, the address `pubspec.lock` resolved it from), only with the package's
listing and advisories, only over https (or to this machine), and never on to an address a redirect
points at. In a workspace that is not trusted the file is not read and no token is sent. The view
never adds, removes or changes a token; a token a repository refuses is shown as not accepted. A
repository at a plain `http` address on another machine (a `hosted:` address, a lock's address or
`PUB_HOSTED_URL`) is still asked, as pub would ask it, with package names and no token.

The **Sources** tab shows the default repository and where it comes from, each `hosted:` address the
projects name (by its host only), which projects use it, and whether a token goes to it, saying
"from your pub-tokens.json" or "from" the variable's name, never the token itself; and what was read
from `pub-tokens.json`.

## Where advisories come from

- **pub.dev's packages** are put to [OSV](https://osv.dev) (`api.osv.dev`, ecosystem `Pub`) by name
  and locked version, in a trusted workspace only. Only a package hosted on pub.dev itself is ever
  sent: a package from any other repository, one a lock sends elsewhere, and every package while
  `PUB_HOSTED_URL` names another default, stay out, since a private package's name must not go to a
  third party.
- **Another repository's own advisories** (`GET <repository>/api/packages/<name>/advisories`) are
  asked in a trusted workspace only, and only of a repository whose listing says it serves them,
  with your token for it if you stored one.
- An advisory is checked against the locked version in pub's own order, build metadata included, and
  an answer that cannot be taken as the whole (a further page, a record that could not be read) is
  never read as "no vulnerabilities".

## Known limits

The [design](../architecture/dart-manager.md#limits) gives the reason for each limit, and
[Known limits](../known-limits.md#dart) says what you can do about the ones you may meet.

- **Very large workspaces**: past 1,000 `pubspec.yaml` files, 1,000 are read (whichever VS Code's
  search returns, in no set order). A workspace member whose root is not among them shows as a lone
  project: changes are still offered, and pub finds the real root on disk itself. When matching
  workspace entries against packages would take too long, no project is listed and a warning says
  why. Open a smaller folder.
- **Only Flutter installed**: Flutter's `dart` and `flutter` launchers are never run, so its Dart
  cache must exist; run `flutter` once in a terminal. On Windows a Dart (not Flutter) project then
  needs `topMarksDartPackageManager.dartPath` set to `<flutter>\bin\cache\dart-sdk\bin\dart.exe`.
- **A version manager's shims** for `dart` and `flutter` in one folder are taken for a Flutter SDK
  and refused: point the settings at the real SDK.
- **A token you remove** is still sent, to the address you stored it for, until **Refresh**.
- **Changing `dependency_overrides`, `ignored_advisories` or the `workspace` list**: pub has no
  command for them, and this view edits no file itself.
- **Git and path dependencies' updates**: they are listed only.
- **Changing tokens**: `dart pub token add` and `remove` are yours to run.
- **Search of a repository other than pub.dev**: the specification has none.
- **Glob syntax other than `*`** in a workspace entry (`**`, `?`, `{a,b}`) is named and not
  followed.
