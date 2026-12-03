# Captured from Maven Central

Every `.body` file in this folder is a body `repo.maven.apache.org` sent, saved as it arrived and
never edited. They are the real shapes the Maven manager's `maven-metadata.xml` reader is tested
against; anything a test needs that is not here is written by the test itself and is synthetic
([which is which](../../../../../../../docs/architecture/maven-manager.md#fixtures)).

Captured once, with the owner's approval (given in the session that built phase 2), on 2026-11-19:
three requests in all, over HTTPS, no credential, no redirect followed, with the extension's
User-Agent
(`top-marks-maven-package-manager/0.1.0 (+mailto:community+mavenpm@topmarksdevelopment.com)`). Do
not fetch them again without asking: a test that needs a newer answer says so instead.

| File                 | Request                                                                                        | Captured (UTC)       | Status | Headers that matter                                                        | Why it is here                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------- | -------------------- | ------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `commons-lang3.body` | `GET https://repo.maven.apache.org/maven2/org/apache/commons/commons-lang3/maven-metadata.xml` | 2026-11-19T13:33:45Z | 200    | `content-type: text/xml`, an `etag`, a `last-modified`, no `cache-control` | The plain case: `latest` and `release` equal, 3.0 to 3.22.0 in publication order                   |
| `guava.body`         | `GET https://repo.maven.apache.org/maven2/com/google/guava/guava/maven-metadata.xml`           | 2026-11-19T13:33:45Z | 200    | the same                                                                   | `-jre` and `-android` flavours, `rcN` and `rNN` versions, and `latest` that is a flavour           |
| `not-there.body`     | `GET https://repo.maven.apache.org/maven2/org/example/nothing-here-at-all/maven-metadata.xml`  | 2026-11-19T13:33:45Z | 404    | `content-type: text/html`: an HTML page from nginx, not XML                | What "not on Maven Central" looks like, which must never be read as a list of versions or an error |

Published order is not Maven's order (`r03` and `r05` come before `10.0-rc1`), which is why the
manager sorts the list itself.

## Central's search was not captured

The owner approved one capture of Maven Central's search answers (M5), to be taken before search is
built. It could not be taken: from the session that built this phase, the proxy answered `403` to
`CONNECT` for both `search.maven.org:443` and `central.sonatype.com:443`, and no other way of
reaching them was tried. Search is therefore not built, and Browse takes a coordinate typed in full
([Limits](../../../../../../../docs/architecture/maven-manager.md#limits)). `repo.maven.apache.org`
answered `429` once on the first request of the session and `200` on every later one, which is the
rate limit the retry in the client does not hide: a failure is said, not retried.
