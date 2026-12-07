# JavaScript manager design

The JavaScript manager (`extensions/javascript-package-manager`) manages the direct dependencies in
`package.json` files through the project's own package manager: npm, pnpm, Yarn or Bun. How to use
it is in [its README](../../extensions/javascript-package-manager/README.md); what every manager
shares (the view, the shared HTTP client, the rule for running programs) is in
[the family design](package-manager-family.md).

## What it does

- **Installed** lists each project's direct dependencies, grouped by package.
- **Updates** offers the highest newer stable version. Pre-releases appear when **Include
  prerelease** is on or the installed version is already a pre-release. A deprecated version is
  never offered.
- **Vulnerable** shows the advisories the registry reports for the installed versions.
- **Consolidate** lists a package that projects declare at different versions, and moves them all to
  the highest one declared. Ranges that differ only in style (`^1.6.0` and `~1.6.0`) are not a
  difference.
- **Browse** searches the default registry, as `npm search` does.
- **Sources** lists the registries in use, and adds or removes one in the workspace `.npmrc`.

## Finding projects

Every `package.json` in a workspace folder on this machine's disk is a project, except those under
`node_modules`, `.git`, `out`, `dist`, `build`, `.next`, `.nuxt` and `coverage`. Only `file:`
workspace folders and files are taken (the family's `filesOnDisk` and `localFolders`): a folder of
another scheme, which a committed `.code-workspace` can list, still has a disk path, and that path
is one the repository chose.

The package manager for a project comes from, in order:

1. its `packageManager` field;
2. the nearest directory, from the project up to the workspace folder, that holds lockfiles; and
3. the `topMarksJavaScriptPackageManager.defaultPackageManager` setting.

Lockfiles of two managers in the same directory are ambiguous, so changes to that project are
blocked until `packageManager` says which to use. The walk stops at the workspace folder, so a
lockfile outside the opened folder is never used.

## Versions

Registry data is compared with the version that is installed. It comes from, best first:

1. the project's lockfile: `package-lock.json` or `npm-shrinkwrap.json`, `pnpm-lock.yaml`,
   `yarn.lock` (classic and Berry) or `bun.lock`, in the nearest directory up to the workspace
   folder that has one for the project's manager;
2. the copy in `node_modules/<name>/package.json`, nearest first up to the workspace folder (a pnpm
   link is read through); and
3. a range that names exactly one version (`"ms": "2.0.0"`).

A version from a lockfile or `node_modules` is used only when the declared range allows it, so a
file left over from before `package.json` was edited gives nothing rather than the wrong version.

The lockfile readers are not general YAML or JSON parsers. `bun.lock` is JSON with trailing commas
removed. `pnpm-lock.yaml` and a Berry `yarn.lock` are read by one small reader of indentation-nested
mappings (`lockfiles/indentedYaml.ts`) that treats anchors, aliases and tags as text, because a
lockfile is untrusted input. A shape the reader does not recognise gives no version, never a wrong
one. A lockfile over 50 million characters is not read.

Specifiers that the package manager resolves itself (`workspace:`, `file:`, `link:`, git addresses,
aliases, dist-tags and `*`) are listed but never offered an update.

**A package with no installed version is not guessed at.** It is not offered an update and not
checked for vulnerabilities, and the view says so and why (install the dependencies, or pin the
version). The lowest version a range allows (`1.6.0` for `^1.6.0`) is not used instead, because it
would report advisories that the installed version has fixed and offer updates to a version already
in use. Consolidate is the one place that uses it, because it compares what each project declares,
not what is installed.

### `@types/vscode` and `engines.vscode`

A VS Code extension declares the oldest VS Code it runs on in `engines.vscode`, and `@types/vscode`
follows VS Code's own versions. Types for a later VS Code describe API that the oldest supported one
lacks, so code written against them compiles and then fails there. So for `@types/vscode` alone,
each project is held to its own engine (`vscodeTypesCeiling` and `withinCeiling` in `versions.ts`):

- **The ceiling is the lowest version the range admits, by major and minor.** `^1.116.0` allows
  `@types/vscode` up to any `1.116.x`, and nothing from `1.117.0` (a `1.117.0` prerelease included).
- **An update is the newest version within it.** When a newer one exists above it, the row and the
  details say which, what VS Code it needs and what the engine allows. When nothing newer is within
  it, no update is offered, and the reason is still shown.
- **No `engines.vscode`: no cap.** The project is not an extension.
- **An `engines.vscode` that cannot be read blocks the change**, with the reason: anything but a
  version range with a lowest version above `0.0` (`*`, `latest`, an empty string or not a string at
  all). Guessing would offer exactly what the cap is for.
- **Consolidate leaves out a project whose engine is below the target**, and says why.
- **The details list every version**, marking those above the most restrictive project's engine
  (`needs VS Code 1.120`) and saying so under the picker when one is chosen. An explicit choice is
  still allowed.

## Registries and credentials

The manager reads the registries npm would use from `.npmrc` files: the user's own (`~/.npmrc`, or
the file `NPM_CONFIG_USERCONFIG` names), overridden by every `.npmrc` from the workspace folder down
to the project, nearest last. pnpm and Yarn 1 read the same files.

- **What is read.** `registry`, `@scope:registry`, and credentials written for a registry location:
  `//host/path/:_authToken`, `:_auth`, or `:username` with `:_password`. A credential with no
  location (`_authToken=` on its own) is ignored, as npm 7 and later ignore it.
- **Routing.** A scoped package is fetched from its scope's registry and every other package from
  the default. If projects resolve to different registries, the first project's are used and a
  warning names the others.
- **Environment variables.** `${NAME}` is filled in from the environment in the user's own `.npmrc`
  only. An entry of a workspace `.npmrc` that uses one is skipped, and the view names its key,
  because the repository would otherwise choose which of the user's variables goes to which host.
  npm still fills it in when it installs.
- **Where a credential goes.** Only to the host its location names, matching the most specific path,
  over https or to this machine (`localhost`, `127.0.0.1`, `[::1]`). It is never sent to the
  webview, logged or stored anywhere but the `.npmrc` it came from.
- **Redirects.** A request that carries a credential follows a redirect by hand, at most five times,
  only to https or to this machine, and chooses the credential again for each new address. A token
  never reaches another host, or a path on the same host outside the entry it was written for.
- **Advisories** are a POST of package names and installed versions to the registry's bulk advisory
  endpoint, one registry at a time. It never follows a redirect, so a redirect is a failure. Each
  advisory's range is checked again locally. A registry with no advisory service, or any other
  failure, marks the packages as not checked, never as safe.

Responses are cached until **Refresh**, or until the `.npmrc` settings change.

## Before the workspace is trusted

The manager meets [the family rule](package-manager-family.md#before-the-workspace-is-trusted):

- A workspace `.npmrc` is not read at all. The view says it is being ignored.
- The registries of the user's own `.npmrc` are still asked, but with every credential withheld
  (`RegistryConfig.withholding`), because the package names asked are the repository's choice.
- A registry asked without the credential the user holds for it that answers 401, 403 or 404 is not
  believed. The package shows that the folder must be trusted to look it up, and its name is asked
  of no other registry.
- Nothing is run and nothing is written.

## Changes

Install, Update, Consolidate and Remove run the project's own package manager (`npm install`,
`pnpm add`, `yarn remove`, `bun add` and so on) in the project's folder. The extension never edits a
manifest or a lockfile itself. Changes need workspace trust; browsing and checking do not.

- The dependency section is always passed (`--save-dev`, `--dev` and so on), because pnpm and Yarn
  would otherwise move a development dependency into `dependencies` when updating it.
- A new package goes to `dependencies`, or to `devDependencies` or `optionalDependencies` when the
  user chooses that beside Install. The choice applies only to a project that does not already
  declare the package.
- Package names and versions are checked against the registry's rules, in the webview message and
  again when the command is built, so none can hold an option or shell syntax.
- Peer dependencies are shown but not changed.
- Commands run one at a time, so two never rewrite the same lockfile at once. A change that spans
  several projects can be cancelled between projects
  ([Cancelling a change](package-manager-family.md#cancelling-a-change)).

### Which program runs

The command (`npm`, `pnpm`, `yarn` or `bun`) is looked up on the absolute entries of the `PATH`
outside the project and every workspace folder, by the family's rule, and started by the full path
found (`commands.ts`, `createCommandRunner`). It is given that filtered `PATH` and otherwise the
extension host's environment, with Windows' lookup in the current folder turned off. When nothing is
found, nothing is started and the change fails with that reason.

The user's own `npmPath`, `pnpmPath`, `yarnPath` and `bunPath` settings, `machine`-scoped like the
other managers' path settings, can name that manager's program instead: an absolute path, or a
command name looked up by the same rule (`locateExecutable`); a relative path is refused, and an
empty value looks the manager up by its own name. Each is read at each run, for the manager the
project chose; it does not choose the manager. `yarnPath` here is the extension's setting, not the
`yarnPath` of a project's `.yarnrc.yml`, which the Yarn that runs still reads.

On Windows, `npm`, `pnpm` and `yarn` are `.cmd` files, which only `cmd.exe` runs. They go to the
`cmd.exe` in `System32` under `SystemRoot`, never one found by name or through `ComSpec`, as one
line with every part quoted (the family's `cmdExecutable` and `cmdCommandLine`). A part that quoting
cannot cover is refused; no valid package name or version holds one. `bun.exe` is started directly.

**What a change runs is the project's own.** The package manager runs what the project configures:
lifecycle scripts, a manager that Corepack fetches for `packageManager`, a Yarn `yarnPath`, a
`.pnpmfile.cjs`, an `.npmrc` `script-shell`. No flag turns these off, because a flag that did
(`--ignore-scripts`) would change what the project installs. The manager is started only for a
change the user asked for, never on start-up, on refresh or when a file changes. This is why changes
need workspace trust ([SECURITY.md](../../SECURITY.md)).

### One command per package

Consolidate and Update run one command for each package and project, not one command that names
several packages. When an install fails partway, npm, Yarn 1, pnpm and Bun each leave a result that
is neither all nor none of the batch: some leave packages in `node_modules`, others leave the
manifest and lockfile written with both the good and the failed package (tried with npm 11, pnpm 12,
Yarn 1.22 and 4, and Bun 1.4). One command per package means a failure names its package and leaves
the others alone.

## Sources

The **Sources** tab lists the default registry and one row per scope, each with the file that
declares it and whether a credential is configured for it (never the credential). A row shows the
registry's host, not its address, because a path can hold a token
([source rows](package-manager-family.md#source-rows)).

- **Add** asks for an optional scope and an address, and sets `registry` or `@scope:registry` in the
  `.npmrc` at the root of the first project's workspace folder, creating the file if needed. An
  existing line for that key is replaced after the user confirms.
- **Remove** deletes that key's lines from the same file. A credential line for the host is left for
  the user to delete, because a token can outlive the registry entry that used it.
- A registry declared anywhere else (the user's `.npmrc`, or an `.npmrc` nearer a project) can be
  opened but not edited here.

Both need workspace trust. Only the registry lines are changed, so comments, credentials and line
endings survive. The file is written by the family writer (`src/family/extension/fileWrites.ts`):
not when it has unsaved editor changes, is a symbolic link, or is in a folder that, once links are
followed, is outside every workspace folder; and through a temporary file and a rename. It is read
strictly as UTF-8, up to 1,000,000 characters, so a file that cannot be read stops the edit rather
than being replaced. The extension writes the file itself, rather than running `npm config set`, so
that pnpm, Yarn 1 and Bun projects do not need npm installed.

## Limits

- **`.yarnrc.yml` is not read.** Yarn 2 and later read registries from it, not from `.npmrc`. A Yarn
  project with one gets a warning that only `.npmrc` settings apply, and a registry added here does
  not reach it.
- **pnpm's global `rc`, `npm_config_*` environment overrides and client certificates are not read.**
  The view's lookups use the `.npmrc` files only; the package manager reads all of them when it
  installs.
- **`bun.lockb` is not read.** It is Bun's binary lockfile from before Bun 1.2. A project that has
  only that gets versions from `node_modules` once installed, and a warning says so.
- **Yarn Plug'n'Play without a lockfile has no installed version**, because it has no
  `node_modules`.
- **One set of registries per view.** Projects that resolve to different registries share the first
  project's, because Installed and Consolidate compare one lookup per package across projects.
- **Search uses the default registry only**, as `npm search` does, so a private scoped package is
  found from Installed but not from Browse.
- **A private registry whose token is committed as `${NPM_TOKEN}` in a workspace `.npmrc`** is
  looked up without it. Put the same line in your own `~/.npmrc`.
- **pnpm catalogs, Yarn constraints and workspace-aware commands** (`--workspace`, `--filter`) are
  not supported; each change runs in the project's own folder.

The limits users are most likely to meet are also in [Known limits](../known-limits.md).
