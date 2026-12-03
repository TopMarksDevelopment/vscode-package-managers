# Documentation conventions

## Sources of truth

- The root `README.md` introduces the suite and links to each extension. Each extension's own
  `README.md` is for its users: purpose, features, installation, configuration and common workflows.
  It is also that extension's Marketplace page, so link to other files by relative path and let the
  packaging step make them absolute.
- `CONTRIBUTING.md` is for contributors: prerequisites, local setup, validation commands, pull
  requests and release boundaries.
- `SECURITY.md` covers supported versions and private vulnerability reporting. It must not invite
  reporters to disclose vulnerabilities in a public issue.
- Each extension's `CHANGELOG.md` records its user-visible released changes. Follow Keep a Changelog
  headings and link each release to its GitHub comparison.
- `docs/architecture/` explains durable design decisions and component boundaries. Keep it current;
  git history records superseded designs.
- `docs/standards/` contains repository policy. Do not duplicate these rules in tool-specific
  instruction files.

## GitHub collaboration

Use Issues for actionable bugs, feature requests and scoped work. Use Discussions for questions,
proposals and ideas that are not ready to become work. Pull requests explain why a change is needed,
summarize its behavior, and provide reproducible verification. Link instead of copying the same
decision into an issue, discussion, pull request and repository document.

Close or update an issue when its accepted behavior changes. Architecture and user documentation
must be updated in the same pull request as the behavior they describe; an issue comment is not a
substitute for durable docs.

## Writing style

- Use concise British English and sentence-case headings.
- Address the reader directly and use active voice.
- Introduce an acronym on first use unless it is part of a product name.
- Use fenced blocks with a language identifier for commands and code.
- Link to stable headings or repository-relative files rather than line numbers, generated artifacts
  or local absolute paths.
- Add alternative text to meaningful images. Decorative images use empty alternative text.
- Mark experimental behavior explicitly and state the supported VS Code and .NET project formats
  where relevant.

## General rules

- Write for the reader who wasn't in the room. Don't assume familiarity with a conversation or a
  prior session — name files, commands and decisions explicitly.
- Prefer rewriting a doc in place over letting it accumulate contradictory layers. The exception is
  anything explicitly designated append-only (working-memory/session logs) — there, the history is
  the point.
- Link liberally between docs rather than restating context. A doc that needs background from
  another one should link to it, not copy it.
