# Release

## Summary

<!-- Two or three user-facing sentences. -->

## Changes

<!-- Copy the relevant version section from CHANGELOG.md. -->

## Verification

- [ ] CI is green for the release commit, which is on `main`, and the release tag is pushed and
      names it.
- [ ] The VSIX installs in a clean Extension Development Host.
- [ ] The package version matches the release tag.
- [ ] This release is saved as a draft, not published: Publish, run on the tag with publish on and
      prerelease ticked exactly when everything it publishes is a pre-release, attaches the VSIX
      files and publishes it (CONTRIBUTING.md, "Publishing a release").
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
