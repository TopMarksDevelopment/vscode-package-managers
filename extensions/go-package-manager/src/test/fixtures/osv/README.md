# Captured from OSV

Every file in this folder is a body `api.osv.dev` sent, saved as it arrived (decompressed, otherwise
byte for byte) and never edited. They are the real shapes the Go manager's advisory reader is tested
against; anything a test needs that is not here is written by the test itself and is synthetic
([which is which](../../../../../../docs/architecture/go-manager.md#fixtures)).

Captured once, with the maintainer's approval, on 2026-11-03: three requests in all, over HTTPS, no
credential, no redirect followed, with the extension's User-Agent
(`top-marks-go-package-manager/0.1.0 (+mailto:community+gopm@topmarksdevelopment.com)`). Do not
fetch them again without asking: a test that needs a newer answer says so instead. Each answer had
`content-type: application/json` and no `cache-control`.

| File                                          | Request                                                     | Captured (UTC)       | Why it is here                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `querybatch-x-text-0.3.7-both-spellings.json` | `POST https://api.osv.dev/v1/querybatch`, two queries below | 2026-11-03T16:49:39Z | The same four ids for `0.3.7` and for `v0.3.7`: OSV understands either spelling of a Go version                 |
| `vuln-GO-2022-1059.json`                      | `GET https://api.osv.dev/v1/vulns/GO-2022-1059`             | 2026-11-03T16:49:40Z | A Go vulnerability database record: no severity, one `SEMVER` range from `0` to `0.3.8` written without the `v` |
| `vuln-GHSA-69ch-w2m2-3vjp.json`               | `GET https://api.osv.dev/v1/vulns/GHSA-69ch-w2m2-3vjp`      | 2026-11-03T16:49:42Z | The same vulnerability from GitHub: `database_specific.severity` `HIGH`, a CVSS v3.1 vector, an `ADVISORY` link |

The batch asked, in order, about `golang.org/x/text` at `0.3.7` and at `v0.3.7` (ecosystem `Go`).
Both answers were `GHSA-69ch-w2m2-3vjp`, `GO-2022-1059`, `GO-2026-5970` and `GO-2026-6629`, each
with a `modified` stamp. The last two records were not fetched, so a test that needs one writes it.
This is what settled the design's open question about the version format
([Advisories](../../../../../../docs/architecture/go-manager.md#advisories)).

## Where the text comes from

OSV serves records that other databases publish, and the prefix of an id says which: `GO-` is the
[Go vulnerability database](https://github.com/golang/vulndb), whose entries "are distributed under
the terms of the CC-BY-4.0 license", and `GHSA-` is the
[GitHub Advisory Database](https://github.com/github/advisory-database), "licensed under the terms
of the CC-BY 4.0 open source license". Both are attributed here and linked, the licence is
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and the records are kept as they were
sent, so nothing was changed. The `credits` in a record are its authors', as published. The records
are test inputs only: the packaged extensions hold no test file.

The files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
