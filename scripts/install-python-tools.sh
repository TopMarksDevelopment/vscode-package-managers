#!/usr/bin/env bash
# Installs the uv and Poetry that CI runs the Python manager's real-tool tests with, on a Linux
# runner, and puts the two programs (and nothing else of their environments) on the PATH of the
# steps that follow. Each goes into a virtual environment of its own from a requirements file that
# pins it and everything it needs by version and SHA-256, so a substituted or
# changed download from the index is refused. `--only-binary :all:` installs wheels alone, so no
# package's build code runs. Bump a version by regenerating its file, as its header says;
# Dependabot does not see them.
set -euo pipefail

root="${RUNNER_TEMP:?RUNNER_TEMP is not set}/python-tools"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

mkdir -p "$root/bin"
for tool in uv poetry; do
  python3 -m venv "$root/$tool"
  "$root/$tool/bin/pip" install --quiet --disable-pip-version-check --no-input \
    --require-hashes --only-binary :all: --requirement "$here/python-tools/$tool.txt"
  ln -sf "$root/$tool/bin/$tool" "$root/bin/$tool"
done
echo "$root/bin" >> "${GITHUB_PATH:?GITHUB_PATH is not set}"
"$root/bin/uv" --version
"$root/bin/poetry" --version
