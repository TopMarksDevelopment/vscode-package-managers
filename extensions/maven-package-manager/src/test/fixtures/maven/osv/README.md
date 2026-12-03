# Captured from OSV

Every `.json` file in this folder is a body `api.osv.dev` sent, saved as it arrived (decompressed,
otherwise byte for byte) and never edited. They are the real shapes the Maven manager's advisory
reader is tested against; anything a test needs that is not here is written by the test itself and
is synthetic ([which is which](../../../../../../../docs/architecture/maven-manager.md#fixtures)).

Captured once, with the owner's approval (given in the session that built phase 2), on 2026-11-19:
three requests in all, over HTTPS, no credential, no redirect followed, with the extension's
User-Agent
(`top-marks-maven-package-manager/0.1.0 (+mailto:community+mavenpm@topmarksdevelopment.com)`). Do
not fetch them again without asking: a test that needs a newer answer says so instead. Each answer
had `content-type: application/json`.

| File                                                         | Request                                                     | Captured (UTC)       | Why it is here                                                                                                                                                            |
| ------------------------------------------------------------ | ----------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `querybatch-log4j-core-2.14.1-and-commons-lang3-3.12.0.json` | `POST https://api.osv.dev/v1/querybatch`, two queries below | 2026-11-19T13:33:55Z | Eight ids for `org.apache.logging.log4j:log4j-core` 2.14.1 and one for `org.apache.commons:commons-lang3` 3.12.0, with `Maven` as the ecosystem                           |
| `vuln-GHSA-jfh8-c2jp-5v3q.json`                              | `GET https://api.osv.dev/v1/vulns/GHSA-jfh8-c2jp-5v3q`      | 2026-11-19T13:33:59Z | Log4Shell: severity `CRITICAL`, ten `affected` entries (other packages' names among them), `ECOSYSTEM` ranges in Maven order, `introduced 2.0-beta9`, and `last_affected` |
| `vuln-GHSA-j288-q9x7-2f5v.json`                              | `GET https://api.osv.dev/v1/vulns/GHSA-j288-q9x7-2f5v`      | 2026-11-19T13:33:59Z | A moderate one for `commons-lang3`, `introduced 3.0`, `fixed 3.18.0`, and `commons-lang:commons-lang` beside it                                                           |

The batch asked, in order, about `org.apache.logging.log4j:log4j-core` at `2.14.1` and
`org.apache.commons:commons-lang3` at `3.12.0` (ecosystem `Maven`). The first answered
`GHSA-3pxv-7cmr-fjr4`, `GHSA-6hg6-v5c8-fphq`, `GHSA-7rjr-3q55-vv33`, `GHSA-8489-44mv-ggj8`,
`GHSA-h383-gmxw-35v2`, `GHSA-jfh8-c2jp-5v3q`, `GHSA-p6xc-xr62-6r2g` and `GHSA-vc5p-v9hr-52mj`; the
second `GHSA-j288-q9x7-2f5v`; neither had a further page. The other records were not fetched, so a
test that needs one writes it.

## Where the text comes from

OSV serves records that other databases publish, and the prefix of an id says which: `GHSA-` is the
[GitHub Advisory Database](https://github.com/github/advisory-database), "licensed under the terms
of the CC-BY 4.0 open source license". It is attributed here and linked, the licence is
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and the records are kept as they were
sent, so nothing was changed. The `credits` in a record are its authors', as published. The records
are test inputs only: the packaged extensions hold no test file.

The files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
