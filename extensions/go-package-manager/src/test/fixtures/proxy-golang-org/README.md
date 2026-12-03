# Captured from proxy.golang.org

Every file in this folder is a body `proxy.golang.org` sent, saved as it arrived (decompressed,
otherwise byte for byte) and never edited. They are the real shapes the Go manager's proxy client is
tested against; anything a test needs that is not here is written by the test itself and is
synthetic ([which is which](../../../../../../docs/architecture/go-manager.md#fixtures)).

Captured once, with the maintainer's approval, on 2026-11-03: one `GET` each over HTTPS, no
credential, no redirect followed, with the extension's User-Agent
(`top-marks-go-package-manager/0.1.0 (+mailto:community+gopm@topmarksdevelopment.com)`). Do not
fetch them again without asking: a test that needs a newer answer says so instead.

| File                                                       | URL                                                                                    | Captured (UTC)       | Status | Why it is here                                                                                             |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| `list-golang.org-x-text`                                   | `https://proxy.golang.org/golang.org/x/text/@v/list`                                   | 2026-11-03T16:49:21Z | 200    | 51 tags, `v0.1.0` to `v0.43.0`, in the proxy's own order, which is not sorted                              |
| `latest-golang.org-x-text.json`                            | `https://proxy.golang.org/golang.org/x/text/@latest`                                   | 2026-11-03T16:49:22Z | 200    | `Version`, `Time` and an `Origin` this view does not read                                                  |
| `info-golang.org-x-text-v0.3.7.json`                       | `https://proxy.golang.org/golang.org/x/text/@v/v0.3.7.info`                            | 2026-11-03T16:49:23Z | 200    | A version's `Time`                                                                                         |
| `mod-golang.org-x-text-v0.3.7`                             | `https://proxy.golang.org/golang.org/x/text/@v/v0.3.7.mod`                             | 2026-11-03T16:49:25Z | 200    | A `go` line after the `require`, a pseudo-version requirement, no deprecation                              |
| `latest-golang.org-x-lint.json`                            | `https://proxy.golang.org/golang.org/x/lint/@latest`                                   | 2026-11-03T16:49:26Z | 200    | A module with no tags: its `@latest` is a pseudo-version                                                   |
| `mod-golang.org-x-lint-v0.0.0-20241112194109-818c5a804067` | `https://proxy.golang.org/golang.org/x/lint/@v/v0.0.0-20241112194109-818c5a804067.mod` | 2026-11-03T16:49:27Z | 200    | A module its README calls deprecated whose `go.mod` says nothing of it, so the view does not either        |
| `404-list-example.test-does-not-exist`                     | `https://proxy.golang.org/example.test/does-not-exist/@v/list`                         | 2026-11-03T16:49:28Z | 404    | A module nobody has: a `text/plain` body quoting the address the proxy tried, which the client never reads |
| `info-golang.org-x-text-v9.9.9`                            | `https://proxy.golang.org/golang.org/x/text/@v/v9.9.9.info`                            | 2026-11-03T16:49:30Z | 404    | A version that does not exist: a 404, not a 410                                                            |
| `latest-github.com-go-chi-chi.json`                        | `https://proxy.golang.org/github.com/go-chi/chi/@latest`                               | 2026-11-03T16:49:32Z | 200    | The latest of a module whose `go.mod` carries a `Deprecated:` comment                                      |
| `mod-github.com-go-chi-chi-v1.5.5`                         | `https://proxy.golang.org/github.com/go-chi/chi/@v/v1.5.5.mod`                         | 2026-11-03T16:49:33Z | 200    | The `// Deprecated:` comment above the `module` line, as Go reads one                                      |

Four more answers were asked for and kept nowhere, while looking for a `go.mod` with a `retract`
directive: `github.com/nats-io/nats.go/@latest` (16:49:34Z) and its `@v/v1.55.0.mod` (16:49:36Z),
and `github.com/pelletier/go-toml/v2/@latest` (16:49:37Z) and its `@v/v2.4.3.mod` (16:49:38Z).
Neither has one, nor does `go-chi/chi`, which was asked for the same reason and kept for its
deprecation. The retraction tests therefore stay synthetic. No 410 was seen; the client reads a 404
and a 410 alike, as Go does.

What the headers said, kept here rather than as files:

- `list` and `@latest`: `cache-control: public, max-age=60`; `list` is `text/plain; charset=UTF-8`
  and `@latest` is `application/json`.
- `.info`: `application/json`, `cache-control: public, max-age=10800`, no `etag`.
- `.mod`: `text/plain; charset=UTF-8`, `cache-control: public, max-age=10800`, an `etag` and a
  `last-modified`.
- The 404s: `text/plain; charset=UTF-8`, `max-age=60` for the missing module and `max-age=1798` for
  the missing version.

The client reads none of them: it keeps a `list` and an `.info` until Refresh and a `.mod` for the
session ([Sources](../../../../../../docs/architecture/go-manager.md#sources-and-credentials)).

## Where the text comes from

The `.mod` files are those modules' own `go.mod` files, kept as the proxy sent them:
`golang.org/x/text` (BSD-3-Clause), `github.com/go-chi/chi` (MIT, Copyright (c) 2015-present Peter
Kieltyka) and `golang.org/x/lint` (the Go project's; see its repository for the licence). The rest
are facts about versions and times. They are test inputs only: the packaged extensions hold no test
file.

The JSON files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
