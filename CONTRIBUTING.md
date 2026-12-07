# Contributing

Thanks for helping improve Top Marks Package Managers. Keep changes small, independently testable
and consistent with [AGENTS.md](AGENTS.md) and the standards under
[docs/standards](docs/standards/). AGENTS.md also says where each extension lives.

## Prerequisites

- Node.js 24 LTS (the version in `.nvmrc`)
- npm
- VS Code 1.116 or later
- A supported .NET SDK, 8.0.200 or later, to run or test the NuGet manager
- Git

## Set up

```powershell
git clone https://github.com/TopMarksDevelopment/vscode-package-managers.git
Set-Location vscode-package-managers
npm ci
npm run compile
```

Press `F5` and choose a launch profile to open an Extension Development Host with a debugger
attached:

| Profile                    | Loads                                           |
| -------------------------- | ----------------------------------------------- |
| Run NuGet Manager          | The shared container and the NuGet manager      |
| Run JavaScript Manager     | The shared container and the JavaScript manager |
| Run Composer Manager       | The shared container and the Composer manager   |
| Run Cargo Manager          | The shared container and the Cargo manager      |
| Run Go Manager             | The shared container and the Go manager         |
| Run Python Manager         | The shared container and the Python manager     |
| Run Maven Manager          | The shared container and the Maven manager      |
| Run Dart Manager           | The shared container and the Dart manager       |
| Run Package Manager Family | The container and every manager                 |

Each profile starts the Rollup watcher, so edits rebuild while the host is running (reload the host
window to pick them up). Breakpoints in the TypeScript sources bind through the source maps, in
extension-host code and, because the profiles set `debugWebviews`, in webview code too. The host
opens with your normal VS Code profile, and a manager loaded from source takes precedence over an
installed copy of the same extension. Every profile opens `sandbox/`, disposable sample projects for
each package manager that [sandbox/README.md](sandbox/README.md) describes and says how to reset;
never test writes against a production feed configuration.

If no window appears, restart VS Code first. A VS Code update that is downloaded but not yet applied
holds a lock that makes every new VS Code window wait about 30 seconds and then quit.

## Validate changes

```powershell
npm run check
npm test
npm run package
```

`npm run check` verifies formatting, TypeScript, ESLint, Markdown and unit tests. `npm test` runs
the VS Code integration suite for every extension. `npm run package` repeats the checks and writes
one VSIX per extension to `dist/`.

## Icons

Every extension shares one icon and differs only by the mark on the package's left face.
`npm run generate:icons` rewrites each extension's `icon.png` and `view-icon.svg` from
`scripts/generate-icons.mjs`; edit the script, not the generated files. A new manager adds one entry
there.

## Tests

- Put pure parser and state tests beside the existing `*.unit.test.ts` files in the extension they
  cover.
- Use immutable project samples under `extensions/nuget-package-manager/src/test/fixtures/` and copy
  them before write tests.
- Reserve Extension Host tests for activation, commands and VS Code API integration.
- Add a regression test for every bug fix.

## Workflows and dependencies

- Dependencies are installed with `npm ci --ignore-scripts` in every workflow, so no package runs
  code at install time. Run it the same way locally if you want the same guarantee. A tool that
  turns out to need an install script gets a step of its own, named, in the workflow that needs it.
- A workflow uses an action by its commit, with the version in a comment
  (`uses: owner/action@<40 hex digits> # v1.2.3`); a tag can be moved. Dependabot updates the commit
  and the comment together. `src/family/test/workflows.unit.test.ts` checks this, the permissions
  and which job may ask for an OIDC token.
- Secrets are scanned with gitleaks on every push to `main` and every pull request (a branch pushed
  without one is scanned when it reaches `main`), and by `publish.yml` before it packages
  ([What CI runs](docs/standards/testing.md#what-ci-runs-and-where)). A fake credential a test
  plants says so in its value (`PLANTED`, `S3CR3T`), which is what `.gitleaks.toml` allows in test
  folders; a new kind of fake gets the narrowest entry there that works, with its reason, and no
  rule is turned off. To scan before you push, run
  `gitleaks git --config .gitleaks.toml --redact --log-opts=origin/main..HEAD`.
- No Marketplace credential is stored anywhere. One job of `publish.yml`, behind the `marketplace`
  environment's approval, may ask GitHub for an OIDC token (`id-token: write`), and that job builds,
  tests and decides nothing: it publishes what the earlier job built and chose
  ([Releases](#releases)). No job of `publish.yml` restores a cache, as one that CI wrote could
  otherwise decide what is built or what publishes it.

## Releases

The Marketplace takes only `major.minor.patch`, so a pre-release is told apart by its minor version,
as VS Code recommends: **an odd minor is a pre-release** (`0.1.x`, `0.3.x`), published with
`vsce publish --pre-release`, and **an even minor is a release** (`0.2.x`).

Each extension is released on its own, to two registries: the Visual Studio Marketplace, for VS
Code, and [Open VSX](https://open-vsx.org/namespace/TopMarksDevelopment), for VSCodium, Cursor,
Gitpod, Eclipse Theia and the other editors that install from it. Before it builds anything,
`publish.yml` asks each registry which versions it already has (`scripts/release-plan.mjs`,
unauthenticated reads) and plans each on its own: it publishes to a registry only the extensions
whose version that registry lacks, each on the channel its own version names, the container first
when it is in the run. The run stops before anything is published when:

- either registry cannot be read;
- nothing is new to either registry: a release that publishes nothing is a mistake (a dispatch with
  publish off may have nothing new, and still builds and packages everything);
- a manager on the release channel would go out to a registry with no release of the container
  there, in the same run or already published. Each manager depends on the container by its ID
  alone, so VS Code would otherwise give a released manager a pre-release container, or none;
- an extension's version is lower than the highest a registry already has of it, on either channel:
  the registry would refuse it partway through, possibly after the container went out. The message
  names the extension, both versions and the registry;
- the run's `prerelease` box, which the GitHub release is published with, disagrees with what it
  publishes: tick it exactly when every extension it publishes, to either registry, is a
  pre-release, and not when any of them is a release;
- Open VSX has no namespace named exactly as the extensions' `publisher`, `TopMarksDevelopment`,
  case and all (see [Open VSX](#open-vsx) below);
- the run would publish to Open VSX an extension it has no version of at all. Open VSX trusts a
  workflow only for an extension it already has, so it would refuse the file after the Marketplace
  took it: publish a first version of a new extension there by hand (see [Open VSX](#open-vsx)).

### Publishing a release

A release is published by `publish.yml`, never by hand, so that
[release immutability](#release-immutability) can be on: a published release's files and tag can
never change, so the run attaches the VSIX files to a draft first and publishes the draft last.
GitHub starts no workflow when a draft release is created or edited, and a release that starts the
run once it is `published` is already too late to attach files to, so a release starts with a
dispatch on its tag:

1. Raise the versions and merge to `main` as usual, and wait for CI on `main`.
2. Tag the commit on `main` and push the tag: `git tag -a v0.2.0 -m v0.2.0 <commit>` and
   `git push origin v0.2.0`. The tag must have the shape `v1.2.3`, or `v1.2.3-rc.1`; a run on any
   other ref stops before it builds. GitHub's release form makes a new tag only when the release is
   published, which is too late for the run.
3. Optionally, under **Releases**, **Draft a new release**, choose the tag, write the notes from
   `.github/release-template.md` and **Save draft**. Do not **Publish release**. Without a draft,
   the run makes one with GitHub's generated notes; the notes and title can be edited after
   publishing.
4. Under **Actions**, **Publish**, **Run workflow**, choose the tag under **Use workflow from**,
   tick **publish**, tick **prerelease** exactly when everything the release publishes is a
   pre-release (the draft's own box is ignored: the run publishes the release with this one), and
   run it.
5. Approve the `marketplace` environment once the build has passed.

The run checks that it is on a tag before it builds anything, and builds, plans and publishes as
below. Only after both registries have everything does its last job, which can write to the
repository but holds no token for either registry, check that the tag still names the commit it
built, attach the files the release published to the tag's draft (or a new one), and publish the
draft with the run's `prerelease` flag. It stops, with the release left as it was, if a release of
the tag is already published or the tag has more than one draft. A dispatch with publish off builds
and plans from any branch or tag and publishes nothing, release included.

Only one publishing run goes at a time; one started during another waits for it, and plans then.
GitHub keeps only one waiting run, so a third publishing run cancels the one that was waiting: run
the cancelled one again (**Re-run all jobs**, as none of it ran). A dry run (a dispatch with publish
off) waits for nothing and cancels nothing.

The publishing job publishes exactly the files, channels and order the build decided, the
Marketplace first and then Open VSX, and the GitHub release lists the VSIX files the release
publishes, to either. Before it publishes anything, it checks every entry of the plan, and opens
every VSIX the build made (`scripts/check-vsix.mjs`): the publisher, name and version in the file's
`package.json` and `extension.vsixmanifest`, and its pre-release flag, must be what the commit's own
`package.json` says. vsce publishes whatever extension a file names inside, for the whole publisher,
so a mismatch anywhere stops the run with nothing published. Each VSIX is packaged as a pre-release
when its version is one, as `vsce publish --pre-release` requires; Open VSX reads the channel from
the same flag in the file, so ovsx is given none.

### If a run fails partway

Nothing needs undoing. Fix the cause, then use **Re-run failed jobs** on the run. The build is not
run again, so the run keeps its first plan: everything the release introduced, which the release's
pre-release flag was judged against and which the release lists when it is done. Because that plan
may be partly published, each registry then skips a file it already has (`--skip-duplicate`, for
vsce and ovsx alike) instead of refusing it, so what went out before is left as it is and the rest
goes out, the container first. If the build itself failed, nothing was published, and it plans again
from what each registry has; that plan is published as it is, with nothing skipped.

- **Only the latest release's run may be re-run so.** An older run's plan is what was missing then:
  re-run after a later release went out, it would send a registry a version lower than the one it
  now has.
- **The release stays a draft until the run succeeds.** A run that fails partway, in either registry
  or while attaching, leaves the release unpublished, and **Re-run failed jobs** finishes it,
  replacing any file the failed attempt attached. A file on the draft that the run does not publish
  stops it rather than being published or deleted: remove the file from the draft, then re-run. Do
  not publish the draft by hand in between: once published, its files can no longer be attached and
  the run stops.
- **If the draft was published by hand anyway,** the registries are not affected: what went out
  stays out, and a re-run's publishing job skips it. Only the GitHub release is wrong. Either leave
  it without its VSIX files (its notes can still be edited to say where to get them), or delete the
  release and its tag and release again under a new patch version: with release immutability on, a
  deleted release's tag can never be used again.
- **A re-run replays the run's inputs.** Its `prerelease` flag is the one the run was started with;
  editing the draft's box changes nothing.
- **A file is skipped by its version alone.** If a version was published by hand in between, the
  registry keeps that copy, and the release lists the run's file, which may not be byte for byte the
  one the registry serves.

**Re-run all jobs** plans again from scratch instead. After part of a release went out, that plan
holds only what is left, so it can refuse the run's `prerelease` flag or find nothing new, and the
release would list only what is left. Use it, or start a run by hand with publish on, only when
nothing went out.

The Marketplace limits how many **new** extensions can be published in any 12 hours. A first release
of several managers can hit it partway through, as rc1 did: NuGet and Python went out only on the
second attempt of the run. Wait for the window to pass, then **Re-run failed jobs**.

### Trusted Publishing

`publish.yml` publishes with Marketplace Trusted Publishing, so no token is stored: global Azure
DevOps personal access tokens are retired on 1 December 2026. For each file, `vsce publish --oidc`
(`@vscode/vsce` 4.1.1, as the lockfile pins it) asks GitHub for an OIDC token, which can be
exchanged only once, and exchanges it for a Marketplace credential that lasts 15 minutes. The
Marketplace accepts it only from the repository, workflow and environment its policy names.

**The owner sets this up once,** on the
[publisher's management page](https://marketplace.visualstudio.com/manage), for the publisher of the
extensions (`TopMarksDevelopment`): open **Trusted Publishing**, expand **Create**, fill in the
policy and select **Create**:

| Field            | Value                                                     |
| ---------------- | --------------------------------------------------------- |
| Policy name      | A description, such as `Publish workflow`                 |
| Repository owner | The GitHub organisation that owns the repository, exactly |
| Repository       | The repository's name, without the owner                  |
| Workflow         | `publish.yml`                                             |
| Environment      | `marketplace`                                             |

- **The policy names the repository.** A policy for a repository that is renamed or moved no longer
  matches.
- **For a private repository,** run Publish with publish on within 48 hours of creating the policy:
  the first successful exchange activates it for good. A public repository has no such limit.
- The `marketplace` environment keeps its required reviewers: the policy trusts any run of
  `publish.yml` in that environment, from any branch, so the approval is still the gate. A
  publishing run runs on its release tag, so under **Deployment branches and tags** choose
  **Selected branches and tags** and add one rule of type **Tag**, `v*`, and nothing else; turn off
  "allow administrators to bypass". If the repository ever has more than one maintainer, turn on
  **Prevent self-review** too. No `VSCE_PAT` secret is needed; delete one if it was made.
- **Release tags are the way into that environment,** so only the owner may make or move one: under
  **Settings**, **Rules**, **Rulesets**, a tag ruleset, **Active**, targeting `v*`, with **Restrict
  creations**, **Restrict updates** and **Restrict deletions** on, and only the repository admin
  role in its bypass list.
- **A tag can name any commit.** Before approving a release run, confirm that the commit the tag
  names is on `main`: the run's summary shows the commit, and `git branch -r --contains <commit>`
  lists `origin/main` for it.

**To release one manager,** say a NuGet fix: raise only the NuGet manager's patch version (`0.1.0`
to `0.1.1` keeps it a pre-release; `0.2.0` to `0.2.1` keeps it a release), and publish a release as
above with **prerelease** ticked for that channel. The other extensions are already on the
Marketplace at their versions, so they are left out. Moving a manager to the release channel for the
first time needs a released container: raise the container to an even minor in the same release if
it has none.

**To release everything together,** raise the version of every extension and publish one release. A
release that mixes channels (some managers on an even minor, some on an odd one) is not a
pre-release: leave **prerelease** unticked.

### Open VSX

`publish.yml` publishes to Open VSX with its
[trusted publishing](https://github.com/eclipse/openvsx/wiki/Trusted-Publishing), so no token is
stored here either. The same job that publishes to the Marketplace, in the same `marketplace`
environment and after the same approval, runs `ovsx publish --trusted-publishing` (`ovsx` 1.4.0, as
the lockfile pins it). For each extension, ovsx asks GitHub for an OIDC token and exchanges it for
an Open VSX token that can publish only that extension, for a few minutes. Open VSX accepts it only
from the repository, workflow and environment registered for that extension. The token acts as the
person who registered the trusted publisher, and Open VSX shows them as its publisher.

- **Never set `OVSX_PAT`**, or any other `OVSX_` variable that steers ovsx (`OVSX_ID_TOKEN`,
  `OVSX_REGISTRY_URL`, `OVSX_OIDC_AUDIENCE`, `OVSX_USERNAME`, `OVSX_PASSWORD`), in the repository,
  the environment or the workflow: ovsx uses a token in place of trusted publishing whenever it has
  one. The publishing step stops if one is set, and gives ovsx the registry and the token's audience
  itself, so the registry cannot choose an audience the Marketplace would accept.
- **The registrations belong to the person who made them.** If they stop being an owner of the
  namespace, Open VSX deletes their registrations and publishing stops until another owner registers
  each extension again.
- **An extension needs an active version.** If every version of an extension on Open VSX is
  deactivated or deleted, its trusted publisher stops matching until a version is active again.
- **The `publisher` must match the namespace's case exactly.** Open VSX finds a namespace whatever
  its case, but trusted publishing compares the two case-sensitively
  ([openvsx#2279](https://github.com/eclipse-openvsx/openvsx/issues/2279)). Every `package.json`
  says `TopMarksDevelopment`, a unit test keeps it so, and the plan checks the namespace's name.
- **An extension can have one trusted publisher,** and the registration is not tied to a branch or
  tag: the `marketplace` environment's reviewers are what restrict it, as for the Marketplace.

**The owner sets this up once,** before the first release that publishes to Open VSX. Open VSX
registers a trusted publisher only for an extension it already has, so the first version of each is
published by hand, with a token that is deleted straight after:

1. Sign in at [open-vsx.org](https://open-vsx.org) with the GitHub account that will own the
   namespace, and sign the Eclipse Foundation Open VSX Publisher Agreement when it asks (it needs an
   Eclipse Foundation account with the same GitHub username).
2. The `TopMarksDevelopment` namespace exists, unverified. Make sure that account is one of its
   owners, and [claim ownership](https://github.com/EclipseFdn/open-vsx.org/issues/new/choose) to
   have it verified if it is not, or if it should show as verified. Eclipse Foundation staff handle
   the claim by hand, so allow some days for it.
3. Under **Settings**, **Access Tokens**, create a token with a short description, such as
   `first publish`, and copy it.
4. On your own machine, get the VSIX files of the versions on the Marketplace now: those attached to
   the latest GitHub release, or `npm ci` and `npm run package` at the commit it names. In one
   shell, read the token into `OVSX_PAT` without it reaching the shell's history, publish the
   container first, then each manager, and close the shell:

   ```sh
   read -rs OVSX_PAT && export OVSX_PAT
   npx ovsx publish dist/top-marks-package-managers-<version>.vsix
   npx ovsx publish dist/top-marks-<manager>-package-manager-<version>.vsix
   ```

   A pre-release VSIX goes out as a pre-release: Open VSX reads the channel from the file.

5. Delete the token under **Access Tokens**.
6. Under **Settings**, **Trusted Publishers**, pick the namespace and, for each of the nine
   extensions, add a **GitHub Actions** publisher:

   | Field                     | Value                     |
   | ------------------------- | ------------------------- |
   | Organization or User name | `TopMarksDevelopment`     |
   | Repository name           | `vscode-package-managers` |
   | Workflow filename         | `publish.yml`             |
   | Environment name          | `marketplace`             |

   The repository is public, so no registration code is shown or needed. Open VSX matches the
   registration on the repository's and owner's numeric IDs and the workflow's path, so it stops
   working if the repository is renamed, moved, or deleted and made again: register it again then.

Until this is done, a release run stops before anything is published, as Open VSX has no version of
the extensions; once it is, **Re-run failed jobs**, which plans again because the build failed. If
step 6 is missing for an extension, the run publishes to the Marketplace and then fails on Open VSX:
register it, then **Re-run failed jobs**.

**A new extension,** such as a tenth manager, needs the same first publish by hand and its own
trusted publisher before the release that brings it: package its first version, publish it to Open
VSX with steps 3 to 6, and the release publishes it to the Marketplace and leaves Open VSX's copy as
it is.

### Release immutability

With release immutability on, a published release's files and tag can no longer be changed or moved,
and a deleted release's tag cannot be used again; the title and notes stay editable. It applies only
to releases published after it is turned on. `publish.yml` attaches every file before it publishes a
release, so it works with immutability on.

**The owner turns it on once,** after the first release published by the draft flow has gone
through: the repository's **Settings**, **General**, the **Releases** section, **Enable release
immutability**. A release published by hand from then on cannot get its files: publish only through
the workflow.

## Pull requests

Create a short-lived branch from current `main`, follow Conventional Commits, and complete the pull
request template. Before merge, update the branch with current `main` and rerun all required checks.
Pull requests are squash-merged; the title must therefore be a valid Conventional Commit subject.

Do not include Marketplace tokens, feed passwords, private `NuGet.Config` or `.npmrc` files or
credentials in issues, tests, logs or commits. See [SECURITY.md](SECURITY.md) for private
vulnerability reporting.
