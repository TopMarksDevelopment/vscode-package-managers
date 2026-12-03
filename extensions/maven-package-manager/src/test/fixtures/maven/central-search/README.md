# Captured from Maven Central's search

Every `.body` file here is a body `search.maven.org` sent, and every `.headers` file the headers it
came with (the first line is the proxy's own `CONNECT` line, not Central's). They are saved as they
arrived and never edited. They are the real shapes the Maven manager's search reader is tested
against; anything a test needs that is not here is written by the test itself and is synthetic
([which is which](../../../../../../../docs/architecture/maven-manager.md#fixtures)).

Captured once, with the owner's approval (M5, renewed when the owner allowed `search.maven.org` and
`central.sonatype.com` for the session that built search), on 2026-11-19, over HTTPS, no credential,
no redirect followed, with the extension's User-Agent
(`top-marks-maven-package-manager/0.1.0 (+mailto:community+mavenpm@topmarksdevelopment.com)`) and
`accept: application/json`. Do not fetch them again without asking.

`https://search.maven.org/solrsearch/select` is the Solr service Maven Central's own search page
used; `central.sonatype.com` was not asked (see
[Sources](../../../../../../../docs/architecture/maven-manager.md#sources)).

| File               | Query string                                  | Captured (UTC)       | Status         | Why it is here                                                                                                                      |
| ------------------ | --------------------------------------------- | -------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `common-guava`     | `q=guava&rows=5&wt=json`                      | 2026-11-19T16:31:17Z | 200            | The common case: 386 found, five kept, each with `latestVersion`, `versionCount` and a long `text` list                             |
| `paging-page2`     | `q=guava&rows=5&start=5&wt=json`              | 2026-11-19T16:31:17Z | 200            | Paging: `start` moves the window, `numFound` stays 386. Browse shows the first page only                                            |
| `no-results`       | `q=zzqqxxnotapackage123456&rows=5&wt=json`    | 2026-11-19T16:31:18Z | 200            | No result is a 200 with `numFound: 0` and `docs: []`, not a 404                                                                     |
| `coordinate-query` | `q=g:com.google.guava+AND+a:guava&core=gav&…` | 2026-11-19T16:31:18Z | 200            | The `gav` core, which lists versions (`v`) and has no `latestVersion`. Not used: the version list is Central's `maven-metadata.xml` |
| `bad-query`        | `q=%28unclosed&rows=5&wt=json`                | 2026-11-19T16:31:18Z | 200            | An unbalanced bracket: the service uses `defType=dismax`, so it is words, not an error                                              |
| `bad-rows`         | `q=guava&rows=notanumber&wt=json`             | 2026-11-19T16:31:18Z | 200            | A `rows` that is not a number is replaced by 20 without a word                                                                      |
| `huge-rows`        | `q=guava&rows=100000&wt=json`                 | 2026-11-19T16:31:49Z | 200            | `rows` is capped at 20 (`params.rows` says `"20"`), and the answer took about 30 seconds, so the page is asked for by us            |
| `wildcard-lead`    | `q=*guava&rows=5&wt=json`                     | 2026-11-19T16:32:19Z | none (timeout) | **No answer in 60 seconds**: the headers file holds only the proxy's `CONNECT` line. A query built to be slow                       |

No error answer (a 4xx or 5xx, a Solr `error` object) could be provoked: every bad input above was
answered `200` with a harmless result. The first request of the session (`q=guava&rows=5&wt=json`,
about 16:30 UTC, taken to see whether the host was reachable) also got no answer in 30 seconds and
was not saved; the same request a minute later answered at once and is `common-guava`. So the
service can be slow, and the client's 30 seconds and a cancel are needed. Every `numFound`, `docs`
and `latestVersion` the reader needs is in `common-guava`. `wildcard-lead` and `huge-rows` are two
requests that cost the service time; do not repeat them.

Read afterwards, on 2026-11-19, in Central's guide (`central.sonatype.org`): the Solr API is still
documented in its REST API guide, with no rate limit stated, but Sonatype is no longer investing in
`search.maven.org`. See the design (decision 14).
