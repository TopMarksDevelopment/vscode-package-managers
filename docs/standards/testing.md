# Testing

## Stack

The project uses Mocha for tests, Node's strict assertion API for assertions, and
`@vscode/test-electron` with `@vscode/test-cli` for tests that require a real VS Code Extension
Host. TypeScript test sources are compiled separately from the production Rollup bundle.

Use the cheapest layer that proves the behavior:

- Unit tests for project XML parsing and editing, central package management, NuGet source
  resolution, version comparison, feed clients, message validation and view-model construction. Feed
  tests use the scripted `FakeHttpClient` and never contact a real feed. Project edits and
  operations run against the in-memory `MemoryFileSystem`, which yields between reads and writes so
  concurrency tests observe real interleaving.
- Webview rendering tests (`webview.unit.test.ts`) run the webview app in `jsdom`: they post host
  messages, click the rendered controls and assert the intent messages sent back.
- Integration tests for activation, command registration, workspace APIs and contributed view
  wiring, including webview messages driven through the real provider.
- Manual Extension Development Host checks for visual layout, drag-and-drop view placement, keyboard
  navigation and theme/high-contrast behavior, against the sample projects in
  [`sandbox/`](../../sandbox/README.md).

## Fixtures

Keep minimal, immutable fixtures under `extensions/nuget-package-manager/src/test/fixtures/`.
Include focused cases for multiple project files, multiple `ItemGroup` elements, conditional
references, central package management and more than one `NuGet.Config` scope. Copy a fixture to a
temporary directory before any write test. Never read or modify a developer's real project or
package-source configuration.

`central-package-management` covers nested `Directory.Packages.props` files, a parent import, global
references, conditional and property-driven versions, `VersionOverride` and a project that opts out.
Unit tests load it into `MemoryFileSystem`, so writes never touch the fixture.

An in-memory workspace keys its files by POSIX path (`/ws/app/.cargo/config.toml`), but code that
builds paths with the host's `path` module asks for `E:\ws\app\.cargo\config.toml` on Windows, so no
fixture is ever found. Linux and macOS cannot show this, which is why CI runs the unit suite on
Windows too. Keep the code on the host's rules and close the difference at the fixture's edge with
`posixPath` (`extensions/cargo-package-manager/src/test/support/files.ts`): the in-memory stub
applies it to every path it is asked for, and a test that answers `readText` itself applies it to
`location`.

The integration suite attaches a disposable copy of `integration-workspace` to its test workspace.
Its local-folder sources, including the hierarchical feed under `packages/`, exercise the real
`dotnet nuget` commands and package operations without network access or writes to inherited user
and machine configuration.

## Running tests

After `npm ci`, use the scripts in `package.json`:

```powershell
npm run check
npm test
```

`npm run check` runs formatting verification, linting, type checking, a compile of the Extension
Host tests and unit tests. `npm test` adds the VS Code integration suite.

### What CI runs, and where

`ci.yml` runs the cheapest job that decides most things first, and the slower systems only after it
has passed:

- **Linux runs first, every time.** It runs `npm run check` and `npm test`, then the Composer suites
  against each Composer in `scripts/composer-versions.json` (`npm run test:composer`; see
  [the Composer design](../architecture/composer-manager.md#sources)). On a push to `main` it also
  packages the extensions. Packaging must pass before a release; `publish.yml` packages its own
  build again. Linux also works out whether anything other than documentation changed. Documentation
  here means Markdown, `docs/`, `ai/`, the issue templates and the licence.
- **Linux runs the Extension Host suite twice: on the latest VS Code and on the oldest supported
  one.** The second run is a step of the same job, so it is not a check of its own. The version is
  the lowest `engines.vscode` of the extensions, printed by `scripts/vscode-floor.mjs` and passed to
  `vscode-test` as `--code-version`; raising the floor in the manifests moves the run with it.
  Windows and macOS run the latest only.
- **Linux runs the Dart manager's real-Dart tests; Windows and macOS do not.** The Linux job
  installs Dart 3.14.1 as a step (`scripts/install-dart.sh`: Dart's own archive, pinned by version
  and checked by SHA-256, like gitleaks; Flutter is not installed, as the tests use a stand-in
  Flutter root) and sets `REQUIRE_DART=1` on `npm run check`, so a broken install fails those tests
  instead of skipping them, as `REQUIRE_COMPOSER=1` does for Composer. Windows and macOS install no
  Dart, so their real-Dart tests keep skipping. Without the variable (a developer's machine) they
  skip when `dart` is not on the `PATH`.
- **Windows runs the unit suite, `npm test` and the Composer suites on the oldest tested Composer in
  one job.** It starts only after Linux has passed, and only when something other than documentation
  changed. It is kept on every run that changes code because Windows has caught path and process
  bugs that Linux could not show (see [Fixtures](#fixtures)).
- **macOS runs `npm test` on every push to `main` that changes code,** and when a dispatch sets
  `macos`. A pull request does not run it. The condition is in `ci.yml`.
- **Linux scans for secrets first.** Before anything else it runs
  [gitleaks](https://github.com/gitleaks/gitleaks) over every commit the push or pull request adds,
  so a secret added and then removed in the same push is still caught; with no base to start from (a
  new branch, a dispatch on `main`) it scans the whole history. `publish.yml` scans the tree it
  packages, before it builds. gitleaks is run as a binary, pinned and checked by SHA-256 in
  `scripts/install-gitleaks.sh`, because its action needs a licence key for an organisation's
  repositories; it is a step of the Linux job rather than a job of its own. Findings are redacted in
  the log. Every default rule is on; the fake credentials the tests plant are allowed by one entry
  in `.gitleaks.toml`, which says why; there is no file of fingerprints. A finding that is a real
  secret is revoked, not allowed.
- **Linux installs uv and Poetry by hash.** The Python manager's real-tool tests run uv 0.11.32 and
  Poetry 2.4.3, installed by `scripts/install-python-tools.sh` into environments of their own from
  `scripts/python-tools/`, where each, and everything Poetry needs, is pinned by version and SHA-256
  and installed from wheels alone (`--require-hashes --only-binary :all:`). Each file's header says
  how to regenerate it for a new version.
- **One check, "All checks passed", stands for the whole run.** It needs every other job and runs
  whatever they did (`if: always()`), because a ruleset counts a skipped check as passed. It fails
  unless Linux succeeded, Windows succeeded or was skipped because only documentation changed, and
  macOS succeeded or was skipped; a failed or cancelled job fails it. This is the check the branch
  ruleset requires, so a new job is required by adding it to that job's `needs`, and renaming the
  check means changing the ruleset in the same breath.
- **Every job has `timeout-minutes`**, so a hung job cannot run for the default six hours.
  `src/family/test/workflows.unit.test.ts` checks this, that both secret scans are there, and that
  the Dart pin, its checksum and `REQUIRE_DART` stay, that uv and Poetry are installed only by hash,
  and that "All checks passed" needs every job and passes only on the results above.

Splitting the runs by package manager was measured and not done. Most changes touch `src/family/` or
root files, so they would run everything anyway, and a Windows run that skipped other managers would
save about one cent. Revisit it if most runs come to touch a single manager.

## What to prioritise

Prioritise behavior that can corrupt project files, select the wrong feed, leak credentials or
report an incorrect package action. Every bug fix gets a regression test at the lowest useful layer.
Assert observable results rather than private implementation details, and keep network calls behind
fakes so the default suite is deterministic and does not depend on NuGet availability.

The webview tests of every manager share one check on tooltips, `assertDisabledTitlesShown`
(`src/family/test/support/disabledTitles.ts`): a disabled button may have a title only if the view
also says it in text. A manager's test draws it untrusted, busy and blocked, on every tab and with a
package open, so a disabled control is covered once one of those fixtures draws it. The rule is in
[Tooltips](../architecture/package-manager-family.md#tooltips).

## Contrast and layout audit

The webviews take every colour from the active VS Code theme, so a ratio can only be measured in a
running VS Code. `npm run audit:contrast` (after `npm run compile`) opens VS Code once per theme and
manager, renders the built bundle at a sidebar's width from fixtures in
`scripts/contrast/fixtures/`, and reads back what the browser resolved for every piece of text, icon
and control. Node then composites any transparency over its real background and judges each pair
against WCAG 2.2: 4.5:1 (AAA 7:1) for text, 3:1 for large text and for the edges of controls and
graphics. The arithmetic is `src/family/test/support/wcag.ts`, with its own unit tests; the audit
itself needs a display, so it is not part of `npm run check`. It also reports the height of each
fixed region, and which colour rules of `media/main.css` no scenario drew. Add a scenario to a
fixture when a view gains a state (a panel that is closed when the page loads, such as the
advisories or the Update all note, needs a step that opens it, or nothing in it is measured). By
default it runs every manager in all eight built-in themes: Dark 2026, Light 2026, Dark Modern,
Light Modern, Dark+, Light+ and both high-contrast themes. Pass
`--managers composer --themes "Dark+,Light+"` to narrow a run, or `--from <folder>` to report on
data collected earlier.

**The bar is no element under AA in any theme.** A run reports each theme's count, and every one
should read 0; a page that threw is reported too, because what follows a throw is measured wrongly.
Cells marked AA are text under the enhanced level (7:1), which is not required: Light+'s own text
colour is 5.6:1 on its sidebar, so it cannot be reached there. A colour the browser computes with
`color-mix()` comes back as `color(srgb …)`, which the arithmetic reads. A theme from the
Marketplace is not audited: the colours are the theme's, with the edge of a field drawn from its
text colour.

**Every colour rule is drawn, or has a reason it cannot be.** The report lists the rules of the
stylesheet that no scenario drew. Each is either drawn by adding a scenario to the fixture, or named
in the fixture's `notDrawn` with the reason (a rule only one manager uses, such as the verified
owner mark of NuGet). A rule with neither, or a reason that no longer applies, makes the run exit
with 1, as does anything under AA; a unit test keeps each reason tied to a rule that is still in the
stylesheet.

**Hover is measured by copying the rule, not by a pointer.** A page cannot set `:hover`, so the page
script copies each `:hover` rule of the stylesheet with a class where the pseudo-class was, straight
after the original so the cascade keeps its order. After every scenario it puts that class on one
element of each look that such a rule styles and on its ancestors (a hovered button hovers its row),
measures the row or source it is in, and takes the class off again. The result appears as
"_scenario_, pointer over _element_". What this does not see: a rule written another way (a `:hover`
nested in an at-rule is not copied; there is none today), anything the browser or VS Code draws
itself, such as the list of a native select, and the real event order of a pointer. There is no
`:active` rule in the stylesheet, so there is no pressed look to measure; the open state of a
disclosure button is `aria-expanded`, which a scenario sets by clicking it. Keyboard focus is one
outline for every control, measured against the page on its own (a filled button's stands off it, so
the page is what it sits on).

**Motion is checked against reduced motion.** A scenario can set the class VS Code puts on the body
when the user asks for less motion (`{ reduceMotion: true }`); the report then lists every element
whose `animation-name` is not `none`, and a run in which any remain exits with 1. The busy state of
each fixture is probed both ways, so the spinner is seen moving in one and still in the other.
