# Release

## Summary

<!-- Two or three user-facing sentences. -->

## Changes

<!-- Copy the relevant version section from CHANGELOG.md. -->

## Verification

- [ ] CI is green for the release commit.
- [ ] The VSIX installs in a clean Extension Development Host.
- [ ] The package version matches the release tag.
- [ ] The protected release environment is available, and the Marketplace's Trusted Publishing
      policy still names this repository, its publish workflow and the `marketplace` environment (no
      secret is used).
- [ ] Each extension on Open VSX still has a GitHub Actions trusted publisher naming this
      repository, `publish.yml` and the `marketplace` environment, and a new extension was first
      published there by hand (CONTRIBUTING.md, "Open VSX").

## Feedback

Report bugs through the
[issue tracker](https://github.com/TopMarksDevelopment/vscode-package-managers/issues) and security
issues through
[private vulnerability reporting](https://github.com/TopMarksDevelopment/vscode-package-managers/security/advisories/new).
