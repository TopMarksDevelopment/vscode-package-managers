# Security review

Before the first release, the whole family had a security review separate from the work that wrote
the code, carried out with AI assistance. This page says what it covered and where its results are
documented. The full record (each finding, its evidence, the fix and the checks of the fix) is kept
in the project's private archive.

## The threat it assumed

The repository is the attacker. A user opens or clones a hostile repository, may trust it, and
clicks what the view offers. Every registry, feed and proxy the repository can name may answer with
hostile metadata, redirects, sizes or timing. The extension host, the user's own settings and the
tools the user installed are trusted. [SECURITY.md](../../SECURITY.md#trust-boundaries) sets this
out as a table.

## What was reviewed

- **Before trust.** What every manager asks before the workspace is trusted: which hosts, what is
  sent, whether any credential goes with it, and what it reads outside the opened folder. The
  comparison led to one rule for the whole family,
  [Before the workspace is trusted](package-manager-family.md#before-the-workspace-is-trusted),
  which every manager now meets or is stricter than.
- **Credentials.** Where each manager finds the user's credentials, which host each one may reach,
  and what happens on a redirect: Python's `trustedIndexHosts`, `useNetrc` and `useKeyring`; Maven's
  `<server>` entries; Dart's `pub-tokens.json`; Cargo's registry tokens; Composer's `auth.json`;
  JavaScript's `~/.npmrc`; Go's `.netrc` and `GOAUTH`.
- **Programs.** Every program a manager starts: how it is found (the `PATH` rule, `cmd.exe` on
  Windows), what environment it is given, and what a repository could make it run, including
  interpreters, version-manager shims, `git` and build backends.
- **The tools' own reading of the repository.** Where uv, Poetry, pub and Cargo read files the view
  does not, and what the view refuses because of it.
- **Writes.** The shared file writer and each manager's edits: links, races, encodings and sizes.
- **Network.** The shared HTTP client and transport: redirects, private addresses, DNS, proxies,
  time and size limits.
- **The webview**, and **publishing**: the release workflow, Trusted Publishing and secret scanning.

Each area was read in the code, and most scenarios were run against the shipped modules with
stand-in servers and planted secrets, and with the real uv, Poetry and pub. The later fixes were
checked by reading the code against the tools' own sources, with real-tool tests written by the
session that made each fix, rather than run by the review itself. The Windows-only behaviour was
then checked by hand on Windows: `cmd.exe` and `PATH` lookups, shares and mapped drives, `.cmd`
shims, interpreters, and what VS Code itself starts when a folder is trusted.

## Where the results are

- **What the extensions promise, and what they do not defend against:**
  [SECURITY.md](../../SECURITY.md).
- **Limits a user can meet, with what to do about each:** [Known limits](../known-limits.md).
- **Each manager's trust and security boundaries, and the reason for each large gap:** its design
  ([NuGet](nuget-manager.md), [JavaScript](javascript-manager.md), [Composer](composer-manager.md),
  [Cargo](cargo-manager.md), [Go](go-manager.md), [Python](python-manager.md),
  [Maven](maven-manager.md), [Dart](dart-manager.md)) and
  [the family design](package-manager-family.md) for what they share.
- **The checks made by hand before each release:**
  [the sandbox's release check](../../sandbox/README.md#the-release-check).

Every finding that let a credential reach a party the documents said it never reaches was fixed
before the first release, or is named as a limit in [SECURITY.md](../../SECURITY.md). What else was
not changed is either a named limit (on the pages above) or a small improvement that sends nothing.

## Reporting

To report a vulnerability, follow [SECURITY.md](../../SECURITY.md#report-a-vulnerability), not the
public issue tracker.
