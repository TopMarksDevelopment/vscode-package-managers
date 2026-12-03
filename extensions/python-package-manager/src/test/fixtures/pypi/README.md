# Captured from PyPI

Every file in this folder is a body `pypi.org` sent, saved as it arrived (decompressed, otherwise
byte for byte) and never edited. They are the real shapes the Python manager's readers are tested
against; anything a test needs that is not here is written by the test itself and is synthetic
(`../../support/syntheticPyPi.ts` is the hand-written page that holds, in one project, what no real
project holds at once;
[which is which](../../../../../../docs/architecture/python-manager.md#fixtures)).

Captured once, with the maintainer's approval, on 2026-11-18: one `GET` each over HTTPS, no
credential, no redirect followed, with the extension's User-Agent
(`top-marks-python-package-manager/0.1.0 (+mailto:community+pypm@topmarksdevelopment.com)`). Do not
fetch them again without asking: a test that needs a newer answer says so instead.

"Both forms" below is the `Accept` header the extension sends an index that is not PyPI:
`application/vnd.pypi.simple.v1+json, application/vnd.pypi.simple.v1+html;q=0.2, text/html;q=0.01`.
PyPI answered it with JSON.

| File                                   | URL                                                          | `Accept`                              | Captured (UTC)       | Status | `content-type`                        | Why it is here                                                                                                                          |
| -------------------------------------- | ------------------------------------------------------------ | ------------------------------------- | -------------------- | ------ | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `simple-requests.json`                 | `https://pypi.org/simple/requests/`                          | both forms                            | 2026-11-18T17:22:18Z | 200    | `application/vnd.pypi.simple.v1+json` | 244 files, 160 versions, 77 with no wheel, two yanked with a reason (one with a trailing space), `requires-python` in several spellings |
| `simple-pip.json`                      | `https://pypi.org/simple/pip/`                               | both forms                            | 2026-11-18T17:22:19Z | 200    | `application/vnd.pypi.simple.v1+json` | 293 files, 161 versions, a yank with a reason and two with none (`"yanked": true`)                                                      |
| `simple-requests.html`                 | `https://pypi.org/simple/requests/`                          | `application/vnd.pypi.simple.v1+html` | 2026-11-18T17:22:21Z | 200    | `application/vnd.pypi.simple.v1+html` | The same project as PEP 503 writes it: `data-requires-python` with `&gt;`, `data-yanked`, a hash in the address's fragment              |
| `simple-pip.html`                      | `https://pypi.org/simple/pip/`                               | `application/vnd.pypi.simple.v1+html` | 2026-11-18T17:22:22Z | 200    | `application/vnd.pypi.simple.v1+html` | `data-yanked=""` for a yank with no reason                                                                                              |
| `404-simple-top-marks-no-such-project` | `https://pypi.org/simple/top-marks-no-such-project-example/` | both forms                            | 2026-11-18T17:22:23Z | 404    | `text/plain; charset=UTF-8`           | A name nobody has: a 404 whose body is `404 Not Found`, not a page                                                                      |
| `json-requests.json`                   | `https://pypi.org/pypi/requests/json`                        | none sent                             | 2026-11-18T17:22:24Z | 200    | `application/json`                    | `info` with a summary, `license_expression` and `project_urls`; the `releases` and `vulnerabilities` beside it are not read             |
| `json-requests-2.31.0.json`            | `https://pypi.org/pypi/requests/2.31.0/json`                 | none sent                             | 2026-11-18T17:22:25Z | 200    | `application/json`                    | One version's `info`: its licence is the older free-text `license` field (`Apache 2.0`), where the project's page has an expression     |

What was seen that the design had only read:

- PyPI's JSON page says `"api-version": "1.4"` and carries `versions` (PEP 700), `project-status`
  and, per file, `core-metadata`, `provenance` and `size`. None of them is read: a version is still
  the one a file's name carries.
- The HTML form carries no upload time, so a version read from it has no `published`; everything
  else the view keeps (version, wheel or not, yanked and why, `requires-python`) reads the same from
  both forms, which a test holds for both projects.

Two requests were made before these and kept nowhere, to see that the network allowed the capture at
all: `GET https://pypi.org/simple/requests/` and `GET https://api.osv.dev/v1/vulns/PYSEC-2023-74`
(17:21Z, both 200, bodies discarded). They went out with curl's own User-Agent, not the extension's.

The files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
