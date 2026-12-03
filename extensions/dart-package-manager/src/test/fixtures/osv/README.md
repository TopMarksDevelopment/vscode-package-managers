# Captured from OSV

Every file in this folder is a body `api.osv.dev` sent, saved as it arrived (decompressed, otherwise
byte for byte) and never edited. They are the real shapes the Dart manager's advisory reader will be
tested against in phase 2; anything a test needs that is not here is written by the test itself and
is synthetic ([which is which](../../../../../../docs/architecture/dart-manager.md#fixtures)).

Captured once, with the owner's approval (D5, 2026-11-19): two requests, over HTTPS, no credential,
no redirect followed, with the extension's User-Agent
(`top-marks-dart-package-manager/0.1.0 (+mailto:community+dartpm@topmarksdevelopment.com)`). Do not
fetch them again without asking. Each answer had `content-type: application/json`.

| File                            | Request                                                                             | Captured (UTC)       | Status | Why it is here                                                                                           |
| ------------------------------- | ----------------------------------------------------------------------------------- | -------------------- | ------ | -------------------------------------------------------------------------------------------------------- |
| `querybatch-http-0.13.0.json`   | `POST https://api.osv.dev/v1/querybatch`, one query: `http` 0.13.0, ecosystem `Pub` | 2026-11-19T12:42:21Z | 200    | One id and its `modified`, no further page                                                               |
| `vuln-GHSA-4rgh-jx4f-qfcq.json` | `GET https://api.osv.dev/v1/vulns/GHSA-4rgh-jx4f-qfcq`                              | 2026-11-19T12:42:22Z | 200    | GitHub's record: one `ECOSYSTEM` range (`0` to `0.13.3`), 113 listed versions with `+` builds, CVSS v3.1 |

What was seen: the record is the one pub.dev's own advisories endpoint serves
(`../pubdev/advisories-http.json`) without `pub_display_url`; its `database_specific.severity` is
`MODERATE` and `affected[].package.purl` is `pkg:pub/http`.

## Where the text comes from

The `GHSA-` record is from the
[GitHub Advisory Database](https://github.com/github/advisory-database), "licensed under the terms
of the CC-BY 4.0 open source license". It is attributed here and linked, and kept as it was sent, so
nothing was changed. These are test inputs only: the packaged extensions hold no test file.

The files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
