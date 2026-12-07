# Composer Package Manager guide

How the Top Marks Composer Package Manager works for you: what each tab shows, how a change is made,
where each package is looked up, and what is sent where. Start with the
[README](../../extensions/composer-package-manager/README.md) for installation and settings; the
[Composer design](../architecture/composer-manager.md) explains why the manager works this way.

- [What the view shows](#what-the-view-shows)
- [Making changes](#making-changes)
- [Where a package is looked up](#where-a-package-is-looked-up)
- [Private repositories and credentials](#private-repositories-and-credentials)
- [What is read](#what-is-read)
- [Known limits](#known-limits)

This extension changes your projects by running Composer, so commit or back up your work first.

## What the view shows

- **Installed** lists direct dependencies (`require` and `require-dev`) grouped by package across
  projects, showing the version `composer.lock` records, or the constraint when a project has no
  lockfile.
- **Vulnerable** lists the packages with a Packagist security advisory that covers the version
  `composer.lock` records, with each advisory's severity and a link. A package that could not be
  checked is named in a notice and marked on its row, never reported as clear: it has no lockfile,
  is a branch or a local path, comes from a private repository, is not on Packagist, or the request
  failed.
- **Updates** lists the packages with a newer stable release than the locked one, and says in the
  row when the update needs a new constraint in `composer.json`, not only a new lock. A project
  without a lockfile has no installed version to compare, so it gets no updates. **Include
  prerelease** adds alpha, beta and RC releases.
- **Consolidate** lists packages that different projects declare with constraints that mean
  different things, and moves them to the one with the highest lower bound. `^1.6` and `~1.6` mean
  the same, so they are not listed; `~1.6.0` does not.
- **Sources** lists where packages come from: each project's repositories by id, type and host (or
  folder, for a local one), those in your global Composer `config.json`, and Packagist with a dot
  for whether it is on. A row says only whether a credential is set for its host, never the address
  or the credential. **Add repository** adds a Composer, git (`vcs`) or local-folder (`path`)
  repository to one project, and **Remove** removes a project's own repository of those types that
  has an id; every other row has **Open**, or says why it cannot be removed here. **Choose
  projects…** on the Packagist row switches Packagist off or on in each project you pick, and **Open
  global config.json** and **Open global auth.json** open Composer's own files in the editor (the
  view never edits them).
- **Browse** searches Packagist and shows what you already use.
- **Details** show a package's releases, licence, abandonment and requirements, its advisories in a
  one-line accordion that names the worst severity before it is opened, and which of your projects
  declare it, with `^1.2 → 1.4.0` for a constraint and its locked version. **Update** is disabled,
  and reads **Already on 1.4.0**, when every selected project is on the chosen version.
- **Install, Uninstall, Update, Update all and Consolidate** run Composer in the project's folder,
  one command at a time, and never edit `composer.json` or `composer.lock` themselves.
- **Readable in every built-in theme.** Text, icons and the edges of fields and checkboxes are
  checked against WCAG 2.2 level AA contrast in all eight of VS Code's built-in themes, including
  both high-contrast themes, by [an audit](../standards/testing.md#contrast-and-layout-audit) that
  renders the real views in the real themes. The views have no colours of their own, so they follow
  any theme you install, Marketplace themes included.
- **Choose updates, or hold a package.** Tick rows on **Updates** and use **Update selected**, or
  **Hold** a package in its details to keep it out of every bulk update and its own **Update**; see
  [Choosing updates and holding packages](../architecture/package-manager-family.md#choosing-updates-and-holding-packages).

The filter button in the view's title bar, beside Refresh, hides the search box, the project picker
and **Include prerelease**, or shows them again. Hiding forgets the text in the search box, and
keeps the project and pre-release choices you made; Browse always has its search box and **Include
prerelease**. The project picker appears when the workspace has more than one project.

## Making changes

Changes need **Composer 2.7.8 or later** and a trusted workspace. Composer is found on the `PATH`,
or through the machine-scoped setting `topMarksComposerPackageManager.composerPath` (an absolute
path, or a command name looked up on the `PATH`); a workspace cannot set it. A folder on the `PATH`
inside the opened workspace is skipped, so a repository cannot supply its own Composer. Without one,
or with Composer 1, changes are disabled with the reason shown in the view, and everything else
keeps working. An older Composer 2 (many Linux distributions package 2.2) still runs changes, but
the view warns that 2.7.8 is the oldest this extension is tested with: before it, Composer lets a
project's `auth.json` win over `COMPOSER_AUTH`, where this extension puts them the other way round,
and it differs in smaller ways too, such as how it files a repository. Update Composer, or point
`composerPath` at a newer copy, to remove the warning.

- **Update** moves one package to the highest newer stable release. If your constraint allows it,
  that is `composer update <package>` and only `composer.lock` changes. If it does not (a new
  major), or the release is a pre-release, it is `composer require <package>:^<version>`, which also
  rewrites the constraint; the row says "needs a new constraint" before you press anything.
- **Update all** runs one `composer update` per project for every package that needs only a new
  lock, and leaves the rest listed, because it never changes a constraint in bulk. The warning icon
  beside it says what it leaves.
- **Install** and the version picker write `^<version>`, and Composer then locks the highest release
  that allows. When the result is not the version you chose, you are told ("Composer locked 1.1.0,
  the highest ^1.0.0 allows, not 1.0.0"). A project with no `composer.lock` only has its
  `composer.json` changed. A package goes to `require`, or stays where a project already declares
  it; while a selected project does not declare the package yet, a chevron joined to Install offers
  **as a dev dependency** for those projects.
- **Consolidate** runs `composer require <package>:<constraint>` in each project that differs, in
  the section it declares the package in. It passes only an exact, caret, tilde or wildcard
  constraint, so a package declared anywhere with a range, an `||` alternative, a stability flag, a
  dev branch or as a local path package is left out and named, never guessed. A project whose lock
  is already above what the new constraint allows is left alone and named, because Consolidate does
  not downgrade. It runs one command per package and project; the setting
  `topMarksComposerPackageManager.consolidateInOneCommand` (off by default) runs one per project and
  section instead, which is much faster when many packages move, but Composer then accepts or
  refuses them together.
- Composer's own refusals, such as requirements that cannot be resolved, are shown as it said them,
  with a **Show Output** button for the rest, which a warning that the result differs from your
  choice offers too when only Composer's output can say why. When Composer refuses because a
  dependency is held at its locked version by a partial update, you are offered the same change
  again with `--update-with-dependencies`, behind a confirmation that shows the exact command. The
  extension never adds `--ignore-platform-reqs`, `--with-all-dependencies`, `--no-plugins` or
  `--no-scripts`. Composer runs your project's plugins and scripts, which is why changes need trust.
- A package declared in both `require` and `require-dev`, or a `COMPOSER` environment variable
  naming another manifest, blocks changes with the reason shown.
- **Add repository** takes a type, an id, an address and a project, and runs
  `composer config repositories.<id> <type> <address>` there. Composer puts the new repository
  first, so it is searched before the ones the project already declares. A Composer repository's
  address must be HTTPS (or HTTP to this machine), a git one HTTPS, SSH or
  `git@host:owner/repo.git`, and a local folder a path, which may be relative to the project. None
  may hold a user name or password, which belong in `auth.json` or your git setup; such an address
  is refused, and no message or log ever repeats an address. Git and local repositories are not
  asked by this view, so a package only they offer is listed with its lookup skipped. An id the
  project or your global `config.json` already uses, and `packagist`, are refused. **Remove** runs
  `composer config --unset repositories.<id>` after a confirmation. Composer treats `repositories`
  as part of what `composer.lock` records, so after either change in a project with a lock you are
  told it is out of date until you run `composer update --lock` (which needs every repository to be
  reachable). Composer itself refuses an `http` repository, even to this machine, unless the project
  sets `config.secure-http` to `false`, so you are told that too, and the row says so.

## Where a package is looked up

Projects are every `composer.json` outside `vendor/`, build output,
[the folders every manager skips](../known-limits.md#projects-in-skipped-or-excluded-folders-are-not-listed)
and what your excludes hide. Reading needs neither PHP nor Composer: lookups are requests made by
the extension, at most ten at a time to each repository, which identify this extension and how to
reach its maintainers, as Packagist asks. Each package is looked up through the first project that
declares it, in the order Composer searches that project's repositories (its own, then the global
ones, then Packagist), honouring `only`, `exclude` and `canonical`; other projects that declare it
against a different set are named in a warning. Only Packagist and `composer` repositories that
serve the v2 protocol can be asked. A package that only a `vcs`, `path`, `artifact` or v1 repository
could offer is listed with its lookup skipped, never reported as missing. Advisories are requested
from Packagist alone, for packages Packagist supplied and a lockfile pins, so a private package's
name is not sent to it for that.

## Private repositories and credentials

Private repositories are read with the credentials Composer itself would use: the global `auth.json`
in `COMPOSER_HOME`, then the project's `auth.json`, then `COMPOSER_AUTH`, a later one winning for
the same host. Only `http-basic` and `bearer` are applied, each to the exact host (and port) it
names, on any path of that host, over HTTPS or HTTP to this machine, and a redirect to another host
never takes it along. A redirect is followed at most five times, and each request may take 30
seconds, so a chain can take up to three minutes. They are read by the extension host only, and
never shown, logged, stored or put in a command. In a workspace you have not trusted, the
repositories and `auth.json` it declares are ignored, with a warning, and only Packagist and your
own Composer files apply. So a package that only a project's own repository serves is asked of
Packagist by name until you trust the folder, unless the project switches Packagist off. Until then
your own credentials, in the global `auth.json` and `COMPOSER_AUTH`, are not sent either: your
repositories are asked as a stranger would ask them. A package that one of them answers with "not
found" or "needs a credential" is shown as waiting for trust, not as missing, and its name is not
passed on to Packagist; trust the folder to look it up. Answers are kept until **Refresh**, or until
a manifest or `auth.json` changes (and your global `config.json`).

## What is read

Platform requirements (`php`, `ext-*`) are shown on the project, never as packages, and a project's
`composer.lock` is the only thing used to say which version is installed; the `vendor/` folder is
never read.

## Known limits

The [design](../architecture/composer-manager.md#limits) gives the reason for each limit, and
[Known limits](../known-limits.md#composer) says what you can do about the ones you are most likely
to meet.

- **Updates need a `composer.lock`.** A project without one is listed but never offered an update,
  not even to a new major version its constraint does not allow.
- **Advisories come from Packagist only.** A private repository's own advisories are not read, and
  `config.audit.ignore` is not honoured, so an advisory you chose to ignore is still shown.
- **Abandoned packages** are marked, with their replacement when there is one, and nothing more.
- **Only Packagist and `composer` repositories that serve the v2 protocol are asked**, and Browse
  searches Packagist alone. Other repositories (`vcs`, `path`, `artifact`, v1) are not, so where one
  of them holds a package that an asked repository also has, Composer may take it from there while
  this view shows the other's releases.
- **`auth.json` and the global `config.json`** open in the editor but are not edited in the view.
- **Composer** is the one on the `PATH` or at `topMarksComposerPackageManager.composerPath`. A
  project's own `composer.phar` or `vendor/bin/composer`, and containerised Composer such as Sail,
  are not used.
- **`composer.lock` after Add or Remove.** It is left out of date until you run
  `composer update --lock`; the view does not run it.
- **`extra.merge-plugin`.** Requirements pulled in from other manifests are not listed; the project
  says so.
- **Stopping a change.** Cancel works between the steps of a change of several, not during one; see
  [Cancelling a change](../architecture/package-manager-family.md#cancelling-a-change).
- **Consolidate** runs one Composer command per package and project, so Consolidate all in a large
  workspace takes as long as they add up to. The
  `topMarksComposerPackageManager.consolidateInOneCommand` setting runs fewer.
