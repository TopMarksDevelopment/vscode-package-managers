# Go fixtures

Go's own answers, written by Go 1.24.7 (linux/amd64) in scratch folders with no network, by
`../../support/captureFixtures.ts`. Run that script when Go changes; the unit tests read these
files, so they need no Go.

| File             | What it is                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| `kitchen.go.mod` | Written by hand: every directive in every form, with a comment on each line that matters             |
| `kitchen.json`   | Go's reading of it, `go mod edit -json`, saved as Go printed it (indented)                           |
| `versions.json`  | 29 tags in a shuffled order (`input`) and `go list -m -versions` over them (`sorted`), from a folder |

`kitchen.go.mod` has no comment after its `module` line because Go folds that comment into the
module's deprecation text, which the reader deliberately does not do.

What `proxy.golang.org` and OSV answered is beside this folder, in `../proxy-golang-org/` and
`../osv/`, each captured once with approval and with a README of its own, as `crates-io` and `osv`
have in the Cargo manager.
