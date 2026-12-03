# Code style

Formatting is owned by tooling, not by hand — don't hand-format against these tools' output, run
them.

## Comments

Comments explain **why**, not **what** — well-named identifiers already say what the code does; a
comment earns its place by carrying information the code itself can't, such as a non-obvious
constraint, an invariant, or the reason a workaround exists. Default to no comment; add one only
when its absence would leave a future reader confused. This applies across every language in the
repo, not just C#.

- **Don't narrate a fix at the point of the diff.** A multi-line block explaining what was broken,
  why, and how it was resolved belongs in the commit or pull-request description, not in the code
  next to it. Git history carries the change narrative; comments carry durable constraints.
- **Don't reference the current task, plan round, issue number, or PR** in a comment
  (`// fixes #482`, `// implementation round 20`) — that context lives in git history and goes stale
  as the code moves on. `git blame` / `git log` is the authoritative record of _why_ a line changed;
  a comment doesn't need to restate it.
- **A short why-comment still earns its place** when a line would otherwise look deletable or wrong
  to the next person who touches it — e.g. an override that exists only to route around a specific
  library default, or a value that looks arbitrary but is load-bearing. Keep it to the invariant
  itself, one or two lines — not the story of how it was found or fixed.
- **TSDoc describes public contracts.** Use it where an exported API's parameters, return value,
  side effects or invariants are not clear from its types and name. Do not use TSDoc as a change
  log.
- **Wrong comments are worse than no comments.** Fewer, accurate comments beat frequent ones that
  drift out of sync with the code they sit next to.

## TypeScript, JavaScript and CSS

- **TypeScript is strict.** Avoid `any`; prefer `unknown` at trust boundaries and narrow it with
  explicit validation. Do not suppress a compiler or linter diagnostic without documenting the
  underlying reason.
- **Prettier owns formatting.** Its repository configuration applies to TypeScript, JavaScript,
  JSON, CSS and Markdown. Use `npm run format` to write changes and `npm run format:check` to verify
  them.
- **ESLint owns static code quality.** `npm run lint` must pass without warnings. Rules that
  conflict with project needs are changed centrally in `eslint.config.mjs`, not disabled repeatedly
  inline.
- **Use ESM syntax in source.** Keep imports explicit and let Rollup own the CommonJS bundle
  required by the VS Code extension host.
- **Keep modules cohesive.** Separate VS Code adapters, NuGet/project logic, webview rendering and
  shared message contracts. Prefer pure functions for XML-to-model conversion, source precedence and
  version-state calculation.
- **Model messages as discriminated unions.** Validate all messages received from a webview before
  acting on them. Shared message types describe the protocol but do not replace runtime validation.
- **Treat project and feed data as untrusted.** Parse XML with a maintained parser, preserve
  unrelated project-file content, escape values rendered in HTML and never build shell commands
  through string concatenation.
- **Use VS Code theme tokens and codicons.** The webview should inherit the current theme, keyboard
  behavior and accessibility expectations instead of imitating a separate design system.
- **Prefer CSS classes over inline styles.** Keep webview scripts free of inline code so a
  restrictive content security policy can be enforced with per-render nonces.

## VS Code extension boundaries

- Register commands, providers and event listeners through `ExtensionContext.subscriptions` so they
  are disposed on deactivation.
- Keep activation lightweight. Discover projects and fetch package metadata lazily when the view
  becomes visible or the user requests a refresh.
- Use `workspace.fs` and VS Code workspace APIs where practical. When a Node API is required, handle
  multi-root workspaces and remote URI schemes explicitly rather than assuming a single local
  folder.
- Store credentials only with `ExtensionContext.secrets`. Settings may hold non-sensitive source
  names and URLs, but never passwords or access tokens.
- Use VS Code's supported commands and contribution points. Do not depend on undocumented commands
  to move views or manipulate workbench layout.

## Secrets

Never commit Marketplace personal access tokens, package-feed credentials, private NuGet
configuration files, `.env` files or generated authentication artifacts. CI secrets belong in GitHub
Actions secrets or protected environments. Tests use obvious dummy values and must not read a
developer's real NuGet credentials. If a secret is exposed, revoke it immediately, remove it from
git history where necessary and document only the remediation, never the value.
