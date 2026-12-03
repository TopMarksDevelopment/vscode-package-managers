# Captured from crates.io

Every file in this folder is a body crates.io sent, saved as it arrived (decompressed, otherwise
byte for byte) and never edited. They are the real shapes the Cargo manager's readers are tested
against; anything a test needs that is not here is written by the test itself and is synthetic
([which is which](../../../../../../docs/architecture/cargo-manager.md#fixtures)).

Captured once, with the maintainer's approval, on 2026-10-28: one `GET` each over HTTPS, no
credential, no redirect followed, with the extension's User-Agent
(`top-marks-cargo-package-manager/0.1.0 (+mailto:community+cargopm@topmarksdevelopment.com)`). Do
not fetch them again without asking: a test that needs a newer answer says so instead.

| File                    | URL                                                  | Captured (UTC)       | Why it is here                                                      |
| ----------------------- | ---------------------------------------------------- | -------------------- | ------------------------------------------------------------------- |
| `index-config.json`     | `https://index.crates.io/config.json`                | 2026-10-28T11:54:51Z | Names the download and API hosts                                    |
| `index-serde`           | `https://index.crates.io/se/rd/serde`                | 2026-10-28T11:54:52Z | A long-lived crate, 316 versions, 3 yanked, `rust_version`, targets |
| `index-log`             | `https://index.crates.io/3/l/log`                    | 2026-10-28T11:54:53Z | A three-letter name (`3/l/…`), 6 yanked, one `"v":2` line           |
| `api-crate-serde.json`  | `https://crates.io/api/v1/crates/serde`              | 2026-10-28T11:54:55Z | Description, licence and links for a crate's details                |
| `api-search-serde.json` | `https://crates.io/api/v1/crates?q=serde&per_page=5` | 2026-10-28T11:54:56Z | A search page, with `meta.total`                                    |
| `index-ring`            | `https://index.crates.io/ri/ng/ring`                 | 2026-10-28T11:54:57Z | Yanked versions: 65 of 133 lines                                    |
| `index-getrandom`       | `https://index.crates.io/ge/tr/getrandom`            | 2026-10-28T11:54:58Z | Renamed dependencies (`"package"`) and `cfg(…)` targets             |
| `index-rand`            | `https://index.crates.io/ra/nd/rand`                 | 2026-10-28T11:55:00Z | `"v":2` lines with `features2` (`dep:` and `?/` features), 2 yanked |

What the headers said, kept here rather than as files, since they also carried request ids:

- Every crate file: `content-type: text/plain`, `cache-control: public,max-age=600`, an `etag` and a
  `last-modified`.
- `config.json`: `content-type: application/octet-stream`, an `etag`, no `cache-control`.
- Both API answers: `content-type: application/json`, no `etag` and no `cache-control`.

The files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
