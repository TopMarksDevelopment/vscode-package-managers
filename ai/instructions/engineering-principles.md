# Engineering principles — house rules

Git/DevOps, SOLID, risk-based testing and quality assurance, DRY and KISS, applied concretely to
this repo — not textbook definitions. For the mechanics (how Prettier and ESLint are configured, the
exact branch rules and the test fixture pattern), see `docs/standards/{git,code-style,testing}.md` —
this file is the judgment layer above those: _when_ and _why_, and how the same principle applies to
the documentation in `docs/` and `ai/`, not just to code.

## Standing instruction: call out deviations

**Whenever a request, an existing pattern, or something the user proposes conflicts with a principle
below, say so explicitly and give a real recommendation** — don't comply silently, and don't answer
"what do you think?" with a neutral list of tradeoffs when a straight opinion is asked for. This is
a standing behavior, active from the first message of every session — not something that only kicks
in once a skill is invoked or a plan is being worked. See `ai/memories/engineering-principles.md`.

## Git & DevOps

- **Prefer trunk-based development** — small, short-lived branches merged to `main` frequently —
  over long-lived feature branches. Mechanics: `docs/standards/git.md`.
- **Review continuously, not in one deferred batch.** The longer code sits unreviewed on a branch,
  the more expensive both the review and any rework become, and the more `main` has drifted
  underneath it by the time it lands.
- **Deploy is a separate, deliberate step from merge** (a manually approved GitHub Actions release
  that publishes the VSIX to the Visual Studio Marketplace and Open VSX) — merging to `main` is safe
  to do more often than shipping is; don't let release caution delay reviewed changes.
- **Make authorship traceable.** Conventional Commit subjects explain the change, bodies explain
  non-obvious reasons, and commits created with AI assistance include the appropriate
  `Co-Authored-By` trailer.

## SOLID

Use SOLID as pressure toward understandable boundaries, not as a reason to create an interface for
every function.

- **Single Responsibility** — project discovery, MSBuild XML editing, NuGet source resolution,
  package metadata retrieval and webview rendering change for different reasons. Keep those
  responsibilities in separate modules.
- **Open/Closed** — represent package sources and project edits through stable domain contracts so a
  new NuGet-compatible source does not require a fork of the entire view or parser.
- **Liskov / Interface Segregation** — source capabilities are explicit. A local folder source must
  not fake remote search or authentication behavior merely to satisfy an oversized interface.
- **Dependency Inversion** — pure package-management logic depends on small ports for workspace
  files, commands and HTTP. VS Code and Node adapters implement those ports at the edge.
- **Docs follow the same rule** — user guidance, contributor setup, security policy and architecture
  each have a distinct audience and reason to change.

## Testing and quality assurance

This repository does not require strict test-driven development. It requires tests to ship with
behavior in the same pull request and verification criteria to be clear before implementation. Write
tests first where doing so clarifies parsing, source precedence or state transitions; for view
wiring, a focused implementation followed immediately by an integration test may be clearer.

Coverage is a diagnostic, not the target. Prioritise branches where a defect could corrupt a
project, expose a secret or offer the wrong install/update action. Combine automated checks with
manual accessibility and theme checks for the webview, and record exactly what was verified in the
pull request.

## DRY

- **Don't duplicate logic** — project parsing, NuGet source precedence, package version rules and
  webview message validation each have one owner. Share domain results with the UI instead of
  recalculating them in scripts.
- **Don't duplicate decisions.** The same design decision restated in two places is DRY violated
  even when no code is copy-pasted — it just drifts silently instead of erroring at compile time.
- **Docs have one owner per decision.** Link an issue or pull request to a durable architecture
  section rather than copying the same explanation across several files.

## KISS

- **Don't build for hypothetical scale.** Matches this repo's existing "don't add abstractions
  beyond what the task requires" rule — a real, repo-wide convention already, not a new one.
- **Don't introduce tooling ahead of the pain that justifies it.** The extension already has npm
  scripts, GitHub Issues and Discussions; add a new tool only when those no longer solve a
  demonstrated problem.
- **Prefer supported VS Code behavior.** A focus command plus VS Code's built-in draggable views is
  simpler and more robust than undocumented commands that attempt to move a view programmatically.
- **Keep documentation proportional.** Record durable architecture and user behavior in the
  repository; keep transient implementation coordination in issues and pull requests.
