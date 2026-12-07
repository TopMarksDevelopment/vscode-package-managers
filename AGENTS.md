# AGENTS.md

Canonical instructions for anyone — human or AI — working in this repository. `CLAUDE.md` and
`.github/copilot-instructions.md` are thin pointers back here; edit **this** file, not those.

## What this is

Top Marks Package Managers is a suite of focused VS Code extensions for discovering and managing
dependencies in one or more projects of a workspace: a NuGet manager, a JavaScript manager (npm,
pnpm, Yarn and Bun), a Composer manager, a Cargo manager, a Go manager, a Python manager (uv, Poetry
and requirements files), a Maven manager (reading `pom.xml`), a Dart manager (pub, for Dart and
Flutter) and a container extension that gives them one shared Activity Bar home. Each manager is an
independent extension that owns its own domain model; the repository root is a private workspace
that builds, tests and packages them together. Repository and contributor guidance lives under
`docs/`. How the suite is meant to grow is in
[docs/architecture/package-manager-family.md](docs/architecture/package-manager-family.md).

## Where things are

| What                                 | Where                                                                                           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| NuGet manager                        | `extensions/nuget-package-manager/`                                                             |
| JavaScript manager                   | `extensions/javascript-package-manager/`                                                        |
| Composer manager                     | `extensions/composer-package-manager/`                                                          |
| Cargo manager                        | `extensions/cargo-package-manager/`                                                             |
| Go manager                           | `extensions/go-package-manager/`                                                                |
| Python manager                       | `extensions/python-package-manager/`                                                            |
| Maven manager                        | `extensions/maven-package-manager/`                                                             |
| Dart manager                         | `extensions/dart-package-manager/`                                                              |
| Shared Activity Bar container        | `extensions/package-manager-container/`                                                         |
| Code shared by every manager         | `src/family/`                                                                                   |
| AI-facing skills/instructions/memory | `ai/` — see [ai/README.md](ai/README.md)                                                        |
| Human + agent docs                   | `docs/` — see the docs index below                                                              |
| Build, icon, package and clean tools | `scripts/`                                                                                      |
| Sample projects for manual testing   | `sandbox/` — see [sandbox/README.md](sandbox/README.md)                                         |
| Documentation screenshots            | `scripts/screenshots/` — see [docs conventions](docs/standards/docs-conventions.md#screenshots) |

Every extension folder is self-contained: its `package.json` and `README.md`, `src/extension/` for
extension-host code, `src/webview/` for webview code, `src/shared/` for types and pure logic that
both sides use, `src/test/` for tests and fixtures, and its icons. Build output (`out/`, `media/`)
is ignored by git.

## Code conventions

- **Comments explain why, not what.** Prefer clear names and small functions; comment only
  non-obvious constraints, invariants and workarounds.
- **Formatting is owned by Prettier.** Run the repository format check instead of hand-formatting
  against its output.
- **TypeScript is strict and bundled with Rollup.** See `package.json` for the authoritative build,
  lint, format and test commands.
- **Keep the extension host and webview separated.** The webview receives validated, serializable
  data through typed messages; filesystem, process, settings and secret-storage access stay in the
  extension host.
- **Keep NuGet logic independent of VS Code UI.** Project parsing, source resolution and version
  comparison should remain pure where practical so they can be tested without launching an Extension
  Development Host.
- **Never commit secrets.** Package-feed credentials, API keys, publisher tokens and generated
  credential files belong in VS Code SecretStorage, environment variables or the relevant local
  credential provider. Commit only redacted examples and document the required variable names.

## Git conventions

- **Branches:** `type/scope-description`, kebab-case — `feat/`, `fix/`, `refactor/`, `chore/`,
  `test/`, `docs/`, `perf/`.
- **Commits:** Conventional Commits — `type(scope): imperative subject`, e.g.
  `feat(sources): discover feeds from NuGet.Config`.
- **PRs:** squash-merge to `main`. Use `.github/pull_request_template.md`. Full detail:
  [docs/standards/git.md](docs/standards/git.md).
- **Hand off on local checks.** Run `npm run check` and `npm test` before hand-off; CI repeats them
  on Linux and adds Windows and macOS. Full rule:
  [docs/standards/git.md](docs/standards/git.md#hand-off).

## Testing

Use unit tests for project parsing, source resolution, package-state calculation and message
validation. Use VS Code integration tests only for extension activation, contributed commands and
view wiring. Every behavior change ships with focused tests; run lint, type checking, unit tests and
the extension integration suite before hand-off. See
[docs/standards/testing.md](docs/standards/testing.md).

## Docs index

| Folder                                        | Purpose                                                         |
| --------------------------------------------- | --------------------------------------------------------------- |
| `README.md`                                   | The suite: what each extension is and where to start            |
| `extensions/*/README.md`                      | Installation, features and first use of one extension           |
| `CONTRIBUTING.md`                             | Local setup and contribution workflow                           |
| `docs/getting-started.md`                     | Installation and troubleshooting                                |
| `docs/architecture/`                          | Architecture decisions and per-manager design                   |
| `docs/architecture/nuget-manager.md`          | NuGet manager design                                            |
| `docs/architecture/package-manager-family.md` | Package-manager family decisions and transition                 |
| `docs/architecture/javascript-manager.md`     | JavaScript manager design and its limits                        |
| `docs/architecture/composer-manager.md`       | Composer manager design, phases and its limits                  |
| `docs/architecture/cargo-manager.md`          | Cargo manager design, phases (all 4 built), limits              |
| `docs/architecture/go-manager.md`             | Go manager design, phases (all 4 built), limits                 |
| `docs/architecture/python-manager.md`         | Python manager design, phases (all 4 built), limits             |
| `docs/architecture/dart-manager.md`           | Dart manager design, phases (all 4 built), decisions            |
| `docs/architecture/maven-manager.md`          | Maven manager design, phases (all 4 built), limits              |
| `docs/architecture/security-review.md`        | The security review before the first release: scope and results |
| `docs/nuget-sources.md`                       | Source hierarchy, changes and authentication                    |
| `docs/standards/`                             | Git, code style, testing and documentation conventions          |

## Engineering principles

Git/DevOps, SOLID, risk-based testing and quality assurance, DRY and KISS, applied concretely to
this repo (not textbook definitions), including how each applies to documentation, not just code:
[ai/instructions/engineering-principles.md](ai/instructions/engineering-principles.md). **Standing
instruction, effective from the first message of every session:** call out when a request, an
existing pattern, or something the user proposes goes against one of these — say so plainly rather
than complying silently, and give a real recommendation rather than a neutral tradeoff list when
asked for an opinion.

## AI-specific context

See [ai/README.md](ai/README.md) for skills, task instructions, and shared agent memory. Memory
files never contain secrets — see the note in that folder.
