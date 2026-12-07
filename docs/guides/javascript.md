# JavaScript Package Manager guide

How the Top Marks JavaScript Package Manager works for you: what each tab shows, how a change is
made, which program runs, and how registries and credentials are handled. Start with the
[README](../../extensions/javascript-package-manager/README.md) for installation and settings; the
[JavaScript design](../architecture/javascript-manager.md) explains why the manager works this way.

- [What the view shows](#what-the-view-shows)
- [Making changes](#making-changes)
- [Which program runs](#which-program-runs)
- [Private registries and credentials](#private-registries-and-credentials)
- [Known limits](#known-limits)

## What the view shows

- **Installed** lists direct dependencies grouped by package across projects.
- **Updates**, **Vulnerable** and **Consolidate** show newer versions, known advisories and packages
  declared at different versions.
- **Browse** searches the npm registry and installs into the projects you choose. In a package's
  details, **Update** is disabled, and reads **Already on 1.2.3**, when the lockfile (or the
  installed copy) of every selected project has that version. A package goes to `dependencies`, or
  stays where a project already declares it; while a selected project does not declare the package
  yet, a chevron joined to Install offers **as a dev dependency** and **as an optional dependency**
  for those projects.
- **`@types/vscode` follows `engines.vscode`.** In an extension project, an update never goes past
  the oldest VS Code its `engines.vscode` allows (`^1.116.0` allows `1.116.x`), and the row says
  when a newer version needs a later VS Code. An `engines.vscode` that is not a version range blocks
  the update until it is fixed. The details still list every version, marked, for an explicit
  choice.
- **Sources** lists the registries your `.npmrc` configures, and adds or removes them.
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
prerelease**. The project picker appears when the workspace has more than one project. With a
project picked, **Update**, **Update all**, **Consolidate** and **Consolidate all** change only that
project.

Projects are every `package.json` outside build output (`out`, `dist`, `build`, `.next`, `.nuxt`,
`coverage`),
[the folders every manager skips](../known-limits.md#projects-in-skipped-or-excluded-folders-are-not-listed)
and what your excludes hide, up to 1,000; past that, the view says so.

## Making changes

Changes run your project's own package manager (npm, pnpm, Yarn or Bun), chosen from the
`packageManager` field, then an unambiguous lockfile, then the
`topMarksJavaScriptPackageManager.defaultPackageManager` setting, and need workspace trust. That
manager runs what the project configures: its install scripts, a manager that `packageManager` makes
Corepack fetch, `yarnPath`, `.pnpmfile.cjs`. Trust a workspace only if you would run those. A change
that runs in several projects can be cancelled between projects, not during one; see
[Cancelling a change](../architecture/package-manager-family.md#cancelling-a-change).

## Which program runs

Each manager is looked up by name on the `PATH`, outside the workspace. To use another copy, set
`topMarksJavaScriptPackageManager.npmPath`, `pnpmPath`, `yarnPath` or `bunPath` in your user
settings to an absolute path, or to the name of a command on the `PATH`. They are machine settings,
so a workspace cannot set them, and a relative path is refused. A workspace cannot say where a
manager's program is, but it does choose which manager runs, through its `packageManager` field or
its lockfile, so set the path for every manager you have installed. The extension's `yarnPath` is
not the `yarnPath` of a project's `.yarnrc.yml`: this setting names the Yarn program, while the
project's `yarnPath` is still followed by Yarn itself. Naming the real program, not a Corepack or
version-manager shim, means no file in the project chooses what starts.

## Private registries and credentials

Registries and credentials come from your `.npmrc` files, the same ones npm reads: your user-level
`~/.npmrc` (or the file `NPM_CONFIG_USERCONFIG` names), overridden by each `.npmrc` from the
workspace folder down to the project.

- `registry` and `@scope:registry` choose where packages are fetched from.
- `//host/path/:_authToken`, `:_auth`, and `:username` with `:_password` sign requests in. A
  credential is sent only to the host and path it names, and never over plain HTTP except to your
  own machine; when a registry redirects, the view decides again for the new address, so a token
  never follows a redirect to another host or to a path its entry does not cover. `${NAME}`
  references are filled in from your environment in your own `~/.npmrc` only: an entry in a
  workspace `.npmrc` that has one is skipped, and the view says which, because the workspace would
  otherwise choose which of your variables go to which host. npm itself still reads it when you
  install.
- A workspace `.npmrc` is read only once you trust the workspace.
- No credential is sent until you trust the workspace, not even one from your own `~/.npmrc`: your
  registries are asked without it. A package that such a registry refuses or does not show to a
  stranger says that the folder must be trusted to look it up, rather than that it was not found.

### Adding and removing a registry

Add or remove a registry from the **Sources** tab, or with **Add Registry** in the view header. Both
edit the `.npmrc` at the root of your workspace folder, keep everything else in the file as it was,
and need workspace trust. An `.npmrc` that is a symbolic link, or whose folder is a link to
somewhere outside the workspace, is read but not written, because a write would go to the file it
points at. Registries declared in your user `.npmrc` can be opened but not edited here, and
credentials are never written for you: add a `//host/:_authToken=${NPM_TOKEN}` line to your own
`~/.npmrc` yourself, where this view can read it.

## Known limits

Browse searches the default registry, and many private registries have no advisory service, so their
packages are shown as not checked for vulnerabilities rather than as safe. `.yarnrc.yml` (Yarn 2 and
later) is not read yet; the view warns when it finds one. Installing and updating always use your
package manager, which reads `.npmrc` itself. See the
[design notes](../architecture/javascript-manager.md) for the details and
[limits](../architecture/javascript-manager.md#limits), and
[Known limits](../known-limits.md#javascript) for what you can do about the ones you are most likely
to meet.
