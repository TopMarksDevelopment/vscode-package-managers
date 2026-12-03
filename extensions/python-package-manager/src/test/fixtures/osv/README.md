# Captured from OSV

Every file in this folder is a body `api.osv.dev` sent, saved as it arrived (decompressed, otherwise
byte for byte) and never edited. They are the real shapes the Python manager's advisory reader is
tested against; anything a test needs that is not here is written by the test itself and is
synthetic (`../../support/syntheticOsv.ts`;
[which is which](../../../../../../docs/architecture/python-manager.md#fixtures)).

Captured once, with the maintainer's approval, on 2026-11-18: three requests in all, over HTTPS, no
credential, no redirect followed, with the extension's User-Agent
(`top-marks-python-package-manager/0.1.0 (+mailto:community+pypm@topmarksdevelopment.com)`). Do not
fetch them again without asking: a test that needs a newer answer says so instead. Each answer had
`content-type: application/json`.

| File                                      | Request                                                       | Captured (UTC)       | Status | Why it is here                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------- | -------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------- |
| `querybatch-requests-jinja2-urllib3.json` | `POST https://api.osv.dev/v1/querybatch`, three queries below | 2026-11-18T17:22:26Z | 200    | Ids and `modified` only: 8, 18 and 12 of them, `GHSA-` and `PYSEC-` ids of one vulnerability side by side, no further page |
| `vuln-PYSEC-2023-74.json`                 | `GET https://api.osv.dev/v1/vulns/PYSEC-2023-74`              | 2026-11-18T17:22:28Z | 200    | PyPA's record: a `GIT` range and an `ECOSYSTEM` range in one entry, a `versions` list, no `summary`, no `severity`         |
| `vuln-GHSA-j8r2-6x86-q33q.json`           | `GET https://api.osv.dev/v1/vulns/GHSA-j8r2-6x86-q33q`        | 2026-11-18T17:22:29Z | 200    | GitHub's record of the same vulnerability: an `ECOSYSTEM` range only, a CVSS v3.1 vector, `database_specific.severity`     |

The batch asked, in order, about `requests` 2.30.0, `jinja2` 2.4.1 and `urllib3` 2.5.0 (ecosystem
`PyPI`). The other 36 records it named were not fetched, so a test that needs one writes it.

What was seen that the design had only read:

- A version in an event is spelled as PEP 440 normalises it (`2.3.0`, `2.31.0`), and `introduced` of
  a `GIT` range is `0` with a commit for `fixed`.
- PyPA's record has no title and no severity of its own. Joined with GitHub's by alias it takes
  both, which a test holds.
- Because PyPA's record carries a range of commits, the reader says **unknown**, not "no", for a
  version outside its `ECOSYSTEM` range and its `versions` list (`2.31.0`): the family's reader does
  not weigh one range of an entry against another. OSV only names a record for a version it holds
  affected, so this is met only when OSV and the local check disagree.

## Where the text comes from

OSV serves records that other databases publish, and the prefix of an id says which: `PYSEC-` is the
[PyPA Advisory Database](https://github.com/pypa/advisory-database), whose advisories are licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and `GHSA-` is the
[GitHub Advisory Database](https://github.com/github/advisory-database), "licensed under the terms
of the CC-BY 4.0 open source license". The records are attributed here and linked, and are kept as
they were sent, so nothing was changed. They are test inputs only: the packaged extensions hold no
test file.

The files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
