#!/usr/bin/env bash
# Installs the Dart SDK that CI runs the Dart manager's real-tool tests with, on a Linux x64 runner,
# and puts it on the PATH of the steps that follow. Flutter is not installed: the tests use a
# stand-in Flutter root. The SDK comes from Dart's own archive, not a setup action, and is pinned by
# version and checked against the SHA-256 kept here, as the Composer phars and gitleaks are, so a
# substituted download is refused. Bump both by hand, from the `.sha256sum` file next to the zip in
# the archive (it is also what `gsutil cat` shows); Dependabot does not see them.
set -euo pipefail

VERSION=3.14.1
SHA256=759bed01e0aeb50e1a0b0a19474ba5c80c6087ce1d37b3214e475c81a44430e8

archive="dartsdk-linux-x64-release.zip"
directory="${RUNNER_TEMP:?RUNNER_TEMP is not set}/dart"

mkdir -p "$directory"
curl --fail --silent --show-error --location --retry 3 --output "$directory/$archive" \
  "https://storage.googleapis.com/dart-archive/channels/stable/release/${VERSION}/sdk/${archive}"
echo "${SHA256}  ${directory}/${archive}" | sha256sum --check --strict
unzip -q "$directory/$archive" -d "$directory"
echo "$directory/dart-sdk/bin" >> "${GITHUB_PATH:?GITHUB_PATH is not set}"
"$directory/dart-sdk/bin/dart" --version
