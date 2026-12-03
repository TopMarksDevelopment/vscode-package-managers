# Git conventions

## Branches

`type/scope-description`, kebab-case, off `main`:

| Type        | Use for                                          |
| ----------- | ------------------------------------------------ |
| `feat/`     | New functionality                                |
| `fix/`      | Bug fixes                                        |
| `refactor/` | Restructuring with no behaviour change           |
| `chore/`    | Tooling, config, dependencies, repo housekeeping |
| `test/`     | Test-only changes                                |
| `docs/`     | Documentation-only changes                       |
| `perf/`     | Performance work with no functional change       |

Keep branches short-lived and scoped to one independently reviewable change. Start from the latest
`main`; do not create long-lived integration branches.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/):

```text
type(scope): imperative subject

Optional body — the *why*, not a restatement of the diff.
```

Example: `feat(projects): support multiple ItemGroup elements`.

Scope is usually the extension area touched (`projects`, `sources`, `view`, `release`) — omit it
when the change is genuinely repository-wide (`chore: update development dependencies`).

Keep the `Co-Authored-By` trailer on commits made with AI assistance.

## Pull requests

Squash-merge to `main`. The pull-request title becomes the squash commit, so it must be a valid
Conventional Commit subject. Use `.github/pull_request_template.md` to record context, changes,
verification, security impact, risk and rollback.

A pull request must be up to date with `main` before merge. Sync `main` into the feature branch,
resolve conflicts there, and rerun the complete required check suite. Required branch protection
should enforce this rule and prevent direct pushes to `main`. Do not merge a change whose checks
only passed before the branch was updated.

Prefer small, incremental pull requests that can be understood, tested and reverted independently.
Do not split work so narrowly that an intermediate commit or pull request leaves `main` broken, and
do not hide dependent changes across multiple pull requests without linking and ordering them
explicitly.

## Hand-off

Agents leave completed changes uncommitted for human review unless explicitly asked to commit.
Report the files changed and exact validation performed. Before switching branches, merging or
deleting a branch, check `git status` and preserve any existing work. Commits made with AI
assistance retain the appropriate `Co-Authored-By` trailer.

The bar for hand-off is `npm run check` and `npm test`, run locally. CI then runs on the pull
request ([What CI runs](testing.md#what-ci-runs-and-where)). Dispatch `ci.yml` by hand only for a
branch that has no pull request, and set `macos` only when the change needs macOS.
