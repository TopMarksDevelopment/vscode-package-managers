# Captured from OSV

Every file in this folder is a body `api.osv.dev` sent, saved as it arrived (decompressed, otherwise
byte for byte) and never edited. They are the real shapes the Cargo manager's advisory reader is
tested against; anything a test needs that is not here is written by the test itself and is
synthetic ([which is which](../../../../../../docs/architecture/cargo-manager.md#fixtures)).

Captured once, with the maintainer's approval, on 2026-10-29: five requests in all, over HTTPS, no
credential, no redirect followed, with the extension's User-Agent
(`top-marks-cargo-package-manager/0.1.0 (+mailto:community+cargopm@topmarksdevelopment.com)`). Do
not fetch them again without asking: a test that needs a newer answer says so instead. Each answer
had `content-type: application/json`.

| File                                  | Request                                                       | Captured (UTC)       | Why it is here                                                                                 |
| ------------------------------------- | ------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| `querybatch-smallvec-atty-serde.json` | `POST https://api.osv.dev/v1/querybatch`, three queries below | 2026-10-29T14:42:21Z | Ids and `modified` only; two vulnerabilities, three informational ones, and `{}` for none      |
| `vuln-GHSA-43w2-9j62-hq99.json`       | `GET https://api.osv.dev/v1/vulns/GHSA-43w2-9j62-hq99`        | 2026-10-29T14:42:32Z | A GitHub advisory: `database_specific.severity` text, a CVSS v3.1 vector, two ranges, aliases  |
| `vuln-RUSTSEC-2021-0003.json`         | `GET https://api.osv.dev/v1/vulns/RUSTSEC-2021-0003`          | 2026-10-29T14:42:33Z | The same vulnerability from RustSec: no text severity, a CVSS vector, both ranges in one entry |
| `vuln-RUSTSEC-2024-0375.json`         | `GET https://api.osv.dev/v1/vulns/RUSTSEC-2024-0375`          | 2026-10-29T14:42:34Z | Informational, `unmaintained`: no severity, no `fixed`, `introduced` of `0.0.0-0`              |
| `vuln-RUSTSEC-2021-0145.json`         | `GET https://api.osv.dev/v1/vulns/RUSTSEC-2021-0145`          | 2026-10-29T14:42:35Z | Informational, `unsound`, with a GitHub advisory as its alias (`GHSA-g98v-hv3f-hcfr`)          |

The batch asked, in order, about `smallvec` 1.6.0, `atty` 0.2.14 and `serde` 1.0.229 (ecosystem
`crates.io`). It answered `GHSA-43w2-9j62-hq99` and `RUSTSEC-2021-0003` for the first,
`GHSA-g98v-hv3f-hcfr`, `RUSTSEC-2021-0145` and `RUSTSEC-2024-0375` for the second, and `{}` for the
third. `GHSA-g98v-hv3f-hcfr` itself was not fetched, so a test that needs it writes it.

## Where the text comes from

OSV serves records that other databases publish, and the prefix of an id says which: `RUSTSEC-` is
the [RustSec Advisory Database](https://github.com/rustsec/advisory-db), whose content "is placed in
the public domain, except otherwise specified" (advisories it imports from GitHub are CC BY 4.0),
and `GHSA-` is the [GitHub Advisory Database](https://github.com/github/advisory-database),
"licensed under the terms of the CC-BY 4.0 open source license". The GitHub records are attributed
here and linked, the licence is [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and the
records are kept as they were sent, so nothing was changed. They are test inputs only: the packaged
extensions hold no test file.
