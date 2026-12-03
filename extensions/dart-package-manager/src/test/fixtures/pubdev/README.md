# Captured from pub.dev

Every file in this folder is a body `pub.dev` sent, saved as it arrived and never edited. The JSON
bodies were decompressed (pub.dev sends them gzip) and are otherwise byte for byte; the completion
data is kept exactly as it came over the wire, gzip and all, because that is the form the client
reads. They are the real shapes the Dart manager's readers are tested against; anything a test needs
that is not here is written by the test itself and is synthetic
([which is which](../../../../../../docs/architecture/dart-manager.md#fixtures)).

Captured once, with the owner's approval (D5, 2026-11-19), on 2026-11-19: one `GET` each over HTTPS,
no credential, no redirect followed, with the extension's User-Agent
(`top-marks-dart-package-manager/0.1.0 (+mailto:community+dartpm@topmarksdevelopment.com)`). The API
requests sent `Accept: application/vnd.pub.v2+json`; the completion data sent
`Accept-Encoding: gzip` and no `Accept`. Do not fetch them again without asking: a test that needs a
newer answer says so instead.

| File                                    | URL                                                              | Captured (UTC)       | Status | `content-type`                      | Why it is here                                                                                |
| --------------------------------------- | ---------------------------------------------------------------- | -------------------- | ------ | ----------------------------------- | --------------------------------------------------------------------------------------------- |
| `listing-http.json`                     | `https://pub.dev/api/packages/http`                              | 2026-11-19T12:42:05Z | 200    | `application/json; charset="utf-8"` | 130 versions, builds such as `0.11.3+17`, `advisoriesUpdated`, nothing retracted              |
| `listing-pedantic.json`                 | `https://pub.dev/api/packages/pedantic`                          | 2026-11-19T12:42:05Z | 200    | `application/json; charset="utf-8"` | `isDiscontinued: true` and `replacedBy: "lints"`; an SDK constraint with a `-0` pre-release   |
| `listing-dio.json`                      | `https://pub.dev/api/packages/dio`                               | 2026-11-19T12:42:05Z | 200    | `application/json; charset="utf-8"` | 151 versions, two `"retracted": true` (5.4.2 and 5.8.0); a retracted version is not `latest`  |
| `score-http.json`                       | `https://pub.dev/api/packages/http/score`                        | 2026-11-19T12:42:05Z | 200    | `application/json; charset="utf-8"` | Points, likes, 30-day downloads and the tags for the details panel                            |
| `advisories-http.json`                  | `https://pub.dev/api/packages/http/advisories`                   | 2026-11-19T12:42:05Z | 200    | `application/json; charset="utf-8"` | The repository specification's advisories: one OSV record, with `pub_display_url`             |
| `404-top_marks_no_such_package_example` | `https://pub.dev/api/packages/top_marks_no_such_package_example` | 2026-11-19T12:42:05Z | 404    | `application/xml; charset=UTF-8`    | A name nobody has: an XML `NoSuchKey` body, not the specification's JSON error                |
| `package-name-completion-data.json.gz`  | `https://pub.dev/api/package-name-completion-data`               | 2026-11-19T12:42:10Z | 200    | `application/json; charset="utf-8"` | `content-encoding: gzip`, 125,834 bytes; `{"packages": [...]}`, 20,000 names, most used first |

What was seen that the design had only read, or read differently:

- A listing's `content-type` is `application/json`, not `application/vnd.pub.v2+json`, though the
  request asked for the latter. The client must not insist on the media type it asked for.
- The listings' `etag` was a **strong** one (`"e41a21ada8b530a79ee3d4ce60326c9f"`), not weak as the
  design recorded, with `cache-control: public, max-age=120`. Nothing depends on which.
- The completion data answered `cache-control: public, max-age=28800` (8 hours, as the API page
  says) and is a gzip file served with `content-encoding: gzip`, so a client that asks for gzip and
  decompresses as HTTP says gets the JSON.
- Each version's `pubspec` is the whole pubspec as published (`dependencies`, `topics` and the
  rest), so only `environment` and `description` are read from it, as designed. `latest` is the
  newest release that is not retracted and not a pre-release in all three listings; the update rule
  does not use it either way.
- `retracted` appears only on the versions that are retracted, as `true`.
- `advisoriesUpdated` is on `http` and `dio` and not on `pedantic`, which has no advisories.

The files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
